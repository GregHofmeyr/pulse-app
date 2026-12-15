//! Profiles: migration 0010 and the name style carried inside `User`.
mod common;

use std::borrow::Cow;
use std::time::Duration;

use common::*;
use futures::SinkExt;
use image::{ImageFormat, Rgba, RgbaImage};
use pulse_protocol::gateway::{ClientFrame, Event, Ready, ServerFrame};
use pulse_protocol::rest::{
    ApiError, Badge, BadgeRarity, MediaInfo, NameStyle, Profile, UpdateProfileRequest, User,
};
use pulse_server::limits::{LimitsConfig, Rate};
use pulse_server::media;
use sqlx::sqlite::SqliteConnectOptions;
use tokio_tungstenite::tungstenite::Message as Ws;

/// A gateway connection that has said hello, and the `Ready` it got.
async fn hello(app: &TestApp, token: &str) -> (Socket, Ready) {
    let (mut ws, _) = tokio_tungstenite::connect_async(app.ws_url("/gateway"))
        .await
        .unwrap();
    let f = serde_json::to_string(&ClientFrame::Hello {
        token: token.into(),
        client_version: pulse_protocol::PROTOCOL_VERSION,
        compress: vec![],
    })
    .unwrap();
    ws.send(Ws::text(f)).await.unwrap();
    loop {
        match next_frame_beating(&mut ws, Duration::from_secs(3)).await {
            Some(ServerFrame::Ready(r)) => return (ws, r),
            Some(_) => continue,
            None => panic!("expected Ready"),
        }
    }
}

async fn ready_of(app: &TestApp, token: &str) -> Ready {
    hello(app, token).await.1
}

const FONT: &str = "pacifico";
const COLOURS: [&str; 2] = ["#ffc4a3", "#ff7fae"];

/// `u` is user `id` with the name style above and the animated `avatar`.
fn styled(u: &User, id: pulse_protocol::ids::UserId, avatar: &MediaInfo) {
    assert_eq!(u.id, id);
    assert_eq!(
        u.style,
        NameStyle {
            font: Some(FONT.into()),
            colors: COLOURS.map(String::from).to_vec(),
            effect: None,
        }
    );
    assert_eq!(u.avatar_hash.as_ref(), Some(&avatar.hash));
    assert_eq!(u.avatar_still, avatar.still_hash);
}

#[tokio::test]
async fn ready_carries_name_styles() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let (_, sam) = register(&app, "sam").await;
    let s = create_server(&app, &alex, "Main").await;
    let r = join_server(&app, &sam, s.id).await;
    assert_eq!(r.status(), 200);

    let avatar = upload(&app, &alex, "avatar", gif()).await;
    assert!(avatar.still_hash.is_some());
    exec(
        &app,
        "UPDATE users SET name_font = ?, name_color = ?, avatar_hash = ? WHERE id = ?",
        &[FONT, &COLOURS.join(","), &avatar.hash, &alex_id.to_string()],
    )
    .await;

    let ready = ready_of(&app, &sam).await;
    styled(
        &ready
            .people
            .iter()
            .find(|p| p.user.id == alex_id)
            .unwrap()
            .user,
        alex_id,
        &avatar,
    );
    let m = ready
        .members
        .iter()
        .flat_map(|sm| sm.members.iter())
        .find(|m| m.user.id == alex_id)
        .unwrap();
    styled(&m.user, alex_id, &avatar);

    let me: User = get_json(&app, &alex, "/me").await;
    styled(&me, alex_id, &avatar);
}

#[tokio::test]
async fn migration_0010_adds_defaults_and_drops_images() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.db");
    let opts = SqliteConnectOptions::new()
        .filename(&path)
        .create_if_missing(true)
        .foreign_keys(false);
    let pool = sqlx::SqlitePool::connect_with(opts).await.unwrap();

    // A database as the previous release left it: migrations up to 0009 only.
    let mut migrator = sqlx::migrate::Migrator::new(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations"),
    )
    .await
    .unwrap();
    assert!(
        migrator.migrations.iter().any(|m| m.version == 10),
        "0010 exists"
    );
    migrator.migrations = Cow::Owned(
        migrator
            .migrations
            .iter()
            .filter(|m| m.version <= 9)
            .cloned()
            .collect(),
    );
    migrator.run(&pool).await.unwrap();

    let ts = "2026-10-01T00:00:00.000Z";
    let user = "01J0000000000000000000USER";
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "INSERT INTO users (id, username, password_hash, created_at) VALUES ('{user}', 'alex', 'x', '{ts}')"
    )))
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "INSERT INTO images (hash, bytes, created_at) VALUES ('h', x'00', '{ts}')"
    )))
    .execute(&pool)
    .await
    .unwrap();
    pool.close().await;

    // Upgrade the way the server does at startup.
    let pool = pulse_server::db::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    type Row = (
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    );
    let row: Row = sqlx::query_as(
        "SELECT theme_top, theme_bottom, banner_hash, name_font, name_color, pronouns, bio FROM users WHERE id = ?",
    )
    .bind(user)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        row,
        (
            "#3a3d46".into(),
            "#16171b".into(),
            None,
            None,
            None,
            None,
            None
        )
    );
    let images: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_master WHERE name = 'images'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(images, 0);
    let broken: Vec<(String, i64, String, i64)> = sqlx::query_as("PRAGMA foreign_key_check")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert!(broken.is_empty(), "{broken:?}");
}

fn ago(secs: i64) -> String {
    pulse_server::db::stamp(jiff::Timestamp::now() - jiff::SignedDuration::from_secs(secs))
}

async fn profile_of(app: &TestApp, token: &str, id: pulse_protocol::ids::UserId) -> Profile {
    get_json(app, token, &format!("/users/{id}/profile")).await
}

async fn exec(app: &TestApp, q: &str, binds: &[&str]) {
    let mut query = sqlx::query(sqlx::AssertSqlSafe(q));
    for b in binds {
        query = query.bind(*b);
    }
    query.execute(&app.db).await.unwrap();
}

#[tokio::test]
async fn stats_total_across_servers() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let sa = create_server(&app, &alex, "A").await;
    let sb = create_server(&app, &alex, "B").await;
    let ca = general(&app, &alex, sa.id).await;
    let cb = general(&app, &alex, sb.id).await;
    let u = alex_id.to_string();
    let (a, b) = (ca.id.to_string(), cb.id.to_string());
    let q = "INSERT INTO voice_sessions (id, user_id, channel_id, joined_at, left_at) VALUES (?, ?, ?, ?, ?)";
    exec(&app, q, &["s1", &u, &a, &ago(7200), &ago(3600)]).await;
    exec(&app, q, &["s2", &u, &b, &ago(5400), &ago(3600)]).await;
    // Still in voice: counted up to now.
    exec(
        &app,
        "INSERT INTO voice_sessions (id, user_id, channel_id, joined_at) VALUES (?, ?, ?, ?)",
        &["s3", &u, &a, &ago(60)],
    )
    .await;

    let p = profile_of(&app, &alex, alex_id).await;
    assert!(
        (5460..=5470).contains(&p.stats.voice_seconds),
        "{}",
        p.stats.voice_seconds
    );
    let created: String = sqlx::query_scalar("SELECT created_at FROM users WHERE id = ?")
        .bind(&u)
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(p.stats.member_since, created);
    assert_eq!(p.user.username, "alex");
}

#[tokio::test]
async fn top_reaction_counts_live_messages_only() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let s = create_server(&app, &alex, "Main").await;
    let c = general(&app, &alex, s.id).await;
    let u = alex_id.to_string();
    let mut live = Vec::new();
    for i in 0..5 {
        live.push(
            send(&app, &alex, c.id, &format!("m{i}"))
                .await
                .id
                .to_string(),
        );
    }
    let gone = send(&app, &alex, c.id, "gone").await.id.to_string();
    exec(
        &app,
        "UPDATE messages SET deleted_at = ? WHERE id = ?",
        &[&ago(1), &gone],
    )
    .await;
    let q = "INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)";
    for m in &live[..3] {
        exec(&app, q, &[m, &u, "🔥", &ago(100)]).await;
    }
    for m in &live[3..] {
        exec(&app, q, &[m, &u, "😂", &ago(50)]).await;
    }
    // Three more 😂 on a deleted message must not count.
    exec(&app, q, &[&gone, &u, "😂", &ago(10)]).await;
    exec(&app, q, &[&gone, &u, "🎉", &ago(10)]).await;
    assert_eq!(
        profile_of(&app, &alex, alex_id)
            .await
            .stats
            .top_reaction
            .as_deref(),
        Some("🔥")
    );

    // A tie goes to the most recent: 😂 now has 3 live too, and the newest reaction.
    exec(&app, q, &[&live[0], &u, "😂", &ago(5)]).await;
    assert_eq!(
        profile_of(&app, &alex, alex_id)
            .await
            .stats
            .top_reaction
            .as_deref(),
        Some("😂")
    );
}

#[tokio::test]
async fn name_archive_and_renames() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let (sam_id, sam) = register(&app, "sam").await;
    let sa = create_server(&app, &alex, "A").await;
    let sb = create_server(&app, &alex, "B").await;

    let none = profile_of(&app, &alex, alex_id).await;
    assert_eq!(none.stats.times_renamed, 0);
    assert!(none.name_archive.is_empty());

    let q = "INSERT INTO nickname_history (id, server_id, target_user_id, changed_by, old_nick, new_nick, changed_at) VALUES (?, ?, ?, ?, NULL, ?, ?)";
    let (u, by) = (alex_id.to_string(), sam_id.to_string());
    let t_old = ago(200);
    let t_new = ago(100);
    exec(&app, q, &["h1", &sa.id.to_string(), &u, &u, "Old", &t_old]).await;
    exec(&app, q, &["h2", &sb.id.to_string(), &u, &by, "New", &t_new]).await;
    // A cleared nickname (new_nick NULL) is a rename, but has no name to archive.
    let cleared = "INSERT INTO nickname_history (id, server_id, target_user_id, changed_by, old_nick, new_nick, changed_at) VALUES (?, ?, ?, ?, ?, NULL, ?)";
    exec(
        &app,
        cleared,
        &["h3", &sa.id.to_string(), &u, &u, "Old", &ago(150)],
    )
    .await;

    let p = profile_of(&app, &alex, alex_id).await;
    assert_eq!(p.stats.times_renamed, 3);
    assert_eq!(p.name_archive.len(), 2);
    assert_eq!(p.name_archive[0].name, "New");
    assert_eq!(p.name_archive[0].server_id, sb.id);
    assert_eq!(p.name_archive[0].changed_by, sam_id);
    assert_eq!(p.name_archive[0].changed_at, t_new);
    assert_eq!(p.name_archive[1].name, "Old");
    assert_eq!(p.name_archive[1].server_id, sa.id);
    assert_eq!(p.name_archive[1].changed_by, alex_id);

    // someone else sees only the names given in servers they're in (#80); the count stays whole
    let p = profile_of(&app, &sam, alex_id).await;
    assert_eq!(p.stats.times_renamed, 3);
    assert!(p.name_archive.is_empty(), "{:?}", p.name_archive);
    assert_eq!(join_server(&app, &sam, sb.id).await.status(), 200);
    let p = profile_of(&app, &sam, alex_id).await;
    assert_eq!(
        p.name_archive
            .iter()
            .map(|e| e.server_id)
            .collect::<Vec<_>>(),
        vec![sb.id]
    );
}

#[tokio::test]
async fn badges_come_from_user_badges() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    assert!(profile_of(&app, &alex, alex_id).await.badges.is_empty());
    let (key, t) = ("founder", ago(30));
    exec(
        &app,
        "INSERT INTO user_badges (user_id, badge_key, earned_at) VALUES (?, ?, ?)",
        &[&alex_id.to_string(), key, &t],
    )
    .await;
    // First earner comes from `badge_firsts` (#49).
    exec(
        &app,
        "INSERT INTO badge_firsts (badge_key, tier, user_id, earned_at) VALUES (?, 1, ?, ?)",
        &[key, &alex_id.to_string(), &t],
    )
    .await;
    assert_eq!(
        profile_of(&app, &alex, alex_id).await.badges,
        vec![Badge {
            key: key.into(),
            earned_at: t,
            first_earner: true,
            tier: 1,
            rarity: BadgeRarity::Mythical,
            first_tiers: vec![1],
            count: 0,
            hidden: false,
            seen: false,
        }]
    );
}

#[tokio::test]
async fn card_carries_theme_and_banner_still() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let banner = upload(&app, &alex, "banner", gif()).await;
    let (pronouns, bio) = ("they/them", "hi");
    exec(
        &app,
        "UPDATE users SET banner_hash = ?, pronouns = ?, bio = ? WHERE id = ?",
        &[&banner.hash, pronouns, bio, &alex_id.to_string()],
    )
    .await;
    let c = profile_of(&app, &alex, alex_id).await.card;
    assert_eq!(c.banner_hash, Some(banner.hash));
    assert!(c.banner_still.is_some());
    assert_eq!(c.banner_still, banner.still_hash);
    assert_eq!(
        (c.theme_top.as_str(), c.theme_bottom.as_str()),
        ("#3a3d46", "#16171b")
    );
    assert_eq!(c.pronouns.as_deref(), Some(pronouns));
    assert_eq!(c.bio.as_deref(), Some(bio));
}

#[tokio::test]
async fn unknown_user_is_404() {
    let app = spawn().await;
    let (_, alex) = register(&app, "alex").await;
    for id in [
        pulse_protocol::ids::UserId::new().to_string(),
        "not-an-id".into(),
    ] {
        let r = app
            .http
            .get(app.url(&format!("/users/{id}/profile")))
            .bearer_auth(&alex)
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 404, "{id}");
    }
    let r = app
        .http
        .get(app.url("/users/x/profile"))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 401);
}

// ---- PUT /me/profile ----

fn png() -> Vec<u8> {
    let img = RgbaImage::from_pixel(64, 32, Rgba([10, 120, 240, 255]));
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, ImageFormat::Png).unwrap();
    out.into_inner()
}

/// A three-frame animation, so the upload gets a still.
fn gif() -> Vec<u8> {
    use image::codecs::gif::GifEncoder;
    use image::{Delay, Frame};
    let mut out = Vec::new();
    {
        let mut enc = GifEncoder::new(&mut out);
        for shade in [0, 80, 160] {
            let img = RgbaImage::from_pixel(64, 32, Rgba([shade, 40, 90, 255]));
            enc.encode_frame(Frame::from_parts(
                img,
                0,
                0,
                Delay::from_numer_denom_ms(50, 1),
            ))
            .unwrap();
        }
    }
    out
}

async fn upload(app: &TestApp, token: &str, kind: &str, body: Vec<u8>) -> MediaInfo {
    let r = app
        .http
        .post(app.url(&format!("/media/{kind}")))
        .bearer_auth(token)
        .header("content-type", "application/octet-stream")
        .body(body)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    r.json().await.unwrap()
}

async fn upload_kind(app: &TestApp, token: &str, kind: &str) -> String {
    upload(app, token, kind, png()).await.hash
}

fn request() -> UpdateProfileRequest {
    UpdateProfileRequest {
        avatar_hash: None,
        banner_hash: None,
        theme_top: "#8a3cff".into(),
        theme_bottom: "#ff8a2a".into(),
        style: NameStyle::default(),
        pronouns: None,
        bio: None,
        display_name: None,
        glow: None,
        typing_text: None,
        ring_style: None,
        ring_color: None,
        card_stats: None,
    }
}

async fn put_profile(app: &TestApp, token: &str, body: &UpdateProfileRequest) -> reqwest::Response {
    app.http
        .put(app.url("/me/profile"))
        .bearer_auth(token)
        .json(body)
        .send()
        .await
        .unwrap()
}

async fn refused(app: &TestApp, token: &str, body: &UpdateProfileRequest, msg: &str) {
    let r = put_profile(app, token, body).await;
    assert_eq!(r.status(), 400, "{msg}");
    assert_eq!(r.json::<ApiError>().await.unwrap().message, msg);
}

async fn connected(app: &TestApp, token: &str) -> Socket {
    hello(app, token).await.0
}

async fn profile_event(ws: &mut Socket) -> Event {
    loop {
        match next_frame_beating(ws, Duration::from_secs(3)).await {
            Some(ServerFrame::Event(e @ Event::ProfileUpdated { .. })) => return e,
            Some(_) => continue,
            None => panic!("expected ProfileUpdated"),
        }
    }
}

#[tokio::test]
async fn saves_a_whole_profile_and_tells_who_knows_them() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let (_, sam) = register(&app, "sam").await;
    let (_, kim) = register(&app, "kim").await;
    acquaint(&app, &alex, &[&kim, &sam]).await; // a profile reaches who shares something (#486)
    let mut kim_ws = connected(&app, &kim).await;

    let req = UpdateProfileRequest {
        avatar_hash: Some(upload_kind(&app, &alex, "avatar").await),
        banner_hash: Some(upload_kind(&app, &alex, "banner").await),
        theme_top: "#8a3cff".into(),
        theme_bottom: "#ff8a2a".into(),
        style: NameStyle {
            font: Some("pacifico".into()),
            colors: vec!["#ffbe7a".into(), "#ff7fae".into()],
            effect: Some("shimmer".into()),
        },
        pronouns: Some("they/them".into()),
        bio: Some("one\ntwo\nthree".into()),
        display_name: None,
        glow: None,
        typing_text: None,
        ring_style: None,
        ring_color: None,
        card_stats: None,
    };
    let r = put_profile(&app, &alex, &req).await;
    assert_eq!(r.status(), 200);
    let p: Profile = r.json().await.unwrap();
    assert_eq!(p.user.id, alex_id);
    assert_eq!(p.user.style, req.style);
    assert_eq!(p.user.avatar_hash, req.avatar_hash);
    assert_eq!(p.card.banner_hash, req.banner_hash);
    assert_eq!(p.card.pronouns.as_deref(), Some("they/them"));
    assert_eq!(p.card.bio.as_deref(), Some("one\ntwo\nthree"));

    match profile_event(&mut kim_ws).await {
        Event::ProfileUpdated { user, card } => {
            assert_eq!(user, p.user);
            assert_eq!(card, p.card);
        }
        _ => unreachable!(),
    }
    let ready = ready_of(&app, &sam).await;
    let seen = &ready
        .people
        .iter()
        .find(|p| p.user.id == alex_id)
        .unwrap()
        .user;
    assert_eq!(seen.style, req.style);
}

/// #468: an effect saved is kept (and read back), and saving without one clears it.
#[tokio::test]
async fn a_name_effect_is_saved_and_cleared() {
    let app = spawn().await;
    let (id, alex) = register(&app, "alex").await;
    let mut req = request();
    req.style.effect = Some("ember".into());
    let p: Profile = put_profile(&app, &alex, &req).await.json().await.unwrap();
    assert_eq!(p.user.style.effect.as_deref(), Some("ember"));
    assert_eq!(
        profile_of(&app, &alex, id)
            .await
            .user
            .style
            .effect
            .as_deref(),
        Some("ember")
    );
    let me: User = get_json(&app, &alex, "/me").await;
    assert_eq!(me.style.effect.as_deref(), Some("ember"));
    req.style.effect = None;
    let p: Profile = put_profile(&app, &alex, &req).await.json().await.unwrap();
    assert_eq!(p.user.style.effect, None);
}

/// #652: typing text is saved, read back everywhere a user is (the profile, `/me`, Ready's
/// people, the ProfileUpdated event), kept when a save leaves it out, and cleared by a blank.
#[tokio::test]
async fn typing_text_is_saved_kept_and_cleared() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let (_, sam) = register(&app, "sam").await;
    acquaint(&app, &alex, &[&sam]).await;
    let mut sam_ws = connected(&app, &sam).await;

    let mut req = request();
    req.typing_text = Some("  cooking ".into());
    let p: Profile = put_profile(&app, &alex, &req).await.json().await.unwrap();
    assert_eq!(p.user.typing_text.as_deref(), Some("cooking"));
    match profile_event(&mut sam_ws).await {
        Event::ProfileUpdated { user, .. } => {
            assert_eq!(user.typing_text.as_deref(), Some("cooking"))
        }
        _ => unreachable!(),
    }
    let me: User = get_json(&app, &alex, "/me").await;
    assert_eq!(me.typing_text.as_deref(), Some("cooking"));
    let ready = ready_of(&app, &sam).await;
    let seen = &ready
        .people
        .iter()
        .find(|p| p.user.id == alex_id)
        .unwrap()
        .user;
    assert_eq!(seen.typing_text.as_deref(), Some("cooking"));

    // an older client's save (no field) keeps it
    req.typing_text = None;
    let p: Profile = put_profile(&app, &alex, &req).await.json().await.unwrap();
    assert_eq!(p.user.typing_text.as_deref(), Some("cooking"));

    // blank is the plain "is typing", and goes out as absent
    req.typing_text = Some("   ".into());
    let r = put_profile(&app, &alex, &req).await;
    let body: serde_json::Value = r.json().await.unwrap();
    assert!(body["user"].get("typing_text").is_none(), "{body}");
    assert_eq!(
        profile_of(&app, &alex, alex_id).await.user.typing_text,
        None
    );
}

/// #652: the name rules, and no zero-width characters or links; a refused save changes nothing.
#[tokio::test]
async fn bad_typing_text_is_refused() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let mut req = request();
    req.typing_text = Some("yapping".into());
    assert_eq!(put_profile(&app, &alex, &req).await.status(), 200);

    for (text, msg) in [
        (&*"x".repeat(33), "Typing text can be up to 32 characters."),
        (
            "a\nb",
            "Typing text can't contain line breaks or control characters.",
        ),
        (
            "\u{202e}gnippay",
            "Typing text can't contain line breaks or control characters.",
        ),
        (
            "yap\u{200b}ping",
            "Typing text can't contain invisible characters.",
        ),
        ("at https://example.com", "Typing text can't contain links."),
        ("on pulse.app", "Typing text can't contain links."),
    ] {
        req.typing_text = Some(text.into());
        refused(&app, &alex, &req, msg).await;
    }
    assert_eq!(
        profile_of(&app, &alex, alex_id)
            .await
            .user
            .typing_text
            .as_deref(),
        Some("yapping")
    );
}

/// #651: the speaking ring is saved, read back everywhere a user is (the profile, `/me`, Ready's
/// people, the ProfileUpdated event), kept when a save leaves it out, and reset by the default
/// keys, which then go out as absent.
#[tokio::test]
async fn speaking_ring_is_saved_kept_and_reset() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let (_, sam) = register(&app, "sam").await;
    acquaint(&app, &alex, &[&sam]).await;
    let mut sam_ws = connected(&app, &sam).await;

    let mut req = request();
    req.ring_style = Some("bars".into());
    req.ring_color = Some("purple".into());
    let p: Profile = put_profile(&app, &alex, &req).await.json().await.unwrap();
    assert_eq!(p.user.ring_style.as_deref(), Some("bars"));
    assert_eq!(p.user.ring_color.as_deref(), Some("purple"));
    match profile_event(&mut sam_ws).await {
        Event::ProfileUpdated { user, .. } => {
            assert_eq!(user.ring_style.as_deref(), Some("bars"));
            assert_eq!(user.ring_color.as_deref(), Some("purple"));
        }
        _ => unreachable!(),
    }
    let me: User = get_json(&app, &alex, "/me").await;
    assert_eq!(me.ring_style.as_deref(), Some("bars"));
    assert_eq!(me.ring_color.as_deref(), Some("purple"));
    let ready = ready_of(&app, &sam).await;
    let seen = &ready
        .people
        .iter()
        .find(|p| p.user.id == alex_id)
        .unwrap()
        .user;
    assert_eq!(seen.ring_style.as_deref(), Some("bars"));
    assert_eq!(seen.ring_color.as_deref(), Some("purple"));

    // an older client's save (no fields) keeps them
    req.ring_style = None;
    req.ring_color = None;
    let p: Profile = put_profile(&app, &alex, &req).await.json().await.unwrap();
    assert_eq!(p.user.ring_style.as_deref(), Some("bars"));
    assert_eq!(p.user.ring_color.as_deref(), Some("purple"));

    // Classic and green are the default: stored as nothing, and absent on the wire
    req.ring_style = Some("classic".into());
    req.ring_color = Some("green".into());
    let r = put_profile(&app, &alex, &req).await;
    let body: serde_json::Value = r.json().await.unwrap();
    assert!(body["user"].get("ring_style").is_none(), "{body}");
    assert!(body["user"].get("ring_color").is_none(), "{body}");
    let p = profile_of(&app, &alex, alex_id).await;
    assert_eq!(p.user.ring_style, None);
    assert_eq!(p.user.ring_color, None);
}

/// #651: every key in the server's lists is accepted.
#[tokio::test]
async fn each_ring_key_is_accepted() {
    let app = spawn().await;
    let (_, alex) = register(&app, "alex").await;
    for style in pulse_server::profiles::RING_STYLES {
        let mut req = request();
        req.ring_style = Some(style.into());
        assert_eq!(
            put_profile(&app, &alex, &req).await.status(),
            200,
            "{style}"
        );
    }
    for color in pulse_server::profiles::RING_COLORS {
        let mut req = request();
        req.ring_color = Some(color.into());
        assert_eq!(
            put_profile(&app, &alex, &req).await.status(),
            200,
            "{color}"
        );
    }
}

/// #651: a key the server doesn't know is refused, and the refused save changes nothing.
#[tokio::test]
async fn an_unknown_ring_key_is_refused() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let mut req = request();
    req.ring_style = Some("orbit".into());
    req.ring_color = Some("gold".into());
    assert_eq!(put_profile(&app, &alex, &req).await.status(), 200);

    let mut bad = request();
    bad.ring_style = Some("sparkle".into());
    refused(&app, &alex, &bad, "Unknown speaking ring.").await;
    let mut bad = request();
    bad.ring_color = Some("red".into());
    refused(&app, &alex, &bad, "Unknown ring colour.").await;

    let p = profile_of(&app, &alex, alex_id).await;
    assert_eq!(p.user.ring_style.as_deref(), Some("orbit"));
    assert_eq!(p.user.ring_color.as_deref(), Some("gold"));
}

#[tokio::test]
async fn custom_colours_are_lightened() {
    let app = spawn().await;
    let (id, alex) = register(&app, "alex").await;
    let mut req = request();
    req.style.colors = vec!["#0000FF".into()];
    let p: Profile = put_profile(&app, &alex, &req).await.json().await.unwrap();
    assert_eq!(p.user.style.colors, vec!["#a1a1ff".to_string()]);
    assert_eq!(
        profile_of(&app, &alex, id).await.user.style.colors,
        vec!["#a1a1ff".to_string()]
    );
}

#[tokio::test]
async fn bad_input_is_refused() {
    let app = spawn().await;
    let (_, alex) = register(&app, "alex").await;
    let colours = "Colours must look like #a1b2c3.";

    let mut r = request();
    r.style.font = Some("comic-sans".into());
    refused(&app, &alex, &r, "Unknown name font.").await;

    let mut r = request();
    r.style.effect = Some("sparkle".into());
    refused(&app, &alex, &r, "Unknown name effect.").await;

    let mut r = request();
    r.style.colors = vec!["blue".into()];
    refused(&app, &alex, &r, colours).await;

    let mut r = request();
    r.style.colors = vec!["#aaaaaa".into(), "#bbbbbb".into(), "#cccccc".into()];
    refused(&app, &alex, &r, colours).await;

    let mut r = request();
    r.style.colors = vec!["#0000ff".into(), "blue".into()];
    refused(&app, &alex, &r, colours).await;

    let mut r = request();
    r.theme_top = "#12345".into();
    refused(&app, &alex, &r, colours).await;

    let mut r = request();
    r.theme_bottom = "red".into();
    refused(&app, &alex, &r, colours).await;

    let mut r = request();
    r.pronouns = Some("p".repeat(41));
    refused(&app, &alex, &r, "Pronouns can be up to 40 characters.").await;

    let mut r = request();
    r.pronouns = Some("a\u{0007}b".into());
    refused(
        &app,
        &alex,
        &r,
        "Pronouns can't contain control characters.",
    )
    .await;

    let mut r = request();
    r.bio = Some("b".repeat(191));
    refused(&app, &alex, &r, "Your bio can be up to 190 characters.").await;

    let mut r = request();
    r.bio = Some("a\nb\nc\nd\ne\nf".into());
    refused(&app, &alex, &r, "Your bio can have at most 4 line breaks.").await;

    let mut r = request();
    r.bio = Some("a\u{0007}b".into());
    refused(
        &app,
        &alex,
        &r,
        "Your bio can't contain control characters.",
    )
    .await;

    let expired = "That picture has expired. Upload it again.";
    let mut r = request();
    r.avatar_hash = Some(upload_kind(&app, &alex, "emoji").await);
    refused(&app, &alex, &r, expired).await;

    let av = upload_kind(&app, &alex, "avatar").await;
    let mut r = request();
    r.banner_hash = Some(av);
    refused(&app, &alex, &r, expired).await;
}

#[tokio::test]
async fn limits_count_characters_not_bytes() {
    let app = spawn().await;
    let (_, alex) = register(&app, "alex").await;
    let mut r = request();
    r.pronouns = Some("\u{1F600}".repeat(40));
    r.bio = Some("\u{e9}".repeat(190));
    assert_eq!(put_profile(&app, &alex, &r).await.status(), 200);
}

#[tokio::test]
async fn clearing_works() {
    let app = spawn().await;
    let (id, alex) = register(&app, "alex").await;
    let mut r = request();
    r.avatar_hash = Some(upload_kind(&app, &alex, "avatar").await);
    r.pronouns = Some("she/her".into());
    r.bio = Some("hello".into());
    assert_eq!(put_profile(&app, &alex, &r).await.status(), 200);

    let mut r = request();
    r.pronouns = Some(String::new());
    r.bio = Some("  ".into());
    let p: Profile = put_profile(&app, &alex, &r).await.json().await.unwrap();
    assert_eq!(p.user.avatar_hash, None);
    assert_eq!((p.card.pronouns, p.card.bio), (None, None));
    let row: (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    ) = sqlx::query_as("SELECT avatar_hash, pronouns, bio, name_color FROM users WHERE id = ?")
        .bind(id.to_string())
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(row, (None, None, None, None));
}

#[tokio::test]
async fn a_swept_upload_is_refused_on_save() {
    let app = spawn().await;
    let (id, alex) = register(&app, "alex").await;
    let hash = upload_kind(&app, &alex, "avatar").await;
    let grace = Duration::from_secs(24 * 3600);
    exec(
        &app,
        "UPDATE media SET created_at = ?",
        &[&ago(2 * 24 * 3600)],
    )
    .await;
    media::cleanup(&app.db, &app.cfg.media_dir, grace)
        .await
        .unwrap();
    let mut r = request();
    r.avatar_hash = Some(hash);
    r.pronouns = Some("changed".into());
    refused(
        &app,
        &alex,
        &r,
        "That picture has expired. Upload it again.",
    )
    .await;
    assert_eq!(profile_of(&app, &alex, id).await.card.pronouns, None);
}

#[tokio::test]
async fn the_current_avatar_is_always_accepted() {
    let app = spawn().await;
    let (_, alex) = register(&app, "alex").await;
    let hash = upload_kind(&app, &alex, "avatar").await;
    let mut r = request();
    r.avatar_hash = Some(hash);
    assert_eq!(put_profile(&app, &alex, &r).await.status(), 200);
    let grace = Duration::from_secs(24 * 3600);
    exec(
        &app,
        "UPDATE media SET created_at = ?",
        &[&ago(2 * 24 * 3600)],
    )
    .await;
    media::cleanup(&app.db, &app.cfg.media_dir, grace)
        .await
        .unwrap();
    assert_eq!(put_profile(&app, &alex, &r).await.status(), 200);
    assert_eq!(put_profile(&app, &alex, &r).await.status(), 200);
}

#[tokio::test]
async fn saving_is_rate_limited() {
    let mut cfg = pulse_server::testing::test_config();
    cfg.limits = LimitsConfig::unlimited();
    cfg.limits.mutate_user = Rate::new(2, 0.0);
    let app = spawn_with(cfg).await;
    let (_, alex) = register(&app, "alex").await;
    assert_eq!(put_profile(&app, &alex, &request()).await.status(), 200);
    assert_eq!(put_profile(&app, &alex, &request()).await.status(), 200);
    assert_eq!(put_profile(&app, &alex, &request()).await.status(), 429);
}

#[tokio::test]
async fn bio_line_endings_are_normalised_and_blank_lines_trimmed_at_both_ends() {
    let app = spawn().await;
    let (_, alex) = register(&app, "alex").await;
    let mut r = request();
    r.bio = Some("a\r\nb\rc".into());
    let p: Profile = put_profile(&app, &alex, &r).await.json().await.unwrap();
    assert_eq!(p.card.bio.as_deref(), Some("a\nb\nc"));

    let mut r = request();
    r.bio = Some("a\r\nb\r\nc\r\nd\r\ne\r\nf".into());
    refused(&app, &alex, &r, "Your bio can have at most 4 line breaks.").await;

    let mut r = request();
    r.bio = Some("\n  indented  \n\n".into());
    let p: Profile = put_profile(&app, &alex, &r).await.json().await.unwrap();
    assert_eq!(p.card.bio.as_deref(), Some("  indented"));

    // Blank leading lines are dropped, so they don't count towards the 4 line breaks.
    let mut r = request();
    r.bio = Some("\n \n\r\n\n\n  a\nb\nc\nd\ne".into());
    let p: Profile = put_profile(&app, &alex, &r).await.json().await.unwrap();
    assert_eq!(p.card.bio.as_deref(), Some("  a\nb\nc\nd\ne"));
}

/// The card glow (#156): on for everyone to start, the owner turns it off, everyone sees it off
/// (the profile, the live event), and a save from an older client (no `glow`) leaves it as it is.
#[tokio::test]
async fn card_glow_is_saved_and_older_clients_keep_it() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let (_, sam) = register(&app, "sam").await;
    assert!(profile_of(&app, &sam, alex_id).await.card.glow);
    acquaint(&app, &alex, &[&sam]).await; // a profile reaches who shares something (#486)

    let mut sam_ws = connected(&app, &sam).await;
    let mut req = request();
    req.glow = Some(false);
    let r = put_profile(&app, &alex, &req).await;
    assert_eq!(r.status(), 200);
    let p: Profile = r.json().await.unwrap();
    assert!(!p.card.glow);
    match profile_event(&mut sam_ws).await {
        Event::ProfileUpdated { card, .. } => assert!(!card.glow),
        _ => unreachable!(),
    }
    assert!(!profile_of(&app, &sam, alex_id).await.card.glow);

    // an older client sends the whole profile without the field
    let mut old = serde_json::to_value(request()).unwrap();
    old.as_object_mut().unwrap().remove("glow");
    old.as_object_mut().unwrap().remove("display_name");
    let r = app
        .http
        .put(app.url("/me/profile"))
        .bearer_auth(&alex)
        .json(&old)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    assert!(!profile_of(&app, &sam, alex_id).await.card.glow);

    req.glow = Some(true);
    assert_eq!(put_profile(&app, &alex, &req).await.status(), 200);
    assert!(profile_of(&app, &sam, alex_id).await.card.glow);
}

fn keys(v: &[&str]) -> Option<Vec<String>> {
    Some(v.iter().map(|k| k.to_string()).collect())
}

async fn stored_card_stats(app: &TestApp, id: pulse_protocol::ids::UserId) -> Option<String> {
    sqlx::query_scalar("SELECT card_stats FROM users WHERE id = ?")
        .bind(id.to_string())
        .fetch_one(&app.db)
        .await
        .unwrap()
}

async fn link_steam(app: &TestApp, id: pulse_protocol::ids::UserId, share: bool) {
    sqlx::query(
        "INSERT INTO steam_links (user_id, steam_id, linked_at, backfill, share_achievements, completion_rate, \
           perfect_games, share_hours, recent_minutes, recent_at) \
         VALUES (?, '76500000000000001', ?, 'done', ?, 0.8, 3, ?, 300, ?)",
    )
    .bind(id.to_string())
    .bind(pulse_server::db::now())
    .bind(share)
    .bind(share)
    .bind(pulse_server::db::now())
    .execute(&app.db)
    .await
    .unwrap();
}

/// #727: nothing saved means every stat shows, in the default order.
#[tokio::test]
async fn card_stats_default_is_null_and_all_shown() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    assert_eq!(stored_card_stats(&app, alex_id).await, None);
    let p = profile_of(&app, &alex, alex_id).await;
    assert_eq!(p.stats.shown, None);
    let body: serde_json::Value = get_json(&app, &alex, &format!("/users/{alex_id}/profile")).await;
    assert!(body["stats"].get("shown").is_none(), "{body}");
}

#[tokio::test]
async fn save_card_stats_order_and_subset() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let mut req = request();
    req.card_stats = keys(&["voice", "member_since"]);
    assert_eq!(put_profile(&app, &alex, &req).await.status(), 200);
    assert_eq!(
        stored_card_stats(&app, alex_id).await.as_deref(),
        Some(r#"["voice","member_since"]"#)
    );
    let p = profile_of(&app, &alex, alex_id).await;
    assert_eq!(p.stats.shown, keys(&["voice", "member_since"]));
    // an empty list hides them all
    req.card_stats = Some(vec![]);
    assert_eq!(put_profile(&app, &alex, &req).await.status(), 200);
    let p = profile_of(&app, &alex, alex_id).await;
    assert_eq!(p.stats.shown, Some(vec![]));
}

#[tokio::test]
async fn default_list_stores_null() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let mut req = request();
    req.card_stats = keys(&["voice"]);
    put_profile(&app, &alex, &req).await;
    assert!(stored_card_stats(&app, alex_id).await.is_some());
    req.card_stats = keys(&pulse_server::profiles::CARD_STATS);
    assert_eq!(put_profile(&app, &alex, &req).await.status(), 200);
    assert_eq!(stored_card_stats(&app, alex_id).await, None);
    assert_eq!(profile_of(&app, &alex, alex_id).await.stats.shown, None);
}

#[tokio::test]
async fn unknown_or_duplicate_key_rejected() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let mut req = request();
    req.card_stats = keys(&["voice"]);
    put_profile(&app, &alex, &req).await;
    let mut bad = request();
    bad.card_stats = keys(&["voice", "sparkles"]);
    refused(&app, &alex, &bad, "Unknown card stat.").await;
    bad.card_stats = keys(&["voice", "voice"]);
    refused(&app, &alex, &bad, "A card stat can be listed once.").await;
    assert_eq!(
        stored_card_stats(&app, alex_id).await.as_deref(),
        Some(r#"["voice"]"#)
    );
}

#[tokio::test]
async fn hidden_stats_neutral_for_others() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let (_, sam) = register(&app, "sam").await;
    acquaint(&app, &alex, &[&sam]).await;
    let c = general(&app, &alex, create_server(&app, &alex, "A").await.id).await;
    exec(
        &app,
        "INSERT INTO voice_sessions (id, user_id, channel_id, joined_at, left_at) VALUES (?, ?, ?, ?, ?)",
        &["s1", &alex_id.to_string(), &c.id.to_string(), &ago(7200), &ago(3600)],
    )
    .await;
    link_steam(&app, alex_id, true).await;
    let mut req = request();
    req.card_stats = keys(&["steam_recent"]);
    assert_eq!(put_profile(&app, &alex, &req).await.status(), 200);

    let body: serde_json::Value = get_json(&app, &sam, &format!("/users/{alex_id}/profile")).await;
    let seen = &body["stats"];
    assert_eq!(seen["voice_seconds"], 0, "{body}");
    assert_eq!(seen["member_since"], "", "{body}");
    assert!(seen.get("steam_completion").is_none(), "{body}");
    assert!(seen.get("steam_perfect_games").is_none(), "{body}");
    assert_eq!(seen["steam_recent_minutes"], 300, "{body}");
    assert_eq!(seen["shown"], serde_json::json!(["steam_recent"]), "{body}");

    let own = profile_of(&app, &alex, alex_id).await;
    assert!(
        own.stats.voice_seconds >= 3500,
        "{}",
        own.stats.voice_seconds
    );
    assert!(!own.stats.member_since.is_empty());
    assert_eq!(own.stats.steam_completion, Some(0.8));
    assert_eq!(own.stats.shown, keys(&["steam_recent"]));
}

/// A Steam stat only shows while they share it, whatever the setting says.
#[tokio::test]
async fn steam_stat_shown_only_while_shared_even_if_on() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let (_, sam) = register(&app, "sam").await;
    acquaint(&app, &alex, &[&sam]).await;
    link_steam(&app, alex_id, false).await;
    let mut req = request();
    req.card_stats = keys(&["steam_completion", "steam_recent"]);
    put_profile(&app, &alex, &req).await;
    let p = profile_of(&app, &sam, alex_id).await;
    assert_eq!(p.stats.steam_completion, None);
    assert_eq!(p.stats.steam_recent_minutes, None);
    // the owner's switches are not shown to others while nothing is shared
    assert_eq!(p.stats.shown, Some(vec![]));
    let own = profile_of(&app, &alex, alex_id).await;
    assert_eq!(own.stats.shown, keys(&["steam_completion", "steam_recent"]));
}

/// #729: a stored list that is damaged reads as the default (all shown), and a repeated key counts once.
#[tokio::test]
async fn damaged_or_repeated_stored_stats_read_safely() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let (_, sam) = register(&app, "sam").await;
    acquaint(&app, &alex, &[&sam]).await;
    exec(
        &app,
        "UPDATE users SET card_stats = ? WHERE id = ?",
        &[
            r#"["voice","voice","sparkles","member_since"]"#,
            &alex_id.to_string(),
        ],
    )
    .await;
    assert_eq!(
        profile_of(&app, &alex, alex_id).await.stats.shown,
        keys(&["voice", "member_since"])
    );
    exec(
        &app,
        "UPDATE users SET card_stats = ? WHERE id = ?",
        &["{not json", &alex_id.to_string()],
    )
    .await;
    // the owner gets the default, so the editor opens
    let p = profile_of(&app, &alex, alex_id).await;
    assert_eq!(p.stats.shown, None);
    assert!(!p.stats.member_since.is_empty());
    // anyone else sees nothing: damaged data never shows more than the owner chose
    let seen = profile_of(&app, &sam, alex_id).await;
    assert_eq!(seen.stats.shown, Some(vec![]));
    assert_eq!(seen.stats.voice_seconds, 0);
    assert!(seen.stats.member_since.is_empty());
}

#[tokio::test]
async fn absent_field_keeps_setting() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let mut req = request();
    req.card_stats = keys(&["member_since"]);
    put_profile(&app, &alex, &req).await;
    req.card_stats = None;
    assert_eq!(put_profile(&app, &alex, &req).await.status(), 200);
    assert_eq!(
        profile_of(&app, &alex, alex_id).await.stats.shown,
        keys(&["member_since"])
    );
}

/// #729: someone you blocked sees neither a hidden stat's value nor a Steam switch that isn't shared.
#[tokio::test]
async fn hidden_stats_stay_hidden_from_a_blocked_viewer() {
    let app = spawn().await;
    let (alex_id, alex) = register(&app, "alex").await;
    let (sam_id, sam) = register(&app, "sam").await;
    acquaint(&app, &alex, &[&sam]).await;
    link_steam(&app, alex_id, false).await;
    let mut req = request();
    req.card_stats = keys(&["steam_recent", "member_since"]);
    assert_eq!(put_profile(&app, &alex, &req).await.status(), 200);
    let r = app
        .http
        .put(app.url(&format!("/me/blocks/{sam_id}")))
        .bearer_auth(&alex)
        .json(&serde_json::json!({ "mode": "line" }))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);

    let p = profile_of(&app, &sam, alex_id).await;
    assert_eq!(p.stats.voice_seconds, 0);
    assert_eq!(p.stats.steam_recent_minutes, None);
    assert_eq!(p.stats.steam_completion, None);
    assert_eq!(p.stats.shown, keys(&["member_since"]));
}
