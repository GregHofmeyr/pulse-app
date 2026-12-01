//! "You sound quiet" (#783): a hint to turn Automatic gain control on, from the level of what the
//! mic really sends.
//!
//! The speaking tick already reads the sent meter (`Shared::take_sent_levels`); besides the level
//! for your own ring it hands over the RMS of the blocks that went out (gate open, mic live), so a
//! closed gate's silence never counts as quiet. [`Voiced`] adds those up between samples (plain
//! arithmetic, no allocation), and every [`SAMPLE_EVERY`] [`QuietHint`] judges one sample.
//!
//! A sample only counts when you talked for at least [`MIN_VOICED`] of it, your mic was live (not
//! muted or deafened, by you or the server) and AGC was off. The hint comes on after
//! [`ON_SAMPLES`] quiet counted samples in a row and goes off after [`OFF_SAMPLES`] loud ones,
//! with a gap between the two thresholds so it doesn't flap. Turning AGC on clears it for good
//! (for the call): nothing counts while AGC runs. Deafening clears it too ([`QuietHint::deafened`]).
//!
//! The RMS of sent blocks includes the gate's hold between words, so it reads a few dB under the
//! speech itself. The thresholds are first guesses on the conservative side (better no hint than a
//! wrong one): they need tuning on real devices.

use std::fmt;
use std::time::Duration;

use super::miclevels::dbfs;

/// The processor's block length (it hands the meters one level per 10 ms block).
const BLOCK_MS: u64 = 10;
/// How often a sample is judged.
pub const SAMPLE_EVERY: Duration = Duration::from_secs(5);
/// A summary line goes to the log every this many samples (30 s), and on every change.
pub const LOG_EVERY: u32 = 6;
/// Sent audio in a sample for it to count: you were actually talking, not one word.
pub const MIN_VOICED: Duration = Duration::from_millis(1_500);
/// Sent RMS below this is quiet (−38 dBFS): normal speech sent at a sensible level sits around
/// −20 to −30 dBFS. Needs real-device tuning.
pub const QUIET_RMS: f32 = 0.012_6;
/// Sent RMS at or above this is fine (−32 dBFS); between the two a sample changes nothing.
pub const LOUD_RMS: f32 = 0.025_1;
/// Quiet counted samples in a row that turn the hint on (25 s of talking).
pub const ON_SAMPLES: u32 = 5;
/// Loud counted samples in a row that turn it off again (20 s of talking).
pub const OFF_SAMPLES: u32 = 4;

/// The sent blocks between two samples: their energy and count.
#[derive(Debug, Default)]
pub struct Voiced {
    sq: f64,
    blocks: u64,
}

impl Voiced {
    /// One speaking tick's sent blocks: their RMS and how many went out.
    pub fn add(&mut self, rms: f32, blocks: u64) {
        self.sq += (rms as f64) * (rms as f64) * blocks as f64;
        self.blocks += blocks;
    }

    /// (RMS of the sent blocks, seconds of them) since the last take, and start over.
    pub fn take(&mut self) -> (f32, f32) {
        let rms = if self.blocks == 0 {
            0.0
        } else {
            (self.sq / self.blocks as f64).sqrt() as f32
        };
        let secs = (self.blocks * BLOCK_MS) as f32 / 1000.0;
        *self = Self::default();
        (rms, secs)
    }
}

/// One sample: what was sent, and whether it can be judged at all.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sample {
    /// RMS of the blocks that went out, linear.
    pub rms: f32,
    /// Seconds of audio that went out (gate open) in the window.
    pub voiced_secs: f32,
    /// Your mic is live: not muted or deafened, by you or the server.
    pub mic_open: bool,
    /// Automatic gain control runs.
    pub agc: bool,
}

#[derive(Debug, Default)]
pub struct QuietHint {
    quiet: u32,
    loud: u32,
    on: bool,
    started: bool,
}

impl QuietHint {
    /// One sample; `Some(on)` when the hint changes, and `Some(false)` on the first sample, so a
    /// new call starts the UI from a known "off".
    pub fn update(&mut self, s: &Sample) -> Option<bool> {
        let first = !std::mem::replace(&mut self.started, true);
        let was = self.on;
        if s.agc {
            // AGC already lifts a quiet voice: nothing to suggest, and the streaks start over
            *self = Self {
                started: true,
                ..Self::default()
            };
        } else if s.mic_open && s.voiced_secs >= MIN_VOICED.as_secs_f32() {
            if s.rms < QUIET_RMS {
                self.quiet += 1;
                self.loud = 0;
            } else if s.rms >= LOUD_RMS {
                self.loud += 1;
                self.quiet = 0;
            }
            if !self.on && self.quiet >= ON_SAMPLES {
                self.on = true;
            } else if self.on && self.loud >= OFF_SAMPLES {
                self.on = false;
            }
        }
        if first {
            return Some(self.on);
        }
        (self.on != was).then_some(self.on)
    }

    /// Deafened: nothing is sent, and the call shows you deafened, so a "you sound quiet" from
    /// before doesn't stay up. The hint goes off and its streaks start over (judged afresh once
    /// undeafened); `Some(false)` if it was on. Muted alone keeps it: you'll talk again shortly.
    pub fn deafened(&mut self) -> Option<bool> {
        let was = std::mem::replace(&mut self.on, false);
        self.quiet = 0;
        self.loud = 0;
        was.then_some(false)
    }

    pub fn on(&self) -> bool {
        self.on
    }
}

/// The `voice: quiet` log line.
pub struct Summary<'a>(pub &'a Sample, pub bool);

impl fmt::Display for Summary<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let s = self.0;
        if s.voiced_secs > 0.0 {
            write!(f, "sent rms {:.1}dBFS", dbfs(s.rms))?;
        } else {
            write!(f, "sent rms -")?;
        }
        write!(
            f,
            " over {:.1}s mic {} agc {} hint {}",
            s.voiced_secs,
            if s.mic_open { "open" } else { "closed" },
            if s.agc { "on" } else { "off" },
            if self.1 { "on" } else { "off" },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const QUIET: f32 = 0.005; // −46 dBFS
    const LOUD: f32 = 0.06; // −24 dBFS
    const MID: f32 = 0.018; // −35 dBFS, between the thresholds

    fn talk(rms: f32) -> Sample {
        Sample {
            rms,
            voiced_secs: 4.0,
            mic_open: true,
            agc: false,
        }
    }

    fn feed(h: &mut QuietHint, s: Sample, n: u32) -> Vec<bool> {
        (0..n).filter_map(|_| h.update(&s)).collect()
    }

    fn started() -> QuietHint {
        let mut h = QuietHint::default();
        assert_eq!(
            h.update(&talk(LOUD)),
            Some(false),
            "the first sample says off"
        );
        h
    }

    #[test]
    fn comes_on_after_sustained_quiet_talking() {
        let mut h = started();
        assert!(feed(&mut h, talk(QUIET), ON_SAMPLES - 1).is_empty());
        assert_eq!(feed(&mut h, talk(QUIET), 1), vec![true]);
        assert!(h.on());
    }

    #[test]
    fn silence_isnt_quiet() {
        // the gate closed (nobody talking) or one short word: never counts, and keeps a streak
        let mut h = started();
        let silent = Sample {
            voiced_secs: 0.0,
            ..talk(0.0)
        };
        let a_word = Sample {
            voiced_secs: 0.5,
            ..talk(QUIET)
        };
        assert!(feed(&mut h, silent, 50).is_empty());
        assert!(feed(&mut h, a_word, 50).is_empty());
        feed(&mut h, talk(QUIET), ON_SAMPLES - 1);
        feed(&mut h, silent, 10);
        assert_eq!(feed(&mut h, talk(QUIET), 1), vec![true]);
    }

    #[test]
    fn muted_or_deafened_changes_nothing() {
        let mut h = started();
        let muted = Sample {
            mic_open: false,
            ..talk(QUIET)
        };
        assert!(feed(&mut h, muted, 50).is_empty());
        feed(&mut h, talk(QUIET), ON_SAMPLES);
        assert!(h.on());
        assert!(
            feed(
                &mut h,
                Sample {
                    mic_open: false,
                    ..talk(LOUD)
                },
                50
            )
            .is_empty()
        );
        assert!(h.on());
    }

    #[test]
    fn deafening_clears_the_hint_and_its_streak() {
        let mut h = started();
        assert_eq!(h.deafened(), None, "off already: nothing to send");
        feed(&mut h, talk(QUIET), ON_SAMPLES);
        assert!(h.on());
        assert_eq!(h.deafened(), Some(false));
        assert!(!h.on());
        assert_eq!(h.deafened(), None, "once");
        // undeafened: a fresh streak is needed
        assert!(feed(&mut h, talk(QUIET), ON_SAMPLES - 1).is_empty());
        assert_eq!(feed(&mut h, talk(QUIET), 1), vec![true]);
    }

    #[test]
    fn never_with_agc_on_and_turning_it_on_clears_the_hint() {
        let mut h = started();
        let agc = Sample {
            agc: true,
            ..talk(QUIET)
        };
        assert!(feed(&mut h, agc, 50).is_empty());
        feed(&mut h, talk(QUIET), ON_SAMPLES);
        assert!(h.on());
        assert_eq!(h.update(&agc), Some(false));
        assert!(feed(&mut h, agc, 50).is_empty());
    }

    #[test]
    fn a_normal_sample_breaks_the_streak() {
        let mut h = started();
        feed(&mut h, talk(QUIET), ON_SAMPLES - 1);
        feed(&mut h, talk(LOUD), 1);
        assert!(feed(&mut h, talk(QUIET), ON_SAMPLES - 1).is_empty());
    }

    #[test]
    fn the_gap_between_thresholds_neither_raises_nor_clears() {
        let mut h = started();
        assert!(feed(&mut h, talk(MID), 50).is_empty());
        feed(&mut h, talk(QUIET), ON_SAMPLES);
        assert!(h.on());
        assert!(feed(&mut h, talk(MID), 50).is_empty());
        assert!(h.on());
    }

    #[test]
    fn goes_off_after_sustained_normal_talking_without_flapping() {
        let mut h = started();
        feed(&mut h, talk(QUIET), ON_SAMPLES);
        assert!(feed(&mut h, talk(LOUD), OFF_SAMPLES - 1).is_empty());
        feed(&mut h, talk(QUIET), 1);
        assert!(feed(&mut h, talk(LOUD), OFF_SAMPLES - 1).is_empty());
        assert_eq!(feed(&mut h, talk(LOUD), 1), vec![false]);
    }

    #[test]
    fn voiced_averages_energy_over_sent_blocks_only() {
        let mut v = Voiced::default();
        v.add(0.0, 0); // a tick with the gate closed
        v.add(0.1, 3);
        v.add(0.2, 1);
        let (rms, secs) = v.take();
        assert!((rms - ((3.0 * 0.01 + 0.04) / 4.0f32).sqrt()).abs() < 1e-6);
        assert!((secs - 4.0 * BLOCK_MS as f32 / 1000.0).abs() < 1e-6);
        assert_eq!(v.take(), (0.0, 0.0));
    }

    #[test]
    fn the_summary_line() {
        let s = talk(0.01);
        assert_eq!(
            Summary(&s, true).to_string(),
            "sent rms -40.0dBFS over 4.0s mic open agc off hint on"
        );
        let s = Sample {
            voiced_secs: 0.0,
            mic_open: false,
            agc: true,
            ..talk(0.0)
        };
        assert_eq!(
            Summary(&s, false).to_string(),
            "sent rms - over 0.0s mic closed agc on hint off"
        );
    }
}
