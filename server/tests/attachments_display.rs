//! Display copies of images (B1): the client uploads an image's ≤864 px copy beside the original; the message shows it
//! and the viewer and saving use the original. Older clients (no copy) and copies that don't arrive keep working.
mod common;

use common::*;
use pulse_protocol::ids::{AttachmentId, ChannelId, MessageId};
use pulse_protocol::rest::{AttachmentUpload, AttachmentUrl, Channel};
use serde_json::{Value, json};

struct World {
    app: TestApp,
    alex: String,
    sam: String,
    text: Channel,
}

async fn world() -> World {
    let app = spawn().await;
    let (_, alex) = register(&app, "alex").await;
    let (_, sam) = register(&app, "sam").await;
    let s = create_server(&app, &alex, "Main").await;
    assert_eq!(join_server(&app, &sam, s.id).await.status(), 200);
    let text = general(&app, &alex, s.id).await;
    World {
        app,
        alex,
        sam,
        text,
    }
}

/// A WebP header padded out (the server checks only the signature and, for a copy, its canvas size).
fn webp(len: usize, fill: u8) -> Vec<u8> {
    let mut b = b"RIFF\0\0\0\0WEBPVP8 ".to_vec();
    b.resize(len.max(16), fill);
    b
}

/// An extended (VP8X) WebP header for a `w`×`h` canvas, padded out to `len`.
fn sized(len: usize, w: u32, h: u32) -> Vec<u8> {
    let mut b = b"RIFF\0\0\0\0WEBPVP8X".to_vec();
    b.extend_from_slice(&[10, 0, 0, 0, 0, 0, 0, 0]);
    b.extend_from_slice(&(w - 1).to_le_bytes()[..3]);
    b.extend_from_slice(&(h - 1).to_le_bytes()[..3]);
    b.resize(len.max(30), 2);
    b
}

/// The copy of a 3000×2000 image, as the client makes it.
fn copy(len: usize) -> Vec<u8> {
    sized(len, 864, 576)
}

async fn start(app: &TestApp, token: &str, channel: ChannelId, body: Value) -> AttachmentUpload {
    let r = post_json(
        app,
        token,
        &format!("/channels/{channel}/attachments"),
        body,
    )
    .await;
    assert_eq!(r.status(), 200);
    r.json().await.unwrap()
}

async fn put(url: &str, content_type: &str, bytes: &[u8]) {
    let r = reqwest::Client::new()
        .put(url)
        .header("content-type", content_type)
        .body(bytes.to_vec())
        .send()
        .await
        .unwrap();
    assert!(r.status().is_success(), "PUT {}", r.status());
}

async fn send(app: &TestApp, token: &str, channel: ChannelId, ids: &[AttachmentId]) -> MessageId {
    let r = post_json(
        app,
        token,
        &format!("/channels/{channel}/messages"),
        json!({ "content": "", "attachments": ids }),
    )
    .await;
    assert_eq!(r.status(), 200);
    r.json::<Value>().await.unwrap()["id"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap()
}

async fn urls(app: &TestApp, token: &str, message: MessageId) -> Vec<AttachmentUrl> {
    let r = app
        .http
        .get(app.url(&format!("/messages/{message}/attachments/urls")))
        .bearer_auth(token)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    r.json().await.unwrap()
}

async fn get(url: &str) -> Vec<u8> {
    reqwest::get(url)
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap()
        .to_vec()
}

async fn display_size(app: &TestApp, id: AttachmentId) -> Option<i64> {
    sqlx::query_scalar("SELECT display_size FROM attachments WHERE id = ?")
        .bind(id.to_string())
        .fetch_one(&app.db)
        .await
        .unwrap()
}

async fn key_of(app: &TestApp, id: AttachmentId) -> String {
    sqlx::query_scalar("SELECT key FROM attachments WHERE id = ?")
        .bind(id.to_string())
        .fetch_one(&app.db)
        .await
        .unwrap()
}

fn s3(app: &TestApp) -> &pulse_server::testing::fake_s3::FakeS3 {
    app.s3.as_ref().unwrap()
}

/// Start an image with a display copy and PUT both.
async fn image_with_copy(w: &World, original: &[u8], copy: &[u8]) -> AttachmentId {
    let up = start(
        &w.app,
        &w.alex,
        w.text.id,
        json!({ "name": "shot.webp", "size": original.len(), "content_type": "image/webp",
                "width": 3000, "height": 2000, "display_size": copy.len() }),
    )
    .await;
    put(up.url.as_deref().unwrap(), &up.content_type, original).await;
    put(
        up.display_url.as_deref().expect("a display upload"),
        &up.content_type,
        copy,
    )
    .await;
    up.id
}

#[tokio::test]
async fn the_display_copy_is_signed_beside_the_original() {
    let w = world().await;
    let (original, copy) = (webp(4000, 1), copy(900));
    let id = image_with_copy(&w, &original, &copy).await;
    let key = key_of(&w.app, id).await;
    assert_eq!(
        s3(&w.app)
            .object(&format!("attachments/{key}.display"))
            .unwrap()
            .0,
        copy
    );
    let m = send(&w.app, &w.alex, w.text.id, &[id]).await;
    assert_eq!(display_size(&w.app, id).await, Some(900));
    // anyone in the chat gets both links: the copy to show, the original to open and save
    let got = urls(&w.app, &w.sam, m).await;
    assert_eq!(got.len(), 1);
    let display = got[0].display_url.as_deref().unwrap();
    assert!(
        reqwest::Url::parse(display)
            .unwrap()
            .path()
            .ends_with(&format!("/attachments/{key}.display")),
        "{display}"
    );
    assert_eq!(get(display).await, copy);
    assert_eq!(get(got[0].url.as_deref().unwrap()).await, original);
}

#[tokio::test]
async fn an_older_client_without_a_copy_works_as_before() {
    let w = world().await;
    let original = webp(4000, 1);
    let up = start(
        &w.app,
        &w.alex,
        w.text.id,
        json!({ "name": "a.webp", "size": original.len(), "content_type": "image/webp" }),
    )
    .await;
    assert_eq!(up.display_url, None);
    // and the answer has no display field at all, for the strictest old parser
    put(up.url.as_deref().unwrap(), &up.content_type, &original).await;
    let m = send(&w.app, &w.alex, w.text.id, &[up.id]).await;
    let r = w
        .app
        .http
        .get(w.app.url(&format!("/messages/{m}/attachments/urls")))
        .bearer_auth(&w.sam)
        .send()
        .await
        .unwrap();
    let raw: Value = r.json().await.unwrap();
    assert!(raw[0].get("display_url").is_none(), "{raw}");
    assert!(raw[0]["url"].is_string());
}

#[tokio::test]
async fn a_copy_that_never_arrived_is_forgotten_and_the_send_goes_through() {
    let w = world().await;
    let original = webp(4000, 1);
    // announced, never PUT
    let up = start(
        &w.app,
        &w.alex,
        w.text.id,
        json!({ "name": "a.webp", "size": original.len(), "content_type": "image/webp",
                "width": 3000, "height": 2000, "display_size": 500 }),
    )
    .await;
    assert!(up.display_url.is_some());
    put(up.url.as_deref().unwrap(), &up.content_type, &original).await;
    let m = send(&w.app, &w.alex, w.text.id, &[up.id]).await;
    assert_eq!(display_size(&w.app, up.id).await, None);
    assert_eq!(urls(&w.app, &w.sam, m).await[0].display_url, None);

    // the wrong byte size, not a WebP, too big a picture, or another shape: forgotten too, and its object deleted
    for bad in [
        copy(400),
        vec![9u8; 500],
        sized(500, 1200, 800),
        sized(500, 864, 700),
    ] {
        let up = start(
            &w.app,
            &w.alex,
            w.text.id,
            json!({ "name": "b.webp", "size": original.len(), "content_type": "image/webp",
                    "width": 3000, "height": 2000, "display_size": 500 }),
        )
        .await;
        put(up.url.as_deref().unwrap(), &up.content_type, &original).await;
        // the signed PUT is for exactly 500 bytes: another length is stored straight in the fake store
        let key = key_of(&w.app, up.id).await;
        s3(&w.app).put_raw(&format!("attachments/{key}.display"), bad);
        let m = send(&w.app, &w.alex, w.text.id, &[up.id]).await;
        assert_eq!(display_size(&w.app, up.id).await, None);
        assert_eq!(urls(&w.app, &w.sam, m).await[0].display_url, None);
        assert!(
            s3(&w.app)
                .object(&format!("attachments/{key}.display"))
                .is_none()
        );
    }
}

#[tokio::test]
async fn only_kept_images_take_a_copy() {
    let w = world().await;
    let t = &w.alex;
    let ch = w.text.id;
    let cases = [
        // not an image
        json!({ "name": "a.txt", "size": 4000, "content_type": "text/plain", "display_size": 500 }),
        // view-once: nobody may keep a second copy of it
        json!({ "name": "a.webp", "size": 4000, "content_type": "image/webp", "display_size": 500, "view_once": true }),
        // a temporary send (big, goes up in parts, expires)
        json!({ "name": "big.webp", "size": 60u64 * 1024 * 1024, "content_type": "image/webp", "display_size": 500, "temp_days": 1 }),
        // bigger than the image, or empty
        json!({ "name": "a.webp", "size": 4000, "content_type": "image/webp", "display_size": 4001 }),
        json!({ "name": "a.webp", "size": 4000, "content_type": "image/webp", "display_size": 0 }),
    ];
    for body in cases {
        let up = start(&w.app, t, ch, body.clone()).await;
        assert_eq!(up.display_url, None, "{body}");
        assert_eq!(display_size(&w.app, up.id).await, None, "{body}");
    }
}

#[tokio::test]
async fn deleting_cancelling_and_sweeping_take_the_copy_too() {
    let w = world().await;
    let (original, copy) = (webp(4000, 1), copy(900));
    let all_gone = |app: &TestApp, key: &str| {
        s3(app).object(&format!("attachments/{key}")).is_none()
            && s3(app)
                .object(&format!("attachments/{key}.display"))
                .is_none()
    };

    // deleting the message
    let id = image_with_copy(&w, &original, &copy).await;
    let key = key_of(&w.app, id).await;
    let m = send(&w.app, &w.alex, w.text.id, &[id]).await;
    let r = w
        .app
        .http
        .delete(w.app.url(&format!("/messages/{m}")))
        .bearer_auth(&w.alex)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 204);
    assert!(all_gone(&w.app, &key));

    // cancelling the upload
    let id = image_with_copy(&w, &original, &copy).await;
    let key = key_of(&w.app, id).await;
    let r = w
        .app
        .http
        .delete(w.app.url(&format!("/attachment-uploads/{id}")))
        .bearer_auth(&w.alex)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 204);
    assert!(all_gone(&w.app, &key));

    // never sent: the sweep
    let id = image_with_copy(&w, &original, &copy).await;
    let key = key_of(&w.app, id).await;
    sqlx::query("UPDATE attachments SET created_at = ?")
        .bind(pulse_server::db::stamp(
            jiff::Timestamp::now() - jiff::SignedDuration::from_hours(26),
        ))
        .execute(&w.app.db)
        .await
        .unwrap();
    let r = pulse_server::attachments::sweep::run(&w.app.state(), jiff::Timestamp::now())
        .await
        .unwrap();
    assert_eq!(r.pending, 1);
    assert!(all_gone(&w.app, &key));
}

#[tokio::test]
async fn a_copy_put_after_the_send_still_goes_with_the_message() {
    let w = world().await;
    let original = webp(4000, 1);
    // announce a copy, send without it (forgotten at the send), then PUT it while its link still works
    let up = start(
        &w.app,
        &w.alex,
        w.text.id,
        json!({ "name": "a.webp", "size": original.len(), "content_type": "image/webp",
                "width": 3000, "height": 2000, "display_size": 900 }),
    )
    .await;
    put(up.url.as_deref().unwrap(), &up.content_type, &original).await;
    let m = send(&w.app, &w.alex, w.text.id, &[up.id]).await;
    assert_eq!(display_size(&w.app, up.id).await, None);
    let key = key_of(&w.app, up.id).await;
    put(
        up.display_url.as_deref().unwrap(),
        &up.content_type,
        &copy(900),
    )
    .await;
    assert!(
        s3(&w.app)
            .object(&format!("attachments/{key}.display"))
            .is_some()
    );
    // deleting the message takes it too, though the row never counted it
    let r = w
        .app
        .http
        .delete(w.app.url(&format!("/messages/{m}")))
        .bearer_auth(&w.alex)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 204);
    assert!(
        s3(&w.app)
            .object(&format!("attachments/{key}.display"))
            .is_none()
    );
    assert!(s3(&w.app).object(&format!("attachments/{key}")).is_none());
}

#[tokio::test]
async fn a_forward_shows_the_originals_display_copy() {
    let w = world().await;
    let id = image_with_copy(&w, &webp(4000, 1), &copy(900)).await;
    let m = send(&w.app, &w.alex, w.text.id, &[id]).await;
    let (kim_id, kim) = register(&w.app, "kim").await;
    let dm = create_dm(&w.app, &w.sam, &[kim_id]).await;
    let r = post_json(
        &w.app,
        &w.sam,
        &format!("/messages/{m}/forward"),
        json!({ "channel_id": dm.id }),
    )
    .await;
    assert_eq!(r.status(), 200);
    let fwd: MessageId = r.json::<Value>().await.unwrap()["id"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    let got = urls(&w.app, &kim, fwd).await;
    assert_eq!(got.len(), 1);
    assert_eq!(get(got[0].display_url.as_deref().unwrap()).await, copy(900));
}

#[tokio::test]
async fn the_storage_report_counts_display_copies() {
    let w = world().await;
    let id = image_with_copy(&w, &webp(4000, 1), &copy(900)).await;
    send(&w.app, &w.alex, w.text.id, &[id]).await;
    let usage = pulse_server::attachments::storage::usage(&w.app.db)
        .await
        .unwrap();
    let kept = usage.iter().find(|k| k.label == "attachments").unwrap();
    assert_eq!((kept.count, kept.bytes), (1, 4900));
}
