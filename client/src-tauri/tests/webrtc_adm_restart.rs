//! Remote audio must keep playing after the last PeerConnection in the process has gone (#216).
//!
//! Field of the bug: after a call, every later call in the same app run subscribed to the peer
//! but never heard them. When the last PeerConnection is released, libwebrtc terminates the voice
//! engine (`ConnectionContext::ReleaseMediaEngine` -> `WebRtcVoiceEngine::Terminate` ->
//! `AdmProxy::Terminate`), which took the synthetic ADM's 10 ms `NeedMorePlayData` pump with it.
//! The next PeerConnection initialises the engine again, but upstream's `AdmProxy::Init` is a
//! no-op, so the pump never came back: RTP arrives, NetEq is never pulled, `NativeAudioStream`
//! yields nothing. Pulse keeps the factory for the app's life (9d0e977d), so it lasted until a
//! restart. Upstream: livekit/rust-sdks#1468. Fixed in vendor/webrtc-sys (src/adm_proxy.cpp
//! `AdmProxy::Init`, src/synthetic_audio_device.cpp).
//!
//! This plays it without LiveKit: one factory for the whole run (as the app), and per round an
//! in-process sender/receiver PeerConnection pair on it with a tone, then both closed, dropped and
//! released before the next round. Needs no server or devices. Before the fix: frames with sound
//! ~300 in round 1, 0 in rounds 2 and 3.
//!
//! The pump runs only while playing (#705): building the factory (a voice-channel hover in the
//! app) used to start it, waking 100 times a second with nothing to play until the first call
//! ended. On Linux the test also counts the pump thread's wakeups (its context switches in
//! /proc): about none with the factory idle, about 100 a second during a round.

mod webrtc_round;

use std::time::Duration;

use livekit::webrtc::peer_connection_factory::PeerConnectionFactory;
use webrtc_round::{
    MAX_IDLE_WAKEUPS, MIN_PLAYING_WAKEUPS, MIN_SOUND_FRAMES, pump_wakeups_over, round,
};

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn remote_audio_plays_after_the_last_peer_connection_has_gone() {
    let factory = PeerConnectionFactory::default();
    // the factory alone (a hover in the app): its queue exists, the pump doesn't run
    tokio::time::sleep(Duration::from_millis(200)).await;
    let idle = pump_wakeups_over(Duration::from_secs(1)).await;
    println!("factory idle: pump wakeups in 1 s {idle:?}");
    if cfg!(target_os = "linux") {
        let idle = idle.expect("no SyntheticAudioDevice thread (the test is broken)");
        assert!(
            idle <= MAX_IDLE_WAKEUPS,
            "the pump woke {idle} times in 1 s with nothing playing"
        );
    }
    let mut rounds = Vec::new();
    for n in 1..=3 {
        let r = round(&factory).await;
        println!(
            "round {n}: frames {}, with sound {}, packetsReceived {}, totalSamplesReceived {}, pump wakeups {:?}",
            r.frames, r.sound, r.packets, r.samples, r.pump_wakeups
        );
        rounds.push(r);
        // let libwebrtc release both PeerConnections, and with the last one terminate the voice
        // engine (the field: leave, later join again). Assumed, not observed: nothing exposes the
        // PeerConnection count or the pump's state, so a slow machine could make this pass
        // without the fix, never fail with it (measured: 298/0/0 before the fix). Keep this file
        // to this one test: another PeerConnection alive in the process would hide the bug.
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    for (n, r) in rounds.iter().enumerate() {
        let n = n + 1;
        assert!(
            r.packets > 0,
            "round {n}: no RTP arrived (the test is broken)"
        );
        assert!(
            r.sound >= MIN_SOUND_FRAMES,
            "round {n}: {} frames with sound ({} frames, totalSamplesReceived {}): \
             WebRTC is not pulling remote audio",
            r.sound,
            r.frames,
            r.samples
        );
        if let Some(w) = r.pump_wakeups {
            assert!(
                w >= MIN_PLAYING_WAKEUPS,
                "round {n}: the pump woke only {w} times while playing"
            );
        }
    }
}
