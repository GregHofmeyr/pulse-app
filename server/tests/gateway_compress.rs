//! zstd Ready (#575): a client whose Hello asks for it gets Ready as one zstd binary frame; everyone else gets the
//! text frame they always did.

mod common;

use std::time::{Duration, Instant};

use axum::extract::ws::Message as AxumWs;
use common::*;
use futures::{SinkExt, StreamExt};
use pulse_protocol::gateway::{COMPRESS_ZSTD, ClientFrame, Event, Ready, ServerFrame};
use pulse_server::gateway::socket::{build_ready, ready_frame};
use tokio_tungstenite::tungstenite::Message as Ws;

/// Says Hello asking for `compress`; returns the socket and Ready's frame as it came.
async fn hello_with(app: &TestApp, token: &str, compress: &[&str]) -> (Socket, Ws) {
    let mut ws = tokio_tungstenite::connect_async(app.ws_url("/gateway"))
        .await
        .unwrap()
        .0;
    let f = serde_json::to_string(&ClientFrame::Hello {
        token: token.into(),
        client_version: pulse_protocol::PROTOCOL_VERSION,
        compress: compress.iter().map(|c| c.to_string()).collect(),
    })
    .unwrap();
    ws.send(Ws::text(f)).await.unwrap();
    loop {
        let m = tokio::time::timeout(Duration::from_secs(3), ws.next())
            .await
            .expect("no Ready")
            .unwrap()
            .unwrap();
        match m {
            Ws::Text(ref t) if t.contains(r#""op":"Ready""#) => return (ws, m),
            Ws::Binary(_) => return (ws, m),
            Ws::Close(c) => panic!("closed before Ready: {c:?}"),
            _ => continue,
        }
    }
}

fn unzstd(b: &[u8]) -> Vec<u8> {
    zstd::stream::decode_all(b).unwrap()
}

fn ready_of(json: &[u8]) -> Ready {
    match serde_json::from_slice(json).unwrap() {
        ServerFrame::Ready(r) => r,
        other => panic!("expected Ready, got {other:?}"),
    }
}

/// An old client (no `compress` in its Hello) gets text, exactly as before. So does one asking only for
/// something this server doesn't do.
#[tokio::test]
async fn a_client_that_does_not_ask_gets_text() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    create_server(&app, &token, "Main").await;
    for ask in [&[][..], &["brotli"][..]] {
        let (_, m) = hello_with(&app, &token, ask).await;
        let Ws::Text(t) = m else {
            panic!("{ask:?}: expected a text Ready")
        };
        assert_eq!(ready_of(t.as_bytes()).servers.len(), 1);
    }
}

/// A client that asks gets Ready as one zstd binary frame holding the same JSON; events after it stay text.
#[tokio::test]
async fn a_client_that_asks_gets_a_zstd_ready_then_text_events() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    let s = create_server(&app, &token, "Main").await;
    let g = general(&app, &token, s.id).await;
    let (mut ws, m) = hello_with(&app, &token, &["gzip", COMPRESS_ZSTD]).await;
    let Ws::Binary(b) = m else {
        panic!("expected a binary Ready")
    };
    let ready = ready_of(&unzstd(&b));
    assert_eq!(ready.servers.len(), 1);
    assert_eq!(ready.me.username, "alex");
    let sent = send(&app, &token, g.id, "hi").await;
    loop {
        match next_frame(&mut ws).await.expect("socket ended") {
            ServerFrame::Event(Event::MessageCreated { message, .. }) => {
                assert_eq!(message.id, sent.id);
                break;
            }
            _ => continue,
        }
    }
}

/// The compressed frame unpacks to the very bytes the text frame carries, and is much smaller. Prints the
/// sizes for a small friend group (12 people, 2 servers, 11 DMs and 4 groups, a message in each).
#[tokio::test]
async fn compressed_ready_round_trips_and_is_smaller() {
    let app = spawn().await;
    let (alex, token) = register(&app, "alex").await;
    let mut others = vec![];
    for i in 0..11 {
        others.push(register(&app, &format!("friend{i}")).await);
    }
    let tokens: Vec<&str> = others.iter().map(|(_, t)| t.as_str()).collect();
    let common = acquaint(&app, &token, &tokens).await;
    let second = create_server(&app, &token, "Games").await.id;
    for t in &tokens[..6] {
        assert_eq!(join_server(&app, t, second).await.status(), 200);
    }
    for (i, (id, _)) in others.iter().enumerate() {
        let dm = create_dm(&app, &token, &[*id]).await;
        send(&app, &token, dm.id, &format!("hello friend {i}")).await;
    }
    for chunk in others.chunks(3).take(4) {
        let ids: Vec<_> = chunk.iter().map(|(id, _)| *id).collect();
        let group = create_dm(&app, &token, &ids).await;
        send(&app, &token, group.id, "group hello").await;
    }
    let g = general(&app, &token, common).await;
    send(&app, &token, g.id, "hello everyone").await;

    let build = || build_ready(&app.db, &app.voice, &app.streams, &app.hub, alex);
    let text = ready_frame(build().await.unwrap(), false).unwrap();
    let AxumWs::Text(t) = &text.msg else {
        panic!("text expected")
    };
    assert_eq!(text.zstd_bytes, None);
    let packed = ready_frame(build().await.unwrap(), true).unwrap();
    let AxumWs::Binary(b) = &packed.msg else {
        panic!("binary expected")
    };
    assert_eq!(packed.zstd_bytes, Some(b.len()));
    let json = unzstd(b);
    assert_eq!(json.len(), packed.json_bytes);
    // `server_now` is the one field that differs between two builds
    let (mut a, mut z): (serde_json::Value, serde_json::Value) = (
        serde_json::from_str(t).unwrap(),
        serde_json::from_slice(&json).unwrap(),
    );
    a["d"]["server_now"] = serde_json::Value::Null;
    z["d"]["server_now"] = serde_json::Value::Null;
    assert_eq!(a, z);
    let ready = ready_of(&json);
    assert_eq!(ready.people.len(), 12);
    assert_eq!(ready.servers.len(), 2);
    // what the level costs, on its own (best of a few runs)
    let level = pulse_server::gateway::socket::READY_ZSTD_LEVEL;
    let took = (0..5)
        .map(|_| {
            let started = Instant::now();
            zstd::bulk::compress(t.as_bytes(), level).unwrap();
            started.elapsed()
        })
        .min()
        .unwrap();
    eprintln!(
        "Ready for 12 people / 2 servers / 15 conversations: {} bytes JSON, {} bytes zstd (level {}), {:.1}x; \
         compressing took {took:?}",
        packed.json_bytes,
        b.len(),
        level,
        packed.json_bytes as f64 / b.len() as f64,
    );
    // the alternatives, for the record (READY_ZSTD_LEVEL's comment)
    for other in [1, 9, 19] {
        let started = Instant::now();
        let n = zstd::bulk::compress(t.as_bytes(), other).unwrap().len();
        eprintln!("  level {other}: {n} bytes in {:?}", started.elapsed());
    }
    assert!(
        b.len() * 4 < packed.json_bytes,
        "zstd should shrink Ready a lot"
    );
}
