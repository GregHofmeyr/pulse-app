//! The `#a` connection to the stream room (`<channel>~s`, identity `<uid>#a`): publishes this
//! machine's stream audio and plays the stream audio of whoever we watch through the voice mixer.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use futures::StreamExt;
use futures::future::BoxFuture;
use livekit::options::TrackPublishOptions;
use livekit::prelude::*;
use livekit::webrtc::audio_frame::AudioFrame;
use livekit::webrtc::audio_source::native::NativeAudioSource;
use livekit::webrtc::audio_source::{AudioSourceOptions, RtcAudioSource};
use livekit::webrtc::audio_stream::native::NativeAudioStream;
use pulse_protocol::ids::{ChannelId, UserId};
use pulse_protocol::rest::StreamRole;
use serde_json::json;
use tokio::task::JoinHandle;

use super::loopback::Engine;
use super::plan::{
    Capture, PlanInput, Proc, Sound, Source, Tier, capture_plan, level_percent, playing_pids,
};
use super::procs;
use crate::api::{Api, ApiError};
use crate::voice::deafened;
use crate::voice::devices::INTERNAL_RATE;
use crate::voice::mixer::{MixerInput, SourceKind, percent_to_gain};

/// Published stream audio: 48 kHz stereo. A 100 ms queue, unlike the mic's 0: WASAPI hands
/// over bursts.
const OUT_RATE: u32 = 48_000;
const OUT_CHANNELS: u32 = 2;
const OUT_QUEUE_MS: u32 = 100;
/// How often the capture plan is recomputed (audio processes come and go).
const RESCAN_EVERY: Duration = Duration::from_secs(2);
/// How often the `audio_out` / `audio_in` lines are written.
const LOG_EVERY: Duration = Duration::from_secs(5);
/// How long connecting `#a` may take.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long closing `#a`, or unpublishing the stream-sound track (#360), may take before we go on
/// anyway: a stuck one holds the state lock, so every stream-sound command would wait on it (as
/// voice's `CLOSE_TIMEOUT`).
const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);
/// How often a receive task with no current mixer asks for one again.
const REBIND_EVERY: Duration = Duration::from_secs(1);
/// How long an unwatched stream stays subscribed (just not played) before we unsubscribe (#776).
/// The SDK forgets a track the moment it asks to unsubscribe, and LiveKit nets out an unsubscribe
/// and a subscribe that arrive close together (it keeps sending on the old track and hands over
/// no new one), so a quick rewatch has to find the track still there.
pub const UNWATCH_LINGER: Duration = Duration::from_secs(3);
/// How long after a watch its track should have arrived; if not, we unsubscribe, wait
/// [`RESUBSCRIBE_GAP`] and subscribe again, up to [`RESUBSCRIBE_TRIES`] times (#776): a rewatch
/// just after the lingering unsubscribe went out can still be netted out, or reach LiveKit
/// first (the SDK sends each request from a task of its own).
const SUBSCRIBE_CHECK: Duration = Duration::from_secs(2);
const RESUBSCRIBE_GAP: Duration = Duration::from_secs(1);
const RESUBSCRIBE_TRIES: usize = 3;

/// The live call's mixer input and its generation (`VoiceManager::mixer_input`), asked for
/// whenever a received track needs one.
pub type MixerSource =
    Arc<dyn Fn() -> BoxFuture<'static, Option<(Arc<MixerInput>, u64)>> + Send + Sync>;

fn log(v: serde_json::Value) {
    tracing::info!(target: "share", "share: {}", v);
}

/// The person behind a stream-room identity: `"<uid>#a"` → `"<uid>"`.
fn owner_of(identity: &str) -> &str {
    identity.split('#').next().unwrap_or_default()
}

/// A stream's volume: only the `Stream` kind, so it never changes how loud their voice is.
fn set_stream_volume(mixer: &MixerInput, user_id: &str, pct: u16) {
    mixer.set_gain(user_id, SourceKind::Stream, percent_to_gain(pct));
}

/// Why `#a` couldn't connect. The server's own answers stay `Api`, so a dead login (401) can
/// log out like it does for every other command. Serialized as its message, like theirs.
#[derive(Debug, thiserror::Error)]
pub enum StreamAudioError {
    #[error(transparent)]
    Api(#[from] ApiError),
    #[error("{0}")]
    Other(String),
}

impl From<String> for StreamAudioError {
    fn from(e: String) -> Self {
        Self::Other(e)
    }
}

impl serde::Serialize for StreamAudioError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

/// Told the channel whose `#a` connection LiveKit closed under us (never when we leave).
pub type OnClosed = Arc<dyn Fn(ChannelId) + Send + Sync>;

/// The `#a` connection. Every operation takes `state`, so two quick clicks can't both publish
/// (the first one's capture would be orphaned); connecting takes `connecting` instead for the
/// whole connect, and `state` only around it, so a slow connect (ticket retries, LiveKit) never
/// holds up stopping, muting or leaving.
#[derive(Default)]
pub struct StreamAudio {
    /// In an `Arc` so the room's event task can tear down a connection LiveKit closed.
    state: Arc<tokio::sync::Mutex<State>>,
    /// One connect at a time: two quick clicks can't both connect.
    connecting: tokio::sync::Mutex<()>,
    /// Stream volume per person (percent), kept with no connection so a slider set early applies.
    volumes: Arc<Mutex<HashMap<String, u16>>>,
    on_closed: Option<OnClosed>,
    /// The channel our share is live in, sound or not (`set_live`).
    live: Mutex<Option<ChannelId>>,
    /// Whether the call plays out (`VoiceManager::playout`): deafened, watched stream audio is
    /// paused at the SFU (#761). `None` (tests): it always plays.
    playout: Mutex<Option<tokio::sync::watch::Receiver<bool>>>,
}

#[derive(Default)]
struct State {
    conn: Option<Conn>,
    publishing: Option<Publishing>,
    /// Numbers connections, so a late "room closed" can't tear down a newer one.
    next_conn_id: u64,
    /// Moved on by every leave: a connect that finishes after one isn't wanted any more.
    epoch: u64,
    /// The channel a connect in flight is for.
    pending: Option<ChannelId>,
}

struct Conn {
    id: u64,
    channel: ChannelId,
    /// Connected as a ghost (`g_<id>#a`, subscribe only), from outside the voice channel.
    ghost: bool,
    room: Room,
    watch: Arc<Watch>,
    events: JoinHandle<()>,
}

/// Stream audio's bitrate cap (#598): 128 kbps, stereo Opus' usual level for music and game audio.
/// The SDK's own default is 48 kbps, thin for stereo (#587 keeps this track stereo). Audio has one
/// encoding for every viewer, so a viewer's Data saver (a smaller video layer) can't lower it; next
/// to that layer (500 kbps at the least) and with RED off it's a small part of what a viewer gets.
pub const STREAM_AUDIO_BPS: u64 = 128_000;

/// How stream audio is sent: stereo (its 2-channel source) at [`STREAM_AUDIO_BPS`], no DTX (game
/// audio is rarely silent), no RED (it would double the 128 kbps for every viewer; a lost
/// stream-audio packet matters less than a lost word). Also used by tests/voice_bitrate_it.rs.
pub fn stream_audio_publish_options() -> TrackPublishOptions {
    TrackPublishOptions {
        source: TrackSource::ScreenshareAudio,
        audio_encoding: Some(livekit::options::AudioEncoding {
            max_bitrate: STREAM_AUDIO_BPS,
        }),
        dtx: false,
        red: false,
        ..Default::default()
    }
}

/// Who we watch and what we receive from them, shared with the room's event task.
struct Watch {
    /// The streamers' uids.
    streamers: Mutex<HashSet<String>>,
    /// Subscribed stream-audio tracks by SID.
    subs: Mutex<HashMap<String, Sub>>,
    /// Numbers each streamer's watch and unwatch changes, so a linger or a check for an older
    /// one does nothing.
    changes: Mutex<HashMap<String, u64>>,
    /// The connection's playout (see `run_events`): a rewatch while deafened stays paused.
    playout: Option<tokio::sync::watch::Receiver<bool>>,
    mixer: MixerSource,
    volumes: Arc<Mutex<HashMap<String, u16>>>,
}

struct Publishing {
    track: LocalAudioTrack,
    sid: TrackSid,
    capturing: Capturing<Engine>,
    /// What the sharer chose and where it stands (`None` for the raw test track).
    sound: Option<SoundState>,
}

/// Counts for the `audio_out` line.
#[derive(Default)]
struct OutCounts {
    captures: AtomicUsize,
    chunks: AtomicU64,
    silent: AtomicU64,
    /// Chunks with sound in them since the source last changed (the "no sound yet" note).
    audible: AtomicU64,
}

/// A window share's identity from the page: the capture source's window handle, when the
/// webview gave one, and the title it showed.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowRef {
    pub hwnd: Option<u64>,
    pub title: String,
}

/// What is being shared, resolved once when sharing starts.
#[derive(Clone, Debug, Default)]
struct Target {
    window: bool,
    /// The window's owners; empty when nobody could be identified (or a screen share).
    owners: Vec<u32>,
    /// The app's name for the controls ("Firefox").
    app: Option<String>,
}

impl Target {
    fn source(&self) -> Source {
        if self.window {
            Source::Window(self.owners.clone())
        } else {
            Source::Screen
        }
    }
}

/// Before going live: can the window's app be told apart, and is it playing now.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    pub identified: bool,
    pub app: Option<String>,
    pub playing: bool,
    /// The app's loudest session peak now, 0–100 (#229: the picker's level meter).
    pub level: u8,
    /// The app's icon (#458), a `data:image/png` URL; none where it can't be read (and off Windows).
    pub icon: Option<String>,
}

/// While live: which source is heard, and whether anything has been since it began.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundStatus {
    pub tier: Tier,
    pub app: Option<String>,
    /// Anything audible since this source began.
    pub heard: bool,
    /// Since this source began.
    pub ms: u64,
}

struct Choice {
    sound: Sound,
    tier: Tier,
    since: Instant,
}

/// The sharer's choice, shared with the rescans.
#[derive(Clone)]
struct SoundState {
    target: Arc<Target>,
    choice: Arc<Mutex<Choice>>,
    counts: Arc<OutCounts>,
}

impl SoundState {
    fn new(target: Target, sound: Sound, tier: Tier, counts: Arc<OutCounts>) -> Self {
        SoundState {
            target: Arc::new(target),
            choice: Arc::new(Mutex::new(Choice {
                sound,
                tier,
                since: Instant::now(),
            })),
            counts,
        }
    }

    /// A new source: it starts unheard.
    fn switch(&self, sound: Sound) {
        let mut c = self.choice.lock().unwrap();
        c.sound = sound;
        c.since = Instant::now();
        self.counts.audible.store(0, Ordering::Relaxed);
    }

    fn status(&self) -> SoundStatus {
        let c = self.choice.lock().unwrap();
        SoundStatus {
            tier: c.tier,
            app: match c.tier {
                Tier::App | Tier::Related => self.target.app.clone(),
                Tier::Everything | Tier::LastResort => None,
            },
            heard: self.counts.audible.load(Ordering::Relaxed) > 0,
            ms: c.since.elapsed().as_millis() as u64,
        }
    }

    /// Plans for the choice now and records its tier, logging a change.
    fn plan(&self) -> Vec<Capture> {
        let sound = self.choice.lock().unwrap().sound;
        let (plan, tier) = plan_now(&self.target, sound);
        let mut c = self.choice.lock().unwrap();
        if c.tier != tier {
            log(json!({"ev": "audio_tier", "tier": tier}));
            c.tier = tier;
        }
        plan
    }
}

/// Where published stream audio goes in: 10 ms chunks of interleaved stereo i16.
#[derive(Clone)]
pub struct Outlet {
    source: NativeAudioSource,
    rt: tokio::runtime::Handle,
    counts: Arc<OutCounts>,
}

impl Outlet {
    /// Sends one chunk. Blocks until it is queued: call it from a plain thread, not a task.
    pub fn send(&self, chunk: Vec<i16>) {
        self.counts.chunks.fetch_add(1, Ordering::Relaxed);
        if chunk.iter().all(|s| *s == 0) {
            self.counts.silent.fetch_add(1, Ordering::Relaxed);
        } else {
            self.counts.audible.fetch_add(1, Ordering::Relaxed);
        }
        let frame = AudioFrame {
            samples_per_channel: (chunk.len() / OUT_CHANNELS as usize) as u32,
            data: chunk.into(),
            sample_rate: OUT_RATE,
            num_channels: OUT_CHANNELS,
        };
        let _ = self.rt.block_on(self.source.capture_frame(&frame));
    }
}

/// One received stream-audio track's place in the mixer.
struct Slot {
    sid: String,
    owner: String,
    mixer: Option<(Arc<MixerInput>, u64)>,
}

impl Slot {
    fn new(sid: &str, owner: &str) -> Self {
        Slot {
            sid: sid.to_string(),
            owner: owner.to_string(),
            mixer: None,
        }
    }

    /// Plays this track through `mixer` (room `generation`) at `volume` percent, if one is set.
    fn bind(&mut self, mixer: Arc<MixerInput>, generation: u64, volume: Option<u16>) {
        self.unbind();
        if let Some(pct) = volume {
            set_stream_volume(&mixer, &self.owner, pct);
        }
        mixer.add_source(generation, &self.sid, &self.owner, SourceKind::Stream);
        self.mixer = Some((mixer, generation));
    }

    fn unbind(&mut self) {
        if let Some((m, g)) = self.mixer.take() {
            m.remove_source(g, &self.sid);
        }
    }

    /// Bound to a mixer whose room is still the current one.
    fn is_current(&self) -> bool {
        self.mixer
            .as_ref()
            .is_some_and(|(m, g)| m.generation() == *g)
    }

    /// Downmixes `data` (interleaved, `channels` wide) into `mono` and queues it. The mixer is
    /// mono for now. False when there is no current mixer to take it.
    fn push(&self, data: &[i16], channels: usize, mono: &mut Vec<i16>) -> bool {
        if !self.is_current() {
            return false;
        }
        let Some((m, g)) = &self.mixer else {
            return false;
        };
        let ch = channels.max(1);
        mono.clear();
        mono.extend(
            data.chunks_exact(ch)
                .map(|c| (c.iter().map(|s| *s as i32).sum::<i32>() / ch as i32) as i16),
        );
        m.push_in(*g, &self.sid, mono);
        true
    }
}

/// One subscribed stream-audio track: dropping it stops its task and takes it out of the mixer.
struct Sub {
    owner: String,
    /// Paused at the SFU while deafened (#761).
    publication: RemoteTrackPublication,
    task: JoinHandle<()>,
    slot: Arc<Mutex<Slot>>,
    /// Frames since the last `audio_in` line.
    frames: Arc<AtomicU64>,
    /// Frames with sound in them, ever (WebRTC hands over silent frames before any packet).
    audible: Arc<AtomicU64>,
}

impl Drop for Sub {
    fn drop(&mut self) {
        self.task.abort();
        self.slot.lock().unwrap().unbind();
    }
}

impl Watch {
    fn watches(&self, identity: &str) -> bool {
        identity.ends_with("#a") && self.streamers.lock().unwrap().contains(owner_of(identity))
    }

    fn subscribe(
        &self,
        track: RemoteAudioTrack,
        publication: RemoteTrackPublication,
        owner: String,
    ) {
        let sid = publication.sid().to_string();
        // a re-subscribe under the same SID replaces the old entry: out of the mixer first, as
        // both play under the SID
        let old = self.subs.lock().unwrap().remove(&sid);
        drop(old);
        let slot = Arc::new(Mutex::new(Slot::new(&sid, &owner)));
        let (frames, audible) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicU64::new(0)));
        let (slot2, frames2, audible2, mixer, volumes) = (
            slot.clone(),
            frames.clone(),
            audible.clone(),
            self.mixer.clone(),
            self.volumes.clone(),
        );
        let task = tokio::spawn(async move {
            let mut stream = NativeAudioStream::new(track.rtc_track(), INTERNAL_RATE as i32, 2);
            let mut mono = Vec::new();
            let mut last_try: Option<Instant> = None;
            while let Some(f) = stream.next().await {
                frames2.fetch_add(1, Ordering::Relaxed);
                if f.data.iter().any(|s| *s != 0) {
                    audible2.fetch_add(1, Ordering::Relaxed);
                }
                // No mixer yet, or the voice call was rejoined (the mixer cleared): find the
                // current one, at most once a second.
                let current = slot2.lock().unwrap().is_current();
                if !current && last_try.is_none_or(|t| t.elapsed() >= REBIND_EVERY) {
                    last_try = Some(Instant::now());
                    if let Some((m, g)) = mixer().await {
                        let owner = slot2.lock().unwrap().owner.clone();
                        let volume = volumes.lock().unwrap().get(&owner).copied();
                        slot2.lock().unwrap().bind(m, g, volume);
                    }
                }
                slot2
                    .lock()
                    .unwrap()
                    .push(&f.data, f.num_channels as usize, &mut mono);
            }
        });
        let old = self.subs.lock().unwrap().insert(
            sid,
            Sub {
                owner,
                publication,
                task,
                slot,
                frames,
                audible,
            },
        );
        drop(old);
    }

    /// Pauses (`paused`) or resumes every stream-audio track playing at the SFU (#761); how many
    /// it changed.
    fn pause(&self, paused: bool) -> usize {
        let subs = self.subs.lock().unwrap();
        deafened::pause_audio(subs.values().map(|s| &s.publication), paused)
    }

    /// Numbers a change to whether `owner` is watched.
    fn changed(&self, owner: &str) -> u64 {
        let mut changes = self.changes.lock().unwrap();
        let n = changes.entry(owner.to_string()).or_default();
        *n += 1;
        *n
    }

    /// `change` is still the latest change to `owner`'s watch.
    fn is_latest(&self, owner: &str, change: u64) -> bool {
        self.changes.lock().unwrap().get(owner) == Some(&change)
    }

    fn log_frames(&self) {
        for s in self.subs.lock().unwrap().values() {
            let k = s.frames.swap(0, Ordering::Relaxed);
            log(json!({"ev": "audio_in", "streamer": s.owner, "frames": k}));
        }
    }

    fn clear(&self) {
        self.streamers.lock().unwrap().clear();
        let subs: Vec<Sub> = self.subs.lock().unwrap().drain().map(|(_, s)| s).collect();
        drop(subs);
    }
}

/// The next change of `playout`; never, without one (or once its sender is gone).
async fn playout_changed(playout: &mut Option<tokio::sync::watch::Receiver<bool>>) {
    let changed = match playout {
        Some(rx) => rx.changed().await.is_ok(),
        None => false,
    };
    if !changed {
        std::future::pending::<()>().await;
    }
}

/// Whether the call plays out now (no `playout`: always).
fn playing_out(playout: &Option<tokio::sync::watch::Receiver<bool>>) -> bool {
    playout.as_ref().is_none_or(|rx| *rx.borrow())
}

/// The connection `conn_id` and `uid`'s watch as of `change`, still current: the state locked.
async fn still_current(
    state: &Weak<tokio::sync::Mutex<State>>,
    conn_id: u64,
    uid: &str,
    change: u64,
) -> Option<tokio::sync::OwnedMutexGuard<State>> {
    let st = state.upgrade()?.lock_owned().await;
    let conn = st.conn.as_ref().filter(|c| c.id == conn_id)?;
    conn.watch.is_latest(uid, change).then_some(())?;
    Some(st)
}

/// Unsubscribes from `uid`'s stream audio [`UNWATCH_LINGER`] after an unwatch (`change`), unless
/// watched again meanwhile.
async fn unsubscribe_later(
    state: Weak<tokio::sync::Mutex<State>>,
    conn_id: u64,
    uid: String,
    change: u64,
) {
    tokio::time::sleep(UNWATCH_LINGER).await;
    let Some(st) = still_current(&state, conn_id, &uid, change).await else {
        return;
    };
    let conn = st.conn.as_ref().expect("checked");
    for publication in stream_audio_of(&conn.room, &uid) {
        publication.set_subscribed(false);
    }
}

/// After a watch (`change`), checks that `uid`'s stream-audio track arrived, and if not, asks
/// again with a gap LiveKit can't net out (see [`SUBSCRIBE_CHECK`]).
async fn make_sure_subscribed(
    state: Weak<tokio::sync::Mutex<State>>,
    conn_id: u64,
    uid: String,
    change: u64,
) {
    for _ in 0..RESUBSCRIBE_TRIES {
        tokio::time::sleep(SUBSCRIBE_CHECK).await;
        let missing = |st: &State| {
            let conn = st.conn.as_ref().expect("checked");
            stream_audio_of(&conn.room, &uid)
                .into_iter()
                .filter(|p| p.track().is_none())
                .collect::<Vec<_>>()
        };
        {
            let Some(st) = still_current(&state, conn_id, &uid, change).await else {
                return;
            };
            let missing = missing(&st);
            if missing.is_empty() {
                return;
            }
            log(json!({"ev": "audio_resubscribe", "streamer": uid}));
            for publication in missing {
                publication.set_subscribed(false);
            }
        }
        tokio::time::sleep(RESUBSCRIBE_GAP).await;
        let Some(st) = still_current(&state, conn_id, &uid, change).await else {
            return;
        };
        for publication in missing(&st) {
            publication.set_subscribed(true);
        }
    }
}

/// `uid`'s stream-audio publications in the stream room.
fn stream_audio_of(room: &Room, uid: &str) -> Vec<RemoteTrackPublication> {
    let identity = format!("{uid}#a");
    room.remote_participants()
        .values()
        .filter(|p| p.identity().as_str() == identity)
        .flat_map(|p| p.track_publications().into_values())
        .filter(|publication| publication.source() == TrackSource::ScreenshareAudio)
        .collect()
}

async fn run_events(
    mut events: tokio::sync::mpsc::UnboundedReceiver<RoomEvent>,
    watch: Arc<Watch>,
    state: Weak<tokio::sync::Mutex<State>>,
    conn_id: u64,
    on_closed: Option<(OnClosed, ChannelId)>,
    mut playout: Option<tokio::sync::watch::Receiver<bool>>,
) {
    let mut tick = tokio::time::interval(LOG_EVERY);
    tick.tick().await;
    loop {
        tokio::select! {
            () = playout_changed(&mut playout) => {
                let on = playing_out(&playout);
                let tracks = watch.pause(!on);
                log(json!({"ev": "audio_in_paused", "paused": !on, "tracks": tracks}));
            }
            ev = events.recv() => {
                let Some(ev) = ev else { break };
                match ev {
                    RoomEvent::TrackPublished { publication, participant }
                        if publication.source() == TrackSource::ScreenshareAudio
                            && watch.watches(participant.identity().as_str()) =>
                    {
                        publication.set_subscribed(true);
                    }
                    RoomEvent::TrackSubscribed {
                        track: RemoteTrack::Audio(t),
                        publication,
                        participant,
                    } if publication.source() == TrackSource::ScreenshareAudio => {
                        let identity = participant.identity().to_string();
                        if watch.watches(&identity) {
                            let owner = owner_of(&identity).to_string();
                            // #761: one arriving while deafened is paused like the others
                            if !playing_out(&playout) {
                                publication.set_enabled(false);
                                log(json!({"ev": "audio_in_paused", "paused": true, "tracks": 1}));
                            }
                            watch.subscribe(t, publication, owner);
                        } else {
                            // unwatched while the subscription was on its way
                            publication.set_subscribed(false);
                        }
                    }
                    RoomEvent::TrackUnsubscribed { publication, .. }
                    | RoomEvent::TrackUnpublished { publication, .. } => {
                        let sub = watch.subs.lock().unwrap().remove(&publication.sid().to_string());
                        drop(sub);
                    }
                    RoomEvent::Disconnected { reason } => {
                        log(json!({"ev": "audio_room_closed", "reason": format!("{reason:?}")}));
                        watch.clear();
                        // Stop publishing into the dead room. Not from this task: the teardown
                        // aborts it.
                        if let Some(state) = state.upgrade() {
                            let on_closed = on_closed.clone();
                            tokio::spawn(async move {
                                let mut st = state.lock().await;
                                if st.conn.as_ref().is_some_and(|c| c.id == conn_id) {
                                    StreamAudio::leave_locked(&mut st).await;
                                    drop(st);
                                    // the UI decides whether to connect again
                                    if let Some((f, channel)) = on_closed {
                                        f(channel);
                                    }
                                }
                            });
                        }
                    }
                    _ => {}
                }
            }
            _ = tick.tick() => watch.log_frames(),
        }
    }
}

/// Who owns the shared window (`None`: a screen share), and how they were found. Blocking.
fn resolve(window: Option<&WindowRef>) -> (Target, procs::How) {
    let Some(w) = window else {
        return (Target::default(), procs::How::None);
    };
    target_for(w, &procs::pulse_pids(), &procs::processes())
}

/// `w`'s owners among `all`, Pulse (`pulse`) left out, with the app's name.
fn target_for(w: &WindowRef, pulse: &[u32], all: &[Proc]) -> (Target, procs::How) {
    let (owners, how) = procs::resolve_window(w.hwnd, Some(&w.title), pulse, all);
    let app = owners
        .first()
        .and_then(|o| all.iter().find(|p| p.pid == *o))
        .map(|p| procs::app_name(&p.exe))
        .filter(|n| !n.is_empty());
    let target = Target {
        window: true,
        owners,
        app,
    };
    (target, how)
}

/// The capture plan for `target` and `sound` now, and its tier. Blocking.
fn plan_now(target: &Target, sound: Sound) -> (Vec<Capture>, Tier) {
    let pulse_pids = procs::pulse_pids();
    let pulse_roots = procs::pulse_roots();
    let session_pids = procs::audio_session_pids();
    // the process table (one open per process) only where a tier reads it; Everything tells Discord apart by exe
    // name alone (#458)
    let all = if target.window && sound == Sound::App {
        procs::processes()
    } else {
        procs::process_names()
    };
    capture_plan(&PlanInput {
        own_pid: std::process::id(),
        pulse_pids: &pulse_pids,
        pulse_roots: &pulse_roots,
        session_pids: &session_pids,
        procs: &all,
        source: target.source(),
        sound,
    })
}

/// Whether the window's app can be told apart, and is playing now (the picker's hint). Blocking.
pub fn probe(window: &WindowRef) -> Probe {
    let pulse_pids = procs::pulse_pids();
    let all = procs::processes();
    let (target, _) = target_for(window, &pulse_pids, &all);
    let sessions = procs::audio_sessions();
    let mut session_pids: Vec<u32> = sessions.iter().map(|(p, _)| *p).collect();
    session_pids.sort_unstable();
    session_pids.dedup();
    let playing = playing_pids(&PlanInput {
        own_pid: std::process::id(),
        pulse_pids: &pulse_pids,
        pulse_roots: &[],
        session_pids: &session_pids,
        procs: &all,
        source: target.source(),
        sound: Sound::App,
    });
    let icon = target
        .owners
        .first()
        .and_then(|o| all.iter().find(|p| p.pid == *o))
        .and_then(|p| procs::app_icon(&p.exe));
    Probe {
        identified: !target.owners.is_empty(),
        app: target.app,
        playing: !playing.is_empty(),
        level: level_percent(&playing, &sessions),
        icon,
    }
}

/// What the ticker rescans: the capture engine (a fake in tests). Dropping it stops capture
/// and joins its threads, so it must be dropped off the async workers.
trait Rescan: Send + Sync + 'static {
    fn apply(&self, plan: Vec<Capture>);
}

impl Rescan for Engine {
    fn apply(&self, plan: Vec<Capture>) {
        Engine::apply(self, plan)
    }
}

type Planner = Arc<dyn Fn() -> Vec<Capture> + Send + Sync>;

/// The capture behind a publication and its ticker, which logs `audio_out` every `LOG_EVERY`
/// and, given `rescan_every`, moves the engine to `planner`'s plan that often.
struct Capturing<E: Rescan> {
    stop: tokio::sync::oneshot::Sender<()>,
    ticker: JoinHandle<()>,
    engine: Option<Arc<E>>,
    /// Held across planning and applying, by the rescans and a switch alike: a rescan that
    /// planned for the old source can't apply after a switch has.
    applying: Arc<Mutex<()>>,
}

/// Plans and applies, under `applying`, on a blocking thread, awaited to the end (so
/// `Capturing::stop` never races it). Apply can block while stopped captures wind down.
async fn rescan_now<E: Rescan>(
    applying: Arc<Mutex<()>>,
    engine: Option<Arc<E>>,
    counts: Arc<OutCounts>,
    planner: Planner,
) {
    let _ = tokio::task::spawn_blocking(move || {
        let _held = applying.lock().unwrap();
        let plan = planner();
        counts.captures.store(plan.len(), Ordering::Relaxed);
        if let Some(e) = engine {
            e.apply(plan);
        }
    })
    .await;
}

impl<E: Rescan> Capturing<E> {
    fn start(
        counts: Arc<OutCounts>,
        engine: Option<E>,
        planner: Planner,
        rescan_every: Option<Duration>,
    ) -> Self {
        let engine = engine.map(Arc::new);
        let applying = Arc::new(Mutex::new(()));
        let (stop, stopped) = tokio::sync::oneshot::channel();
        let ticker = tokio::spawn(run_ticker(
            counts,
            engine.clone(),
            planner,
            rescan_every,
            applying.clone(),
            stopped,
        ));
        Capturing {
            stop,
            ticker,
            engine,
            applying,
        }
    }

    /// Moves the engine to `planner`'s plan now (the sharer switched source).
    async fn replan(&self, counts: Arc<OutCounts>, planner: Planner) {
        rescan_now(self.applying.clone(), self.engine.clone(), counts, planner).await;
    }

    /// Stops the ticker (letting a rescan in flight finish), then the capture, on a blocking
    /// thread. Once this returns no capture is running.
    async fn stop(self) {
        let _ = self.stop.send(());
        let _ = self.ticker.await; // its engine handle is gone once it has ended
        if let Some(engine) = self.engine {
            debug_assert_eq!(Arc::strong_count(&engine), 1, "the ticker has let go");
            let _ = tokio::task::spawn_blocking(move || drop(engine)).await;
        }
    }
}

async fn run_ticker<E: Rescan>(
    counts: Arc<OutCounts>,
    engine: Option<Arc<E>>,
    planner: Planner,
    rescan_every: Option<Duration>,
    applying: Arc<Mutex<()>>,
    mut stopped: tokio::sync::oneshot::Receiver<()>,
) {
    let mut log_tick = tokio::time::interval(LOG_EVERY);
    let mut scan_tick = tokio::time::interval(rescan_every.unwrap_or(LOG_EVERY));
    log_tick.tick().await;
    scan_tick.tick().await;
    let rescan = rescan_every.is_some() && engine.is_some();
    loop {
        tokio::select! {
            biased;
            _ = &mut stopped => break,
            _ = log_tick.tick() => log(json!({
                "ev": "audio_out",
                "captures": counts.captures.load(Ordering::Relaxed),
                "chunks": counts.chunks.swap(0, Ordering::Relaxed),
                "silentChunks": counts.silent.swap(0, Ordering::Relaxed),
            })),
            _ = scan_tick.tick(), if rescan => {
                rescan_now(applying.clone(), engine.clone(), counts.clone(), planner.clone()).await;
            }
        }
    }
}

impl StreamAudio {
    /// `on_closed` hears about connections LiveKit closes under us.
    pub fn new(on_closed: OnClosed) -> Self {
        StreamAudio {
            on_closed: Some(on_closed),
            ..Default::default()
        }
    }

    /// Connects `#a` to `channel`'s stream room, once: a call for the channel it is already in,
    /// as the same kind of viewer, does nothing; one for another channel, or a ghost becoming
    /// themselves (they joined that call), leaves that one first.
    pub async fn ensure_connected(
        &self,
        api: &Api,
        token: &str,
        channel: ChannelId,
        ghost: bool,
        mixer: MixerSource,
    ) -> Result<(), StreamAudioError> {
        let _one = self.connecting.lock().await;
        let epoch = {
            let mut st = self.state.lock().await;
            if let Some(c) = &st.conn {
                if reuses(c.channel, c.ghost, channel, ghost)
                    && c.room.connection_state() != ConnectionState::Disconnected
                {
                    return Ok(());
                }
                Self::leave_locked(&mut st).await;
            }
            st.pending = Some(channel);
            // A voice self-heal rebuilding WebRTC's runtime (#217): this connection could straddle
            // the old and the new one. Checked after `pending` is set (under the lock the heal's
            // `in_use` takes), so either the heal sees this connect or this sees the heal.
            if crate::voice::rebuilding_runtime() {
                st.pending = None;
                return Err("voice is reconnecting; try again in a moment"
                    .to_string()
                    .into());
            }
            st.epoch
        };
        // without the state lock: stopping, muting and leaving don't wait for the ticket's
        // retries or LiveKit (a leave meanwhile moves `epoch` on, and this connection is dropped)
        let connected = async {
            let t = super::ticket_with_retry(api, token, channel, StreamRole::A, ghost).await?;
            let mut opts = crate::voice::room_options();
            opts.auto_subscribe = false; // only the streams we watch
            tokio::time::timeout(CONNECT_TIMEOUT, Room::connect(&t.url, &t.token, opts))
                .await
                .map_err(|_| {
                    StreamAudioError::from("stream audio timed out connecting".to_string())
                })?
                .map_err(|e| StreamAudioError::from(e.to_string()))
        }
        .await;
        let mut st = self.state.lock().await;
        st.pending = None;
        let (room, events) = connected?;
        if st.epoch != epoch {
            drop(st);
            Self::close_room(room).await;
            return Err("stream audio was stopped while it connected"
                .to_string()
                .into());
        }
        // a ghost plays through speakers of its own, which deafening doesn't silence
        let playout = self.playout.lock().unwrap().clone().filter(|_| !ghost);
        let watch = Arc::new(Watch {
            streamers: Mutex::new(HashSet::new()),
            subs: Mutex::new(HashMap::new()),
            changes: Mutex::new(HashMap::new()),
            playout: playout.clone(),
            mixer,
            volumes: self.volumes.clone(),
        });
        st.next_conn_id += 1;
        let id = st.next_conn_id;
        let events = tokio::spawn(run_events(
            events,
            watch.clone(),
            Arc::downgrade(&self.state),
            id,
            self.on_closed.clone().map(|f| (f, channel)),
            playout,
        ));
        st.conn = Some(Conn {
            id,
            channel,
            ghost,
            room,
            watch,
            events,
        });
        Ok(())
    }

    /// Follows the call's playout (`VoiceManager::playout`) from the next connection on: deafened,
    /// watched stream audio is paused at the SFU, not just left unmixed (#761).
    pub fn follow_playout(&self, playout: tokio::sync::watch::Receiver<bool>) {
        *self.playout.lock().unwrap() = Some(playout);
    }

    /// Whether `#a` is in a stream room as a ghost, and watching anyone.
    pub async fn ghost_watching(&self) -> (bool, bool) {
        let st = self.state.lock().await;
        match &st.conn {
            Some(c) => (c.ghost, !c.watch.streamers.lock().unwrap().is_empty()),
            None => (false, false),
        }
    }

    /// The channel whose stream room `#a` is in, if any.
    pub async fn connected_channel(&self) -> Option<ChannelId> {
        self.state.lock().await.conn.as_ref().map(|c| c.channel)
    }

    /// Publishes this machine's stream audio, `sound` from `window` (`None`: a screen share,
    /// always everything but Pulse); see `plan::capture_plan` for the tiers. Rescanned every
    /// `RESCAN_EVERY` for every share, so sound that starts later is picked up. Replaces a
    /// stream already publishing. `muted` holds from the first frame.
    pub async fn start_publishing(
        &self,
        window: Option<WindowRef>,
        sound: Sound,
        muted: bool,
    ) -> Result<(), String> {
        let mut st = self.state.lock().await;
        Self::stop_publishing_locked(&mut st).await;
        if st.conn.is_none() {
            return Err("stream audio isn't connected".into());
        }
        let (target, how, plan, tier) = tokio::task::spawn_blocking(move || {
            let (target, how) = resolve(window.as_ref());
            let (plan, tier) = plan_now(&target, sound);
            (target, how, plan, tier)
        })
        .await
        .map_err(|e| e.to_string())?;
        // never the title: titles are never logged
        log(
            json!({"ev": "audio_source", "sound": sound, "window": target.window.then_some(how), "tier": tier}),
        );
        let (track, sid, outlet, counts) = Self::publish_locked(&st).await?;
        if muted {
            track.mute(); // before any capture feeds it
        }
        counts.captures.store(plan.len(), Ordering::Relaxed);
        let state = SoundState::new(target, sound, tier, counts.clone());
        let engine = Engine::start(plan, move |c| outlet.send(c));
        let s2 = state.clone();
        let planner: Planner = Arc::new(move || s2.plan());
        let capturing = Capturing::start(counts, Some(engine), planner, Some(RESCAN_EVERY));
        st.publishing = Some(Publishing {
            track,
            sid,
            capturing,
            sound: Some(state),
        });
        Ok(())
    }

    /// Switches the published stream's source now, without republishing (the "no sound yet"
    /// note's one click). Nothing happens when nothing is publishing.
    pub async fn set_sound(&self, sound: Sound) {
        let st = self.state.lock().await;
        let Some(p) = &st.publishing else { return };
        let Some(state) = p.sound.clone() else { return };
        state.switch(sound);
        log(json!({"ev": "audio_switch", "sound": sound}));
        let s2 = state.clone();
        p.capturing
            .replan(state.counts.clone(), Arc::new(move || s2.plan()))
            .await;
        // what the old source sent while the switch applied is not this source being heard
        state.switch(sound);
    }

    /// The published stream's source and whether it has been heard; `None` when not publishing.
    pub async fn sound_status(&self) -> Option<SoundStatus> {
        let st = self.state.lock().await;
        st.publishing
            .as_ref()
            .and_then(|p| p.sound.as_ref())
            .map(SoundState::status)
    }

    /// Publishes the stream-audio track with no capture behind it and hands back its input.
    /// For the integration tests (CI can't capture), which feed it frames of their own.
    #[doc(hidden)]
    pub async fn start_publishing_raw(&self) -> Result<Outlet, String> {
        let mut st = self.state.lock().await;
        Self::stop_publishing_locked(&mut st).await;
        let (track, sid, outlet, counts) = Self::publish_locked(&st).await?;
        st.publishing = Some(Publishing {
            track,
            sid,
            capturing: Capturing::start(counts, None, Arc::new(Vec::new), None),
            sound: None,
        });
        Ok(outlet)
    }

    /// Publishes a stream-audio track (nothing may be publishing yet); the caller records it.
    async fn publish_locked(
        st: &State,
    ) -> Result<(LocalAudioTrack, TrackSid, Outlet, Arc<OutCounts>), String> {
        let room = &st.conn.as_ref().ok_or("stream audio isn't connected")?.room;
        let source = NativeAudioSource::new(
            AudioSourceOptions::default(),
            OUT_RATE,
            OUT_CHANNELS,
            OUT_QUEUE_MS,
        );
        let track = LocalAudioTrack::create_audio_track(
            "stream-audio",
            RtcAudioSource::Native(source.clone()),
        );
        let publication = room
            .local_participant()
            .publish_track(
                LocalTrack::Audio(track.clone()),
                stream_audio_publish_options(),
            )
            .await
            .map_err(|e| e.to_string())?;
        let counts = Arc::new(OutCounts::default());
        let outlet = Outlet {
            source,
            rt: tokio::runtime::Handle::current(),
            counts: counts.clone(),
        };
        Ok((track, publication.sid(), outlet, counts))
    }

    /// Stops publishing (capture included); watching carries on.
    pub async fn stop_publishing(&self) {
        let mut st = self.state.lock().await;
        Self::stop_publishing_locked(&mut st).await;
    }

    async fn stop_publishing_locked(st: &mut State) {
        let Some(p) = st.publishing.take() else {
            return;
        };
        // capture first: nothing is fed into a track being unpublished
        p.capturing.stop().await;
        if let Some(c) = &st.conn {
            let participant = c.room.local_participant();
            let unpublish = participant.unpublish_track(&p.sid);
            let _ = within(CLOSE_TIMEOUT, "audio_unpublish_timeout", unpublish).await;
        }
    }

    /// Whether stream audio is being published (diagnostics, tests).
    pub async fn publishing(&self) -> bool {
        self.state.lock().await.publishing.is_some()
    }

    /// Received stream-audio frames with sound in them, over every track playing now
    /// (diagnostics, tests).
    pub async fn heard_frames(&self) -> u64 {
        let st = self.state.lock().await;
        st.conn.as_ref().map_or(0, |c| {
            let subs = c.watch.subs.lock().unwrap();
            subs.values()
                .map(|s| s.audible.load(Ordering::Relaxed))
                .sum()
        })
    }

    /// Stream-audio tracks playing now, and how many of them are paused at the SFU (#761)
    /// (diagnostics, tests).
    pub async fn playing_tracks(&self) -> (usize, usize) {
        let st = self.state.lock().await;
        st.conn.as_ref().map_or((0, 0), |c| {
            let subs = c.watch.subs.lock().unwrap();
            let paused = subs.values().filter(|s| !s.publication.is_enabled());
            (subs.len(), paused.count())
        })
    }

    /// Mutes the published track (capture keeps running, so unmuting is instant).
    pub async fn set_muted(&self, muted: bool) {
        let st = self.state.lock().await;
        if let Some(p) = &st.publishing {
            if muted {
                p.track.mute();
            } else {
                p.track.unmute();
            }
        }
    }

    /// Starts or stops playing `streamer`'s stream audio: subscribes to their `#a` track now,
    /// or when they publish it later. Stopping unsubscribes only after [`UNWATCH_LINGER`], so a
    /// quick rewatch plays the track it still has (#776).
    pub async fn watch(&self, streamer: UserId, on: bool) -> Result<(), String> {
        let st = self.state.lock().await;
        let conn = st.conn.as_ref().ok_or("stream audio isn't connected")?;
        let uid = streamer.to_string();
        // the set first: a TrackPublished racing this scan then subscribes it either way
        let changed = if on {
            conn.watch.streamers.lock().unwrap().insert(uid.clone())
        } else {
            conn.watch.streamers.lock().unwrap().remove(&uid)
        };
        if on {
            for publication in stream_audio_of(&conn.room, &uid) {
                let sid = publication.sid().to_string();
                let playing = conn.watch.subs.lock().unwrap().contains_key(&sid);
                if let (Some(RemoteTrack::Audio(t)), false) = (publication.track(), playing) {
                    // still subscribed from before the unwatch: play it again, paused at the SFU
                    // while deafened (#761) and resumed otherwise
                    let out = playing_out(&conn.watch.playout);
                    deafened::pause_audio([&publication], !out);
                    log(json!({"ev": "audio_rewatch", "streamer": uid, "paused": !out}));
                    conn.watch.subscribe(t, publication.clone(), uid.clone());
                }
                publication.set_subscribed(true);
            }
        }
        if changed {
            let change = conn.watch.changed(&uid);
            let (state, conn_id) = (Arc::downgrade(&self.state), conn.id);
            if on {
                tokio::spawn(make_sure_subscribed(state, conn_id, uid.clone(), change));
            } else {
                tokio::spawn(unsubscribe_later(state, conn_id, uid.clone(), change));
            }
        }
        if !on {
            let gone: Vec<Sub> = {
                let mut subs = conn.watch.subs.lock().unwrap();
                let sids: Vec<String> = subs
                    .iter()
                    .filter(|(_, s)| s.owner == uid)
                    .map(|(k, _)| k.clone())
                    .collect();
                sids.iter().filter_map(|k| subs.remove(k)).collect()
            };
            drop(gone);
        }
        Ok(())
    }

    /// `user_id`'s stream volume, now and for any stream of theirs played later.
    pub fn set_volume(&self, mixer: Option<&MixerInput>, user_id: &str, pct: u16) {
        let pct = pct.min(200);
        self.volumes
            .lock()
            .unwrap()
            .insert(user_id.to_string(), pct);
        if let Some(m) = mixer {
            set_stream_volume(m, user_id, pct);
        }
    }

    /// Stops publishing and watching and closes the connection.
    pub async fn leave(&self) {
        let mut st = self.state.lock().await;
        Self::leave_locked(&mut st).await;
    }

    /// Leaves unless connected (or connecting) to `keep` (the voice channel we are in now, if any).
    pub async fn leave_unless_in(&self, keep: Option<ChannelId>) {
        {
            // a share never outlives its voice channel
            let mut live = self.live.lock().unwrap();
            if *live != keep {
                *live = None;
            }
        }
        let mut st = self.state.lock().await;
        let here = match &st.conn {
            Some(c) => Some(c.channel),
            None => st.pending,
        };
        if keep.is_some() && here == keep {
            return;
        }
        Self::leave_locked(&mut st).await;
    }

    /// Our share went live in `channel` (`Some`) or stopped (`None`).
    pub fn set_live(&self, channel: Option<ChannelId>) {
        *self.live.lock().unwrap() = channel;
    }

    /// Whether this machine shares or watches a stream now: a share live, or `#a` connected or
    /// connecting (stream sound out, or a watch). Busy (the state lock held) counts as yes. A
    /// voice self-heal holds back for it (#217): `#a` keeps the old WebRTC runtime.
    pub fn in_use(&self) -> bool {
        self.live.lock().unwrap().is_some()
            || self
                .state
                .try_lock()
                .map_or(true, |st| st.conn.is_some() || st.pending.is_some())
    }

    /// Also ends a connect in flight (it is dropped when it lands).
    async fn leave_locked(st: &mut State) {
        st.epoch += 1;
        Self::stop_publishing_locked(st).await;
        if let Some(c) = st.conn.take() {
            c.events.abort();
            c.watch.clear();
            Self::close_room(c.room).await;
            log(json!({"ev": "audio_left"}));
        }
    }

    /// Closes `room`, waiting at most `CLOSE_TIMEOUT`.
    async fn close_room(room: Room) {
        let _ = within(CLOSE_TIMEOUT, "audio_close_timeout", room.close()).await;
    }
}

/// `f`'s output, unless it takes longer than `limit`: then `None`, logged as `ev`, and `f` is
/// dropped (a LiveKit call stuck on a dead connection gives up rather than hold the state lock).
async fn within<F: std::future::Future>(limit: Duration, ev: &str, f: F) -> Option<F::Output> {
    let out = tokio::time::timeout(limit, f).await.ok();
    if out.is_none() {
        log(json!({ "ev": ev }));
    }
    out
}

/// An `#a` connection to `have` (as a ghost or not) serves a call for `want`: the same channel
/// as the same kind of viewer. A ghost who joined that call reconnects as themselves.
fn reuses(have: ChannelId, have_ghost: bool, want: ChannelId, want_ghost: bool) -> bool {
    have == want && have_ghost == want_ghost
}

#[cfg(test)]
mod tests {
    use super::*;

    /// #598: stream audio is capped at a stereo music bitrate, not the SDK's 48 kbps, and keeps
    /// DTX and RED off.
    #[test]
    fn stream_audio_is_published_at_a_stereo_music_bitrate() {
        let o = stream_audio_publish_options();
        assert_eq!(o.source, TrackSource::ScreenshareAudio);
        assert_eq!(o.audio_encoding.map(|e| e.max_bitrate), Some(128_000));
        assert!((96_000..=128_000).contains(&STREAM_AUDIO_BPS));
        assert!(!o.dtx && !o.red);
    }
    use crate::voice::mixer::{SourceKind, mixer, percent_to_gain};

    /// #360: unpublishing the stream-sound track (and closing `#a`) gives up after
    /// `CLOSE_TIMEOUT` instead of holding the state lock for as long as LiveKit hangs.
    #[tokio::test(start_paused = true)]
    async fn a_stuck_unpublish_or_close_gives_up_after_the_close_limit() {
        let started = tokio::time::Instant::now();
        let out = within(CLOSE_TIMEOUT, "test_timeout", std::future::pending::<()>()).await;
        assert_eq!(out, None);
        assert_eq!(started.elapsed(), CLOSE_TIMEOUT);
        // one that finishes in time hands back its result
        assert_eq!(
            within(CLOSE_TIMEOUT, "test_timeout", async { 7 }).await,
            Some(7)
        );
    }

    #[test]
    fn a_ghost_connection_is_reused_only_by_a_ghost_in_that_channel() {
        let (a, b): (ChannelId, ChannelId) = (
            "01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap(),
            "01ARZ3NDEKTSV4RRFFQ69G5FAW".parse().unwrap(),
        );
        assert!(reuses(a, true, a, true));
        assert!(reuses(a, false, a, false));
        assert!(
            !reuses(a, true, a, false),
            "joined the call: reconnect as yourself"
        );
        assert!(!reuses(a, false, a, true));
        assert!(!reuses(a, true, b, true));
    }

    /// A refused login comes back as the server's 401, not a string, so the command can log
    /// the user out like every other command does.
    #[tokio::test]
    async fn a_dead_login_is_unauthorized() {
        let app = pulse_server::testing::spawn().await;
        let api = Api::new(&format!("http://{}", app.addr));
        let channel: ChannelId = "01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap();
        let none: MixerSource = Arc::new(|| Box::pin(async { None }));
        let r = StreamAudio::default()
            .ensure_connected(&api, "garbage", channel, false, none)
            .await;
        assert!(
            matches!(r, Err(StreamAudioError::Api(ApiError::Unauthorized))),
            "{r:?}"
        );
    }

    /// A connect that hangs (here the ticket: a server that never answers) doesn't hold up
    /// stopping or leaving, and the leave ends it (#341).
    #[tokio::test]
    async fn a_slow_connect_does_not_hold_up_stop_or_leave() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let held = tokio::spawn(async move {
            let mut socks = Vec::new();
            while let Ok((s, _)) = listener.accept().await {
                socks.push(s); // accepted, never answered
            }
        });
        let api = Api::new(&format!("http://{addr}"));
        let channel: ChannelId = "01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap();
        let none: MixerSource = Arc::new(|| Box::pin(async { None }));
        let audio = Arc::new(StreamAudio::default());
        let a2 = audio.clone();
        let connect =
            tokio::spawn(async move { a2.ensure_connected(&api, "t", channel, false, none).await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(
            !connect.is_finished(),
            "the ticket request should still hang"
        );
        let quick = Duration::from_secs(1);
        tokio::time::timeout(quick, audio.stop_publishing())
            .await
            .expect("stop waited for the connect");
        // still connecting there: voice in that channel keeps it
        tokio::time::timeout(quick, audio.leave_unless_in(Some(channel)))
            .await
            .expect("leave_unless_in waited for the connect");
        assert_eq!(audio.state.lock().await.pending, Some(channel));
        let epoch = audio.state.lock().await.epoch;
        tokio::time::timeout(quick, audio.leave())
            .await
            .expect("leave waited for the connect");
        assert!(
            audio.state.lock().await.epoch > epoch,
            "the leave ends the connect in flight"
        );
        connect.abort();
        held.abort();
    }

    #[test]
    fn received_stream_audio_lands_in_the_mixer_as_stream_kind() {
        let (input, _speakers) = mixer(48_000, 200);
        let input = Arc::new(input);
        let mut slot = Slot::new("TR_game", owner_of("01STREAMER#a"));
        slot.bind(input.clone(), input.generation(), None);
        // one loud 10 ms stereo frame
        let frame: Vec<i16> = (0..960)
            .map(|i| if i % 2 == 0 { 20_000 } else { 10_000 })
            .collect();
        let mut mono = Vec::new();
        assert!(slot.push(&frame, 2, &mut mono));
        assert_eq!(mono.len(), 480, "downmixed to mono");
        assert_eq!(mono[0], 15_000);
        assert_eq!(
            input.describe("TR_game"),
            Some(("01STREAMER".to_string(), SourceKind::Stream, 1.0))
        );
        assert_eq!(input.pushed_total(), 480);
        assert!(
            input.take_peer_levels().is_empty(),
            "a stream never lights the speaking ring"
        );
        slot.unbind();
        assert_eq!(input.source_count(), 0);
    }

    #[test]
    fn stream_volume_only_touches_stream_kind() {
        let (input, _speakers) = mixer(48_000, 200);
        let g = input.generation();
        input.add_source(g, "TR_mic", "alex", SourceKind::Voice);
        input.add_source(g, "TR_game", "alex", SourceKind::Stream);
        set_stream_volume(&input, "alex", 50);
        let (_, _, mic) = input.describe("TR_mic").unwrap();
        let (_, _, game) = input.describe("TR_game").unwrap();
        assert_eq!(mic, 1.0);
        assert_eq!(game, percent_to_gain(50));
    }

    /// A capture engine whose rescans take a while; it records what happened, and where.
    struct SlowEngine(Arc<Mutex<Vec<(&'static str, std::thread::ThreadId)>>>);

    impl Rescan for SlowEngine {
        fn apply(&self, _plan: Vec<Capture>) {
            self.0
                .lock()
                .unwrap()
                .push(("apply_start", std::thread::current().id()));
            std::thread::sleep(Duration::from_millis(300));
            self.0
                .lock()
                .unwrap()
                .push(("apply_end", std::thread::current().id()));
        }
    }

    impl Drop for SlowEngine {
        fn drop(&mut self) {
            self.0
                .lock()
                .unwrap()
                .push(("dropped", std::thread::current().id()));
        }
    }

    /// Stopping mid-rescan waits it out, then drops the engine (joining capture threads) on a
    /// blocking thread, never the async worker, and before `stop` returns.
    #[tokio::test] // current-thread: the async worker is this test's thread
    async fn stopping_capture_mid_rescan_drops_the_engine_after_it_off_the_async_worker() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let capturing = Capturing::start(
            Arc::new(OutCounts::default()),
            Some(SlowEngine(seen.clone())),
            Arc::new(Vec::new),
            Some(Duration::from_millis(20)),
        );
        // until a rescan is in flight
        while seen.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        capturing.stop().await;
        let seen = seen.lock().unwrap();
        let steps: Vec<&str> = seen.iter().map(|(s, _)| *s).collect();
        assert_eq!(steps, ["apply_start", "apply_end", "dropped"]);
        assert_ne!(
            seen[2].1,
            std::thread::current().id(),
            "dropped on the async worker"
        );
    }

    #[test]
    fn a_switch_resets_heard_and_the_app_shows_only_for_its_tiers() {
        let counts = Arc::new(OutCounts::default());
        let target = Target {
            window: true,
            owners: vec![40],
            app: Some("Firefox".into()),
        };
        let s = SoundState::new(target, Sound::App, Tier::App, counts.clone());
        let st = s.status();
        assert_eq!(
            (st.tier, st.app.as_deref(), st.heard),
            (Tier::App, Some("Firefox"), false)
        );
        counts.audible.store(3, Ordering::Relaxed);
        assert!(s.status().heard);
        std::thread::sleep(Duration::from_millis(5));
        let before = s.status().ms;
        s.switch(Sound::Everything);
        assert!(!s.status().heard, "a new source starts unheard");
        assert!(s.status().ms < before.max(5));
        s.choice.lock().unwrap().tier = Tier::Everything;
        assert_eq!(s.status().app, None);
    }

    #[test]
    fn a_window_ref_reads_the_page_shape() {
        let w: WindowRef = serde_json::from_str(r#"{"hwnd":1312,"title":"Game"}"#).unwrap();
        assert_eq!((w.hwnd, w.title.as_str()), (Some(1312), "Game"));
        let w: WindowRef = serde_json::from_str(r#"{"hwnd":null,"title":"Game"}"#).unwrap();
        assert_eq!(w.hwnd, None);
        assert_eq!(
            serde_json::to_string(&Tier::LastResort).unwrap(),
            r#""lastResort""#
        );
        assert_eq!(
            serde_json::from_str::<Sound>(r#""everything""#).unwrap(),
            Sound::Everything
        );
    }

    #[test]
    fn a_stale_slot_reports_it_needs_rebinding() {
        let (input, _speakers) = mixer(48_000, 200);
        let input = Arc::new(input);
        let mut slot = Slot::new("TR_game", "alex");
        assert!(!slot.push(&[1, 1], 2, &mut Vec::new()), "unbound");
        slot.bind(input.clone(), input.generation(), Some(50));
        assert_eq!(input.describe("TR_game").unwrap().2, percent_to_gain(50));
        input.clear(); // the voice room was rejoined
        assert!(!slot.push(&[1, 1], 2, &mut Vec::new()), "stale generation");
    }
}
