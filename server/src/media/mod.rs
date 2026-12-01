//! The media store: processed uploads on disk, content-addressed by SHA-256, one `media` row each.

pub mod process;
pub mod r2;
pub mod routes;

use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::Context;
use pulse_protocol::ids::UserId;
use pulse_protocol::rest::MediaInfo;
use sha2::{Digest, Sha256};
use sqlx::{SqliteConnection, SqlitePool};

use crate::error::AppResult;
pub use process::Processed;

pub const CONTENT_TYPE: &str = "image/webp";
pub const SOUND_CONTENT_TYPE: &str = "audio/ogg";
/// Below this much free space, uploads still work but the logs say so.
#[cfg(unix)]
const WARN_FREE_BYTES: u64 = 5 * 1024 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MediaKind {
    Emoji,
    Quote,
    /// A clip's video: stored in R2, never on disk.
    Clip,
    /// A clip's poster image: on disk like emoji.
    ClipThumb,
    /// A profile picture: on disk, with an animation's still.
    Avatar,
    /// A profile banner: on disk, with an animation's still.
    Banner,
    /// A link preview's thumbnail, fetched by the server: on disk, always a still.
    LinkThumb,
    /// A soundboard sound: an Ogg Opus file on disk.
    Sound,
    /// A badge's picture (#225), from the admin command: on disk, always a still.
    BadgeArt,
}

/// Where a media row's bytes live.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Location {
    Disk,
    R2,
}

impl Location {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Disk => "disk",
            Self::R2 => "r2",
        }
    }
}

impl MediaKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Emoji => "emoji",
            Self::Quote => "quote",
            Self::Clip => "clip",
            Self::ClipThumb => "clip_thumb",
            Self::Avatar => "avatar",
            Self::Banner => "banner",
            Self::LinkThumb => "link_thumb",
            Self::Sound => "sound",
            Self::BadgeArt => "badge_art",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "emoji" => Some(Self::Emoji),
            "quote" => Some(Self::Quote),
            "clip" => Some(Self::Clip),
            "clip_thumb" => Some(Self::ClipThumb),
            "avatar" => Some(Self::Avatar),
            "banner" => Some(Self::Banner),
            "link_thumb" => Some(Self::LinkThumb),
            "sound" => Some(Self::Sound),
            "badge_art" => Some(Self::BadgeArt),
            _ => None,
        }
    }
    pub fn location(self) -> Location {
        match self {
            Self::Clip => Location::R2,
            Self::Emoji
            | Self::Quote
            | Self::ClipThumb
            | Self::Avatar
            | Self::Banner
            | Self::LinkThumb
            | Self::Sound
            | Self::BadgeArt => Location::Disk,
        }
    }
}

/// A fresh server-assigned media key: 64 lowercase hex from 32 random bytes. It has a content
/// hash's shape (so `valid_hash` holds) but is not one.
pub fn new_key() -> String {
    hex::encode(rand::random::<[u8; 32]>())
}

/// Record an object stored remotely (the caller has a signed upload for it): the `media` row for
/// `key`. Takes a connection so a caller can do it inside its own transaction.
pub async fn put_remote(
    db: &mut SqliteConnection,
    kind: MediaKind,
    key: &str,
    size: u64,
    width: u32,
    height: u32,
    by: UserId,
) -> AppResult<()> {
    debug_assert_eq!(kind.location(), Location::R2);
    let size = i64::try_from(size).context("a stored size must fit an i64")?;
    sqlx::query(
        "INSERT INTO media (hash, kind, content_type, size, width, height, frames, still_hash,
                            uploaded_by, created_at, location)
         VALUES (?, ?, 'video/mp4', ?, ?, ?, 0, NULL, ?, ?, ?)",
    )
    .bind(key)
    .bind(kind.as_str())
    .bind(size)
    .bind(width)
    .bind(height)
    .bind(by.to_string())
    .bind(crate::db::now())
    .bind(kind.location().as_str())
    .execute(db)
    .await?;
    Ok(())
}

/// `dir/ab/abcdef….webp`, sharded by the hash's first two characters. `None` unless `hash` is a
/// stored-hash shape (64 lowercase hex), so nothing else can name a path.
pub fn path_for(dir: &Path, hash: &str) -> Option<PathBuf> {
    valid_hash(hash).then(|| dir.join(&hash[..2]).join(format!("{hash}.webp")))
}

/// `dir/ab/abcdef….96.webp`: the small copy of a still avatar (see [`avatar_small`]), beside its original. Not a
/// content address and never a `media` row: it is derived from the row's file and goes with it (see [`cleanup`]).
pub fn small_path_for(dir: &Path, hash: &str) -> Option<PathBuf> {
    valid_hash(hash).then(|| {
        dir.join(&hash[..2])
            .join(format!("{hash}.{}.webp", process::AVATAR_SMALL_SIDE))
    })
}

/// The small copy of the avatar stored as `hash` (`GET /media/{hash}?size=96`): from disk, else made from the
/// original on first request and kept. `None` when there is none to give (not a still avatar, its file is gone, or it
/// couldn't be scaled): the caller serves the original, so a picture never fails to show because of its small copy.
///
/// Made lazily rather than backfilled: no migration or startup job, every avatar ever stored (and any stored later)
/// gets one the first time a list asks, under the same two processing slots as uploads; a burst of first requests
/// costs one 256 px decode and resize each. Two at once both write the same bytes; the rename makes that harmless.
pub async fn avatar_small(
    db: &SqlitePool,
    cfg: &crate::config::Config,
    hash: &str,
) -> AppResult<Option<Vec<u8>>> {
    let dir = cfg.media_dir.as_path();
    let (Some(small), Some(original)) = (small_path_for(dir, hash), path_for(dir, hash)) else {
        return Ok(None);
    };
    if let Ok(bytes) = tokio::fs::read(&small).await {
        return Ok(Some(bytes));
    }
    let row: Option<(String, u32)> =
        sqlx::query_as("SELECT kind, frames FROM media WHERE hash = ?")
            .bind(hash)
            .fetch_optional(db)
            .await?;
    if !matches!(&row, Some((kind, 1)) if kind == MediaKind::Avatar.as_str()) {
        return Ok(None);
    }
    let Ok(stored) = tokio::fs::read(&original).await else {
        return Ok(None);
    };
    // its own slots, so a burst of first requests (a big server's member list) never queues uploads; a job that fails
    // or panics serves the original
    let Ok(Some(bytes)) = routes::run_small_avatar(move || process::avatar_small(&stored)).await
    else {
        tracing::warn!(
            hash,
            "an avatar's small copy couldn't be made; serving the original"
        );
        return Ok(None);
    };
    // on a nearly full disk it is served but not kept (the next request makes it again)
    if disk_ok(dir, cfg.media_min_free_bytes).is_err() {
        return Ok(Some(bytes));
    }
    if let Err(e) = ensure_file(&small, hash, &bytes).await {
        // still served: only the next request pays for it again
        tracing::warn!(error = %e, hash, "an avatar's small copy couldn't be kept");
    }
    Ok(Some(bytes))
}

/// What a stored hash looks like; anything else never reaches the filesystem.
pub fn valid_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Store a processed upload (its still first, then the file pointing at it) and describe it.
/// Storing the same bytes again reuses the existing file and row.
pub async fn put(
    db: &SqlitePool,
    dir: &Path,
    kind: MediaKind,
    meta: &Processed,
    by: UserId,
) -> AppResult<MediaInfo> {
    put_by(db, dir, kind, meta, Some(by)).await
}

/// [`put`] with no uploader for what no one uploads through the app (badge art, from the admin
/// command).
pub async fn put_by(
    db: &SqlitePool,
    dir: &Path,
    kind: MediaKind,
    meta: &Processed,
    by: Option<UserId>,
) -> AppResult<MediaInfo> {
    let mut still_hash = None;
    if let Some(still) = &meta.still {
        still_hash = Some(put_one(db, dir, kind, still, meta, 1, None, by).await?);
    }
    let hash = put_one(
        db,
        dir,
        kind,
        &meta.webp,
        meta,
        meta.frames,
        still_hash.as_deref(),
        by,
    )
    .await?;
    Ok(MediaInfo {
        hash,
        content_type: CONTENT_TYPE.into(),
        width: meta.width,
        height: meta.height,
        frames: meta.frames,
        animated: meta.frames > 1,
        still_hash,
    })
}

/// Store a validated Ogg Opus file and describe it. Same bytes again reuse the file and row.
/// The `.webp` in the path is only a storage name (see [`path_for`]); `fetch` serves the row's
/// content type.
pub async fn put_sound(
    db: &SqlitePool,
    dir: &Path,
    bytes: &[u8],
    by: UserId,
) -> AppResult<MediaInfo> {
    let hash = hex::encode(Sha256::digest(bytes));
    let path = path_for(dir, &hash).expect("a SHA-256 hex digest is a valid hash");
    ensure_file(&path, &hash, bytes).await?;
    // As in `put_one`: a re-upload restarts the grace period.
    sqlx::query(
        "INSERT INTO media (hash, kind, content_type, size, width, height, frames, still_hash,
                            uploaded_by, created_at)
         VALUES (?, ?, ?, ?, 0, 0, 0, NULL, ?, ?)
         ON CONFLICT (hash) DO UPDATE SET created_at = excluded.created_at",
    )
    .bind(&hash)
    .bind(MediaKind::Sound.as_str())
    .bind(SOUND_CONTENT_TYPE)
    .bind(bytes.len() as i64)
    .bind(by.to_string())
    .bind(crate::db::now())
    .execute(db)
    .await?;
    ensure_file(&path, &hash, bytes).await?;
    Ok(MediaInfo {
        hash,
        content_type: SOUND_CONTENT_TYPE.into(),
        width: 0,
        height: 0,
        frames: 0,
        animated: false,
        still_hash: None,
    })
}

#[allow(clippy::too_many_arguments)]
async fn put_one(
    db: &SqlitePool,
    dir: &Path,
    kind: MediaKind,
    bytes: &[u8],
    meta: &Processed,
    frames: u32,
    still_hash: Option<&str>,
    by: Option<UserId>,
) -> AppResult<String> {
    let hash = hex::encode(Sha256::digest(bytes));
    let path = path_for(dir, &hash).expect("a SHA-256 hex digest is a valid hash");
    ensure_file(&path, &hash, bytes).await?;
    // A re-upload restarts the cleanup grace period, so a hash the client was just given is
    // never swept from under it.
    sqlx::query(
        "INSERT INTO media (hash, kind, content_type, size, width, height, frames, still_hash,
                            uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (hash) DO UPDATE SET created_at = excluded.created_at",
    )
    .bind(&hash)
    .bind(kind.as_str())
    .bind(CONTENT_TYPE)
    .bind(bytes.len() as i64)
    .bind(meta.width)
    .bind(meta.height)
    .bind(frames)
    .bind(still_hash)
    .bind(by.map(|u| u.to_string()))
    .bind(crate::db::now())
    .execute(db)
    .await?;
    // Again after the row exists: a cleanup that deleted this row just before our insert may have
    // unlinked the file after the first check (it does so inside its transaction, so by now it is
    // done). A row must never outlive its file.
    ensure_file(&path, &hash, bytes).await?;
    Ok(hash)
}

/// Write `bytes` at `path` unless it is already there (which also restores a file that went missing).
async fn ensure_file(path: &Path, hash: &str, bytes: &[u8]) -> AppResult<()> {
    if tokio::fs::try_exists(path).await.unwrap_or(false) {
        return Ok(());
    }
    let shard = path.parent().expect("sharded path");
    tokio::fs::create_dir_all(shard)
        .await
        .with_context(|| format!("create {}", shard.display()))?;
    // Write then rename, so a crash never leaves a truncated file under a real hash.
    let tmp = shard.join(format!("{hash}.{:016x}.tmp", rand::random::<u64>()));
    tokio::fs::write(&tmp, bytes)
        .await
        .with_context(|| format!("write {}", tmp.display()))?;
    tokio::fs::rename(&tmp, path)
        .await
        .with_context(|| format!("rename to {}", path.display()))?;
    Ok(())
}

/// Refuse when the filesystem holding `dir` has less than `min_free` bytes free (see [`writes_ok`]).
fn disk_ok(dir: &Path, min_free: u64) -> AppResult<()> {
    #[cfg(unix)]
    {
        let st = rustix::fs::statvfs(dir).with_context(|| format!("statvfs {}", dir.display()))?;
        let free = st.f_bavail.saturating_mul(st.f_frsize);
        if free < min_free {
            tracing::error!(free, dir = %dir.display(), "media disk full, refusing uploads");
            return Err(crate::error::AppError::InsufficientStorage);
        }
        if free < WARN_FREE_BYTES {
            tracing::warn!(free, dir = %dir.display(), "media disk nearly full");
        }
    }
    #[cfg(not(unix))]
    let _ = (dir, min_free);
    Ok(())
}

/// The directory holding the SQLite file named by `db_url`; `None` for in-memory databases.
fn db_dir(db_url: &str) -> Option<PathBuf> {
    let rest = db_url
        .strip_prefix("sqlite://")
        .or_else(|| db_url.strip_prefix("sqlite:"))
        .unwrap_or(db_url);
    let path = rest.split('?').next().unwrap_or(rest);
    if path.is_empty() || path == ":memory:" {
        return None;
    }
    match Path::new(path).parent() {
        Some(p) if !p.as_os_str().is_empty() => Some(p.to_path_buf()),
        _ => Some(PathBuf::from(".")),
    }
}

/// `dir`, or its nearest ancestor that exists (the media dir is created on first upload).
fn existing_ancestor(dir: &Path) -> &Path {
    dir.ancestors().find(|d| d.exists()).unwrap_or(dir)
}

/// The same free-space check for a write that grows the database (a message, a report, an
/// emoji, an upload): refuses when either the database's directory or the media directory is low.
/// Usually these are one volume; they are both checked in case they are not.
pub fn writes_ok(cfg: &crate::config::Config) -> AppResult<()> {
    if let Some(dir) = db_dir(&cfg.db_url) {
        disk_ok(existing_ancestor(&dir), cfg.media_min_free_bytes)?;
    }
    disk_ok(existing_ancestor(&cfg.media_dir), cfg.media_min_free_bytes)
}

/// Delete disk media nothing uses that is older than `grace` (remote rows belong to the clips
/// sweeper): rows, then their files, in one transaction. A re-upload's insert waits for the
/// commit, so it sees the files gone and rewrites them (see `put_one`). A still goes with its
/// parent. Returns how many were deleted. Sports is benched but `sports_media` still keeps its team logos, so the
/// table's rows still point at files if it comes back.
pub async fn cleanup(db: &SqlitePool, dir: &Path, grace: Duration) -> AppResult<u64> {
    let cutoff = jiff::Timestamp::now()
        - jiff::SignedDuration::try_from(grace).context("cleanup grace out of range")?;
    let cutoff = crate::db::stamp(cutoff);
    let mut tx = db.begin().await?;
    let gone: Vec<String> = sqlx::query_scalar(
        "DELETE FROM media
         WHERE created_at <= ?1
           AND location = 'disk'
           AND hash NOT IN (SELECT thumb_hash FROM clips)
           AND hash NOT IN (SELECT media_hash FROM custom_emoji
                         WHERE media_hash IS NOT NULL)
           AND hash NOT IN (SELECT media_hash FROM quote_lines
                         WHERE media_hash IS NOT NULL)
           AND hash NOT IN (SELECT media_hash FROM sounds)
           AND hash NOT IN (SELECT avatar_hash FROM users WHERE avatar_hash IS NOT NULL)
           AND hash NOT IN (SELECT banner_hash FROM users WHERE banner_hash IS NOT NULL)
           AND hash NOT IN (SELECT banner_hash FROM servers WHERE banner_hash IS NOT NULL)
           AND hash NOT IN (SELECT icon_hash FROM servers WHERE icon_hash IS NOT NULL)
           AND hash NOT IN (SELECT icon_hash FROM channels WHERE icon_hash IS NOT NULL)
           AND hash NOT IN (SELECT thumb_hash FROM link_embeds WHERE thumb_hash IS NOT NULL)
           AND hash NOT IN (SELECT link_thumb FROM builds WHERE link_thumb IS NOT NULL)
           AND hash NOT IN (SELECT media_hash FROM badge_art)
           AND hash NOT IN (SELECT hash FROM steam_card_media)
           AND hash NOT IN (SELECT hash FROM deadlock_media)
           AND hash NOT IN (SELECT hash FROM sports_media)
           AND hash NOT IN (SELECT p.still_hash FROM media p
                            WHERE p.still_hash IS NOT NULL
                              AND (p.created_at > ?1
                                   OR p.hash IN (SELECT media_hash FROM custom_emoji
                                                  WHERE media_hash IS NOT NULL)
                                   OR p.hash IN (SELECT media_hash FROM quote_lines
                                                  WHERE media_hash IS NOT NULL)
                                   OR p.hash IN (SELECT thumb_hash FROM clips)
                                   OR p.hash IN (SELECT avatar_hash FROM users
                                                  WHERE avatar_hash IS NOT NULL)
                                   OR p.hash IN (SELECT banner_hash FROM users
                                                  WHERE banner_hash IS NOT NULL)
                                   OR p.hash IN (SELECT banner_hash FROM servers
                                                  WHERE banner_hash IS NOT NULL)
                                   OR p.hash IN (SELECT icon_hash FROM servers
                                                  WHERE icon_hash IS NOT NULL)
                                   OR p.hash IN (SELECT icon_hash FROM channels
                                                  WHERE icon_hash IS NOT NULL)
                                   OR p.hash IN (SELECT media_hash FROM badge_art)
                                   OR p.hash IN (SELECT link_thumb FROM builds
                                                  WHERE link_thumb IS NOT NULL)))
         RETURNING hash",
    )
    .bind(&cutoff)
    .fetch_all(&mut *tx)
    .await?;
    for hash in &gone {
        let (Some(path), Some(small)) = (path_for(dir, hash), small_path_for(dir, hash)) else {
            tracing::warn!(hash, "media row with a malformed hash; no file removed");
            continue;
        };
        // an avatar's small copy (if one was made) goes with it
        for path in [path, small] {
            match tokio::fs::remove_file(&path).await {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => {
                    tracing::warn!(error = %e, path = %path.display(), "media file not removed")
                }
            }
        }
    }
    tx.commit().await?;
    Ok(gone.len() as u64)
}

/// Hourly: drop media unused for a day (an upload awaiting its emoji survives the gap).
pub fn spawn_cleanup(db: SqlitePool, dir: PathBuf) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(3600));
        loop {
            tick.tick().await;
            match cleanup(&db, &dir, Duration::from_secs(24 * 3600)).await {
                Ok(0) => {}
                Ok(n) => tracing::info!(n, "unused media cleaned up"),
                Err(e) => tracing::warn!(error = %e, "media cleanup failed"),
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Media hashes are content addresses (file names and DB keys): the digest must never change
    /// across sha2 bumps. FIPS 180-2 test vectors.
    #[test]
    fn content_hash_is_plain_sha256_hex() {
        let h = |b: &[u8]| hex::encode(Sha256::digest(b));
        assert_eq!(
            h(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            h(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            h(&[b'a'; 1_000_000]),
            "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"
        );
    }

    #[test]
    fn db_dir_from_url() {
        assert_eq!(db_dir("sqlite:///data/pulse.db"), Some("/data".into()));
        assert_eq!(
            db_dir("sqlite:///data/pulse.db?mode=rwc"),
            Some("/data".into())
        );
        assert_eq!(db_dir("sqlite://pulse.db"), Some(".".into()));
        assert_eq!(db_dir("sqlite::memory:"), None);
    }

    #[test]
    fn kind_round_trips() {
        assert_eq!(
            MediaKind::parse(MediaKind::Emoji.as_str()),
            Some(MediaKind::Emoji)
        );
        assert_eq!(
            MediaKind::parse(MediaKind::Quote.as_str()),
            Some(MediaKind::Quote)
        );
        assert_eq!(MediaKind::parse("avatar"), Some(MediaKind::Avatar));
        assert_eq!(MediaKind::parse("banner"), Some(MediaKind::Banner));
        assert_eq!(
            MediaKind::parse(MediaKind::LinkThumb.as_str()),
            Some(MediaKind::LinkThumb)
        );
        assert_eq!(MediaKind::LinkThumb.location(), Location::Disk);
        assert_eq!(MediaKind::parse("avatars"), None);
    }

    #[test]
    fn paths_are_sharded_and_hashes_strict() {
        let h = "ab".repeat(32);
        assert_eq!(
            path_for(Path::new("/m"), &h),
            Some(Path::new("/m/ab").join(format!("{h}.webp")))
        );
        // Short, odd or non-ASCII input is refused, never sliced.
        for bad in ["", "a", "ab", "../etc/passwd", "é", &"é".repeat(32)] {
            assert_eq!(path_for(Path::new("/m"), bad), None, "{bad:?}");
        }
        assert_eq!(path_for(Path::new("/m"), &"AB".repeat(32)), None);
        assert_eq!(
            small_path_for(Path::new("/m"), &h),
            Some(Path::new("/m/ab").join(format!("{h}.96.webp")))
        );
        assert_eq!(small_path_for(Path::new("/m"), "../etc/passwd"), None);
        assert!(valid_hash(&h));
        assert!(!valid_hash(&"AB".repeat(32)));
        assert!(!valid_hash("../etc/passwd"));
        assert!(!valid_hash(&"a".repeat(63)));
    }
}
