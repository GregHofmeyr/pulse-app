use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use pulse_protocol::gateway::Event;
use pulse_protocol::ids::{AttachmentId, ChannelId, MessageId, UserId};
use pulse_protocol::rest::{
    Attachment, Channel, ChannelKind, EditMessageRequest, Gif, Message, MessageKind,
    SendMessageRequest,
};
use serde::Deserialize;
use sqlx::SqlitePool;

use crate::AppState;
use crate::access::channel_for;
use crate::auth::AuthUser;
use crate::db::now;
use crate::error::{AppError, AppResult};
use crate::servers::routes::is_server_member;

use super::{MAX_LEN, mentions, nonce, reactions};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/channels/{id}/messages", get(list).post(send))
        .route("/messages/{id}", patch(edit).delete(remove))
        .merge(super::history::router())
}

pub(crate) type Row = (
    String,
    String,
    Option<String>,
    String,
    String,
    Option<String>,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);
pub(crate) const COLS: &str = "id, channel_id, author_id, kind, content, reply_to_id, created_at, edited_at, deleted_at, thread_root_id, system_payload, gif";

fn parse<T: std::str::FromStr>(s: &str) -> AppResult<T>
where
    T::Err: std::error::Error + Send + Sync + 'static,
{
    s.parse::<T>().map_err(|e| AppError::Internal(e.into()))
}

fn from_row(r: Row) -> AppResult<Message> {
    let (
        id,
        channel_id,
        author_id,
        kind,
        content,
        reply_to_id,
        created_at,
        edited_at,
        deleted_at,
        thread_root_id,
        system_payload,
        gif,
    ) = r;
    let system = kind == "system";
    Ok(Message {
        id: parse(&id)?,
        channel_id: parse(&channel_id)?,
        author_id: author_id.as_deref().map(parse).transpose()?,
        kind: if system {
            MessageKind::System
        } else {
            MessageKind::Normal
        },
        // Backstop: a deleted message never exposes content, whatever is stored.
        content: if deleted_at.is_some() {
            String::new()
        } else {
            content
        },
        reply_to_id: reply_to_id.as_deref().map(parse).transpose()?,
        created_at,
        edited_at,
        deleted: deleted_at.is_some(),
        mentions: vec![],
        reactions: vec![],
        thread_root_id: thread_root_id.as_deref().map(parse).transpose()?,
        quote: None,
        clip: None,
        build: None,
        embeds: vec![],
        embeds_hidden: false,
        call: match &system_payload {
            Some(p) if system && deleted_at.is_none() => super::system::call_line(p),
            _ => None,
        },
        qoty_card: match &system_payload {
            Some(p) if system && deleted_at.is_none() => super::system::qoty_card(p),
            _ => None,
        },
        pin: None,
        pin_line: match &system_payload {
            Some(p) if system && deleted_at.is_none() => super::system::pin_line(p),
            _ => None,
        },
        wheel: match &system_payload {
            Some(p) if system && deleted_at.is_none() => super::system::wheel_spin(p).map(Box::new),
            _ => None,
        },
        // set per viewer by `polls::attach`
        poll: None,
        poll_ended: match &system_payload {
            Some(p) if system && deleted_at.is_none() => super::system::poll_ended(p).map(Box::new),
            _ => None,
        },
        stage_share_line: match &system_payload {
            Some(p) if system && deleted_at.is_none() => super::system::stage_share_line(p),
            _ => None,
        },
        // a deleted message shows no GIF, like no content
        gif: gif
            .filter(|_| deleted_at.is_none())
            .and_then(|g| serde_json::from_str(&g).ok()),
        attachments: vec![],
        caption_is_fallback: false,
        achievement: match &system_payload {
            Some(p) if system && deleted_at.is_none() => {
                super::system::achievement(p).map(Box::new)
            }
            _ => None,
        },
        deadlock: match &system_payload {
            Some(p) if system && deleted_at.is_none() => super::system::deadlock(p).map(Box::new),
            _ => None,
        },
        // set by `plans::attach`
        plan: None,
        plan_reminder: match &system_payload {
            Some(p) if system && deleted_at.is_none() => crate::plans::reminder(p).map(Box::new),
            _ => None,
        },
        sports: match &system_payload {
            Some(p) if system && deleted_at.is_none() => super::system::sports(p).map(Box::new),
            _ => None,
        },
        // a weekend card's predictions are set by `f1::attach`
        f1: match &system_payload {
            Some(p) if system && deleted_at.is_none() => crate::f1::card(p).map(Box::new),
            _ => None,
        },
        // set by `forwards::attach`
        forwarded: None,
        group_line: match &system_payload {
            Some(p) if system && deleted_at.is_none() => super::system::group_line(p),
            _ => None,
        },
        member_line: match &system_payload {
            Some(p) if system && deleted_at.is_none() => super::system::member_line(p),
            _ => None,
        },
        // set by `game_invites::attach`
        game_invite: None,
        server_invite: None,
    })
}

/// `me` is whose view the quote part is (events and previews pass `None`).
pub(crate) async fn load(
    db: &SqlitePool,
    me: Option<UserId>,
    id: MessageId,
) -> AppResult<Option<Message>> {
    // a DM withheld from `me` (#474) isn't there for them
    let row: Option<Row> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {COLS} FROM messages WHERE id = ? AND (? IS NULL OR withheld_from IS NULL OR withheld_from != ?)"
    )))
    .bind(id.to_string())
    .bind(me.map(|u| u.to_string()))
    .bind(me.map(|u| u.to_string()))
    .fetch_optional(db)
    .await?;
    let Some(mut m) = row.map(from_row).transpose()? else {
        return Ok(None);
    };
    m.mentions = mentions::for_messages(db, &[m.id])
        .await?
        .remove(&m.id)
        .unwrap_or_default();
    if !m.deleted {
        m.reactions = reactions::summaries(db, None, &[m.id])
            .await?
            .remove(&m.id)
            .unwrap_or_default();
    }
    let mut one = [m];
    crate::quotes::attach(db, me, &mut one).await?;
    crate::clips::attach(db, me, &mut one).await?;
    crate::builds::attach(db, me, &mut one).await?;
    crate::embeds::attach(db, &mut one).await?;
    crate::pins::attach(db, &mut one).await?;
    crate::polls::attach(db, me, &mut one).await?;
    crate::plans::attach(db, &mut one).await?;
    crate::game_invites::attach(db, &mut one).await?;
    crate::servers::invites::attach(db, &mut one).await?;
    crate::f1::attach(db, &mut one).await?;
    crate::attachments::attach(db, &mut one).await?;
    crate::forwards::attach(db, &mut one).await?;
    let [m] = one;
    Ok(Some(m))
}

pub(crate) fn clean(content: &str) -> AppResult<String> {
    let c = content.trim();
    if c.is_empty() || c.chars().count() > MAX_LEN {
        return Err(AppError::BadRequest(format!(
            "message must be 1-{MAX_LEN} characters"
        )));
    }
    Ok(c.to_string())
}

/// A message's text when it carries files: trimmed, possibly empty, at most [`MAX_LEN`].
pub(crate) fn caption(content: &str) -> AppResult<String> {
    let c = content.trim();
    if c.chars().count() > MAX_LEN {
        return Err(AppError::BadRequest(format!(
            "a caption can be up to {MAX_LEN} characters"
        )));
    }
    Ok(c.to_string())
}

#[derive(Deserialize)]
pub(super) struct Page {
    pub before: Option<MessageId>,
    pub limit: Option<i64>,
}

impl Page {
    pub(super) fn limit(&self) -> i64 {
        self.limit.unwrap_or(50).clamp(1, 100)
    }

    /// (limit, "before" bound). ULIDs sort by time, so "before" is a plain string comparison;
    /// "~" sorts after every ULID.
    pub(super) fn bounds(&self) -> (i64, String) {
        (
            self.limit(),
            self.before
                .map(|b| b.to_string())
                .unwrap_or_else(|| "~".into()),
        )
    }
}

/// Turn rows into messages with mentions, reactions and the quote part, as `me` sees them
/// (`None`: as events show them, with nothing marked as yours).
pub(crate) async fn fill(
    db: &SqlitePool,
    me: Option<UserId>,
    rows: Vec<Row>,
) -> AppResult<Vec<Message>> {
    let mut page: Vec<Message> = rows.into_iter().map(from_row).collect::<AppResult<_>>()?;
    let ids: Vec<MessageId> = page.iter().map(|m| m.id).collect();
    let mut map = mentions::for_messages(db, &ids).await?;
    // A deleted message shows no reactions, like no content.
    let live: Vec<MessageId> = page.iter().filter(|m| !m.deleted).map(|m| m.id).collect();
    let mut reacted = reactions::summaries(db, me, &live).await?;
    for m in &mut page {
        m.mentions = map.remove(&m.id).unwrap_or_default();
        m.reactions = reacted.remove(&m.id).unwrap_or_default();
    }
    crate::quotes::attach(db, me, &mut page).await?;
    crate::clips::attach(db, me, &mut page).await?;
    crate::builds::attach(db, me, &mut page).await?;
    crate::embeds::attach(db, &mut page).await?;
    crate::pins::attach(db, &mut page).await?;
    crate::polls::attach(db, me, &mut page).await?;
    crate::plans::attach(db, &mut page).await?;
    crate::game_invites::attach(db, &mut page).await?;
    crate::servers::invites::attach(db, &mut page).await?;
    crate::f1::attach(db, &mut page).await?;
    crate::attachments::attach(db, &mut page).await?;
    crate::forwards::attach(db, &mut page).await?;
    Ok(page)
}

/// The list's query: at most one of `before` (older than an id, the default is the newest),
/// `after` (newer than an id) and `around` (a window centred on an id).
#[derive(Deserialize)]
struct ListQuery {
    before: Option<MessageId>,
    after: Option<MessageId>,
    around: Option<MessageId>,
    limit: Option<i64>,
}

/// One bounded slice of a channel's main list, on the `messages_channel (channel_id, id)` index.
/// Replies live in their quote's thread, not in the list. `newer` takes the rows just above
/// `bound` (returned newest first, so every slice reads the same way), otherwise the rows just below.
async fn slice(
    db: &SqlitePool,
    viewer: UserId,
    channel: ChannelId,
    bound: &str,
    newer: bool,
    n: i64,
) -> AppResult<Vec<Row>> {
    let (cmp, order) = if newer { (">", "ASC") } else { ("<", "DESC") };
    let mut rows: Vec<Row> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {COLS} FROM messages WHERE channel_id = ? AND id {cmp} ? AND thread_root_id IS NULL \
         AND (withheld_from IS NULL OR withheld_from != ?) ORDER BY id {order} LIMIT ?"
    )))
    .bind(channel.to_string())
    .bind(bound)
    .bind(viewer.to_string())
    .bind(n)
    .fetch_all(db)
    .await?;
    if newer {
        rows.reverse();
    }
    Ok(rows)
}

async fn list(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<ChannelId>,
    Query(q): Query<ListQuery>,
) -> AppResult<Json<Vec<Message>>> {
    channel_for(&s.db, me, id).await?;
    if [q.before.is_some(), q.after.is_some(), q.around.is_some()]
        .iter()
        .filter(|set| **set)
        .count()
        > 1
    {
        return Err(AppError::BadRequest(
            "use only one of before, after and around".into(),
        ));
    }
    let page = Page {
        before: q.before,
        limit: q.limit,
    };
    let limit = page.limit();
    let rows = if let Some(after) = q.after {
        slice(&s.db, me, id, &after.to_string(), true, limit).await?
    } else if let Some(target) = q.around {
        // The target must be a main-list message of this channel (deleted and system ones count).
        let anchor: Option<Row> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT {COLS} FROM messages WHERE id = ? AND channel_id = ? AND thread_root_id IS NULL \
             AND (withheld_from IS NULL OR withheld_from != ?)"
        )))
        .bind(target.to_string())
        .bind(id.to_string())
        .bind(me.to_string())
        .fetch_optional(&s.db)
        .await?;
        let anchor = anchor.ok_or(AppError::NotFound)?;
        let bound = target.to_string();
        // Three plain queries, no transaction: the table is append-only and deletes are soft, so a
        // concurrent write can only shift the window's edges.
        // Each side gets its share; one running out doesn't give its room to the other.
        let mut rows = slice(&s.db, me, id, &bound, true, limit - 1 - limit / 2).await?;
        rows.push(anchor);
        rows.extend(slice(&s.db, me, id, &bound, false, limit / 2).await?);
        rows
    } else {
        slice(&s.db, me, id, &page.bounds().1, false, limit).await?
    };
    Ok(Json(fill(&s.db, Some(me), rows).await?))
}

async fn send(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<ChannelId>,
    Json(req): Json<SendMessageRequest>,
) -> AppResult<Json<Message>> {
    if !s.limits.send_user.hit(&me.to_string()) {
        return Err(AppError::TooManyRequests(None));
    }
    send_as(&s, me, id, req).await.map(Json)
}

/// A send from `me` in channel `id`, with every check a send has (the chat is there, `me` may post in it, its kind
/// takes plain messages, the reply's target is in it): the route's body, and a scheduled message's post at its time
/// (#299), which runs the checks again then. Not rate limited here (the route is; a scheduled post was, when made).
pub(crate) async fn send_as(
    s: &AppState,
    me: UserId,
    id: ChannelId,
    req: SendMessageRequest,
) -> AppResult<Message> {
    crate::media::writes_ok(&s.cfg)?;
    let ch = channel_for(&s.db, me, id).await?;
    crate::access::require_open(&ch)?; // archived (#303); checked again under the write lock
    // A voice channel's chat (#226) takes messages as a text channel does.
    match (ch.kind, ch.server_id) {
        (kind, Some(server)) if kind.has_chat() && !is_server_member(&s.db, server, me).await? => {
            return Err(AppError::Forbidden);
        }
        _ => {}
    }
    // A quotes or clips channel holds those only; the one plain message it takes is a reply in a thread.
    if let Some(root) = req.thread_root_id {
        if !super::threads::is_live_root(&s.db, root, id).await? {
            return Err(AppError::BadRequest(
                "replies go to a quote or clip in this channel".into(),
            ));
        }
    } else if ch.kind == ChannelKind::Quotes {
        return Err(AppError::BadRequest(
            "only quotes can be posted here".into(),
        ));
    } else if ch.kind == ChannelKind::Clips {
        return Err(AppError::BadRequest("only clips can be posted here".into()));
    } else if ch.kind == ChannelKind::Builds {
        return Err(AppError::BadRequest(
            "only builds can be posted here".into(),
        ));
    }
    nonce::check(req.nonce.as_deref())?;
    // With files (#57) the text is a caption and may be empty: older clients then read the
    // plain-text stand-in (`📎 report.pdf`) as the message.
    let files = !req.attachments.is_empty();
    let caption = if files {
        caption(&req.content)?
    } else {
        clean(&req.content)?
    };
    // A retry of a send that already landed gets it back before its files are checked again
    // (they belong to that message now). The write below checks again under the lock.
    if files
        && let Some(existing) =
            nonce::existing(&mut *s.db.acquire().await?, me, id, req.nonce.as_deref()).await?
    {
        return load(&s.db, Some(me), existing)
            .await?
            .ok_or(AppError::NotFound);
    }
    let claimed = if files {
        crate::attachments::claim(s, me, id, &req.attachments).await?
    } else {
        vec![]
    };
    let caption_is_fallback = files && caption.is_empty();
    let content = if caption_is_fallback {
        crate::attachments::fallback_text(&claimed)
    } else {
        caption
    };
    // A GIF from the picker (#58): its content is its GIPHY link (older clients show that), and nothing else.
    let gif = match req.gif {
        Some(g) => {
            let g = crate::gifs::clean(g)?;
            if crate::gifs::gif_id(&content).as_deref() != Some(g.id.as_str()) {
                return Err(AppError::BadRequest(
                    "a GIF's message must be its GIPHY link".into(),
                ));
            }
            Some(g)
        }
        None => None,
    };
    let mentioned = mentions::resolve(&s.db, &ch, me, &mentions::parse(&content)).await?;
    // The reply's ping, kept apart from typed mentions: the inbox tells them apart (#306).
    let mut pinged = Vec::new();
    if let Some(r) = req.reply_to_id {
        // Same-channel only; a reply target elsewhere (including private) is indistinguishable from missing.
        match load(&s.db, None, r).await? {
            Some(target)
                if target.channel_id == id
                    && req.thread_root_id.is_none_or(|root| {
                        target.id == root || target.thread_root_id == Some(root)
                    }) =>
            {
                // A reply pings whoever it replies to, as long as they can still see the chat.
                if let Some(author) = target.author_id
                    && author != me
                    && !mentioned.contains(&author)
                    && mentions::can_see(&s.db, &ch, author).await?
                {
                    pinged.push(author);
                }
            }
            _ => {
                return Err(AppError::BadRequest(
                    "reply target not in this channel or thread".into(),
                ));
            }
        }
    }
    deliver(
        s,
        me,
        &ch,
        Outgoing {
            content,
            reply_to_id: req.reply_to_id,
            thread_root_id: req.thread_root_id,
            mentioned,
            pinged,
            nonce: req.nonce,
            gif,
            attachment_ids: req.attachments,
            attachments: claimed,
            caption_is_fallback,
            forward: None,
        },
    )
    .await
}

/// A checked message on its way in: what `deliver` stores and fans out.
pub(crate) struct Outgoing {
    pub content: String,
    pub reply_to_id: Option<MessageId>,
    pub thread_root_id: Option<MessageId>,
    /// Whom it mentions by name (already resolved and allowed to see the chat).
    pub mentioned: Vec<UserId>,
    /// Whom else it pings: the author of the message it replies to, when not also mentioned (#306 tells them
    /// apart; everywhere else they're mentions alike).
    pub pinged: Vec<UserId>,
    pub nonce: Option<String>,
    /// A GIF from the picker (#58), already checked against the content.
    pub gif: Option<Gif>,
    /// The uploads it carries (#57), checked by `attachments::claim` (whose answer is `attachments`).
    pub attachment_ids: Vec<AttachmentId>,
    pub attachments: Vec<Attachment>,
    /// `content` is the stand-in text for files sent with no caption, or for a forward with no comment.
    pub caption_is_fallback: bool,
    /// Set on a forward (#302): its original, stored with it (its files are `attachments`, not bound to it).
    pub forward: Option<crate::forwards::Outgoing>,
}

/// Post a plain message from `me` in `ch` as the sharer's own words: Share to stage's chat message (#288). The same
/// path as a send (read point, badges, frequent emoji, previews, the channel's normal notification levels), mentioning
/// nobody. The caller must not hold the hub's `in_order` guard.
pub(crate) async fn post_plain(
    s: &AppState,
    me: UserId,
    ch: &Channel,
    content: String,
) -> AppResult<Message> {
    deliver(
        s,
        me,
        ch,
        Outgoing {
            content: clean(&content)?,
            reply_to_id: None,
            thread_root_id: None,
            mentioned: vec![],
            pinged: vec![],
            nonce: None,
            gif: None,
            attachment_ids: vec![],
            attachments: vec![],
            caption_is_fallback: false,
            forward: None,
        },
    )
    .await
}

/// The other person in a 1:1 DM `ch`, when it is one.
pub(crate) async fn dm_other(
    tx: &mut sqlx::SqliteConnection,
    ch: &Channel,
    me: UserId,
) -> AppResult<Option<UserId>> {
    if ch.kind != ChannelKind::Dm {
        return Ok(None);
    }
    let other: Option<String> = sqlx::query_scalar(
        "SELECT user_id FROM channel_members WHERE channel_id = ? AND user_id != ? LIMIT 1",
    )
    .bind(ch.id.to_string())
    .bind(me.to_string())
    .fetch_optional(&mut *tx)
    .await?;
    other
        .map(|o| {
            o.parse()
                .map_err(|e| AppError::from(anyhow::Error::from(e)))
        })
        .transpose()
}

/// Store `out` from `me` in `ch` and fan it out: the send path after its checks.
pub(crate) async fn deliver(
    s: &AppState,
    me: UserId,
    ch: &Channel,
    out: Outgoing,
) -> AppResult<Message> {
    let id = ch.id;
    let Outgoing {
        content,
        reply_to_id,
        thread_root_id,
        mentioned,
        pinged,
        nonce: req_nonce,
        gif,
        attachment_ids,
        attachments,
        caption_is_fallback,
        forward,
    } = out;
    let gif_json = gif
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(anyhow::Error::from)?;
    let mut msg = Message {
        id: MessageId::new(),
        channel_id: id,
        author_id: Some(me),
        kind: MessageKind::Normal,
        content,
        reply_to_id,
        created_at: now(),
        edited_at: None,
        deleted: false,
        mentions: mentioned.iter().chain(&pinged).copied().collect(),
        reactions: vec![],
        thread_root_id,
        quote: None,
        clip: None,
        build: None,
        embeds: vec![],
        call: None,
        wheel: None,
        qoty_card: None,
        pin: None,
        pin_line: None,
        poll: None,
        poll_ended: None,
        stage_share_line: None,
        embeds_hidden: false,
        gif,
        attachments,
        caption_is_fallback,
        achievement: None,
        deadlock: None,
        plan: None,
        plan_reminder: None,
        sports: None,
        f1: None,
        forwarded: forward.as_ref().map(|f| Box::new(f.view.clone())),
        group_line: None,
        member_line: None,
        game_invite: None,
        server_invite: None,
    };
    // A reply's ThreadSeen is a delta, so it must reach clients in commit order with the
    // MessageCreated of the replies around it: hold the publish order across both.
    // The same hold orders the absolute mention counts of the read-state events below with every
    // message that may mention someone (and the frequent-emoji publish at the end).
    let _order = s.hub.in_order().await;
    // One transaction: the message, its mentions and your read point land together or not at all.
    let mut tx = crate::db::begin_write(&s.db).await?;
    // A delete of the channel may have committed since the early check (#109).
    crate::access::channel_live_in(&mut tx, id).await?;
    crate::access::open_in(&mut tx, id).await?; // archived (#303): read-only
    // Under the write lock the id is minted in commit order, so a seen point can never pass a
    // reply that hasn't committed yet.
    msg.id = MessageId::new();
    msg.created_at = now();
    // A delete of the quote may have committed since the early check: the root must still be live.
    if let Some(root) = thread_root_id
        && !super::threads::is_live_root(&mut *tx, root, id).await?
    {
        return Err(AppError::BadRequest(
            "replies go to a quote or clip in this channel".into(),
        ));
    }
    // An outbox retry of a send that already landed (e.g. the proxy said 502 after we committed):
    // hand back the original instead of posting twice. Under the write lock, check-then-insert is
    // atomic; the unique index is the backstop.
    if let Some(existing) = nonce::existing(&mut tx, me, id, req_nonce.as_deref()).await? {
        tx.rollback().await?;
        // Not re-published: the first send already fanned it out, and a second MessageCreated
        // would double-count unreads on other clients.
        return load(&s.db, Some(me), existing)
            .await?
            .ok_or(AppError::NotFound);
    }
    // A 1:1 DM with someone who has blocked you (#474): it looks sent and never reaches them. One you've blocked:
    // refused (unblock them first).
    let withheld = crate::blocks::dm_post(&mut tx, ch, me).await?;
    let (mentioned, pinged): (Vec<UserId>, Vec<UserId>) = match withheld {
        Some(w) => (
            mentioned.into_iter().filter(|u| *u != w).collect(),
            pinged.into_iter().filter(|u| *u != w).collect(),
        ),
        None => (mentioned, pinged),
    };
    msg.mentions = mentioned.iter().chain(&pinged).copied().collect();
    sqlx::query("INSERT INTO messages (id, channel_id, author_id, kind, content, reply_to_id, created_at, nonce, thread_root_id, gif, caption_is_fallback, withheld_from) VALUES (?, ?, ?, 'normal', ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(msg.id.to_string())
        .bind(id.to_string())
        .bind(me.to_string())
        .bind(&msg.content)
        .bind(msg.reply_to_id.map(|r| r.to_string()))
        .bind(&msg.created_at)
        .bind(&req_nonce)
        .bind(thread_root_id.map(|r| r.to_string()))
        .bind(&gif_json)
        .bind(msg.caption_is_fallback)
        .bind(withheld.map(|w| w.to_string()))
        .execute(&mut *tx)
        .await?;
    crate::attachments::bind(&mut tx, me, msg.id, &attachment_ids, &mut msg.attachments).await?;
    if let Some(f) = &forward {
        crate::forwards::store(&mut tx, msg.id, &f.stored).await?;
    }
    mentions::store(&mut tx, msg.id, &mentioned, true).await?;
    mentions::store(&mut tx, msg.id, &pinged, false).await?;
    let used = reactions::live_keys(&mut tx, me, reactions::used_in(&msg.content)).await?;
    crate::emoji::record_use(&mut tx, me, &used).await?;
    // Badges count server chat only, never DMs or groups.
    let mut badges = Vec::new();
    if ch.server_id.is_some() {
        crate::badges::stats::add(&mut tx, me, crate::badges::catalogue::stat::MESSAGES, 1).await?;
        badges.push(me);
        badges.extend(crate::badges::hooks::emoji_used(&mut tx, me, &used).await?);
    }
    if ch.kind.is_private() {
        // A new message reopens closed conversations (clients un-hide on MessageCreated).
        // Server channels can't be closed, so they skip this write entirely.
        // One withheld (#474) reopens it only for its sender.
        crate::blocks::reopen(&mut tx, id, withheld, me).await?;
    }
    // Sending marks your own read point (you've obviously seen everything up to here).
    let mut thread_cleared = None;
    // A reply is not channel traffic: it marks your place in its thread instead.
    let moved = match thread_root_id {
        Some(root) => {
            thread_cleared = super::threads::mark_seen(&mut tx, me, root, msg.id).await?;
            false
        }
        None => crate::reads::advance(&mut tx, me, id, msg.id).await?,
    };
    tx.commit().await?;
    // A forward with no comment is stored with the bare stand-in, and reads as one naming the original (#415).
    if let Some(f) = forward.as_ref().filter(|f| !f.stored.has_comment) {
        msg.content = crate::forwards::stand_in(&f.view);
    }
    s.hub
        .publish(
            &s.db,
            Event::MessageCreated {
                message: msg.clone(),
                nonce: req_nonce,
            },
        )
        .await;
    // Replying moves your place in the thread (and covers earlier mentions of you): tell your
    // other sessions.
    if let (Some(root), Some(mentions_cleared)) = (thread_root_id, thread_cleared)
        && let Some((_, mentions)) = crate::reads::counts_after_commit(&s.db, me, id).await
    {
        s.hub
            .publish(
                &s.db,
                Event::ThreadSeen {
                    user_id: me,
                    channel_id: id,
                    root_id: root,
                    last_seen_id: msg.id,
                    mentions_cleared,
                    mentions: Some(mentions),
                },
            )
            .await;
    }
    if moved
        && let Some((unread, mentions)) = crate::reads::counts_after_commit(&s.db, me, id).await
    {
        s.hub
            .publish(
                &s.db,
                Event::ReadStateUpdated {
                    user_id: me,
                    channel_id: id,
                    last_read_message_id: Some(msg.id),
                    mentions: Some(mentions),
                    unread: Some(unread),
                },
            )
            .await;
    }
    if !used.is_empty() {
        // Still under this send's `in_order` guard (tokio's mutex isn't reentrant).
        crate::emoji::publish_frequent(s, me).await;
    }
    crate::badges::engine::after(s, &badges).await;
    // Previews follow as a MessageUpdated (after this send's events: the task takes `in_order`).
    crate::embeds::spawn_unfurl(s, msg.id, me, msg.content.clone());
    Ok(msg)
}

/// Load a live message the caller can see and authored. Outsiders get 404, others' messages 403.
pub(crate) async fn own_message(
    db: &SqlitePool,
    me: UserId,
    id: MessageId,
) -> AppResult<(Message, Channel)> {
    let msg = load(db, Some(me), id).await?.ok_or(AppError::NotFound)?;
    // Your own message stays yours after you leave its server (#418: you can still delete it, though editing is for
    // members, `access::require_member_of`); anyone else's in a channel you can't read is missing (#80).
    let channel = if msg.author_id == Some(me) {
        crate::access::load_channel(db, msg.channel_id)
            .await?
            .ok_or(AppError::NotFound)?
    } else {
        channel_for(db, me, msg.channel_id).await?
    };
    if msg.deleted {
        return Err(AppError::NotFound);
    }
    if msg.author_id != Some(me) {
        return Err(AppError::Forbidden);
    }
    Ok((msg, channel))
}

async fn edit(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<MessageId>,
    Json(req): Json<EditMessageRequest>,
) -> AppResult<Json<Message>> {
    if !s.limits.mutate_user.hit(&me.to_string()) {
        return Err(AppError::TooManyRequests(None));
    }
    let (mut msg, ch) = own_message(&s.db, me, id).await?;
    // left the server, or removed from it: their words there are no longer theirs to change (deleting stays allowed)
    crate::access::require_member_of(&s.db, me, &ch).await?;
    if msg.quote.is_some() {
        return Err(AppError::BadRequest(
            "quotes can't be edited like messages".into(),
        ));
    }
    // A build (#616) is edited as a build (`PUT /builds/{id}`): its text is made from its fields.
    if msg.build.is_some() {
        return Err(AppError::BadRequest(
            "builds are edited with their own route".into(),
        ));
    }
    // A poll's text is the poll for older clients (#157); a poll isn't edited after posting.
    if msg.poll.is_some() {
        return Err(AppError::BadRequest("polls can't be edited".into()));
    }
    // A forward (#302) is the original's words, not the forwarder's to change.
    if msg.forwarded.is_some() {
        return Err(AppError::BadRequest("forwards can't be edited".into()));
    }
    // Nor is a plan's (#387): its creator changes the plan itself (`PUT /messages/{id}/plan`).
    if msg.plan.is_some() {
        return Err(AppError::BadRequest(
            "plans are changed from their card, not edited as text".into(),
        ));
    }
    // Nor an invite to play (#436): its card is the game as it was when sent.
    if msg.game_invite.is_some() {
        return Err(AppError::BadRequest("game invites can't be edited".into()));
    }
    // Nor an invite to a server (#80): its card is the invite.
    if msg.server_invite.is_some() {
        return Err(AppError::BadRequest(
            "server invites can't be edited".into(),
        ));
    }
    let is_clip: Option<i64> = sqlx::query_scalar("SELECT 1 FROM clips WHERE message_id = ?")
        .bind(id.to_string())
        .fetch_optional(&s.db)
        .await?;
    if is_clip.is_some() {
        return Err(AppError::BadRequest(
            "clips are edited with their own route".into(),
        ));
    }
    // A message with files may lose its caption: the stand-in text comes back (#57).
    if msg.attachments.is_empty() {
        msg.content = clean(&req.content)?;
    } else {
        let c = caption(&req.content)?;
        msg.caption_is_fallback = c.is_empty();
        msg.content = if c.is_empty() {
            crate::attachments::fallback_text(&msg.attachments)
        } else {
            c
        };
    }
    msg.edited_at = Some(now());
    // A GIF (#58) stays while its message is still a link to it (in any of GIPHY's forms); otherwise it goes.
    if msg
        .gif
        .as_ref()
        .is_some_and(|g| crate::gifs::gif_id(&msg.content).as_deref() != Some(g.id.as_str()))
    {
        msg.gif = None;
    }
    // In order with the unfurl's and hides' publishes, so the last update out is the newest.
    let _order = s.hub.in_order().await;
    let mut tx = crate::db::begin_write(&s.db).await?;
    crate::access::channel_live_in(&mut tx, msg.channel_id).await?; // channel deleted since (#109)
    crate::access::open_in(&mut tx, msg.channel_id).await?; // archived (#303): read-only
    crate::access::member_of_in(&mut tx, me, msg.channel_id).await?; // left or removed since
    // The text it replaces is kept (#301), read under the write lock so two quick edits each keep the one before.
    let edited_at = msg.edited_at.clone().unwrap_or_default();
    super::history::record(&mut tx, id, &msg.content, &edited_at).await?;
    // Guarded: a delete that commits between our read and this write wins.
    let changed = sqlx::query(
        "UPDATE messages SET content = ?, edited_at = ?, gif = CASE WHEN ? THEN gif END, caption_is_fallback = ? WHERE id = ? AND author_id = ? AND deleted_at IS NULL",
    )
    .bind(&msg.content)
    .bind(&msg.edited_at)
    .bind(msg.gif.is_some())
    .bind(msg.caption_is_fallback)
    .bind(id.to_string())
    .bind(me.to_string())
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if changed == 0 {
        return Err(AppError::NotFound);
    }
    // An edit in a 1:1 DM by someone the other member has blocked (#474) never reaches them: the message is withheld
    // from them from now on, like one sent while blocked (gone from their history; this update, and any after it,
    // never reaches them). It looks edited to its author, as a withheld send looks sent.
    if let Some(other) = dm_other(&mut tx, &ch, me).await? {
        let from = crate::blocks::withhold_for(&mut *tx, me, other).await?;
        crate::blocks::withhold_line(&mut tx, id, from).await?;
    }
    // Previews of links edited away go with the same write.
    crate::embeds::on_edit(&mut tx, id, &msg.content).await?;
    tx.commit().await?;
    // The edit has landed: a failure here is logged, not a failed request.
    if let Err(e) = crate::embeds::attach(&s.db, std::slice::from_mut(&mut msg)).await {
        tracing::error!(error = ?e, %id, "couldn't read an edited message's previews");
        // `msg` still has the previews read before the edit: drop those it edited away.
        crate::embeds::keep_linked(&mut msg.embeds, &msg.content);
    }
    s.hub
        .publish(
            &s.db,
            Event::MessageUpdated {
                message: msg.clone(),
            },
        )
        .await;
    drop(_order);
    // New links' previews follow as another MessageUpdated.
    crate::embeds::spawn_unfurl(&s, id, me, msg.content.clone());
    Ok(Json(msg))
}

async fn remove(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<MessageId>,
) -> AppResult<StatusCode> {
    if !s.limits.mutate_user.hit(&me.to_string()) {
        return Err(AppError::TooManyRequests(None));
    }
    // No `access::require_open`: your own message can be deleted even in an archived channel (#418), the one change
    // allowed there. Someone else's only as a comment on a build its author or the server's owner removes (#622).
    let (msg, ch) = match own_message(&s.db, me, id).await {
        Err(AppError::Forbidden) => crate::builds::moderated_comment(&s.db, me, id).await?,
        found => found?,
    };
    // A build (#616) goes with its screenshots and comments (`DELETE /builds/{id}`).
    if msg.build.is_some() {
        return Err(AppError::BadRequest(
            "builds are deleted with their own route".into(),
        ));
    }
    let is_quote = msg.quote.is_some();
    let is_clip = msg.clip.is_some();
    // Every delete changes counts others publish as absolutes (mark_read's unread, a mention
    // count, a quote's reactions and awards): publish in commit order. Deletes are rare.
    let _order = s.hub.in_order().await;
    let mut tx = crate::db::begin_write(&s.db).await?;
    crate::access::channel_live_in(&mut tx, ch.id).await?; // channel deleted since (#109)
    // A vote whose time ran out is over even if no sweep has ended it yet: end it first, so the
    // quote it may have won with is still there (and still its option) when it is counted.
    let overdue = match ch.server_id {
        Some(server) if is_quote => crate::qoty::ending::end_if_overdue(&mut tx, server).await?,
        _ => None,
    };
    let changed = sqlx::query(
        "UPDATE messages SET content = '', gif = NULL, deleted_at = ? WHERE id = ? AND author_id IS ? AND deleted_at IS NULL",
    )
    .bind(now())
    .bind(id.to_string())
    .bind(msg.author_id.map(|a| a.to_string()))
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if changed == 0 {
        return Err(AppError::NotFound);
    }
    let deleted = if is_quote {
        Some(crate::quotes::on_delete(&mut tx, id).await?)
    } else {
        None
    };
    let clip = if is_clip {
        Some(crate::clips::on_delete(&mut tx, id).await?)
    } else {
        None
    };
    crate::embeds::on_delete(&mut tx, id).await?;
    super::history::on_delete(&mut tx, id).await?;
    // The files' objects are deleted after the commit (the sweep retries a failure).
    let files = crate::attachments::stored_of_message(&mut tx, id).await?;
    let unpinned = crate::pins::on_delete(&mut tx, id).await?;
    crate::polls::on_delete(&mut tx, id).await?;
    crate::plans::on_delete(&mut tx, id).await?;
    crate::game_invites::on_delete(&mut tx, id).await?;
    tx.commit().await?;
    let mut deleted = deleted;
    if let Some(mut ended) = overdue {
        // The overdue vote this delete ended may have crowned the quote; its card was then
        // rewritten in the same transaction, so announce it as stored, with no update to follow.
        if let Some(d) = deleted.as_mut() {
            as_stored(&mut ended.cards, &mut d.cards, |c| load(&s.db, None, c)).await;
        }
        // Under this delete's `in_order` guard.
        crate::qoty::ending::announce(&s, ended).await;
    }
    // The message, then everything its delete took with it, as one batch: whoever they mentioned hears it
    // in one inbox event (#327), however many replies a quote or clip had.
    let mut events = vec![Event::MessageDeleted {
        channel_id: msg.channel_id,
        message_id: id,
        author_id: msg.author_id,
        // As loaded before the delete (only sending stores mentions): nothing after the
        // commit may fail the request, since the delete has landed.
        mentions: msg.mentions,
        thread_root_id: msg.thread_root_id,
    }];
    if unpinned {
        events.push(Event::MessageUnpinned {
            channel_id: msg.channel_id,
            message_id: id,
        });
    }
    let mut clip = clip;
    if let Some(d) = deleted.as_mut() {
        events.append(&mut d.replies);
    }
    if let Some(c) = clip.as_mut() {
        events.append(&mut c.replies);
    }
    s.hub.publish_all(&s.db, events).await;
    // Its forwards (#302) now show nothing of it: their viewers hear so.
    crate::forwards::tell_deleted(&s, id).await;
    if let Some(deleted) = deleted {
        // The delete has landed: a card that can't be read back is logged, not a failed request.
        for card in deleted.cards {
            match load(&s.db, None, card).await {
                Ok(Some(message)) => {
                    s.hub
                        .publish(&s.db, Event::MessageUpdated { message })
                        .await;
                }
                Ok(None) => {}
                Err(e) => {
                    tracing::error!(error = ?e, %card, "couldn't load a rewritten winner card")
                }
            }
        }
        // Still under this delete's `in_order` guard.
        for event in deleted.qoty {
            crate::qoty::publish_updated(&s, event).await;
        }
    }
    if let Some(clip) = clip {
        drop(_order);
        remove_clip_object(&s, &clip.key).await;
    } else {
        drop(_order);
    }
    crate::attachments::remove_objects(&s, files).await;
    Ok(StatusCode::NO_CONTENT)
}

/// Delete a deleted clip's video from storage, then its media row. A failure is logged, not
/// returned (the delete has landed): the row stays and the sweeper retries.
pub(crate) async fn remove_clip_object(s: &AppState, key: &str) {
    let Some(r2) = &s.r2 else { return };
    if let Err(e) = r2.delete(&crate::clips::object_key(key)).await {
        tracing::warn!(error = ?e, "couldn't delete a deleted clip's object; the sweeper will retry");
        return;
    }
    if let Err(e) = sqlx::query("DELETE FROM media WHERE hash = ? AND kind = 'clip'")
        .bind(key)
        .execute(&s.db)
        .await
    {
        tracing::warn!(error = ?e, "couldn't delete a deleted clip's media row");
    }
}

/// Replace each of `cards` (just created, about to be announced) that `rewritten` lists with its
/// stored copy, taking it off `rewritten`, so it goes out once and already rewritten. A card that
/// can't be read back stays on `rewritten` (logged), so the `MessageUpdated` that follows still
/// carries the stored version.
async fn as_stored<F, Fut>(cards: &mut [Message], rewritten: &mut Vec<MessageId>, mut load: F)
where
    F: FnMut(MessageId) -> Fut,
    Fut: std::future::Future<Output = AppResult<Option<Message>>>,
{
    for card in cards.iter_mut() {
        let Some(i) = rewritten.iter().position(|c| *c == card.id) else {
            continue;
        };
        match load(card.id).await {
            Ok(Some(stored)) => {
                *card = stored;
                rewritten.swap_remove(i);
            }
            Ok(None) => {
                tracing::error!(card = %card.id, "a rewritten winner card is gone before it was announced");
            }
            Err(e) => {
                tracing::error!(error = ?e, card = %card.id, "couldn't load a rewritten winner card to announce");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pulse_protocol::rest::MessageKind;

    fn card(content: &str) -> Message {
        Message {
            id: MessageId::new(),
            channel_id: ChannelId::new(),
            author_id: None,
            kind: MessageKind::System,
            content: content.into(),
            reply_to_id: None,
            created_at: now(),
            edited_at: None,
            deleted: false,
            mentions: vec![],
            reactions: vec![],
            thread_root_id: None,
            quote: None,
            clip: None,
            build: None,
            embeds: vec![],
            call: None,
            wheel: None,
            qoty_card: None,
            pin: None,
            pin_line: None,
            poll: None,
            poll_ended: None,
            stage_share_line: None,
            embeds_hidden: false,
            gif: None,
            attachments: vec![],
            caption_is_fallback: false,
            achievement: None,
            deadlock: None,
            plan: None,
            plan_reminder: None,
            sports: None,
            f1: None,
            forwarded: None,
            group_line: None,
            member_line: None,
            game_invite: None,
            server_invite: None,
        }
    }

    #[tokio::test]
    async fn a_rewritten_card_goes_out_as_stored_or_stays_for_the_update() {
        let (a, b, other) = (card("words a"), card("words b"), card("other"));
        let mut cards = vec![a.clone(), b.clone(), other.clone()];
        let mut rewritten = vec![a.id, b.id];
        let stored_a = Message {
            content: "a deleted quote".into(),
            ..a.clone()
        };
        as_stored(&mut cards, &mut rewritten, |id| {
            let stored_a = stored_a.clone();
            async move {
                if id == stored_a.id {
                    Ok(Some(stored_a))
                } else {
                    Err(AppError::Internal(anyhow::anyhow!("db down")))
                }
            }
        })
        .await;
        assert_eq!(cards, vec![stored_a, b.clone(), other]);
        // b couldn't be read back: it stays for the MessageUpdated that follows.
        assert_eq!(rewritten, vec![b.id]);
    }
}
