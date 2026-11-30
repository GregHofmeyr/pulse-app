//! Migration 0090 (#690): `users.status` and `user_badges.first_earner` go, every other column of every row stays,
//! and badges still know their firsts (from `badge_firsts`).

use std::borrow::Cow;

use sqlx::sqlite::SqliteConnectOptions;

/// alex, as a real id so the badge read can take it.
const ALEX: &str = "01JD0000000000000000000001";
const TS: &str = "2026-10-01T00:00:00.000Z";

async fn columns(pool: &sqlx::SqlitePool, table: &str) -> Vec<String> {
    sqlx::query_scalar("SELECT name FROM pragma_table_info(?) ORDER BY cid")
        .bind(table)
        .fetch_all(pool)
        .await
        .unwrap()
}

/// Every column of every row of `table` except `dropped`, as SQL literals.
async fn rows(pool: &sqlx::SqlitePool, table: &str, dropped: &str) -> Vec<String> {
    let cols: Vec<String> = columns(pool, table)
        .await
        .into_iter()
        .filter(|c| c != dropped)
        .map(|c| format!("quote({c})"))
        .collect();
    let q = format!(
        "SELECT {} FROM {table} ORDER BY 1",
        cols.join(" || ',' || ")
    );
    sqlx::query_scalar(sqlx::AssertSqlSafe(&*q))
        .fetch_all(pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn migration_0090_drops_the_dead_columns_and_keeps_the_rows() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.db");
    let opts = SqliteConnectOptions::new()
        .filename(&path)
        .create_if_missing(true)
        .foreign_keys(false);
    let pool = sqlx::SqlitePool::connect_with(opts).await.unwrap();
    let mut migrator = sqlx::migrate::Migrator::new(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations"),
    )
    .await
    .unwrap();
    assert!(
        migrator.migrations.iter().any(|m| m.version == 90),
        "0090 exists"
    );
    migrator.migrations = Cow::Owned(
        migrator
            .migrations
            .iter()
            .filter(|m| m.version < 90)
            .cloned()
            .collect(),
    );
    migrator.run(&pool).await.unwrap();

    for q in [
        format!(
            "INSERT INTO users (id, username, password_hash, created_at, status, presence) VALUES ('{ALEX}', 'alex', 'x', '{TS}', 'dnd', 'invisible')"
        ),
        format!(
            "INSERT INTO users (id, username, password_hash, created_at) VALUES ('U2', 'sam', 'x', '{TS}')"
        ),
        format!(
            "INSERT INTO user_badges (user_id, badge_key, earned_at, first_earner, tier, showcase, seen) VALUES ('{ALEX}', 'the_yapper', '{TS}', 1, 2, 0, 1)"
        ),
        format!(
            "INSERT INTO user_badges (user_id, badge_key, earned_at) VALUES ('U2', 'night_owl', '{TS}')"
        ),
        format!(
            "INSERT INTO badge_firsts (badge_key, tier, user_id, earned_at) VALUES ('the_yapper', 2, '{ALEX}', '{TS}')"
        ),
    ] {
        sqlx::query(sqlx::AssertSqlSafe(&*q))
            .execute(&pool)
            .await
            .unwrap_or_else(|e| panic!("{q}: {e}"));
    }
    let users = rows(&pool, "users", "status").await;
    let badges = rows(&pool, "user_badges", "first_earner").await;
    let user_cols: Vec<String> = columns(&pool, "users")
        .await
        .into_iter()
        .filter(|c| c != "status")
        .collect();
    pool.close().await;

    let pool = pulse_server::db::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    assert_eq!(
        columns(&pool, "users").await,
        user_cols,
        "only `status` went"
    );
    assert_eq!(
        columns(&pool, "user_badges").await,
        [
            "user_id",
            "badge_key",
            "earned_at",
            "tier",
            "showcase",
            "seen"
        ]
    );
    assert_eq!(rows(&pool, "users", "").await, users, "every user row");
    assert_eq!(
        rows(&pool, "user_badges", "").await,
        badges,
        "every badge row"
    );
    let broken: Vec<(String, i64, String, i64)> = sqlx::query_as("PRAGMA foreign_key_check")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert!(broken.is_empty(), "{broken:?}");

    // the badge read still finds alex's first, and sam's badge has none
    let mut conn = pool.acquire().await.unwrap();
    let alex = pulse_server::badges::engine::held(&mut conn, ALEX.parse().unwrap())
        .await
        .unwrap();
    assert_eq!(
        (
            alex[0].tier,
            alex[0].first_earner,
            alex[0].first_tiers.clone()
        ),
        (2, true, vec![2])
    );
    drop(conn);

    // new rows still go in, and deleting a user still takes their badges
    sqlx::query(
        "INSERT INTO users (id, username, password_hash, created_at) VALUES ('U3', 'kim', 'x', ?)",
    )
    .bind(TS)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("DELETE FROM users WHERE id = 'U2'")
        .execute(&pool)
        .await
        .unwrap();
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_badges WHERE user_id = 'U2'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(left, 0, "ON DELETE CASCADE still works");
}
