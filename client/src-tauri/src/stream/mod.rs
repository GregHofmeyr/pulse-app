//! Screen share, client side: REST calls wrapped as Tauri commands, and small window helpers.

pub mod audio;
pub mod ghost_out;
pub mod loopback;
pub mod plan;
pub mod procs;
pub mod summer;

use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use pulse_protocol::ids::{ChannelId, UserId};
use pulse_protocol::rest::{StreamInfo, StreamRole, StreamSettings, VoiceTokenResponse};
use tauri::{AppHandle, LogicalSize, Manager, State};

use crate::api::{Api, ApiError};
use crate::commands::Core;
use crate::voice::VoiceManager;
use audio::{StreamAudio, StreamAudioError};

/// The picker needs room for its thumbnails: the window grows to at least this while it is open.
const PICKER_MIN_HEIGHT: f64 = 640.0;
/// One log line is capped here, so a runaway caller can't flood the file.
const LOG_LINE_MAX: usize = 4096;
/// The stream ticket can be asked for just before LiveKit's join webhook reaches the server,
/// which answers 403 until it has. Retries after the first try, and the pause between them.
const TICKET_RETRIES: usize = 3;
const TICKET_RETRY_EVERY: Duration = Duration::from_millis(500);

/// Re-announcing a live stream after a server restart (the next `Ready` lacks it): the server
/// may not know we are in voice yet (403) or still be finding its feet (5xx, 429). Retries
/// after the first try, and the pause between them.
const REANNOUNCE_RETRIES: usize = 3;
const REANNOUNCE_RETRY_EVERY: Duration = Duration::from_millis(1500);

/// `call`, tried again up to `retries` times, `every` apart, while it fails with an error
/// `retry_on` accepts.
async fn retrying<T, Fut>(
    retries: usize,
    every: Duration,
    retry_on: fn(&ApiError) -> bool,
    mut call: impl FnMut() -> Fut,
) -> Result<T, ApiError>
where
    Fut: Future<Output = Result<T, ApiError>>,
{
    let mut tried = 0;
    loop {
        match call().await {
            Err(e) if tried < retries && retry_on(&e) => {
                tried += 1;
                tokio::time::sleep(every).await;
            }
            r => return r,
        }
    }
}

/// A stream ticket (`ghost`: an anonymous one, from outside the voice channel), retrying a 403
/// a few times (see `TICKET_RETRIES`) before giving up. A ghost's 403 can be a leave from that
/// call still landing.
pub async fn ticket_with_retry(
    api: &Api,
    token: &str,
    channel: ChannelId,
    role: StreamRole,
    ghost: bool,
) -> Result<VoiceTokenResponse, ApiError> {
    retrying(
        TICKET_RETRIES,
        TICKET_RETRY_EVERY,
        |e| matches!(e, ApiError::Forbidden(_)),
        || api.stream_ticket(token, channel, role, ghost),
    )
    .await
}

/// Announces a stream we are still sending (see `REANNOUNCE_RETRIES`). Going live twice is
/// harmless: the server treats it as an update.
pub async fn reannounce_with_retry(
    api: &Api,
    token: &str,
    channel: ChannelId,
    settings: StreamSettings,
) -> Result<StreamInfo, ApiError> {
    retrying(
        REANNOUNCE_RETRIES,
        REANNOUNCE_RETRY_EVERY,
        |e| {
            matches!(
                e,
                ApiError::Forbidden(_) | ApiError::Server(_) | ApiError::RateLimited
            )
        },
        || api.go_live(token, channel, settings.clone()),
    )
    .await
}

/// The page's JSON line as one log line (it can carry a window title: no forged lines).
fn share_line(line: &str) -> String {
    crate::logging::one_line(line, LOG_LINE_MAX)
}

/// The window's size from before the picker grew it (logical px), while the picker is open.
#[derive(Default)]
pub struct PickerMemory(Mutex<Option<LogicalSize<f64>>>);

#[tauri::command]
pub async fn stream_ticket(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    role: StreamRole,
    ghost: Option<bool>,
) -> Result<VoiceTokenResponse, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        ticket_with_retry(&api, &token, channel_id, role, ghost.unwrap_or(false)).await,
    )
}

#[tauri::command]
pub async fn stream_go_live(
    app: AppHandle,
    core: State<'_, Core>,
    audio: State<'_, StreamAudio>,
    channel_id: ChannelId,
    settings: StreamSettings,
) -> Result<StreamInfo, ApiError> {
    let (api, token) = core.current()?;
    let r = core.check(&app, api.go_live(&token, channel_id, settings).await);
    if r.is_ok() {
        audio.set_live(Some(channel_id));
    }
    r
}

/// After a server restart: announce our stream again, retrying while the server catches up.
#[tauri::command]
pub async fn stream_reannounce(
    app: AppHandle,
    core: State<'_, Core>,
    audio: State<'_, StreamAudio>,
    channel_id: ChannelId,
    settings: StreamSettings,
) -> Result<StreamInfo, ApiError> {
    let (api, token) = core.current()?;
    let r = core.check(
        &app,
        reannounce_with_retry(&api, &token, channel_id, settings).await,
    );
    if r.is_ok() {
        audio.set_live(Some(channel_id));
    }
    r
}

#[tauri::command]
pub async fn stream_stop(
    app: AppHandle,
    core: State<'_, Core>,
    audio: State<'_, StreamAudio>,
    channel_id: ChannelId,
) -> Result<(), ApiError> {
    // stopped whatever the server says: the share is over on this machine
    audio.set_live(None);
    let (api, token) = core.current()?;
    core.check(&app, api.stop_live(&token, channel_id).await)
}

#[tauri::command]
pub async fn stream_watch(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    streamer: UserId,
    ghost: Option<bool>,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.watch_stream(&token, channel_id, streamer, ghost.unwrap_or(false))
            .await,
    )
}

#[tauri::command]
pub async fn stream_unwatch(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    streamer: UserId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.unwatch_stream(&token, channel_id, streamer).await)
}

/// `image_base64` is the plain base64 of the frame's WebP (or JPEG/PNG) bytes (no `data:` prefix).
#[tauri::command]
pub async fn stream_preview_put(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    image_base64: String,
) -> Result<(), ApiError> {
    let image = base64::engine::general_purpose::STANDARD
        .decode(image_base64.trim())
        .map_err(|_| ApiError::Rejected("preview isn't valid base64".into()))?;
    let (api, token) = core.current()?;
    core.check(&app, api.put_preview(&token, channel_id, image).await)
}

/// The preview as a `data:image/webp;base64,...` URL, or `None` when there isn't one.
#[tauri::command]
pub async fn stream_preview_get(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    user_id: UserId,
) -> Result<Option<String>, ApiError> {
    let (api, token) = core.current()?;
    let bytes = core.check(&app, api.get_preview(&token, channel_id, user_id).await)?;
    Ok(bytes.map(|b| {
        format!(
            "data:image/webp;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(b)
        )
    }))
}

static SHARE_BUDGET: std::sync::Mutex<Option<crate::logging::LineBudget>> =
    std::sync::Mutex::new(None);

/// Up to 60 at once, then 10 a second: well above the 5 s stats and the events between them.
#[tauri::command]
pub fn stream_log(line: String) {
    crate::logging::log_budgeted(
        &SHARE_BUDGET,
        60,
        10.0,
        || tracing::info!(target: "share", "share: {}", share_line(&line)),
        |n| tracing::warn!(target: "share", "share: {n} lines dropped (too many)"),
    );
}

/// While the picker is open the window is at least `PICKER_MIN_HEIGHT` tall; closing restores the
/// size it had. Done here so the page needs no window-resize capability.
#[tauri::command]
pub fn stream_picker_window(
    app: AppHandle,
    memory: State<'_, PickerMemory>,
    open: bool,
) -> Result<(), String> {
    let win = app.get_webview_window("main").ok_or("no main window")?;
    let mut saved = memory.0.lock().unwrap();
    if open {
        let scale = win.scale_factor().map_err(|e| e.to_string())?;
        let size: LogicalSize<f64> = win
            .inner_size()
            .map_err(|e| e.to_string())?
            .to_logical(scale);
        // Opening twice must not overwrite the remembered size with the grown one.
        saved.get_or_insert(size);
        if size.height < PICKER_MIN_HEIGHT {
            win.set_size(LogicalSize::new(size.width, PICKER_MIN_HEIGHT))
                .map_err(|e| e.to_string())?;
        }
    } else if let Some(size) = saved.take() {
        win.set_size(size).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Where watched stream audio plays, looked up whenever it needs it: the voice call's mixer, or
/// with no call (a ghost) speakers of its own, which close once a call's mixer takes over.
fn app_mixer(app: &AppHandle) -> audio::MixerSource {
    let app = app.clone();
    std::sync::Arc::new(move || {
        let app = app.clone();
        Box::pin(async move {
            if let Some(m) = app.state::<VoiceManager>().mixer_input().await {
                app.state::<ghost_out::GhostOutput>().close();
                return Some(m);
            }
            // opening a device blocks: off the async workers
            let app2 = app.clone();
            let own =
                tokio::task::spawn_blocking(move || app2.state::<ghost_out::GhostOutput>().mixer())
                    .await
                    .ok()
                    .flatten();
            // the volume mixer's Calls × Streams level, as a call's mixer has it
            if let Some((m, _)) = &own {
                app.state::<VoiceManager>().apply_call_mix(m);
            }
            own
        })
    })
}

/// Nothing is watched outside a call any more: its speakers close.
async fn close_own_speakers_if_idle(app: &AppHandle, audio: &StreamAudio) {
    let (ghost, watching) = audio.ghost_watching().await;
    if !(ghost && watching) {
        app.state::<ghost_out::GhostOutput>().close();
    }
}

/// Connects `#a` to the stream room (if it isn't) and publishes stream audio: `sound` from
/// `window`'s app (`None`: a screen share, everything but Pulse); `muted` from the first frame.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn stream_audio_start(
    app: AppHandle,
    core: State<'_, Core>,
    audio: State<'_, StreamAudio>,
    channel_id: ChannelId,
    window: Option<audio::WindowRef>,
    sound: plan::Sound,
    muted: bool,
) -> Result<(), StreamAudioError> {
    let (api, token) = core.current()?;
    let r = audio
        .ensure_connected(&api, &token, channel_id, false, app_mixer(&app))
        .await;
    audio_check(&app, &core, r)?;
    Ok(audio.start_publishing(window, sound, muted).await?)
}

/// While choosing: can the picked window's app be told apart, and is it playing now.
#[tauri::command]
pub async fn stream_audio_probe(window: audio::WindowRef) -> Result<audio::Probe, String> {
    tokio::task::spawn_blocking(move || audio::probe(&window))
        .await
        .map_err(|e| e.to_string())
}

/// Switches the live stream's sound source, without republishing.
#[tauri::command]
pub async fn stream_audio_sound(
    audio: State<'_, StreamAudio>,
    sound: plan::Sound,
) -> Result<(), String> {
    audio.set_sound(sound).await;
    Ok(())
}

/// The live stream's sound source and whether it has been heard (`None`: not publishing).
#[tauri::command]
pub async fn stream_audio_status(
    audio: State<'_, StreamAudio>,
) -> Result<Option<audio::SoundStatus>, String> {
    Ok(audio.sound_status().await)
}

/// A dead login (401) while `#a` connects logs out, as it does for every other command.
fn audio_check(
    app: &AppHandle,
    core: &Core,
    r: Result<(), StreamAudioError>,
) -> Result<(), StreamAudioError> {
    if let Err(StreamAudioError::Api(ApiError::Unauthorized)) = &r {
        let _ = core.check::<()>(app, Err(ApiError::Unauthorized));
    }
    r
}

#[tauri::command]
pub async fn stream_audio_stop(audio: State<'_, StreamAudio>) -> Result<(), String> {
    audio.stop_publishing().await;
    Ok(())
}

/// Voice moved to `keep` (`None`: left voice): `#a` goes unless it is in that channel. Covers
/// voice ending without `leave_voice` (rejoin given up, a failed join).
#[tauri::command]
pub async fn stream_audio_leave(
    app: AppHandle,
    audio: State<'_, StreamAudio>,
    keep: Option<ChannelId>,
) -> Result<(), String> {
    audio.leave_unless_in(keep).await;
    close_own_speakers_if_idle(&app, &audio).await;
    Ok(())
}

#[tauri::command]
pub async fn stream_audio_mute(audio: State<'_, StreamAudio>, muted: bool) -> Result<(), String> {
    audio.set_muted(muted).await;
    Ok(())
}

/// Starts (`on`) or stops playing `streamer`'s stream audio; `ghost` when watching from outside
/// the voice channel (then `output`, the chosen speakers, is where it plays).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn stream_audio_watch(
    app: AppHandle,
    core: State<'_, Core>,
    audio: State<'_, StreamAudio>,
    channel_id: ChannelId,
    streamer: UserId,
    on: bool,
    ghost: Option<bool>,
    output: Option<String>,
) -> Result<(), StreamAudioError> {
    let ghost = ghost.unwrap_or(false);
    if on {
        if ghost {
            app.state::<ghost_out::GhostOutput>().set_device(output);
        }
        let (api, token) = core.current()?;
        let r = audio
            .ensure_connected(&api, &token, channel_id, ghost, app_mixer(&app))
            .await;
        audio_check(&app, &core, r)?;
    } else if audio.connected_channel().await != Some(channel_id) {
        return Ok(()); // nothing playing there
    }
    let r = audio.watch(streamer, on).await;
    if !on {
        close_own_speakers_if_idle(&app, &audio).await;
    }
    Ok(r?)
}

#[tauri::command]
pub async fn set_stream_volume(
    voice: State<'_, VoiceManager>,
    audio: State<'_, StreamAudio>,
    user_id: UserId,
    pct: u16,
) -> Result<(), String> {
    let mixer = voice.mixer_input().await;
    audio.set_volume(mixer.as_ref().map(|(m, _)| &**m), &user_id.to_string(), pct);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_share_line_is_one_line() {
        // the page's JSON can carry anything (a window title): it must not forge a log line
        assert_eq!(
            share_line("{\"label\":\"a\\n\"}\n2026 INFO pulse_session: pulse-session-start"),
            "{\"label\":\"a\\n\"} 2026 INFO pulse_session: pulse-session-start"
        );
        assert_eq!(share_line(&"é".repeat(3000)).len(), LOG_LINE_MAX);
    }
}
