//! Bug reports: friends can file them; nobody can read them over HTTP.
mod common;

use common::*;
use pulse_server::limits::{LimitsConfig, Rate};
use serde_json::json;

fn report(kind: &str, text: &str, log: &str) -> serde_json::Value {
    json!({ "kind": kind, "text": text, "meta": { "app_version": "0.1.0" }, "log": log })
}

#[tokio::test]
async fn a_report_is_stored_and_its_id_returned() {
    let app = spawn().await;
    let (alex, token) = register(&app, "alex").await;
    let r = post_json(
        &app,
        &token,
        "/reports",
        report("bug", "voice cut out", "line1\nline2\n"),
    )
    .await;
    assert_eq!(r.status(), 200);
    let id = r.json::<serde_json::Value>().await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (user_id, kind, text, log): (String, String, String, String) =
        sqlx::query_as("SELECT user_id, kind, text, log FROM bug_reports WHERE id = ?")
            .bind(&id)
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(
        (user_id, kind.as_str(), text.as_str(), log.as_str()),
        (alex.to_string(), "bug", "voice cut out", "line1\nline2\n")
    );
}

#[tokio::test]
async fn bad_reports_are_rejected() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    let long = "x".repeat(4001);
    assert_eq!(
        post_json(&app, &token, "/reports", report("bug", "   ", ""))
            .await
            .status(),
        400
    );
    assert_eq!(
        post_json(&app, &token, "/reports", report("bug", &long, ""))
            .await
            .status(),
        400
    );
    assert_eq!(
        post_json(&app, &token, "/reports", report("nope", "x", ""))
            .await
            .status(),
        422
    );
    let big_log = "y".repeat(512 * 1024 + 1);
    assert_eq!(
        post_json(&app, &token, "/reports", report("bug", "x", &big_log))
            .await
            .status(),
        400
    );
    let huge = "z".repeat(3 * 1024 * 1024 + 1);
    assert_eq!(
        post_json(&app, &token, "/reports", report("bug", "x", &huge))
            .await
            .status(),
        413
    );
    // automatic reports may be empty
    assert_eq!(
        post_json(&app, &token, "/reports", report("crash", "", ""))
            .await
            .status(),
        200
    );
}

#[tokio::test]
async fn reports_need_a_session() {
    let app = spawn().await;
    let r = app
        .http
        .post(app.url("/reports"))
        .json(&report("bug", "x", ""))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 401);
}

#[tokio::test]
async fn five_reports_an_hour() {
    let mut cfg = test_config();
    cfg.limits = LimitsConfig {
        report_user: Rate::per_hour(5),
        ..LimitsConfig::unlimited()
    };
    let app = spawn_with(cfg).await;
    let (_, token) = register(&app, "alex").await;
    for _ in 0..5 {
        assert_eq!(
            post_json(&app, &token, "/reports", report("bug", "x", ""))
                .await
                .status(),
            200
        );
    }
    assert_eq!(
        post_json(&app, &token, "/reports", report("bug", "x", ""))
            .await
            .status(),
        429
    );
}

#[tokio::test]
async fn reports_cannot_be_read_over_http() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    let r = app
        .http
        .get(app.url("/reports"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert!(r.status() == 404 || r.status() == 405, "{}", r.status());
}

use pulse_server::reports::store;

async fn file(
    app: &TestApp,
    token: &str,
    kind: &str,
    text: &str,
    meta: serde_json::Value,
) -> String {
    let body = json!({ "kind": kind, "text": text, "meta": meta, "log": "the log\n" });
    let r = post_json(app, token, "/reports", body).await;
    r.json::<serde_json::Value>().await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string()
}

#[tokio::test]
async fn list_is_newest_first_with_unseen_marked() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    let first = file(&app, &token, "bug", "first one", json!({})).await;
    let second = file(
        &app,
        &token,
        "crash",
        "",
        json!({ "crash": { "message": "index out of bounds" } }),
    )
    .await;
    let list = store::list(&app.db, 20).await.unwrap();
    assert_eq!(
        list.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
        [second.as_str(), first.as_str()]
    );
    assert_eq!(list[0].username, "alex");
    assert_eq!(list[0].kind, "crash");
    assert_eq!(
        list[0].headline, "index out of bounds",
        "crashes headline the panic message"
    );
    assert_eq!(list[1].headline, "first one");
    assert!(list.iter().all(|r| !r.seen));
    assert_eq!(list[0].short, store::short(&second));
}

#[tokio::test]
async fn find_by_short_id_and_mark_seen() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    let id = file(
        &app,
        &token,
        "bug",
        "voice cut out",
        json!({ "os": "Windows 11" }),
    )
    .await;
    let full = store::find(&app.db, &store::short(&id).to_lowercase())
        .await
        .unwrap();
    assert_eq!(full.listed.id, id);
    assert_eq!(full.text, "voice cut out");
    assert_eq!(full.meta["os"], "Windows 11");
    assert_eq!(full.log, "the log\n");
    store::mark_seen(&app.db, &id).await.unwrap();
    assert!(store::list(&app.db, 20).await.unwrap()[0].seen);
    assert!(matches!(
        store::find(&app.db, "ZZZZZZ").await,
        Err(pulse_server::error::AppError::NotFound)
    ));
}

#[tokio::test]
async fn ambiguous_suffix_lists_the_candidates() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    file(&app, &token, "bug", "a", json!({})).await;
    file(&app, &token, "bug", "b", json!({})).await;
    // two ids that end alike (ULIDs are random at the end, so set them by hand)
    for id in ["01M4QWAAAAAAAAAAAAAAXYZ123", "01M4QWBBBBBBBBBBBBBBXYZ123"] {
        sqlx::query("UPDATE bug_reports SET id = ? WHERE id = (SELECT id FROM bug_reports WHERE id NOT LIKE '%XYZ123' LIMIT 1)")
            .bind(id)
            .execute(&app.db)
            .await
            .unwrap();
    }
    match store::find(&app.db, "xyz123").await {
        Err(pulse_server::error::AppError::Conflict(m)) => {
            assert!(m.contains("AAAAXYZ123") && m.contains("BBBBXYZ123"), "{m}")
        }
        other => panic!("expected a conflict, got {other:?}"),
    }
}

#[tokio::test]
async fn a_very_ambiguous_id_lists_only_a_few() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    for i in 0..15 {
        file(&app, &token, "bug", &format!("r{i}"), json!({})).await;
    }
    sqlx::query(
        "UPDATE bug_reports SET id = substr(id, 1, 10) || printf('%011d', rowid) || 'QQQQQ'",
    )
    .execute(&app.db)
    .await
    .unwrap();
    match store::find(&app.db, "q").await {
        Err(pulse_server::error::AppError::Conflict(m)) => {
            assert!(
                m.contains("15 reports") && m.matches(", ").count() <= 10,
                "{m}"
            )
        }
        other => panic!("expected a conflict, got {other:?}"),
    }
}

#[tokio::test]
async fn short_ids_are_plain_letters_and_digits() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    file(&app, &token, "bug", "a", json!({})).await;
    // "" or a LIKE wildcard would otherwise match every report
    for bad in ["", "%", "_A", "AB CD"] {
        assert!(
            matches!(
                store::find(&app.db, bad).await,
                Err(pulse_server::error::AppError::BadRequest(_))
            ),
            "{bad:?}"
        );
    }
}

// #218: feature requests are their own kind, with no log or diagnostics attached.
#[tokio::test]
async fn an_idea_is_stored_as_its_own_kind_and_listed_as_one() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    let body = json!({ "kind": "idea", "text": "Let me pin a clip\nto the top of the wall", "meta": {}, "log": "" });
    let r = post_json(&app, &token, "/reports", body).await;
    assert_eq!(r.status(), 200);
    let id = r.json::<serde_json::Value>().await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    file(&app, &token, "bug", "voice cut out", json!({})).await;
    let list = store::list(&app.db, 20).await.unwrap();
    let idea = list.iter().find(|l| l.id == id).unwrap();
    assert_eq!(idea.kind, "idea");
    assert_eq!(idea.headline, "Let me pin a clip");
    let full = store::find(&app.db, &store::short(&id)).await.unwrap();
    assert_eq!((full.log.as_str(), full.meta.clone()), ("", json!({})));
}

#[tokio::test]
async fn an_idea_needs_text_and_carries_no_log_or_diagnostics() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    let idea = |text: &str, meta: serde_json::Value, log: &str| json!({ "kind": "idea", "text": text, "meta": meta, "log": log });
    for (body, why) in [
        (idea("   ", json!({}), ""), "empty text"),
        (idea("x", json!({}), "a log line\n"), "a log"),
        (idea("x", json!({ "os": "Windows 11" }), ""), "diagnostics"),
    ] {
        assert_eq!(
            post_json(&app, &token, "/reports", body).await.status(),
            400,
            "{why}"
        );
    }
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bug_reports")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(n, 0);
}

const OLD_USER: &str = "01J0000000000000000000USER";
const OLD_TS: &str = "2026-11-01T00:00:00.000Z";

async fn insert_report(pool: &sqlx::SqlitePool, id: &str, kind: &str) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO bug_reports (id, user_id, created_at, kind, text, meta, log) VALUES (?, ?, ?, ?, 't', '{\"os\":\"x\"}', 'log\n')",
    )
    .bind(id)
    .bind(OLD_USER)
    .bind(OLD_TS)
    .bind(kind)
    .execute(pool)
    .await
    .map(|_| ())
}

#[tokio::test]
async fn migration_0027_keeps_every_report_and_allows_ideas() {
    use sqlx::sqlite::SqliteConnectOptions;
    use std::borrow::Cow;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.db");
    let opts = SqliteConnectOptions::new()
        .filename(&path)
        .create_if_missing(true)
        .foreign_keys(false);
    let pool = sqlx::SqlitePool::connect_with(opts).await.unwrap();

    // A database as the previous release left it: migrations up to 0026 only.
    let mut migrator = sqlx::migrate::Migrator::new(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations"),
    )
    .await
    .unwrap();
    assert!(
        migrator.migrations.iter().any(|m| m.version == 27),
        "0027 exists"
    );
    migrator.migrations = Cow::Owned(
        migrator
            .migrations
            .iter()
            .filter(|m| m.version <= 26)
            .cloned()
            .collect(),
    );
    migrator.run(&pool).await.unwrap();

    sqlx::query(sqlx::AssertSqlSafe(format!(
        "INSERT INTO users (id, username, password_hash, created_at) VALUES ('{OLD_USER}', 'alex', 'x', '{OLD_TS}')"
    )))
    .execute(&pool)
    .await
    .unwrap();
    for (id, kind) in [
        ("01J00000000000000000BUG001", "bug"),
        ("01J00000000000000000CRASH1", "crash"),
        ("01J00000000000000000EXIT01", "unexpected-exit"),
    ] {
        insert_report(&pool, id, kind).await.unwrap();
    }
    sqlx::query("UPDATE bug_reports SET seen_at = ? WHERE kind = 'bug'")
        .bind(OLD_TS)
        .execute(&pool)
        .await
        .unwrap();
    assert!(
        insert_report(&pool, "01J0000000000000000IDEA00", "idea")
            .await
            .is_err(),
        "the old CHECK refuses an idea"
    );
    pool.close().await;

    // Upgrade the way the server does at startup.
    let pool = pulse_server::db::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    type Row = (
        String,
        String,
        String,
        String,
        String,
        String,
        Option<String>,
    );
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id, user_id, created_at, kind, meta, log, seen_at FROM bug_reports ORDER BY id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        rows.iter().map(|r| r.3.as_str()).collect::<Vec<_>>(),
        ["bug", "crash", "unexpected-exit"]
    );
    assert!(
        rows.iter()
            .all(|r| r.1 == OLD_USER && r.2 == OLD_TS && r.4 == "{\"os\":\"x\"}" && r.5 == "log\n")
    );
    assert_eq!(rows[0].6.as_deref(), Some(OLD_TS), "seen survives");
    insert_report(&pool, "01J0000000000000000IDEA00", "idea")
        .await
        .unwrap();
    assert!(
        insert_report(&pool, "01J0000000000000000NOPE00", "nope")
            .await
            .is_err(),
        "unknown kinds are still refused"
    );
    let idx: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'bug_reports_created'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(idx, 1, "the listing index is back");
    let ok: String = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(ok, "ok");
    let broken: Vec<(String, Option<i64>, String, i64)> =
        sqlx::query_as("PRAGMA foreign_key_check")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert!(broken.is_empty(), "{broken:?}");
    sqlx::query("DELETE FROM users WHERE id = ?")
        .bind(OLD_USER)
        .execute(&pool)
        .await
        .unwrap();
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bug_reports")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(left, 0, "reports still go with their user");
}

// #584: a mic sample, opt-in per report

use base64::Engine;

fn b64(b: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(b)
}

/// A WAV-shaped blob of `len` bytes (header magic only; the server doesn't decode audio).
fn wav(len: usize, fill: u8) -> Vec<u8> {
    let mut b = vec![fill; len.max(44)];
    b[0..4].copy_from_slice(b"RIFF");
    b[8..12].copy_from_slice(b"WAVE");
    b
}

fn with_sample(kind: &str, raw: &[u8], sent: &[u8]) -> serde_json::Value {
    let mut r = report(kind, "my mic crackles", "");
    r["mic_sample"] = json!({ "raw": b64(raw), "sent": b64(sent) });
    r
}

async fn id_of(r: reqwest::Response) -> String {
    assert_eq!(r.status(), 200);
    r.json::<serde_json::Value>().await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string()
}

#[tokio::test]
async fn a_mic_sample_is_stored_beside_its_report_and_read_back() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    // 15 s at 24 kHz
    let (raw, sent) = (wav(720_044, 1), wav(720_044, 2));
    let id =
        id_of(post_json(&app, &token, "/reports", with_sample("bug", &raw, &sent)).await).await;
    let full = store::find(&app.db, &store::short(&id)).await.unwrap();
    assert!(full.has_sample);
    let s = store::mic_sample(&app.db, &id).await.unwrap().unwrap();
    assert_eq!((s.raw, s.sent), (raw, sent));

    // the CLI writes both files, and never over one already there
    let dir = tempfile::tempdir().unwrap();
    let p = store::write_sample_file(dir.path(), "ABCDEF", "raw", b"RIFF").unwrap();
    assert_eq!(p.file_name().unwrap(), "report-ABCDEF-mic-raw.wav");
    assert!(store::write_sample_file(dir.path(), "ABCDEF", "raw", b"x").is_err());
    assert_eq!(std::fs::read(&p).unwrap(), b"RIFF");
}

#[tokio::test]
async fn the_largest_report_with_a_sample_fits_the_body_limit() {
    // two WAVs at the cap and a log at its cap (the client sends half that) still fit the 3 MB route limit
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    let big = wav(store::MAX_SAMPLE_BYTES, 1);
    let mut body = with_sample("bug", &big, &big);
    body["log"] = json!("y".repeat(store::MAX_LOG_BYTES));
    let id = id_of(post_json(&app, &token, "/reports", body).await).await;
    assert!(
        store::find(&app.db, &store::short(&id))
            .await
            .unwrap()
            .has_sample
    );
}

#[tokio::test]
async fn a_report_without_a_sample_is_as_before() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    let id = id_of(post_json(&app, &token, "/reports", report("bug", "x", "")).await).await;
    let full = store::find(&app.db, &store::short(&id)).await.unwrap();
    assert!(!full.has_sample);
    assert!(store::mic_sample(&app.db, &id).await.unwrap().is_none());
}

#[tokio::test]
async fn bad_mic_samples_are_refused_and_nothing_is_stored() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    let ok = wav(1000, 0);
    let too_big = wav(store::MAX_SAMPLE_BYTES + 1, 0);
    let not_wav = vec![0u8; 1000];
    for (what, body) in [
        ("too big", with_sample("bug", &too_big, &ok)),
        ("too big sent", with_sample("bug", &ok, &too_big)),
        ("not a wav", with_sample("bug", &not_wav, &ok)),
        ("on a crash", with_sample("crash", &ok, &ok)),
        ("on an idea", {
            let mut r = json!({ "kind": "idea", "text": "x", "meta": {}, "log": "" });
            r["mic_sample"] = json!({ "raw": b64(&ok), "sent": b64(&ok) });
            r
        }),
        ("not base64", {
            let mut r = report("bug", "x", "");
            r["mic_sample"] = json!({ "raw": "!!!", "sent": b64(&ok) });
            r
        }),
    ] {
        let st = post_json(&app, &token, "/reports", body).await.status();
        assert_eq!(st, 400, "{what}");
    }
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bug_reports")
        .fetch_one(&app.db)
        .await
        .unwrap();
    let m: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM report_mic_samples")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!((n, m), (0, 0));
}

#[tokio::test]
async fn a_sample_goes_when_its_report_is_pruned() {
    let app = spawn().await;
    let (_, token) = register(&app, "alex").await;
    let ok = wav(1000, 0);
    let id = id_of(post_json(&app, &token, "/reports", with_sample("bug", &ok, &ok)).await).await;
    let old = pulse_server::db::stamp(
        jiff::Timestamp::now() - jiff::SignedDuration::from_hours(24 * 400),
    );
    sqlx::query("UPDATE bug_reports SET created_at = ? WHERE id = ?")
        .bind(old)
        .bind(&id)
        .execute(&app.db)
        .await
        .unwrap();
    pulse_server::hygiene::prune(&app.db, jiff::Timestamp::now())
        .await
        .unwrap();
    let m: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM report_mic_samples")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(m, 0);
}
