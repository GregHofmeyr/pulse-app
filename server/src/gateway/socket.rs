//! `GET /gateway`: Hello → Ready → events, with heartbeats.

use std::collections::HashSet;
use std::time::Duration;

use axum::extract::State;
use axum::extract::ws::{CloseFrame, Message as Ws, WebSocket, WebSocketUpgrade};
use axum::response::{IntoResponse, Response};
use pulse_protocol::gateway::{
    ClientFrame, DmMembers, Event, Ready, ServerFrame, ServerMembers, VoiceMember, VoiceRoom,
};
use pulse_protocol::ids::{ChannelId, UserId};
use pulse_protocol::rest::Person;
use sqlx::SqlitePool;

use crate::AppState;
use crate::access::channel_for;
use crate::auth::routes::load_user;
use crate::auth::session;
use crate::db::now;
use crate::error::{AppError, AppResult};
use crate::limits::ClientIp;
use crate::profiles::users::{USER_COLS, USER_JOIN, UserRow};
use crate::servers::routes::{all_server_channels, all_server_members, all_servers, dms_of};
use crate::streams::state::StreamState;
use crate::voice::VoiceState;

pub use super::hub::{
    CLOSE_TOO_MANY_CONNECTIONS, CLOSE_TOO_SLOW, CLOSE_UNAUTHORIZED, CLOSE_UPDATE_REQUIRED,
};
use super::hub::{ConnId, Hub};
pub const CLOSE_TIMEOUT: u16 = 4002;
/// Pre- and post-auth client frames are tiny; cap them so nobody can make us buffer megabytes.
const MAX_CLIENT_FRAME: usize = 64 * 1024;
/// A socket write that cannot complete in this long belongs to a dead or stalled client.
const SEND_TIMEOUT: Duration = Duration::from_secs(10);

pub async fn handler(
    ws: WebSocketUpgrade,
    State(s): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: axum::http::HeaderMap,
) -> Response {
    // Spend up front (like login) so a burst of attempts can't all slip past; the token comes
    // back once the socket authenticates, so only failed or abandoned attempts keep the spend.
    let ip_key = crate::limits::rate_key(ip).to_string();
    if !s.limits.gateway_ip.hit(&ip_key) {
        return AppError::TooManyRequests(None).into_response();
    }
    // the app's own version (#534), sent beside Hello by apps from 0.2.17; `None` from older ones
    let app_version = crate::app_versions::header_version(&headers);
    ws.max_message_size(MAX_CLIENT_FRAME)
        .max_frame_size(MAX_CLIENT_FRAME)
        .on_upgrade(move |socket| run(socket, s, ip_key, app_version))
}

async fn close(mut socket: WebSocket, code: u16, reason: &'static str) {
    let _ = socket
        .send(Ws::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        })))
        .await;
}

async fn send(socket: &mut WebSocket, frame: &ServerFrame) -> bool {
    let Ok(text) = serde_json::to_string(frame) else {
        return false;
    };
    send_ws(socket, Ws::Text(text.into())).await
}

async fn send_ws(socket: &mut WebSocket, msg: Ws) -> bool {
    matches!(
        tokio::time::timeout(SEND_TIMEOUT, socket.send(msg)).await,
        Ok(Ok(()))
    )
}

/// zstd level for a compressed Ready (#575). Level 3 (zstd's own default) takes well under a millisecond for a
/// 100 KB Ready, next to the tens of milliseconds `build_ready` costs on a 1-2 vCPU server, and already gets
/// 8-13x on Ready's repetitive JSON. Higher levels cost several times the CPU for a few percent more, which
/// matters in a deploy wave when every client's Ready is built at once; level 1 saves little time for a
/// noticeably bigger frame.
pub const READY_ZSTD_LEVEL: i32 = 3;

/// A Ready as it goes on the wire, with what the per-Ready log line (#575 step 0) reports about it.
pub struct ReadyFrame {
    pub msg: Ws,
    /// The Ready's JSON, uncompressed.
    pub json_bytes: usize,
    /// What went on the wire when compressed; `None` when it went as text.
    pub zstd_bytes: Option<usize>,
}

/// Ready as one frame: JSON text, or (`zstd`, for a client whose Hello asked for it) that same JSON
/// zstd-compressed in a binary frame. A compression failure falls back to text, which every client reads.
pub fn ready_frame(ready: Ready, zstd: bool) -> Option<ReadyFrame> {
    let text = serde_json::to_string(&ServerFrame::Ready(ready)).ok()?;
    let json_bytes = text.len();
    if zstd {
        match zstd::bulk::compress(text.as_bytes(), READY_ZSTD_LEVEL) {
            Ok(packed) => {
                return Some(ReadyFrame {
                    json_bytes,
                    zstd_bytes: Some(packed.len()),
                    msg: Ws::Binary(packed.into()),
                });
            }
            Err(e) => tracing::warn!(error = %e, "gateway: Ready compression failed; sending text"),
        }
    }
    Some(ReadyFrame {
        json_bytes,
        zstd_bytes: None,
        msg: Ws::Text(text.into()),
    })
}

/// Oldest client protocol this server accepts: 5, the first with builds channels (0.2.20, #634). An older client is
/// closed with 4005 and its forced update screen installs the published update (`/updates/latest.json`).
pub const MIN_CLIENT_VERSION: u32 = 5;

enum Auth {
    /// The user, their session's token hash, the protocol version the client speaks, and whether it reads a
    /// zstd Ready.
    Ok(UserId, String, u32, bool),
    Denied,
    /// The client is older than [`MIN_CLIENT_VERSION`]: who it is signed in as (see [`authenticate`]).
    Outdated(UserId),
    Internal,
}

async fn authenticate(socket: &mut WebSocket, s: &AppState) -> Auth {
    let first = match tokio::time::timeout(s.cfg.hello_timeout, socket.recv()).await {
        Ok(Some(Ok(m))) => m,
        _ => return Auth::Denied,
    };
    let Ws::Text(text) = first else {
        return Auth::Denied;
    };
    let Ok(ClientFrame::Hello {
        token,
        client_version,
        compress,
    }) = serde_json::from_str(&text)
    else {
        return Auth::Denied;
    };
    // The session before the version: an outdated app whose session is gone gets 4001 and its login screen. Told to
    // update first, its update screen would ask for the manifest with that dead session, get 401, take it as "nothing
    // to install" and wait there for good. Signed in again, it reconnects, gets 4005 and can fetch the update.
    match session::authenticate(&s.db, &token).await {
        Ok(Some(user)) if client_version < MIN_CLIENT_VERSION => Auth::Outdated(user),
        Ok(Some(user)) => Auth::Ok(
            user,
            session::hash_token(&token),
            client_version,
            compress
                .iter()
                .any(|c| c == pulse_protocol::gateway::COMPRESS_ZSTD),
        ),
        Ok(None) => Auth::Denied,
        // Don't tell the client to re-auth (and wipe its keychain) because our DB hiccuped.
        Err(_) => Auth::Internal,
    }
}

/// Every exit path of a connection ends here: unregister and, if that was the user's last
/// connection, record last-seen and announce they went offline. `since` is when this connection
/// was in the hub (read just after registering).
///
/// A logout (or a restart) takes all of a user's connections out of the hub at once, so each of
/// them finds itself the last. Only the first one's last-seen counts: a connection that was
/// already in the hub when that was written has nothing newer to record, and writing its own (a
/// later millisecond) would change the offline view and announce it a second time (#274). The
/// time is read before the online check, so a connection that registers after the check reads
/// a `since` no earlier than it and still records its own last-seen.
async fn disconnected(s: &AppState, conn: ConnId, me: UserId, since: &str) {
    let at = now();
    // what this connection was listening to goes with it (#275)
    let was_listening = s.hub.listening_held(conn).is_some();
    // and the game it was playing (#380)
    let was_playing = s.hub.playing_held(conn).is_some();
    let was_idle = s.hub.is_idle(me);
    s.hub.unregister(conn);
    if was_playing {
        // its game went with it: invites to play it end (#436)
        crate::game_invites::follow(s, me).await;
    }
    if s.hub.is_online(me) {
        // the device still in use left (#53): the idle ones left behind make them Idle
        if was_listening || was_playing || s.hub.is_idle(me) != was_idle {
            // another device's activity (or none) is theirs now
            s.hub.sync_presence(&s.db, me).await;
            crate::stage::listening_changed(s, me).await;
        }
        return; // still connected elsewhere
    }
    if s.hub.is_closing(me) {
        // A logout or restart dropped all their connections at once and another of their sockets is still closing:
        // the last one records last-seen and announces them offline, once (#449).
        if was_listening {
            crate::stage::listening_changed(s, me).await;
        }
        return;
    }
    let _ = sqlx::query(
        "UPDATE users SET last_seen_at = ?
         WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at <= ?)",
    )
    .bind(&at)
    .bind(me.to_string())
    .bind(since)
    .execute(&s.db)
    .await;
    s.hub.sync_presence(&s.db, me).await;
    if was_listening {
        crate::stage::listening_changed(s, me).await;
    }
}

/// The people `viewer` shares a server, a DM or a group with, and `viewer` themselves (#486), with their presence as
/// `viewer` may see it (#45).
pub async fn people(
    db: &SqlitePool,
    hub: &Hub,
    viewer: UserId,
    conn: Option<ConnId>,
) -> AppResult<Vec<Person>> {
    #[derive(sqlx::FromRow)]
    struct PersonRow {
        #[sqlx(flatten)]
        user: UserRow,
        last_seen_at: Option<String>,
    }
    let rows: Vec<PersonRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {USER_COLS}, u.last_seen_at FROM users u {USER_JOIN} ORDER BY u.username"
    )))
    .fetch_all(db)
    .await?;
    let users = rows
        .into_iter()
        .map(|r| Ok((r.user.into_user()?, r.last_seen_at)))
        .collect::<AppResult<Vec<_>>>()?;
    Ok(hub.people_for(db, viewer, conn, users).await?)
}

pub async fn build_ready(
    db: &SqlitePool,
    voice_state: &VoiceState,
    streams: &StreamState,
    hub: &Hub,
    me: UserId,
) -> AppResult<Ready> {
    ready_for(db, voice_state, streams, hub, me, None).await
}

/// [`build_ready`] for connection `conn`, whose presence announcements continue from it.
async fn ready_for(
    db: &SqlitePool,
    voice_state: &VoiceState,
    streams: &StreamState,
    hub: &Hub,
    me: UserId,
    conn: Option<ConnId>,
) -> AppResult<Ready> {
    // A fixed number of queries however many servers and conversations there are: each table
    // is read once and regrouped here.
    // Only the servers `me` is in (#80): the others are hidden, with everything in them.
    let mine = crate::servers::routes::server_ids_of(db, me).await?;
    let servers: Vec<_> = all_servers(db)
        .await?
        .into_iter()
        .filter(|s| mine.contains(&s.id))
        .collect();
    let mut server_channels = all_server_channels(db).await?;
    // Read straight after the channels, so the revision and the placements they carry come from
    // as close to the same moment as can be. A save landing in between still heals: its
    // `LayoutChanged` (same or newer revision) is applied again on the client.
    let layouts: Vec<_> = crate::servers::categories::all_layouts(db)
        .await?
        .into_iter()
        .filter(|l| mine.contains(&l.server_id))
        .collect();
    let mut server_members = all_server_members(db).await?;
    // the people who've blocked me show emptied (#508), as in `people`
    let blockers = crate::blocks::blocked_by(db, me).await?;
    let mut channels = vec![];
    let mut members = vec![];
    for srv in &servers {
        channels.extend(server_channels.remove(&srv.id).unwrap_or_default());
        let mut list = server_members.remove(&srv.id).unwrap_or_default();
        crate::blocks::empty_members(&mut list, &blockers);
        members.push(ServerMembers {
            server_id: srv.id,
            members: list,
        });
    }
    let mut conversation_members = crate::dms::routes::members_of_my_conversations(db, me).await?;
    let mut dm_members = vec![];
    for dm in dms_of(db, me).await? {
        dm_members.push(DmMembers {
            channel_id: dm.id,
            user_ids: conversation_members.remove(&dm.id).unwrap_or_default(),
        });
        channels.push(dm);
    }
    // Same rule as `channel_for`: the channels of the servers `me` is in, and the DMs/groups they're in, which is
    // exactly the channel list above.
    let visible: HashSet<ChannelId> = channels.iter().map(|c| c.id).collect();
    let mut voice = vec![];
    for (channel_id, members) in voice_state.rooms() {
        // Same rule as everything else: private rooms only for their members.
        if visible.contains(&channel_id) {
            voice.push(VoiceRoom {
                channel_id,
                members: members
                    .into_iter()
                    .map(|(user_id, flags)| VoiceMember { user_id, flags })
                    .collect(),
            });
        }
    }
    let mut live = vec![];
    for stream in streams.all() {
        // Same visibility rule as voice rooms.
        if visible.contains(&stream.channel_id) {
            live.push(stream);
        }
    }
    // Your inbox count (#306); this connection's inbox events follow from it (#327).
    let inbox_unread = crate::inbox::ready(db, hub, me, conn).await?;
    // Calls in your own conversations only (#50), and the rings that are yours.
    let (calls, ringing) = voice_state.calls.for_ready(me, &visible).await;
    Ok(Ready {
        calls,
        ringing,
        me: load_user(db, me).await?,
        servers,
        channels,
        members,
        dm_members,
        voice,
        people: people(db, hub, me, conn).await?,
        read_states: crate::reads::states_for(db, me).await?,
        mutes: crate::dms::routes::mutes_of(db, me).await?,
        notify_levels: crate::dms::routes::levels_of(db, me).await?,
        hidden: crate::dms::routes::hidden_of(db, me).await?,
        latest: crate::reads::latest_for(db, me).await?,
        streams: live,
        custom_emoji: only_mine(crate::emoji::for_ready(db).await?, &mine, |e| e.server_id),
        frequent_emoji: crate::emoji::frequent(db, me, crate::emoji::FREQUENT).await?,
        qoty: only_mine(crate::qoty::for_ready(db).await?, &mine, |q| q.server_id),
        speaker_links: only_mine(crate::quotes::links::for_ready(db).await?, &mine, |l| {
            l.server_id
        }),
        thread_seen: crate::reads::thread_seen_for(db, me).await?,
        games: only_mine(crate::clips::games::for_ready(db).await?, &mine, |g| {
            g.server_id
        }),
        clip_views: crate::clips::views_for_ready(db, me).await?,
        private_nicknames: crate::profiles::private::of_owner(db, me).await?,
        sounds: only_mine(crate::sounds::for_ready(db).await?, &mine, |x| x.server_id),
        sound_favourites: crate::sounds::favourites(db, me).await?,
        frequent_sounds: crate::sounds::frequent(db, me, crate::sounds::FREQUENT).await?,
        server_voice: only_mine(crate::voice::moderation::for_ready(db).await?, &mine, |m| {
            m.server_id
        }),
        status: crate::presence::load_subject(db, me)
            .await?
            .map(|x| x.own(&now()))
            .unwrap_or_default(),
        my_custom_status: crate::presence::custom::mine(db, me, &now()).await?,
        appear_offline_to: crate::presence::hidden_list(db, me).await?,
        live_notify: crate::streams::notify::list(db, me).await?,
        server_order: crate::servers::order::of(db, me).await?,
        plan_reminders: Some(crate::plans::routes::reminders_on(db, me).await?),
        scheduled: crate::scheduled::list_for(db, me).await?,
        reminders: crate::reminders::list_for(db, me).await?,
        bookmarks: crate::bookmarks::list_for(db, me).await?,
        dm_layout: crate::dms::layout::of(db, me).await?,
        person_dnd: crate::person_dnd::list(db, me).await?,
        activity_hidden: crate::activity_hidden::list(db, me).await?,
        server_statuses: crate::server_status::list(db, me).await?,
        blocks: crate::blocks::list(db, me).await?,
        inbox_filters: crate::inbox::filters::list_for(db, me).await?,
        channel_orders: crate::servers::personal_order::list_for(db, me).await?,
        layouts,
        server_now: Some(now()),
        stage_shares: voice_state.stage.visible(&visible),
        watch_parties: voice_state.watch.visible(&visible),
        inbox_unread: Some(inbox_unread),
    })
}

/// The items of `all` that belong to one of the servers in `mine` (#80).
fn only_mine<T>(
    all: Vec<T>,
    mine: &HashSet<pulse_protocol::ids::ServerId>,
    server_of: impl Fn(&T) -> pulse_protocol::ids::ServerId,
) -> Vec<T> {
    all.into_iter()
        .filter(|x| mine.contains(&server_of(x)))
        .collect()
}

async fn run(mut socket: WebSocket, s: AppState, ip_key: String, app_version: Option<String>) {
    let (me, token_hash, client_version, zstd) = match authenticate(&mut socket, &s).await {
        Auth::Ok(u, h, v, z) => {
            s.limits.gateway_ip.refund(&ip_key);
            (u, h, v, z)
        }
        Auth::Denied => return close(socket, CLOSE_UNAUTHORIZED, "unauthorized").await,
        Auth::Outdated(me) => {
            // No refund: an old app that keeps reconnecting stays throttled. Its connect is noted, so `versions`
            // shows who is still on an old app during a rollout.
            tracing::info!(user = %me, version = ?app_version, "gateway: an outdated app; asking it to update");
            let db = s.db.clone();
            tokio::spawn(async move {
                crate::app_versions::record_connect(&db, me, app_version.as_deref()).await
            });
            return close(socket, CLOSE_UPDATE_REQUIRED, "update required").await;
        }
        Auth::Internal => {
            s.limits.gateway_ip.refund(&ip_key); // our fault, not the client's
            return close(socket, 1011, "internal error").await;
        }
    };
    // Register before building Ready so no event between the snapshot and the stream is lost.
    // Over the per-user cap: refuse this one, never kick an existing connection.
    let Some(reg) = s.hub.try_register_as(
        me,
        token_hash.clone(),
        s.limits.gateway_per_user,
        client_version,
    ) else {
        return close(socket, CLOSE_TOO_MANY_CONNECTIONS, "too many connections").await;
    };
    let (conn, mut rx, mut kick) = (reg.id, reg.rx, reg.kick);
    let since = now(); // in the hub from here: see `disconnected`
    // A logout / logout-others may have landed between authenticate and try_register: its kick
    // ran before this socket was in the hub. Every revoke commits the DELETE and only then
    // kicks, so after registering either this re-check sees the row gone, or the kick (which
    // now finds this conn) fires and the loop below closes the socket with 4001.
    match session::exists(&s.db, &token_hash).await {
        Ok(true) => {
            // off the path to Ready: a reconnect wave after a restart shouldn't queue behind these writes
            let db = s.db.clone();
            tokio::spawn(async move {
                crate::app_versions::record_connect(&db, me, app_version.as_deref()).await
            });
        }
        Ok(false) => {
            disconnected(&s, conn, me, &since).await;
            return close(socket, CLOSE_UNAUTHORIZED, "unauthorized").await;
        }
        Err(e) => {
            tracing::error!(error = ?e, "session re-check failed");
            disconnected(&s, conn, me, &since).await;
            return close(socket, 1011, "internal error").await;
        }
    }
    let started = std::time::Instant::now();
    let ready = match ready_for(&s.db, &s.voice, &s.streams, &s.hub, me, Some(conn)).await {
        Ok(r) => r,
        Err(e) => {
            tracing::error!(error = ?e, "build_ready failed");
            disconnected(&s, conn, me, &since).await;
            return;
        }
    };
    let build_ms = started.elapsed().as_millis();
    let Some(frame) = ready_frame(ready, zstd) else {
        tracing::error!("Ready did not serialize");
        disconnected(&s, conn, me, &since).await;
        return;
    };
    // One line per Ready (#575 step 0): how big it is and how long it took, to decide whether resume is worth
    // building. Sizes and times only: nothing about who it was for.
    tracing::info!(
        json_bytes = frame.json_bytes,
        zstd_bytes = ?frame.zstd_bytes,
        build_ms,
        client_version,
        "gateway: ready"
    );
    if !send_ws(&mut socket, frame.msg).await {
        disconnected(&s, conn, me, &since).await;
        return;
    }
    s.hub.sync_presence(&s.db, me).await;

    // Only inbound frames prove the client is alive; outbound traffic must not extend the deadline.
    let mut deadline = tokio::time::Instant::now() + s.cfg.heartbeat_timeout;
    // VoiceState publishes held back by the limit: the flags are stored at once, and one
    // trailing publish of the latest ones goes out when the bucket next allows it.
    let mut voice_pending = false;
    let mut voice_retry = tokio::time::Instant::now();
    let voice_wait = voice_retry_wait(s.cfg.limits.voice_state_user);
    // "Listening to" updates held back by the limit (#275): the latest waits for the bucket, so it always lands.
    let mut listening_pending: Option<ClientFrame> = None;
    let mut listening_retry = tokio::time::Instant::now();
    let listening_wait = voice_retry_wait(s.cfg.limits.listening_user);
    // "Playing" updates held back by the limit (#380), the same way.
    let mut playing_pending: Option<Option<pulse_protocol::rest::PlayingUpdate>> = None;
    let mut playing_retry = tokio::time::Instant::now();
    let playing_wait = voice_retry_wait(s.cfg.limits.playing_user);
    // An Idle change held back by the limit (#53): the flag is set at once, and one announcement of how they look
    // then goes out when the bucket next allows it.
    let mut idle_pending = false;
    let mut idle_retry = tokio::time::Instant::now();
    let idle_wait = voice_retry_wait(s.cfg.limits.idle_user);
    loop {
        tokio::select! {
            // A kick closes the queue too; check it first so the client gets the close code.
            biased;
            code = &mut kick => {
                disconnected(&s, conn, me, &since).await;
                let reason = match code { Ok(CLOSE_TOO_SLOW) => "too slow", Ok(1012) => "server restarting", _ => "session ended" };
                return close(socket, code.unwrap_or(CLOSE_UNAUTHORIZED), reason).await;
            }
            out = rx.recv() => {
                let Some(frame) = out else { break };
                if !send(&mut socket, &frame).await { break }
            }
            _ = tokio::time::sleep_until(deadline) => {
                disconnected(&s, conn, me, &since).await;
                return close(socket, CLOSE_TIMEOUT, "heartbeat timeout").await;
            }
            _ = tokio::time::sleep_until(voice_retry), if voice_pending => {
                match s.voice.room_flags(me) {
                    Some((channel_id, flags)) => {
                        if s.limits.voice_state_user.hit(&me.to_string()) {
                            voice_pending = false;
                            s.hub.publish(&s.db, Event::VoiceStateChanged { channel_id, user_id: me, flags }).await;
                        } else {
                            voice_retry = tokio::time::Instant::now() + voice_wait;
                        }
                    }
                    None => voice_pending = false, // left voice; the leave event says it all
                }
            }
            _ = tokio::time::sleep_until(listening_retry), if listening_pending.is_some() => {
                if s.limits.listening_user.hit(&me.to_string()) {
                    if let Some(ClientFrame::Listening { listening, show }) = listening_pending.take() {
                        crate::activity::received(&s, conn, me, listening, show);
                    }
                } else {
                    listening_retry = tokio::time::Instant::now() + listening_wait;
                }
            }
            _ = tokio::time::sleep_until(playing_retry), if playing_pending.is_some() => {
                if s.limits.playing_user.hit(&me.to_string()) {
                    if let Some(playing) = playing_pending.take() {
                        crate::activity::playing_received(&s, conn, me, playing);
                    }
                } else {
                    playing_retry = tokio::time::Instant::now() + playing_wait;
                }
            }
            _ = tokio::time::sleep_until(idle_retry), if idle_pending => {
                if s.limits.idle_user.hit(&me.to_string()) {
                    idle_pending = false;
                    s.hub.sync_presence(&s.db, me).await;
                } else {
                    idle_retry = tokio::time::Instant::now() + idle_wait;
                }
            }
            inc = socket.recv() => {
                let msg = match inc {
                    None | Some(Err(_)) => break,
                    Some(Ok(m)) => m,
                };
                deadline = tokio::time::Instant::now() + s.cfg.heartbeat_timeout;
                let Ws::Text(text) = msg else {
                    if matches!(msg, Ws::Close(_)) { break }
                    continue;
                };
                match serde_json::from_str::<ClientFrame>(&text) {
                    Ok(ClientFrame::Heartbeat) => {
                        if !send(&mut socket, &ServerFrame::HeartbeatAck).await { break }
                    }
                    Ok(ClientFrame::Typing { channel_id }) => {
                        // Over the limit or into a channel you cannot see: silently ignored.
                        if s.limits.typing_user.hit(&me.to_string())
                            && channel_for(&s.db, me, channel_id).await.is_ok()
                        {
                            s.hub.publish(&s.db, Event::Typing { channel_id, user_id: me }).await;
                        }
                    }
                    Ok(ClientFrame::VoiceState { flags }) => {
                        // Always stored; only a change made while in a room is published. Over the
                        // limit, the publish waits for the trailing one above.
                        if let Some(channel_id) = s.voice.set_flags(me, flags) {
                            if s.limits.voice_state_user.hit(&me.to_string()) {
                                voice_pending = false;
                                s.hub.publish(&s.db, Event::VoiceStateChanged { channel_id, user_id: me, flags }).await;
                            } else if !voice_pending {
                                voice_pending = true;
                                voice_retry = tokio::time::Instant::now() + voice_wait;
                            }
                        }
                    }
                    Ok(ClientFrame::Listening { listening, show }) => {
                        // a newer one replaces one held back; over the limit, it waits for the retry above
                        if listening_pending.is_none() && s.limits.listening_user.hit(&me.to_string()) {
                            crate::activity::received(&s, conn, me, listening, show);
                        } else {
                            if listening_pending.is_none() {
                                listening_retry = tokio::time::Instant::now() + listening_wait;
                            }
                            listening_pending = Some(ClientFrame::Listening { listening, show });
                        }
                    }
                    Ok(ClientFrame::Playing { playing }) => {
                        // a newer one replaces one held back; over the limit, it waits for the retry above
                        if playing_pending.is_none() && s.limits.playing_user.hit(&me.to_string()) {
                            crate::activity::playing_received(&s, conn, me, playing);
                        } else {
                            if playing_pending.is_none() {
                                playing_retry = tokio::time::Instant::now() + playing_wait;
                            }
                            playing_pending = Some(playing);
                        }
                    }
                    Ok(ClientFrame::Idle { idle }) => {
                        // a change while one is held back rides on that one's announcement
                        if s.hub.set_idle(conn, me, idle) && !idle_pending {
                            if s.limits.idle_user.hit(&me.to_string()) {
                                s.hub.sync_presence(&s.db, me).await;
                            } else {
                                idle_pending = true;
                                idle_retry = tokio::time::Instant::now() + idle_wait;
                            }
                        }
                    }
                    Ok(ClientFrame::Hello { .. }) | Err(_) => {}
                }
            }
        }
    }
    disconnected(&s, conn, me, &since).await;
}

/// How long a held-back VoiceState publish waits before trying the bucket again: about one
/// token's refill, kept between 50 ms and 5 s.
fn voice_retry_wait(rate: crate::limits::Rate) -> std::time::Duration {
    std::time::Duration::from_secs_f64((1.0 / rate.refill_per_sec).clamp(0.05, 5.0))
}
