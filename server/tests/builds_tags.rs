//! Build tags (#624): set by a build's author, one spelling per channel, filtered (AND) and counted in the panel with
//! every other filter applied but their own, and found by search.
mod common;

use common::*;
use pulse_protocol::ids::{ChannelId, GameId, MessageId, ServerId, UserId};
use pulse_protocol::rest::{BuildFacets, Channel, Message};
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
    let ch = builds_channel(&app, &alex.1, s.id, "builds").await;
    World {
        app,
        alex,
        sam,
        kim,
        server: s.id,
        ch,
    }
}

async fn builds_channel(app: &TestApp, token: &str, server: ServerId, name: &str) -> ChannelId {
    let r = post_json(
        app,
        token,
        &format!("/servers/{server}/channels"),
        json!({ "kind": "builds", "name": name }),
    )
    .await;
    assert_eq!(r.status(), 200);
    r.json::<Channel>().await.unwrap().id
}

impl World {
    async fn post(&self, ch: ChannelId, token: &str, body: serde_json::Value) -> reqwest::Response {
        post_json(&self.app, token, &format!("/channels/{ch}/builds"), body).await
    }

    async fn build(&self, token: &str, body: serde_json::Value) -> Message {
        let r = self.post(self.ch, token, body).await;
        assert_eq!(r.status(), 200, "create build");
        r.json().await.unwrap()
    }

    async fn put(&self, token: &str, id: MessageId, body: serde_json::Value) -> reqwest::Response {
        self.app
            .http
            .put(self.app.url(&format!("/builds/{id}")))
            .bearer_auth(token)
            .json(&body)
            .send()
            .await
            .unwrap()
    }

    async fn edit(&self, id: MessageId, body: serde_json::Value) -> Message {
        let r = self.put(&self.alex.1, id, body).await;
        assert_eq!(r.status(), 200, "edit build");
        r.json().await.unwrap()
    }

    async fn get(&self, id: MessageId) -> Message {
        get_json(&self.app, &self.alex.1, &format!("/builds/{id}")).await
    }

    async fn game(&self, name: &str) -> GameId {
        let r = post_json(
            &self.app,
            &self.alex.1,
            &format!("/servers/{}/games", self.server),
            json!({ "name": name }),
        )
        .await;
        r.json::<pulse_protocol::rest::Game>().await.unwrap().id
    }

    async fn list(&self, query: &str) -> Vec<MessageId> {
        let v: Vec<Message> = get_json(
            &self.app,
            &self.alex.1,
            &format!("/channels/{}/builds{query}", self.ch),
        )
        .await;
        v.into_iter().map(|m| m.id).collect()
    }

    async fn facets(&self, query: &str) -> BuildFacets {
        get_json(
            &self.app,
            &self.sam.1,
            &format!("/channels/{}/builds/facets{query}", self.ch),
        )
        .await
    }
}

fn tags(m: &Message) -> Vec<String> {
    m.build.as_ref().unwrap().tags.clone()
}

async fn message_of(r: reqwest::Response) -> String {
    let v: serde_json::Value = r.json().await.unwrap();
    v["message"].as_str().unwrap_or_default().to_string()
}

fn sorted(mut v: Vec<MessageId>) -> Vec<MessageId> {
    v.sort();
    v
}

#[tokio::test]
async fn a_build_is_saved_with_its_tags_in_order() {
    let w = world().await;
    let m = w
        .build(
            &w.alex.1,
            json!({ "title": "Raven crit", "tags": [" boss ", "end   game", "Boss"] }),
        )
        .await;
    assert_eq!(
        tags(&m),
        vec!["boss", "end game"],
        "trimmed, a repeat dropped"
    );
    assert_eq!(m.content, "Raven crit\nboss end game");
    let b = m.build.as_ref().unwrap();
    assert!(!b.quick_drop, "tags are a detail the author added");
    // a build with none has none, and they're absent from the JSON
    let plain = w.build(&w.alex.1, json!({ "title": "Plain" })).await;
    assert!(tags(&plain).is_empty());
    let raw: serde_json::Value =
        get_json(&w.app, &w.alex.1, &format!("/builds/{}", plain.id)).await;
    assert!(raw["build"].get("tags").is_none());
}

#[tokio::test]
async fn an_edit_sets_reorders_and_clears_tags_and_an_old_clients_edit_keeps_them() {
    let w = world().await;
    let m = w
        .build(
            &w.alex.1,
            json!({ "title": "Raven", "tags": ["boss", "farming"] }),
        )
        .await;
    let e = w
        .edit(
            m.id,
            json!({ "title": "Raven", "tags": ["farming", "boss", "pvp"] }),
        )
        .await;
    assert_eq!(tags(&e), vec!["farming", "boss", "pvp"]);
    assert_eq!(e.content, "Raven\nfarming boss pvp");
    // an older client's edit (no `tags`) keeps them, and the search text still has them
    let e = w
        .edit(m.id, json!({ "title": "Raven v2", "notes": "swap" }))
        .await;
    assert_eq!(tags(&e), vec!["farming", "boss", "pvp"]);
    assert_eq!(e.content, "Raven v2\nswap\nfarming boss pvp");
    // empty clears them
    let e = w
        .edit(m.id, json!({ "title": "Raven v2", "tags": [] }))
        .await;
    assert!(tags(&e).is_empty());
    assert_eq!(e.content, "Raven v2");
    assert_eq!(
        count(&w.app, "SELECT COUNT(*) FROM build_tags").await,
        0,
        "no rows left"
    );
}

#[tokio::test]
async fn only_the_author_changes_tags() {
    let w = world().await;
    let m = w
        .build(&w.alex.1, json!({ "title": "Raven", "tags": ["boss"] }))
        .await;
    let r = w
        .put(
            &w.sam.1,
            m.id,
            json!({ "title": "Raven", "tags": ["mine"] }),
        )
        .await;
    assert_eq!(r.status(), 403);
    let r = w
        .put(&w.kim, m.id, json!({ "title": "Raven", "tags": ["mine"] }))
        .await;
    assert_eq!(r.status(), 404);
    assert_eq!(tags(&w.get(m.id).await), vec!["boss"]);
}

#[tokio::test]
async fn tag_limits_are_checked() {
    let w = world().await;
    let nine: Vec<String> = (0..9).map(|i| format!("t{i}")).collect();
    for (body, want) in [
        (json!({ "title": "x", "tags": nine }), "Up to 8 tags."),
        (
            json!({ "title": "x", "tags": ["x".repeat(25)] }),
            "Tags can be up to 24 characters.",
        ),
        (
            json!({ "title": "x", "tags": ["a,b"] }),
            "Tags can have letters, digits, spaces and - + ' . only.",
        ),
        (
            json!({ "title": "x", "tags": ["#boss"] }),
            "Tags can have letters, digits, spaces and - + ' . only.",
        ),
        (
            json!({ "title": "x", "tags": ["  "] }),
            "A tag can't be blank.",
        ),
    ] {
        let r = w.post(w.ch, &w.alex.1, body).await;
        assert_eq!(r.status(), 400);
        assert_eq!(message_of(r).await, want);
    }
    // eight, with nine given where one repeats, is fine
    let mut eight: Vec<String> = (0..8).map(|i| format!("t{i}")).collect();
    eight.push("T0".into());
    let m = w
        .build(&w.alex.1, json!({ "title": "x", "tags": eight }))
        .await;
    assert_eq!(tags(&m).len(), 8);
    // an edit is checked the same way
    let r = w
        .put(&w.alex.1, m.id, json!({ "title": "x", "tags": ["a,b"] }))
        .await;
    assert_eq!(r.status(), 400);
}

#[tokio::test]
async fn a_tag_takes_the_channels_spelling() {
    let w = world().await;
    w.build(&w.alex.1, json!({ "title": "A", "tags": ["PvP"] }))
        .await;
    let m = w
        .build(&w.sam.1, json!({ "title": "B", "tags": ["pvp", "Boss"] }))
        .await;
    assert_eq!(tags(&m), vec!["PvP", "Boss"]);
    assert_eq!(m.content, "B\nPvP Boss");
    // the build's own earlier spelling doesn't count: an edit of the only build with it may respell it
    let only = w
        .build(&w.alex.1, json!({ "title": "C", "tags": ["farming"] }))
        .await;
    let e = w
        .edit(only.id, json!({ "title": "C", "tags": ["Farming"] }))
        .await;
    assert_eq!(tags(&e), vec!["Farming"]);
    // another channel spells it its own way
    let other = builds_channel(&w.app, &w.alex.1, w.server, "more").await;
    let r = w
        .post(other, &w.alex.1, json!({ "title": "D", "tags": ["pvp"] }))
        .await;
    assert_eq!(tags(&r.json::<Message>().await.unwrap()), vec!["pvp"]);
}

#[tokio::test]
async fn a_channel_holds_at_most_200_different_tags() {
    let w = world().await;
    let full = w.build(&w.alex.1, json!({ "title": "Full" })).await;
    for i in 0..200 {
        sqlx::query(
            "INSERT INTO build_tags (message_id, channel_id, key, name, position) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(full.id.to_string())
        .bind(w.ch.to_string())
        .bind(format!("t{i}"))
        .bind(format!("t{i}"))
        .bind(i)
        .execute(&w.app.db)
        .await
        .unwrap();
    }
    let r = w
        .post(w.ch, &w.alex.1, json!({ "title": "x", "tags": ["new"] }))
        .await;
    assert_eq!(r.status(), 400);
    assert_eq!(message_of(r).await, "This channel has too many tags.");
    // tags the channel already has are fine
    let m = w
        .build(&w.alex.1, json!({ "title": "x", "tags": ["T3", "t7"] }))
        .await;
    assert_eq!(tags(&m), vec!["t3", "t7"]);
}

#[tokio::test]
async fn the_list_filters_by_every_selected_tag() {
    let w = world().await;
    let a = w
        .build(
            &w.alex.1,
            json!({ "title": "A", "tags": ["boss", "farming"] }),
        )
        .await;
    let b = w
        .build(&w.alex.1, json!({ "title": "B", "tags": ["boss"] }))
        .await;
    w.build(&w.alex.1, json!({ "title": "C", "tags": ["farming"] }))
        .await;
    w.build(&w.alex.1, json!({ "title": "D" })).await;
    assert_eq!(sorted(w.list("?tags=boss").await), sorted(vec![a.id, b.id]));
    assert_eq!(
        w.list("?tags=Boss,farming").await,
        vec![a.id],
        "AND, by key"
    );
    assert_eq!(w.list("?tags=boss,nothing").await, Vec::<MessageId>::new());
    assert_eq!(w.list("?tags=").await.len(), 4, "empty is no filter");
    // with a game and words too
    let tfd = w.game("The First Descendant").await;
    let e = w
        .build(
            &w.alex.1,
            json!({ "title": "Haze", "game_id": tfd, "tags": ["boss"] }),
        )
        .await;
    assert_eq!(w.list(&format!("?tags=boss&game={tfd}")).await, vec![e.id]);
    assert_eq!(w.list("?tags=boss&q=haze").await, vec![e.id]);
}

#[tokio::test]
async fn search_finds_a_build_by_its_tag() {
    let w = world().await;
    let m = w
        .build(&w.alex.1, json!({ "title": "Raven", "tags": ["Bunny"] }))
        .await;
    w.build(&w.alex.1, json!({ "title": "Other" })).await;
    assert_eq!(w.list("?q=bunny").await, vec![m.id]);
    let f = w.facets("?q=bunny").await;
    assert_eq!(f.total, 1);
}

#[tokio::test]
async fn facets_count_each_side_under_the_others() {
    let w = world().await;
    let tfd = w.game("The First Descendant").await;
    let wf = w.game("Warframe").await;
    w.build(
        &w.alex.1,
        json!({ "title": "A", "game_id": tfd, "tags": ["boss", "farming"] }),
    )
    .await;
    w.build(
        &w.alex.1,
        json!({ "title": "B", "game_id": tfd, "tags": ["boss"] }),
    )
    .await;
    w.build(
        &w.alex.1,
        json!({ "title": "C", "game_id": wf, "tags": ["farming", "PvP"] }),
    )
    .await;
    w.build(&w.alex.1, json!({ "title": "D", "tags": ["boss"] }))
        .await;
    let archived = w
        .build(&w.alex.1, json!({ "title": "E", "tags": ["old"] }))
        .await;
    let r = w
        .app
        .http
        .put(w.app.url(&format!("/builds/{}/archived", archived.id)))
        .bearer_auth(&w.alex.1)
        .json(&json!({ "archived": true }))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    let counts = |f: &BuildFacets| {
        f.tags
            .iter()
            .map(|t| (t.name.clone(), t.count))
            .collect::<Vec<_>>()
    };
    let games = |f: &BuildFacets| {
        f.games
            .iter()
            .map(|g| (g.game_id, g.count))
            .collect::<Vec<_>>()
    };

    // nothing picked: the whole channel (most used first, then by key; archived ones left out)
    let f = w.facets("").await;
    assert_eq!(f.total, 4);
    assert_eq!(
        counts(&f),
        vec![("boss".into(), 3), ("farming".into(), 2), ("PvP".into(), 1)]
    );
    assert_eq!(games(&f), vec![(tfd, 2), (wf, 1)]);
    // archived ones too when asked
    let f = w.facets("?archived=true").await;
    assert!(counts(&f).contains(&("old".into(), 1)));

    // a game picked: the tags follow it; the games and the total don't
    let f = w.facets(&format!("?game={tfd}")).await;
    assert_eq!(counts(&f), vec![("boss".into(), 2), ("farming".into(), 1)]);
    assert_eq!(games(&f), vec![(tfd, 2), (wf, 1)]);
    assert_eq!(f.total, 4);

    // a tag picked: the games, the total and the other tags follow it
    let f = w.facets("?tags=farming").await;
    assert_eq!(f.total, 2);
    assert_eq!(games(&f), vec![(tfd, 1), (wf, 1)]);
    assert_eq!(
        counts(&f),
        vec![("farming".into(), 2), ("boss".into(), 1), ("PvP".into(), 1)]
    );
    // a game and a tag
    let f = w.facets(&format!("?game={tfd}&tags=farming")).await;
    assert_eq!(counts(&f), vec![("boss".into(), 1), ("farming".into(), 1)]);
    // a picked tag nothing in view has keeps a row, at 0
    let f = w.facets(&format!("?game={wf}&tags=boss")).await;
    assert_eq!(counts(&f), vec![("boss".into(), 0)]);
    let f = w.facets("?tags=unknown").await;
    assert_eq!(counts(&f), vec![("unknown".into(), 0)]);
    assert_eq!(f.total, 0);
}

#[tokio::test]
async fn deleting_a_build_drops_its_tags() {
    let w = world().await;
    let m = w
        .build(&w.alex.1, json!({ "title": "A", "tags": ["boss"] }))
        .await;
    let r = w
        .app
        .http
        .delete(w.app.url(&format!("/builds/{}", m.id)))
        .bearer_auth(&w.alex.1)
        .send()
        .await
        .unwrap();
    assert!(r.status().is_success());
    assert_eq!(count(&w.app, "SELECT COUNT(*) FROM build_tags").await, 0);
    assert!(w.facets("").await.tags.is_empty());
}

#[tokio::test]
async fn the_search_route_finds_builds_by_tag_only_where_you_read() {
    let w = world().await;
    let mine = w
        .build(&w.alex.1, json!({ "title": "A", "tags": ["Boss"] }))
        .await;
    w.build(&w.alex.1, json!({ "title": "B", "tags": ["farming"] }))
        .await;
    // kim's own server, which alex isn't in
    let ks = create_server(&w.app, &w.kim, "Kim's").await;
    let kch = builds_channel(&w.app, &w.kim, ks.id, "builds").await;
    let theirs = w
        .post(kch, &w.kim, json!({ "title": "K", "tags": ["boss"] }))
        .await
        .json::<Message>()
        .await
        .unwrap();
    let hits: Vec<Message> = get_json(&w.app, &w.alex.1, "/builds/search?tag=BOSS").await;
    assert_eq!(hits.iter().map(|m| m.id).collect::<Vec<_>>(), vec![mine.id]);
    let hits: Vec<Message> = get_json(&w.app, &w.kim, "/builds/search?tag=boss").await;
    assert_eq!(
        hits.iter().map(|m| m.id).collect::<Vec<_>>(),
        vec![theirs.id]
    );
    // with words too
    let hits: Vec<Message> = get_json(&w.app, &w.alex.1, "/builds/search?tag=boss&q=zzz").await;
    assert!(hits.is_empty());
}

#[tokio::test]
async fn a_facets_answer_without_tags_parses() {
    // what a server from before tags sent: a client reads it as no tags
    let f: BuildFacets = serde_json::from_value(json!({ "total": 3, "games": [] })).unwrap();
    assert!(f.tags.is_empty());
}

/// Migrations 0095 (tags) and 0096 (templates) on a 0094 database: new tables and columns only, the rows kept.
#[tokio::test]
async fn migrations_0095_and_0096_run_on_a_0094_database() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.db");
    let opts = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(&path)
        .create_if_missing(true)
        .foreign_keys(false);
    let pool = sqlx::SqlitePool::connect_with(opts).await.unwrap();
    let mut migrator = sqlx::migrate::Migrator::new(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations"),
    )
    .await
    .unwrap();
    let all = migrator.migrations.clone();
    assert!(all.iter().any(|m| m.version == 95) && all.iter().any(|m| m.version == 96));
    migrator.migrations =
        std::borrow::Cow::Owned(all.iter().filter(|m| m.version <= 94).cloned().collect());
    migrator.run(&pool).await.unwrap();
    let ts = "2026-12-01T00:00:00.000Z";
    for q in [
        format!(
            "INSERT INTO users (id, username, password_hash, created_at) VALUES ('U1', 'alex', 'x', '{ts}')"
        ),
        format!(
            "INSERT INTO servers (id, name, created_by, created_at) VALUES ('S1', 'Main', 'U1', '{ts}')"
        ),
        format!(
            "INSERT INTO games (id, server_id, name, name_key, created_by, created_at) VALUES ('G1', 'S1', 'Chess', 'chess', 'U1', '{ts}')"
        ),
    ] {
        sqlx::query(sqlx::AssertSqlSafe(&*q))
            .execute(&pool)
            .await
            .unwrap_or_else(|e| panic!("{q}: {e}"));
    }
    pool.close().await;
    let pool = pulse_server::db::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    let (name, template): (String, Option<String>) =
        sqlx::query_as("SELECT name, build_template FROM games WHERE id = 'G1'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((name.as_str(), template), ("Chess", None));
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM build_tags")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(n, 0);
}
