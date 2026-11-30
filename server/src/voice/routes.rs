use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use axum::{Json, Router};
use jiff::Timestamp;
use livekit_api::access_token::{AccessToken, TokenVerifier, VideoGrants};
use livekit_api::webhooks::WebhookReceiver;
use pulse_protocol::gateway::Event;
use pulse_protocol::ids::{ChannelId, UserId};
use pulse_protocol::rest::{Channel, VoiceTokenResponse};
use sqlx::SqlitePool;

use crate::AppState;
use crate::access::{channel_for, is_channel_member, load_channel};
use crate::auth::AuthUser;
use crate::auth::extractor::BearerToken;
use crate::db::{now, stamp};
use crate::error::{AppError, AppResult};
use crate::voice::state::Left;

const TOKEN_TTL: Duration = Duration::from_secs(10 * 60);

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/voice/{id}/token", post(token))
        .route("/livekit/webhook", post(webhook))
        .merge(super::moderation::router())
}

async fn token(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    BearerToken(session): BearerToken,
    Path(id): Path<ChannelId>,
) -> AppResult<Json<VoiceTokenResponse>> {
    let ch = channel_for(&s.db, me, id).await?;
    if ch.kind.is_server_chat() {
        return Err(AppError::BadRequest(
            "text and quotes channels have no voice".into(),
        ));
    }
    if !may_join_now(&s, me, &ch).await? {
        return Err(AppError::Forbidden);
    }
    // A random grant id, mapped to this session server-side only: the join webhook checks it
    // and revoking this session removes the participant that joined with it.
    let room = id.to_string();
    if !s.limits.livekit_token_user.hit(&me.to_string()) {
        return Err(AppError::TooManyRequests(None));
    }
    // Server muted or deafened (#140): the token can't publish until someone undoes it, and
    // while deafened it can't subscribe either (#145).
    let (can_publish, can_subscribe) = match ch.server_id {
        Some(server) => crate::voice::moderation::allowed(
            crate::voice::moderation::get(&s.db, server, me)
                .await?
                .as_ref(),
        ),
        None => (true, true),
    };
    let grant = crate::auth::session::record_grant(&s.db, &session, &room, &me.to_string())
        .await?
        .ok_or(AppError::Unauthorized)?;
    let jwt = AccessToken::with_api_key(&s.cfg.livekit_key, &s.cfg.livekit_secret)
        .with_identity(&me.to_string())
        .with_attributes([(crate::auth::session::GRANT_ATTRIBUTE, grant)])
        .with_ttl(TOKEN_TTL)
        .with_grants(VideoGrants {
            room_join: true,
            room,
            can_publish: Some(can_publish),
            // Voice rooms carry the microphone only: screen share has its own room (`<id>~s`).
            can_publish_sources: vec!["microphone".into()],
            can_subscribe: Some(can_subscribe),
            // Nothing in a call uses data messages; refusing them keeps a client from sending
            // arbitrary payloads to everyone in the room.
            can_publish_data: Some(false),
            ..Default::default()
        })
        .to_jwt()
        .map_err(|e| AppError::Internal(e.into()))?;
    Ok(Json(VoiceTokenResponse {
        url: s.cfg.livekit_url.clone(),
        token: jwt,
    }))
}

/// Who may be in a channel's call: members only for DMs and groups, and server members for a
/// server's voice channels (same rule as posting). Checked when a token is issued and again on
/// every LiveKit join (`revoke::admit`), so a token stops working once access is lost.
///
/// A 1:1 DM with someone you've blocked (#474) has no call for you, as it has no messages: unblock them first.
pub async fn may_join(db: &SqlitePool, user: UserId, ch: &Channel) -> AppResult<bool> {
    if ch.kind.is_server_chat() {
        return Ok(false);
    }
    if ch.kind.is_private() && !is_channel_member(db, user, ch.id).await? {
        return Ok(false);
    }
    if dm_blocked(db, user, ch).await?.0 {
        return Ok(false);
    }
    match ch.server_id {
        Some(server) => crate::servers::routes::is_server_member(db, server, user).await,
        None => Ok(true),
    }
}

/// In a 1:1 DM (#474), for `user`: whether they've blocked the other member, and the other member when that person
/// has blocked them. `(false, None)` anywhere else.
async fn dm_blocked(
    db: &SqlitePool,
    user: UserId,
    ch: &Channel,
) -> AppResult<(bool, Option<UserId>)> {
    if ch.kind != pulse_protocol::rest::ChannelKind::Dm {
        return Ok((false, None));
    }
    let mut conn = db.acquire().await?;
    let Some(other) = crate::messages::routes::dm_other(&mut conn, ch, user).await? else {
        return Ok((false, None)); // notes to self
    };
    let mine = crate::blocks::has_blocked(&mut *conn, user, other).await?;
    let theirs = crate::blocks::has_blocked(&mut *conn, other, user).await?;
    Ok((mine, theirs.then_some(other)))
}

/// [`may_join`], and not into a 1:1 DM's call while the other member, who has blocked `user`, is in it (#474). The
/// blocked person can still start a call there, which just rings out (the blocker is never rung, and can't join a
/// call with someone they've blocked); this covers a blocker who was already in the call when they blocked.
pub async fn may_join_now(s: &AppState, user: UserId, ch: &Channel) -> AppResult<bool> {
    if !may_join(&s.db, user, ch).await? {
        return Ok(false);
    }
    match dm_blocked(&s.db, user, ch).await?.1 {
        Some(blocker) => Ok(!s.voice.members(ch.id).contains(&blocker)),
        None => Ok(true),
    }
}

async fn webhook(
    State(s): State<AppState>,
    headers: HeaderMap,
    body: String,
) -> AppResult<StatusCode> {
    let auth = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.strip_prefix("Bearer ").unwrap_or(v))
        .unwrap_or_default();
    let receiver = WebhookReceiver::new(TokenVerifier::with_api_key(
        &s.cfg.livekit_key,
        &s.cfg.livekit_secret,
    ));
    let ev = receiver.receive(&body, auth).map_err(|e| {
        tracing::warn!(error = %e, "rejected livekit webhook");
        AppError::Unauthorized
    })?;

    // The stream room (`<channel>~s`) has its own rules.
    if let Some(room) = ev.room.as_ref()
        && let Some(channel) = room.name.strip_suffix("~s")
    {
        crate::streams::webhook::handle(&s, channel, &ev).await?;
        return Ok(StatusCode::OK);
    }

    // Rooms are channel IDs, identities are user IDs. Anything else isn't ours: ack and ignore.
    let (Some(room), Some(p)) = (ev.room.as_ref(), ev.participant.as_ref()) else {
        return Ok(StatusCode::OK);
    };
    let (Ok(channel_id), Ok(user_id)) =
        (room.name.parse::<ChannelId>(), p.identity.parse::<UserId>())
    else {
        return Ok(StatusCode::OK);
    };
    // A join needs a live session behind it (a revoked device's JWT still works at LiveKit).
    if ev.event == "participant_joined" && !crate::voice::revoke::admit(&s, &room.name, p).await? {
        return Ok(StatusCode::OK);
    }
    // A connection whose join was abandoned before it came up ends with
    // `participant_connection_aborted` instead of a leave. It never had a `participant_joined`,
    // so it only ends presence that holds that very sid (a restore that took it while it was
    // connecting); anything else (no presence, an open row) is another connection's.
    let aborted = ev.event == "participant_connection_aborted";
    let left = aborted || ev.event == "participant_left";
    if left {
        crate::voice::revoke::left(&s, p).await?;
    }
    let Some(ch) = load_channel(&s.db, channel_id).await? else {
        // A gone channel's call was ended by its delete, but a join that applied after the
        // delete's snapshot of it can still be in the voice state (#109): its leave (LiveKit
        // closing the room) takes it out.
        if left {
            crate::servers::channels::out_of_gone_call(&s, channel_id, user_id, &p.sid).await;
        }
        return Ok(StatusCode::OK);
    };
    // A connection that dropped off the network (#281) usually comes back within seconds as a
    // new one: its leave waits, so a quick rejoin is silent for everyone else.
    if ev.event == "participant_left" && network_drop(p.disconnect_reason) {
        hold_leave(&s, channel_id, user_id, &p.sid, p.disconnect_reason);
        return Ok(StatusCode::OK);
    }
    match ev.event.as_str() {
        "participant_joined" => joined(&s, &ch, user_id, &p.sid).await?,
        // a stale or aborted leave ends nothing, and stops here
        _ if left && !left_call(&s, &ch, user_id, &p.sid, aborted).await? => {
            return Ok(StatusCode::OK);
        }
        _ => {}
    }
    // Every admitted join (a reconnect too: its token may predate a server mute or its undo),
    // once it is in the voice state, so a mute racing it sees the call or this sees the mute.
    if ev.event == "participant_joined"
        && let Some(server) = ch.server_id
    {
        crate::voice::moderation::reconcile_join(&s, server, channel_id, user_id, p).await;
    }
    Ok(StatusCode::OK)
}

/// Whether a leave's LiveKit disconnect reason says the connection was lost rather than closed
/// (#281): those are held for [`CallTimings::reconnect`]. A connection LiveKit dropped for a
/// newer one of the same user (`DUPLICATE_IDENTITY`) is held too: its leave can arrive before the
/// newer one's join (a client's voice self-heal joins again before closing the old call, #217).
/// Leaving, being removed, the room closing and an unknown reason (what older LiveKits send) go
/// out at once, as before.
///
/// [`CallTimings::reconnect`]: crate::config::CallTimings
fn network_drop(reason: i32) -> bool {
    use livekit_protocol::DisconnectReason as R;
    matches!(
        R::try_from(reason),
        Ok(R::ConnectionTimeout
            | R::DuplicateIdentity
            | R::SignalClose
            | R::StateMismatch
            | R::MediaFailure
            | R::ServerShutdown
            | R::Migration)
    )
}

/// Holds back the leave of `user`'s connection `sid` from `channel` for [`CallTimings::reconnect`]
/// (#281). They stay in the voice state meanwhile, their session open and their stream, stage share
/// and watch party place kept. A rejoin to the same call in time takes the hold and replaces the
/// connection, so nothing is published; one elsewhere ends this call first (`joined`). Otherwise
/// the leave goes ahead as if it had just come in, unless that connection was replaced meanwhile.
///
/// [`CallTimings::reconnect`]: crate::config::CallTimings
fn hold_leave(s: &AppState, channel: ChannelId, user: UserId, sid: &str, reason: i32) {
    let held = s.voice.hold_leave(channel, user, sid);
    tracing::info!(%channel, %user, reason, "voice connection lost; its leave waits for a reconnect");
    let (s, after) = (s.clone(), s.cfg.calls.reconnect);
    tokio::spawn(async move {
        tokio::time::sleep(after).await;
        if !s.voice.release_held(user, &held) {
            return;
        }
        if let Err(e) = end_held(&s, user, &held).await {
            tracing::error!(error = ?e, %channel, %user, "held voice leave not applied");
        }
    });
}

/// The held leave `held` of `user` goes ahead: out of that call as `participant_left` would have
/// taken them (a gone channel's call too).
async fn end_held(s: &AppState, user: UserId, held: &crate::voice::state::Held) -> AppResult<()> {
    match load_channel(&s.db, held.channel).await? {
        Some(ch) => {
            left_call(s, &ch, user, &held.sid, false).await?;
        }
        None => {
            crate::servers::channels::out_of_gone_call(s, held.channel, user, &held.sid).await;
        }
    }
    Ok(())
}

/// `user_id`'s connection `sid` (empty: whichever they're in on) left the call of `ch`, as the webhook loaded it: out
/// of the voice state, their session row closed (server channels), their stream, watching, stage share and watch party
/// place there ended, and the leave published. `aborted`: a connection that never came up, which only ends presence
/// holding that very sid. False when nothing was theirs to end (a stale or aborted leave).
///
/// Also how leaving a server (or being removed from it, #371) takes someone out of its call, before LiveKit is told:
/// the leave webhook that follows then finds nothing left to end.
pub(crate) async fn left_call(
    s: &AppState,
    ch: &Channel,
    user_id: UserId,
    sid: &str,
    aborted: bool,
) -> AppResult<bool> {
    let channel_id = ch.id;
    // Only server voice channels feed stats; DM/group calls are never recorded (spec §8).
    let record = ch.server_id.is_some();
    let in_memory = match s.voice.leave(channel_id, user_id, sid) {
        Left::Stale => return Ok(false),
        Left::NotPresent if aborted => return Ok(false),
        Left::Removed => true,
        // Still close the open row (e.g. we restarted mid-call).
        Left::NotPresent => false,
    };
    let sessions: Vec<(UserId, String, String)> = if record {
        let rows: Vec<(String, String)> = sqlx::query_as(
            "UPDATE voice_sessions SET left_at = ? WHERE user_id = ? AND channel_id = ? AND left_at IS NULL
             RETURNING joined_at, left_at",
        )
        .bind(now())
        .bind(user_id.to_string())
        .bind(channel_id.to_string())
        .fetch_all(&s.db)
        .await?;
        rows.into_iter().map(|(j, l)| (user_id, j, l)).collect()
    } else {
        Vec::new()
    };
    let closed = !sessions.is_empty();
    let mut ended = None;
    if in_memory {
        // Their stream and watches here end, and their stream-room access with them.
        ended = crate::streams::routes::left_call(s, channel_id, user_id).await;
        // Their Spotify share on the stage goes with them (#234).
        crate::stage::left_call(s, channel_id, user_id).await;
        // and they're out of its watch party (#384)
        crate::watch::left_call(s, channel_id, user_id).await;
    }
    if in_memory || closed {
        s.hub
            .publish(
                &s.db,
                Event::VoiceLeft {
                    channel_id,
                    user_id,
                },
            )
            .await;
    }
    // a DM or group's room now empty: its call waits a moment, then ends
    if in_memory {
        crate::calls::left(s, ch).await;
    }
    // Badge bookkeeping last, once everything above is committed and published.
    crate::badges::voice::closed(s, channel_id, &sessions).await;
    if let Some(info) = ended {
        crate::badges::streams::ended(s, &info).await;
    }
    Ok(true)
}

/// An admitted `participant_joined` for `user`'s connection `sid` in the call of `ch`, as the
/// webhook loaded it: into the voice state, a session row (server channels), the join published.
async fn joined(s: &AppState, ch: &Channel, user_id: UserId, sid: &str) -> AppResult<()> {
    let channel_id = ch.id;
    // back from a network drop (#281): to the same call, the hold just goes and the join below
    // replaces the old connection without a word; to another, the old call is left first
    if let Some(held) = s.voice.take_held(user_id)
        && held.channel != channel_id
        && let Err(e) = end_held(s, user_id, &held).await
    {
        tracing::error!(error = ?e, user = %user_id, "held voice leave not applied");
    }
    if !s.voice.join(channel_id, user_id, sid) {
        return Ok(());
    }
    // The channel may have been deleted since the webhook loaded it, its call ended from a
    // snapshot of the voice state taken before this join (#109). In the voice state first, then
    // checked (and the session opened) under the write lock: either the delete commits after this
    // and its snapshot has them, or this sees the delete and undoes the join. Nothing is published.
    let mut tx = crate::db::begin_write(&s.db).await?;
    if !crate::access::channel_is_live_in(&mut tx, channel_id).await? {
        drop(tx);
        tracing::info!(channel = %channel_id, user = %user_id, "join to a channel deleted meanwhile; undone");
        crate::servers::channels::out_of_gone_call(s, channel_id, user_id, sid).await;
        return Ok(());
    }
    // The session is recorded and the join published before any badge bookkeeping,
    // which runs after and never fails the webhook.
    let mut opened = None;
    if let Some(server) = ch.server_id {
        let (id, at) = (
            pulse_protocol::ids::next_ulid().to_string(),
            Timestamp::now(),
        );
        sqlx::query(
            "INSERT INTO voice_sessions (id, user_id, channel_id, joined_at) VALUES (?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(user_id.to_string())
        .bind(channel_id.to_string())
        .bind(stamp(at))
        .execute(&mut *tx)
        .await?;
        opened = Some((server, id, at));
    }
    tx.commit().await?;
    // their join sound (#121), server voice channels only: a lookup that fails just leaves the normal cue
    let join_sound = match ch.server_id {
        Some(server) => crate::sounds::join_sound_for(s, server, channel_id, user_id)
            .await
            .unwrap_or_else(|e| {
                tracing::error!(error = ?e, user = %user_id, "join sound not looked up");
                None
            }),
        None => None,
    };
    s.hub
        .publish(
            &s.db,
            Event::VoiceJoined {
                channel_id,
                user_id,
                flags: s.voice.declared(user_id),
                join_sound,
            },
        )
        .await;
    // a ghost here joining the call: that ghost goes (the client reconnects as them)
    if ch.server_id.is_some() {
        crate::streams::ghosts::joined_voice(s, channel_id, user_id).await;
    }
    // a DM or group: the call starts (or carries on), and this person's ring is answered
    crate::calls::joined(s, ch, user_id).await;
    if let Some((server, id, at)) = opened {
        crate::badges::voice::opened(s, server, user_id, &id, at).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing;

    /// A join webhook that loaded its channel just before a delete committed, and applies after
    /// the delete took its snapshot of the call (#109): the snapshot missed them, so the join must
    /// not put them in the voice state of a channel that's gone, nor open a session there.
    #[tokio::test]
    async fn a_join_applying_after_its_channels_delete_is_undone() {
        let app = testing::spawn().await;
        let (alex, token) = testing::register(&app, "alex").await;
        let server = testing::create_server(&app, &token, "Main").await;
        let chans: Vec<Channel> =
            testing::get_json(&app, &token, &format!("/servers/{}/channels", server.id)).await;
        let lounge = chans
            .into_iter()
            .find(|c| c.name.as_deref() == Some("Lounge"))
            .unwrap();
        let s = app.state();
        // what the webhook loaded, before the delete
        let ch = load_channel(&s.db, lounge.id).await.unwrap().unwrap();
        let r = app
            .http
            .delete(app.url(&format!("/channels/{}", lounge.id)))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 204);

        joined(&s, &ch, alex, "PA_a").await.unwrap();

        assert!(!s.voice.members(lounge.id).contains(&alex));
        let open: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM voice_sessions WHERE channel_id = ? AND left_at IS NULL",
        )
        .bind(lounge.id.to_string())
        .fetch_one(&s.db)
        .await
        .unwrap();
        assert_eq!(open, 0, "no session opened in the deleted channel");
    }
}
