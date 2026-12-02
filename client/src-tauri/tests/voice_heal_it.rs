//! The voice self-heal (#217): a subscribed voice track that stays stalled while the peer talks
//! is healed by rejoining on a new WebRTC runtime, quietly, with the devices and the user's own
//! state carried over; at most once per window, and never again once it didn't help. Needs the
//! dev LiveKit (`just dev-livekit`); run with `just voice-it`, or
//! `cargo test -p pulse-client --test voice_heal_it -- --ignored --test-threads=1`.
//!
//! The stall is simulated (`VoiceManager::simulate_dead_receive`): the voice frames WebRTC hands
//! over are dropped before the receive loop, while sam's packets really arrive. sam talks from a
//! child process of this test binary: a peer in this process would hold the old WebRTC runtime.

use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pulse_client::api::Api;
use pulse_client::voice::devices::AudioConfig;
use pulse_client::voice::{AudioMode, Connection, VoiceEvent, VoiceManager};
use pulse_protocol::ids::ChannelId;
use pulse_server::testing;

mod common;
use common::{levels_over, livekit_turn};

const DEV_SECRET: &str = "pulse-dev-secret-0123456789abcdefghij";

fn dev_livekit(scheme: &str) -> String {
    let port = std::env::var("PULSE_DEV_LIVEKIT_PORT").unwrap_or_else(|_| "7880".into());
    format!("{scheme}://127.0.0.1:{port}")
}

#[must_use]
async fn eventually<F, Fut>(within: Duration, mut check: F) -> bool
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let deadline = tokio::time::Instant::now() + within;
    loop {
        if check().await {
            return true;
        }
        if tokio::time::Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// How long a stall lasts before it is healed, in these tests (production: 45 s).
const HEAL_AFTER: Duration = Duration::from_secs(6);

/// Where `sam_talks_from_another_process` connects (unset: it does nothing).
const SAM_URL: &str = "PULSE_IT_SAM_URL";
const SAM_TOKEN: &str = "PULSE_IT_SAM_TOKEN";

/// Not a test of its own: sam's side, run in a child process of this binary (`OtherProcess`).
/// Talks (a tone, real time) until killed, five minutes at most; does nothing in the suite.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "sam's side of the self-heal tests"]
async fn sam_talks_from_another_process() {
    use livekit::options::TrackPublishOptions;
    use livekit::prelude::*;
    use livekit::webrtc::audio_frame::AudioFrame;
    use livekit::webrtc::audio_source::native::NativeAudioSource;
    use livekit::webrtc::audio_source::{AudioSourceOptions, RtcAudioSource};

    let (Ok(url), Ok(token)) = (std::env::var(SAM_URL), std::env::var(SAM_TOKEN)) else {
        return;
    };
    let mut opts = RoomOptions::default();
    opts.auto_subscribe = false;
    let (room, _events) = Room::connect(&url, &token, opts).await.unwrap();
    let src = NativeAudioSource::new(AudioSourceOptions::default(), 48_000, 1, 0);
    let track = LocalAudioTrack::create_audio_track("mic", RtcAudioSource::Native(src.clone()));
    room.local_participant()
        .publish_track(
            LocalTrack::Audio(track),
            TrackPublishOptions {
                source: TrackSource::Microphone,
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let tone: Vec<i16> = (0..480)
        .map(|i| ((i as f32 * 0.13).sin() * 8000.0) as i16)
        .collect();
    let start = tokio::time::Instant::now();
    for k in 1..30_000u64 {
        let frame = AudioFrame {
            data: tone.clone().into(),
            sample_rate: 48_000,
            num_channels: 1,
            samples_per_channel: 480,
        };
        src.capture_frame(&frame).await.unwrap();
        tokio::time::sleep_until(start + Duration::from_millis(10 * k)).await;
    }
}

/// A child process of this test binary, killed when dropped.
struct OtherProcess(std::process::Child);

impl OtherProcess {
    fn sam_talks(url: &str, token: &str) -> Self {
        let child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "sam_talks_from_another_process",
                "--test-threads=1",
                "--quiet",
            ])
            .env(SAM_URL, url)
            .env(SAM_TOKEN, token)
            .stdout(std::process::Stdio::null())
            .spawn()
            .expect("spawn sam");
        OtherProcess(child)
    }
}

impl Drop for OtherProcess {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// alex (through Pulse, with the rejoin loop running) and sam (talking, from another process)
/// in a Lounge; alex not joined yet.
struct HealCall {
    vm: Arc<VoiceManager>,
    api: Api,
    alex: String,
    lounge: ChannelId,
    sam: String,
    /// Every connection state the UI was told, in order.
    states: Arc<Mutex<Vec<Connection>>>,
    /// How many times the UI was told a stall is left unhealed (#793).
    gave_up: Arc<AtomicU32>,
    sam_process: Option<OtherProcess>,
    _app: testing::TestApp,
}

impl HealCall {
    async fn new() -> Self {
        let mut cfg = testing::test_config();
        cfg.livekit_url = dev_livekit("ws");
        cfg.livekit_secret = DEV_SECRET.into();
        let app = testing::spawn_with(cfg).await;
        let (_, alex) = testing::register(&app, "alex").await;
        let (sam_id, sam) = testing::register(&app, "sam").await;
        let s = testing::create_server(&app, &alex, "Main").await;
        assert!(
            testing::join_server(&app, &sam, s.id)
                .await
                .status()
                .is_success()
        );
        let api = Api::new(&format!("http://{}", app.addr));
        let lounge = api
            .channels(&alex, s.id)
            .await
            .unwrap()
            .into_iter()
            .find(|c| c.name.as_deref() == Some("Lounge"))
            .unwrap()
            .id;
        let vt = api.voice_token(&sam, lounge).await.unwrap();
        let states = Arc::new(Mutex::new(Vec::new()));
        let sink = states.clone();
        let gave_up = Arc::new(AtomicU32::new(0));
        let gave_up_sink = gave_up.clone();
        let vm = Arc::new(
            VoiceManager::new(Arc::new(move |e| match e {
                VoiceEvent::State { connection, .. } => sink.lock().unwrap().push(connection),
                VoiceEvent::HealGaveUp => {
                    gave_up_sink.fetch_add(1, Ordering::SeqCst);
                }
                _ => {}
            }))
            .with_self_heal(HEAL_AFTER, Duration::from_secs(600)),
        );
        tokio::spawn({
            let vm = vm.clone();
            async move { vm.run_rejoins().await }
        });
        HealCall {
            vm,
            api,
            alex,
            lounge,
            sam: sam_id.to_string(),
            states,
            gave_up,
            sam_process: Some(OtherProcess::sam_talks(&vt.url, &vt.token)),
            _app: app,
        }
    }

    async fn join(&self) {
        self.vm
            .join(
                &self.api,
                &self.alex,
                self.lounge,
                AudioConfig::default(),
                AudioMode::Null(48_000),
            )
            .await
            .unwrap();
    }

    async fn hears_sam(&self) -> bool {
        levels_over(&self.vm, Duration::from_millis(250))
            .await
            .iter()
            .any(|(who, l)| *who == self.sam && *l > 0.01)
    }

    async fn heard_within(&self, within: Duration) -> bool {
        eventually(within, || self.hears_sam()).await
    }

    async fn end(mut self) {
        self.vm.leave().await;
        self.sam_process.take();
    }
}

fn trace() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter("info,libwebrtc=warn")
        .try_init();
}

/// sam stops being heard while his packets still arrive: after the resubscribe and `HEAL_AFTER`,
/// alex's call rejoins on a new WebRTC runtime and hears him again. The devices (pipeline), mute
/// and sam's volume carry over, the UI never leaves "connected", and the old runtime is let go.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn a_stalled_track_heals_on_a_new_runtime() {
    use livekit::rtc_engine::lk_runtime::LkRuntime;
    let _turn = livekit_turn().await;
    trace();
    let call = HealCall::new().await;
    let vm = call.vm.clone();
    call.join().await;
    assert!(
        call.heard_within(Duration::from_secs(20)).await,
        "sam isn't heard"
    );
    // the user's own state, which must carry over the heal
    vm.toggle_mute().await;
    vm.set_peer_volume(call.sam.clone(), 150).await;
    let old_runtime = Arc::downgrade(&LkRuntime::instance());
    let states_before = call.states.lock().unwrap().len();

    vm.simulate_dead_receive(false);
    // what was already buffered or metered plays out first
    tokio::time::sleep(Duration::from_millis(600)).await;
    levels_over(&vm, Duration::from_millis(100)).await;
    assert!(
        !call.heard_within(Duration::from_secs(2)).await,
        "the simulated stall didn't silence sam"
    );
    let stalled = tokio::time::Instant::now();
    assert!(
        eventually(Duration::from_secs(40), || async { vm.heals() == 1 }).await,
        "no heal"
    );
    assert!(
        call.heard_within(Duration::from_secs(20)).await,
        "sam isn't heard after the heal"
    );
    println!(
        "self-heal: sam heard again {} ms after the stall began",
        stalled.elapsed().as_millis()
    );
    assert_eq!(vm.runtime_rebuilds(), 1);
    assert_eq!(vm.pipelines_built(), 1, "the heal reopened the devices");
    assert!(vm.controls().muted, "mute didn't carry over");
    assert!(vm.in_voice());
    assert!(!vm.self_heal_given_up());
    let states: Vec<_> = call.states.lock().unwrap()[states_before..].to_vec();
    assert!(
        states.iter().all(|c| *c == Connection::Connected),
        "the heal wasn't quiet: {states:?}"
    );
    assert!(
        eventually(Duration::from_secs(10), || async {
            old_runtime.strong_count() == 0
        })
        .await,
        "the old runtime is still held"
    );
    // heard for a while: the new call carries on
    tokio::time::sleep(Duration::from_secs(HEAL_AFTER.as_secs() + 5)).await;
    assert!(call.hears_sam().await);
    assert_eq!(vm.heals(), 1);
    assert_eq!(
        call.gave_up.load(Ordering::SeqCst),
        0,
        "a heal that helped offered a rejoin"
    );
    call.end().await;
}

/// A heal whose new connection fails before LiveKit takes it leaves the call as it was: the old
/// room was never closed, so the call goes on (here sam is heard again on it, as the simulated
/// stall ends with the rebuild), with no reconnecting shown.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn a_heal_that_cant_connect_leaves_the_call_as_it_was() {
    let _turn = livekit_turn().await;
    trace();
    let call = HealCall::new().await;
    let vm = call.vm.clone();
    call.join().await;
    assert!(
        call.heard_within(Duration::from_secs(20)).await,
        "sam isn't heard"
    );
    let states_before = call.states.lock().unwrap().len();
    vm.fail_next_heal_connect();
    vm.simulate_dead_receive(false);
    assert!(
        eventually(Duration::from_secs(40), || async { vm.heals() == 1 }).await,
        "no heal"
    );
    assert!(
        call.heard_within(Duration::from_secs(10)).await,
        "the old call didn't go on"
    );
    assert!(vm.in_voice());
    assert_eq!(vm.pipelines_built(), 1);
    let states: Vec<_> = call.states.lock().unwrap()[states_before..].to_vec();
    assert!(
        states.is_empty(),
        "the failed heal wasn't quiet: {states:?}"
    );
    call.end().await;
}

/// A rebuild that doesn't bring sam back (his frames are dropped on every runtime): the stall
/// on the new runtime is recognised, logged, and not healed again. The call goes on; no loop.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn a_heal_that_doesnt_help_is_not_retried() {
    let _turn = livekit_turn().await;
    trace();
    let call = HealCall::new().await;
    let vm = call.vm.clone();
    call.join().await;
    assert!(
        call.heard_within(Duration::from_secs(20)).await,
        "sam isn't heard"
    );
    vm.simulate_dead_receive(true);
    assert!(
        eventually(Duration::from_secs(40), || async { vm.heals() == 1 }).await,
        "no heal"
    );
    assert!(
        eventually(Duration::from_secs(40), || async {
            vm.self_heal_given_up()
        })
        .await,
        "the failed heal wasn't recognised"
    );
    // #793: the UI is told, so the call can offer a rejoin
    assert!(
        call.gave_up.load(Ordering::SeqCst) >= 1,
        "the UI wasn't told"
    );
    tokio::time::sleep(HEAL_AFTER * 3).await;
    assert_eq!(vm.heals(), 1, "healed again");
    assert_eq!(vm.runtime_rebuilds(), 1);
    assert!(vm.in_voice(), "the call goes on");
    call.end().await;
}

/// Deafened, sam's track is paused at the SFU on purpose (#744): no frames from it is not a stall
/// to heal, however long. Undeafened and still stalled, it is.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn a_paused_track_is_not_healed_while_deafened() {
    let _turn = livekit_turn().await;
    trace();
    let call = HealCall::new().await;
    let vm = call.vm.clone();
    call.join().await;
    assert!(
        call.heard_within(Duration::from_secs(20)).await,
        "sam isn't heard"
    );
    vm.toggle_deafen().await;
    vm.simulate_dead_receive(false);
    tokio::time::sleep(HEAL_AFTER * 3).await;
    assert_eq!(vm.heals(), 0, "healed a track paused by deafen");
    vm.toggle_deafen().await;
    assert!(
        eventually(Duration::from_secs(40), || async { vm.heals() == 1 }).await,
        "undeafened and still stalled: no heal"
    );
    assert!(
        call.heard_within(Duration::from_secs(20)).await,
        "sam isn't heard after the heal"
    );
    call.end().await;
}

/// #757: deafened, remote tracks are paused at the SFU, but WebRTC keeps handing their receive
/// tasks (silent) frames, so pausing alone reports no stall. A track that really stops while
/// deafened is reported once, and that report is ignored (deafened); its receive task never
/// reports again. Once undeafened, the room loop's stall tick (#217) resubscribes it anyway: it
/// isn't left silent until a rejoin.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn a_track_stalled_while_deafened_is_resubscribed_once_undeafened() {
    let _turn = livekit_turn().await;
    trace();
    let call = HealCall::new().await;
    let vm = call.vm.clone();
    call.join().await;
    assert!(
        call.heard_within(Duration::from_secs(20)).await,
        "sam isn't heard"
    );
    vm.toggle_deafen().await;
    // paused for longer than a stall takes: nothing to resubscribe
    tokio::time::sleep(Duration::from_secs(7)).await;
    assert_eq!(
        vm.track_resubscribes(),
        0,
        "a paused track was taken for a stall"
    );
    // now the track really stops, past its stall deadline, while still deafened
    vm.simulate_dead_receive(true);
    tokio::time::sleep(Duration::from_secs(7)).await;
    assert_eq!(vm.track_resubscribes(), 0, "resubscribed while deafened");
    vm.toggle_deafen().await;
    assert!(
        eventually(Duration::from_secs(5), || async {
            vm.track_resubscribes() >= 1
        })
        .await,
        "undeafened and still stalled: never resubscribed"
    );
    call.end().await;
}

/// #757: a track that comes back after undeafening isn't resubscribed or healed.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn a_track_that_resumes_after_undeafen_is_left_alone() {
    let _turn = livekit_turn().await;
    trace();
    let call = HealCall::new().await;
    let vm = call.vm.clone();
    call.join().await;
    assert!(
        call.heard_within(Duration::from_secs(20)).await,
        "sam isn't heard"
    );
    for _ in 0..3 {
        vm.toggle_deafen().await;
        tokio::time::sleep(Duration::from_secs(7)).await;
        vm.toggle_deafen().await;
        assert!(
            call.heard_within(Duration::from_secs(5)).await,
            "sam isn't heard after undeafening"
        );
    }
    tokio::time::sleep(Duration::from_secs(7)).await;
    assert_eq!(
        vm.track_resubscribes(),
        0,
        "a resumed track was resubscribed"
    );
    assert_eq!(vm.heals(), 0);
    call.end().await;
}
