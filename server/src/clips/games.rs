//! The per-server games registry that clips and builds are tagged with. Games are never deleted. A game can carry a
//! build notes template (#626) that any member of its server sets or clears.

use axum::extract::{Path, State};
use axum::routing::{post, put};
use axum::{Json, Router};
use pulse_protocol::gateway::Event;
use pulse_protocol::ids::{GameId, ServerId, UserId};
use pulse_protocol::rest::{AddGameRequest, Game, SetBuildTemplateRequest, build_limits};
use sqlx::SqlitePool;

use crate::AppState;
use crate::auth::AuthUser;
use crate::db::{begin_write, now};
use crate::error::{AppError, AppResult};
use crate::quotes::name_key;
use crate::servers::routes::is_server_member;

pub const MAX_NAME: usize = 40;
pub const MAX_PER_SERVER: i64 = 300;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/games", post(add))
        .route("/games/{id}/build-template", put(set_build_template))
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    server_id: String,
    name: String,
    created_by: Option<String>,
    created_at: String,
    build_template: Option<String>,
    build_template_by: Option<String>,
    build_template_at: Option<String>,
}

const SELECT: &str = "SELECT id, server_id, name, created_by, created_at, build_template, build_template_by, \
     build_template_at FROM games";

fn from_row(r: Row) -> AppResult<Game> {
    let user = |u: Option<String>| -> AppResult<Option<UserId>> {
        Ok(u.map(|u| u.parse::<UserId>())
            .transpose()
            .map_err(anyhow::Error::from)?)
    };
    let Row {
        id,
        server_id,
        name,
        created_by,
        created_at,
        build_template,
        build_template_by,
        build_template_at,
    } = r;
    Ok(Game {
        id: id.parse::<GameId>().map_err(anyhow::Error::from)?,
        server_id: server_id.parse::<ServerId>().map_err(anyhow::Error::from)?,
        name,
        created_by: user(created_by)?,
        created_at,
        build_template,
        build_template_by: user(build_template_by)?,
        build_template_at,
    })
}

/// A game's build notes template (#626), for a build of it saved with these notes: the template's text when it has
/// one, trimmed as notes are.
pub async fn build_template(
    c: impl sqlx::SqliteExecutor<'_>,
    game: Option<GameId>,
) -> AppResult<Option<String>> {
    let Some(game) = game else { return Ok(None) };
    let t: Option<Option<String>> =
        sqlx::query_scalar("SELECT build_template FROM games WHERE id = ?")
            .bind(game.to_string())
            .fetch_optional(c)
            .await?;
    Ok(t.flatten().map(|t| t.trim().to_string()))
}

/// `PUT /games/{id}/build-template` (#626): set or clear (`None` or blank) a game's build notes template. Any member of
/// the game's server may; 404 for anyone else. Its members hear `GameUpdated`.
async fn set_build_template(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<GameId>,
    Json(req): Json<SetBuildTemplateRequest>,
) -> AppResult<Json<Game>> {
    if !s.limits.mutate_user.hit(&me.to_string()) {
        return Err(AppError::TooManyRequests(None));
    }
    crate::media::writes_ok(&s.cfg)?;
    let server: Option<String> = sqlx::query_scalar("SELECT server_id FROM games WHERE id = ?")
        .bind(id.to_string())
        .fetch_optional(&s.db)
        .await?;
    let server: ServerId = server
        .ok_or(AppError::NotFound)?
        .parse()
        .map_err(anyhow::Error::from)?;
    if !is_server_member(&s.db, server, me).await? {
        return Err(AppError::NotFound);
    }
    let body = req
        .body
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty())
        .map(str::to_string);
    if body
        .as_ref()
        .is_some_and(|b| b.chars().count() > build_limits::TEMPLATE_CHARS)
    {
        return Err(AppError::BadRequest(
            "A template can be up to 1000 characters.".into(),
        ));
    }
    let mut tx = begin_write(&s.db).await?;
    crate::servers::routes::server_live_in(&mut tx, server).await?;
    sqlx::query(
        "UPDATE games SET build_template = ?, build_template_by = ?, build_template_at = ? WHERE id = ?",
    )
    .bind(&body)
    .bind(me.to_string())
    .bind(now())
    .bind(id.to_string())
    .execute(&mut *tx)
    .await?;
    let row: Row = sqlx::query_as(sqlx::AssertSqlSafe(format!("{SELECT} WHERE id = ?")))
        .bind(id.to_string())
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    let game = from_row(row)?;
    s.hub
        .publish(&s.db, Event::GameUpdated { game: game.clone() })
        .await;
    Ok(Json(game))
}

/// Every server's games, by name (the client filters by server).
pub async fn for_ready(db: &SqlitePool) -> AppResult<Vec<Game>> {
    // a deleted server's are gone with it (#184)
    let rows: Vec<Row> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{SELECT} WHERE server_id NOT IN {} ORDER BY name_key, id",
        crate::access::DELETED_SERVERS
    )))
    .fetch_all(db)
    .await?;
    rows.into_iter().map(from_row).collect()
}

/// Whether `game` is in `server`'s registry.
pub async fn in_server(db: &SqlitePool, server: ServerId, game: GameId) -> AppResult<bool> {
    let found: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM games WHERE id = ? AND server_id = ?")
            .bind(game.to_string())
            .bind(server.to_string())
            .fetch_optional(db)
            .await?;
    Ok(found.is_some())
}

/// The name as stored: trimmed, inner whitespace collapsed, 1..=[`MAX_NAME`] characters.
fn clean_name(name: &str) -> AppResult<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() || name.chars().count() > MAX_NAME {
        return Err(AppError::BadRequest(format!(
            "a game name is 1 to {MAX_NAME} characters"
        )));
    }
    Ok(name)
}

async fn add(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(server): Path<ServerId>,
    Json(req): Json<AddGameRequest>,
) -> AppResult<Json<Game>> {
    if !s.limits.mutate_user.hit(&me.to_string()) {
        return Err(AppError::TooManyRequests(None));
    }
    crate::media::writes_ok(&s.cfg)?;
    if !is_server_member(&s.db, server, me).await? {
        return Err(AppError::Forbidden);
    }
    let name = clean_name(&req.name)?;
    let key = name_key(&name);
    let mut tx = begin_write(&s.db).await?;
    // a server deleted since the member check above takes no new game (#287)
    crate::servers::routes::server_live_in(&mut tx, server).await?;
    let existing: Option<Row> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{SELECT} WHERE server_id = ? AND name_key = ?"
    )))
    .bind(server.to_string())
    .bind(&key)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(row) = existing {
        return Ok(Json(from_row(row)?));
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games WHERE server_id = ?")
        .bind(server.to_string())
        .fetch_one(&mut *tx)
        .await?;
    if count >= MAX_PER_SERVER {
        return Err(AppError::BadRequest(
            "This server has too many games.".into(),
        ));
    }
    let id = GameId::new();
    sqlx::query(
        "INSERT INTO games (id, server_id, name, name_key, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(id.to_string())
    .bind(server.to_string())
    .bind(&name)
    .bind(&key)
    .bind(me.to_string())
    .bind(now())
    .execute(&mut *tx)
    .await?;
    let row: Row = sqlx::query_as(sqlx::AssertSqlSafe(format!("{SELECT} WHERE id = ?")))
        .bind(id.to_string())
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    let game = from_row(row)?;
    s.hub
        .publish(&s.db, Event::GameAdded { game: game.clone() })
        .await;
    Ok(Json(game))
}
