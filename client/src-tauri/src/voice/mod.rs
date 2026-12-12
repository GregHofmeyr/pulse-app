//! Voice: our own capture/playback pipeline over LiveKit (rules: spikes/voice/FINDINGS.md).

pub mod apm;
pub mod backlog;
pub mod controls;
pub(crate) mod deafened;
pub mod denoise;
pub mod devices;
pub mod dynamics;
pub mod echo;
pub mod echohint;
pub mod endpointvol;
pub mod gate;
pub mod heal;
pub mod latency;
pub mod leveller;
pub mod limiter;
pub mod linkstats;
pub mod meter;
pub mod miclevels;
pub mod micsample;
pub mod micsilence;
pub mod mictest;
pub mod mixer;
pub mod mutedtalk;
pub mod netreact;
pub mod netstats;
pub mod opusloop;
pub mod playout;
pub mod processor;
pub mod quiethint;
pub mod rejoin;
pub mod resampler;
pub mod ringlevels;
pub mod rings;
pub mod rtprio;
pub mod rx;
pub mod speaking;
pub mod stats;
pub mod tokens;
pub mod tone;
pub mod virtualmic;

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use livekit::options::TrackPublishOptions;
use livekit::prelude::*;
use livekit::webrtc::audio_source::native::NativeAudioSource;
use livekit::webrtc::audio_source::{AudioSourceOptions, RtcAudioSource};
use livekit::webrtc::audio_stream::native::NativeAudioStream;
use pulse_protocol::ids::ChannelId;
pub use rejoin::EndReason;
use serde::Serialize;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::api::{Api, ApiError};
use controls::Controls;
use devices::{AudioConfig, AudioIo, INTERNAL_RATE, Shared, Sides};
use mixer::{SourceKind, percent_to_gain};
use rx::RxTasks;

type LkRuntime = livekit::rtc_engine::lk_runtime::LkRuntime;

/// Whether a stream is shared or watched right now (the app asks `StreamAudio`). A self-heal
/// (#217) holds back for it: the stream-audio connection keeps the old WebRTC runtime, and
/// tracks of the new one must not go into its PeerConnections.
pub type StreamsInUse = Arc<dyn Fn() -> bool + Send + Sync>;

/// Set while a self-heal is rebuilding the process-wide WebRTC runtime and connecting on it
/// (#217). The stream-audio connection refuses to connect meanwhile, so it can never straddle the
/// old and new runtime; the heal checks for streams after setting it.
static REBUILDING_RUNTIME: AtomicBool = AtomicBool::new(false);

/// Whether a voice self-heal is rebuilding WebRTC's runtime right now (#217): no other WebRTC
/// connection may start meanwhile.
pub fn rebuilding_runtime() -> bool {
    REBUILDING_RUNTIME.load(Ordering::SeqCst)
}

/// A stalled voice track to heal (#217): from a call's room loop to `run_rejoins`.
struct HealRequest {
    /// The session that asked (`Session::id`): stale once another one holds the call.
    session: u64,
    /// The join it belongs to: stale once the user left or switched.
    epoch: u64,
    channel: ChannelId,
    peer: String,
    track: String,
    stalled_for: Duration,
    evidence: heal::Evidence,
}

/// An automatic rejoin of join `epoch`: after a lost call, or a self-heal (#217).
#[derive(Clone, Copy, Debug)]
struct Rejoin {
    epoch: u64,
    /// A self-heal of this session (`Session::id`).
    heal: Option<u64>,
}

/// A receive task's report to its room loop (#216, #217).
enum StallMsg {
    /// No frame for `rx::STALL_AFTER`.
    Stalled {
        publication: RemoteTrackPublication,
        peer: String,
        kind: SourceKind,
    },
    /// Frames: the first of a receive task, or again after a stall.
    Flowing { track: String },
    /// A voice track's first frame with sound (WebRTC hands over silent frames before any packet).
    Heard { track: String, peer: String },
}

/// Resubscribes a stalled track (#217): off, a moment, on again.
async fn resubscribe(publication: RemoteTrackPublication) {
    publication.set_subscribed(false);
    tokio::time::sleep(Duration::from_millis(500)).await;
    publication.set_subscribed(true);
}

/// A track's receive counters, from its own stats.
fn inbound_counters(stats: &[livekit::webrtc::stats::RtcStats]) -> Option<heal::Counters> {
    stats.iter().find_map(|s| match s {
        livekit::webrtc::stats::RtcStats::InboundRtp(r) if r.stream.kind == "audio" => {
            Some(heal::Counters {
                packets: r.received.packets_received,
                neteq_samples: r.inbound.total_samples_received,
            })
        }
        _ => None,
    })
}

/// Build WebRTC's runtime if needed, and keep it in `lk`.
fn keep(lk: &Mutex<Option<Arc<LkRuntime>>>) {
    let mut lk = lk.lock().unwrap();
    if lk.is_none() {
        *lk = Some(LkRuntime::instance());
    }
}

/// Max audio buffered per peer before the oldest is dropped (bounds latency).
const PEER_BUFFER_MS: u32 = 200;
/// How long a bug report waits for the voice session before reporting it as busy.
const DIAGNOSTICS_WAIT: Duration = Duration::from_secs(1);

#[derive(Debug, thiserror::Error)]
pub enum VoiceError {
    #[error(transparent)]
    Api(#[from] ApiError),
    #[error("couldn't connect to voice: {0}")]
    Connect(String),
    #[error("audio device problem: {0}")]
    Device(String),
    #[error("cancelled")]
    Cancelled,
    #[error("timed out {0}")]
    Timeout(&'static str),
    /// The mic test was asked for during a call (or a join): it would open the same devices a second time.
    #[error("Leave the call to test your mic")]
    InCall,
}

/// How often to check whether the devices should follow the system default (or a returning one).
const FOLLOW_EVERY: Duration = Duration::from_secs(2);
/// Device enumeration can block on a Bluetooth device mid-switch: skip the check rather than wait.
const PROBE_TIMEOUT: Duration = Duration::from_secs(1);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const PUBLISH_TIMEOUT: Duration = Duration::from_secs(10);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);
/// How long a teardown waits for a device reopen in flight: `open_half`'s own 5 s limit plus a close.
const SETTLE_WAIT: Duration = Duration::from_secs(6);

/// Opening devices blocks (cpal + a possibly-flapping Bluetooth headset): never on an async worker.
async fn start_audio(
    cfg: &AudioConfig,
    shared: Arc<Shared>,
    raw_tx: processor::RawTx,
) -> Result<AudioIo, VoiceError> {
    let cfg = cfg.clone();
    tokio::task::spawn_blocking(move || AudioIo::start(&cfg, shared, raw_tx))
        .await
        .map_err(|e| VoiceError::Device(e.to_string()))
}

/// Open the devices while the room connects (neither needs the other): a join costs the slower
/// of the two, not their sum. If one fails, the other is undone: opened devices are dropped
/// (closing them), a connected room is closed (dropping a Room doesn't disconnect it). One
/// failing doesn't abandon the other midway (a half-done `Room::connect`); a cancelled join
/// drops both, so a connected room must be guarded on its own (`OpenRoom`).
async fn side_by_side<D, R, F>(
    devices: impl Future<Output = Result<D, VoiceError>>,
    room: impl Future<Output = Result<R, VoiceError>>,
    undo_room: impl FnOnce(R) -> F,
) -> Result<(D, R), VoiceError>
where
    F: Future<Output = ()>,
{
    match tokio::join!(devices, room) {
        (Ok(d), Ok(r)) => Ok((d, r)),
        (Err(e), Ok(r)) => {
            undo_room(r).await;
            Err(e)
        }
        (_, Err(e)) => Err(e), // opened devices (if any) drop here
    }
}

/// Closing a room (a trait so tests can stand in for a livekit `Room`).
trait CloseRoom: Send + Sync + 'static {
    fn close_room(&self) -> impl Future<Output = ()> + Send;
}

impl CloseRoom for Room {
    async fn close_room(&self) {
        // nothing to retry (the room is let go either way), but a bug report should show it
        if let Err(e) = self.close().await {
            if close_error_is_expected(&e) {
                tracing::debug!(error = %e, room = %self.name(), "voice: room close failed");
            } else {
                tracing::warn!(error = %e, room = %self.name(), "voice: room close failed");
            }
        }
    }
}

/// A close that found the room already closed (the old room after a voice self-heal: LiveKit
/// drops it once the next room joins with the same identity) is expected: logged at debug so it stays out of bug reports
/// (#793). Every other close error keeps its warning.
fn close_error_is_expected(e: &RoomError) -> bool {
    matches!(e, RoomError::AlreadyClosed)
}

/// A connected room that no session owns yet. A dropped livekit `Room` stays connected (its task
/// only ends on `close()`): others would see a ghost. So a guard dropped with its room still in
/// it (a cancelled join) closes the room in the background; `disarm` once a session owns it.
/// Its `InFlight` (from `connect_detached`) is held until the room is owned or closed, so the
/// next join waits for that close too.
struct OpenRoom<R: CloseRoom> {
    room: Option<Arc<R>>,
    in_flight: Option<InFlight>,
}

impl<R: CloseRoom> OpenRoom<R> {
    fn new(room: R) -> Self {
        Self {
            room: Some(Arc::new(room)),
            in_flight: None,
        }
    }

    /// Hold `in_flight` until the room is owned or closed.
    fn tracked(mut self, in_flight: InFlight) -> Self {
        self.in_flight = Some(in_flight);
        self
    }

    fn room(&self) -> &Arc<R> {
        self.room
            .as_ref()
            .expect("an OpenRoom holds its room until closed or disarmed")
    }

    /// Close it now (bounded wait).
    async fn close(mut self) {
        if let Some(room) = self.room.take() {
            let _ = tokio::time::timeout(CLOSE_TIMEOUT, room.close_room()).await;
        }
    }

    /// A session owns the room now (and closes it on leave): stop guarding it.
    fn disarm(mut self) {
        self.room.take();
    }
}

impl<R: CloseRoom> Drop for OpenRoom<R> {
    fn drop(&mut self) {
        if let Some(room) = self.room.take() {
            close_in_background(room, self.in_flight.take());
        }
    }
}

/// Close `room` without waiting for it (bounded by `CLOSE_TIMEOUT`); `in_flight` is held until
/// it is closed.
fn close_in_background<R: CloseRoom>(room: Arc<R>, in_flight: Option<InFlight>) {
    if let Ok(rt) = tokio::runtime::Handle::try_current() {
        rt.spawn(async move {
            let _in_flight = in_flight;
            if tokio::time::timeout(CLOSE_TIMEOUT, room.close_room())
                .await
                .is_err()
            {
                tracing::warn!("voice: room close timed out; dropping it");
            }
        });
    }
}

/// Held while a room connect (`connect_detached`), or the close of the room it connected, is
/// still in flight. Its `Connecting` is done once every clone is gone.
#[derive(Clone)]
struct InFlight {
    // only held: dropping the last clone closes the channel `Connecting` waits on
    _done: Arc<tokio::sync::watch::Sender<()>>,
}

impl InFlight {
    fn new() -> (Self, Connecting) {
        let (tx, rx) = tokio::sync::watch::channel(());
        (
            Self {
                _done: Arc::new(tx),
            },
            Connecting(rx),
        )
    }
}

/// A room connect running in a task of its own (`connect_detached`): done once it has
/// connected and its room is owned by a session or closed, or it failed.
#[derive(Clone)]
struct Connecting(tokio::sync::watch::Receiver<()>);

impl Connecting {
    async fn finished(mut self) {
        // the `InFlight`s hold the sender: closed = done
        while self.0.changed().await.is_ok() {}
    }
}

/// Run a room `connect` to completion in a task of its own, and hand its room over guarded.
/// A join cancelled meanwhile drops the receiving end; the task then closes the room as soon
/// as it connects. Dropping `Room::connect` midway instead (livekit 0.9.3) left its signal
/// connection open in tasks of livekit's own, with the participant listed until LiveKit timed
/// it out (~15 s); one whose peer connection came up just then was a ghost others saw.
fn connect_detached<R: CloseRoom, E: Send + 'static>(
    connect: impl Future<Output = Result<(R, E), VoiceError>> + Send + 'static,
) -> (
    impl Future<Output = Result<(OpenRoom<R>, E), VoiceError>>,
    Connecting,
) {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let (in_flight, done) = InFlight::new();
    tokio::spawn(async move {
        // guarded from here: a room left in the channel unreceived is closed by its guard
        let r = connect
            .await
            .map(|(room, events)| (OpenRoom::new(room).tracked(in_flight.clone()), events));
        if let Err(Ok((room, _))) = tx.send(r) {
            // Accepted cost: the connection came up, so LiveKit reports it joined and then
            // left (tens of ms apart), and the others in the channel see this user appear and
            // go again. The alternative, dropping the connect, kept them listed for ~15 s.
            tracing::info!("voice: a cancelled join's room connected; closing it");
            room.close().await;
        }
        drop(in_flight);
    });
    let connected = async move {
        rx.await
            .unwrap_or_else(|_| Err(VoiceError::Connect("the room connect stopped".into())))
    };
    (connected, done)
}

/// How many failed publishes in a row a rejoin may hand back to the rejoin loop before the call
/// ends (each hand-back restarts the loop's attempts: unbounded, it could cycle forever).
const PUBLISH_RETRIES: u32 = 2;

/// The call is over for this session, and its pipeline with it: no more mic into the room,
/// devices closed, receivers stopped. `pipeline_alive` cleared: the next join builds a fresh one.
fn stop_audio(
    pipeline_alive: &AtomicBool,
    shared: &Shared,
    io: &Mutex<Option<AudioIo>>,
    rx: &Mutex<RxTasks>,
) {
    stop_audio_keep_devices(pipeline_alive, shared, rx);
    io.lock().unwrap().take();
}

/// `stop_audio`, but the devices stay open in the pipeline: for whoever takes the dead session
/// over (a rejoin's `leave_locked(false)`, a join's `keep_if_usable`) to close with a wait, since
/// it opens the same (Bluetooth) devices next. Nothing is fed or played meanwhile.
fn stop_audio_keep_devices(pipeline_alive: &AtomicBool, shared: &Shared, rx: &Mutex<RxTasks>) {
    pipeline_alive.store(false, Ordering::SeqCst);
    shared.set_mic_sink(None);
    rx.lock().unwrap().clear();
}

/// LiveKit dropped the call (or we gave up on its reconnect): mark the session dead, stop its
/// audio (the next join builds a fresh pipeline), then `hand_over` it to the rejoin loop (true if
/// taken). Handed over, its devices are left for the rejoin to close with a wait; otherwise they
/// close now. A session already ended (left, or switched away from: its pipeline went on to the
/// next room) keeps its hands off the pipeline.
fn drop_call(
    alive: &AtomicBool,
    (pipeline_alive, shared): (&AtomicBool, &Shared),
    io: &Mutex<Option<AudioIo>>,
    rx: &Mutex<RxTasks>,
    hand_over: impl FnOnce() -> bool,
) -> Dropped {
    if !alive.swap(false, Ordering::SeqCst) {
        return Dropped::AlreadyOver;
    }
    stop_audio_keep_devices(pipeline_alive, shared, rx);
    if hand_over() {
        Dropped::HandedOver
    } else {
        io.lock().unwrap().take();
        Dropped::Ended
    }
}

/// What `drop_call` did, and so what the UI is told.
#[derive(Debug, PartialEq, Eq)]
enum Dropped {
    /// To the rejoin loop: "reconnecting".
    HandedOver,
    /// For good: "disconnected".
    Ended,
    /// Something else ended the session first (a leave, a switch, a rejoin replacing it, a failed
    /// publish) and reports it itself: a "disconnected" here would be a stray one (LiveKit says
    /// "disconnected" for our own close too), flashing mid-rejoin.
    AlreadyOver,
}

/// What the background mic publish needs to report how it went.
struct PublishWatch<R: CloseRoom> {
    alive: Arc<AtomicBool>,
    room: Arc<R>,
    events: EventSink,
    controls: Arc<Mutex<Controls>>,
    channel: ChannelId,
    /// A rejoin's session: (its epoch, the rejoin loop). A failed publish goes back there.
    rejoin: Option<(u64, Option<mpsc::UnboundedSender<u64>>)>,
    /// Failed rejoin publishes handed back in a row (the manager's `publish_retries`).
    retries: Arc<AtomicU32>,
}

/// What the publish loop does after a report.
#[derive(Debug, PartialEq, Eq)]
enum AfterPublish {
    Done,
    /// Still in the call, listen-only (#351): try the mic again after a while.
    Retry,
}

/// Tell the UI how the background mic publish went, once its join has shown "connected"
/// (`connected`: `Some` for the first report, which waits for it; dropped = the join never got
/// there: say nothing, its room guard closes the room; `None` = a retry, long since connected).
/// A session already torn down (`alive` cleared by a leave, a drop, or a rejoin replacing it) says
/// nothing either. A rejoin's failed publish goes back to the rejoin loop (still "reconnecting":
/// right after a drop is when a publish most likely times out), at most `PUBLISH_RETRIES` times in
/// a row; `teardown` stops its audio and the room is closed. Any other failed publish keeps the
/// call, listen-only (#351): the UI is told why, and the mic is tried again (`Retry`).
/// `Ok(false)`: not published, and not a failure (server muted, #140): the call is up, the mic not
/// live (#147).
async fn report_publish<R: CloseRoom>(
    published: Result<bool, String>,
    connected: Option<tokio::sync::oneshot::Receiver<()>>,
    w: &PublishWatch<R>,
    teardown: impl FnOnce(),
) -> AfterPublish {
    let first = connected.is_some();
    if let Some(connected) = connected
        && connected.await.is_err()
    {
        return AfterPublish::Done;
    }
    let state = |connection, channel_id, reason| VoiceEvent::State {
        channel_id,
        connection,
        controls: *w.controls.lock().unwrap(),
        reason,
    };
    let connected_stage = || {
        (w.events)(VoiceEvent::Stage {
            stage: JoinStage::Connected,
            attempt: None,
        })
    };
    let e = match published {
        Ok(live) => {
            // A leave clearing `alive` just after this check lets these two land right before its
            // "disconnected" (the leave's close comes first): harmless, the UI ends on that.
            if w.alive.load(Ordering::SeqCst) {
                // only a live session's publish ends a streak (not a late one from a dead session)
                w.retries.store(0, Ordering::SeqCst);
                if first {
                    connected_stage();
                }
                (w.events)(VoiceEvent::Mic {
                    live,
                    error: None,
                    retrying: false,
                });
            }
            return AfterPublish::Done;
        }
        Err(e) => e,
    };
    if !w.alive.load(Ordering::SeqCst) {
        return AfterPublish::Done;
    }
    if let Some((epoch, Some(dropped))) = &w.rejoin
        && w.retries.load(Ordering::SeqCst) < PUBLISH_RETRIES
    {
        if !w.alive.swap(false, Ordering::SeqCst) {
            return AfterPublish::Done;
        }
        teardown();
        let _ = tokio::time::timeout(CLOSE_TIMEOUT, w.room.close_room()).await;
        if dropped.send(*epoch).is_ok() {
            w.retries.fetch_add(1, Ordering::SeqCst);
            tracing::warn!(error = %e, "voice: publishing the mic failed; rejoining again");
            (w.events)(state(Connection::Reconnecting, Some(w.channel), None));
        } else {
            // no rejoin loop to hand it to (the app is closing): the call is over
            tracing::warn!(error = %e, "voice: publishing the mic failed; leaving");
            (w.events)(state(
                Connection::Disconnected,
                None,
                Some(EndReason::ConnectionLost),
            ));
        }
        return AfterPublish::Done;
    }
    // others can still be heard: stay, listen-only, and try the mic again (#351)
    tracing::warn!(error = %e, "voice: publishing the mic failed; listen-only, trying again");
    if first {
        connected_stage();
    }
    (w.events)(VoiceEvent::Mic {
        live: false,
        error: Some(format!("Couldn't send your mic: {e}")),
        retrying: true,
    });
    AfterPublish::Retry
}

/// Publish the mic and report it (`report_publish`); a failure that keeps the call listen-only is
/// tried again on a backoff (1 s, 2 s, 4 s … 30 s) until it's out or the session ends (#351).
async fn publish_until_out<R, F, Fut>(
    mut attempt: F,
    connected: tokio::sync::oneshot::Receiver<()>,
    w: &PublishWatch<R>,
    teardown: impl FnOnce(),
) where
    R: CloseRoom,
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<bool, String>>,
{
    let mut published = attempt().await;
    let (mut connected, mut teardown) = (Some(connected), Some(teardown));
    for n in 0u32.. {
        let after = report_publish(published, connected.take(), w, || {
            if let Some(t) = teardown.take() {
                t()
            }
        })
        .await;
        if after == AfterPublish::Done {
            return;
        }
        tokio::time::sleep(crate::backoff::backoff_delay(n, rand::random::<f64>())).await;
        if !w.alive.load(Ordering::SeqCst) {
            return;
        }
        published = attempt().await;
    }
}

/// Reopens the pipeline's devices (stays in the room). Stall recovery, device following and
/// settings changes can all want one: they take turns, and each reads the newest settings.
struct Reopener {
    cfg: Arc<Mutex<AudioConfig>>,
    io: Arc<Mutex<Option<AudioIo>>>,
    shared: Arc<Shared>,
    /// Into the mic processor; device (re)opens feed it. Dropping the last one ends the processor.
    raw_tx: processor::RawTx,
    alive: Arc<AtomicBool>,
    one_at_a_time: tokio::sync::Mutex<()>,
    /// Devices a switch couldn't open lately: following leaves them alone for a while.
    failed: Mutex<devices::FailedTargets>,
    /// How many reopens so far (diagnostics: following mustn't churn).
    count: std::sync::atomic::AtomicU32,
    /// A join connected while a reopen had the devices out, so it couldn't say what's missing:
    /// the watchdog says so once they're back, even if nothing changed (#362).
    gaps_owed: AtomicBool,
}

impl Reopener {
    /// Reopen `sides` (stays in the room). A side that fails goes back to the device it had, so
    /// the call keeps working audio; the error is still returned (a device picked in settings that
    /// won't open should say so).
    /// `targets`: the devices each side is meant to end up on, if known (a miss is remembered).
    async fn reopen(&self, sides: Sides, targets: devices::Targets) -> Result<(), VoiceError> {
        let _turn = self.one_at_a_time.lock().await;
        if !self.alive.load(Ordering::SeqCst) {
            return Ok(()); // left (or LiveKit dropped us) while waiting: nothing to open for
        }
        self.count.fetch_add(1, Ordering::Relaxed);
        let cfg = self.cfg.lock().unwrap().clone();
        let current = self.io.lock().unwrap().take();
        let (shared, raw_tx, alive) =
            (self.shared.clone(), self.raw_tx.clone(), self.alive.clone());
        // opening blocks (cpal, a flapping Bluetooth device): never on an async worker
        let reopened = tokio::task::spawn_blocking(move || {
            // nothing open (an earlier open failed outright): open both sides, keeping whichever works
            let (mut io, sides) = match current {
                Some(io) => (io, sides),
                None => (AudioIo::empty(shared, raw_tx), Sides::BOTH),
            };
            let r = io.reopen(&cfg, sides, || alive.load(Ordering::SeqCst));
            (Some(io), r)
        })
        .await;
        let (io, result) = match reopened {
            Ok(r) => r,
            Err(e) => (None, Err(anyhow::anyhow!("audio thread: {e}"))),
        };
        match io {
            Some(io) if self.alive.load(Ordering::SeqCst) => {
                tracing::info!(?sides, "voice: devices reopened");
                self.shared.watchdog.rearm(Instant::now());
                self.failed
                    .lock()
                    .unwrap()
                    .record(sides, &targets, &io.opened(), Instant::now());
                *self.io.lock().unwrap() = Some(io);
            }
            // the pipeline ended meanwhile: really close (a rejoin may open the same device next)
            Some(io) => {
                let _ = tokio::task::spawn_blocking(move || io.close()).await;
            }
            None => {}
        }
        result.map_err(|e| VoiceError::Device(e.to_string()))
    }

    /// The sides that aren't open and why; `None` while a reopen has the devices out.
    fn gaps(&self) -> Option<devices::DeviceGaps> {
        self.io.lock().unwrap().as_ref().map(|io| io.gaps())
    }

    /// Wait (bounded) until no reopen is in flight. Call after clearing `alive`: a reopen that
    /// finishes now closes what it opened instead of keeping it.
    async fn settle(&self) {
        if tokio::time::timeout(SETTLE_WAIT, self.one_at_a_time.lock())
            .await
            .is_err()
        {
            tracing::warn!("voice: a device reopen is still running; going ahead");
        }
    }

    /// Whether the devices should change (and why): the system default moved, or a chosen device
    /// is back. `None` also when the system was too slow to answer (a BT device mid-switch).
    async fn wants_switch(
        &self,
        probe: &mut Option<JoinHandle<DeviceProbe>>,
    ) -> Option<(&'static str, Sides, devices::Targets)> {
        let (opened, missing) = self
            .io
            .lock()
            .unwrap()
            .as_ref()
            .map(|io| (io.opened().clone(), io.gaps().sides()))?;
        let cfg = self.cfg.lock().unwrap().clone();
        let handle = match probe.take() {
            // still stuck from last time: don't pile up blocked threads
            Some(h) if !h.is_finished() => {
                *probe = Some(h);
                return None;
            }
            // finished late: use it (a couple of seconds old at most), or a slow machine
            // (lots of Sonar endpoints) would never get to act
            Some(h) => h,
            None => {
                let fallback = devices::on_fallback(&cfg, &opened);
                tokio::task::spawn_blocking(move || {
                    (
                        devices::default_device_names(),
                        fallback.then(devices::device_names),
                    )
                })
            }
        };
        let mut handle = handle;
        let (defaults, available) = match tokio::time::timeout(PROBE_TIMEOUT, &mut handle).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => return None,
            Err(_) => {
                tracing::debug!("voice: device check skipped (the system was slow to answer)");
                *probe = Some(handle);
                return None;
            }
        };
        let failed = self.failed.lock().unwrap();
        let now = Instant::now();
        if let Some((ins, outs)) = available {
            let targets = (cfg.input.clone(), cfg.output.clone());
            let back = devices::back_sides(&cfg, &opened, &ins, &outs);
            let back = failed.filter(back, &targets, now);
            if back.any() {
                return Some(("chosen device is back", back, targets));
            }
        }
        let moved = devices::moved_sides(&cfg, &opened, defaults.clone(), missing);
        let moved = failed.filter(moved, &defaults, now);
        moved
            .any()
            .then_some(("system default device changed", moved, defaults))
    }
}

/// (system defaults, all device names if needed)
type DeviceProbe = (
    (Option<String>, Option<String>),
    Option<(Vec<String>, Vec<String>)>,
);

/// What a call needs locally, room or no room: the devices, the mic processor (echo canceller,
/// noise model, gate) and the mixer. Kept across a channel switch, so a switch neither reopens
/// the devices nor reloads Strong's model; dropped on Leave (and given up when LiveKit drops us).
struct Pipeline {
    shared: Arc<Shared>,
    cfg: Arc<Mutex<AudioConfig>>,
    io: Arc<Mutex<Option<AudioIo>>>,
    reopener: Arc<Reopener>,
    real: bool,
    /// Cleared when dropped, on Leave, or when the call ended underneath it (devices closed).
    alive: Arc<AtomicBool>,
    /// Device watchdog and following: they outlive any one room.
    tasks: Vec<JoinHandle<()>>,
    /// A device stall was reported and hasn't recovered (the next room shows it again).
    stalled: Arc<AtomicBool>,
    /// The mic processor's thread: finished while the pipeline is alive = it crashed past its restarts (the
    /// watchdog says so, and the next join builds a fresh pipeline).
    processor: Arc<std::thread::JoinHandle<()>>,
}

impl Drop for Pipeline {
    fn drop(&mut self) {
        self.alive.store(false, Ordering::SeqCst);
        for t in &self.tasks {
            t.abort();
        }
        self.shared.set_mic_sink(None);
        self.io.lock().unwrap().take(); // closes the devices; the processor ends with its senders
    }
}

impl Pipeline {
    async fn build(
        cfg: &AudioConfig,
        mode: AudioMode,
        controls: Arc<Mutex<Controls>>,
        events: EventSink,
    ) -> Result<Self, VoiceError> {
        let shared = Shared::new(cfg, controls, PEER_BUFFER_MS);
        // devices → processor (denoise, gate) → the room's mic sink, once there is one
        let (raw_tx, processor) = processor::spawn(shared.clone());
        let processor = Arc::new(processor);
        let io = match mode {
            AudioMode::Real => start_audio(cfg, shared.clone(), raw_tx.clone()).await?,
            AudioMode::Null(rate) => AudioIo::start_null(rate, shared.clone(), raw_tx.clone()),
            AudioMode::SlowNull(rate, open) => {
                tokio::time::sleep(open).await;
                AudioIo::start_null(rate, shared.clone(), raw_tx.clone())
            }
        };
        let real = matches!(mode, AudioMode::Real);
        let alive = Arc::new(AtomicBool::new(true));
        let io = Arc::new(Mutex::new(Some(io)));
        let cfg = Arc::new(Mutex::new(cfg.clone()));
        let reopener = Arc::new(Reopener {
            cfg: cfg.clone(),
            io: io.clone(),
            shared: shared.clone(),
            raw_tx,
            alive: alive.clone(),
            one_at_a_time: tokio::sync::Mutex::new(()),
            failed: Default::default(),
            count: Default::default(),
            gaps_owed: AtomicBool::new(false),
        });
        let mut tasks = Vec::new();
        let stalled = Arc::new(AtomicBool::new(false));
        if real {
            let watch = (shared.clone(), reopener.clone(), stalled.clone());
            tasks.push(spawn_watchdog(watch, processor.clone(), events));
            tasks.push(spawn_follow(reopener.clone()));
        }
        Ok(Self {
            shared,
            cfg,
            io,
            reopener,
            real,
            alive,
            tasks,
            stalled,
            processor,
        })
    }

    /// New settings (a switch carries the join's settings; or Settings changed): processing
    /// changes live, a changed device reopens only its side.
    async fn adopt(&self, cfg: &AudioConfig) -> Result<(), VoiceError> {
        let changed = Sides::changed(&self.cfg.lock().unwrap(), cfg);
        self.shared.apply_config(cfg);
        self.shared.mix_in.set_level_voices(cfg.even_out_voices);
        *self.cfg.lock().unwrap() = cfg.clone();
        if changed.any() && self.real {
            let targets = (cfg.input.clone(), cfg.output.clone());
            self.reopener.reopen(changed, targets).await?;
        }
        Ok(())
    }

    /// Whether a join in `mode` can carry on with this pipeline (not if its call ended under it).
    fn usable_for(&self, mode: AudioMode) -> bool {
        self.alive.load(Ordering::SeqCst)
            && self.real == matches!(mode, AudioMode::Real)
            && self.io.lock().unwrap().is_some()
            && !self.processor.is_finished()
    }
}

/// The kept pipeline a join can go on with. A reopen in flight (devices taken out, so not
/// usable mid-way) is waited out first: it takes turns with this check (Settings' `adopt` too).
/// One that can't be used is let go before the join builds another: no reopen of it still
/// running, its devices closed (waited for: the new pipeline opens the same ones).
async fn keep_if_usable(kept: Option<Arc<Pipeline>>, mode: AudioMode) -> Option<Arc<Pipeline>> {
    let p = kept?;
    let turn = tokio::time::timeout(SETTLE_WAIT, p.reopener.one_at_a_time.lock()).await;
    let waited_out = turn.is_ok();
    let usable = waited_out && p.usable_for(mode);
    if !usable {
        // Cleared while still holding the turn: a reopen queued behind it then sees `alive` false
        // and opens nothing, so the settle below doesn't wait a whole one out (SETTLE_WAIT twice).
        // Its watchdog and following stop on `alive` too (Settings may still hold a handle on it).
        p.alive.store(false, Ordering::SeqCst);
    }
    drop(turn);
    if usable {
        return Some(p);
    }
    if waited_out {
        // a reopen that started since (the watchdog's, Settings') ends now: it closes what it opened
        p.reopener.settle().await;
    } else {
        // already waited SETTLE_WAIT: it closes what it opens once it's done
        tracing::warn!("voice: a device reopen is still running; not keeping its devices");
    }
    p.shared.set_mic_sink(None);
    let io = p.io.lock().unwrap().take();
    if let Some(io) = io {
        let _ = tokio::task::spawn_blocking(move || io.close()).await;
    }
    None
}

/// What the No mic chip says once the mic processor has crashed past its restarts.
const PROCESSOR_DOWN: &str =
    "Your mic stopped working after repeated errors. Leave and rejoin the call to get it back";

/// Reopen stalled devices (and say so if that doesn't help). Lives as long as the pipeline.
/// `stalled`: set while a reported stall lasts.
fn spawn_watchdog(
    (shared, reopener, stalled): (Arc<Shared>, Arc<Reopener>, Arc<AtomicBool>),
    processor: Arc<std::thread::JoinHandle<()>>,
    events: EventSink,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_millis(500));
        // after a slow reopen, carry on from now (a burst of catch-up ticks would judge the new
        // streams at once)
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut stall = devices::StallPolicy::default();
        let (mut gap_retry, mut notice) =
            (devices::GapRetry::default(), devices::GapNotice::default());
        let mut processor_down = false;
        loop {
            tick.tick().await;
            if !reopener.alive.load(Ordering::SeqCst) {
                break;
            }
            // the mic processor crashed past its restarts: nothing reaches the room any more. Say so (the No mic
            // chip); leaving or switching channels builds a fresh pipeline (`usable_for`).
            if !processor_down && processor.is_finished() {
                processor_down = true;
                tracing::error!(
                    "voice: the mic processor is gone; the mic is off until you rejoin"
                );
                events(VoiceEvent::Mic {
                    live: false,
                    error: Some(PROCESSOR_DOWN.into()),
                    retrying: false,
                });
            }
            let now = Instant::now();
            // a side that isn't open (#351) has no callbacks: tried again on its own clock, never
            // reported as a stall. Unknown (`None`) while a reopen has the devices out.
            let gaps = reopener.gaps();
            // taken only once there's something to tell
            let owed = gaps.is_some() && reopener.gaps_owed.swap(false, Ordering::SeqCst);
            if let Some(g) = notice.check(gaps.as_ref(), owed) {
                events(VoiceEvent::DeviceGaps(g));
            }
            let missing = gaps.as_ref().map(|g| g.sides()).unwrap_or_default();
            if gap_retry.due(missing.any(), now) {
                tracing::info!(?missing, "voice: trying a missing device again");
                let _ = reopener.reopen(missing, (None, None)).await;
                continue;
            }
            let quiet = shared.watchdog.stalled_sides(now).minus(missing);
            match stall.check(quiet.any(), now) {
                None => {}
                Some(devices::StallAction::Report) => {
                    tracing::error!("audio device still stalled after reopening");
                    stalled.store(true, Ordering::SeqCst);
                    events(VoiceEvent::DeviceStalled);
                }
                Some(devices::StallAction::Recovered) => {
                    tracing::info!("voice: audio device recovered");
                    stalled.store(false, Ordering::SeqCst);
                    events(VoiceEvent::DeviceRecovered);
                }
                Some(devices::StallAction::Reopen) => {
                    let mut sides = shared.watchdog.stalled_sides(Instant::now()).minus(missing);
                    if !sides.any() {
                        // recovered meanwhile: be thorough anyway (what's open)
                        sides = Sides::BOTH.minus(missing);
                    }
                    tracing::warn!(?sides, "audio device stalled; reopening");
                    let _ = reopener.reopen(sides, (None, None)).await;
                }
            }
        }
    })
}

/// Follow the system default device / a returning chosen device (own task: enumeration can
/// block, and must not stall the watchdog).
fn spawn_follow(reopener: Arc<Reopener>) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(FOLLOW_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let (mut debounce, mut probe) = (devices::Debounce::default(), None);
        loop {
            tick.tick().await;
            if !reopener.alive.load(Ordering::SeqCst) {
                break;
            }
            let switch = reopener.wants_switch(&mut probe).await;
            if debounce.confirm(switch.as_ref().map(|(_, sides, _)| *sides))
                && let Some((reason, sides, targets)) = switch
            {
                tracing::info!(reason, ?sides, "voice: switching devices");
                let _ = reopener.reopen(sides, targets).await;
            }
        }
    })
}

impl Serialize for VoiceError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

#[derive(Clone, Copy, Debug)]
pub enum AudioMode {
    Real,
    /// No devices (tests / headless): mixer pulled on a timer at this rate.
    Null(u32),
    /// `Null` that takes this long to open (tests: a slow device open during a join).
    #[doc(hidden)]
    SlowNull(u32, Duration),
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Connection {
    Connecting,
    Connected,
    Reconnecting,
    Disconnected,
}

/// Where a join is, for the UI's progress copy. `Disconnected` and LiveKit's own reconnecting
/// stay `State` events.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum JoinStage {
    RequestingAccess,
    Connecting,
    StartingAudio,
    Connected,
    Reconnecting,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum VoiceEvent {
    /// A join stage; `attempt` numbers a rejoin (1-based).
    Stage {
        stage: JoinStage,
        attempt: Option<u32>,
    },
    /// Ping, jitter, loss and connection type, while the status panel is open.
    Link(linkstats::LinkReport),
    State {
        channel_id: Option<ChannelId>,
        connection: Connection,
        controls: Controls,
        /// Why the call ended by itself (#352): only on a "disconnected" nobody chose.
        reason: Option<EndReason>,
    },
    Speaking {
        user_ids: Vec<String>,
    },
    /// Per-speaker loudness 0..1 for the reactive rings (#651): only for people speaking, only while
    /// a ring watches; one `{}` when the last one stops.
    SpeakingLevels {
        levels: BTreeMap<String, f32>,
    },
    Quality {
        user_id: String,
        quality: String,
    },
    Levels {
        mic: f32,
        speaker: f32,
        /// Whether the voice gate is letting your mic through right now.
        gate_open: bool,
    },
    /// Which noise suppression is actually running (Strong may be loading or have fallen back).
    NoiseSuppression {
        active: denoise::NsLevel,
        note: Option<String>,
    },
    /// What echo cancellation is doing for the output now (#172): the settings page says what
    /// Auto decided and why.
    Echo {
        mode: echo::EchoMode,
        running: bool,
        output: echo::Output,
    },
    DeviceStalled,
    DeviceRecovered,
    /// The devices that aren't open, and why (#351): no mic = listen-only, no speakers = nothing
    /// plays. Sent on joining and whenever it changes (a missing side is tried again).
    DeviceGaps(devices::DeviceGaps),
    /// Our unmuted mic is delivering nothing but digital silence (or is again delivering sound).
    MicSilent {
        silent: bool,
    },
    /// The raw mic input keeps clipping (or has stopped: #591): Voice settings asks for a lower input level at the
    /// source. Debounced (`miclevels::ClipHint`), sent on each change.
    MicClipping {
        clipping: bool,
    },
    /// AEC3 keeps hearing a strong echo of the speakers while others talk (or has stopped: #565):
    /// the call shows "Echo detected", suggesting headphones or a lower speaker volume. Debounced
    /// (`echohint::EchoHint`), sent on each change.
    EchoDetected {
        detected: bool,
    },
    /// What you send has stayed well below normal speech while you talk, with Automatic gain
    /// control off (or has stopped: #783): the call offers to turn AGC on. Debounced
    /// (`quiethint::QuietHint`), sent on each change.
    MicQuiet {
        quiet: bool,
    },
    /// Someone's audio stalled and the self-heal won't fix it: an earlier heal didn't help, or one
    /// ran too recently (#793). The call offers "Can't hear someone? Rejoin". Sent each time a
    /// stall is left unhealed; the UI shows it once per call.
    HealGaveUp,
    /// We've been talking into a muted mic (reported to the server for The Doos badge).
    MutedTalk,
    /// We're talking into our own muted mic: the UI plays the "you're muted" sound (#252). Its own,
    /// shorter clock than `MutedTalk`; never while deafened.
    MutedCue,
    /// Whether our mic is in the room. "Connected" comes first; the publish follows ~1 RTT later.
    /// A failed publish ends the call (`error` says why).
    Mic {
        live: bool,
        error: Option<String>,
        /// The core is still trying to get the mic back by itself (a failed publish, #351); false once
        /// nothing will (the mic processor gave up: only a rejoin helps), and when there's no error.
        retrying: bool,
    },
}

pub type EventSink = Arc<dyn Fn(VoiceEvent) + Send + Sync>;

/// Echo cancellation's decision, if it changed (#172).
pub(crate) fn echo_update(shared: &Shared) -> Option<VoiceEvent> {
    shared.take_echo_status_change().map(|s| VoiceEvent::Echo {
        mode: s.mode,
        running: s.running,
        output: s.output,
    })
}

/// This tick's meter update, if a meter is on screen (each one is a JSON eval in the webview: 10 a
/// second for a whole call otherwise). The levels are taken either way, so a meter that opens
/// mid-call starts from the last 100 ms, not an average over the call so far.
fn meter_update(shared: &Shared) -> Option<VoiceEvent> {
    let (mic, speaker) = shared.take_levels();
    let shown = devices::relock(&shared.controls).meters_shown();
    shown.then(|| VoiceEvent::Levels {
        mic,
        speaker,
        gate_open: shared.gate_open.load(Ordering::Relaxed),
    })
}

/// `R`: the room (a stand-in in tests).
struct Session<R: CloseRoom = Room> {
    channel: ChannelId,
    room: Arc<R>,
    /// Devices, processor and mixer: handed to the next room on a switch.
    pipeline: Arc<Pipeline>,
    rx: Arc<Mutex<RxTasks>>,
    /// Cleared when LiveKit disconnects us for good: the session is then torn down.
    alive: Arc<AtomicBool>,
    /// Set while a self-heal connects this call's next room (#217): LiveKit dropping this one for
    /// it is no lost call, and nothing of the shared pipeline may be stopped.
    handing_over: Arc<AtomicBool>,
    /// Unique per session: a heal asked for by an earlier session stands down (#217).
    id: u64,
    tasks: Vec<JoinHandle<()>>,
}

impl<R: CloseRoom> Drop for Session<R> {
    fn drop(&mut self) {
        for t in &self.tasks {
            t.abort();
        }
    }
}

impl<R: CloseRoom> Session<R> {
    /// Leave this room for another one: stop feeding it and playing its people, close it in the
    /// background (others may see us in both rooms for about a round trip) and report nothing
    /// (the switch goes straight to connecting the next room). The pipeline is handed back for
    /// the next room: its devices stay open.
    async fn detach(self) -> Arc<Pipeline> {
        tracing::info!(channel = %self.channel, "voice: leaving for another channel");
        self.alive.store(false, Ordering::SeqCst);
        let pipeline = self.pipeline.clone();
        pipeline.shared.set_mic_sink(None);
        self.rx.lock().unwrap().clear();
        pipeline.shared.mix_in.clear();
        if !pipeline.alive.load(Ordering::SeqCst) {
            // the call already ended under it (it won't be reused): a reopen in flight must
            // finish closing before the next join opens the same (Bluetooth) device
            pipeline.reopener.settle().await;
        }
        let room = self.room.clone();
        // its tasks stop here: our own close must not look like LiveKit dropping us (a rejoin)
        drop(self);
        close_in_background(room, None);
        pipeline
    }

    /// A self-heal (#217): this session keeps running (mic out, people heard) while the next room
    /// connects on a new WebRTC runtime with the same pipeline; LiveKit then drops this one for the
    /// same identity, and the caller closes it, so the mic's gap is the next publish. A heal whose
    /// connect fails before that leaves this call as it was.
    /// Called once the next room is connected and owns the pipeline: only this session's own
    /// tasks and receivers stop (the mixer, mic sink and devices are the new session's now).
    fn detach_for_heal(self) -> Arc<R> {
        tracing::info!(channel = %self.channel, "voice: self-heal: the old room is let go");
        self.alive.store(false, Ordering::SeqCst);
        self.rx.lock().unwrap().clear();
        let room = self.room.clone();
        // its tasks stop here
        drop(self);
        room
    }

    /// Tear this session down for good: out of its room, devices closed, the pipeline with it.
    /// `announce` (the user's Leave): out of the room first, then wait out a reopen in flight
    /// (up to `SETTLE_WAIT`), and don't wait on the devices. Otherwise (a rejoin, which opens the
    /// same devices next) wait out the reopen first and for the devices to really close.
    async fn end(self, announce: bool) {
        // first: a reopen in flight must not open devices for a session that's gone
        self.alive.store(false, Ordering::SeqCst);
        let p = self.pipeline.clone();
        p.alive.store(false, Ordering::SeqCst);
        p.shared.set_mic_sink(None);
        if !announce {
            p.reopener.settle().await;
        }
        if tokio::time::timeout(CLOSE_TIMEOUT, self.room.close_room())
            .await
            .is_err()
        {
            tracing::warn!("voice: room close timed out; dropping it");
        }
        if announce {
            p.reopener.settle().await;
        }
        self.rx.lock().unwrap().clear();
        let io = p.io.lock().unwrap().take();
        if let Some(io) = io {
            if announce {
                drop(io); // the user's Leave: don't wait on the devices
            } else {
                // a rejoin opens the same devices next: wait until these are really closed
                let _ = tokio::task::spawn_blocking(move || io.close()).await;
            }
        }
        drop((self, p)); // the pipeline goes with the session: the processor ends
    }
}

/// A joined session, the guard on its room (until the session is stored), and the signal that
/// "connected" has been shown (the background mic publish reports only after it).
type Connected = (Session, OpenRoom<Room>, tokio::sync::oneshot::Sender<()>);

/// The user's last join, kept so a dropped call can be rejoined with the same settings.
#[derive(Clone)]
struct JoinArgs {
    api: Api,
    token: String,
    channel: ChannelId,
    cfg: AudioConfig,
    mode: AudioMode,
}

/// How a rejoin ended.
enum Rejoined {
    Yes,
    /// The user left or joined something else meanwhile: their action reported its own state.
    Superseded,
    /// Out of attempts, or refused for good: the call is over, and this is why (#352).
    GaveUp(EndReason),
}

/// What [`VoiceManager::report_view`] read (fields `None` where it couldn't say).
#[derive(Debug, Clone, Default)]
pub struct ReportView {
    /// `in_call`, `not_in_call` or `busy` (the session lock was held too long to wait for).
    pub state: &'static str,
    pub cfg: Option<AudioConfig>,
    pub ns: Option<devices::NsStatus>,
    pub echo: Option<devices::EchoStatus>,
    /// The channel's bitrate setting (0 = Default) and the mic's resulting cap.
    pub mic_kbps: Option<u32>,
    pub mic_max_bps: Option<u64>,
    pub input: Option<devices::OpenedFormat>,
    pub output: Option<devices::OpenedFormat>,
}

impl ReportView {
    fn state(state: &'static str) -> Self {
        Self {
            state,
            ..Default::default()
        }
    }
}

pub struct VoiceManager {
    /// Serialises join/leave: two fast clicks can't leave a ghost connection behind.
    op: tokio::sync::Mutex<()>,
    /// Cancels an in-flight join (Leave must never queue behind a stuck connect).
    /// (which join, its cancel). Its lock also covers bumping `epoch`, so a rejoin's epoch check
    /// and its taking this slot are one step a user's join/leave can't land in between.
    pending_join: Mutex<Option<(u64, tokio::sync::oneshot::Sender<()>)>>,
    /// Numbers joins, so a join only ever clears its own `pending_join`.
    join_seq: std::sync::atomic::AtomicU64,
    session: tokio::sync::Mutex<Option<Session>>,
    /// One source of truth, shared with the audio callbacks. Survives across sessions (stay muted
    /// when switching channels, like Discord).
    controls: Arc<Mutex<Controls>>,
    /// Per-user volume (0..=200 %), keyed by user id.
    volumes: Arc<Mutex<HashMap<String, u16>>>,
    /// The volume mixer's level per kind of call audio (Calls × Voices, Calls × Streams); kept
    /// for the app's life and handed to every call's mixer. Missing = 100 %.
    kind_gains: Mutex<HashMap<SourceKind, f32>>,
    events: EventSink,
    /// The current session's `alive` (cleared on leave or when LiveKit drops us): the truth for
    /// "in voice", readable without the session lock.
    live: Mutex<Option<Arc<AtomicBool>>>,
    /// The join token fetched while hovering a voice channel.
    tokens: tokens::TokenCache,
    /// WebRTC's runtime (peer-connection factory and its threads), kept for the app's life:
    /// LiveKit only holds it weakly, so it was rebuilt on every join after a leave. Replaced
    /// only by a self-heal (#217).
    lk: Arc<Mutex<Option<Arc<LkRuntime>>>>,
    /// Self-heal (#217): the rate limit and whether the last heal helped, for the app run.
    healer: Arc<Mutex<heal::Healer>>,
    /// When a stalled track is healed, and how often (a field so tests can shorten it).
    heal_timing: heal::Timing,
    /// Stalled tracks to heal → `run_rejoins` (None until that loop runs: no heals).
    heal_tx: Mutex<Option<mpsc::UnboundedSender<HealRequest>>>,
    /// Numbers sessions (`Session::id`).
    session_seq: AtomicU64,
    /// Heals started, and runtimes built by them (diagnostics, tests).
    heal_count: AtomicU32,
    rebuilds: AtomicU32,
    /// Stalled tracks resubscribed (diagnostics, tests).
    resubscribes: Arc<AtomicU32>,
    /// Shared or watched streams hold a heal back (`set_streams_in_use`).
    streams_in_use: Mutex<Option<StreamsInUse>>,
    /// Tests: 1 drops every received voice frame until the runtime is rebuilt, 2 on every runtime.
    dead_receive: Arc<std::sync::atomic::AtomicU8>,
    /// Tests: the next self-heal's connect fails.
    fail_heal_connect: AtomicBool,
    /// Bumped by every user join/leave: a rejoin for an older one stands down.
    epoch: std::sync::atomic::AtomicU64,
    /// What the user last joined (the rejoin target); cleared on Leave.
    last_join: Mutex<Option<JoinArgs>>,
    /// Calls LiveKit dropped for good → `run_rejoins` (None until that loop runs: no rejoins).
    dropped_tx: Mutex<Option<mpsc::UnboundedSender<u64>>>,
    /// The channel being rejoined right now (the UI shows "reconnecting" for it).
    rejoining: Mutex<Option<ChannelId>>,
    rejoin_count: std::sync::atomic::AtomicU32,
    /// Failed mic publishes a rejoin handed back to the rejoin loop in a row (capped by
    /// `PUBLISH_RETRIES`); reset by a published mic and by the user's own join.
    publish_retries: Arc<AtomicU32>,
    /// Scales the rejoin backoff (1 s in production; small in tests).
    rejoin_unit: Duration,
    /// How long LiveKit may stay "reconnecting" before we rejoin ourselves (a field so tests can
    /// shorten it).
    reconnect_give_up: Duration,
    /// Bumped on every real network change (netwatch, #355): each call and the rejoin loop watch it.
    net: tokio::sync::watch::Sender<u64>,
    /// Whether calls play out (`Controls::playout_on`: not deafened by you or the server), as the
    /// last toggle left it. Each call's room loop watches it to pause or resume the remote audio
    /// at the SFU (#744).
    playout: tokio::sync::watch::Sender<bool>,
    /// Network-change rejoins/reconnects at most once per `netreact::MIN_GAP`, across calls.
    net_limit: Arc<netreact::Limiter>,
    /// Audio pipelines built so far (a switch reuses the one it has).
    built: AtomicU64,
    /// Link figures for the status panel (reported only while it is open).
    link: Arc<linkstats::LinkState>,
    /// The last join's room connect, which runs on if the join is cancelled (and closes its
    /// room once connected). The next connect waits for it: LiveKit lets a later join of the
    /// same identity replace the earlier one, so a stale connect landing last would kick it.
    connecting: Mutex<Option<Connecting>>,
    /// Each voice channel's bitrate as the UI last said (kbps, 0 = Default, #75), shared with that
    /// channel's call: every mic publish there reads it.
    bitrates: Mutex<HashMap<ChannelId, MicKbps>>,
    /// The latest call's mic, for changing its bitrate live; set before it's published.
    mic: Mutex<Option<MicHandle>>,
}

/// A channel's bitrate in kbps (0 = Default), shared by the manager and that channel's call (#75).
type MicKbps = Arc<AtomicU32>;

/// A call's mic, for a live bitrate change (#75).
#[derive(Clone)]
struct MicHandle {
    channel: ChannelId,
    track: LocalAudioTrack,
    /// Held through every publish of it: a change waits for one in flight, then sees the truth.
    out: MicOut,
    /// The call's (cleared once it's over).
    alive: Arc<AtomicBool>,
    /// Its channel's bitrate, as every publish of it reads it.
    kbps: MicKbps,
}

impl VoiceManager {
    pub fn new(events: EventSink) -> Self {
        Self {
            op: tokio::sync::Mutex::new(()),
            pending_join: Mutex::new(None),
            join_seq: Default::default(),
            session: tokio::sync::Mutex::new(None),
            controls: Arc::new(Mutex::new(Controls::default())),
            volumes: Arc::new(Mutex::new(HashMap::new())),
            kind_gains: Mutex::new(HashMap::new()),
            events,
            live: Mutex::new(None),
            tokens: Default::default(),
            lk: Default::default(),
            healer: Default::default(),
            heal_timing: heal::Timing::default(),
            heal_tx: Mutex::new(None),
            session_seq: Default::default(),
            heal_count: Default::default(),
            rebuilds: Default::default(),
            resubscribes: Default::default(),
            streams_in_use: Mutex::new(None),
            dead_receive: Default::default(),
            fail_heal_connect: Default::default(),
            epoch: Default::default(),
            last_join: Mutex::new(None),
            dropped_tx: Mutex::new(None),
            rejoining: Mutex::new(None),
            rejoin_count: Default::default(),
            publish_retries: Default::default(),
            rejoin_unit: Duration::from_secs(1),
            reconnect_give_up: rejoin::RECONNECT_GIVE_UP,
            net: tokio::sync::watch::Sender::new(0),
            playout: tokio::sync::watch::Sender::new(true),
            net_limit: Default::default(),
            built: Default::default(),
            link: Default::default(),
            connecting: Mutex::new(None),
            bitrates: Default::default(),
            mic: Mutex::new(None),
        }
    }

    /// `channel`'s bitrate, shared with its calls (#75).
    fn bitrate_of(&self, channel: ChannelId) -> MicKbps {
        self.bitrates
            .lock()
            .unwrap()
            .entry(channel)
            .or_default()
            .clone()
    }

    /// A voice channel's bitrate (`kbps`, None = Default, #75), from its channel data: on joining
    /// it, and whenever it changes. A call in that channel changes its mic's bitrate at once (no
    /// republish); a mic still being published goes out at it. Whether a call there has it now.
    pub async fn set_channel_bitrate(&self, channel: ChannelId, kbps: Option<u32>) -> bool {
        self.bitrate_of(channel)
            .store(kbps.unwrap_or(0), Ordering::SeqCst);
        let mic = self.mic.lock().unwrap().clone();
        let Some(mic) = mic.filter(|m| m.channel == channel && m.alive.load(Ordering::SeqCst))
        else {
            return false;
        };
        let out = mic.out.lock().await;
        if !*out {
            // not out yet (or server muted): its publish reads the new bitrate
            return true;
        }
        // read again under the lock: of two changes landing together, the later one stays on the mic
        let kbps = mic.kbps.load(Ordering::SeqCst);
        match set_mic_bitrate(&mic.track, kbps) {
            Ok(()) => {
                tracing::info!(kbps, "voice: mic bitrate changed");
                true
            }
            Err(e) => {
                tracing::warn!(error = %e, kbps, "voice: changing the mic bitrate failed");
                false
            }
        }
    }

    /// Tests: give up on LiveKit's own reconnect after `after` instead of `RECONNECT_GIVE_UP`.
    #[doc(hidden)]
    pub fn with_reconnect_give_up(mut self, after: Duration) -> Self {
        self.reconnect_give_up = after;
        self
    }

    /// Pipelines built by this manager (tests: a switch must reuse the one it has).
    pub fn pipelines_built(&self) -> u64 {
        self.built.load(Ordering::Relaxed)
    }

    /// Hovering a voice channel: fetch its join token now, so a click right after doesn't wait
    /// a round trip for it.
    pub fn prefetch(&self, api: &Api, token: &str, channel: ChannelId) {
        self.tokens.prefetch(api, token, channel, Instant::now());
        self.warm_runtime();
    }

    /// Build WebRTC's runtime if needed, and keep it.
    pub fn keep_runtime(&self) {
        keep(&self.lk);
    }

    /// Same, on the blocking pool (it takes tens of ms): for a hover, ahead of the click.
    pub fn warm_runtime(&self) {
        if self.lk.lock().unwrap().is_some() {
            return; // already warm: every hover after the first lands here
        }
        let lk = self.lk.clone();
        tokio::task::spawn_blocking(move || keep(&lk));
    }

    /// Self-heal (#217): a new WebRTC runtime (factory, threads, audio device) for the next
    /// room, as an app restart gave. The old one lives on until its last room lets go of it; it
    /// is handed back for `keep_or_reinstate`.
    async fn rebuild_runtime(&self) -> Option<Arc<LkRuntime>> {
        let lk = self.lk.clone();
        let old =
            tokio::task::spawn_blocking(move || lk.lock().unwrap().replace(LkRuntime::fresh()))
                .await
                .ok()
                .flatten();
        self.rebuilds.fetch_add(1, Ordering::Relaxed);
        // tests: a dead receive that a rebuild fixes ends here
        let _ = self
            .dead_receive
            .compare_exchange(1, 0, Ordering::SeqCst, Ordering::SeqCst);
        old
    }

    /// After a self-heal's connect: the new runtime stays (`healed`), or the old one is put back
    /// for the call that goes on with it, so nothing new starts on the other factory.
    fn keep_or_reinstate(&self, old: Option<Arc<LkRuntime>>, healed: bool) {
        let drop_it = match old {
            Some(old) if !healed => {
                LkRuntime::reinstate(&old);
                self.lk.lock().unwrap().replace(old)
            }
            old => old,
        };
        // a factory joins its threads when its last holder drops it: off the async workers
        if let Some(rt) = drop_it {
            tokio::task::spawn_blocking(move || drop(rt));
        }
    }

    /// Asked before a self-heal (#217): is a stream shared or watched?
    pub fn set_streams_in_use(&self, f: StreamsInUse) {
        *self.streams_in_use.lock().unwrap() = Some(f);
    }

    /// Self-heals started in this run (#217).
    pub fn heals(&self) -> u32 {
        self.heal_count.load(Ordering::Relaxed)
    }

    /// WebRTC runtimes a self-heal built (#217).
    pub fn runtime_rebuilds(&self) -> u32 {
        self.rebuilds.load(Ordering::Relaxed)
    }

    /// Stalled tracks resubscribed in this run (#217).
    pub fn track_resubscribes(&self) -> u32 {
        self.resubscribes.load(Ordering::Relaxed)
    }

    /// A self-heal didn't help, so this run heals no more (#217).
    pub fn self_heal_given_up(&self) -> bool {
        self.healer.lock().unwrap().given_up()
    }

    /// Tests: heal a track stalled for `after`, at most once per `every`.
    #[doc(hidden)]
    pub fn with_self_heal(mut self, after: Duration, every: Duration) -> Self {
        self.heal_timing = heal::Timing { after, every };
        self.healer = Arc::new(Mutex::new(heal::Healer::new(every)));
        self
    }

    /// Tests: the next self-heal's connect fails (before LiveKit sees it).
    #[doc(hidden)]
    pub fn fail_next_heal_connect(&self) {
        self.fail_heal_connect.store(true, Ordering::SeqCst);
    }

    /// Tests: WebRTC stops handing over received voice frames until the runtime is rebuilt, or for
    /// good (`for_good`). Packets keep arriving.
    #[doc(hidden)]
    pub fn simulate_dead_receive(&self, for_good: bool) {
        self.dead_receive
            .store(if for_good { 2 } else { 1 }, Ordering::SeqCst);
    }

    /// Signed out: no token of this session may be used by the next.
    pub fn forget_tokens(&self) {
        self.tokens.clear();
    }

    fn emit_stage(&self, stage: JoinStage, attempt: Option<u32>) {
        (self.events)(VoiceEvent::Stage { stage, attempt });
    }

    fn emit_state(&self, channel: Option<ChannelId>, connection: Connection) {
        (self.events)(VoiceEvent::State {
            channel_id: channel,
            connection,
            controls: *self.controls.lock().unwrap(),
            reason: None,
        });
    }

    /// The call ended by itself, and why (#352).
    fn emit_ended(&self, reason: EndReason) {
        (self.events)(VoiceEvent::State {
            channel_id: None,
            connection: Connection::Disconnected,
            controls: *self.controls.lock().unwrap(),
            reason: Some(reason),
        });
    }

    /// Join `channel`, leaving any current room first (one voice connection per client).
    pub async fn join(
        &self,
        api: &Api,
        token: &str,
        channel: ChannelId,
        cfg: AudioConfig,
        mode: AudioMode,
    ) -> Result<(), VoiceError> {
        {
            // the user's choice: supersedes any rejoin in progress
            let _pending = self.pending_join.lock().unwrap();
            self.epoch.fetch_add(1, Ordering::SeqCst);
            self.publish_retries.store(0, Ordering::SeqCst);
            *self.last_join.lock().unwrap() = Some(JoinArgs {
                api: api.clone(),
                token: token.to_string(),
                channel,
                cfg: cfg.clone(),
                mode,
            });
        }
        self.join_inner(api, token, channel, cfg, mode, None).await
    }

    /// `rejoin_of`: Some(epoch) for an automatic rejoin. It stands down if the user acted since,
    /// and it reports "reconnecting" instead of "connecting"/"disconnected".
    async fn join_inner(
        &self,
        api: &Api,
        token: &str,
        channel: ChannelId,
        cfg: AudioConfig,
        mode: AudioMode,
        rejoin_of: Option<Rejoin>,
    ) -> Result<(), VoiceError> {
        let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
        let id = self.join_seq.fetch_add(1, Ordering::Relaxed) + 1;
        {
            let mut pending = self.pending_join.lock().unwrap();
            if let Some(r) = rejoin_of {
                // stale (the user acted since), or a join of the user's is still going: stand
                // down, never cancel it
                if r.epoch != self.epoch.load(Ordering::SeqCst) || pending.is_some() {
                    return Err(VoiceError::Cancelled);
                }
            }
            // a newer join supersedes an older pending one
            if let Some((_, old)) = pending.replace((id, cancel_tx)) {
                let _ = old.send(());
            }
        }
        let _op = self.op.lock().await;
        if rejoin_of.is_some_and(|r| r.epoch != self.epoch.load(Ordering::SeqCst)) {
            self.clear_pending_join(id);
            return Err(VoiceError::Cancelled); // the user left or switched while we waited
        }
        let heal = rejoin_of.is_some_and(|r| r.heal.is_some());
        // a self-heal's call, which runs on until the next room is up (#217)
        let mut handing_over = None;
        let mut old_runtime = None;
        let mut cfg = cfg;
        // a switch carries the devices, processor and noise model over to the next room
        let kept = match rejoin_of {
            Some(Rejoin {
                heal: Some(healing),
                ..
            }) => {
                let current = {
                    let s = self.session.lock().await;
                    s.as_ref()
                        .filter(|s| s.alive.load(Ordering::SeqCst) && s.id == healing)
                        .map(|s| (s.pipeline.clone(), s.handing_over.clone()))
                };
                let Some((pipeline, flag)) = current else {
                    // the call ended or moved on meanwhile: nothing to heal
                    self.clear_pending_join(id);
                    return Err(VoiceError::Cancelled);
                };
                // no stream connection may start from here; one already there holds the heal back
                REBUILDING_RUNTIME.store(true, Ordering::SeqCst);
                let streams = self.streams_in_use.lock().unwrap().clone();
                if streams.is_some_and(|in_use| in_use()) {
                    tracing::warn!("voice: self-heal: not while a stream is shared or watched");
                    self.clear_pending_join(id);
                    return Err(VoiceError::Cancelled);
                }
                flag.store(true, Ordering::SeqCst);
                handing_over = Some(flag);
                // the pipeline as it is now (settings changed during the call included): nothing reopens
                cfg = pipeline.cfg.lock().unwrap().clone();
                old_runtime = self.rebuild_runtime().await;
                Some(pipeline)
            }
            Some(_) => {
                // the dead session's devices are opened again next: wait until they're closed
                self.leave_locked(false).await;
                None
            }
            None => self.detach_locked().await,
        };
        tracing::info!(%channel, rejoin = rejoin_of.is_some(), heal, "voice: joining");
        // a self-heal is quiet: the UI stays "connected" (#217)
        if !heal {
            let trying = if rejoin_of.is_some() {
                Connection::Reconnecting
            } else {
                Connection::Connecting
            };
            self.emit_state(Some(channel), trying);
        }
        if rejoin_of.is_none() {
            self.emit_stage(JoinStage::RequestingAccess, None);
        }
        let started = Instant::now();
        // the room stays guarded until the session holding it is stored
        let outcome = if heal && self.fail_heal_connect.swap(false, Ordering::SeqCst) {
            Err(VoiceError::Connect("simulated".into()))
        } else {
            tokio::select! {
                r = self.connect(api, token, channel, cfg, mode, rejoin_of.is_some(), kept) => r,
                _ = cancel_rx => Err(VoiceError::Cancelled),
            }
        };
        self.clear_pending_join(id);
        if heal {
            self.keep_or_reinstate(old_runtime, outcome.is_ok());
        }
        let elapsed_ms = started.elapsed().as_millis() as u64;
        match &outcome {
            Ok(_) => tracing::info!(elapsed_ms, "voice: joined"),
            Err(e) => tracing::warn!(error = %e, elapsed_ms, "voice: join failed"),
        }
        match outcome {
            Ok((session, open_room, connected)) => {
                let pipeline = session.pipeline.clone();
                *self.live.lock().unwrap() = Some(session.alive.clone());
                let old = self.session.lock().await.replace(session);
                if heal && let Some(old) = old {
                    // LiveKit has dropped it for the new connection: let it go and close it
                    close_in_background(old.detach_for_heal(), None);
                }
                // again now the session is findable: a Calls change made while connecting stored
                // its levels but found no session to apply them to
                self.apply_call_mix(&pipeline.shared.mix_in);
                open_room.disarm();
                if !heal {
                    self.emit_stage(JoinStage::StartingAudio, None);
                }
                self.emit_state(Some(channel), Connection::Connected);
                // A stall that outlived the last room: the UI cleared its banner on joining. Read
                // right before saying so (no await between): a recovery reported meanwhile wins.
                if pipeline.stalled.load(Ordering::SeqCst) {
                    (self.events)(VoiceEvent::DeviceStalled);
                }
                // what's missing (#351), for this call's UI (the watchdog says when it changes).
                // Mid-reopen (a kept pipeline on a switch) it can't be known yet: the watchdog
                // owes it, so the chip is never left stale (#362).
                match pipeline.reopener.gaps() {
                    Some(gaps) => (self.events)(VoiceEvent::DeviceGaps(gaps)),
                    None => pipeline.reopener.gaps_owed.store(true, Ordering::SeqCst),
                }
                // the mic publish reports from here on, so never before "connected"
                let _ = connected.send(());
                Ok(())
            }
            Err(e) => {
                if let Some(flag) = handing_over {
                    // the call goes on as it was (`heal` checks whether LiveKit dropped it meanwhile)
                    flag.store(false, Ordering::SeqCst);
                }
                if rejoin_of.is_none() {
                    self.emit_state(None, Connection::Disconnected);
                }
                Err(e)
            }
        }
    }

    /// Done with join `id`: drop its cancel handle (if a newer join hasn't replaced it).
    fn clear_pending_join(&self, id: u64) {
        let mut pending = self.pending_join.lock().unwrap();
        if pending.as_ref().is_some_and(|(p, _)| *p == id) {
            pending.take();
        }
    }

    /// Brings voice back after LiveKit gives up: rejoins the same channel with backoff until it
    /// works, the user leaves or switches, or `rejoin::MAX_ATTEMPTS` fail. Runs for the app's life.
    /// Self-heals (#217) take turns with them here.
    pub async fn run_rejoins(&self) {
        let (tx, mut rx) = mpsc::unbounded_channel();
        *self.dropped_tx.lock().unwrap() = Some(tx);
        let (heal_tx, mut heals) = mpsc::unbounded_channel();
        *self.heal_tx.lock().unwrap() = Some(heal_tx);
        loop {
            tokio::select! {
                Some(epoch) = rx.recv() => self.rejoin(epoch).await,
                Some(h) = heals.recv() => self.heal(h).await,
                else => break,
            }
        }
    }

    /// A voice track stayed stalled through its resubscribes while the peer talks (#216, #217):
    /// rejoin the same channel on a new WebRTC runtime, keeping the devices, mute, deafen and
    /// volumes, with the UI left on "connected". At most once per `heal::Timing::every`, never
    /// again in this run once one didn't help, and not while a stream is shared or watched. A
    /// rejoin that fails goes on as after a lost call (the usual "reconnecting").
    async fn heal(&self, h: HealRequest) {
        let args = self.last_join.lock().unwrap().clone();
        let Some(a) =
            args.filter(|a| a.channel == h.channel && self.epoch.load(Ordering::SeqCst) == h.epoch)
        else {
            return; // the user left or switched since
        };
        if !self.session_is(h.session).await {
            return; // another session holds the call now (a rejoin, an earlier heal)
        }
        let (peer, track) = (h.peer.as_str(), h.track.as_str());
        let streams = self.streams_in_use.lock().unwrap().clone();
        if streams.is_some_and(|in_use| in_use()) {
            tracing::warn!(%peer, %track, "voice: self-heal: not while a stream is shared or watched");
            return;
        }
        let gate = self
            .healer
            .lock()
            .unwrap()
            .request(peer, tokio::time::Instant::now());
        match gate {
            heal::Gate::Go => {}
            // #793: left unhealed, the call offers a rejoin of the user's own instead
            heal::Gate::RateLimited { ago } => {
                tracing::info!(%peer, %track, healed_s_ago = ago.as_secs(), "voice: self-heal: healed recently; not again yet");
                (self.events)(VoiceEvent::HealGaveUp);
                return;
            }
            heal::Gate::DidntHelp => {
                tracing::warn!(%peer, %track, "voice: self-heal: didn't help (the peer stalled again on the new runtime); not trying again in this run");
                (self.events)(VoiceEvent::HealGaveUp);
                return;
            }
            heal::Gate::GaveUp => {
                tracing::info!(%peer, %track, "voice: self-heal: an earlier heal didn't help; not trying again in this run");
                (self.events)(VoiceEvent::HealGaveUp);
                return;
            }
        }
        let e = h.evidence;
        tracing::warn!(
            %peer,
            %track,
            channel = %h.channel,
            packets_in = e.packets_in,
            pps = e.pps.round() as u64,
            neteq_ms = e.neteq_ms.round() as u64,
            window_ms = e.window.as_millis() as u64,
            stalled_ms = h.stalled_for.as_millis() as u64,
            "voice: self-heal: rejoining on a new audio runtime after a stalled track"
        );
        self.heal_count.fetch_add(1, Ordering::Relaxed);
        let started = Instant::now();
        let r = self
            .join_inner(
                &a.api,
                &a.token,
                a.channel,
                a.cfg.clone(),
                a.mode,
                Some(Rejoin {
                    epoch: h.epoch,
                    heal: Some(h.session),
                }),
            )
            .await;
        REBUILDING_RUNTIME.store(false, Ordering::SeqCst);
        let took_ms = started.elapsed().as_millis() as u64;
        match r {
            Ok(()) => {
                tracing::info!(%peer, took_ms, "voice: self-heal: rejoined; waiting for frames from the peer")
            }
            Err(VoiceError::Cancelled) => {
                self.healer.lock().unwrap().rejoin_failed();
                tracing::info!(
                    took_ms,
                    "voice: self-heal: the user left or switched meanwhile, or the call ended"
                );
            }
            Err(err) => {
                self.healer.lock().unwrap().rejoin_failed();
                // the old call ran on meanwhile, unless LiveKit dropped it for the failed one
                let dropped = {
                    let s = self.session.lock().await;
                    match s.as_ref().filter(|s| s.id == h.session) {
                        Some(s) if s.room.connection_state() == ConnectionState::Disconnected => {
                            s.alive.store(false, Ordering::SeqCst);
                            true
                        }
                        _ => false,
                    }
                };
                if dropped {
                    tracing::warn!(error = %err, took_ms, "voice: self-heal: the rejoin failed after the old room was dropped; rejoining as after a lost call");
                    self.emit_state(Some(a.channel), Connection::Reconnecting);
                    self.rejoin(h.epoch).await;
                } else {
                    tracing::warn!(error = %err, took_ms, "voice: self-heal: the rejoin failed; the call goes on as it was");
                }
            }
        }
    }

    /// Whether the stored session is `id` and still alive.
    async fn session_is(&self, id: u64) -> bool {
        self.session
            .lock()
            .await
            .as_ref()
            .is_some_and(|s| s.id == id && s.alive.load(Ordering::SeqCst))
    }

    async fn rejoin(&self, epoch: u64) {
        // a session that is alive holds the call (a heal's, which replaced the one that asked)
        if self
            .session
            .lock()
            .await
            .as_ref()
            .is_some_and(|s| s.alive.load(Ordering::SeqCst))
        {
            tracing::info!("voice: a rejoin asked for by an earlier session stands down");
            return;
        }
        let Some(channel) = self
            .last_join
            .lock()
            .unwrap()
            .as_ref()
            .filter(|_| self.epoch.load(Ordering::SeqCst) == epoch)
            .map(|a| a.channel)
        else {
            return;
        };
        *self.rejoining.lock().unwrap() = Some(channel);
        let outcome = self.rejoin_attempts(epoch).await;
        *self.rejoining.lock().unwrap() = None;
        if let Rejoined::GaveUp(reason) = outcome {
            tracing::warn!(%channel, ?reason, "voice: couldn't rejoin; giving up");
            crate::reports::tally::voice_drop(rejoin::gave_up_word(reason), false);
            self.emit_ended(reason);
        }
    }

    async fn rejoin_attempts(&self, epoch: u64) -> Rejoined {
        for attempt in 0..rejoin::MAX_ATTEMPTS {
            let wait = rejoin::delay(attempt, rand::random::<f64>())
                .mul_f64(self.rejoin_unit.as_secs_f64());
            // the network coming back (or moving) is worth an attempt now, not after the backoff (#355)
            let mut net = self.net.subscribe();
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                Ok(()) = net.changed() => tracing::info!(attempt, "voice: network changed; rejoining now"),
            }
            let args = self.last_join.lock().unwrap().clone();
            let Some(a) = args.filter(|_| self.epoch.load(Ordering::SeqCst) == epoch) else {
                return Rejoined::Superseded;
            };
            self.rejoin_count.fetch_add(1, Ordering::Relaxed);
            self.emit_stage(JoinStage::Reconnecting, Some(attempt + 1));
            tracing::info!(attempt, channel = %a.channel, "voice: rejoining (connection lost)");
            match self
                .join_inner(
                    &a.api,
                    &a.token,
                    a.channel,
                    a.cfg.clone(),
                    a.mode,
                    Some(Rejoin { epoch, heal: None }),
                )
                .await
            {
                Ok(()) => return Rejoined::Yes,
                Err(VoiceError::Cancelled) => return Rejoined::Superseded,
                Err(e) => {
                    // signed out, not allowed, the channel gone: asking again won't help
                    if let Some(reason) = rejoin::stop_rejoining(&e) {
                        tracing::warn!(attempt, error = %e, "voice: rejoin refused");
                        return Rejoined::GaveUp(reason);
                    }
                    tracing::warn!(attempt, error = %e, "voice: rejoin failed");
                }
            }
        }
        Rejoined::GaveUp(EndReason::ConnectionLost)
    }

    /// The network changed for real (netwatch, #355): a call reconnects or rejoins at once
    /// (`netreact::decide`) and a rejoin waiting out its backoff tries now.
    pub fn network_changed(&self) {
        self.net.send_modify(|n| *n = n.wrapping_add(1));
    }

    /// Rejoin attempts so far (diagnostics).
    pub fn rejoins(&self) -> u32 {
        self.rejoin_count.load(Ordering::Relaxed)
    }

    /// The channel being rejoined right now, if any.
    pub fn rejoining(&self) -> Option<ChannelId> {
        *self.rejoining.lock().unwrap()
    }

    /// Tests: act as if LiveKit just gave up on a call in `channel` the user had joined.
    #[cfg(test)]
    async fn simulate_drop(&self, api: &Api, token: &str, channel: ChannelId) {
        // as LiveKit's drop does: the call's session is dead
        if let Some(s) = self.session.lock().await.as_ref() {
            s.alive.store(false, Ordering::SeqCst);
        }
        let epoch = {
            let _pending = self.pending_join.lock().unwrap();
            self.epoch.fetch_add(1, Ordering::SeqCst) + 1
        };
        *self.last_join.lock().unwrap() = Some(JoinArgs {
            api: api.clone(),
            token: token.into(),
            channel,
            cfg: AudioConfig::default(),
            mode: AudioMode::Null(48_000),
        });
        let tx = loop {
            if let Some(tx) = self.dropped_tx.lock().unwrap().clone() {
                break tx;
            }
            tokio::time::sleep(Duration::from_millis(1)).await;
        };
        self.emit_state(Some(channel), Connection::Reconnecting);
        tx.send(epoch).unwrap();
    }

    #[allow(clippy::too_many_arguments)] // a join's inputs, each used once
    async fn connect(
        &self,
        api: &Api,
        token: &str,
        channel: ChannelId,
        cfg: AudioConfig,
        mode: AudioMode,
        rejoin: bool,
        kept: Option<Arc<Pipeline>>,
    ) -> Result<Connected, VoiceError> {
        // join phases, for finding where a slow join's time goes (bug reports carry the log)
        let started = Instant::now();
        let ms = |t: Instant| t.elapsed().as_millis() as u64;
        let prefetched = self.tokens.take(token, channel, Instant::now()).await;
        let token_prefetched = prefetched.is_some();
        let vt = match prefetched {
            Some(vt) => vt,
            None => api.voice_token(token, channel).await?,
        };
        let token_ms = ms(started);
        if !rejoin {
            self.emit_stage(JoinStage::Connecting, None);
        }

        self.keep_runtime();
        let (controls, events) = (self.controls.clone(), self.events.clone());
        // each phase logs its own time; they overlap, so `joined elapsed_ms` is the end-to-end one
        let pipeline = async {
            let t = Instant::now();
            // a switch keeps the last room's pipeline (devices, processor, noise model); one
            // whose call ended under it is let go and a fresh one built
            let p = match keep_if_usable(kept, mode).await {
                Some(p) => {
                    if let Err(e) = p.adopt(&cfg).await {
                        tracing::warn!(error = %e, "voice: the join's devices didn't open; kept the current ones");
                    }
                    (p, true)
                }
                None => {
                    let p = Pipeline::build(&cfg, mode, controls, events).await?;
                    self.built.fetch_add(1, Ordering::Relaxed); // built ones only
                    (Arc::new(p), false)
                }
            };
            Ok::<_, VoiceError>((p, ms(t)))
        };
        let room = async {
            let t = Instant::now();
            // A cancelled join's connect still running: let it connect and close first. Unbounded
            // on purpose (it is bounded by CONNECT_TIMEOUT + CLOSE_TIMEOUT, ~20 s, and Leave
            // cancels the wait): a shorter wait would let a stale connect that lands after this
            // one replace it at LiveKit (same identity), kicking the call the user wants.
            let previous = self.connecting.lock().unwrap().clone();
            if let Some(previous) = previous {
                previous.finished().await;
            }
            // runs to completion even if this join is cancelled (then it closes the room)
            let (url, token) = (vt.url.clone(), vt.token.clone());
            let (connected, connecting) = connect_detached(async move {
                // Known gap: the timeout drops `Room::connect` midway, which (livekit 0.9.3)
                // leaves its signal tasks running until LiveKit gives up on the participant
                // (~15 s; never ACTIVE, so no one sees it). The SDK hands out nothing to close
                // before `connect` returns, so there is nothing to call here.
                tokio::time::timeout(CONNECT_TIMEOUT, Room::connect(&url, &token, room_options()))
                    .await
                    .map_err(|_| VoiceError::Timeout("connecting to voice"))?
                    .map_err(|e| VoiceError::Connect(e.to_string()))
            });
            *self.connecting.lock().unwrap() = Some(connecting);
            // guarded: a cancelled join closes it
            let (room, events) = connected.await?;
            Ok::<_, VoiceError>((room, events, ms(t)))
        };
        let (
            ((pipeline, pipeline_reused), devices_ms),
            (open_room, mut room_events, room_connect_ms),
        ) = side_by_side(pipeline, room, |(room, _, _)| room.close()).await?;
        // the panel's "voice server": the host only
        self.link.clear();
        *self.link.server.lock().unwrap() = reqwest::Url::parse(&vt.url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_owned));
        let room = open_room.room().clone();
        let shared = pipeline.shared.clone();
        shared.mix_in.clear(); // the last room's people
        self.apply_call_mix(&shared.mix_in);
        // this room's receive tasks push under it: one of the last room's still mid-push is dropped
        let mix_gen = shared.mix_in.generation();
        tracing::info!(
            token_ms,
            token_prefetched,
            devices_ms,
            room_connect_ms,
            pipeline_reused,
            "voice: room connected"
        );
        // Fixed 48 kHz towards LiveKit, whatever the device does.
        // queue 0 = WebRTC's fast path: each 10 ms frame goes straight out. A queue there drains on
        // the system clock and is never trimmed, so any backlog in it (a burst, a mic clock running
        // fast) stays as delay; our own queue (the processor's, by age) is bounded and measured instead.
        let source = NativeAudioSource::new(AudioSourceOptions::default(), INTERNAL_RATE, 1, 0);
        let track =
            LocalAudioTrack::create_audio_track("mic", RtcAudioSource::Native(source.clone()));
        // from now on the mic processor hands each 10 ms frame straight to WebRTC
        shared.set_mic_sink(Some(Box::new(processor::LiveKitSink::new(source.clone()))));

        let mut tasks = Vec::new();
        let rx = Arc::new(Mutex::new(RxTasks::default()));
        let (io, pipeline_alive) = (pipeline.io.clone(), pipeline.alive.clone());
        let alive = Arc::new(AtomicBool::new(true));
        // #217: set while a self-heal connects this call's next room
        let handing_over = Arc::new(AtomicBool::new(false));
        let session_id = self.session_seq.fetch_add(1, Ordering::Relaxed) + 1;
        // fires once the join has shown "connected" (dropped if it never does)
        let (connected_tx, connected_rx) = tokio::sync::oneshot::channel();
        // a drop LiveKit gives up on is handed to the rejoin loop (if it runs) under this join's epoch
        let (epoch, dropped) = (
            self.epoch.load(Ordering::SeqCst),
            self.dropped_tx.lock().unwrap().clone(),
        );
        // the join's publish and a server mute's republish take turns on this (#140)
        let mic_out = MicOut::default();
        // the channel's bitrate (#75): every publish of this mic reads it; a change finds the mic here
        let kbps = self.bitrate_of(channel);
        *self.mic.lock().unwrap() = Some(MicHandle {
            channel,
            track: track.clone(),
            out: mic_out.clone(),
            alive: alive.clone(),
            kbps: kbps.clone(),
        });
        // publish in the background: "connected" doesn't wait the round trip for it. The task is
        // the session's (aborted with it); the room is closed by its guard or the session's leave.
        {
            let watch = PublishWatch {
                alive: alive.clone(),
                room: room.clone(),
                events: self.events.clone(),
                controls: self.controls.clone(),
                channel,
                rejoin: rejoin.then(|| (epoch, dropped.clone())),
                retries: self.publish_retries.clone(),
            };
            let (io, rx, shared, pipeline_alive) = (
                io.clone(),
                rx.clone(),
                shared.clone(),
                pipeline_alive.clone(),
            );
            let (track, mic_out, kbps) = (track.clone(), mic_out.clone(), kbps.clone());
            tasks.push(tokio::spawn(async move {
                let t = Instant::now();
                let local = watch.room.local_participant();
                let attempt = || {
                    let (local, track, mic_out, kbps) =
                        (local.clone(), track.clone(), mic_out.clone(), kbps.clone());
                    async move {
                        // held through the publish: a permission change waits for it, then sees the truth
                        let mut out = mic_out.lock().await;
                        // Server muted (#140): LiveKit refuses the publish. Not a failed call: the mic
                        // goes out once LiveKit gives publishing back (`follow_permission`).
                        // Ok(Ok(live)): whether the mic is out now
                        let published = if *out {
                            // a permission change got the lock first and published it
                            Ok(Ok(true))
                        } else if !publish_allowed(local.permission().as_ref()) {
                            tracing::info!(
                                "voice: server muted; the mic is published once allowed"
                            );
                            Ok(Ok(false))
                        } else {
                            let r = tokio::time::timeout(
                                PUBLISH_TIMEOUT,
                                local.publish_track(
                                    LocalTrack::Audio(track),
                                    mic_publish_options(kbps.load(Ordering::SeqCst)),
                                ),
                            )
                            .await
                            .map(|r| r.map(|_| true));
                            *out = matches!(r, Ok(Ok(true)));
                            r
                        };
                        drop(out);
                        match published {
                            Ok(Ok(live)) => {
                                if live {
                                    let (publish_ms, since_join_ms) = (ms(t), ms(started));
                                    tracing::info!(
                                        publish_ms,
                                        since_join_ms,
                                        "voice: mic published"
                                    );
                                }
                                Ok(live)
                            }
                            Ok(Err(e)) => Err(e.to_string()),
                            Err(_) => Err("timed out".to_string()),
                        }
                    }
                };
                publish_until_out(attempt, connected_rx, &watch, || {
                    stop_audio(&pipeline_alive, &shared, &io, &rx)
                })
                .await;
            }));
        }
        // what WebRTC measures about the path, for telling network lag from local lag
        {
            let room = room.clone();
            let shared = shared.clone();
            let (events, link) = (self.events.clone(), self.link.clone());
            tasks.push(tokio::spawn(async move {
                // the first latency minute is this call's, not whatever the devices did before it
                let _ = (
                    shared.stats.take_latency(None),
                    shared.mic_queue.take_mean(),
                );
                // per-task counters, shared into each tick's future (never held across an await)
                let state = Arc::new(Mutex::new((
                    netstats::Totals::default(),
                    None::<String>,
                    linkstats::LossWindow::default(),
                    tokio::time::Instant::now(), // the last `voice: latency` line
                )));
                linkstats::run_ticks(link.clone(), |tick| {
                    let (room, shared, events, link, state) = (
                        room.clone(),
                        shared.clone(),
                        events.clone(),
                        link.clone(),
                        state.clone(),
                    );
                    async move {
                        let s = match room.get_stats().await {
                            Ok(s) => s,
                            Err(e) => {
                                tracing::debug!(error = %e, "voice: link stats unavailable");
                                return;
                            }
                        };
                        let now = tokio::time::Instant::now();
                        let (totals, last_codec, loss, latency_logged) =
                            &mut *state.lock().unwrap();
                        let sample = linkstats::sample(&s.publisher_stats, loss, now);
                        if let Some(rtt) = sample.rtt_ms {
                            link.history.lock().unwrap().push(now, rtt);
                        }
                        if tick.report {
                            events(VoiceEvent::Link(link.report(sample, now)));
                        }
                        if !tick.log {
                            return;
                        }
                        // which codec our mic is sent with (mono: no stereo=1; FEC/DTX?), once per change
                        if let Some(c) = netstats::send_codec(&s.publisher_stats)
                            && last_codec.as_ref() != Some(&c)
                        {
                            tracing::info!(codec = %c, "voice: send codec");
                            *last_codec = Some(c);
                        }
                        let (line, t) =
                            netstats::summarize(&s.publisher_stats, &s.subscriber_stats, totals);
                        *totals = t;
                        // ours: worst send backlog this window, and the pipeline's counters
                        let send_ms = shared.mic_queue.take_worst();
                        let underrun = shared.mix_in.take_underrun_samples();
                        let adjust = shared.mix_in.take_adjusted_samples();
                        let mix_busy = shared.take_mix_busy();
                        let ours = shared.stats.take(underrun * 1000 / INTERNAL_RATE as u64);
                        tracing::info!(%line, send_ms, adjust, mix_busy, %ours, "voice: path");
                        // levels and clipping stage by stage: where a crackly mic gets damaged (#583)
                        let levels = shared.mic_levels.take();
                        tracing::info!(%levels, "voice: mic");
                        // where the delay is, stage by stage, once a minute
                        shared.stats.latency.link(line.buffer_ms, line.rtt_ms);
                        if now.duration_since(*latency_logged) >= latency::LOG_EVERY {
                            *latency_logged = now;
                            // the gauge counts the block just handed over, which hasn't waited
                            let queue = shared.mic_queue.take_mean().map(|ms| (ms - 10.0).max(0.0));
                            let breakdown = shared.stats.take_latency(queue);
                            tracing::debug!(%breakdown, "voice: latency");
                        }
                    }
                })
                .await;
            }));
        }

        // room events: subscriptions (FINDINGS rule 1), speaking, quality, connection state
        {
            let (rx, mix_in, volumes, events) = (
                rx.clone(),
                shared.mix_in.clone(),
                self.volumes.clone(),
                self.events.clone(),
            );
            let (controls, io, alive) = (self.controls.clone(), io.clone(), alive.clone());
            let handing_over = handing_over.clone();
            let (shared, pipeline_alive) = (shared.clone(), pipeline_alive.clone());
            let mut give_up = rejoin::GiveUpTimer::new(self.reconnect_give_up);
            // #355: network changes, and a reconnect we asked for that must come back in time
            let (mut net, net_limit) = (self.net.subscribe(), self.net_limit.clone());
            let mut net_grace = rejoin::GiveUpTimer::new(netreact::RECONNECT_GRACE);
            // #217: tracks whose frames stopped (or flow), reported by their receive tasks
            let (stall_tx, mut stall_rx) = mpsc::unbounded_channel::<StallMsg>();
            let mut resubscribes = netreact::Resubscribes::default();
            // #217: voice tracks still stalled, timed across resubscribes; the ones stalled for
            // `heal_timing.after` have their packets counted (`counts`) and go to the heal
            let mut stalls = heal::Stalls::<RemoteTrackPublication>::default();
            let mut stall_tick = tokio::time::interval(Duration::from_secs(1));
            stall_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            let (counts_tx, mut counts) =
                mpsc::unbounded_channel::<(String, String, Option<heal::Evidence>, Duration)>();
            let (heal_tx, healer, heal_timing) = (
                self.heal_tx.lock().unwrap().clone(),
                self.healer.clone(),
                self.heal_timing,
            );
            let (dead_receive, resubscribed) =
                (self.dead_receive.clone(), self.resubscribes.clone());
            // #744: deafening pauses the remote audio at the SFU, undeafening resumes it
            let mut playout = self.playout.subscribe();
            playout.borrow_and_update();
            // for publishing the mic again once a server mute is undone (#140)
            let (mic_room, mic_track, mic_out) = (room.clone(), track.clone(), mic_out.clone());
            let mic_kbps = kbps.clone();
            tasks.push(tokio::spawn(async move {
                let state = |connection, channel_id, reason| VoiceEvent::State {
                    channel_id,
                    connection,
                    controls: *controls.lock().unwrap(),
                    reason,
                };
                // The call is gone: handed to the rejoin loop if `rejoin` (and that loop runs);
                // otherwise ended, saying why (`reason`, #352).
                // `why`: a fixed word for the bug report (#607); `None` for a leave of our own.
                let lost = |rejoin: bool, reason: Option<EndReason>, why: Option<&'static str>| {
                    // a self-heal's next room owns the pipeline now, or takes the call back on failure
                    if handing_over.load(Ordering::SeqCst) {
                        return;
                    }
                    let outcome = drop_call(&alive, (&pipeline_alive, &shared), &io, &rx, || {
                        rejoin && dropped.as_ref().is_some_and(|d| d.send(epoch).is_ok())
                    });
                    match outcome {
                        Dropped::HandedOver => {
                            if let Some(why) = why {
                                crate::reports::tally::voice_drop(why, true);
                            }
                            events(state(Connection::Reconnecting, Some(channel), None))
                        }
                        Dropped::Ended => {
                            if let Some(why) = why {
                                crate::reports::tally::voice_drop(why, false);
                            }
                            events(state(Connection::Disconnected, None, reason))
                        }
                        Dropped::AlreadyOver => {}
                    }
                };
                // Short tasks this loop starts (following a publish permission change, restoring the mic's
                // bitrate): owned here, so they end with the call (this task aborted or done) instead of
                // outliving it (#353).
                let mut side = tokio::task::JoinSet::new();
                loop {
                    while side.try_join_next().is_some() {}
                    let ev = tokio::select! {
                        ev = room_events.recv() => match ev {
                            Some(ev) => ev,
                            None => break,
                        },
                        // a server that doesn't answer at all can keep LiveKit's own reconnect
                        // going for minutes: cut it short and rejoin
                        _ = give_up.fired() => {
                            tracing::warn!(
                                after_s = give_up.after().as_secs(),
                                "voice: LiveKit still reconnecting; giving up on it"
                            );
                            lost(true, Some(EndReason::ConnectionLost), Some("livekit_reconnect_stuck"));
                            break;
                        }
                        Ok(()) = net.changed() => {
                            let state = mic_room.connection_state();
                            let action = netreact::decide(state, &net_limit, tokio::time::Instant::now());
                            tracing::warn!(?state, ?action, "voice: network changed");
                            match action {
                                netreact::NetAction::Ignore => {}
                                netreact::NetAction::Rejoin => {
                                    lost(true, Some(EndReason::ConnectionLost), Some("network_changed"));
                                    break;
                                }
                                netreact::NetAction::Reconnect => {
                                    net_grace.arm();
                                    let room = mic_room.clone();
                                    side.spawn(async move {
                                        // a resume: new signal connection, ICE restart on the new path
                                        if let Err(e) = room.simulate_scenario(livekit::SimulateScenario::SignalReconnect).await {
                                            tracing::warn!(error = %e, "voice: couldn't start a reconnect");
                                        }
                                    });
                                }
                            }
                            continue;
                        }
                        _ = net_grace.fired() => {
                            net_grace.disarm();
                            if mic_room.connection_state() == ConnectionState::Connected {
                                continue;
                            }
                            tracing::warn!(
                                after_s = netreact::RECONNECT_GRACE.as_secs(),
                                "voice: not back after the network change; rejoining"
                            );
                            net_limit.mark(tokio::time::Instant::now());
                            lost(true, Some(EndReason::ConnectionLost), Some("network_changed_not_back"));
                            break;
                        }
                        Ok(()) = playout.changed() => {
                            playout.borrow_and_update();
                            // the controls are the truth: a later toggle may have landed already
                            let on = controls.lock().unwrap().playout_on();
                            let tracks = deafened::pause_remote_audio(&mic_room, !on);
                            tracing::info!(on, tracks, "voice: remote audio resumed or paused (#744)");
                            // paused tracks stall on purpose: every stall is timed afresh (#217)
                            stalls.restart(tokio::time::Instant::now());
                            continue;
                        }
                        Some(msg) = stall_rx.recv() => {
                            let now = tokio::time::Instant::now();
                            match msg {
                                StallMsg::Stalled { publication, peer, kind } => {
                                    let track = publication.sid().to_string();
                                    let connected = mic_room.connection_state() == ConnectionState::Connected;
                                    // deafened, tracks are paused at the SFU on purpose (#744): no frames is
                                    // expected, and a re-subscribe would only be paused again
                                    let playing = controls.lock().unwrap().playout_on();
                                    // kept deafened too: timed only while playing (#744)
                                    if kind == SourceKind::Voice {
                                        stalls.stalled(&track, &peer, publication.clone(), now);
                                    }
                                    if !publication.is_muted()
                                        && playing
                                        && resubscribes.allow(&track, connected, now)
                                    {
                                        tracing::warn!(%track, "voice: resubscribing a stalled track (#217)");
                                        resubscribed.fetch_add(1, Ordering::Relaxed);
                                        side.spawn(resubscribe(publication));
                                    }
                                }
                                StallMsg::Flowing { track } => {
                                    stalls.flowing(&track, now);
                                }
                                StallMsg::Heard { track, peer } => {
                                    // sound from the peer a self-heal was for: it helped
                                    if let Some(after) = healer.lock().unwrap().frames_from(&peer, now) {
                                        tracing::info!(
                                            %peer,
                                            %track,
                                            after_heal_ms = after.as_millis() as u64,
                                            "voice: self-heal: frames from the stalled peer again"
                                        );
                                    }
                                }
                            }
                            continue;
                        }
                        _ = stall_tick.tick(), if !stalls.is_empty() => {
                            let now = tokio::time::Instant::now();
                            let connected = mic_room.connection_state() == ConnectionState::Connected;
                            if !controls.lock().unwrap().playout_on() || !connected {
                                continue;
                            }
                            // still stalled: the further resubscribes, as their back-off allows (none
                            // while they settle after a reconnect or deafen toggle, #799)
                            for (track, publication) in stalls.resubscribable(now) {
                                if !publication.is_muted() && resubscribes.allow(&track, connected, now) {
                                    tracing::warn!(%track, "voice: resubscribing a stalled track again (#217)");
                                    resubscribed.fetch_add(1, Ordering::Relaxed);
                                    side.spawn(resubscribe(publication));
                                }
                            }
                            // stalled for long: count its packets (is the peer talking?)
                            for (track, peer, publication, stalled_for) in stalls.due(now, heal_timing.after) {
                                let audio = match publication.track() {
                                    Some(RemoteTrack::Audio(t)) if !publication.is_muted() => Some(t),
                                    _ => None,
                                };
                                let Some(t) = audio else {
                                    stalls.counted(&track, false, now + heal::PROBE_AGAIN);
                                    continue;
                                };
                                let counts_tx = counts_tx.clone();
                                side.spawn(async move {
                                    let look = || async {
                                        t.get_stats().await.ok().and_then(|s| inbound_counters(&s))
                                    };
                                    let (before, t0) = (look().await, tokio::time::Instant::now());
                                    tokio::time::sleep(heal::PROBE_WINDOW).await;
                                    let after = look().await;
                                    let evidence = before
                                        .zip(after)
                                        .and_then(|(b, a)| heal::evidence(b, a, t0.elapsed()));
                                    let _ = counts_tx.send((track, peer, evidence, stalled_for));
                                });
                            }
                            continue;
                        }
                        Some((track, peer, evidence, stalled_for)) = counts.recv() => {
                            let now = tokio::time::Instant::now();
                            // deafened or disconnected meanwhile: not a stall to heal
                            let still = controls.lock().unwrap().playout_on()
                                && mic_room.connection_state() == ConnectionState::Connected;
                            let evidence = evidence.filter(|_| still);
                            // the rate limit holds a stall back until its window ends, not for good
                            let peek = healer.lock().unwrap().peek(&peer, now);
                            let (send, again) = match (evidence.is_some(), peek) {
                                (false, _) => (false, now + heal::PROBE_AGAIN),
                                (true, heal::Peek::Send) => (true, now),
                                (true, heal::Peek::RetryIn(wait)) => (false, now + wait),
                                (true, heal::Peek::Stop) => (true, now),
                            };
                            // #793: a stall the rate limit holds back may stay unheard for minutes: offer a rejoin
                            if evidence.is_some() && matches!(peek, heal::Peek::RetryIn(_)) {
                                events(VoiceEvent::HealGaveUp);
                            }
                            let stop = peek == heal::Peek::Stop;
                            if stalls.counted(&track, send, again)
                                && !stop
                                && send
                                && let (Some(evidence), Some(tx)) = (evidence, heal_tx.as_ref())
                            {
                                let _ = tx.send(HealRequest {
                                    session: session_id,
                                    epoch,
                                    channel,
                                    peer,
                                    track,
                                    stalled_for,
                                    evidence,
                                });
                            }
                            continue;
                        }
                    };
                    match ev {
                        RoomEvent::TrackSubscribed {
                            track: RemoteTrack::Audio(t),
                            publication,
                            participant,
                        } => {
                            let owner = participant.identity().to_string();
                            let source = publication.sid().to_string();
                            let kind = source_kind(publication.source());
                            if kind == SourceKind::Voice {
                                let pct =
                                    volumes.lock().unwrap().get(&owner).copied().unwrap_or(100);
                                mix_in.set_gain(&owner, kind, percent_to_gain(pct));
                            }
                            // a re-subscribe under the same SID: stop the old task before the
                            // new ring exists, or its last frame lands in it
                            rx.lock().unwrap().drop_track(&source);
                            // before the task starts: a push for an unregistered source is dropped
                            mix_in.add_source(mix_gen, &source, &owner, kind);
                            let (m, src, peer) = (mix_in.clone(), source.clone(), owner.clone());
                            let subscribed = Instant::now();
                            let (stall_tx, stalled_pub) = (stall_tx.clone(), publication.clone());
                            let dead = dead_receive.clone();
                            tracing::info!(
                                peer = %owner,
                                track = %source,
                                ?kind,
                                since_join_ms = started.elapsed().as_millis() as u64,
                                "voice: subscribed"
                            );
                            let task = tokio::spawn(async move {
                                use futures::StreamExt as _;
                                let stream =
                                    NativeAudioStream::new(t.rtc_track(), INTERNAL_RATE as i32, 1)
                                        // tests: WebRTC not handing voice frames over (#216)
                                        .filter(move |_| {
                                            std::future::ready(
                                                kind != SourceKind::Voice
                                                    || dead.load(Ordering::Relaxed) == 0,
                                            )
                                        });
                                let mut heard = false;
                                // the room loop hears of this task's first frame (#217)
                                let mut first = true;
                                let flowing = || StallMsg::Flowing {
                                    track: src.clone(),
                                };
                                // #355 (3): voices are levelled here, before the mixer's ring;
                                // stream audio passes as it is. Both live as long as the task.
                                let mut leveller = leveller::Leveller::new();
                                let mut levelled = Vec::<i16>::with_capacity(
                                    2 * INTERNAL_RATE as usize / 100,
                                );
                                let on_frame = |f: livekit::webrtc::audio_frame::AudioFrame| {
                                    if first {
                                        first = false;
                                        let _ = stall_tx.send(flowing());
                                    }
                                    // WebRTC hands over (silent) frames before any packet arrives:
                                    // the first one with sound is when they're really audible
                                    if !heard && f.data.iter().any(|s| *s != 0) {
                                        heard = true;
                                        if kind == SourceKind::Voice {
                                            let _ = stall_tx.send(StallMsg::Heard {
                                                track: src.clone(),
                                                peer: peer.clone(),
                                            });
                                        }
                                        tracing::info!(
                                            %peer,
                                            track = %src,
                                            ?kind,
                                            since_subscribed_ms =
                                                subscribed.elapsed().as_millis() as u64,
                                            "voice: first sound"
                                        );
                                    }
                                    if kind == SourceKind::Voice {
                                        levelled.clear();
                                        levelled.extend_from_slice(&f.data);
                                        leveller.process(&mut levelled, m.level_voices());
                                        m.push_in(mix_gen, &src, &levelled);
                                    } else {
                                        m.push_in(mix_gen, &src, &f.data);
                                    }
                                };
                                // #216: a track WebRTC stops (or never starts) handing frames to
                                let on_flow = |flow| match flow {
                                    rx::Flow::Stalled { frames } => {
                                        tracing::warn!(
                                            %peer,
                                            track = %src,
                                            ?kind,
                                            frames,
                                            since_subscribed_ms =
                                                subscribed.elapsed().as_millis() as u64,
                                            "voice: no audio frames from a subscribed track"
                                        );
                                        // the room loop decides on a resubscribe and a heal (#217)
                                        let _ = stall_tx.send(StallMsg::Stalled {
                                            publication: stalled_pub.clone(),
                                            peer: peer.clone(),
                                            kind,
                                        });
                                    }
                                    rx::Flow::Resumed { after } => {
                                        tracing::info!(
                                            %peer,
                                            track = %src,
                                            after_ms = after.as_millis() as u64,
                                            "voice: audio frames resumed"
                                        );
                                        let _ = stall_tx.send(flowing());
                                    }
                                };
                                rx::receive(stream, rx::STALL_AFTER, on_frame, on_flow).await;
                            });
                            rx.lock().unwrap().replace(source, owner, task);
                            // #744: a track arriving while deafened (a join, a rejoin, a full
                            // reconnect, a re-subscribe) is paused at the SFU like the others
                            if !controls.lock().unwrap().playout_on() {
                                publication.set_enabled(false);
                                tracing::info!(track = %publication.sid(), "voice: deafened; track paused");
                            }
                        }
                        RoomEvent::TrackUnsubscribed {
                            publication,
                            participant,
                            ..
                        } => {
                            let source = publication.sid().to_string();
                            tracing::info!(
                                peer = %participant.identity(),
                                track = %source,
                                "voice: unsubscribed"
                            );
                            rx.lock().unwrap().drop_track(&source);
                            mix_in.remove_source(mix_gen, &source);
                        }
                        RoomEvent::TrackSubscriptionFailed {
                            participant,
                            error,
                            track_sid,
                        } => {
                            tracing::warn!(
                                peer = %participant.identity(),
                                track = %track_sid,
                                %error,
                                "voice: subscription failed"
                            );
                        }
                        // unpublished: nothing left to heal (#217). Not on unsubscribe: a resubscribe
                        // passes through one, and its stall goes on
                        RoomEvent::TrackUnpublished { publication, .. } => {
                            stalls.gone(&publication.sid().to_string());
                        }
                        RoomEvent::TrackMuted {
                            participant: Participant::Remote(p),
                            publication,
                        } => {
                            tracing::info!(peer = %p.identity(), track = %publication.sid(), "voice: peer track muted");
                        }
                        RoomEvent::TrackUnmuted {
                            participant: Participant::Remote(p),
                            publication,
                        } => {
                            tracing::info!(peer = %p.identity(), track = %publication.sid(), "voice: peer track unmuted");
                        }
                        RoomEvent::ParticipantDisconnected(p) => {
                            let owner = p.identity().to_string();
                            tracing::info!(peer = %owner, "voice: peer left");
                            stalls.peer_gone(&owner);
                            rx.lock().unwrap().drop_owner(&owner);
                            mix_in.remove_owner(mix_gen, &owner);
                        }
                        RoomEvent::ParticipantPermissionChanged {
                            participant: Participant::Local(_),
                            permission,
                        } => {
                            tracing::info!(
                                may_publish = publish_allowed(permission.as_ref()),
                                "voice: publish permission changed"
                            );
                            // decided from the permission and the mic as they are once it's our
                            // turn, not from this event, so no flip is missed or acted on twice
                            if alive.load(Ordering::SeqCst) {
                                let (room, track, mic, kbps) = (
                                    mic_room.clone(),
                                    mic_track.clone(),
                                    mic_out.clone(),
                                    mic_kbps.clone(),
                                );
                                side.spawn(async move {
                                    follow_permission(&room, track, &mic, &kbps).await
                                });
                            }
                        }
                        // LiveKit's own full reconnect republishes the mic with its first
                        // publish's options: put the channel's bitrate back on it (#75)
                        RoomEvent::LocalTrackRepublished { publication, .. }
                            if publication.source() == TrackSource::Microphone =>
                        {
                            // under the mic's lock, so a change landing meanwhile isn't undone
                            let (track, mic, kbps) =
                                (mic_track.clone(), mic_out.clone(), mic_kbps.clone());
                            side.spawn(async move {
                                let _out = mic.lock().await;
                                let kbps = kbps.load(Ordering::SeqCst);
                                if let Err(e) = set_mic_bitrate(&track, kbps) {
                                    tracing::warn!(error = %e, kbps, "voice: mic bitrate not restored");
                                }
                            });
                        }
                        RoomEvent::ConnectionQualityChanged {
                            quality,
                            participant,
                        } => {
                            events(VoiceEvent::Quality {
                                user_id: participant.identity().to_string(),
                                quality: format!("{quality:?}").to_lowercase(),
                            });
                        }
                        RoomEvent::Reconnecting => {
                            tracing::warn!("voice: reconnecting");
                            give_up.arm();
                            // nothing arrives meanwhile: stalls are timed afresh once back (#217)
                            stalls.restart(tokio::time::Instant::now());
                            events(state(Connection::Reconnecting, Some(channel), None))
                        }
                        RoomEvent::Reconnected => {
                            tracing::info!("voice: reconnected");
                            give_up.disarm();
                            stalls.restart(tokio::time::Instant::now());
                            net_grace.disarm();
                            events(state(Connection::Connected, Some(channel), None))
                        }
                        RoomEvent::Disconnected { reason } if handing_over.load(Ordering::SeqCst) => {
                            // LiveKit dropped it for the self-heal's next room (#217)
                            tracing::info!(?reason, "voice: self-heal: the old room was dropped for the new one");
                            break;
                        }
                        RoomEvent::Disconnected { reason } => {
                            tracing::warn!(?reason, "voice disconnected by LiveKit");
                            lost(
                                rejoin::worth_rejoining(reason),
                                rejoin::end_reason(reason),
                                rejoin::drop_word(reason),
                            );
                            break;
                        }
                        _ => {}
                    }
                }
            }));
        }

        // levels for the UI meter (FINDINGS rule 2); the device watchdog is the pipeline's
        let me_id = room.local_participant().identity().to_string();
        // a new call judges the mic afresh ("heard" in the last call says nothing about this one)
        shared.mic_silence.lock().unwrap().restart();
        {
            let (shared, events, alive) = (shared.clone(), self.events.clone(), alive.clone());
            tasks.push(tokio::spawn(async move {
                let mut tick = tokio::time::interval(Duration::from_millis(100));
                tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                let mut clip = miclevels::ClipHint::default();
                loop {
                    tick.tick().await;
                    if !alive.load(Ordering::SeqCst) {
                        break;
                    }
                    // soundboard clips the speakers finished with: freed here, not on the audio thread
                    shared.mix_in.reap();
                    let queued = shared.mix_in.max_buffered();
                    shared
                        .stats
                        .sample_recv_queue((queued * 1000 / INTERNAL_RATE as usize) as u32);
                    if let Some(levels) = meter_update(&shared) {
                        events(levels);
                    }
                    if let Some(st) = shared.take_ns_status_change() {
                        events(VoiceEvent::NoiseSuppression {
                            active: st.active,
                            note: st.note,
                        });
                    }
                    if let Some(e) = echo_update(&shared) {
                        events(e);
                    }
                    if let Some(silent) = devices::relock(&shared.mic_silence).take_change() {
                        events(VoiceEvent::MicSilent { silent });
                    }
                    if let Some(clipping) = clip.update(shared.mic_levels.clipped_total()) {
                        events(VoiceEvent::MicClipping { clipping });
                    }
                    if devices::relock(&shared.muted_talk).take_fired() {
                        events(VoiceEvent::MutedTalk);
                    }
                    if devices::relock(&shared.muted_cue).take_fired() {
                        events(VoiceEvent::MutedCue);
                    }
                }
            }));
        }
        // speaking ring + its levels, ~14 Hz (#651); the only reader in production of the
        // read-and-reset voice meters; `mixer_levels()` is a test hook that races it. A steady tick
        // allocates nothing: one reused peer buffer, your own level beside it (deafened, LiveKit's
        // levels do, #744).
        {
            let (shared, events, alive) = (shared.clone(), self.events.clone(), alive.clone());
            let room = room.clone();
            tasks.push(tokio::spawn(async move {
                let mut tick = tokio::time::interval(Duration::from_millis(70));
                tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                let mut speaking = speaking::SpeakingTracker::default();
                let mut ring = ringlevels::RingLevels::default();
                let mut peers: Vec<(String, f32)> = Vec::new();
                // "echo detected" (#565): AEC3's statistics every few seconds, never per frame
                let mut far_only = echohint::FarOnly::default();
                let mut echo_hint = echohint::EchoHint::default();
                let mut next_echo = Instant::now() + echohint::SAMPLE_EVERY;
                let mut echo_samples = 0u32;
                // "you sound quiet" (#783): the sent blocks add up per tick, judged every few seconds
                let mut voiced = quiethint::Voiced::default();
                let mut quiet_hint = quiethint::QuietHint::default();
                let mut next_quiet = Instant::now() + quiethint::SAMPLE_EVERY;
                let mut quiet_samples = 0u32;
                loop {
                    tick.tick().await;
                    if !alive.load(Ordering::SeqCst) {
                        break;
                    }
                    // Ring = actually audible: received levels per peer + what we really send.
                    shared.mix_in.take_peer_levels_into(&mut peers);
                    // Deafened, peers' audio is paused at the SFU (#744): nothing to measure, so
                    // LiveKit's active-speaker levels stand in. The meters are still drained
                    // above, so undeafening doesn't light a ring from before.
                    if !devices::relock(&shared.controls).playout_on() {
                        deafened::sfu_levels_into(&room, &mut peers);
                    }
                    let (me, (sent_rms, sent_blocks)) = shared.take_sent_levels();
                    voiced.add(sent_rms, sent_blocks);
                    let levels = || {
                        peers
                            .iter()
                            .map(|(id, rms)| (id.as_str(), *rms))
                            .chain(std::iter::once((me_id.as_str(), me)))
                    };
                    if let Some(user_ids) = speaking.observe(levels(), Instant::now()) {
                        events(VoiceEvent::Speaking { user_ids });
                    }
                    let playing = devices::relock(&shared.controls).playout_on();
                    far_only.tick(
                        speaking.current().iter().map(String::as_str),
                        &me_id,
                        playing,
                    );
                    // deafened, AEC3 hears no far end and its figures freeze: no hint (#565, #744)
                    if !playing && let Some(detected) = echo_hint.deafened() {
                        tracing::info!("voice: echo hint off (deafened)");
                        events(VoiceEvent::EchoDetected { detected });
                    }
                    // and nothing is sent: no "you sound quiet" from before either (#783)
                    if !playing && let Some(quiet) = quiet_hint.deafened() {
                        tracing::info!("voice: quiet hint off (deafened)");
                        events(VoiceEvent::MicQuiet { quiet });
                    }
                    if Instant::now() >= next_echo {
                        next_echo += echohint::SAMPLE_EVERY;
                        let sample = echohint::Sample {
                            stats: devices::relock(&shared.apm).statistics(),
                            far_only: far_only.take(),
                        };
                        let change = echo_hint.update(&sample);
                        if echo_samples.is_multiple_of(echohint::LOG_EVERY)
                            || change == Some(true)
                            || (change == Some(false) && echo_samples > 0)
                        {
                            tracing::info!(
                                "voice: echo {}",
                                echohint::Summary(&sample, echo_hint.on())
                            );
                        }
                        echo_samples = echo_samples.wrapping_add(1);
                        if let Some(detected) = change {
                            events(VoiceEvent::EchoDetected { detected });
                        }
                    }
                    if Instant::now() >= next_quiet {
                        next_quiet += quiethint::SAMPLE_EVERY;
                        let (rms, voiced_secs) = voiced.take();
                        let sample = quiethint::Sample {
                            rms,
                            voiced_secs,
                            mic_open: devices::relock(&shared.controls).mic_open(),
                            agc: shared.auto_gain(),
                        };
                        let change = quiet_hint.update(&sample);
                        if quiet_samples.is_multiple_of(quiethint::LOG_EVERY)
                            || change == Some(true)
                            || (change == Some(false) && quiet_samples > 0)
                        {
                            tracing::info!(
                                "voice: quiet {}",
                                quiethint::Summary(&sample, quiet_hint.on())
                            );
                        }
                        quiet_samples = quiet_samples.wrapping_add(1);
                        if let Some(quiet) = change {
                            events(VoiceEvent::MicQuiet { quiet });
                        }
                    }
                    let watched = devices::relock(&shared.controls).rings_shown();
                    if let Some(levels) = ring.frame_from(levels(), speaking.current(), watched) {
                        events(VoiceEvent::SpeakingLevels { levels });
                    }
                }
            }));
        }

        let session = Session {
            channel,
            room,
            pipeline,
            rx,
            alive,
            handing_over,
            id: session_id,
            tasks,
        };
        Ok((session, open_room, connected_tx))
    }

    pub async fn leave(&self) {
        let was_joined = {
            let mut pending = self.pending_join.lock().unwrap();
            // the user's choice: a rejoin in progress stands down
            self.epoch.fetch_add(1, Ordering::SeqCst);
            // Cancel a join that's still connecting first, so we never queue behind it.
            if let Some((_, cancel)) = pending.take() {
                tracing::info!("voice: leave cancels an in-flight join");
                let _ = cancel.send(());
            }
            self.last_join.lock().unwrap().take().is_some()
        };
        let _op = self.op.lock().await;
        if !self.leave_locked(true).await && was_joined {
            // nothing to tear down (a rejoin was between attempts): still say we're out
            self.emit_state(None, Connection::Disconnected);
        }
    }

    /// Leave the current room (if any) for another one: closed in the background, no
    /// "disconnected" (a plain Leave and a rejoin wait for the close: `leave_locked`). Returns
    /// its pipeline for the next room.
    async fn detach_locked(&self) -> Option<Arc<Pipeline>> {
        self.link.clear();
        let s = self.session.lock().await.take()?;
        Some(s.detach().await)
    }

    /// Tear down the session, if any (true if there was one). `announce`: tell the UI
    /// "disconnected" (a rejoin replaces the dead session without saying so).
    async fn leave_locked(&self, announce: bool) -> bool {
        // also after a join that never got a session
        self.link.clear();
        let Some(s) = self.session.lock().await.take() else {
            return false;
        };
        tracing::info!("voice: leaving");
        s.end(announce).await;
        if announce {
            self.emit_state(None, Connection::Disconnected);
        }
        true
    }

    /// In a call or joining one: the devices are (or are about to be) the call's. The mic test must not open them
    /// a second time (a Bluetooth headset can't be open twice; a second Strong doubles the CPU).
    pub fn busy_with_devices(&self) -> bool {
        self.in_voice() || self.pending_join.lock().unwrap().is_some()
    }

    /// Whether we're in a voice channel right now (no lock waits: safe from any thread).
    pub fn in_voice(&self) -> bool {
        self.live
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|a| a.load(Ordering::SeqCst))
    }

    /// For bug reports: where voice is and which devices it was told to use.
    pub async fn diagnostics(&self) -> serde_json::Value {
        // A device reopen can hang holding the session lock — exactly when someone reports a voice
        // problem. Don't let the report wait on it.
        let Ok(s) = tokio::time::timeout(DIAGNOSTICS_WAIT, self.session.lock()).await else {
            return serde_json::json!({ "state": "busy", "controls": self.controls() });
        };
        let (channel, cfg) = match s.as_ref() {
            Some(s) if s.alive.load(Ordering::SeqCst) => (
                Some(s.channel.to_string()),
                Some(s.pipeline.cfg.lock().unwrap().clone()),
            ),
            _ => (None, None),
        };
        serde_json::json!({
            "channel": channel,
            "controls": self.controls(),
            "input": cfg.as_ref().and_then(|c| c.input.clone()).unwrap_or_else(|| "default".into()),
            "output": cfg.as_ref().and_then(|c| c.output.clone()).unwrap_or_else(|| "default".into()),
        })
    }

    /// For bug reports (#605): the settings a call runs with, what its noise suppression and echo
    /// cancellation actually do, its mic bitrate and the formats its devices opened. Read only, and
    /// like [`Self::diagnostics`] it never waits on a stuck session or device reopen.
    pub async fn report_view(&self) -> ReportView {
        let Ok(s) = tokio::time::timeout(DIAGNOSTICS_WAIT, self.session.lock()).await else {
            return ReportView::state("busy");
        };
        let Some(s) = s.as_ref().filter(|s| s.alive.load(Ordering::SeqCst)) else {
            // between rejoin attempts the call's settings are still the ones it will rejoin with
            let cfg = self
                .last_join
                .lock()
                .unwrap()
                .as_ref()
                .map(|j| j.cfg.clone());
            return ReportView {
                cfg,
                ..ReportView::state("not_in_call")
            };
        };
        let kbps = self.bitrate_of(s.channel).load(Ordering::Relaxed);
        // a device reopen holds this lock while it opens: say nothing rather than wait
        let (input, output) = match s.pipeline.io.try_lock() {
            Ok(io) => io.as_ref().map(AudioIo::formats).unwrap_or_default(),
            Err(_) => (None, None),
        };
        ReportView {
            state: "in_call",
            cfg: Some(s.pipeline.cfg.lock().unwrap().clone()),
            ns: s.pipeline.shared.ns_status(),
            echo: Some(s.pipeline.shared.echo_status()),
            mic_kbps: Some(kbps),
            mic_max_bps: Some(mic_bps(kbps)),
            input,
            output,
        }
    }

    /// The live session's channel (a session LiveKit already dropped doesn't count).
    pub async fn current_channel(&self) -> Option<ChannelId> {
        self.session
            .lock()
            .await
            .as_ref()
            .filter(|s| s.alive.load(Ordering::SeqCst))
            .map(|s| s.channel)
    }

    async fn toggled(&self, f: impl FnOnce(&mut Controls)) -> Controls {
        let c = {
            let mut c = self.controls.lock().unwrap();
            f(&mut c);
            *c
        };
        // deafened or not (#744): the call's room loop pauses or resumes what it receives
        self.playout
            .send_if_modified(|on| std::mem::replace(on, c.playout_on()) != c.playout_on());
        // The audio callbacks share `controls`, so this already took effect; just tell the UI.
        let (channel_id, connection) = match (self.current_channel().await, self.rejoining()) {
            (Some(c), _) => (Some(c), Connection::Connected),
            (None, Some(c)) => (Some(c), Connection::Reconnecting),
            (None, None) => (None, Connection::Disconnected),
        };
        (self.events)(VoiceEvent::State {
            channel_id,
            connection,
            controls: c,
            reason: None,
        });
        c
    }

    pub async fn toggle_mute(&self) -> Controls {
        self.toggled(Controls::toggle_mute).await
    }

    pub async fn toggle_deafen(&self) -> Controls {
        self.toggled(Controls::toggle_deafen).await
    }

    /// The server's mute / deafen of you in your call's server (#140), from the gateway state.
    pub async fn set_server(&self, muted: bool, deafened: bool) -> Controls {
        self.toggled(|c| c.set_server(muted, deafened)).await
    }

    pub fn controls(&self) -> Controls {
        *self.controls.lock().unwrap()
    }

    /// A voice meter appeared in (`true`) or left (`false`) the UI. Survives sessions, like mute.
    pub fn watch_meters(&self, on: bool) {
        self.controls.lock().unwrap().watch_meters(on);
    }

    /// A reactive speaking ring appeared in (`true`) or the last one left the UI (#651).
    pub fn watch_rings(&self, on: bool) {
        self.controls.lock().unwrap().watch_rings(on);
    }

    /// The status panel opened (`true`) or closed: link figures are sent only while it is open.
    pub fn watch_link(&self, on: bool) {
        self.link.set_watching(on);
    }

    /// A fresh page (first load or a webview reload): the meters, rings and status panel the
    /// previous page showed are gone, and their close calls will never come.
    pub fn reset_page_views(&self) {
        self.controls.lock().unwrap().reset_meters();
        self.link.set_watching(false);
    }

    pub async fn set_peer_volume(&self, user_id: String, pct: u16) {
        self.volumes
            .lock()
            .unwrap()
            .insert(user_id.clone(), pct.min(200));
        if let Some(s) = self.session.lock().await.as_ref() {
            s.pipeline
                .shared
                .mix_in
                .set_gain(&user_id, SourceKind::Voice, percent_to_gain(pct));
        }
    }

    /// The volume mixer's Calls levels (percent): Voices and Streams, each × the Calls master.
    /// Kept with no call, and applied to the live one at once.
    pub async fn set_call_mix(&self, calls: u16, voices: u16, streams: u16) {
        self.store_call_mix(calls, voices, streams);
        if let Some(s) = self.session.lock().await.as_ref() {
            self.apply_call_mix(&s.pipeline.shared.mix_in);
        }
    }

    fn store_call_mix(&self, calls: u16, voices: u16, streams: u16) {
        let mut g = self.kind_gains.lock().unwrap();
        g.insert(SourceKind::Voice, mixer::combined_gain(&[calls, voices]));
        g.insert(SourceKind::Stream, mixer::combined_gain(&[calls, streams]));
    }

    /// The stored level for `kind` (1.0 until set).
    fn kind_gain(&self, kind: SourceKind) -> f32 {
        self.kind_gains
            .lock()
            .unwrap()
            .get(&kind)
            .copied()
            .unwrap_or(1.0)
    }

    /// Hand the stored levels to a call's mixer (a new call, or a change during one), or to the
    /// speakers a ghost watches through outside a call (`stream::ghost_out`).
    pub fn apply_call_mix(&self, mix: &mixer::MixerInput) {
        for kind in [SourceKind::Voice, SourceKind::Stream] {
            mix.set_kind_gain(kind, self.kind_gain(kind));
        }
    }

    /// Apply new device/processing settings: processing changes live; device changes reopen the streams.
    pub async fn set_audio_config(&self, cfg: AudioConfig) -> Result<(), VoiceError> {
        // a rejoin uses the newest settings
        if let Some(a) = self.last_join.lock().unwrap().as_mut() {
            a.cfg = cfg.clone();
        }
        let Some(p) = self
            .session
            .lock()
            .await
            .as_ref()
            .map(|s| s.pipeline.clone())
        else {
            return Ok(());
        };
        // Hot-swap the side that changed, stay in the room (rates may differ; the 48 kHz edge
        // absorbs it). Not under the session lock: opening can take seconds, and Leave, mute and
        // volume must not wait on it (the reopener takes turns and checks `alive`).
        p.adopt(&cfg).await
    }

    /// Whether calls play out (not deafened by you or the server), now and as it changes: watched
    /// stream audio is paused at the SFU while it doesn't (#761), as the call's own audio is.
    pub fn playout(&self) -> tokio::sync::watch::Receiver<bool> {
        self.playout.subscribe()
    }

    /// The live call's mixer input and its current generation, so stream audio received on the
    /// `#a` connection plays through the same speakers. `None` outside a live call.
    pub async fn mixer_input(&self) -> Option<(Arc<mixer::MixerInput>, u64)> {
        self.session
            .lock()
            .await
            .as_ref()
            .filter(|s| s.alive.load(Ordering::SeqCst))
            .map(|s| {
                let m = s.pipeline.shared.mix_in.clone();
                let g = m.generation();
                (m, g)
            })
    }

    // --- diagnostics (tests) ---
    pub async fn mixer_pushed(&self) -> u64 {
        match self.session.lock().await.as_ref() {
            Some(s) => s.pipeline.shared.mix_in.pushed_total(),
            None => 0,
        }
    }

    /// Mic audio waiting for the processor right now, in ms: the send-side queue we own (frames
    /// go straight to WebRTC after it). Tests; the log has the worst per window.
    pub async fn send_queue_ms(&self) -> u32 {
        match self.session.lock().await.as_ref() {
            Some(s) => s.pipeline.shared.mic_queue.current(),
            None => 0,
        }
    }

    /// Device reopens of the current pipeline so far.
    pub async fn reopens(&self) -> u32 {
        match self.session.lock().await.as_ref() {
            Some(s) => s.pipeline.reopener.count.load(Ordering::Relaxed),
            None => 0,
        }
    }

    pub async fn rx_len(&self) -> usize {
        match self.session.lock().await.as_ref() {
            Some(s) => s.rx.lock().unwrap().len(),
            None => 0,
        }
    }

    /// Loudest voice level per person since the last call (tests: sound, not just frames). A test
    /// hook: the session's ring tick drains the same meters every 70 ms, so a read covers at most
    /// that long. Poll it and take the max (`tests/common::loudest`).
    pub async fn mixer_levels(&self) -> Vec<(String, f32)> {
        match self.session.lock().await.as_ref() {
            Some(s) => s.pipeline.shared.mix_in.take_peer_levels(),
            None => Vec::new(),
        }
    }

    /// Sources in the mixer: with `rx_len`, shows each track is wired once.
    pub async fn mixer_sources(&self) -> usize {
        match self.session.lock().await.as_ref() {
            Some(s) => s.pipeline.shared.mix_in.source_count(),
            None => 0,
        }
    }
}

/// Whether LiveKit lets us publish now: not while server muted or deafened (#140). Unknown
/// (LiveKit sent no permission) is allowed, as our tokens are.
pub(crate) fn publish_allowed(p: Option<&livekit_protocol::ParticipantPermission>) -> bool {
    p.is_none_or(|p| p.can_publish)
}

/// Whether our mic is out at LiveKit (published, or being published). Locked for the whole of a
/// publish, so the join's publish and a permission change's republish take turns (#140).
type MicOut = Arc<tokio::sync::Mutex<bool>>;

#[derive(Debug, PartialEq, Eq)]
enum MicStep {
    Publish,
    /// LiveKit dropped our track (publishing taken away); the SDK's publication is stale.
    Forget,
    Keep,
}

/// What a permission change asks of the mic, from what holds now.
fn mic_step(allowed: bool, out: bool) -> MicStep {
    match (allowed, out) {
        (true, false) => MicStep::Publish,
        (false, true) => MicStep::Forget,
        _ => MicStep::Keep,
    }
}

/// Our publish permission changed: bring the mic in line with it, under `mic`'s lock. Given
/// back, the mic is published again: a server-side revoke drops the track at LiveKit without
/// telling the SDK, so its stale publication is let go first (as the SDK's own republish does).
/// A failure is logged: the call goes on, unheard, until the next change or rejoin.
async fn follow_permission(room: &Room, track: LocalAudioTrack, mic: &MicOut, kbps: &MicKbps) {
    let mut out = mic.lock().await;
    let local = room.local_participant();
    match mic_step(publish_allowed(local.permission().as_ref()), *out) {
        MicStep::Keep => {}
        MicStep::Forget => *out = false,
        MicStep::Publish => {
            for (sid, p) in local.track_publications() {
                if p.source() == TrackSource::Microphone {
                    let _ = local.unpublish_track(&sid).await;
                }
            }
            let published = tokio::time::timeout(
                PUBLISH_TIMEOUT,
                local.publish_track(
                    LocalTrack::Audio(track),
                    mic_publish_options(kbps.load(Ordering::SeqCst)),
                ),
            )
            .await;
            match published {
                Ok(Ok(_)) => {
                    tracing::info!("voice: mic published again");
                    *out = true;
                }
                Ok(Err(e)) => tracing::warn!(error = %e, "voice: publishing the mic again failed"),
                Err(_) => tracing::warn!("voice: publishing the mic again timed out"),
            }
        }
    }
}

/// The mic's bitrate when its channel sets none (Default, #75). The SDK's own default is 48 kbps;
/// Discord defaults to 64 kbps. The mic is mono Opus in voice mode (#587), so all of it goes to one
/// channel: fullband speech, and RED's copy makes it ~120 on the wire.
pub const DEFAULT_MIC_BPS: u64 = 64_000;
/// The most a channel's bitrate gives the mic (#587). Mono Opus is transparent for speech well
/// below this; more only costs everyone's data (RED doubles it). A channel set to 192 or 256 kbps
/// (presets from when the mic was stereo) sends this.
pub const MAX_MIC_BPS: u64 = 128_000;

/// The mic's cap for a channel bitrate in kbps (0 = Default). Never below Default, never past
/// [`MAX_MIC_BPS`], whatever a server sends.
pub fn mic_bps(kbps: u32) -> u64 {
    (u64::from(kbps) * 1000).clamp(DEFAULT_MIC_BPS, MAX_MIC_BPS)
}

/// How the mic is sent, at its channel's bitrate (`kbps`, 0 = Default, #75).
/// DTX makes silence ~free and RED (redundant audio) hides packet loss. Mono comes from the
/// track's 1-channel source (vendor/livekit offers no `stereo=1` for it, #587), not from here.
/// Also used by tests/voice_bitrate_it.rs, so that test sends exactly like the app.
pub fn mic_publish_options(kbps: u32) -> TrackPublishOptions {
    TrackPublishOptions {
        source: TrackSource::Microphone,
        audio_encoding: Some(livekit::options::AudioEncoding {
            max_bitrate: mic_bps(kbps),
        }),
        dtx: true,
        red: true,
        ..Default::default()
    }
}

/// `p` with its (only) encoding capped at `bps`; None when it has no encoding yet (not published).
fn with_max_bitrate(
    mut p: livekit::webrtc::rtp_parameters::RtpParameters,
    bps: u64,
) -> Option<livekit::webrtc::rtp_parameters::RtpParameters> {
    p.encodings.first_mut()?.max_bitrate = Some(bps);
    Some(p)
}

/// Changes a published mic's bitrate in place (#75): libwebrtc retargets Opus when the sender's
/// `max_bitrate` changes, so the track isn't republished (no gap, same sid). Also used by
/// tests/voice_bitrate_it.rs.
pub fn set_mic_bitrate(track: &LocalAudioTrack, kbps: u32) -> Result<(), String> {
    let sender = track
        .transceiver()
        .ok_or("the mic isn't published")?
        .sender();
    let p =
        with_max_bitrate(sender.parameters(), mic_bps(kbps)).ok_or("the mic has no encoding")?;
    sender.set_parameters(p).map_err(|e| format!("{e:?}"))
}

/// Stream audio (a shared game's sound) gets its own volume and never lights the speaking ring.
fn source_kind(s: TrackSource) -> SourceKind {
    match s {
        TrackSource::ScreenshareAudio => SourceKind::Stream,
        _ => SourceKind::Voice,
    }
}

/// `PULSE_VOICE_RELAY_ONLY=1`: calls go only through the server's TURN relay. A diagnostic, for
/// checking the path people on networks that block direct UDP depend on.
pub const RELAY_ONLY_ENV: &str = "PULSE_VOICE_RELAY_ONLY";

fn relay_only(value: Option<&str>) -> bool {
    value == Some("1")
}

/// Options for every LiveKit room we join (voice and stream audio).
pub(crate) fn room_options() -> RoomOptions {
    let mut opts = RoomOptions::default();
    if relay_only(std::env::var(RELAY_ONLY_ENV).ok().as_deref()) {
        tracing::warn!("voice: relay only ({RELAY_ONLY_ENV})");
        opts.rtc_config.ice_transport_type =
            livekit::webrtc::peer_connection_factory::IceTransportsType::Relay;
    }
    opts
}

#[cfg(test)]
mod tests {
    #[test]
    fn closing_an_already_closed_room_is_expected_other_close_errors_are_not() {
        use super::close_error_is_expected as expected;
        use livekit::prelude::RoomError;
        assert!(
            expected(&RoomError::AlreadyClosed),
            "the old room after a heal"
        );
        assert!(!expected(&RoomError::Internal("x".into())));
        assert!(!expected(&RoomError::TrackAlreadyPublished));
    }

    #[test]
    fn publish_allowed_without_permission_info() {
        assert!(publish_allowed(None));
    }

    #[test]
    fn publish_allowed_follows_can_publish() {
        let p = |can_publish| livekit_protocol::ParticipantPermission {
            can_publish,
            can_subscribe: true,
            ..Default::default()
        };
        assert!(publish_allowed(Some(&p(true))));
        assert!(!publish_allowed(Some(&p(false))), "server muted");
    }

    /// Decided from what is true now (may we publish, is our mic out), never from the last event
    /// seen: a permission flip between the join's publish and the room loop can't strand the mic
    /// unpublished or publish it twice.
    #[test]
    fn the_mic_step_follows_permission_and_what_is_out() {
        assert_eq!(mic_step(true, false), MicStep::Publish, "given back");
        assert_eq!(mic_step(false, true), MicStep::Forget, "taken away");
        assert_eq!(mic_step(true, true), MicStep::Keep, "already out");
        assert_eq!(mic_step(false, false), MicStep::Keep, "still muted");
    }

    #[tokio::test]
    async fn server_state_reaches_the_ui_and_closes_the_mic() {
        let (vm, seen) = collecting_manager();
        let c = vm.set_server(true, false).await;
        assert!(c.server_muted && !c.mic_open());
        assert!(vm.controls().server_muted);
        let last = seen.lock().unwrap().last().cloned();
        assert!(
            matches!(last, Some(VoiceEvent::State { controls, .. }) if controls.server_muted),
            "{last:?}"
        );
        vm.set_server(false, false).await;
        assert!(vm.controls().mic_open());
    }

    #[test]
    fn relay_only_takes_exactly_1() {
        assert!(super::relay_only(Some("1")));
        for v in [None, Some("0"), Some(""), Some("true")] {
            assert!(!super::relay_only(v), "{v:?}");
        }
    }

    use super::*;

    #[test]
    fn screen_share_audio_is_stream_everything_else_is_voice() {
        assert_eq!(
            source_kind(TrackSource::ScreenshareAudio),
            SourceKind::Stream
        );
        assert_eq!(source_kind(TrackSource::Microphone), SourceKind::Voice);
        // an unknown source plays like a voice: never silently dropped
        assert_eq!(source_kind(TrackSource::Unknown), SourceKind::Voice);
    }

    #[tokio::test(start_paused = true)]
    async fn devices_open_while_the_room_connects() {
        let started = tokio::time::Instant::now();
        let r = side_by_side(
            async {
                tokio::time::sleep(Duration::from_millis(200)).await;
                Ok::<_, VoiceError>("devices")
            },
            async {
                tokio::time::sleep(Duration::from_millis(300)).await;
                Ok::<_, VoiceError>("room")
            },
            |_| async {},
        )
        .await;
        assert!(matches!(r, Ok(("devices", "room"))));
        assert_eq!(
            started.elapsed(),
            Duration::from_millis(300),
            "one after the other"
        );
    }

    /// Devices that won't open after the room connected: the room must be closed (dropping a
    /// Room doesn't disconnect it; others would see a ghost).
    #[tokio::test(start_paused = true)]
    async fn a_device_failure_closes_the_connected_room() {
        let closed = Arc::new(AtomicBool::new(false));
        let c = closed.clone();
        let r = side_by_side(
            async { Err::<(), _>(VoiceError::Device("no mic".into())) },
            async { Ok::<_, VoiceError>("room") },
            move |room| async move {
                assert_eq!(room, "room");
                c.store(true, Ordering::SeqCst);
            },
        )
        .await;
        assert!(matches!(r, Err(VoiceError::Device(_))));
        assert!(closed.load(Ordering::SeqCst));
    }

    /// The room fails: the devices opened meanwhile are closed (dropped), not left running.
    #[tokio::test(start_paused = true)]
    async fn a_room_failure_drops_the_opened_devices() {
        struct Io(Arc<AtomicBool>);
        impl Drop for Io {
            fn drop(&mut self) {
                self.0.store(true, Ordering::SeqCst);
            }
        }
        let dropped = Arc::new(AtomicBool::new(false));
        let r = side_by_side(
            async { Ok::<_, VoiceError>(Io(dropped.clone())) },
            async { Err::<(), _>(VoiceError::Connect("refused".into())) },
            |_| async {},
        )
        .await;
        assert!(matches!(r, Err(VoiceError::Connect(_))));
        assert!(dropped.load(Ordering::SeqCst));
    }

    #[tokio::test(start_paused = true)]
    async fn both_failing_reports_the_room_error() {
        let r = side_by_side(
            async { Err::<(), _>(VoiceError::Device("no mic".into())) },
            async { Err::<(), _>(VoiceError::Connect("refused".into())) },
            |_| async { unreachable!("no room to undo") },
        )
        .await;
        assert!(matches!(r, Err(VoiceError::Connect(_))));
    }

    struct FakeRoom(Arc<AtomicBool>);
    impl CloseRoom for FakeRoom {
        async fn close_room(&self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    /// A cancelled join drops its guarded room: it must be closed, not left connected (a ghost).
    #[tokio::test]
    async fn a_dropped_open_room_is_closed() {
        let closed = Arc::new(AtomicBool::new(false));
        drop(OpenRoom::new(FakeRoom(closed.clone())));
        for _ in 0..100 {
            if closed.load(Ordering::SeqCst) {
                return;
            }
            tokio::task::yield_now().await;
        }
        panic!("the dropped room was never closed");
    }

    #[tokio::test]
    async fn a_disarmed_open_room_stays_open() {
        let closed = Arc::new(AtomicBool::new(false));
        OpenRoom::new(FakeRoom(closed.clone())).disarm();
        for _ in 0..100 {
            tokio::task::yield_now().await;
        }
        assert!(
            !closed.load(Ordering::SeqCst),
            "a session's room was closed"
        );
    }

    /// A join cancelled while its room is still connecting: the connect runs on, and the room
    /// is closed as soon as it connects (a dropped `Room::connect` left LiveKit listing us).
    #[tokio::test(start_paused = true)]
    async fn a_cancelled_connect_closes_its_room_once_connected() {
        let closed = Arc::new(AtomicBool::new(false));
        let c = closed.clone();
        let (connect, connecting) = connect_detached(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            Ok::<_, VoiceError>((FakeRoom(c), ()))
        });
        let mut finished = Box::pin(connecting.finished());
        // the join gets as far as waiting for it, then is cancelled
        assert!(
            tokio::time::timeout(Duration::from_millis(100), connect)
                .await
                .is_err()
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(100), &mut finished)
                .await
                .is_err(),
            "finished before the room connected"
        );
        tokio::time::timeout(Duration::from_secs(1), finished)
            .await
            .expect("the cancelled connect never finished");
        assert!(closed.load(Ordering::SeqCst), "the room was left connected");
    }

    /// Not cancelled: the room is handed over guarded, and nothing closes it.
    #[tokio::test(start_paused = true)]
    async fn a_finished_connect_hands_its_room_over() {
        let closed = Arc::new(AtomicBool::new(false));
        let c = closed.clone();
        let (connect, connecting) = connect_detached(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            Ok::<_, VoiceError>((FakeRoom(c), 7))
        });
        let (room, events) = connect.await.expect("connected");
        assert_eq!(events, 7);
        // in flight until a session owns it
        room.disarm();
        connecting.finished().await;
        for _ in 0..100 {
            tokio::task::yield_now().await;
        }
        assert!(
            !closed.load(Ordering::SeqCst),
            "a session's room was closed"
        );
    }

    /// A room whose close takes a while (a slow link).
    struct SlowClose(Arc<AtomicBool>);
    impl CloseRoom for SlowClose {
        async fn close_room(&self) {
            tokio::time::sleep(Duration::from_millis(300)).await;
            self.0.store(true, Ordering::SeqCst);
        }
    }

    /// The join was cancelled after its room was handed over but before a session took it: the
    /// guard's background close counts as in flight too, so the next join waits for it.
    #[tokio::test(start_paused = true)]
    async fn a_handed_over_room_dropped_unclaimed_is_waited_for() {
        let closed = Arc::new(AtomicBool::new(false));
        let c = closed.clone();
        let (connect, connecting) =
            connect_detached(async move { Ok::<_, VoiceError>((SlowClose(c), ())) });
        let (room, ()) = connect.await.expect("connected");
        drop(room);
        let mut finished = Box::pin(connecting.finished());
        assert!(
            tokio::time::timeout(Duration::from_millis(100), &mut finished)
                .await
                .is_err(),
            "finished while the room was still closing"
        );
        tokio::time::timeout(Duration::from_secs(1), finished)
            .await
            .expect("never finished");
        assert!(closed.load(Ordering::SeqCst), "finished before the close");
    }

    /// The volume mixer's Calls levels are kept with no call, and a call's mixer gets them.
    #[test]
    fn the_call_mix_is_kept_without_a_call_and_applied_to_a_mixer() {
        use mixer::{SourceKind::*, combined_gain};
        let vm = VoiceManager::new(Arc::new(|_| {}));
        assert_eq!(vm.kind_gain(Voice), 1.0, "100 % until set");
        assert_eq!(vm.kind_gain(Stream), 1.0);
        vm.store_call_mix(50, 150, 0);
        assert_eq!(vm.kind_gain(Voice), combined_gain(&[50, 150]));
        assert_eq!(vm.kind_gain(Stream), 0.0);
        let (input, _speakers) = mixer::mixer(48_000, 200);
        input.add_source(input.generation(), "TR_mic", "alex", Voice);
        input.add_source(input.generation(), "TR_game", "alex", Stream);
        vm.apply_call_mix(&input);
        assert_eq!(
            input.effective_gain("TR_mic"),
            Some(combined_gain(&[50, 150]))
        );
        assert_eq!(input.effective_gain("TR_game"), Some(0.0));
    }

    /// The user's own join starts the rejoin publish streak afresh (even one that then fails):
    /// an old streak must not cut a later call's rejoins short.
    #[tokio::test]
    async fn a_users_join_resets_the_publish_retries() {
        let app = testing::spawn().await;
        let (_, token) = testing::register(&app, "alex").await;
        let api = Api::new(&format!("http://{}", app.addr));
        let vm = VoiceManager::new(Arc::new(|_| {}));
        vm.publish_retries.store(PUBLISH_RETRIES, Ordering::SeqCst);
        let joined = vm
            .join(
                &api,
                &token,
                ChannelId::new(), // no such channel
                AudioConfig::default(),
                AudioMode::Null(48_000),
            )
            .await;
        assert!(joined.is_err());
        assert_eq!(vm.publish_retries.load(Ordering::SeqCst), 0);
    }

    /// A join waits for the last cancelled join's connect (and its close) before it connects:
    /// a stale connect landing after it would replace it at LiveKit (same identity). Leave
    /// still cancels the join while it waits.
    #[tokio::test]
    async fn a_join_waits_for_a_cancelled_connect_and_leave_cancels_the_wait() {
        let app = testing::spawn_with(unreachable_livekit()).await;
        let (token, api, channel) = alex_and_a_voice_channel(&app).await;
        let vm = Arc::new(VoiceManager::new(Arc::new(|_| {})));
        // a cancelled join's connect still in flight
        let (in_flight, connecting) = InFlight::new();
        *vm.connecting.lock().unwrap() = Some(connecting);

        let join = |vm: Arc<VoiceManager>| {
            let (api, token) = (api.clone(), token.clone());
            tokio::spawn(async move {
                vm.join(
                    &api,
                    &token,
                    channel,
                    AudioConfig::default(),
                    AudioMode::Null(48_000),
                )
                .await
            })
        };

        // waits while it is in flight; Leave cancels it there
        let joining = join(vm.clone());
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(
            !joining.is_finished(),
            "didn't wait for the cancelled connect"
        );
        tokio::time::timeout(Duration::from_secs(2), vm.leave())
            .await
            .expect("leave waited");
        let r = tokio::time::timeout(Duration::from_secs(2), joining)
            .await
            .expect("the waiting join wasn't cancelled")
            .unwrap();
        assert!(matches!(r, Err(VoiceError::Cancelled)), "{r:?}");

        // once it is done, the next join goes on to connect (and fails: nothing listens)
        let joining = join(vm.clone());
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(
            !joining.is_finished(),
            "didn't wait for the cancelled connect"
        );
        drop(in_flight);
        let r = tokio::time::timeout(Duration::from_secs(10), joining)
            .await
            .expect("the join never went on")
            .unwrap();
        assert!(
            matches!(r, Err(VoiceError::Connect(_) | VoiceError::Timeout(_))),
            "{r:?}"
        );
    }

    /// A connect that fails reports its error, cancelled or not.
    #[tokio::test(start_paused = true)]
    async fn a_failed_connect_reports_its_error() {
        let (connect, connecting) = connect_detached(async {
            Err::<(FakeRoom, ()), _>(VoiceError::Connect("refused".into()))
        });
        assert!(matches!(connect.await, Err(VoiceError::Connect(_))));
        connecting.finished().await;
    }

    /// A room whose close never finishes (a lossy link): records that it was started.
    struct StuckRoom(Arc<AtomicBool>);
    impl CloseRoom for StuckRoom {
        async fn close_room(&self) {
            self.0.store(true, Ordering::SeqCst);
            std::future::pending::<()>().await;
        }
    }

    type Frames = Arc<Mutex<usize>>;
    struct CountFrames(Frames);
    impl processor::FrameSink for CountFrames {
        fn send(&mut self, _frame: &[i16]) -> bool {
            *self.0.lock().unwrap() += 1;
            true
        }
    }

    fn counting(shared: &Shared) -> Frames {
        let n = Frames::default();
        shared.set_mic_sink(Some(Box::new(CountFrames(n.clone()))));
        n
    }

    fn wait_frames(n: &Frames, at_least: usize) -> usize {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while *n.lock().unwrap() < at_least && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(2));
        }
        *n.lock().unwrap()
    }

    /// A pipeline with no devices open (`raw_tx` feeds its processor by hand).
    fn deviceless_pipeline() -> (Arc<Pipeline>, processor::RawTx) {
        let cfg = AudioConfig {
            noise_suppression: denoise::NsLevel::Off,
            ..Default::default()
        };
        let shared = Shared::new(&cfg, Default::default(), PEER_BUFFER_MS);
        let (raw_tx, processor) = processor::spawn(shared.clone());
        let (io, alive) = (Arc::new(Mutex::new(None)), Arc::new(AtomicBool::new(true)));
        let cfg = Arc::new(Mutex::new(cfg));
        let reopener = Arc::new(Reopener {
            cfg: cfg.clone(),
            io: io.clone(),
            shared: shared.clone(),
            raw_tx: raw_tx.clone(),
            alive: alive.clone(),
            one_at_a_time: tokio::sync::Mutex::new(()),
            failed: Default::default(),
            count: Default::default(),
            gaps_owed: AtomicBool::new(false),
        });
        let p = Pipeline {
            shared,
            cfg,
            io,
            reopener,
            real: false,
            alive,
            tasks: Vec::new(),
            stalled: Default::default(),
            processor: Arc::new(processor),
        };
        (Arc::new(p), raw_tx)
    }

    /// A switch hands the mic to the new room: the old one gets nothing more, nor are its
    /// people still played; the switch doesn't wait for the old room's close (started in the
    /// background), and the pipeline (processor, devices) comes back for the next room.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_detached_room_gets_no_more_frames() {
        let (pipeline, raw_tx) = deviceless_pipeline();
        let shared = pipeline.shared.clone();
        let closing = Arc::new(AtomicBool::new(false));
        let session = Session {
            channel: ChannelId::new(),
            room: Arc::new(StuckRoom(closing.clone())),
            pipeline,
            rx: Default::default(),
            alive: Arc::new(AtomicBool::new(true)),
            handing_over: Default::default(),
            id: 0,
            tasks: Vec::new(),
        };
        let old = counting(&shared);
        shared.mix_in.add_source(
            shared.mix_in.generation(),
            "peer",
            "peer",
            SourceKind::Voice,
        );
        shared.mix_in.push("peer", &[100; 960]);
        let block = || (48_000, vec![0.0; 480], std::time::Instant::now());
        for _ in 0..5 {
            raw_tx.send(block()).unwrap();
        }
        assert!(wait_frames(&old, 5) >= 5);
        let kept = tokio::time::timeout(Duration::from_secs(1), session.detach())
            .await
            .expect("the switch waited for the old room's close");
        assert!(
            kept.alive.load(Ordering::SeqCst),
            "the switch gave up the pipeline"
        );
        assert!(
            shared.mix_in.take_peer_levels().is_empty(),
            "the old room's people are still in the mix"
        );
        let before = *old.lock().unwrap();
        for _ in 0..5 {
            raw_tx.send(block()).unwrap();
        }
        std::thread::sleep(Duration::from_millis(300)); // ample: a block takes well under 1 ms
        assert_eq!(
            *old.lock().unwrap(),
            before,
            "the old room kept getting our mic"
        );
        // the processor was still running (frames would have reached the old room)
        let probe = counting(&shared);
        raw_tx.send(block()).unwrap();
        assert!(wait_frames(&probe, 1) >= 1);
        for _ in 0..100 {
            if closing.load(Ordering::SeqCst) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("the old room was never closed");
    }

    async fn null_pipeline() -> Arc<Pipeline> {
        let p = Pipeline::build(
            &AudioConfig::default(),
            AudioMode::Null(48_000),
            Default::default(),
            Arc::new(|_| {}),
        )
        .await
        .unwrap();
        Arc::new(p)
    }

    /// A device reopen in flight (it holds the reopener's turn, the devices taken out): `run`
    /// goes once it has the turn; the turn is released when it returns.
    async fn reopen_in_flight(
        p: &Arc<Pipeline>,
        run: impl FnOnce(&Pipeline) + Send + 'static,
    ) -> JoinHandle<()> {
        let (locked_tx, locked_rx) = tokio::sync::oneshot::channel();
        let p = p.clone();
        let h = tokio::spawn(async move {
            let _turn = p.reopener.one_at_a_time.lock().await;
            let _ = locked_tx.send(());
            run(&p);
        });
        locked_rx.await.unwrap();
        h
    }

    /// A switch that lands while the pipeline is mid-reopen (devices taken out) waits for the
    /// reopen and carries on with that pipeline, rather than throwing it away and opening the
    /// same devices next to it.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_switch_waits_out_a_reopen_in_flight_and_keeps_the_pipeline() {
        let p = null_pipeline().await;
        let io = p.io.lock().unwrap().take();
        let reopen = reopen_in_flight(&p, move |p| {
            std::thread::sleep(Duration::from_millis(300));
            *p.io.lock().unwrap() = io;
        })
        .await;
        let t = Instant::now();
        let kept = keep_if_usable(Some(p.clone()), AudioMode::Null(48_000)).await;
        assert!(
            t.elapsed() >= Duration::from_millis(250),
            "{:?}",
            t.elapsed()
        );
        assert!(kept.is_some(), "a pipeline mid-reopen was thrown away");
        assert!(p.alive.load(Ordering::SeqCst));
        reopen.await.unwrap();
    }

    /// A kept pipeline that can't be used is let go before the next one is built: its reopen
    /// in flight has finished and its devices are closed (no two opens of one device at once).
    #[tokio::test(flavor = "multi_thread")]
    async fn a_discarded_pipeline_is_settled_before_a_new_build() {
        let p = null_pipeline().await;
        let done = Arc::new(AtomicBool::new(false));
        let d = done.clone();
        let reopen = reopen_in_flight(&p, move |_| {
            std::thread::sleep(Duration::from_millis(300));
            d.store(true, Ordering::SeqCst);
        })
        .await;
        let kept = keep_if_usable(Some(p.clone()), AudioMode::Real).await; // other mode: not usable
        assert!(kept.is_none());
        assert!(done.load(Ordering::SeqCst), "the reopen was still running");
        assert!(!p.alive.load(Ordering::SeqCst));
        assert!(p.io.lock().unwrap().is_none(), "its devices are still open");
        reopen.await.unwrap();
    }

    /// A switch goes on with the pipeline it has and applies the join's settings to it (Null:
    /// no devices to reopen).
    #[tokio::test(flavor = "multi_thread")]
    async fn a_kept_pipeline_adopts_the_joins_settings() {
        let p = null_pipeline().await;
        let mut cfg = p.cfg.lock().unwrap().clone();
        cfg.auto_sensitivity = false;
        cfg.sensitivity = 0.07;
        let kept = keep_if_usable(Some(p.clone()), AudioMode::Null(48_000)).await;
        kept.expect("not kept").adopt(&cfg).await.unwrap();
        assert_eq!(p.cfg.lock().unwrap().sensitivity, 0.07);
        let proc = p.shared.proc_cfg.lock().unwrap().clone();
        assert!(
            !proc.auto && proc.threshold == 0.07,
            "the processor wasn't told"
        );
    }

    /// A room that closes at once, noting when its close started.
    struct TimedRoom(Mutex<Option<Instant>>);
    impl CloseRoom for TimedRoom {
        async fn close_room(&self) {
            self.0.lock().unwrap().get_or_insert_with(Instant::now);
        }
    }

    fn session_on(pipeline: Arc<Pipeline>) -> (Session<TimedRoom>, Arc<TimedRoom>) {
        let room = Arc::new(TimedRoom(Mutex::new(None)));
        let session = Session {
            channel: ChannelId::new(),
            room: room.clone(),
            pipeline,
            rx: Default::default(),
            alive: Arc::new(AtomicBool::new(true)),
            handing_over: Default::default(),
            id: 0,
            tasks: Vec::new(),
        };
        (session, room)
    }

    /// LiveKit dropped the call and it went to the rejoin loop: the devices stay open for the
    /// rejoin's teardown, which closes them with a wait. The rejoin's own open (right after that
    /// teardown) must not start while the old device is still closing (a Bluetooth headset can't
    /// be open twice).
    #[tokio::test(flavor = "multi_thread")]
    async fn a_rejoin_opens_devices_only_after_the_dropped_calls_have_closed() {
        let (p, raw_tx) = deviceless_pipeline();
        let closed = Arc::new(AtomicBool::new(false));
        *p.io.lock().unwrap() = Some(AudioIo::slow_to_close(
            p.shared.clone(),
            raw_tx,
            Duration::from_millis(300),
            closed.clone(),
        ));
        let (session, _room) = session_on(p.clone());
        let handed = drop_call(
            &session.alive,
            (&p.alive, &p.shared),
            &p.io,
            &session.rx,
            || true,
        );
        assert_eq!(handed, Dropped::HandedOver);
        assert!(!p.alive.load(Ordering::SeqCst), "the pipeline is done for");
        assert!(
            p.io.lock().unwrap().is_some(),
            "devices dropped without a wait"
        );
        session.end(false).await; // the rejoin's `leave_locked(false)`; it opens devices next
        assert!(
            closed.load(Ordering::SeqCst),
            "the rejoin's open started before the old device had closed"
        );
    }

    /// Not handed over (the rejoin loop isn't running, or LiveKit said not to): nothing is coming
    /// to close the devices, so they close now.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_dropped_call_not_rejoined_closes_its_devices_at_once() {
        let (p, raw_tx) = deviceless_pipeline();
        let closed = Arc::new(AtomicBool::new(false));
        *p.io.lock().unwrap() = Some(AudioIo::slow_to_close(
            p.shared.clone(),
            raw_tx,
            Duration::from_millis(10),
            closed,
        ));
        let (session, _room) = session_on(p.clone());
        let ended = drop_call(
            &session.alive,
            (&p.alive, &p.shared),
            &p.io,
            &session.rx,
            || false,
        );
        assert_eq!(ended, Dropped::Ended);
        assert!(p.io.lock().unwrap().is_none(), "devices left open");
    }

    /// LiveKit's "disconnected" for a session something else already ended (a leave's or a
    /// rejoin's close of it, a failed publish): nothing to hand over, nothing to report (that
    /// one says what happened), and the pipeline (maybe the next room's) is left alone.
    #[tokio::test(flavor = "multi_thread")]
    async fn dropping_a_session_already_ended_does_nothing() {
        let (p, _raw_tx) = deviceless_pipeline();
        let (session, _room) = session_on(p.clone());
        session.alive.store(false, Ordering::SeqCst); // a leave got there first
        let mut asked = false;
        let outcome = drop_call(
            &session.alive,
            (&p.alive, &p.shared),
            &p.io,
            &session.rx,
            || {
                asked = true;
                true
            },
        );
        assert_eq!(outcome, Dropped::AlreadyOver);
        assert!(!asked, "handed to the rejoin loop");
        assert!(p.alive.load(Ordering::SeqCst), "the pipeline was stopped");
    }

    /// The user's Leave during a device reopen (up to SETTLE_WAIT): out of the room at once, not
    /// after the reopen; a rejoin's teardown still waits the reopen out first.
    #[tokio::test(flavor = "multi_thread")]
    async fn leave_closes_the_room_before_waiting_out_a_reopen() {
        for announce in [true, false] {
            let (p, _raw_tx) = deviceless_pipeline();
            let reopen =
                reopen_in_flight(&p, |_| std::thread::sleep(Duration::from_millis(300))).await;
            let (session, room) = session_on(p.clone());
            let t = Instant::now();
            session.end(announce).await;
            let close_after = room.0.lock().unwrap().expect("room never closed") - t;
            if announce {
                assert!(
                    close_after < Duration::from_millis(100),
                    "Leave stayed in the room {close_after:?}"
                );
            } else {
                assert!(
                    close_after >= Duration::from_millis(250),
                    "a rejoin's teardown closed before the reopen finished: {close_after:?}"
                );
            }
            reopen.await.unwrap();
        }
    }

    /// LiveKit holds its runtime weakly: without our handle it dies with each call's last Room
    /// and the next join rebuilds it (threads, factory: hundreds of ms on the first join).
    #[test]
    fn the_webrtc_runtime_outlives_its_rooms() {
        use livekit::rtc_engine::lk_runtime::LkRuntime;
        let vm = VoiceManager::new(Arc::new(|_| {}));
        vm.keep_runtime();
        let weak = Arc::downgrade(&LkRuntime::instance());
        assert!(
            weak.upgrade().is_some(),
            "torn down when its last user went"
        );
        // Other tests' rooms may hold the runtime at the same time, which would keep it up on
        // its own: check that what keeps it up is our handle on the very runtime LiveKit uses.
        let ours = vm.lk.lock().unwrap().clone().expect("no handle kept");
        assert!(Arc::ptr_eq(&ours, &LkRuntime::instance()));
    }

    /// A hover warms the runtime off the async threads, and keeps it the same way.
    #[tokio::test]
    async fn hovering_warms_and_keeps_the_webrtc_runtime() {
        use livekit::rtc_engine::lk_runtime::LkRuntime;
        let vm = VoiceManager::new(Arc::new(|_| {}));
        vm.warm_runtime();
        let deadline = Instant::now() + Duration::from_secs(10);
        while vm.lk.lock().unwrap().is_none() && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let ours = vm.lk.lock().unwrap().clone().expect("never warmed");
        assert!(Arc::ptr_eq(&ours, &LkRuntime::instance()));
        vm.warm_runtime(); // warm already: nothing to do
    }

    #[tokio::test]
    async fn signing_out_forgets_prefetched_tokens() {
        let app = testing::spawn().await;
        let (_, token) = testing::register(&app, "alex").await;
        let s = testing::create_server(&app, &token, "Main").await;
        let api = Api::new(&format!("http://{}", app.addr));
        let lounge = api
            .channels(&token, s.id)
            .await
            .unwrap()
            .into_iter()
            .find(|c| c.kind == pulse_protocol::rest::ChannelKind::Voice)
            .unwrap();
        let vm = VoiceManager::new(Arc::new(|_| {}));
        vm.prefetch(&api, &token, lounge.id);
        vm.forget_tokens();
        assert!(
            vm.tokens
                .take(&token, lounge.id, Instant::now())
                .await
                .is_none()
        );
    }

    #[tokio::test]
    async fn diagnostics_dont_wait_on_a_stuck_voice_session() {
        // a hung device reopen holds the session lock; the bug report must still go out
        let vm = VoiceManager::new(Arc::new(|_| {}));
        let _held = vm.session.lock().await;
        let d = tokio::time::timeout(Duration::from_secs(3), vm.diagnostics())
            .await
            .expect("diagnostics waited on the lock");
        assert_eq!(d["state"], "busy");
    }

    #[tokio::test]
    async fn the_report_view_doesnt_wait_either_and_is_empty_out_of_a_call() {
        let vm = VoiceManager::new(Arc::new(|_| {}));
        let v = vm.report_view().await;
        assert_eq!(v.state, "not_in_call");
        assert!(v.cfg.is_none() && v.input.is_none() && v.mic_kbps.is_none());
        let _held = vm.session.lock().await;
        let v = tokio::time::timeout(Duration::from_secs(3), vm.report_view())
            .await
            .expect("the report view waited on the lock");
        assert_eq!(v.state, "busy");
    }

    /// #352: "disconnected" carries why the call ended (null for a leave of our own).
    #[test]
    fn state_event_serialises_its_end_reason_for_the_ui() {
        let e = VoiceEvent::State {
            channel_id: None,
            connection: Connection::Disconnected,
            controls: Controls::default(),
            reason: Some(EndReason::OtherDevice),
        };
        let v = serde_json::to_value(&e).unwrap();
        assert_eq!(v["kind"], "state");
        assert_eq!(v["reason"], "other_device");
        let e = VoiceEvent::State {
            channel_id: None,
            connection: Connection::Disconnected,
            controls: Controls::default(),
            reason: None,
        };
        assert_eq!(
            serde_json::to_value(&e).unwrap()["reason"],
            serde_json::Value::Null
        );
    }

    #[test]
    fn mic_event_serialises_for_the_ui() {
        let e = VoiceEvent::Mic {
            live: false,
            error: Some("Couldn't send your mic".into()),
            retrying: true,
        };
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({"kind":"mic","live":false,"error":"Couldn't send your mic","retrying":true})
        );
    }

    /// What `report_publish` did, run with fakes.
    struct Reported {
        events: Vec<VoiceEvent>,
        closed: bool,
        torn_down: bool,
        /// Epochs handed to the rejoin loop.
        handed_back: Vec<u64>,
        /// `publish_retries` afterwards.
        retries: u32,
        after: AfterPublish,
    }

    /// `rejoin`: Some(epoch) for a rejoin's session. `retries`: `publish_retries` before.
    async fn reported_as(
        published: Result<bool, String>,
        connected: bool,
        alive: bool,
        rejoin: Option<u64>,
        retries: u32,
    ) -> Reported {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let events: EventSink = Arc::new(move |e| sink.lock().unwrap().push(e));
        let (tx, rx) = tokio::sync::oneshot::channel();
        if connected {
            tx.send(()).unwrap();
        } else {
            drop(tx);
        }
        let closed = Arc::new(AtomicBool::new(false));
        let (dropped_tx, mut dropped_rx) = mpsc::unbounded_channel();
        let watch = PublishWatch {
            alive: Arc::new(AtomicBool::new(alive)),
            room: Arc::new(FakeRoom(closed.clone())),
            events,
            controls: Arc::new(Mutex::new(Controls::default())),
            channel: ChannelId::new(),
            rejoin: rejoin.map(|e| (e, Some(dropped_tx))),
            retries: Arc::new(AtomicU32::new(retries)),
        };
        let torn_down = AtomicBool::new(false);
        let after = report_publish(published, Some(rx), &watch, || {
            torn_down.store(true, Ordering::SeqCst)
        })
        .await;
        let mut handed_back = Vec::new();
        while let Ok(e) = dropped_rx.try_recv() {
            handed_back.push(e);
        }
        let events = seen.lock().unwrap().clone();
        Reported {
            events,
            closed: closed.load(Ordering::SeqCst),
            torn_down: torn_down.into_inner(),
            handed_back,
            retries: watch.retries.load(Ordering::SeqCst),
            after,
        }
    }

    /// A user's own join.
    async fn reported(
        published: Result<bool, String>,
        connected: bool,
        alive: bool,
    ) -> (Vec<VoiceEvent>, bool, bool) {
        let r = reported_as(published, connected, alive, None, 0).await;
        (r.events, r.closed, r.torn_down)
    }

    #[tokio::test]
    async fn a_published_mic_is_reported_live() {
        let (seen, closed, torn_down) = reported(Ok(true), true, true).await;
        assert!(
            matches!(
                &seen[..],
                [
                    VoiceEvent::Stage {
                        stage: JoinStage::Connected,
                        attempt: None
                    },
                    VoiceEvent::Mic {
                        live: true,
                        error: None,
                        ..
                    }
                ]
            ),
            "{seen:?}"
        );
        assert!(!closed && !torn_down);
    }

    /// A join while server muted (#147): connected, but the mic isn't out, and it says so.
    #[tokio::test]
    async fn a_join_while_server_muted_reports_the_mic_not_live() {
        let (seen, closed, torn_down) = reported(Ok(false), true, true).await;
        assert!(
            matches!(
                &seen[..],
                [
                    VoiceEvent::Stage {
                        stage: JoinStage::Connected,
                        attempt: None
                    },
                    VoiceEvent::Mic {
                        live: false,
                        error: None,
                        ..
                    }
                ]
            ),
            "{seen:?}"
        );
        assert!(!closed && !torn_down, "not a failed publish");
    }

    /// A mic that made it in ends a streak of failed rejoin publishes.
    #[tokio::test]
    async fn a_published_mic_resets_the_publish_retries() {
        let r = reported_as(Ok(true), true, true, Some(3), 1).await;
        assert_eq!(r.retries, 0);
        assert!(r.handed_back.is_empty());
    }

    /// A late "published" from a session already torn down says nothing about the rejoin that
    /// replaced it: that one's streak of failed publishes stands.
    #[tokio::test]
    async fn a_dead_sessions_late_publish_leaves_the_retries_alone() {
        let r = reported_as(Ok(true), true, false, Some(3), 2).await;
        assert_eq!(r.retries, 2);
        assert!(r.events.is_empty(), "{:?}", r.events);
    }

    /// #351: a mic that never made it in doesn't end the call: others can still be heard. It's
    /// connected, listen-only, says why, and the mic is tried again.
    #[tokio::test]
    async fn a_failed_publish_keeps_the_call_listen_only() {
        let r = reported_as(Err("timed out".into()), true, true, None, 0).await;
        assert!(!r.closed && !r.torn_down, "the call stays up");
        assert!(r.handed_back.is_empty(), "a user's join isn't rejoined");
        assert_eq!(r.after, AfterPublish::Retry);
        let seen = r.events;
        assert!(
            matches!(
                &seen[..],
                [
                    VoiceEvent::Stage { stage: JoinStage::Connected, attempt: None },
                    VoiceEvent::Mic { live: false, error: Some(e), retrying: true },
                ] if e == "Couldn't send your mic: timed out"
            ),
            "{seen:?}"
        );
    }

    /// A watch on a fresh session, its events collected.
    fn watch_collecting(
        rejoin: Option<(u64, Option<mpsc::UnboundedSender<u64>>)>,
    ) -> (PublishWatch<FakeRoom>, Arc<Mutex<Vec<VoiceEvent>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let watch = PublishWatch {
            alive: Arc::new(AtomicBool::new(true)),
            room: Arc::new(FakeRoom(Arc::new(AtomicBool::new(false)))),
            events: Arc::new(move |e| sink.lock().unwrap().push(e)),
            controls: Arc::new(Mutex::new(Controls::default())),
            channel: ChannelId::new(),
            rejoin,
            retries: Arc::new(AtomicU32::new(0)),
        };
        (watch, seen)
    }

    /// #351: after a failed publish the mic is tried again on a backoff, and goes live once it's
    /// in; "connected" is said once.
    #[tokio::test(start_paused = true)]
    async fn a_failed_publish_is_retried_until_the_mic_is_out() {
        let (watch, seen) = watch_collecting(None);
        let (tx, rx) = tokio::sync::oneshot::channel();
        tx.send(()).unwrap();
        let tries = AtomicU32::new(0);
        let started = tokio::time::Instant::now();
        let torn_down = AtomicBool::new(false);
        publish_until_out(
            || {
                let n = tries.fetch_add(1, Ordering::SeqCst);
                async move {
                    if n < 2 {
                        Err("timed out".to_string())
                    } else {
                        Ok(true)
                    }
                }
            },
            rx,
            &watch,
            || torn_down.store(true, Ordering::SeqCst),
        )
        .await;
        assert_eq!(tries.load(Ordering::SeqCst), 3);
        // 1 s then 2 s (±20 %)
        let waited = started.elapsed();
        assert!(
            waited >= Duration::from_millis(2400) && waited <= Duration::from_millis(3600),
            "{waited:?}"
        );
        assert!(!torn_down.load(Ordering::SeqCst));
        let seen = seen.lock().unwrap().clone();
        let connected = seen
            .iter()
            .filter(|e| {
                matches!(
                    e,
                    VoiceEvent::Stage {
                        stage: JoinStage::Connected,
                        ..
                    }
                )
            })
            .count();
        assert_eq!(connected, 1, "{seen:?}");
        assert!(
            matches!(
                seen.last(),
                Some(VoiceEvent::Mic {
                    live: true,
                    error: None,
                    ..
                })
            ),
            "{seen:?}"
        );
    }

    /// The retrying stops once the session is over (a leave, a drop).
    #[tokio::test(start_paused = true)]
    async fn publish_retries_stop_when_the_session_ends() {
        let (watch, _seen) = watch_collecting(None);
        let (tx, rx) = tokio::sync::oneshot::channel();
        tx.send(()).unwrap();
        let tries = AtomicU32::new(0);
        let alive = watch.alive.clone();
        publish_until_out(
            || {
                let n = tries.fetch_add(1, Ordering::SeqCst);
                if n == 1 {
                    alive.store(false, Ordering::SeqCst); // left during the second try
                }
                async { Err("timed out".to_string()) }
            },
            rx,
            &watch,
            || {},
        )
        .await;
        assert_eq!(tries.load(Ordering::SeqCst), 2);
    }

    /// Right after a drop is when a publish most likely times out: a rejoin's failed publish goes
    /// back to the rejoin loop (still "reconnecting"), not to "disconnected".
    #[tokio::test]
    async fn a_rejoins_failed_publish_is_rejoined_again() {
        let r = reported_as(Err("timed out".into()), true, true, Some(7), 0).await;
        assert!(r.closed && r.torn_down);
        assert_eq!(r.handed_back, vec![7]);
        assert_eq!(r.retries, 1);
        let seen = r.events;
        assert!(
            matches!(
                &seen[..],
                [VoiceEvent::State {
                    channel_id: Some(_),
                    connection: Connection::Reconnecting,
                    ..
                }]
            ),
            "{seen:?}"
        );
    }

    /// Bounded: a rejoin whose publish keeps failing stops rejoining once the retries are used
    /// up, and stays in the call listen-only (#351).
    #[tokio::test]
    async fn a_rejoins_publish_failing_past_the_cap_stays_listen_only() {
        let r = reported_as(
            Err("timed out".into()),
            true,
            true,
            Some(7),
            PUBLISH_RETRIES,
        )
        .await;
        assert!(!r.closed && !r.torn_down);
        assert!(r.handed_back.is_empty());
        assert_eq!(r.after, AfterPublish::Retry);
        let seen = r.events;
        assert!(
            matches!(
                &seen[..],
                [
                    VoiceEvent::Stage {
                        stage: JoinStage::Connected,
                        ..
                    },
                    VoiceEvent::Mic {
                        live: false,
                        error: Some(_),
                        ..
                    },
                ]
            ),
            "{seen:?}"
        );
    }

    /// The session is already being torn down (a leave, or a rejoin replacing it): its close is
    /// what failed the publish. Say nothing: no "disconnected" flash during a rejoin.
    #[tokio::test]
    async fn a_publish_failing_during_teardown_says_nothing() {
        let (seen, closed, torn_down) = reported(Err("closed".into()), true, false).await;
        assert!(seen.is_empty(), "{seen:?}");
        assert!(!closed && !torn_down);
        let (seen, ..) = reported(Ok(true), true, false).await;
        assert!(seen.is_empty(), "{seen:?}");
        let r = reported_as(Err("closed".into()), true, false, Some(7), 0).await;
        assert!(r.events.is_empty() && r.handed_back.is_empty());
    }

    /// The join never got to "connected" (cancelled): its room guard closes the room; the
    /// publish reports nothing, so no event can land after the join's own "disconnected".
    #[tokio::test]
    async fn a_publish_for_a_join_that_never_connected_says_nothing() {
        for published in [Ok(true), Ok(false), Err("closed".to_string())] {
            let (seen, _, torn_down) = reported(published, false, true).await;
            assert!(seen.is_empty(), "{seen:?}");
            assert!(!torn_down);
        }
    }

    #[test]
    fn echo_event_serialises_for_the_ui() {
        let e = VoiceEvent::Echo {
            mode: echo::EchoMode::Auto,
            running: false,
            output: echo::Output::Headphones,
        };
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({"kind":"echo","mode":"auto","running":false,"output":"headphones"})
        );
    }

    #[test]
    fn noise_suppression_event_serialises_for_the_ui() {
        let e = VoiceEvent::NoiseSuppression {
            active: crate::voice::denoise::NsLevel::Standard,
            note: Some("Strong unavailable, using Standard".into()),
        };
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({"kind":"noise_suppression","active":"standard","note":"Strong unavailable, using Standard"})
        );
        let l = VoiceEvent::Levels {
            mic: 0.0,
            speaker: 0.0,
            gate_open: true,
        };
        assert_eq!(serde_json::to_value(&l).unwrap()["gate_open"], true);
    }

    #[test]
    fn levels_go_to_the_ui_only_while_a_meter_is_shown() {
        let controls = Arc::new(Mutex::new(Controls::default()));
        let shared = Shared::new(&AudioConfig::default(), controls.clone(), PEER_BUFFER_MS);
        shared.add_mic_level(0.3, true);
        assert!(meter_update(&shared).is_none(), "nobody is looking");
        controls.lock().unwrap().watch_meters(true);
        shared.add_mic_level(0.3, true);
        match meter_update(&shared) {
            Some(VoiceEvent::Levels { mic, gate_open, .. }) => {
                assert!(
                    (mic - 0.3).abs() < 1e-3,
                    "only this tick's level, got {mic}"
                );
                assert!(gate_open);
            }
            other => panic!("expected levels, got {other:?}"),
        }
        controls.lock().unwrap().watch_meters(false);
        shared.add_mic_level(0.3, true);
        assert!(meter_update(&shared).is_none(), "meter closed");
    }

    #[test]
    fn mic_is_published_at_64_kbps_with_dtx_and_red() {
        let o = mic_publish_options(0);
        assert_eq!(o.audio_encoding.map(|e| e.max_bitrate), Some(64_000));
        assert!(o.dtx && o.red);
        assert_eq!(o.source, TrackSource::Microphone);
    }

    /// A channel's bitrate (#75) is the mic's cap; everything else about the mic stays.
    #[test]
    fn a_channel_bitrate_is_the_mics_cap() {
        let o = mic_publish_options(96);
        assert_eq!(o.audio_encoding.map(|e| e.max_bitrate), Some(96_000));
        assert!(o.dtx && o.red);
        // Default (0) is 64 kbps; whatever a server sends stays inside 64..=128 (mono voice, #587)
        assert_eq!(mic_bps(0), 64_000);
        assert_eq!(mic_bps(32), 64_000);
        assert_eq!(mic_bps(128), 128_000);
    }

    /// Channels set to 192 or 256 kbps when the mic was stereo send mono voice's top (#587).
    #[test]
    fn the_old_stereo_presets_send_mono_voices_top() {
        assert_eq!(mic_bps(192), 128_000);
        assert_eq!(mic_bps(256), 128_000);
        assert_eq!(mic_bps(510), 128_000);
        assert_eq!(mic_bps(u32::MAX), 128_000);
        let o = mic_publish_options(256);
        assert_eq!(o.audio_encoding.map(|e| e.max_bitrate), Some(128_000));
    }

    /// Outside a call the bitrate is only kept, for the next join there (and rejoins) to read.
    #[tokio::test]
    async fn a_channel_bitrate_is_kept_for_its_next_call() {
        let vm = VoiceManager::new(Arc::new(|_| {}));
        let (lounge, other) = (ChannelId::new(), ChannelId::new());
        assert!(!vm.set_channel_bitrate(lounge, Some(384)).await);
        assert_eq!(vm.bitrate_of(lounge).load(Ordering::SeqCst), 384);
        assert_eq!(vm.bitrate_of(other).load(Ordering::SeqCst), 0);
        assert!(!vm.set_channel_bitrate(lounge, None).await);
        assert_eq!(vm.bitrate_of(lounge).load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_live_bitrate_change_edits_the_first_encoding_only() {
        use livekit::webrtc::rtp_parameters::{RtpEncodingParameters, RtpParameters};
        // not published yet (no encodings): nothing to change
        assert!(with_max_bitrate(RtpParameters::default(), 128_000).is_none());
        let mut p = RtpParameters::default();
        p.encodings.push(RtpEncodingParameters {
            max_bitrate: Some(64_000),
            ..Default::default()
        });
        let p = with_max_bitrate(p, 128_000).unwrap();
        assert_eq!(p.encodings.len(), 1);
        assert_eq!(p.encodings[0].max_bitrate, Some(128_000));
        assert!(p.encodings[0].active);
    }
    use pulse_server::testing;

    /// I7: a join that fails (here: text channel → 400, before any LiveKit work) must leave the UI
    /// in "disconnected", not stuck on "connecting".
    #[tokio::test]
    async fn failed_join_reports_disconnected() {
        let app = testing::spawn().await;
        let (_, token) = testing::register(&app, "alex").await;
        let s = testing::create_server(&app, &token, "Main").await;
        let general = testing::general(&app, &token, s.id).await;
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let vm = VoiceManager::new(Arc::new(move |e| sink.lock().unwrap().push(e)));
        let api = Api::new(&format!("http://{}", app.addr));
        let r = vm
            .join(
                &api,
                &token,
                general.id,
                AudioConfig::default(),
                AudioMode::Null(48_000),
            )
            .await;
        assert!(r.is_err());
        let last = seen.lock().unwrap().iter().rev().find_map(|e| match e {
            VoiceEvent::State {
                channel_id,
                connection,
                ..
            } => Some((*channel_id, *connection)),
            _ => None,
        });
        assert_eq!(last, Some((None, Connection::Disconnected)));
        assert_eq!(vm.current_channel().await, None);
    }

    /// Field bug 2026-10-02: a join stuck connecting held the op lock and Leave waited forever.
    /// Leave must cancel an in-flight join promptly, and the join must report Disconnected.
    #[tokio::test]
    async fn leave_cancels_a_stuck_join() {
        let mut cfg = testing::test_config();
        cfg.livekit_url = "ws://10.255.255.1:7880".into(); // never answers
        let app = testing::spawn_with(cfg).await;
        let (_, token) = testing::register(&app, "alex").await;
        let s = testing::create_server(&app, &token, "Main").await;
        let api = Api::new(&format!("http://{}", app.addr));
        let lounge = api
            .channels(&token, s.id)
            .await
            .unwrap()
            .into_iter()
            .find(|c| c.kind == pulse_protocol::rest::ChannelKind::Voice)
            .unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let vm = Arc::new(VoiceManager::new(Arc::new(move |e| {
            sink.lock().unwrap().push(e)
        })));
        let (vm2, api2, token2) = (vm.clone(), api.clone(), token.clone());
        let joining = tokio::spawn(async move {
            vm2.join(
                &api2,
                &token2,
                lounge.id,
                AudioConfig::default(),
                AudioMode::Null(48_000),
            )
            .await
        });
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        let started = std::time::Instant::now();
        tokio::time::timeout(std::time::Duration::from_secs(2), vm.leave())
            .await
            .expect("leave waited behind a stuck join");
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
        let r = tokio::time::timeout(std::time::Duration::from_secs(2), joining)
            .await
            .expect("join didn't stop")
            .unwrap();
        assert!(r.is_err(), "cancelled join must fail");
        assert_eq!(vm.current_channel().await, None);
        let last = seen.lock().unwrap().iter().rev().find_map(|e| match e {
            VoiceEvent::State { connection, .. } => Some(*connection),
            _ => None,
        });
        assert_eq!(last, Some(Connection::Disconnected));
    }

    /// `Stage`/`State` events as tags (`stage:connecting`, `stage:reconnecting:2`,
    /// `state:disconnected`), by their wire names.
    fn tags_of(seen: &Mutex<Vec<VoiceEvent>>) -> Vec<String> {
        fn wire(v: &impl Serialize) -> String {
            serde_json::to_value(v)
                .unwrap()
                .as_str()
                .unwrap()
                .to_string()
        }
        seen.lock()
            .unwrap()
            .iter()
            .filter_map(|e| match e {
                VoiceEvent::Stage { stage, attempt } => Some(match attempt {
                    Some(n) => format!("stage:{}:{n}", wire(stage)),
                    None => format!("stage:{}", wire(stage)),
                }),
                VoiceEvent::State { connection, .. } => Some(format!("state:{}", wire(connection))),
                _ => None,
            })
            .collect()
    }

    fn position(tags: &[String], tag: &str) -> usize {
        tags.iter()
            .position(|t| t == tag)
            .unwrap_or_else(|| panic!("no {tag} in {tags:?}"))
    }

    /// A manager whose events land in the returned list.
    fn collecting_manager() -> (VoiceManager, Arc<Mutex<Vec<VoiceEvent>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let vm = VoiceManager::new(Arc::new(move |e| sink.lock().unwrap().push(e)));
        (vm, seen)
    }

    fn stale_link(vm: &VoiceManager) {
        *vm.link.server.lock().unwrap() = Some("voice.example.test".into());
        vm.link
            .history
            .lock()
            .unwrap()
            .push(tokio::time::Instant::now(), 40.0);
    }

    fn link_is_clear(vm: &VoiceManager) -> bool {
        vm.link.server.lock().unwrap().is_none()
            && vm
                .link
                .history
                .lock()
                .unwrap()
                .points(tokio::time::Instant::now())
                .is_empty()
    }

    /// A webview reload with the status panel open: the old page's close never comes, so the
    /// 1 s link polling must stop with it (the new page reopens it if it shows the panel).
    #[test]
    fn a_reloaded_page_stops_link_watching() {
        let (vm, _) = collecting_manager();
        vm.watch_link(true);
        vm.watch_meters(true);
        vm.reset_page_views();
        assert!(!vm.link.is_watching(), "link polling outlived the page");
        assert!(!vm.controls.lock().unwrap().meters_shown());
    }

    /// A webview reload with reactive rings on screen: the old page's unwatch never comes, so
    /// ring levels stop until the new page watches again (#651).
    #[test]
    fn a_reloaded_page_stops_ring_levels() {
        let (vm, _) = collecting_manager();
        vm.watch_rings(true);
        assert!(vm.controls.lock().unwrap().rings_shown());
        vm.reset_page_views();
        assert!(!vm.controls.lock().unwrap().rings_shown());
    }

    /// A join that never got a session (failed or cancelled) must not leave the last call's
    /// server and ping history behind.
    #[tokio::test]
    async fn leave_without_a_session_still_clears_the_link() {
        let (vm, _) = collecting_manager();
        stale_link(&vm);
        vm.leave().await;
        assert!(link_is_clear(&vm));
    }

    /// A channel switch detaches the old room: its server and history go with it.
    #[tokio::test]
    async fn detach_clears_the_link() {
        let (vm, _) = collecting_manager();
        stale_link(&vm);
        assert!(vm.detach_locked().await.is_none());
        assert!(link_is_clear(&vm));
    }

    /// alex's token, a client for `app`, and the voice channel of alex's new server.
    async fn alex_and_a_voice_channel(app: &testing::TestApp) -> (String, Api, ChannelId) {
        let (_, token) = testing::register(app, "alex").await;
        let s = testing::create_server(app, &token, "Main").await;
        let api = Api::new(&format!("http://{}", app.addr));
        let lounge = api
            .channels(&token, s.id)
            .await
            .unwrap()
            .into_iter()
            .find(|c| c.kind == pulse_protocol::rest::ChannelKind::Voice)
            .unwrap();
        (token, api, lounge.id)
    }

    /// A config whose LiveKit refuses connections at once.
    fn unreachable_livekit() -> pulse_server::config::Config {
        let mut cfg = testing::test_config();
        cfg.livekit_url = "ws://127.0.0.1:1".into();
        cfg
    }

    async fn join_null(
        vm: &VoiceManager,
        api: &Api,
        token: &str,
        channel: ChannelId,
    ) -> Result<(), VoiceError> {
        vm.join(
            api,
            token,
            channel,
            AudioConfig::default(),
            AudioMode::Null(48_000),
        )
        .await
    }

    #[tokio::test]
    async fn a_failed_token_request_stops_after_requesting_access() {
        let app = testing::spawn().await;
        let (_, api, lounge) = alex_and_a_voice_channel(&app).await;
        let (_, sam) = testing::register(&app, "sam").await;
        let (vm, seen) = collecting_manager();
        assert!(join_null(&vm, &api, &sam, lounge).await.is_err());
        assert_eq!(
            tags_of(&seen),
            [
                "state:connecting",
                "stage:requesting_access",
                "state:disconnected"
            ]
        );
    }

    #[tokio::test]
    async fn a_failed_connect_stops_after_connecting() {
        let app = testing::spawn_with(unreachable_livekit()).await;
        let (token, api, lounge) = alex_and_a_voice_channel(&app).await;
        let (vm, seen) = collecting_manager();
        assert!(join_null(&vm, &api, &token, lounge).await.is_err());
        let tags = tags_of(&seen);
        assert!(
            position(&tags, "stage:requesting_access") < position(&tags, "stage:connecting")
                && position(&tags, "stage:connecting") < position(&tags, "state:disconnected"),
            "{tags:?}"
        );
        assert!(
            !tags.contains(&"stage:starting_audio".to_string()),
            "{tags:?}"
        );
    }

    /// A join that fails leaves no server or ping history (the previous call's are cleared as the
    /// join detaches that room; `connect` stores the host only once the room is up, with no
    /// await after it, so a cancel can't land between the two).
    #[tokio::test]
    async fn a_failed_join_leaves_the_link_clear() {
        let app = testing::spawn_with(unreachable_livekit()).await;
        let (token, api, lounge) = alex_and_a_voice_channel(&app).await;
        let (vm, _) = collecting_manager();
        stale_link(&vm);
        assert!(join_null(&vm, &api, &token, lounge).await.is_err());
        assert!(link_is_clear(&vm));
    }

    #[tokio::test]
    async fn rejoin_attempts_are_numbered() {
        let app = testing::spawn_with(unreachable_livekit()).await;
        let (token, api, lounge) = alex_and_a_voice_channel(&app).await;
        let (mut vm, seen) = collecting_manager();
        vm.rejoin_unit = Duration::from_millis(1);
        let vm = Arc::new(vm);
        let runner = {
            let vm = vm.clone();
            tokio::spawn(async move { vm.run_rejoins().await })
        };
        vm.simulate_drop(&api, &token, lounge).await;
        tokio::time::timeout(Duration::from_secs(10), async {
            while vm.rejoins() < rejoin::MAX_ATTEMPTS || vm.rejoining().is_some() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("rejoin never finished");
        let tags = tags_of(&seen);
        let numbered: Vec<&String> = tags
            .iter()
            .filter(|t| t.starts_with("stage:reconnecting"))
            .collect();
        let expected: Vec<String> = (1..=rejoin::MAX_ATTEMPTS)
            .map(|n| format!("stage:reconnecting:{n}"))
            .collect();
        assert_eq!(numbered, expected.iter().collect::<Vec<_>>());
        assert_eq!(tags.last().map(String::as_str), Some("state:disconnected"));
        runner.abort();
    }

    #[test]
    fn stage_event_serialises_for_the_ui() {
        let e = VoiceEvent::Stage {
            stage: JoinStage::Reconnecting,
            attempt: Some(2),
        };
        assert_eq!(
            serde_json::to_string(&e).unwrap(),
            r#"{"kind":"stage","stage":"reconnecting","attempt":2}"#
        );
    }

    #[test]
    fn speaking_levels_event_serialises_for_the_ui() {
        let levels = [("U1".to_string(), 0.45f32), ("U2".to_string(), 1.0)].into();
        assert_eq!(
            serde_json::to_string(&VoiceEvent::SpeakingLevels { levels }).unwrap(),
            r#"{"kind":"speaking_levels","levels":{"U1":0.45,"U2":1.0}}"#
        );
    }

    #[test]
    fn muted_talk_event_serialises_for_the_ui() {
        assert_eq!(
            serde_json::to_string(&VoiceEvent::MutedTalk).unwrap(),
            r#"{"kind":"muted_talk"}"#
        );
        assert_eq!(
            serde_json::to_string(&VoiceEvent::MutedCue).unwrap(),
            r#"{"kind":"muted_cue"}"#
        );
    }

    #[test]
    fn heal_gave_up_event_serialises_for_the_ui() {
        // #793: the call's "Can't hear someone? Rejoin" hint
        assert_eq!(
            serde_json::to_string(&VoiceEvent::HealGaveUp).unwrap(),
            r#"{"kind":"heal_gave_up"}"#
        );
    }

    async fn states_of(seen: &Mutex<Vec<VoiceEvent>>) -> Vec<(Option<ChannelId>, Connection)> {
        seen.lock()
            .unwrap()
            .iter()
            .filter_map(|e| match e {
                VoiceEvent::State {
                    channel_id,
                    connection,
                    ..
                } => Some((*channel_id, *connection)),
                _ => None,
            })
            .collect()
    }

    /// Why the last "disconnected" said the call ended (#352).
    fn last_end_reason(seen: &Mutex<Vec<VoiceEvent>>) -> Option<EndReason> {
        seen.lock()
            .unwrap()
            .iter()
            .rev()
            .find_map(|e| match e {
                VoiceEvent::State {
                    connection: Connection::Disconnected,
                    reason,
                    ..
                } => Some(*reason),
                _ => None,
            })
            .flatten()
    }

    /// Run the rejoin loop on a simulated drop of `channel` until it's done.
    async fn rejoin_until_done(
        app: &testing::TestApp,
        token: &str,
        channel: ChannelId,
    ) -> (Arc<VoiceManager>, Arc<Mutex<Vec<VoiceEvent>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let mut vm = VoiceManager::new(Arc::new(move |e| sink.lock().unwrap().push(e)));
        vm.rejoin_unit = Duration::from_millis(5);
        let vm = Arc::new(vm);
        let runner = {
            let vm = vm.clone();
            tokio::spawn(async move { vm.run_rejoins().await })
        };
        let api = Api::new(&format!("http://{}", app.addr));
        vm.simulate_drop(&api, token, channel).await;
        tokio::time::timeout(Duration::from_secs(10), async {
            // the loop has started (it numbers its attempts) and finished
            while vm.rejoins() == 0 || vm.rejoining().is_some() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("rejoin never finished");
        runner.abort();
        (vm, seen)
    }

    /// A4: LiveKit gave up → voice rejoins by itself, says "reconnecting" for that channel the
    /// whole time (no "disconnected" flash), and gives up after MAX_ATTEMPTS, saying the
    /// connection was lost (#352). LiveKit unreachable makes every attempt fail fast.
    #[tokio::test]
    async fn a_dropped_call_is_rejoined_then_given_up_on() {
        let app = testing::spawn_with(unreachable_livekit()).await;
        let (token, _, lounge) = alex_and_a_voice_channel(&app).await;
        let (vm, seen) = rejoin_until_done(&app, &token, lounge).await;
        let states = states_of(&seen).await;
        let (last, before) = states.split_last().unwrap();
        assert_eq!(
            *last,
            (None, Connection::Disconnected),
            "gave up: {states:?}"
        );
        assert!(
            before
                .iter()
                .all(|s| *s == (Some(lounge), Connection::Reconnecting)),
            "{states:?}"
        );
        assert_eq!(vm.rejoins(), rejoin::MAX_ATTEMPTS);
        assert_eq!(last_end_reason(&seen), Some(EndReason::ConnectionLost));
    }

    /// #352: a rejoin the server refuses (here a 400: a text channel has no voice; a 404 or 403
    /// alike) stops at once instead of asking again for a minute, and says the call ended.
    #[tokio::test]
    async fn a_refused_rejoin_gives_up_at_once() {
        let app = testing::spawn().await;
        let (_, token) = testing::register(&app, "alex").await;
        let s = testing::create_server(&app, &token, "Main").await;
        let general = testing::general(&app, &token, s.id).await;
        let (vm, seen) = rejoin_until_done(&app, &token, general.id).await;
        assert_eq!(vm.rejoins(), 1);
        assert_eq!(
            states_of(&seen).await.last(),
            Some(&(None, Connection::Disconnected))
        );
        assert_eq!(last_end_reason(&seen), Some(EndReason::ConnectionLost));
    }

    /// #355: a rejoin waiting out its backoff tries at once when the network changes.
    #[tokio::test]
    async fn a_network_change_cuts_the_rejoin_backoff_short() {
        let app = testing::spawn_with(unreachable_livekit()).await;
        let (token, api, lounge) = alex_and_a_voice_channel(&app).await;
        let (mut vm, _) = collecting_manager();
        vm.rejoin_unit = Duration::from_secs(60); // the first attempt would wait about a minute
        let vm = Arc::new(vm);
        let runner = {
            let vm = vm.clone();
            tokio::spawn(async move { vm.run_rejoins().await })
        };
        vm.simulate_drop(&api, &token, lounge).await;
        tokio::time::timeout(Duration::from_secs(5), async {
            while vm.rejoins() == 0 {
                vm.network_changed();
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the network change didn't start an attempt");
        runner.abort();
    }

    /// A4: the user's Leave wins over a rejoin in progress, at once and for good.
    #[tokio::test]
    async fn leaving_stops_a_rejoin() {
        let app = testing::spawn().await;
        let (_, token) = testing::register(&app, "alex").await;
        let s = testing::create_server(&app, &token, "Main").await;
        let general = testing::general(&app, &token, s.id).await;
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let mut vm = VoiceManager::new(Arc::new(move |e| sink.lock().unwrap().push(e)));
        vm.rejoin_unit = Duration::from_millis(50);
        let vm = Arc::new(vm);
        let runner = {
            let vm = vm.clone();
            tokio::spawn(async move { vm.run_rejoins().await })
        };
        let api = Api::new(&format!("http://{}", app.addr));
        vm.simulate_drop(&api, &token, general.id).await;
        tokio::time::timeout(Duration::from_secs(3), async {
            while vm.rejoins() < 1 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("no rejoin attempt");
        vm.leave().await;
        let n = vm.rejoins();
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(vm.rejoins(), n, "kept rejoining after Leave");
        assert_eq!(vm.rejoining(), None);
        assert_eq!(
            states_of(&seen).await.last(),
            Some(&(None, Connection::Disconnected))
        );
        runner.abort();
    }

    /// A rejoin attempt that's stale (it checked the epoch just before the user joined something
    /// else) must stand down, not cancel the user's join that's still connecting.
    #[tokio::test]
    async fn a_stale_rejoin_never_cancels_the_users_join() {
        let mut cfg = testing::test_config();
        cfg.livekit_url = "ws://10.255.255.1:7880".into(); // never answers: the join stays pending
        let app = testing::spawn_with(cfg).await;
        let (_, token) = testing::register(&app, "alex").await;
        let s = testing::create_server(&app, &token, "Main").await;
        let api = Api::new(&format!("http://{}", app.addr));
        let lounge = api
            .channels(&token, s.id)
            .await
            .unwrap()
            .into_iter()
            .find(|c| c.kind == pulse_protocol::rest::ChannelKind::Voice)
            .unwrap();
        let vm = Arc::new(VoiceManager::new(Arc::new(|_| {})));
        let stale = vm.epoch.load(Ordering::SeqCst); // what the rejoin saw
        let (vm2, api2, token2) = (vm.clone(), api.clone(), token.clone());
        let users_join = tokio::spawn(async move {
            vm2.join(
                &api2,
                &token2,
                lounge.id,
                AudioConfig::default(),
                AudioMode::Null(48_000),
            )
            .await
        });
        tokio::time::sleep(Duration::from_millis(300)).await; // connecting now
        let r = vm
            .join_inner(
                &api,
                &token,
                lounge.id,
                AudioConfig::default(),
                AudioMode::Null(48_000),
                Some(Rejoin {
                    epoch: stale,
                    heal: None,
                }),
            )
            .await;
        assert!(matches!(r, Err(VoiceError::Cancelled)), "{r:?}");
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(
            !users_join.is_finished(),
            "the stale rejoin cancelled the user's join"
        );
        // and Leave can still cancel it (the rejoin didn't take its cancel handle)
        tokio::time::timeout(Duration::from_secs(2), vm.leave())
            .await
            .expect("leave hung");
        let r = tokio::time::timeout(Duration::from_secs(2), users_join)
            .await
            .expect("Leave didn't cancel the user's join")
            .unwrap();
        assert!(matches!(r, Err(VoiceError::Cancelled)), "{r:?}");
    }

    fn idle_reopener() -> Arc<Reopener> {
        let cfg = AudioConfig::default();
        let shared = Shared::new(&cfg, Default::default(), PEER_BUFFER_MS);
        let (raw_tx, _raw_rx) = rings::raw_queue();
        Arc::new(Reopener {
            cfg: Arc::new(Mutex::new(cfg)),
            io: Arc::new(Mutex::new(None)),
            shared,
            raw_tx,
            alive: Arc::new(AtomicBool::new(false)),
            one_at_a_time: tokio::sync::Mutex::new(()),
            failed: Default::default(),
            count: Default::default(),
            gaps_owed: AtomicBool::new(false),
        })
    }

    /// A rejoin's teardown waits for a device reopen that's still running, so it doesn't open
    /// the same (Bluetooth) device while the reopen still holds it.
    #[tokio::test]
    async fn teardown_waits_for_a_device_reopen_in_flight() {
        let r = idle_reopener();
        let held = {
            let r = r.clone();
            tokio::spawn(async move {
                let _turn = r.one_at_a_time.lock().await; // a reopen in flight
                tokio::time::sleep(Duration::from_millis(300)).await;
            })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        let t = Instant::now();
        r.settle().await;
        assert!(
            t.elapsed() >= Duration::from_millis(250),
            "{:?}",
            t.elapsed()
        );
        held.await.unwrap();
    }
}
