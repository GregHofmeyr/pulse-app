//! Per-game build notes templates (#626): any member sets or clears a game's template; its members hear of it; a
//! build saved with notes that are just its game's template is saved with none.
mod common;

use common::*;
use pulse_protocol::gateway::Event;
use pulse_protocol::ids::{ChannelId, GameId, ServerId, UserId};
use pulse_protocol::rest::{Channel, Game, Message};
use serde_json::json;

/// alex owns the server; sam is in it; kim isn't.
struct World {
    app: TestApp,
    alex: (UserId, String),
    sam: (UserId, String),
    kim: String,
    server: ServerId,
    ch: ChannelId,
}

async fn world() -> World {
    let app = spawn().await;
    let alex = register(&app, "alex").await;
    let sam = register(&app, "sam").await;
    let (_, kim) = register(&app, "kim").await;
    let s = create_server(&app, &alex.1, "Main").await;
    assert_eq!(join_server(&app, &sam.1, s.id).await.status(), 200);
    let r = post_json(
        &app,
        &alex.1,
        &format!("/servers/{}/channels", s.id),
        json!({ "kind": "builds", "name": "builds" }),
    )
    .await;
    let ch = r.json::<Channel>().await.unwrap().id;
    World {
        app,
        alex,
        sam,
        kim,
        server: s.id,
        ch,
    }
}

const TEMPLATE: &str = "**Descendant:**\n**Weapon:**\n**Reactor:**";

impl World {
    async fn game(&self, name: &str) -> GameId {
        let r = post_json(
            &self.app,
            &self.alex.1,
            &format!("/servers/{}/games", self.server),
            json!({ "name": name }),
        )
        .await;
        r.json::<Game>().await.unwrap().id
    }

    async fn set(&self, token: &str, game: GameId, body: serde_json::Value) -> reqwest::Response {
        self.app
            .http
            .put(self.app.url(&format!("/games/{game}/build-template")))
            .bearer_auth(token)
            .json(&body)
            .send()
            .await
            .unwrap()
    }

    async fn build(&self, body: serde_json::Value) -> Message {
        let r = post_json(
            &self.app,
            &self.alex.1,
            &format!("/channels/{}/builds", self.ch),
            body,
        )
        .await;
        assert_eq!(r.status(), 200, "create build");
        r.json().await.unwrap()
    }
}

#[tokio::test]
async fn any_member_sets_and_clears_a_template() {
    let w = world().await;
    let g = w.game("The First Descendant").await;
    let mut alex_ws = hello(&w.app, &w.alex.1).await.0;
    let r = w
        .set(&w.sam.1, g, json!({ "body": format!("\n{TEMPLATE}\n\n") }))
        .await;
    assert_eq!(r.status(), 200);
    let game: Game = r.json().await.unwrap();
    assert_eq!(game.build_template.as_deref(), Some(TEMPLATE), "trimmed");
    assert_eq!(game.build_template_by, Some(w.sam.0));
    assert!(game.build_template_at.is_some());
    let heard = wait_for(&mut alex_ws, |e| matches!(e, Event::GameUpdated { .. })).await;
    let Event::GameUpdated { game: heard } = heard else {
        unreachable!()
    };
    assert_eq!(heard, game);
    // Ready carries it
    let (_, ready) = hello(&w.app, &w.alex.1).await;
    let got = ready.games.iter().find(|x| x.id == g).unwrap();
    assert_eq!(got.build_template.as_deref(), Some(TEMPLATE));
    // blank (or none) clears it
    let r = w.set(&w.alex.1, g, json!({ "body": "  \n " })).await;
    let game: Game = r.json().await.unwrap();
    assert_eq!(game.build_template, None);
    assert_eq!(game.build_template_by, Some(w.alex.0));
    let r = w.set(&w.alex.1, g, json!({ "body": TEMPLATE })).await;
    assert_eq!(r.status(), 200);
    let r = w.set(&w.alex.1, g, json!({})).await;
    assert_eq!(r.json::<Game>().await.unwrap().build_template, None);
}

#[tokio::test]
async fn a_template_is_at_most_1000_characters() {
    let w = world().await;
    let g = w.game("Chess").await;
    let r = w
        .set(&w.alex.1, g, json!({ "body": "x".repeat(1001) }))
        .await;
    assert_eq!(r.status(), 400);
    let r = w
        .set(&w.alex.1, g, json!({ "body": "é".repeat(1000) }))
        .await;
    assert_eq!(r.status(), 200);
}

#[tokio::test]
async fn outsiders_cant_set_a_template_or_hear_of_one() {
    let w = world().await;
    let g = w.game("Chess").await;
    let mut kim_ws = hello(&w.app, &w.kim).await.0;
    let r = w.set(&w.kim, g, json!({ "body": TEMPLATE })).await;
    assert_eq!(
        r.status(),
        404,
        "a game of a server you're not in, as any of its things"
    );
    let r = w
        .set(&w.alex.1, GameId::new(), json!({ "body": TEMPLATE }))
        .await;
    assert_eq!(r.status(), 404);
    assert_eq!(
        w.set(&w.alex.1, g, json!({ "body": TEMPLATE }))
            .await
            .status(),
        200
    );
    // kim hears nothing of it: the next frame times out without a GameUpdated
    loop {
        match next_frame(&mut kim_ws).await {
            Some(pulse_protocol::gateway::ServerFrame::Event(Event::GameUpdated { .. })) => {
                panic!("an outsider heard of the template")
            }
            Some(_) => continue,
            None => break,
        }
    }
}

#[tokio::test]
async fn notes_left_as_the_template_are_no_notes() {
    let w = world().await;
    let g = w.game("The First Descendant").await;
    assert_eq!(
        w.set(&w.alex.1, g, json!({ "body": TEMPLATE }))
            .await
            .status(),
        200
    );
    // untouched (give or take the ends): saved with none
    let m = w
        .build(json!({ "title": "Raven", "notes": format!("{TEMPLATE}\n") }))
        .await;
    assert_eq!(
        m.build.as_ref().unwrap().notes.as_deref(),
        Some(TEMPLATE),
        "no game: kept"
    );
    let m = w
        .build(json!({ "title": "Raven", "game_id": g, "notes": format!("  {TEMPLATE}\n") }))
        .await;
    let b = m.build.as_ref().unwrap();
    assert_eq!(b.notes, None);
    assert_eq!(m.content, "Raven\nThe First Descendant");
    // filled in: kept
    let filled = format!("{TEMPLATE} Enhanced Cells");
    let m2 = w
        .build(json!({ "title": "Haze", "game_id": g, "notes": filled }))
        .await;
    assert_eq!(
        m2.build.as_ref().unwrap().notes.as_deref(),
        Some(filled.as_str())
    );
    // an edit that leaves the game as it is and the notes as the template: none
    let r = w
        .app
        .http
        .put(w.app.url(&format!("/builds/{}", m2.id)))
        .bearer_auth(&w.alex.1)
        .json(&json!({ "title": "Haze", "game": "unchanged", "notes": TEMPLATE }))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    assert_eq!(
        r.json::<Message>().await.unwrap().build.unwrap().notes,
        None
    );
}

/// A quick drop whose game was guessed from its link: the form fills the guessed game's template into its empty notes,
/// and saving that untouched leaves it a quick drop.
#[tokio::test]
async fn a_quick_drop_saved_with_the_template_as_notes_stays_one() {
    let w = world().await;
    let g = w.game("The First Descendant").await;
    assert_eq!(
        w.set(&w.alex.1, g, json!({ "body": TEMPLATE }))
            .await
            .status(),
        200
    );
    let m = w.build(json!({ "title": "Raven" })).await;
    sqlx::query("UPDATE builds SET game_id = ?, game_guessed = 1 WHERE message_id = ?")
        .bind(g.to_string())
        .bind(m.id.to_string())
        .execute(&w.app.db)
        .await
        .unwrap();
    let edit = |notes: String| {
        w.app
            .http
            .put(w.app.url(&format!("/builds/{}", m.id)))
            .bearer_auth(&w.alex.1)
            .json(&json!({ "title": "Raven", "game": "unchanged", "notes": notes }))
            .send()
    };
    let b = edit(TEMPLATE.into())
        .await
        .unwrap()
        .json::<Message>()
        .await
        .unwrap()
        .build
        .unwrap();
    assert_eq!((b.notes, b.quick_drop, b.game_guessed), (None, true, true));
    // notes written into it end the quick drop as any notes do
    let b = edit(format!("{TEMPLATE} Bunny"))
        .await
        .unwrap()
        .json::<Message>()
        .await
        .unwrap()
        .build
        .unwrap();
    assert!(!b.quick_drop);
}
