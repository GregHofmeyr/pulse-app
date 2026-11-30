//! The call's WebRTC audio processing (echo canceller, gain control, high-pass), straight on the
//! vendored webrtc-sys bridge. libwebrtc's own `AudioProcessingModule` does the same but keeps its
//! handle private, so it can't hand out AEC3's statistics (#565: the "echo detected" hint).

use cxx::UniquePtr;
use webrtc_sys::apm::ffi as sys;

pub use sys::ApmStats;

/// A WebRTC audio processing module. Every call takes whole 10 ms chunks of mono or interleaved
/// i16, processed in place.
pub struct AudioProcessingModule {
    handle: UniquePtr<sys::AudioProcessingModule>,
}

/// A chunk the APM refused (wrong rate or size).
#[derive(Debug)]
pub struct ApmError(&'static str, i32);

impl std::fmt::Display for ApmError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} failed (APM error {})", self.0, self.1)
    }
}

impl AudioProcessingModule {
    pub fn new(echo: bool, gain: bool, high_pass: bool, noise_suppression: bool) -> Self {
        Self {
            handle: sys::create_apm(echo, gain, high_pass, noise_suppression),
        }
    }

    /// The mic side, in place.
    pub fn process_stream(
        &mut self,
        data: &mut [i16],
        sample_rate: i32,
        channels: i32,
    ) -> Result<(), ApmError> {
        self.each_chunk(
            data,
            sample_rate,
            channels,
            "process stream",
            |h, c| unsafe {
                h.process_stream(
                    c.as_ptr(),
                    c.len(),
                    c.as_mut_ptr(),
                    c.len(),
                    sample_rate,
                    channels,
                )
            },
        )
    }

    /// What the speakers played (the echo reference), in place.
    pub fn process_reverse_stream(
        &mut self,
        data: &mut [i16],
        sample_rate: i32,
        channels: i32,
    ) -> Result<(), ApmError> {
        self.each_chunk(
            data,
            sample_rate,
            channels,
            "process reverse stream",
            |h, c| unsafe {
                h.process_reverse_stream(
                    c.as_ptr(),
                    c.len(),
                    c.as_mut_ptr(),
                    c.len(),
                    sample_rate,
                    channels,
                )
            },
        )
    }

    /// AEC3's figures (all unset while the echo canceller is off). libwebrtc queues one capture
    /// frame's figures and keeps them until they're read, so a read returns those from just after
    /// the previous read (the very first frame's, the first time): read it at a steady pace.
    /// Cheap, but it takes the APM's lock from outside the audio path: every few seconds, never
    /// per frame.
    pub fn statistics(&mut self) -> ApmStats {
        self.handle.pin_mut().get_statistics()
    }

    fn each_chunk(
        &mut self,
        data: &mut [i16],
        sample_rate: i32,
        channels: i32,
        what: &'static str,
        mut f: impl FnMut(std::pin::Pin<&mut sys::AudioProcessingModule>, &mut [i16]) -> i32,
    ) -> Result<(), ApmError> {
        let chunk = (sample_rate.max(0) as usize / 100) * channels.max(0) as usize;
        if chunk == 0 || data.is_empty() || !data.len().is_multiple_of(chunk) {
            return Err(ApmError(what, -1));
        }
        for c in data.chunks_mut(chunk) {
            let r = f(self.handle.pin_mut(), c);
            if r != 0 {
                return Err(ApmError(what, r));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn processes_whole_10ms_chunks_and_rejects_the_rest() {
        let mut apm = AudioProcessingModule::new(true, false, true, false);
        let mut ok = vec![0i16; 480 * 3];
        assert!(apm.process_reverse_stream(&mut ok, 48_000, 1).is_ok());
        assert!(apm.process_stream(&mut ok, 48_000, 1).is_ok());
        let mut ragged = vec![0i16; 500];
        assert!(apm.process_stream(&mut ragged, 48_000, 1).is_err());
    }

    #[test]
    fn statistics_come_from_the_echo_canceller() {
        // off: AEC3 isn't there to fill anything
        let mut off = AudioProcessingModule::new(false, false, true, false);
        let mut block = vec![0i16; 480];
        off.process_stream(&mut block, 48_000, 1).unwrap();
        let s = off.statistics();
        assert!(!s.has_echo_return_loss && !s.has_echo_return_loss_enhancement);

        // on: AEC3 fills its figures, and its ERL tells an echo path from none (echohint.rs)
        assert_eq!(
            erl_after_10s(0.0),
            -30.0,
            "no echo: AEC3's no-estimate ceiling"
        );
        let loud = erl_after_10s(1.0);
        assert!(
            (0.0..9.0).contains(&loud),
            "echo as loud as what played: {loud}"
        );
        let quiet = erl_after_10s(0.05);
        assert!(quiet >= 15.0, "echo 26 dB down: {quiet}");
    }

    /// White noise played back into the mic at `gain`, 50 ms late, for 10 s; AEC3's ERL then.
    fn erl_after_10s(gain: f32) -> f64 {
        let mut apm = AudioProcessingModule::new(true, false, true, false);
        let mut seed = 12345u32;
        let mut played: Vec<i16> = vec![0; 480 * 5];
        let mut s = apm.statistics();
        for i in 0..1000 {
            let mut far: Vec<i16> = (0..480)
                .map(|_| {
                    seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    ((seed >> 16) as i16) / 6
                })
                .collect();
            let late = played.len() - 480 * 5;
            let mut near: Vec<i16> = played[late..late + 480]
                .iter()
                .map(|v| (*v as f32 * gain) as i16)
                .collect();
            played.extend_from_slice(&far);
            apm.process_reverse_stream(&mut far, 48_000, 1).unwrap();
            apm.process_stream(&mut near, 48_000, 1).unwrap();
            // read every second, as the call does every few: see `statistics`
            if i % 100 == 99 {
                s = apm.statistics();
            }
        }
        assert!(s.has_echo_return_loss && s.has_echo_return_loss_enhancement && s.has_delay_ms);
        s.echo_return_loss
    }
}
