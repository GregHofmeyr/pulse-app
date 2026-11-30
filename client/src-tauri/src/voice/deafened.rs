//! Deafened, nothing of the call's audio is received (#744).
//!
//! #705 stopped mixing and echo-cancelling while deafened; this stops the audio arriving at all.
//! Every remote audio track is paused at LiveKit's SFU (`set_enabled(false)`: an
//! `UpdateTrackSettings { disabled }`), which then forwards none of its packets, so there is
//! nothing to receive or decode. Undeafening enables them again: the SFU applies that at once
//! (disabling is debounced, enabling isn't) and Opus needs no key frame, so audio is back within a
//! round trip, much sooner than a new subscription and its renegotiation.
//!
//! Why pause and not unsubscribe: LiveKit sends a participant's speaking updates only to those
//! subscribed to them (`ParticipantImpl::SendSpeakerUpdate`; unsubscribing clears their speaking
//! state). A paused track is still subscribed, so the speaking rings keep lighting from LiveKit's
//! active-speaker levels while our own level meter has nothing to measure. Those are coarser (the
//! SFU smooths them and sends changes about twice a second), which is fine for a ring.
//!
//! A track LiveKit hands over while deafened (someone joins, a rejoin or full reconnect
//! re-subscribes everything, a stalled track is re-subscribed) starts enabled, so the room loop
//! pauses it as it arrives. A resume keeps the SFU's settings, so nothing is redone then.
//!
//! Watched stream audio, on the separate `#a` connection (`stream::audio`), is paused the same
//! way (#761): it plays through the call's mixer, which plays nothing while deafened either.

use livekit::prelude::*;

use super::speaking::SPEAKING_RMS;

/// Pauses (`paused`) or resumes every remote audio track in `room` at the SFU. Tracks not
/// subscribed yet are left: they're handled as they arrive. Returns how many tracks it changed.
pub(crate) fn pause_remote_audio(room: &Room, paused: bool) -> usize {
    room.remote_participants()
        .values()
        .map(|p| pause_audio(p.track_publications().values(), paused))
        .sum()
}

/// Pauses (`paused`) or resumes the subscribed audio tracks among `publications` at the SFU.
/// Returns how many tracks it changed.
pub(crate) fn pause_audio<'a>(
    publications: impl IntoIterator<Item = &'a RemoteTrackPublication>,
    paused: bool,
) -> usize {
    let mut changed = 0;
    for publication in publications {
        if publication.kind() == TrackKind::Audio
            && publication.is_subscribed()
            && publication.is_enabled() == paused
        {
            publication.set_enabled(!paused);
            changed += 1;
        }
    }
    changed
}

/// The ring tick's per-peer levels while deafened: LiveKit's active-speaker state for each peer in
/// `room`, in place of the levels measured from their (paused) audio. Replaces `out`'s contents.
/// Allocates (LiveKit hands out its participants by copy), but only while deafened.
pub(crate) fn sfu_levels_into(room: &Room, out: &mut Vec<(String, f32)>) {
    out.clear();
    out.extend(room.remote_participants().values().map(|p| {
        (
            p.identity().to_string(),
            sfu_level(p.is_speaking(), p.audio_level()),
        )
    }));
}

/// One peer's LiveKit speaking state as a level for the speaking tracker and ring. LiveKit's level
/// is a linear amplitude like our RMS; someone it calls active always counts as speaking, whatever
/// its own threshold is set to.
fn sfu_level(speaking: bool, level: f32) -> f32 {
    if speaking {
        level.max(SPEAKING_RMS)
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice::ringlevels::ring_level;
    use crate::voice::speaking::SpeakingTracker;
    use std::time::Instant;

    #[test]
    fn only_active_speakers_count_and_always_light() {
        assert_eq!(sfu_level(false, 0.3), 0.0, "a level without speaking");
        assert_eq!(sfu_level(true, 0.2), 0.2, "loud: as LiveKit says");
        assert_eq!(
            sfu_level(true, 0.0001),
            SPEAKING_RMS,
            "active but quiet still lights"
        );
        let mut t = SpeakingTracker::default();
        let lit = t.update(&[("sam".into(), sfu_level(true, 0.0001))], Instant::now());
        assert_eq!(lit, Some(vec!["sam".to_string()]));
    }

    #[test]
    fn livekit_levels_drive_the_ring_like_measured_ones() {
        // LiveKit's default active threshold (35 dBov) is about a third of the ring; loud speech fills it
        let threshold = 10f32.powf(-35.0 / 20.0);
        let r = ring_level(sfu_level(true, threshold));
        assert!((0.25..0.4).contains(&r), "{r}");
        assert_eq!(ring_level(sfu_level(true, 0.5)), 1.0);
    }
}
