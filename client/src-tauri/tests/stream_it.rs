//! Stream-room isolation against the dev LiveKit (`just dev-livekit`). Run: `just voice-it`.
//!
//! The stream room (`<channel>~s`) must never carry voice, and each ticket may publish only its own source.

use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use livekit::options::TrackPublishOptions;
use livekit::prelude::*;
use livekit::webrtc::audio_source::native::NativeAudioSource;
use livekit::webrtc::audio_source::{AudioSourceOptions, RtcAudioSource};
use pulse_client::api::Api;
use pulse_client::stream::audio::{MixerSource, Outlet, StreamAudio, UNWATCH_LINGER};
use pulse_client::voice::devices::AudioConfig;
use pulse_client::voice::{AudioMode, VoiceManager};
use pulse_protocol::ids::{ChannelId, ServerId, UserId};
use pulse_protocol::rest::StreamRole;
use pulse_server::testing;

mod common;
use common::{levels_over, livekit_turn};

const DEV_SECRET: &str = "pulse-dev-secret-0123456789abcdefghij";

/// The dev LiveKit's address: `PULSE_DEV_LIVEKIT_PORT` when set (`just voice-it-alt`, beside another
/// checkout's LiveKit), else 7880 as in docker/livekit.yaml.
fn dev_livekit(scheme: &str) -> String {
    let port = std::env::var("PULSE_DEV_LIVEKIT_PORT").unwrap_or_else(|_| "7880".into());
    format!("{scheme}://127.0.0.1:{port}")
}

/// A voice-room bot that keeps publishing the tone until the guard drops.
struct ToneBot(String);

impl ToneBot {
    fn start(room: &str) -> Self {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");
        let name = format!("pulse-stream-it-bot-{}", std::process::id());
        let st = Command::new("docker")
            .args([
                "run",
                "-d",
                "--rm",
                "--name",
                &name,
                "--network",
                "host",
                "-v",
                &format!("{root}:/w"),
                "livekit/livekit-cli:v2.18",
                "room",
                "join",
                "--url",
                &dev_livekit("ws"),
                "--api-key",
                "devkey",
                "--api-secret",
                DEV_SECRET,
                "--identity",
                "bot",
                "--publish",
                "/w/tone.ogg",
                room,
            ])
            .stdout(Stdio::null())
            .output()
            .expect("docker");
        assert!(
            st.status.success(),
            "lk bot failed: {}",
            String::from_utf8_lossy(&st.stderr)
        );
        Self(name)
    }

    /// The bot is still joined and publishing (so an empty stream room means something).
    fn running(&self) -> bool {
        Command::new("docker")
            .args(["inspect", "-f", "{{.State.Running}}", &self.0])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim() == "true")
            .unwrap_or(false)
    }
}

impl Drop for ToneBot {
    fn drop(&mut self) {
        let _ = Command::new("docker")
            .args(["rm", "-f", &self.0])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

struct Fixture {
    api: Api,
    uid: UserId,
    token: String,
    server: ServerId,
    channel: ChannelId,
    app: testing::TestApp,
}

/// A server against the dev LiveKit, with alex registered and counted as in the voice channel.
async fn fixture() -> Fixture {
    let mut cfg = testing::test_config();
    cfg.livekit_url = dev_livekit("ws");
    cfg.livekit_secret = DEV_SECRET.into();
    let app = testing::spawn_with(cfg).await;
    let (uid, token): (UserId, String) = testing::register(&app, "alex").await;
    let s = testing::create_server(&app, &token, "Main").await;
    let api = Api::new(&format!("http://{}", app.addr));
    let lounge = api
        .channels(&token, s.id)
        .await
        .unwrap()
        .into_iter()
        .find(|c| c.name.as_deref() == Some("Lounge"))
        .unwrap();
    // a stream ticket is for people in the voice channel
    app.voice.join(lounge.id, uid, "PA_test");
    Fixture {
        api,
        uid,
        token,
        server: s.id,
        channel: lounge.id,
        app,
    }
}

/// Another user, a member of the server and counted as in the voice channel.
async fn member(f: &Fixture, name: &str) -> (UserId, String) {
    let (uid, token) = testing::register(&f.app, name).await;
    let joined = testing::join_server(&f.app, &token, f.server).await;
    assert_eq!(joined.status(), 200, "{name} joins the server");
    f.app.voice.join(f.channel, uid, "PA_test");
    (uid, token)
}

async fn connect(f: &Fixture, role: StreamRole, opts: RoomOptions) -> (Room, RoomEvents) {
    let t = f
        .api
        .stream_ticket(&f.token, f.channel, role, false)
        .await
        .unwrap();
    tokio::time::timeout(
        Duration::from_secs(15),
        Room::connect(&t.url, &t.token, opts),
    )
    .await
    .expect("stream room connect timed out")
    .expect("stream room connect")
}

type RoomEvents = tokio::sync::mpsc::UnboundedReceiver<RoomEvent>;

/// Publish a silent audio track with `source`; true when LiveKit accepted it.
/// A refused source comes back as an error from `publish_track` (see the report); the timeout
/// guards against it surfacing as a publish that is never confirmed.
async fn audio_publish_accepted(room: &Room, source: TrackSource) -> bool {
    let src = NativeAudioSource::new(AudioSourceOptions::default(), 48_000, 1, 0);
    let track = LocalAudioTrack::create_audio_track("t", RtcAudioSource::Native(src));
    let opts = TrackPublishOptions {
        source,
        ..Default::default()
    };
    match tokio::time::timeout(
        Duration::from_secs(8),
        room.local_participant()
            .publish_track(LocalTrack::Audio(track), opts),
    )
    .await
    {
        Ok(Ok(_)) => true,
        Ok(Err(e)) => {
            println!("publish {source:?} refused: {e}");
            false
        }
        Err(_) => {
            println!("publish {source:?} never confirmed (timed out)");
            false
        }
    }
}

/// The spec's most important isolation test: voice audio never reaches the stream room.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn stream_room_never_sees_voice_tracks() {
    let _turn = livekit_turn().await;
    let f = fixture().await;
    let bot = tokio::task::spawn_blocking({
        let room = f.channel.to_string();
        move || ToneBot::start(&room)
    })
    .await
    .unwrap();
    // Positive control: a voice-room listener must actually receive the bot's track first, or an
    // empty stream room below would prove nothing (the bot joins and publishes asynchronously).
    let vt = f.api.voice_token(&f.token, f.channel).await.unwrap();
    let (voice_room, mut voice_events) = Room::connect(&vt.url, &vt.token, RoomOptions::default())
        .await
        .expect("voice room connect");
    let heard_bot = tokio::time::timeout(Duration::from_secs(20), async {
        while let Some(ev) = voice_events.recv().await {
            if let RoomEvent::TrackSubscribed { participant, .. } = ev
                && participant.identity().as_str() == "bot"
            {
                return true;
            }
        }
        false
    })
    .await
    .unwrap_or(false);
    assert!(heard_bot, "the bot never published into the voice room");

    let mut opts = RoomOptions::default();
    opts.auto_subscribe = true;
    let (room, mut events) = connect(&f, StreamRole::A, opts).await;
    // give the bot time to be publishing into the voice room
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while let Ok(Some(ev)) = tokio::time::timeout_at(deadline, events.recv()).await {
        assert!(
            !matches!(
                ev,
                RoomEvent::ParticipantConnected(_)
                    | RoomEvent::TrackPublished { .. }
                    | RoomEvent::TrackSubscribed { .. }
            ),
            "stream room saw voice traffic: {ev:?}"
        );
    }
    assert!(room.remote_participants().is_empty());
    assert!(bot.running(), "the voice bot exited early");
    let _ = room.close().await;
    let _ = voice_room.close().await;
    drop(bot);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn v_ticket_cannot_publish_audio() {
    let _turn = livekit_turn().await;
    let f = fixture().await;
    let (room, _events) = connect(&f, StreamRole::V, RoomOptions::default()).await;
    assert!(!audio_publish_accepted(&room, TrackSource::Microphone).await);
    assert!(!audio_publish_accepted(&room, TrackSource::ScreenshareAudio).await);
    let _ = room.close().await;
}

/// A ghost (a server member outside the call) gets subscribe-only stream-room tickets: it hears
/// a stream's audio, can't publish anything, and never sees the voice room.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn a_ghost_hears_stream_audio_and_cannot_publish() {
    let _turn = livekit_turn().await;
    let f = fixture().await;
    let (_, sam_token) = testing::register(&f.app, "sam").await;
    let joined = testing::join_server(&f.app, &sam_token, f.server).await;
    assert_eq!(joined.status(), 200);
    f.api
        .go_live(
            &f.token,
            f.channel,
            pulse_protocol::rest::StreamSettings {
                height: 720,
                fps: 30,
                audio: true,
                allow_ghosts: true,
            },
        )
        .await
        .unwrap();
    let alex = StreamAudio::default();
    alex.ensure_connected(&f.api, &f.token, f.channel, false, no_mixer())
        .await
        .unwrap();
    let feeder = Feeder::start(alex.start_publishing_raw().await.unwrap());

    // as themselves, out of the call: refused
    assert!(
        f.api
            .stream_ticket(&sam_token, f.channel, StreamRole::A, false)
            .await
            .is_err()
    );
    let ghost = StreamAudio::default();
    ghost
        .ensure_connected(&f.api, &sam_token, f.channel, true, no_mixer())
        .await
        .unwrap();
    wait_for("the ghost to hear alex's stream audio", 20, || async {
        ghost.watch(f.uid, true).await.unwrap();
        ghost.heard_frames().await > 50
    })
    .await;
    assert!(
        ghost.start_publishing_raw().await.is_err(),
        "subscribe only"
    );

    // its video ticket: no source at all, and a room with no voice in it
    let t = f
        .api
        .stream_ticket(&sam_token, f.channel, StreamRole::V, true)
        .await
        .unwrap();
    let (room, _events) = tokio::time::timeout(
        Duration::from_secs(15),
        Room::connect(&t.url, &t.token, RoomOptions::default()),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(
        room.local_participant()
            .identity()
            .as_str()
            .starts_with("g_")
    );
    assert!(!audio_publish_accepted(&room, TrackSource::Microphone).await);
    assert!(!audio_publish_accepted(&room, TrackSource::ScreenshareAudio).await);
    let _ = room.close().await;
    drop(feeder);
    ghost.leave().await;
    alex.leave().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn a_ticket_publishes_screenshare_audio() {
    let _turn = livekit_turn().await;
    let f = fixture().await;
    let (room, _events) = connect(&f, StreamRole::A, RoomOptions::default()).await;
    assert!(audio_publish_accepted(&room, TrackSource::ScreenshareAudio).await);
    let _ = room.close().await;
}

/// `voice`'s mixer, as the app hands it to `StreamAudio`.
fn mixer_of(voice: &Arc<VoiceManager>) -> MixerSource {
    let voice = voice.clone();
    Arc::new(move || {
        let voice = voice.clone();
        Box::pin(async move { voice.mixer_input().await })
    })
}

fn no_mixer() -> MixerSource {
    Arc::new(|| Box::pin(async { None }))
}

/// A call joined with no devices (`AudioMode::Null`): its mixer is what stream audio plays into.
async fn voice_call(f: &Fixture, token: &str) -> Arc<VoiceManager> {
    let vm = Arc::new(VoiceManager::new(Arc::new(|_| {})));
    vm.join(
        &f.api,
        token,
        f.channel,
        AudioConfig::default(),
        AudioMode::Null(48_000),
    )
    .await
    .expect("voice join");
    vm
}

/// Feeds `outlet` 10 ms stereo chunks (a test-only square wave) in real time until dropped.
struct Feeder(Arc<AtomicBool>, Option<std::thread::JoinHandle<()>>);

impl Feeder {
    fn start(outlet: Outlet) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = stop.clone();
        let t = std::thread::spawn(move || {
            let chunk: Vec<i16> = (0..960)
                .map(|i| if (i / 2) % 48 < 24 { 6000 } else { -6000 })
                .collect();
            let start = std::time::Instant::now();
            let mut sent = 0u32;
            while !stop2.load(Ordering::Relaxed) {
                outlet.send(chunk.clone());
                sent += 1;
                let due = start + Duration::from_millis(10 * sent as u64);
                if let Some(wait) = due.checked_duration_since(std::time::Instant::now()) {
                    std::thread::sleep(wait);
                }
            }
        });
        Self(stop, Some(t))
    }
}

impl Drop for Feeder {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
        if let Some(t) = self.1.take() {
            let _ = t.join();
        }
    }
}

async fn wait_for<F, Fut>(what: &str, secs: u64, mut cond: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let end = tokio::time::Instant::now() + Duration::from_secs(secs);
    while !cond().await {
        assert!(
            tokio::time::Instant::now() < end,
            "timed out waiting for {what}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// alex publishes stream audio (synthetic frames through the real `NativeAudioSource` path:
/// CI can't capture). sam watches before it is published, kim after; both hear it through
/// their voice mixer as one source that never lights the speaking ring. Unwatching removes it.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn published_stream_audio_reaches_a_watcher() {
    let _turn = livekit_turn().await;
    let f = fixture().await;
    let (_, sam_token) = member(&f, "sam").await;
    let (_, kim_token) = member(&f, "kim").await;

    // sam: in the call, watching alex before alex publishes (subscribes on TrackPublished)
    let sam_vm = voice_call(&f, &sam_token).await;
    let sam = StreamAudio::default();
    sam.ensure_connected(&f.api, &sam_token, f.channel, false, mixer_of(&sam_vm))
        .await
        .unwrap();
    sam.watch(f.uid, true).await.unwrap();

    let alex = StreamAudio::default();
    alex.ensure_connected(&f.api, &f.token, f.channel, false, no_mixer())
        .await
        .unwrap();
    let feeder = Feeder::start(alex.start_publishing_raw().await.unwrap());

    wait_for("sam to hear alex's stream audio", 20, || async {
        sam.heard_frames().await > 50
    })
    .await;
    assert_eq!(
        sam_vm.mixer_sources().await,
        1,
        "one stream source, no voice"
    );
    let pushed = sam_vm.mixer_pushed().await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(
        sam_vm.mixer_pushed().await > pushed + 48_000 / 4,
        "stream audio keeps flowing into the mixer"
    );
    assert!(
        levels_over(&sam_vm, Duration::from_millis(500))
            .await
            .is_empty(),
        "stream audio never lights the speaking ring"
    );

    sam.watch(f.uid, false).await.unwrap();
    wait_for("unwatching to take the source out", 5, || async {
        sam_vm.mixer_sources().await == 0
    })
    .await;
    sam.leave().await;
    sam_vm.leave().await;

    // kim: watches once it is already published (subscribes straight away)
    let kim_vm = voice_call(&f, &kim_token).await;
    let kim = StreamAudio::default();
    kim.ensure_connected(&f.api, &kim_token, f.channel, false, mixer_of(&kim_vm))
        .await
        .unwrap();
    // the room state (alex's track) arrives just after connecting
    wait_for("kim to hear alex's stream audio", 20, || async {
        kim.watch(f.uid, true).await.unwrap();
        kim.heard_frames().await > 50
    })
    .await;
    assert_eq!(kim_vm.mixer_sources().await, 1);

    drop(feeder);
    kim.leave().await;
    kim_vm.leave().await;
    alex.leave().await;
}

/// Audible stream-audio frames `audio` receives over `window`.
async fn heard_over(audio: &StreamAudio, window: Duration) -> u64 {
    let before = audio.heard_frames().await;
    tokio::time::sleep(window).await;
    audio.heard_frames().await.saturating_sub(before)
}

/// Polls until no audible frame arrives for a whole `quiet` window (or `secs` pass).
async fn goes_quiet(audio: &StreamAudio, quiet: Duration, secs: u64) -> bool {
    let end = tokio::time::Instant::now() + Duration::from_secs(secs);
    while tokio::time::Instant::now() < end {
        if heard_over(audio, quiet).await == 0 {
            return true;
        }
    }
    false
}

/// Deafened, watched stream audio stops arriving (#761): its track is paused at the SFU like the
/// call's voices (#744), not just left unmixed, whether you or the server deafened you and for a
/// track that arrives while deafened. Undeafening resumes it on the same subscription.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn deafened_stream_audio_is_paused_at_the_sfu() {
    let _turn = livekit_turn().await;
    let f = fixture().await;
    let (_, sam_token) = member(&f, "sam").await;

    let alex = StreamAudio::default();
    alex.ensure_connected(&f.api, &f.token, f.channel, false, no_mixer())
        .await
        .unwrap();
    let feeder = Feeder::start(alex.start_publishing_raw().await.unwrap());

    let sam_vm = voice_call(&f, &sam_token).await;
    let sam = StreamAudio::default();
    sam.follow_playout(sam_vm.playout());
    sam.ensure_connected(&f.api, &sam_token, f.channel, false, mixer_of(&sam_vm))
        .await
        .unwrap();
    wait_for("sam to hear alex's stream audio", 20, || async {
        sam.watch(f.uid, true).await.unwrap();
        sam.heard_frames().await > 50
    })
    .await;

    // your own deafen, then the server's: nothing arrives, the track stays subscribed
    for server in [false, true] {
        let c = if server {
            sam_vm.set_server(false, true).await
        } else {
            sam_vm.toggle_deafen().await
        };
        assert!(!c.playout_on());
        assert!(
            goes_quiet(&sam, Duration::from_millis(500), 5).await,
            "stream audio still arrives while deafened (server: {server})"
        );
        assert_eq!(sam.playing_tracks().await, (1, 1), "subscribed and paused");
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(
            heard_over(&sam, Duration::from_secs(1)).await,
            0,
            "stream audio arrived again while deafened (server: {server})"
        );

        let c = if server {
            sam_vm.set_server(false, false).await
        } else {
            sam_vm.toggle_deafen().await
        };
        assert!(c.playout_on());
        let t = std::time::Instant::now();
        wait_for("stream audio after undeafening", 5, || async {
            heard_over(&sam, Duration::from_millis(100)).await > 0
        })
        .await;
        println!(
            "stream audio back {} ms after undeafening (server: {server})",
            t.elapsed().as_millis()
        );
        assert_eq!(sam.playing_tracks().await, (1, 0));
    }

    // a track arriving while deafened: alex publishes again (a new track) while sam is deafened
    drop(feeder);
    alex.stop_publishing().await;
    assert!(sam_vm.toggle_deafen().await.deafened);
    let feeder = Feeder::start(alex.start_publishing_raw().await.unwrap());
    wait_for("the new track to arrive paused", 20, || async {
        sam.playing_tracks().await == (1, 1)
    })
    .await;
    assert!(
        goes_quiet(&sam, Duration::from_millis(500), 5).await,
        "a track arriving while deafened plays"
    );
    assert!(!sam_vm.toggle_deafen().await.deafened);
    wait_for("the new track after undeafening", 5, || async {
        heard_over(&sam, Duration::from_millis(100)).await > 0
    })
    .await;
    assert_eq!(sam.playing_tracks().await, (1, 0));

    drop(feeder);
    sam.leave().await;
    sam_vm.leave().await;
    alex.leave().await;
}

/// alex streams with sound; sam, in the call, follows the call's playout and hears it.
async fn sam_hears_alex(
    f: &Fixture,
    sam_token: &str,
) -> (StreamAudio, Feeder, Arc<VoiceManager>, StreamAudio) {
    let alex = StreamAudio::default();
    alex.ensure_connected(&f.api, &f.token, f.channel, false, no_mixer())
        .await
        .unwrap();
    let feeder = Feeder::start(alex.start_publishing_raw().await.unwrap());
    let sam_vm = voice_call(f, sam_token).await;
    let sam = StreamAudio::default();
    sam.follow_playout(sam_vm.playout());
    sam.ensure_connected(&f.api, sam_token, f.channel, false, mixer_of(&sam_vm))
        .await
        .unwrap();
    wait_for("sam to hear alex's stream audio", 20, || async {
        sam.watch(f.uid, true).await.unwrap();
        sam.heard_frames().await > 50
    })
    .await;
    (alex, feeder, sam_vm, sam)
}

/// Unwatching and rewatching straight away plays the stream again (#776): LiveKit nets out an
/// unsubscribe and a subscribe that arrive together and hands over no new track, and the SDK's two
/// requests can arrive swapped. Also right when the lingering unsubscribe goes out.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn a_quick_unwatch_and_rewatch_plays_again() {
    let _turn = livekit_turn().await;
    let f = fixture().await;
    let (_, sam_token) = member(&f, "sam").await;
    let (alex, feeder, sam_vm, sam) = sam_hears_alex(&f, &sam_token).await;

    for round in 0..20 {
        sam.watch(f.uid, false).await.unwrap();
        sam.watch(f.uid, true).await.unwrap();
        wait_for(
            &format!("sam to hear alex again after rewatch {round}"),
            10,
            || async { sam.heard_frames().await > 50 },
        )
        .await;
        assert_eq!(sam_vm.mixer_sources().await, 1, "one stream source");
    }

    // rewatching just as the unsubscribe goes out, or just after
    for after_ms in [0, 100, 300] {
        sam.watch(f.uid, false).await.unwrap();
        tokio::time::sleep(UNWATCH_LINGER + Duration::from_millis(after_ms)).await;
        sam.watch(f.uid, true).await.unwrap();
        wait_for(
            &format!("sam to hear alex again {after_ms} ms after the unsubscribe"),
            15,
            || async { sam.heard_frames().await > 50 },
        )
        .await;
        assert_eq!(sam_vm.mixer_sources().await, 1, "one stream source");
    }

    // an unwatch stops playing at once, and unsubscribes after the linger
    sam.watch(f.uid, false).await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(
        sam.heard_frames().await,
        0,
        "nothing plays after unwatching"
    );
    assert_eq!(sam_vm.mixer_sources().await, 0);
    assert_eq!(sam.playing_tracks().await, (0, 0));

    drop(feeder);
    sam.leave().await;
    sam_vm.leave().await;
    alex.leave().await;
}

/// A quick rewatch while deafened stays paused at the SFU (#785): the track kept from before the
/// unwatch is paused like any other, and undeafening resumes it. An unwatch while deafened and a
/// rewatch after undeafening plays.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn a_quick_rewatch_while_deafened_stays_paused() {
    let _turn = livekit_turn().await;
    let f = fixture().await;
    let (_, sam_token) = member(&f, "sam").await;
    let (alex, feeder, sam_vm, sam) = sam_hears_alex(&f, &sam_token).await;

    assert!(sam_vm.toggle_deafen().await.deafened);
    assert!(
        goes_quiet(&sam, Duration::from_millis(500), 5).await,
        "stream audio still arrives while deafened"
    );
    for round in 0..5 {
        sam.watch(f.uid, false).await.unwrap();
        sam.watch(f.uid, true).await.unwrap();
        assert_eq!(
            sam.playing_tracks().await,
            (1, 1),
            "rewatched and paused ({round})"
        );
        assert_eq!(
            heard_over(&sam, Duration::from_secs(1)).await,
            0,
            "stream audio arrives after a rewatch while deafened ({round})"
        );
    }

    assert!(!sam_vm.toggle_deafen().await.deafened);
    wait_for("stream audio after undeafening", 5, || async {
        heard_over(&sam, Duration::from_millis(100)).await > 0
    })
    .await;
    assert_eq!(sam.playing_tracks().await, (1, 0));

    // unwatched while deafened (the kept track stays paused), rewatched after undeafening
    assert!(sam_vm.toggle_deafen().await.deafened);
    sam.watch(f.uid, false).await.unwrap();
    assert!(!sam_vm.toggle_deafen().await.deafened);
    sam.watch(f.uid, true).await.unwrap();
    wait_for("stream audio after rewatching undeafened", 5, || async {
        heard_over(&sam, Duration::from_millis(100)).await > 0
    })
    .await;
    assert_eq!(sam.playing_tracks().await, (1, 0));

    drop(feeder);
    sam.leave().await;
    sam_vm.leave().await;
    alex.leave().await;
}

/// Leaving voice leaves the stream room too: the `#a` participant is gone for everyone in it.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn leave_voice_closes_the_stream_connection() {
    let _turn = livekit_turn().await;
    let f = fixture().await;
    let (closed, on_closed) = closed_log();
    let alex = StreamAudio::new(on_closed);
    alex.ensure_connected(&f.api, &f.token, f.channel, false, no_mixer())
        .await
        .unwrap();
    let _outlet = alex.start_publishing_raw().await.unwrap();
    assert_eq!(alex.connected_channel().await, Some(f.channel));

    // an observer in the stream room (alex's own `#v` connection) sees `#a` come and go
    let (observer, mut events) = connect(&f, StreamRole::V, RoomOptions::default()).await;
    let a_identity = format!("{}#a", f.uid);
    wait_for("the observer to see #a", 10, || async {
        observer
            .remote_participants()
            .keys()
            .any(|k| k.as_str() == a_identity)
    })
    .await;

    alex.leave().await;
    assert_eq!(alex.connected_channel().await, None);
    let gone = tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(ev) = events.recv().await {
            if let RoomEvent::ParticipantDisconnected(p) = ev
                && p.identity().as_str() == a_identity
            {
                return true;
            }
        }
        false
    })
    .await
    .unwrap_or(false);
    assert!(gone, "#a never left the stream room");
    assert!(
        alex.start_publishing_raw().await.is_err(),
        "nothing publishes after leaving"
    );
    assert!(
        closed.lock().unwrap().is_empty(),
        "our own leave is not a room closed under us"
    );
    let _ = observer.close().await;
}

/// The channels `StreamAudio`'s on-closed hook reported.
fn closed_log() -> (
    Arc<std::sync::Mutex<Vec<ChannelId>>>,
    pulse_client::stream::audio::OnClosed,
) {
    let log = Arc::new(std::sync::Mutex::new(Vec::new()));
    let l2 = log.clone();
    (log, Arc::new(move |c| l2.lock().unwrap().push(c)))
}

/// LiveKit closing the room under `#a` (here: the participant is removed) stops publishing
/// and drops the connection, instead of capturing into a dead room until the next stop, and
/// tells the UI (which connects again).
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn a_room_closed_by_livekit_stops_publishing() {
    let _turn = livekit_turn().await;
    let f = fixture().await;
    let (closed, on_closed) = closed_log();
    let alex = StreamAudio::new(on_closed);
    alex.ensure_connected(&f.api, &f.token, f.channel, false, no_mixer())
        .await
        .unwrap();
    let feeder = Feeder::start(alex.start_publishing_raw().await.unwrap());
    assert!(alex.publishing().await);

    let (room, identity) = (format!("{}~s", f.channel), format!("{}#a", f.uid));
    let st = tokio::task::spawn_blocking(move || {
        Command::new("docker")
            .args([
                "run",
                "--rm",
                "--network",
                "host",
                "livekit/livekit-cli:v2.18",
                "room",
                "participants",
                "remove",
                "--url",
                &dev_livekit("http"),
                "--api-key",
                "devkey",
                "--api-secret",
                DEV_SECRET,
                "--room",
                &room,
                &identity,
            ])
            .output()
            .expect("docker")
    })
    .await
    .unwrap();
    assert!(
        st.status.success(),
        "lk remove failed: {}",
        String::from_utf8_lossy(&st.stderr)
    );

    wait_for("publishing to stop after the room closed", 10, || async {
        !alex.publishing().await && alex.connected_channel().await.is_none()
    })
    .await;
    wait_for("the UI to be told", 5, || async {
        !closed.lock().unwrap().is_empty()
    })
    .await;
    assert_eq!(*closed.lock().unwrap(), vec![f.channel]);
    drop(feeder);
}

/// A TCP relay to `to` on an ephemeral local port that holds every connection, unanswered, until
/// the test opens it.
struct Relay {
    addr: std::net::SocketAddr,
    open: tokio::sync::watch::Sender<bool>,
    accepted: Arc<AtomicUsize>,
    task: tokio::task::JoinHandle<()>,
}

impl Relay {
    async fn held(to: std::net::SocketAddr) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (open, rx) = tokio::sync::watch::channel(false);
        let accepted = Arc::new(AtomicUsize::new(0));
        let count = accepted.clone();
        let task = tokio::spawn(async move {
            let mut conns = tokio::task::JoinSet::new();
            while let Ok((mut inbound, _)) = listener.accept().await {
                count.fetch_add(1, Ordering::SeqCst);
                let mut rx = rx.clone();
                conns.spawn(async move {
                    if rx.wait_for(|open| *open).await.is_err() {
                        return;
                    }
                    if let Ok(mut outbound) = tokio::net::TcpStream::connect(to).await {
                        let _ = tokio::io::copy_bidirectional(&mut inbound, &mut outbound).await;
                    }
                });
            }
        });
        Relay {
            addr,
            open,
            accepted,
            task,
        }
    }

    fn open(&self) {
        self.open.send_replace(true);
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// #341/#360: a leave while `#a` is still connecting ends that connect: when the connection lands
/// after the leave, it is closed at once rather than left in the stream room (the epoch check in
/// `ensure_connected`). The ticket request is held at a relay, so the leave lands mid-connect.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn a_connect_that_lands_after_a_leave_is_dropped() {
    let _turn = livekit_turn().await;
    let f = fixture().await;
    let relay = Relay::held(f.app.addr).await;
    let held_api = Api::new(&format!("http://{}", relay.addr));

    // an observer in the stream room (alex's own `#v` connection) watches for `#a`
    let (observer, mut events) = connect(&f, StreamRole::V, RoomOptions::default()).await;
    let a_identity = format!("{}#a", f.uid);

    let alex = Arc::new(StreamAudio::default());
    let connecting = tokio::spawn({
        let (alex, token, channel) = (alex.clone(), f.token.clone(), f.channel);
        async move {
            alex.ensure_connected(&held_api, &token, channel, false, no_mixer())
                .await
        }
    });
    wait_for("the ticket request to reach the relay", 5, || async {
        relay.accepted.load(Ordering::SeqCst) > 0
    })
    .await;
    assert!(!connecting.is_finished(), "the ticket request is held");
    alex.leave().await;
    relay.open();

    let r = tokio::time::timeout(Duration::from_secs(20), connecting)
        .await
        .expect("the connect never finished")
        .unwrap();
    // this error comes only after `Room::connect` succeeded: the connection really landed
    let err = r.expect_err("a connect that lands after a leave is dropped");
    assert!(
        err.to_string().contains("stopped while it connected"),
        "{err}"
    );
    assert_eq!(alex.connected_channel().await, None);
    assert!(
        alex.start_publishing_raw().await.is_err(),
        "nothing publishes after the leave"
    );
    // `#a` may have shown up for a moment; it must be gone, and stay gone
    tokio::time::sleep(Duration::from_secs(3)).await;
    while let Ok(ev) = events.try_recv() {
        if let RoomEvent::ParticipantConnected(p) = &ev {
            println!("observer saw {} join", p.identity());
        }
    }
    assert!(
        !observer
            .remote_participants()
            .keys()
            .any(|k| k.as_str() == a_identity),
        "the dropped connect left #a in the stream room"
    );
    let _ = observer.close().await;
}

// The 5 s close limit (#360) has no test here: a real room can't make `Room::close` outlast it.
// With LiveKit frozen mid-call (every socket open, nothing answered) the leave took milliseconds,
// as livekit-signaling bounds its own close at 3 s. `stream::audio`'s unit test
// `a_stuck_unpublish_or_close_gives_up_after_the_close_limit` covers the limit with a close that
// never finishes.
