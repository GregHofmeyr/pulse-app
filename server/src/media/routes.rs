use std::sync::Arc;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::rejection::{BytesRejection, QueryRejection};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{StatusCode, header};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use pulse_protocol::rest::MediaInfo;
use serde::Deserialize;
use tokio::sync::Semaphore;

use super::{CONTENT_TYPE, MediaKind, process};
use crate::AppState;
use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};

/// Bodies a little over the processing limit still reach it, so they get its clear message.
const BODY_LIMIT: usize = process::MAX_INPUT + 64 * 1024;
/// The same for avatars and banners, which may be bigger.
const PROFILE_BODY_LIMIT: usize = process::PROFILE_MAX_INPUT + 64 * 1024;

/// Sound files a little over the limit still reach the parser, which names the problem.
const SOUND_BODY_LIMIT: usize = pulse_protocol::sound::MAX_BYTES + 4096;

/// At most this many uploads processed at once: decoding and resizing is the costly part, so this
/// bounds the CPU/RAM a burst of uploads can take.
const PROCESS_PARALLELISM: usize = 2;
static PROCESS_SLOTS: std::sync::LazyLock<Arc<Semaphore>> =
    std::sync::LazyLock::new(|| Arc::new(Semaphore::new(PROCESS_PARALLELISM)));

/// Small avatar copies (`?size=96`) get slots of their own: a list's first requests come in bursts, and must neither
/// wait behind uploads nor make uploads wait behind them.
const SMALL_AVATAR_PARALLELISM: usize = 2;
static SMALL_AVATAR_SLOTS: std::sync::LazyLock<Arc<Semaphore>> =
    std::sync::LazyLock::new(|| Arc::new(Semaphore::new(SMALL_AVATAR_PARALLELISM)));

/// [`run_processing`] for a small avatar copy, on [`SMALL_AVATAR_SLOTS`]. A panic is an `Err`.
pub(crate) async fn run_small_avatar<T: Send + 'static>(
    job: impl FnOnce() -> T + Send + 'static,
) -> AppResult<T> {
    run_in_slot(SMALL_AVATAR_SLOTS.clone(), job).await
}

/// Run CPU-bound image work (emoji uploads, Go Live previews) on the blocking pool, sharing the
/// same [`PROCESS_PARALLELISM`] slots.
pub(crate) async fn run_processing<T: Send + 'static>(
    job: impl FnOnce() -> T + Send + 'static,
) -> AppResult<T> {
    run_in_slot(PROCESS_SLOTS.clone(), job).await
}

/// Run `job` on the blocking pool once one of `slots` is free. The slot moves into the task, so it
/// is held while the work runs even if the client goes away.
async fn run_in_slot<T: Send + 'static>(
    slots: Arc<Semaphore>,
    job: impl FnOnce() -> T + Send + 'static,
) -> AppResult<T> {
    let slot = slots
        .acquire_owned()
        .await
        .map_err(|e| anyhow::anyhow!("processing slots closed: {e}"))?;
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        job()
    })
    .await
    .map_err(|e| anyhow::anyhow!("image processing panicked: {e}").into())
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/media/emoji",
            post(upload_emoji).layer(DefaultBodyLimit::max(BODY_LIMIT)),
        )
        .route(
            "/media/quote",
            post(upload_quote).layer(DefaultBodyLimit::max(BODY_LIMIT)),
        )
        .route(
            "/media/clip-thumb",
            post(upload_clip_thumb).layer(DefaultBodyLimit::max(BODY_LIMIT)),
        )
        .route(
            "/media/avatar",
            post(upload_avatar).layer(DefaultBodyLimit::max(PROFILE_BODY_LIMIT)),
        )
        .route(
            "/media/banner",
            post(upload_banner).layer(DefaultBodyLimit::max(PROFILE_BODY_LIMIT)),
        )
        .route(
            "/media/sound",
            post(upload_sound).layer(DefaultBodyLimit::max(SOUND_BODY_LIMIT)),
        )
        .route("/media/{hash}", get(fetch))
}

async fn upload_emoji(
    state: State<AppState>,
    user: AuthUser,
    body: Result<Bytes, BytesRejection>,
) -> AppResult<Json<MediaInfo>> {
    upload(state, user, body, MediaKind::Emoji, process::emoji).await
}

/// Same checks and limits as an emoji upload; see [`process::quote_image`] for what comes out.
async fn upload_quote(
    state: State<AppState>,
    user: AuthUser,
    body: Result<Bytes, BytesRejection>,
) -> AppResult<Json<MediaInfo>> {
    upload(state, user, body, MediaKind::Quote, process::quote_image).await
}

/// A clip's poster: same limits and processing as a quote image, stored as `clip_thumb`.
async fn upload_clip_thumb(
    state: State<AppState>,
    user: AuthUser,
    body: Result<Bytes, BytesRejection>,
) -> AppResult<Json<MediaInfo>> {
    upload(
        state,
        user,
        body,
        MediaKind::ClipThumb,
        process::quote_image,
    )
    .await
}

/// `?x=&y=&w=&h=`: a crop rectangle in source pixels. All four or none.
#[derive(Deserialize)]
struct CropQuery {
    x: Option<String>,
    y: Option<String>,
    w: Option<String>,
    h: Option<String>,
}

impl CropQuery {
    fn crop(&self) -> AppResult<Option<process::Crop>> {
        let all = [&self.x, &self.y, &self.w, &self.h];
        if all.iter().all(|v| v.is_none()) {
            return Ok(None);
        }
        let bad = || AppError::BadRequest("the crop needs x, y, w and h".into());
        let n = |v: &Option<String>| {
            v.as_deref()
                .and_then(|v| v.parse::<u32>().ok())
                .ok_or_else(bad)
        };
        Ok(Some(process::Crop {
            x: n(&self.x)?,
            y: n(&self.y)?,
            w: n(&self.w)?,
            h: n(&self.h)?,
        }))
    }
}

/// An avatar: cropped if asked, then covered to 256×256; see [`process::avatar`].
async fn upload_avatar(
    state: State<AppState>,
    user: AuthUser,
    Query(q): Query<CropQuery>,
    body: Result<Bytes, BytesRejection>,
) -> AppResult<Json<MediaInfo>> {
    let crop = q.crop()?;
    upload(state, user, body, MediaKind::Avatar, move |b| {
        process::avatar(b, crop)
    })
    .await
}

/// A banner: cropped if asked, then covered; see [`process::banner`].
async fn upload_banner(
    state: State<AppState>,
    user: AuthUser,
    Query(q): Query<CropQuery>,
    body: Result<Bytes, BytesRejection>,
) -> AppResult<Json<MediaInfo>> {
    let crop = q.crop()?;
    upload(state, user, body, MediaKind::Banner, move |b| {
        process::banner(b, crop)
    })
    .await
}

/// What every image upload does: size, rate limit, disk guard, a processing slot, then store.
async fn upload(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    body: Result<Bytes, BytesRejection>,
    kind: MediaKind,
    process: impl FnOnce(&[u8]) -> Result<process::Processed, process::ProcessError> + Send + 'static,
) -> AppResult<Json<MediaInfo>> {
    // Past the body limit axum would answer in plain text; keep to the API's JSON error shape.
    let body = body.map_err(|e| {
        if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
            AppError::PayloadTooLarge(
                match kind {
                    MediaKind::Avatar | MediaKind::Banner => process::ProcessError::ProfileTooBig,
                    _ => process::ProcessError::TooBig,
                }
                .to_string(),
            )
        } else {
            AppError::BadRequest("the upload couldn't be read".into())
        }
    })?;
    if !s.limits.upload_user.hit(&me.to_string()) {
        return Err(AppError::TooManyRequests(None));
    }
    let dir = &s.cfg.media_dir;
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|e| anyhow::anyhow!("create {}: {e}", dir.display()))?;
    // The upload adds `media` rows as well as files: both volumes need room.
    super::writes_ok(&s.cfg)?;
    let processed = run_processing(move || process(&body))
        .await?
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    let info = super::put(&s.db, dir, kind, &processed, me).await?;
    tracing::info!(%me, hash = %info.hash, frames = info.frames, kind = kind.as_str(), "media stored");
    Ok(Json(info))
}

/// A soundboard sound: checked as an Ogg Opus file (length, size, checksums) and stored as sent.
async fn upload_sound(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    body: Result<Bytes, BytesRejection>,
) -> AppResult<Json<MediaInfo>> {
    let body = body.map_err(|e| {
        if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
            AppError::PayloadTooLarge(pulse_protocol::sound::SoundFileError::TooLarge.to_string())
        } else {
            AppError::BadRequest("the upload couldn't be read".into())
        }
    })?;
    if !s.limits.upload_user.hit(&me.to_string()) {
        return Err(AppError::TooManyRequests(None));
    }
    let dir = &s.cfg.media_dir;
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|e| anyhow::anyhow!("create {}: {e}", dir.display()))?;
    super::writes_ok(&s.cfg)?;
    if body.len() > pulse_protocol::sound::MAX_BYTES {
        return Err(AppError::PayloadTooLarge(
            pulse_protocol::sound::SoundFileError::TooLarge.to_string(),
        ));
    }
    pulse_protocol::sound::parse_ogg_opus(&body)
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    let info = super::put_sound(&s.db, dir, &body, me).await?;
    tracing::info!(%me, hash = %info.hash, "sound stored");
    Ok(Json(info))
}

/// `?size=96`: a still avatar's small copy instead (see [`super::avatar_small`]). Any other size, or a file with no
/// small copy, gets the original, so a client can always ask.
#[derive(Deserialize)]
struct FetchQuery {
    size: Option<String>,
}

async fn fetch(
    State(s): State<AppState>,
    AuthUser(_): AuthUser,
    Path(hash): Path<String>,
    q: Result<Query<FetchQuery>, QueryRejection>,
) -> AppResult<impl IntoResponse> {
    let path = super::path_for(&s.cfg.media_dir, &hash).ok_or(AppError::NotFound)?;
    // a query that doesn't parse is ignored: the original, never a 400
    let size = q.ok().and_then(|Query(q)| q.size);
    if size.as_deref() == Some(process::AVATAR_SMALL_SIDE.to_string().as_str())
        && let Some(bytes) = super::avatar_small(&s.db, &s.cfg, &hash).await?
    {
        return Ok(media_response(CONTENT_TYPE.to_string(), bytes));
    }
    let bytes = match tokio::fs::read(path).await {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(AppError::NotFound),
        Err(e) => return Err(anyhow::Error::from(e).context("read media").into()),
    };
    // Images are all webp; a sound row says otherwise.
    let content_type: Option<String> =
        sqlx::query_scalar("SELECT content_type FROM media WHERE hash = ?")
            .bind(&hash)
            .fetch_optional(&s.db)
            .await?;
    let content_type = content_type.unwrap_or_else(|| CONTENT_TYPE.to_string());
    Ok(media_response(content_type, bytes))
}

fn media_response(content_type: String, bytes: Vec<u8>) -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, content_type),
            // Content-addressed: the bytes behind a hash never change, nor does the small copy made from them.
            (
                header::CACHE_CONTROL,
                "private, max-age=31536000, immutable".to_string(),
            ),
        ],
        bytes,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Condvar, Mutex};
    use std::time::Duration;

    #[tokio::test]
    async fn a_third_job_waits_while_two_run() {
        let slots = Arc::new(Semaphore::new(PROCESS_PARALLELISM));
        let gate = Arc::new((Mutex::new(false), Condvar::new()));
        let started = Arc::new(AtomicUsize::new(0));
        let jobs: Vec<_> = (0..3)
            .map(|_| {
                let (slots, gate, started) = (slots.clone(), gate.clone(), started.clone());
                tokio::spawn(run_in_slot(slots, move || {
                    started.fetch_add(1, Ordering::SeqCst);
                    let (open, cv) = &*gate;
                    // Bounded, so a failing run ends instead of hanging on blocked threads.
                    let _ =
                        cv.wait_timeout_while(open.lock().unwrap(), Duration::from_secs(5), |o| {
                            !*o
                        });
                }))
            })
            .collect();
        // Wait for the first two to start (bounded), then give a third time to wrongly follow.
        for _ in 0..500 {
            if started.load(Ordering::SeqCst) >= 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
        let running = started.load(Ordering::SeqCst);
        // Release first, so a failed assertion doesn't leave blocked threads hanging the runtime.
        *gate.0.lock().unwrap() = true;
        gate.1.notify_all();
        assert_eq!(running, 2, "the third must wait");
        for j in jobs {
            j.await.unwrap().unwrap();
        }
        assert_eq!(started.load(Ordering::SeqCst), 3);
    }
}
