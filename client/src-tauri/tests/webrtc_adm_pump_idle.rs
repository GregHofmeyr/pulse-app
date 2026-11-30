//! The synthetic audio device's 10 ms pump stops when playout stops and starts again with the next
//! playout, without the engine being terminated in between (#705).
//!
//! webrtc_adm_restart covers Init/Terminate: there the last PeerConnection goes between rounds,
//! which terminates the voice engine and with it the pump's queue. Here a PeerConnection with no
//! tracks stays alive for the whole run, so the engine (and the queue's thread) live on. When a
//! round's pair is torn down, its receive stream goes and libwebrtc stops playout, so the pump
//! must stop itself; the next round's receive stream starts playout, and the pump must come back.
//! Its own binary: the kept PeerConnection would hide the restart bug webrtc_adm_restart guards.
//! The wakeup counts read /proc, so they're checked on Linux only; sound is checked everywhere.

mod webrtc_round;

use std::time::Duration;

use livekit::webrtc::peer_connection_factory::{PeerConnectionFactory, RtcConfiguration};
use webrtc_round::{
    MAX_IDLE_WAKEUPS, MIN_PLAYING_WAKEUPS, MIN_SOUND_FRAMES, pump_wakeups_over, round,
};

/// The pump is idle: under MAX_IDLE_WAKEUPS in a second (Linux; elsewhere nothing to count).
async fn assert_idle(when: &str) {
    // let libwebrtc stop playout for the pair just closed
    tokio::time::sleep(Duration::from_millis(500)).await;
    let idle = pump_wakeups_over(Duration::from_secs(1)).await;
    println!("{when}: pump wakeups in 1 s {idle:?}");
    if cfg!(target_os = "linux") {
        let idle = idle.expect("no SyntheticAudioDevice thread: was the engine terminated?");
        assert!(
            idle <= MAX_IDLE_WAKEUPS,
            "{when}: the pump woke {idle} times in 1 s with nothing playing"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_pump_stops_with_playout_and_restarts_with_the_next() {
    let factory = PeerConnectionFactory::default();
    // keeps the engine (and the pump's queue) alive across the rounds
    let keeper = factory
        .create_peer_connection(RtcConfiguration::default())
        .unwrap();
    for n in 1..=2 {
        let r = round(&factory).await;
        println!(
            "round {n}: frames {}, with sound {}, packetsReceived {}, totalSamplesReceived {}, pump wakeups {:?}",
            r.frames, r.sound, r.packets, r.samples, r.pump_wakeups
        );
        assert!(
            r.packets > 0,
            "round {n}: no RTP arrived (the test is broken)"
        );
        assert!(
            r.sound >= MIN_SOUND_FRAMES,
            "round {n}: {} frames with sound: WebRTC is not pulling remote audio",
            r.sound
        );
        if let Some(w) = r.pump_wakeups {
            assert!(
                w >= MIN_PLAYING_WAKEUPS,
                "round {n}: the pump woke only {w} times while playing"
            );
        }
        assert_idle(&format!("after round {n}")).await;
    }
    keeper.close();
}
