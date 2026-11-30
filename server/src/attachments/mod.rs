//! Attachments (#57): files sent with messages in text channels, voice channels' chats, DMs and
//! groups. The client PUTs each file straight to storage on a signed URL; the server never
//! touches the bytes (nor decodes them: images arrive as WebP, converted by the client).

pub mod routes;
pub mod storage;
pub mod sweep;
pub mod view_once;

use std::collections::HashMap;
use std::time::Duration;

use pulse_protocol::ids::{AttachmentId, ChannelId, MessageId, UserId};
use pulse_protocol::rest::{Attachment, AttachmentKind, Message, attachment_limits};
use sqlx::{SqliteConnection, SqlitePool};

use crate::error::{AppError, AppResult};

pub use attachment_limits::{MAX_BYTES, NAME_MAX_CHARS};

/// How long a signed upload or download URL works (the same as a clip's).
pub const URL_TTL: Duration = crate::clips::URL_TTL;
/// How long an upload that was never sent (and its object) is kept.
pub const PENDING_TTL_HOURS: i64 = 24;
/// Uploads one person may have started and not yet sent.
pub const OPEN_PER_USER: i64 = 50;
/// The largest width or height kept for a picture or video (anything else isn't plausible).
pub const MAX_SIDE: u32 = 16_384;
/// The longest length kept for a video or sound: a day.
pub const MAX_DURATION_MS: u32 = 24 * 60 * 60 * 1000;

/// The longest extension [`clean_name`] keeps when it has to shorten a name. Anything longer
/// isn't an extension worth saving.
const EXT_MAX_CHARS: usize = 16;

/// The R2 object of an attachment's `key`: separate prefixes, so storage can be reported by kind
/// and a lifecycle rule can back up the expiry of temporary sends.
pub fn object_key(key: &str, temp: bool) -> String {
    if temp {
        format!("temp/{key}")
    } else {
        format!("attachments/{key}")
    }
}

/// The R2 object of a kept image's display copy (B1): beside its original. Temporary sends have none.
pub fn display_key(key: &str) -> String {
    format!("{}.display", object_key(key, false))
}

/// The longest side of an image's display copy: twice the 432 px box a message shows it in. The client makes it; the
/// server only checks its size and signature, as for the original.
pub const DISPLAY_SIDE: u32 = 864;

/// The storage, or the 503 that says it isn't set up.
pub fn storage(s: &crate::AppState) -> AppResult<&crate::media::r2::R2> {
    s.r2.as_ref()
        .ok_or_else(|| AppError::Unavailable("File storage isn't set up on this server.".into()))
}

/// The content type an upload is stored with, and its kind, from the type the client declared
/// (parameters and case ignored). Media types on the allow-list keep theirs; anything else is a
/// plain file (`application/octet-stream`), so a stored object never claims to be, say, HTML.
/// An image that isn't WebP is a 400: the client converts every image before uploading it.
pub fn stored_type(declared: &str) -> AppResult<(&'static str, AttachmentKind)> {
    const MEDIA: &[(&str, AttachmentKind)] = &[
        ("image/webp", AttachmentKind::Image),
        ("video/mp4", AttachmentKind::Video),
        ("video/webm", AttachmentKind::Video),
        ("video/quicktime", AttachmentKind::Video),
        ("audio/mpeg", AttachmentKind::Audio),
        ("audio/ogg", AttachmentKind::Audio),
        ("audio/wav", AttachmentKind::Audio),
        ("audio/flac", AttachmentKind::Audio),
        ("audio/aac", AttachmentKind::Audio),
        ("audio/mp4", AttachmentKind::Audio),
        ("audio/webm", AttachmentKind::Audio),
    ];
    let essence = declared
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if let Some(&(t, kind)) = MEDIA.iter().find(|(t, _)| *t == essence) {
        return Ok((t, kind));
    }
    if essence.starts_with("image/") {
        return Err(AppError::BadRequest("Images must be WebP.".into()));
    }
    Ok(("application/octet-stream", AttachmentKind::File))
}

/// How a kind is stored in `attachments.kind`.
pub fn kind_str(kind: AttachmentKind) -> &'static str {
    match kind {
        AttachmentKind::Image => "image",
        AttachmentKind::Video => "video",
        AttachmentKind::Audio => "audio",
        AttachmentKind::File => "file",
    }
}

/// Characters that reorder text: an override can make `exe.pdf` look like `fdp.exe`. The embeddings, overrides and
/// isolates, and the marks (LRM, RLM, ALM) too.
fn is_bidi_control(c: char) -> bool {
    matches!(
        c,
        '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{200E}' | '\u{200F}' | '\u{061C}'
    )
}

/// A file name as shown and saved: the last path segment only, with no control or bidi
/// characters, no leading dots (no hidden files) and at most [`NAME_MAX_CHARS`] characters,
/// keeping the extension when it has to cut. `None` when nothing is left.
pub fn clean_name(name: &str) -> Option<String> {
    let last = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let kept: String = last
        .chars()
        .filter(|c| !c.is_control() && !is_bidi_control(*c))
        .collect();
    // Windows drops trailing dots and spaces, so "setup.exe." would land as setup.exe: none here.
    let name = kept
        .trim()
        .trim_start_matches('.')
        .trim_start()
        .trim_end_matches(['.', ' ']);
    if name.is_empty() {
        return None;
    }
    if name.chars().count() <= NAME_MAX_CHARS {
        return Some(name.to_string());
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext))
            if !stem.is_empty() && !ext.is_empty() && ext.chars().count() <= EXT_MAX_CHARS =>
        {
            (stem, Some(ext))
        }
        _ => (name, None),
    };
    Some(match ext {
        Some(ext) => {
            let room = NAME_MAX_CHARS - ext.chars().count() - 1;
            let stem: String = stem.chars().take(room).collect();
            format!("{}.{ext}", stem.trim_end())
        }
        None => name.chars().take(NAME_MAX_CHARS).collect(),
    })
}

/// The stand-in `content` of a message sent with files and no caption, so older clients (and
/// notifications) never show a blank message: one file by name, else how many.
pub fn fallback_text(atts: &[Attachment]) -> String {
    match atts {
        [] => String::new(),
        [one] => format!("📎 {}", one.name),
        _ if atts.iter().all(|a| a.kind == AttachmentKind::Image) => {
            format!("📎 {} images", atts.len())
        }
        _ => format!("📎 {} files", atts.len()),
    }
}

/// How many parts of `part_size` (`Config::part_size`) a big upload of `size` bytes has.
pub fn part_count(size: u64, part_size: u64) -> u16 {
    size.div_ceil(part_size).max(1) as u16
}

/// The length of part `part` (from 1) of a big upload of `size` bytes: the last is the rest.
pub fn part_len(size: u64, part: u16, part_size: u64) -> u64 {
    let start = (part as u64 - 1) * part_size;
    part_size.min(size.saturating_sub(start))
}

/// An attachment's stored object, for deleting it: the row's key and which prefix it lives under.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Stored {
    pub key: String,
    pub temp: bool,
}

impl Stored {
    pub fn object_key(&self) -> String {
        object_key(&self.key, self.temp)
    }

    /// Delete a kept file's display copy key (B1), then the object. Always, not only when the row says a copy was
    /// verified: a copy announced at start can be PUT to its signed URL until that expires, whatever the send decided,
    /// and deleting a key that isn't there succeeds. An error leaves the row for the sweep, which tries both again.
    pub async fn delete(&self, r2: &crate::media::r2::R2) -> AppResult<()> {
        if !self.temp {
            r2.delete(&display_key(&self.key)).await?;
        }
        r2.delete(&self.object_key()).await
    }
}

fn kind_of(s: &str) -> AttachmentKind {
    match s {
        "image" => AttachmentKind::Image,
        "video" => AttachmentKind::Video,
        "audio" => AttachmentKind::Audio,
        _ => AttachmentKind::File,
    }
}

/// `attachments` columns read into an [`Attachment`], in this order.
const COLS: &str = "id, name, content_type, kind, size, width, height, duration_ms, expires_at, \
                    purged_at, spoiler, view_once";
type Row = (
    String,
    String,
    String,
    String,
    i64,
    Option<i64>,
    Option<i64>,
    Option<i64>,
    Option<String>,
    Option<String>,
    bool,
    bool,
);

/// [`Row`] with its message id first, as [`attach`] reads it.
type MessageRow = (
    String,
    String,
    String,
    String,
    String,
    i64,
    Option<i64>,
    Option<i64>,
    Option<i64>,
    Option<String>,
    Option<String>,
    bool,
    bool,
);

fn to_attachment(r: Row, now: &str) -> AppResult<Attachment> {
    let (
        id,
        name,
        content_type,
        kind,
        size,
        width,
        height,
        duration_ms,
        expires_at,
        purged_at,
        spoiler,
        view_once,
    ) = r;
    // Past its time it reads as expired at once; the sweep deletes the bytes within minutes.
    let expired = purged_at.is_some() || expires_at.as_deref().is_some_and(|e| e <= now);
    Ok(Attachment {
        id: id.parse().map_err(anyhow::Error::from)?,
        name,
        content_type,
        kind: kind_of(&kind),
        size: size as u64,
        width: width.map(|v| v as u32),
        height: height.map(|v| v as u32),
        duration_ms: duration_ms.map(|v| v as u32),
        expires_at,
        expired,
        spoiler,
        view_once,
    })
}

/// Fill `attachments` (in their order) and `caption_is_fallback` on every live message in `msgs`.
pub async fn attach(db: &SqlitePool, msgs: &mut [Message]) -> AppResult<()> {
    let ids: Vec<String> = msgs
        .iter()
        .filter(|m| !m.deleted)
        .map(|m| m.id.to_string())
        .collect();
    if ids.is_empty() {
        return Ok(());
    }
    let mut q = sqlx::QueryBuilder::new(format!(
        "SELECT message_id, {COLS} FROM attachments WHERE message_id IN ("
    ));
    let mut list = q.separated(", ");
    for id in &ids {
        list.push_bind(id);
    }
    q.push(") ORDER BY message_id, position");
    let rows: Vec<MessageRow> = q.build_query_as().fetch_all(db).await?;
    if rows.is_empty() {
        return Ok(());
    }
    let now = crate::db::now();
    let mut by_msg: HashMap<String, Vec<Attachment>> = HashMap::new();
    for (message_id, id, name, ct, kind, size, w, h, d, exp, purged, spoiler, once) in rows {
        by_msg.entry(message_id).or_default().push(to_attachment(
            (
                id, name, ct, kind, size, w, h, d, exp, purged, spoiler, once,
            ),
            &now,
        )?);
    }
    // Stored at send and edit (#297): a typed caption that reads like the stand-in is still a caption.
    let mut q = sqlx::QueryBuilder::new(
        "SELECT id FROM messages WHERE caption_is_fallback = 1 AND id IN (",
    );
    let mut list = q.separated(", ");
    for id in by_msg.keys() {
        list.push_bind(id);
    }
    q.push(")");
    let fallback: std::collections::HashSet<String> = q
        .build_query_scalar()
        .fetch_all(db)
        .await?
        .into_iter()
        .collect();
    for m in msgs.iter_mut().filter(|m| !m.deleted) {
        let id = m.id.to_string();
        if let Some(atts) = by_msg.remove(&id) {
            m.caption_is_fallback = fallback.contains(&id);
            m.attachments = atts;
        }
    }
    Ok(())
}

/// Whether the first bytes are a WebP file's (`RIFF`, a size, `WEBP`). A signature check, not a
/// decode: the server never decodes anyone's image.
pub fn is_webp(head: &[u8]) -> bool {
    head.len() >= 12 && &head[0..4] == b"RIFF" && &head[8..12] == b"WEBP"
}

/// Check the uploads a send names, before its transaction: at most [`PER_MESSAGE`], each mine,
/// unsent, started for this channel less than [`PENDING_TTL_HOURS`] ago, and stored whole (its size
/// as declared; an image a WebP file). Anything else of anyone's is a 404, like a missing one.
pub async fn claim(
    s: &crate::AppState,
    me: UserId,
    channel: ChannelId,
    ids: &[AttachmentId],
) -> AppResult<Vec<Attachment>> {
    if ids.len() > attachment_limits::PER_MESSAGE {
        return Err(AppError::BadRequest(format!(
            "Up to {} files per message.",
            attachment_limits::PER_MESSAGE
        )));
    }
    let mut seen = std::collections::HashSet::new();
    if !ids.iter().all(|id| seen.insert(*id)) {
        return Err(AppError::BadRequest("A file is attached twice.".into()));
    }
    let r2 = storage(s)?;
    let since = crate::db::stamp(
        jiff::Timestamp::now() - jiff::SignedDuration::from_hours(PENDING_TTL_HOURS),
    );
    let now = crate::db::now();
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        /// key, channel_id, upload_id, created_at, display_size
        type ClaimRow = (String, Option<String>, Option<String>, String, Option<i64>);
        let row: Option<ClaimRow> = sqlx::query_as(
            "SELECT key, channel_id, upload_id, created_at, display_size FROM attachments
                 WHERE id = ? AND user_id = ? AND message_id IS NULL",
        )
        .bind(id.to_string())
        .bind(me.to_string())
        .fetch_optional(&s.db)
        .await?;
        let Some((key, ch, upload_id, created, display_size)) = row else {
            return Err(AppError::NotFound);
        };
        if ch.as_deref() != Some(channel.to_string().as_str()) || created < since {
            return Err(AppError::NotFound);
        }
        let att: Row = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT {COLS} FROM attachments WHERE id = ?"
        )))
        .bind(id.to_string())
        .fetch_one(&s.db)
        .await?;
        let att = to_attachment(att, &now)?;
        // A big file's parts are joined by completing its upload first.
        if upload_id.is_some() {
            return Err(AppError::Conflict(
                "The upload didn't arrive. Try again.".into(),
            ));
        }
        let stored = Stored {
            key,
            temp: att.expires_at.is_some(),
        };
        let size = r2
            .head(&stored.object_key())
            .await?
            .ok_or_else(|| AppError::Conflict("The upload didn't arrive. Try again.".into()))?;
        if size != att.size {
            return Err(AppError::Conflict(
                "The upload didn't match. Try again.".into(),
            ));
        }
        if att.kind == AttachmentKind::Image {
            let head = r2
                .get_range(&stored.object_key(), 12)
                .await?
                .unwrap_or_default();
            if !is_webp(&head) {
                return Err(AppError::Conflict(
                    "That image didn't upload correctly. Try again.".into(),
                ));
            }
        }
        if let Some(expected) = display_size {
            check_display(s, r2, *id, &stored, expected, (att.width, att.height)).await?;
        }
        out.push(att);
    }
    Ok(out)
}

/// The canvas size in a WebP file's first [`WEBP_HEAD`] bytes: simple lossy (`VP8 `), lossless (`VP8L`) or extended
/// (`VP8X`). A header read, never a decode. `None` for anything else.
pub fn webp_size(head: &[u8]) -> Option<(u32, u32)> {
    if head.len() < WEBP_HEAD || !is_webp(head) {
        return None;
    }
    let u16le = |i: usize| u32::from(u16::from_le_bytes([head[i], head[i + 1]]));
    let u24le = |i: usize| u32::from_le_bytes([head[i], head[i + 1], head[i + 2], 0]);
    match &head[12..16] {
        // frame tag (3 bytes), start code 9d 01 2a, then 14-bit width and height
        b"VP8 " if head[23..26] == [0x9d, 0x01, 0x2a] => {
            Some((u16le(26) & 0x3fff, u16le(28) & 0x3fff))
        }
        // signature 0x2f, then 14 bits of width - 1 and 14 of height - 1
        b"VP8L" if head[20] == 0x2f => {
            let bits = u32::from_le_bytes([head[21], head[22], head[23], head[24]]);
            Some((1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff)))
        }
        // flags (4 bytes), then 24-bit canvas width - 1 and height - 1; an animation is never a display copy
        b"VP8X" if head[20] & 0x02 == 0 => Some((1 + u24le(24), 1 + u24le(27))),
        _ => None,
    }
}

/// Bytes of a WebP file's start [`webp_size`] reads.
pub const WEBP_HEAD: usize = 30;

/// Whether a `copy`-sized display copy fits an image of `original` size: at most [`DISPLAY_SIDE`] on its long side and
/// the image's shape, to within a pixel of rounding.
pub fn display_fits(copy: (u32, u32), original: (Option<u32>, Option<u32>)) -> bool {
    let (Some(w), Some(h)) = original else {
        return false;
    };
    let (cw, ch) = copy;
    if cw == 0 || ch == 0 || w == 0 || h == 0 || cw.max(ch) > DISPLAY_SIDE {
        return false;
    }
    // the image scaled to the copy's long side (as the client scales it, never below 1 px), each side within 1 px
    let long = f64::from(w.max(h));
    let side = f64::from(cw.max(ch));
    let scaled = |v: u32| (f64::from(v) * side / long).round().max(1.0);
    (f64::from(cw) - scaled(w)).abs() <= 1.0 && (f64::from(ch) - scaled(h)).abs() <= 1.0
}

/// An image's display copy (B1) is only a nicety: one that didn't arrive whole (missing, another size, not a WebP of
/// the image's shape within 864 px), or that can't be checked, is forgotten, and the message shows the original as
/// before, rather than the send failing over it.
async fn check_display(
    s: &crate::AppState,
    r2: &crate::media::r2::R2,
    id: AttachmentId,
    stored: &Stored,
    expected: i64,
    original: (Option<u32>, Option<u32>),
) -> AppResult<()> {
    let object = display_key(&stored.key);
    let whole = match r2.head(&object).await {
        Ok(Some(size)) if size == expected as u64 => {
            match r2.get_range(&object, WEBP_HEAD as u64).await {
                Ok(head) => head
                    .as_deref()
                    .and_then(webp_size)
                    .is_some_and(|copy| display_fits(copy, original)),
                Err(e) => {
                    tracing::warn!(error = ?e, "couldn't read an image's display copy; showing the original");
                    false
                }
            }
        }
        Ok(_) => false,
        Err(e) => {
            tracing::warn!(error = ?e, "couldn't check an image's display copy; showing the original");
            false
        }
    };
    if !whole {
        sqlx::query("UPDATE attachments SET display_size = NULL WHERE id = ?")
            .bind(id.to_string())
            .execute(&s.db)
            .await?;
        // a part-written one is no use to anyone (best effort: deleting the file deletes this key anyway)
        if let Err(e) = r2.delete(&object).await {
            tracing::warn!(error = ?e, "couldn't delete a broken display copy");
        }
    }
    Ok(())
}

/// Inside the send's transaction: tie the claimed uploads to `message`, in order. One sent (or
/// cancelled) meanwhile is a 404 and the send rolls back. A temporary file's days count from now:
/// its expiry moves by how long it took to send, and `atts` (the claimed ones, in order) get it.
pub async fn bind(
    tx: &mut SqliteConnection,
    me: UserId,
    message: MessageId,
    ids: &[AttachmentId],
    atts: &mut [Attachment],
) -> AppResult<()> {
    let now = jiff::Timestamp::now();
    for (position, id) in ids.iter().enumerate() {
        if let Some(moved) = move_expiry(tx, *id, now).await?
            && let Some(a) = atts.get_mut(position)
        {
            a.expires_at = Some(moved);
        }
        let done = sqlx::query(
            "UPDATE attachments SET message_id = ?, position = ?
             WHERE id = ? AND user_id = ? AND message_id IS NULL",
        )
        .bind(message.to_string())
        .bind(position as i64)
        .bind(id.to_string())
        .bind(me.to_string())
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if done == 0 {
            return Err(AppError::NotFound);
        }
    }
    Ok(())
}

/// A temporary file being tied to a message counts its days from `now`: its expiry moves by how long it waited. The
/// new expiry, for a temporary file.
async fn move_expiry(
    tx: &mut SqliteConnection,
    id: AttachmentId,
    now: jiff::Timestamp,
) -> AppResult<Option<String>> {
    let times: Option<(Option<String>, String)> =
        sqlx::query_as("SELECT expires_at, created_at FROM attachments WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&mut *tx)
            .await?;
    let Some((Some(expires), created)) = times else {
        return Ok(None);
    };
    let parse = |t: &str| crate::times::parse(t).map_err(anyhow::Error::from);
    let moved = crate::db::stamp(now + (parse(&expires)? - parse(&created)?));
    sqlx::query("UPDATE attachments SET expires_at = ? WHERE id = ?")
        .bind(&moved)
        .bind(id.to_string())
        .execute(&mut *tx)
        .await?;
    Ok(Some(moved))
}

/// Inside an edit's transaction (a build's screenshots, #616): `message`'s files become `ordered`, in that order.
/// `new` (claimed beforehand, all in `ordered`) are tied to it; the ones it had that aren't in `ordered` are let go:
/// untied from it and its channel, so the sweep takes any [`remove_objects`] can't, and returned for that after the
/// commit. A file in `ordered` that is neither new nor already the message's is a 404 and the edit rolls back.
pub async fn set_message_files(
    tx: &mut SqliteConnection,
    me: UserId,
    message: MessageId,
    ordered: &[AttachmentId],
    new: &[AttachmentId],
) -> AppResult<Vec<Stored>> {
    let now = jiff::Timestamp::now();
    for (position, id) in ordered.iter().enumerate() {
        let done = if new.contains(id) {
            // as `bind`: a temporary file's days count from now
            move_expiry(tx, *id, now).await?;
            sqlx::query(
                "UPDATE attachments SET message_id = ?, position = ?
                 WHERE id = ? AND user_id = ? AND message_id IS NULL",
            )
            .bind(message.to_string())
            .bind(position as i64)
            .bind(id.to_string())
            .bind(me.to_string())
            .execute(&mut *tx)
            .await?
        } else {
            sqlx::query("UPDATE attachments SET position = ? WHERE id = ? AND message_id = ?")
                .bind(position as i64)
                .bind(id.to_string())
                .bind(message.to_string())
                .execute(&mut *tx)
                .await?
        }
        .rows_affected();
        if done == 0 {
            return Err(AppError::NotFound);
        }
    }
    let had: Vec<(String, String, Option<String>)> =
        sqlx::query_as("SELECT id, key, expires_at FROM attachments WHERE message_id = ?")
            .bind(message.to_string())
            .fetch_all(&mut *tx)
            .await?;
    let keep: std::collections::HashSet<String> = ordered.iter().map(|i| i.to_string()).collect();
    let mut gone = vec![];
    for (id, key, expires) in had {
        if keep.contains(&id) {
            continue;
        }
        sqlx::query("UPDATE attachments SET message_id = NULL, channel_id = NULL WHERE id = ?")
            .bind(&id)
            .execute(&mut *tx)
            .await?;
        gone.push(Stored {
            key,
            temp: expires.is_some(),
        });
    }
    Ok(gone)
}

/// The objects of one message's files (for deleting the message).
pub async fn stored_of_message(
    c: &mut SqliteConnection,
    message: MessageId,
) -> AppResult<Vec<Stored>> {
    let rows: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT key, expires_at FROM attachments WHERE message_id = ?")
            .bind(message.to_string())
            .fetch_all(c)
            .await?;
    Ok(rows.into_iter().map(stored_row).collect())
}

/// Every object of files started in `channels`, sent or not: what purging those channels (or a
/// whole server: #184) must delete. Call in the purge's transaction, before the rows lose their
/// channel; then [`remove_objects`] after the commit.
pub async fn stored_in_channels(
    c: &mut SqliteConnection,
    channels: &[ChannelId],
) -> AppResult<Vec<Stored>> {
    if channels.is_empty() {
        return Ok(vec![]);
    }
    let mut q =
        sqlx::QueryBuilder::new("SELECT key, expires_at FROM attachments WHERE channel_id IN (");
    let mut list = q.separated(", ");
    for ch in channels {
        list.push_bind(ch.to_string());
    }
    q.push(")");
    let rows: Vec<(String, Option<String>)> = q.build_query_as().fetch_all(c).await?;
    Ok(rows.into_iter().map(stored_row).collect())
}

/// A `(key, expires_at)` row as a [`Stored`].
pub fn stored_row((key, expires_at): (String, Option<String>)) -> Stored {
    Stored {
        key,
        temp: expires_at.is_some(),
    }
}

/// Delete each object, then its row. A failure is logged and its row kept: the sweep finds rows
/// whose message is gone or deleted (and unsent ones past their time) and tries again.
pub async fn remove_objects(s: &crate::AppState, stored: Vec<Stored>) {
    let Some(r2) = &s.r2 else { return };
    for st in stored {
        if let Err(e) = st.delete(r2).await {
            tracing::warn!(error = ?e, "couldn't delete a file's object; the sweeper will retry");
            continue;
        }
        if let Err(e) = sqlx::query("DELETE FROM attachments WHERE key = ?")
            .bind(&st.key)
            .execute(&s.db)
            .await
        {
            tracing::warn!(error = ?e, "couldn't delete a file's row");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pulse_protocol::ids::AttachmentId;

    fn att(name: &str, kind: AttachmentKind) -> Attachment {
        Attachment {
            id: AttachmentId::new(),
            name: name.into(),
            content_type: "application/octet-stream".into(),
            kind,
            size: 1,
            width: None,
            height: None,
            duration_ms: None,
            expires_at: None,
            expired: false,
            spoiler: false,
            view_once: false,
        }
    }

    #[test]
    fn fallback_text_names_one_file_and_counts_several() {
        use AttachmentKind::*;
        assert_eq!(fallback_text(&[]), "");
        assert_eq!(fallback_text(&[att("report.pdf", File)]), "📎 report.pdf");
        assert_eq!(fallback_text(&[att("cat.webp", Image)]), "📎 cat.webp");
        let images = [att("a", Image), att("b", Image), att("c", Image)];
        assert_eq!(fallback_text(&images), "📎 3 images");
        assert_eq!(
            fallback_text(&[att("a", Image), att("b", File)]),
            "📎 2 files"
        );
        assert_eq!(
            fallback_text(&[att("a", Video), att("b", Audio)]),
            "📎 2 files"
        );
    }

    #[test]
    fn stored_type_keeps_allowed_media_and_flattens_the_rest() {
        use AttachmentKind::*;
        let ok = |t| stored_type(t).unwrap();
        assert_eq!(ok("image/webp"), ("image/webp", Image));
        assert_eq!(ok("Video/MP4"), ("video/mp4", Video));
        assert_eq!(ok("video/quicktime"), ("video/quicktime", Video));
        assert_eq!(ok("audio/ogg; codecs=opus"), ("audio/ogg", Audio));
        assert_eq!(ok("audio/flac"), ("audio/flac", Audio));
        for t in [
            "text/html",
            "application/pdf",
            "",
            "video/x-matroska",
            "imagewebp",
        ] {
            assert_eq!(ok(t), ("application/octet-stream", File), "{t}");
        }
        for t in ["image/png", "image/svg+xml", " IMAGE/JPEG "] {
            match stored_type(t) {
                Err(AppError::BadRequest(m)) => assert_eq!(m, "Images must be WebP."),
                other => panic!("{t}: {other:?}"),
            }
        }
    }

    /// A minimal VP8X header for a `w`×`h` canvas, padded to [`WEBP_HEAD`].
    fn vp8x(w: u32, h: u32) -> Vec<u8> {
        let mut b = b"RIFF\0\0\0\0WEBPVP8X".to_vec();
        b.extend_from_slice(&[10, 0, 0, 0, 0, 0, 0, 0]);
        b.extend_from_slice(&(w - 1).to_le_bytes()[..3]);
        b.extend_from_slice(&(h - 1).to_le_bytes()[..3]);
        b
    }

    #[test]
    fn webp_sizes_come_from_each_header_kind() {
        assert_eq!(webp_size(&vp8x(864, 432)), Some((864, 432)));
        // lossy: frame tag, start code, 14-bit sizes
        let mut lossy = b"RIFF\0\0\0\0WEBPVP8 \0\0\0\0\0\0\0\x9d\x01\x2a".to_vec();
        lossy.extend_from_slice(&864u16.to_le_bytes());
        lossy.extend_from_slice(&576u16.to_le_bytes());
        assert_eq!(webp_size(&lossy), Some((864, 576)));
        // lossless: 0x2f, then (w-1) | (h-1) << 14
        let bits: u32 = (300 - 1) | ((200 - 1) << 14);
        let mut lossless = b"RIFF\0\0\0\0WEBPVP8L\0\0\0\0\x2f".to_vec();
        lossless.extend_from_slice(&bits.to_le_bytes());
        lossless.resize(WEBP_HEAD, 0);
        assert_eq!(webp_size(&lossless), Some((300, 200)));
        // short, not WebP, or an unknown chunk
        assert_eq!(webp_size(&vp8x(10, 10)[..20]), None);
        assert_eq!(webp_size(&[7u8; 40]), None);
        // an animated canvas (VP8X animation flag) is refused
        let mut animated = vp8x(864, 432);
        animated[20] |= 0x02;
        assert_eq!(webp_size(&animated), None);
        let mut odd = vp8x(10, 10);
        odd[12..16].copy_from_slice(b"ALPH");
        assert_eq!(webp_size(&odd), None);
    }

    #[test]
    fn a_display_copy_must_be_small_and_the_images_shape() {
        let orig = (Some(3000), Some(2000));
        assert!(display_fits((864, 576), orig));
        assert!(display_fits((864, 577), orig), "a pixel of rounding");
        assert!(display_fits((216, 864), (Some(500), Some(2000))));
        assert!(!display_fits((864, 600), orig), "another shape");
        assert!(!display_fits((1200, 800), orig), "too big");
        assert!(
            !display_fits((864, 576), (None, Some(2000))),
            "no known shape"
        );
        assert!(display_fits((864, 1), (Some(100_000), Some(1))));
        assert!(!display_fits((0, 0), orig));
    }

    #[test]
    fn object_keys_are_namespaced_by_lifetime() {
        assert_eq!(object_key("ab", false), "attachments/ab");
        assert_eq!(object_key("ab", true), "temp/ab");
        assert_eq!(display_key("ab"), "attachments/ab.display");
    }

    #[test]
    fn clean_name_drops_paths_controls_and_overrides() {
        assert_eq!(
            clean_name("../../a\u{202e}gpj.exe").as_deref(),
            Some("agpj.exe")
        );
        assert_eq!(clean_name("C:\\Users\\x\\b.txt").as_deref(), Some("b.txt"));
        assert_eq!(clean_name("  ..hidden \n").as_deref(), Some("hidden"));
        assert_eq!(clean_name("a\u{2067}b\u{0}c").as_deref(), Some("abc"));
        assert_eq!(
            clean_name("\u{200e}a\u{200f}b\u{061c}c.txt").as_deref(),
            Some("abc.txt")
        );
        // what Windows would save: the warning must see the real extension
        assert_eq!(clean_name("setup.exe.").as_deref(), Some("setup.exe"));
        assert_eq!(clean_name("setup.exe . ").as_deref(), Some("setup.exe"));
        for bad in ["", "  ", "dir/", "..", "\u{202e}"] {
            assert_eq!(clean_name(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn clean_name_cuts_long_names_keeping_the_extension() {
        let long = format!("{}.txt", "n".repeat(296));
        let cut = clean_name(&long).unwrap();
        assert_eq!(cut.chars().count(), NAME_MAX_CHARS);
        assert!(cut.ends_with(".txt"), "{cut}");
        // counted in characters, not bytes
        let wide = format!("{}.zip", "é".repeat(250));
        let cut = clean_name(&wide).unwrap();
        assert_eq!(cut.chars().count(), NAME_MAX_CHARS);
        assert!(cut.ends_with(".zip"));
        // no extension worth keeping: a plain cut
        let plain = "x".repeat(300);
        assert_eq!(clean_name(&plain).unwrap().chars().count(), NAME_MAX_CHARS);
        let exactly = "y".repeat(NAME_MAX_CHARS);
        assert_eq!(clean_name(&exactly).as_deref(), Some(exactly.as_str()));
    }
}
