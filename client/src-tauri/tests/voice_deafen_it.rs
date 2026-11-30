//! Deafened, no remote audio is received (#744): the client pauses every remote audio track at
//! LiveKit's SFU, keeps lighting the speaking rings from LiveKit's active-speaker levels, and gets
//! the audio back promptly on undeafen. Needs the dev LiveKit (`just dev-livekit`); run with
//! `just voice-it`, or `cargo test -p pulse-client --test voice_deafen_it -- --ignored`.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use livekit::options::TrackPublishOptions;
use livekit::prelude::*;
use livekit::webrtc::audio_frame::AudioFrame;
use livekit::webrtc::audio_source::native::NativeAudioSource;
use livekit::webrtc::audio_source::{AudioSourceOptions, RtcAudioSource};
use pulse_client::api::Api;
use pulse_client::voice::devices::AudioConfig;
use pulse_client::voice::{AudioMode, VoiceEvent, VoiceManager};
use pulse_protocol::ids::ChannelId;
use pulse_server::testing;

mod common;
use common::{levels_over, livekit_turn};

const DEV_SECRET: &str = "pulse-dev-secret-0123456789abcdefghij";

fn dev_livekit(scheme: &str) -> String {
    let port = std::env::var("PULSE_DEV_LIVEKIT_PORT").unwrap_or_else(|_| "7880".into());
    format!("{scheme}://127.0.0.1:{port}")
}

/// A server with alex and sam in it; (api, alex's token, sam's id, sam's token, the Lounge).
async fn setup(app: &testing::TestApp) -> (Api, String, String, String, ChannelId) {
    let (_, alex) = testing::register(app, "alex").await;
    let (sam_id, sam) = testing::register(app, "sam").await;
    let s = testing::create_server(app, &alex, "Main").await;
    assert!(
        testing::join_server(app, &sam, s.id)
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
        .unwrap();
    (api, alex, sam_id.to_string(), sam, lounge.id)
}

/// sam joins with the SDK and talks (a steady tone, loud enough for LiveKit's speaker detection)
/// until the returned room is closed.
async fn sam_talks(
    api: &Api,
    sam: &str,
    channel: ChannelId,
) -> (Arc<Room>, tokio::task::JoinHandle<()>) {
    let vt = api.voice_token(sam, channel).await.unwrap();
    let mut opts = RoomOptions::default();
    opts.auto_subscribe = false;
    let (room, _events) = Room::connect(&vt.url, &vt.token, opts).await.unwrap();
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
    let feed = tokio::spawn(async move {
        let tone: Vec<i16> = (0..480)
            .map(|i| ((i as f32 * 0.13).sin() * 8000.0) as i16)
            .collect();
        let start = tokio::time::Instant::now();
        let mut k = 0u64;
        loop {
            let frame = AudioFrame {
                data: tone.clone().into(),
                sample_rate: 48_000,
                num_channels: 1,
                samples_per_channel: 480,
            };
            src.capture_frame(&frame).await.unwrap();
            k += 1;
            tokio::time::sleep_until(start + Duration::from_millis(10 * k)).await;
        }
    });
    (Arc::new(room), feed)
}

/// A VoiceManager that keeps the speaking sets it reports.
fn recording_vm() -> (VoiceManager, Arc<Mutex<Vec<Vec<String>>>>) {
    let speaking = Arc::new(Mutex::new(Vec::new()));
    let sink = speaking.clone();
    let vm = VoiceManager::new(Arc::new(move |e| {
        if let VoiceEvent::Speaking { user_ids } = e {
            sink.lock().unwrap().push(user_ids);
        }
    }));
    (vm, speaking)
}

/// The loudest level heard from anyone over `window`.
async fn loudest(vm: &VoiceManager, window: Duration) -> f32 {
    levels_over(vm, window)
        .await
        .iter()
        .map(|(_, l)| *l)
        .fold(0.0, f32::max)
}

/// Polls until sam is heard (or `within` passes); how long it took.
async fn hears_within(vm: &VoiceManager, within: Duration) -> Option<Duration> {
    let t = Instant::now();
    while t.elapsed() < within {
        if loudest(vm, Duration::from_millis(100)).await > 0.01 {
            return Some(t.elapsed());
        }
    }
    None
}

/// Polls until nothing is heard for a whole `quiet` window (or `within` passes).
async fn silent_within(vm: &VoiceManager, quiet: Duration, within: Duration) -> bool {
    let t = Instant::now();
    while t.elapsed() < within {
        if loudest(vm, quiet).await < 0.001 {
            return true;
        }
    }
    false
}

/// Polls until sam is in the latest speaking set (or `within` passes).
async fn lit_within(speaking: &Mutex<Vec<Vec<String>>>, sam: &str, within: Duration) -> bool {
    let t = Instant::now();
    while t.elapsed() < within {
        if speaking
            .lock()
            .unwrap()
            .last()
            .is_some_and(|s| s.iter().any(|id| id == sam))
        {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    false
}

/// Deafening mid-call stops sam's audio arriving (before #744 it kept arriving, only unmixed),
/// sam's ring stays lit from LiveKit's speaker levels, and undeafening brings the audio back
/// within a second or two, without a new subscription.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn deafened_receives_nothing_and_rings_still_light() {
    let _turn = livekit_turn().await;
    let _ = tracing_subscriber::fmt()
        .with_env_filter("info,libwebrtc=warn")
        .try_init();
    let mut cfg = testing::test_config();
    cfg.livekit_url = dev_livekit("ws");
    cfg.livekit_secret = DEV_SECRET.into();
    let app = testing::spawn_with(cfg).await;
    let (api, alex, sam_id, sam, lounge) = setup(&app).await;

    let (room, feed) = sam_talks(&api, &sam, lounge).await;
    let (vm, speaking) = recording_vm();
    vm.join(
        &api,
        &alex,
        lounge,
        AudioConfig::default(),
        AudioMode::Null(48_000),
    )
    .await
    .unwrap();
    assert!(
        hears_within(&vm, Duration::from_secs(15)).await.is_some(),
        "sam never heard"
    );
    assert!(
        lit_within(&speaking, &sam_id, Duration::from_secs(5)).await,
        "sam's ring never lit"
    );

    assert!(vm.toggle_deafen().await.deafened);
    assert!(
        silent_within(&vm, Duration::from_millis(500), Duration::from_secs(5)).await,
        "sam's audio still arrives while deafened"
    );
    let rx = vm.rx_len().await;
    // well past the pause: still nothing arrives, and the ring is lit from LiveKit's levels
    tokio::time::sleep(Duration::from_secs(1)).await;
    speaking.lock().unwrap().clear();
    assert!(
        loudest(&vm, Duration::from_secs(1)).await < 0.001,
        "audio arrived again while deafened"
    );
    let last = speaking.lock().unwrap().last().cloned();
    assert!(
        last.as_ref().is_none_or(|s| s.contains(&sam_id)),
        "sam's ring went out while deafened: {last:?}"
    );

    assert!(!vm.toggle_deafen().await.deafened);
    let back = hears_within(&vm, Duration::from_secs(5))
        .await
        .expect("sam not heard after undeafening");
    println!("heard sam again {} ms after undeafening", back.as_millis());
    assert!(back < Duration::from_secs(2), "undeafen took {back:?}");
    assert_eq!(
        vm.rx_len().await,
        rx,
        "the same subscription, not a new one"
    );

    feed.abort();
    room.close().await.unwrap();
    vm.leave().await;
}

/// Joining while deafened (as a rejoin does): what's subscribed is paused as it arrives, the ring
/// lights from LiveKit, and undeafening plays sam.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs dev LiveKit: just voice-it"]
async fn joining_deafened_pauses_tracks_as_they_arrive() {
    let _turn = livekit_turn().await;
    let mut cfg = testing::test_config();
    cfg.livekit_url = dev_livekit("ws");
    cfg.livekit_secret = DEV_SECRET.into();
    let app = testing::spawn_with(cfg).await;
    let (api, alex, sam_id, sam, lounge) = setup(&app).await;

    let (room, feed) = sam_talks(&api, &sam, lounge).await;
    let (vm, speaking) = recording_vm();
    assert!(vm.toggle_deafen().await.deafened);
    vm.join(
        &api,
        &alex,
        lounge,
        AudioConfig::default(),
        AudioMode::Null(48_000),
    )
    .await
    .unwrap();
    // subscribed (its receive task runs), lit from LiveKit, and then nothing arrives
    let t = Instant::now();
    while vm.rx_len().await == 0 && t.elapsed() < Duration::from_secs(15) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(vm.rx_len().await, 1, "sam never subscribed");
    assert!(
        lit_within(&speaking, &sam_id, Duration::from_secs(10)).await,
        "sam's ring never lit while deafened"
    );
    assert!(
        silent_within(&vm, Duration::from_millis(500), Duration::from_secs(5)).await,
        "sam's audio arrives while deafened"
    );

    assert!(!vm.toggle_deafen().await.deafened);
    assert!(
        hears_within(&vm, Duration::from_secs(5)).await.is_some(),
        "sam not heard after undeafening"
    );

    feed.abort();
    room.close().await.unwrap();
    vm.leave().await;
}
