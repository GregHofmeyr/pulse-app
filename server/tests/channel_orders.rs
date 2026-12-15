//! Your own channel list order (#304): per person and server, in Ready and `ChannelOrderChanged`, never anyone
//! else's; it never touches the server's layout (nor its revision); cleaned against the server; members only.
mod common;

use common::*;
use pulse_protocol::rest::{Category, ChannelOrder, ServerLayout};
use serde_json::{Value, json};

async fn call(
    app: &TestApp,
    method: reqwest::Method,
    token: &str,
    path: &str,
    body: Option<Value>,
) -> reqwest::Response {
    let mut r = app.http.request(method, app.url(path)).bearer_auth(token);
    if let Some(b) = body {
        r = r.json(&b);
    }
    r.send().await.unwrap()
}

async fn ready_orders(app: &TestApp, user: pulse_protocol::ids::UserId) -> Vec<ChannelOrder> {
    pulse_server::gateway::socket::build_ready(&app.db, &app.voice, &app.streams, &app.hub, user)
        .await
        .unwrap()
        .channel_orders
}

async fn layout(app: &TestApp, user: pulse_protocol::ids::UserId) -> ServerLayout {
    pulse_server::gateway::socket::build_ready(&app.db, &app.voice, &app.streams, &app.hub, user)
        .await
        .unwrap()
        .layouts
        .remove(0)
}

#[tokio::test]
async fn your_order_is_yours_and_leaves_the_servers_alone() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let (sam_id, sam) = register(&app, "sam").await;
    let (_, jo) = register(&app, "jo").await;
    let s = create_server(&app, &alex, "Main").await;
    let r = join_server(&app, &sam, s.id).await;
    assert_eq!(r.status(), 200);
    let general = general(&app, &alex, s.id).await;
    let r = post_json(
        &app,
        &alex,
        &format!("/servers/{}/categories", s.id),
        json!({ "name": "Games" }),
    )
    .await;
    let games: Category = r.json().await.unwrap();
    let r = post_json(
        &app,
        &alex,
        &format!("/servers/{}/channels", s.id),
        json!({ "kind": "text", "name": "memes", "category_id": games.id }),
    )
    .await;
    let memes: pulse_protocol::rest::Channel = r.json().await.unwrap();
    let before = layout(&app, alex_id).await;
    let path = format!("/me/channel-orders/{}", s.id);

    // sam puts #memes on top, above the categories, Games first; nonsense ids are dropped, repeats kept once
    let r = call(
        &app,
        reqwest::Method::PUT,
        &sam,
        &path,
        Some(json!({
            "uncategorised": [memes.id, memes.id, pulse_protocol::ids::ChannelId::new()],
            "categories": [
                { "id": games.id, "channels": [general.id] },
                { "id": pulse_protocol::ids::CategoryId::new(), "channels": [] },
            ],
        })),
    )
    .await;
    assert_eq!(r.status(), 200);
    let kept: ChannelOrder = r.json().await.unwrap();
    assert_eq!(kept.uncategorised, vec![memes.id]);
    assert_eq!(kept.categories.len(), 1);
    assert_eq!(kept.categories[0].id, games.id);
    assert_eq!(kept.categories[0].channels, vec![general.id]);

    // sam's Ready has it; alex's doesn't; the server's layout and revision are as they were
    assert_eq!(ready_orders(&app, sam_id).await, vec![kept]);
    assert!(ready_orders(&app, alex_id).await.is_empty());
    let after = layout(&app, alex_id).await;
    assert_eq!(after.revision, before.revision);
    assert_eq!(after.categories, before.categories);

    // jo isn't in the server: as if it weren't there
    let r = call(
        &app,
        reqwest::Method::PUT,
        &jo,
        &path,
        Some(json!({ "uncategorised": [], "categories": [] })),
    )
    .await;
    assert_eq!(r.status(), 404);

    // reset: back to the server's order
    let r = call(&app, reqwest::Method::DELETE, &sam, &path, None).await;
    assert_eq!(r.status(), 204);
    assert!(ready_orders(&app, sam_id).await.is_empty());
}

/// Hidden channels (#426): kept with your order, cleaned like it (this server's live, unarchived channels, each once)
/// but as their own list, so a hidden channel keeps its place; an order may hide and name nothing else; older apps
/// (no `hidden` in the body) and bodies stored before #426 still work.
#[tokio::test]
async fn hidden_channels_are_cleaned_and_kept_apart_from_the_order() {
    let app = spawn().await;
    let (_, alex) = register(&app, "alex").await;
    let (sam_id, sam) = register(&app, "sam").await;
    let s = create_server(&app, &alex, "Main").await;
    assert_eq!(join_server(&app, &sam, s.id).await.status(), 200);
    let elsewhere = create_server(&app, &alex, "Other").await;
    let theirs = general(&app, &alex, elsewhere.id).await;
    let general = general(&app, &alex, s.id).await;
    let mk = async |name: &str| -> pulse_protocol::rest::Channel {
        post_json(
            &app,
            &alex,
            &format!("/servers/{}/channels", s.id),
            json!({ "kind": "text", "name": name }),
        )
        .await
        .json()
        .await
        .unwrap()
    };
    let memes = mk("memes").await;
    let old = mk("old").await;
    let r = call(
        &app,
        reqwest::Method::PUT,
        &alex,
        &format!("/channels/{}/archive", old.id),
        None,
    )
    .await;
    assert_eq!(r.status(), 200);
    let path = format!("/me/channel-orders/{}", s.id);

    // only hiding: nothing else named, so the list keeps the server's order
    let r = call(
        &app,
        reqwest::Method::PUT,
        &sam,
        &path,
        Some(json!({
            "uncategorised": [],
            "categories": [],
            "hidden": [memes.id, memes.id, old.id, theirs.id, pulse_protocol::ids::ChannelId::new()],
        })),
    )
    .await;
    assert_eq!(r.status(), 200);
    let kept: ChannelOrder = r.json().await.unwrap();
    assert!(kept.uncategorised.is_empty() && kept.categories.is_empty());
    assert_eq!(kept.hidden, vec![memes.id]);
    assert_eq!(ready_orders(&app, sam_id).await, vec![kept]);

    // a hidden channel may be in the order too (its place, for when it comes back)
    let r = call(
        &app,
        reqwest::Method::PUT,
        &sam,
        &path,
        Some(json!({ "uncategorised": [memes.id, general.id], "categories": [], "hidden": [memes.id] })),
    )
    .await;
    let kept: ChannelOrder = r.json().await.unwrap();
    assert_eq!(kept.uncategorised, vec![memes.id, general.id]);
    assert_eq!(kept.hidden, vec![memes.id]);

    // an older app sends no `hidden`: none kept
    let r = call(
        &app,
        reqwest::Method::PUT,
        &sam,
        &path,
        Some(json!({ "uncategorised": [general.id], "categories": [] })),
    )
    .await;
    assert_eq!(r.status(), 200);
    let kept: ChannelOrder = r.json().await.unwrap();
    assert!(kept.hidden.is_empty());

    // a body stored before #426 reads as hiding nothing
    sqlx::query("UPDATE channel_orders SET body = ? WHERE user_id = ?")
        .bind(format!(
            r#"{{"uncategorised":["{}"],"categories":[]}}"#,
            general.id
        ))
        .bind(sam_id.to_string())
        .execute(&app.db)
        .await
        .unwrap();
    let orders = ready_orders(&app, sam_id).await;
    assert_eq!(orders[0].uncategorised, vec![general.id]);
    assert!(orders[0].hidden.is_empty());
}
