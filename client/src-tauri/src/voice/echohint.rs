//! "Echo detected" (#565): a hint to try headphones or turn the speakers down, from AEC3's own
//! statistics.
//!
//! AEC3 reports its echo return loss (ERL, dB): how much quieter what the mic picks up of the
//! speakers is than what played. Speakers loud and near the mic give a low ERL, and the louder the
//! echo, the more of it leaks past the canceller while both sides talk. The vendored libwebrtc has
//! no residual echo detector any more, and AEC3 doesn't fill `divergent_filter_fraction`, so ERL
//! is the signal; the enhancement (ERLE) and delay are only logged.
//!
//! How AEC3's figure behaves (measured on this libwebrtc with white noise played back into the
//! capture at a fixed gain, `apm.rs`'s tests): it starts at −30 dB (its "no estimate" ceiling,
//! [`ERL_UNSET_DB`]) and stays there with no echo path at all (headphones); with one it converges
//! in ~5 s and then reads about 4 dB above the true loss (echo at −26 dB → 20, its cap; −12 dB →
//! 16.5; 0 dB → 4.5; +6 dB → −1.5). It only moves while its filter has converged, so a path that
//! goes away (headphones plugged in mid-call) leaves the last figure frozen: an echoey figure only
//! counts while it is still changing. (libwebrtc hands over the figures of the frame just after
//! the previous read, so a sample is one [`SAMPLE_EVERY`] old; close enough for a hint.)
//!
//! Sampled every [`SAMPLE_EVERY`], never per frame. A sample only counts when someone in the call
//! was talking and you weren't for most of it ([`FAR_ONLY_SHARE`]): that's when echo is heard and
//! the estimate moves. Deafened (nothing plays) nothing counts, and the hint goes off with its
//! streaks reset ([`EchoHint::deafened`]). The hint comes on after
//! [`ON_SAMPLES`] echoey counted samples in a row and goes off after [`OFF_SAMPLES`] clean ones,
//! with a gap between the two thresholds, so it doesn't flap.
//!
//! The thresholds are first guesses on the conservative side (better no hint than a wrong one):
//! they need tuning on real devices.

use std::fmt;
use std::time::Duration;

use super::apm::ApmStats;

/// How often the APM's statistics are read.
pub const SAMPLE_EVERY: Duration = Duration::from_secs(5);
/// A summary line goes to the log every this many samples (30 s), and on every change.
pub const LOG_EVERY: u32 = 6;
/// Share of a sample's window in which someone else talked and you didn't, for it to count.
pub const FAR_ONLY_SHARE: f64 = 0.5;
/// AEC3's starting ERL (its gain ceiling of 1000, inverted): no estimate yet, or no echo path.
pub const ERL_UNSET_DB: f64 = -30.0;
/// ERL below this (dB) is echoey: the echo comes back about as loud as what played, or louder
/// (a true loss under ~−1 dB, given AEC3's ~4 dB over-read). Speakers at a sensible level sit well
/// above it. Needs real-device tuning.
pub const ECHO_ERL_DB: f64 = 3.0;
/// ERL at or above this (dB) is clean; between the two a sample changes nothing.
pub const CLEAN_ERL_DB: f64 = 10.0;
/// Echoey counted samples in a row that turn the hint on (25 s of others talking).
pub const ON_SAMPLES: u32 = 5;
/// Clean counted samples in a row that turn it off again (30 s).
pub const OFF_SAMPLES: u32 = 6;

/// One sample: AEC3's figures and how much of the window was others-only talk.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Sample {
    pub stats: ApmStats,
    /// 0..=1: share of the window someone else talked and you didn't (0 while deafened).
    pub far_only: f64,
}

#[derive(Debug, Default)]
pub struct EchoHint {
    echoey: u32,
    clean: u32,
    on: bool,
    started: bool,
    /// The last ERL seen, to tell a live estimate from a frozen one.
    last_erl: Option<f64>,
}

impl EchoHint {
    /// One sample; `Some(on)` when the hint changes, and `Some(false)` on the first sample, so a
    /// new call starts the UI from a known "off".
    pub fn update(&mut self, s: &Sample) -> Option<bool> {
        let first = !std::mem::replace(&mut self.started, true);
        let was = self.on;
        let erl = s
            .stats
            .has_echo_return_loss
            .then_some(s.stats.echo_return_loss);
        let moved = erl != self.last_erl;
        self.last_erl = erl;
        if erl.is_none() {
            // echo cancellation turned off mid-call: nothing to judge by, so no hint
            *self = Self {
                started: true,
                ..Self::default()
            };
        } else if let Some(erl) = erl
            && s.far_only >= FAR_ONLY_SHARE
            && erl > ERL_UNSET_DB + 0.5
        {
            if erl < ECHO_ERL_DB {
                if moved {
                    self.echoey += 1;
                    self.clean = 0;
                }
            } else if erl >= CLEAN_ERL_DB {
                self.clean += 1;
                self.echoey = 0;
            }
            if !self.on && self.echoey >= ON_SAMPLES {
                self.on = true;
            } else if self.on && self.clean >= OFF_SAMPLES {
                self.on = false;
            }
        }
        if first {
            return Some(self.on);
        }
        (self.on != was).then_some(self.on)
    }

    /// Deafened: nothing plays and AEC3 is skipped, so no sample counts and its figures freeze.
    /// The hint goes off and its streaks start over (judged afresh once undeafened); `Some(false)`
    /// if it was on. The last ERL is kept, so a figure still frozen afterwards doesn't count.
    pub fn deafened(&mut self) -> Option<bool> {
        let was = std::mem::replace(&mut self.on, false);
        self.echoey = 0;
        self.clean = 0;
        was.then_some(false)
    }

    pub fn on(&self) -> bool {
        self.on
    }
}

/// Counts the speaking ticks between samples: how many had someone else talking and not you.
#[derive(Debug, Default)]
pub struct FarOnly {
    ticks: u32,
    far_only: u32,
}

impl FarOnly {
    /// One speaking tick: whoever is speaking now, and whether the speakers play at all.
    pub fn tick<'a>(
        &mut self,
        speaking: impl IntoIterator<Item = &'a str>,
        me: &str,
        playing: bool,
    ) {
        self.ticks += 1;
        let (mut others, mut mine) = (false, false);
        for id in speaking {
            if id == me {
                mine = true;
            } else {
                others = true;
            }
        }
        if playing && others && !mine {
            self.far_only += 1;
        }
    }

    /// The share since the last take, and start over.
    pub fn take(&mut self) -> f64 {
        let share = if self.ticks == 0 {
            0.0
        } else {
            self.far_only as f64 / self.ticks as f64
        };
        *self = Self::default();
        share
    }
}

/// The `voice: echo` log line.
pub struct Summary<'a>(pub &'a Sample, pub bool);

impl fmt::Display for Summary<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let s = &self.0.stats;
        let opt = |has: bool, v: f64| if has { format!("{v:.1}dB") } else { "-".into() };
        write!(
            f,
            "erl {} erle {} delay {} far-only {:.0}% hint {}",
            opt(s.has_echo_return_loss, s.echo_return_loss),
            opt(
                s.has_echo_return_loss_enhancement,
                s.echo_return_loss_enhancement
            ),
            if s.has_delay_ms {
                format!("{}ms", s.delay_ms)
            } else {
                "-".into()
            },
            self.0.far_only * 100.0,
            if self.1 { "on" } else { "off" },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(erl: Option<f64>, far_only: f64) -> Sample {
        Sample {
            stats: ApmStats {
                has_echo_return_loss: erl.is_some(),
                echo_return_loss: erl.unwrap_or(0.0),
                ..Default::default()
            },
            far_only,
        }
    }

    /// `n` samples like `s`, its ERL wobbling by a hair each time as a live estimate does.
    fn feed(h: &mut EchoHint, s: Sample, n: u32) -> Vec<bool> {
        (0..n)
            .filter_map(|_| {
                let mut s = s;
                if !h.last_erl.is_some_and(|l| l > s.stats.echo_return_loss) {
                    s.stats.echo_return_loss += 0.01;
                }
                h.update(&s)
            })
            .collect()
    }

    #[test]
    fn the_first_sample_reports_off() {
        let mut h = EchoHint::default();
        assert_eq!(h.update(&sample(Some(2.0), 1.0)), Some(false));
        assert_eq!(h.update(&sample(Some(2.0), 1.0)), None);
    }

    #[test]
    fn comes_on_only_after_sustained_echo_while_others_talk() {
        let mut h = EchoHint::default();
        h.update(&sample(None, 0.0));
        assert!(feed(&mut h, sample(Some(2.0), 0.8), ON_SAMPLES - 1).is_empty());
        assert_eq!(feed(&mut h, sample(Some(2.0), 0.8), 1), vec![true]);
        assert!(h.on());
    }

    #[test]
    fn samples_without_others_talking_or_with_you_talking_change_nothing() {
        let mut h = EchoHint::default();
        h.update(&sample(None, 0.0));
        // you talk over them, or nobody talks, or deafened: never counts
        assert!(feed(&mut h, sample(Some(1.0), 0.2), 20).is_empty());
        // and doesn't break a streak either
        feed(&mut h, sample(Some(2.0), 1.0), ON_SAMPLES - 1);
        feed(&mut h, sample(Some(2.0), 0.0), 10);
        assert_eq!(feed(&mut h, sample(Some(2.0), 1.0), 1), vec![true]);
    }

    #[test]
    fn a_clean_sample_breaks_the_streak() {
        let mut h = EchoHint::default();
        h.update(&sample(None, 0.0));
        feed(&mut h, sample(Some(2.0), 1.0), ON_SAMPLES - 1);
        feed(&mut h, sample(Some(20.0), 1.0), 1);
        assert!(feed(&mut h, sample(Some(2.0), 1.0), ON_SAMPLES - 1).is_empty());
    }

    #[test]
    fn the_gap_between_thresholds_neither_raises_nor_clears() {
        let mut h = EchoHint::default();
        h.update(&sample(None, 0.0));
        let mid = (ECHO_ERL_DB + CLEAN_ERL_DB) / 2.0;
        assert!(feed(&mut h, sample(Some(mid), 1.0), 50).is_empty());
        feed(&mut h, sample(Some(2.0), 1.0), ON_SAMPLES);
        assert!(h.on());
        assert!(feed(&mut h, sample(Some(mid), 1.0), 50).is_empty());
        assert!(h.on());
    }

    #[test]
    fn goes_off_after_sustained_clean_samples_without_flapping() {
        let mut h = EchoHint::default();
        h.update(&sample(None, 0.0));
        feed(&mut h, sample(Some(2.0), 1.0), ON_SAMPLES);
        // one clean sample among echoey ones keeps it on
        assert!(feed(&mut h, sample(Some(20.0), 1.0), OFF_SAMPLES - 1).is_empty());
        feed(&mut h, sample(Some(2.0), 1.0), 1);
        assert!(feed(&mut h, sample(Some(20.0), 1.0), OFF_SAMPLES - 1).is_empty());
        assert_eq!(feed(&mut h, sample(Some(20.0), 1.0), 1), vec![false]);
    }

    #[test]
    fn a_frozen_echoey_figure_doesnt_count() {
        // the path went away (headphones plugged in) and AEC3 stopped updating its estimate
        let mut h = EchoHint::default();
        h.update(&sample(None, 0.0));
        let frozen = sample(Some(1.234), 1.0);
        assert!((0..20).filter_map(|_| h.update(&frozen)).next().is_none());
        assert!(!h.on());
    }

    #[test]
    fn aec3s_no_estimate_ceiling_isnt_echo() {
        // headphones: no echo path, so AEC3's ERL stays at its starting −30 dB
        let mut h = EchoHint::default();
        h.update(&sample(None, 0.0));
        assert!(feed(&mut h, sample(Some(ERL_UNSET_DB), 1.0), 50).is_empty());
    }

    #[test]
    fn turning_echo_cancellation_off_clears_the_hint() {
        let mut h = EchoHint::default();
        h.update(&sample(None, 0.0));
        feed(&mut h, sample(Some(2.0), 1.0), ON_SAMPLES);
        assert!(h.on());
        assert_eq!(h.update(&sample(None, 1.0)), Some(false));
        assert!(feed(&mut h, sample(Some(2.0), 1.0), ON_SAMPLES - 1).is_empty());
    }

    #[test]
    fn deafening_clears_the_hint_and_its_streak() {
        let mut h = EchoHint::default();
        h.update(&sample(None, 0.0));
        assert_eq!(h.deafened(), None, "off already: nothing to send");
        feed(&mut h, sample(Some(2.0), 1.0), ON_SAMPLES);
        assert!(h.on());
        assert_eq!(h.deafened(), Some(false));
        assert!(!h.on());
        assert_eq!(h.deafened(), None, "once");
        // undeafened: a fresh streak is needed, not one more sample
        assert!(feed(&mut h, sample(Some(2.0), 1.0), ON_SAMPLES - 1).is_empty());
        assert_eq!(feed(&mut h, sample(Some(2.0), 1.0), 1), vec![true]);
        // a half-built streak doesn't survive a deafen either
        let mut h = EchoHint::default();
        h.update(&sample(None, 0.0));
        feed(&mut h, sample(Some(2.0), 1.0), ON_SAMPLES - 1);
        h.deafened();
        assert!(feed(&mut h, sample(Some(2.0), 1.0), ON_SAMPLES - 1).is_empty());
    }

    #[test]
    fn no_statistics_means_no_hint() {
        // echo cancellation off: nothing filled
        let mut h = EchoHint::default();
        h.update(&sample(None, 0.0));
        assert!(feed(&mut h, sample(None, 1.0), 50).is_empty());
    }

    #[test]
    fn far_only_counts_ticks_with_others_talking_and_not_you() {
        let mut f = FarOnly::default();
        f.tick(["alex"], "me", true); // counts
        f.tick(["alex", "me"], "me", true); // you talk too
        f.tick([], "me", true); // nobody
        f.tick(["alex"], "me", false); // deafened: nothing plays
        assert_eq!(f.take(), 0.25);
        assert_eq!(f.take(), 0.0);
    }

    #[test]
    fn the_summary_line_shows_unset_figures_as_dashes() {
        let s = sample(Some(3.3), 0.5);
        assert_eq!(
            Summary(&s, true).to_string(),
            "erl 3.3dB erle - delay - far-only 50% hint on"
        );
    }
}
