//! The mic's dynamics (#838): what makes a voice arrive at the right level from its first word, evenly, with its
//! peaks tamed, instead of filling the gain up to its loudest word and leaving the rest ~10 dB under it.
//!
//! In [`super::processor::MicChain`], after the denoiser, the tone stage and the gain trim, in this order:
//!
//! 1. [`Rotator`]: four all-pass filters (150–350 Hz). A voice's waveform is lopsided (one polarity peaks higher
//!    than the other); turning the phase of its low harmonics evens that out, so the same loudness has lower peaks.
//!    It changes no frequency's level.
//! 2. [`SendLeveller`]: a slow gain towards [`SEND_TARGET_LUFS`], moved only while speech is heard (the receive
//!    leveller's speech detector), frozen in silence, never cutting. It remembers the gain across mutes, so you
//!    sound right from your first word.
//! 3. [`Compressor`]: 3:1 over a 30 ms RMS detector, soft knee, then +3 dB. It brings loud words down towards the
//!    rest of the speech. The detector is slow enough that a deep voice's single cycles don't modulate it (that
//!    would distort).
//! 4. [`DeEsser`] (only with the tone stage on, the "Voice clarity EQ" toggle): when the band above 3.5 kHz gets
//!    loud relative to the whole signal (an "s"), that band alone is turned down.
//! 5. [`soft_clip`]: from −4 dBFS a tanh rounds what is left of a peak towards −1.5 dBFS, so the limiter after it
//!    rarely has to act.
//!
//! The limiter (`super::limiter`, with a 30 ms hold on the mic) follows as the safety net.
//!
//! Ported from the offline voice lab, where this chain was listen-tested on real mic samples: at a −18 LUFS
//! receive target it was heard 1.2 LU louder than the old chain (and −16, the target chosen, sounded best), and on a close-miked take it cut the loudest
//! 3–8 kHz bursts from 4.2 dB to 2.2 dB over the speech's loudness. No allocation; every stage is a few numbers of
//! state, denormal-safe. Everything runs at 48 kHz in 10 ms blocks.

#[cfg(doc)]
use super::leveller::TARGET_LUFS;
use super::leveller::{
    ABS_GATE_LUFS, BLOCKS_PER_S, Biquad, FLOOR_RISE_DB_PER_S, HIGH_PASS, LOUDNESS_S, OVER_FLOOR_DB,
    SHELF, db_to_gain, lufs,
};

/// (b0, b1, b2, a1, a2) normalised by a0.
type Coeffs = [f64; 5];

fn normalise(b: [f64; 3], a: [f64; 3]) -> Coeffs {
    [
        b[0] / a[0],
        b[1] / a[0],
        b[2] / a[0],
        a[1] / a[0],
        a[2] / a[0],
    ]
}

/// RBJ cookbook all-pass.
fn allpass(rate: f64, f0: f64, q: f64) -> Coeffs {
    let w = std::f64::consts::TAU * f0 / rate;
    let (c, al) = (w.cos(), w.sin() / (2.0 * q));
    normalise(
        [1.0 - al, -2.0 * c, 1.0 + al],
        [1.0 + al, -2.0 * c, 1.0 - al],
    )
}

/// RBJ cookbook high-pass; at Q = 1/√2 it is the 2nd-order Butterworth.
pub(super) fn high_pass(rate: f64, f0: f64, q: f64) -> Coeffs {
    let w = std::f64::consts::TAU * f0 / rate;
    let (c, al) = (w.cos(), w.sin() / (2.0 * q));
    normalise(
        [(1.0 + c) / 2.0, -(1.0 + c), (1.0 + c) / 2.0],
        [1.0 + al, -2.0 * c, 1.0 - al],
    )
}

/// One-pole smoothing coefficient for a time constant of `secs` at `rate`.
fn per_sample(rate: f64, secs: f64) -> f32 {
    (-1.0 / (secs * rate)).exp() as f32
}

const ROTATOR_HZ: [f64; 4] = [150.0, 220.0, 300.0, 350.0];
const ROTATOR_Q: f64 = 0.7;

/// Phase rotation of the low harmonics: lower peaks for the same loudness, every frequency's level unchanged.
pub struct Rotator {
    coeffs: [Coeffs; 4],
    state: [Biquad; 4],
}

impl Rotator {
    pub fn new(rate: u32) -> Self {
        Self {
            coeffs: ROTATOR_HZ.map(|f| allpass(rate as f64, f, ROTATOR_Q)),
            state: [Biquad::default(); 4],
        }
    }

    pub fn process(&mut self, block: &mut [f32]) {
        for v in block.iter_mut() {
            let mut x = *v as f64;
            for (s, c) in self.state.iter_mut().zip(&self.coeffs) {
                x = s.run(c, x);
            }
            *v = x as f32;
        }
        for s in &mut self.state {
            s.flush_tiny();
        }
    }
}

/// Where the send leveller steers a voice (K-weighted, over speech blocks). The lab's leveller steered to −21 but
/// counted every block the gate let through as speech; this one uses the receive leveller's stricter detector, which
/// counts only the louder blocks and so measures a voice ~1.5–2 dB louder. −19 here lands where the lab's −21 did:
/// on a real sample, heard within 0.2 LU of the lab chain at the −16 receive target, sent within ~1.5 dB. Fixed,
/// not tied to the receive target ([`TARGET_LUFS`]): these are the numbers that were listen-tested.
pub const SEND_TARGET_LUFS: f32 = -19.0;
/// The most it raises a quiet mic. The quietest sample tested (a virtual mic at −40 LUFS raw) needed ~19 dB.
pub const SEND_MAX_BOOST_DB: f32 = 24.0;
/// How fast its gain moves, while speech is heard.
const SEND_RATE_DB_PER_S: f32 = 4.0;

/// A slow, voice-gated gain towards [`SEND_TARGET_LUFS`]. It only boosts: a loud mic is the compressor's job.
pub struct SendLeveller {
    shelf: Biquad,
    high_pass: Biquad,
    floor: Option<f32>,
    /// K-weighted mean square of recent speech; `None` until speech has been heard.
    speech_power: Option<f64>,
    /// The gain (dB) aimed at, and the linear gain the last block ended on.
    gain_db: f32,
    gain: f32,
}

impl Default for SendLeveller {
    fn default() -> Self {
        Self::new()
    }
}

impl SendLeveller {
    pub fn new() -> Self {
        Self {
            shelf: Biquad::default(),
            high_pass: Biquad::default(),
            floor: None,
            speech_power: None,
            gain_db: 0.0,
            gain: 1.0,
        }
    }

    /// Its gain now (dB).
    pub fn gain_db(&self) -> f32 {
        self.gain_db
    }

    /// One 10 ms block in place. `listen` false (muted, mic closed) applies the gain but learns nothing from the
    /// block. The gain moves from where the last block ended to this block's, sample by sample: never a step.
    pub fn process(&mut self, block: &mut [f32], listen: bool) {
        let mut energy = 0.0f64;
        for v in block.iter() {
            let k = self
                .high_pass
                .run(&HIGH_PASS, self.shelf.run(&SHELF, *v as f64));
            energy += k * k;
        }
        self.shelf.flush_tiny();
        self.high_pass.flush_tiny();
        if listen && !block.is_empty() {
            let mean_square = energy / block.len() as f64;
            let level = lufs(mean_square);
            let floor = match self.floor {
                Some(f) if level >= f => f + FLOOR_RISE_DB_PER_S / BLOCKS_PER_S,
                _ => level,
            };
            self.floor = Some(floor);
            if level > ABS_GATE_LUFS && level > floor + OVER_FLOOR_DB {
                let alpha = 1.0 / (LOUDNESS_S * BLOCKS_PER_S) as f64;
                let sp = match self.speech_power {
                    Some(sp) => sp + alpha * (mean_square - sp),
                    None => mean_square,
                };
                self.speech_power = Some(sp);
                let want = (SEND_TARGET_LUFS - lufs(sp)).clamp(0.0, SEND_MAX_BOOST_DB);
                let step = SEND_RATE_DB_PER_S / BLOCKS_PER_S;
                self.gain_db += (want - self.gain_db).clamp(-step, step);
            }
        }
        let target = db_to_gain(self.gain_db);
        let n = block.len().max(1) as f32;
        let step = (target - self.gain) / n;
        for (i, v) in block.iter_mut().enumerate() {
            *v *= self.gain + step * (i + 1) as f32;
        }
        self.gain = target;
    }
}

/// The compressor's threshold (dBFS RMS): ~3 dB under the levelled speech, so it works on the louder words.
pub const COMP_THRESHOLD_DB: f32 = -24.0;
const COMP_RATIO: f32 = 3.0;
const COMP_KNEE_DB: f32 = 8.0;
const COMP_ATTACK_S: f64 = 0.010;
const COMP_RELEASE_S: f64 = 0.150;
const COMP_RMS_S: f64 = 0.030;
const COMP_MAKEUP_DB: f32 = 3.0;

/// Feed-forward 3:1 compressor on a 30 ms RMS detector with a soft knee, then a fixed +3 dB.
pub struct Compressor {
    rms: f32,
    attack: f32,
    release: f32,
    power: f32,
    /// Gain change now (dB, ≤ 0).
    gr_db: f32,
    makeup: f32,
}

impl Compressor {
    pub fn new(rate: u32) -> Self {
        let r = rate as f64;
        Self {
            rms: per_sample(r, COMP_RMS_S),
            attack: per_sample(r, COMP_ATTACK_S),
            release: per_sample(r, COMP_RELEASE_S),
            power: 0.0,
            gr_db: 0.0,
            makeup: db_to_gain(COMP_MAKEUP_DB),
        }
    }

    /// The static curve: gain change (dB) for a detector level `lv` (dBFS).
    fn curve(lv: f32) -> f32 {
        let o = lv - COMP_THRESHOLD_DB;
        let slope = 1.0 / COMP_RATIO - 1.0;
        if o <= -COMP_KNEE_DB / 2.0 {
            0.0
        } else if o < COMP_KNEE_DB / 2.0 {
            slope * (o + COMP_KNEE_DB / 2.0).powi(2) / (2.0 * COMP_KNEE_DB)
        } else {
            slope * o
        }
    }

    pub fn process(&mut self, block: &mut [f32]) {
        for v in block.iter_mut() {
            self.power = self.rms * self.power + (1.0 - self.rms) * *v * *v;
            let want = Self::curve(10.0 * (self.power + 1e-12).log10());
            let c = if want < self.gr_db {
                self.attack
            } else {
                self.release
            };
            self.gr_db = c * self.gr_db + (1.0 - c) * want;
            *v *= db_to_gain(self.gr_db) * self.makeup;
        }
        if self.power < 1e-20 {
            self.power = 0.0;
        }
    }
}

pub const DEESS_HZ: f64 = 3_500.0;
/// The high band over the whole signal (dB) above which it is turned down.
pub const DEESS_THRESHOLD_DB: f32 = -14.0;
const DEESS_RATIO: f32 = 4.0;
const DEESS_MAX_DB: f32 = 10.0;
const DEESS_ATTACK_S: f64 = 0.001;
const DEESS_RELEASE_S: f64 = 0.060;

/// Split-band, relative de-esser (#600): the signal splits into what is above 3.5 kHz and the rest (which add back
/// up to the input exactly); when the high band's power gets close to the whole signal's, the high band alone is
/// turned down. Relative, so it acts on the shape of a sound (an "s" is mostly high band), not its loudness: a
/// loud vowel is left alone, a quiet "s" is still caught.
pub struct DeEsser {
    coeffs: Coeffs,
    hp: Biquad,
    attack: f32,
    release: f32,
    env_hi: f32,
    env_all: f32,
    /// The cut on the high band now (dB, ≥ 0), for diagnostics.
    cut_db: f32,
}

impl DeEsser {
    pub fn new(rate: u32) -> Self {
        let r = rate as f64;
        Self {
            coeffs: high_pass(r, DEESS_HZ, std::f64::consts::FRAC_1_SQRT_2),
            hp: Biquad::default(),
            attack: per_sample(r, DEESS_ATTACK_S),
            release: per_sample(r, DEESS_RELEASE_S),
            env_hi: 0.0,
            env_all: 0.0,
            cut_db: 0.0,
        }
    }

    pub fn cut_db(&self) -> f32 {
        self.cut_db
    }

    pub fn process(&mut self, block: &mut [f32]) {
        let follow = |e: f32, x: f32, a: f32, r: f32| {
            let c = if x > e { a } else { r };
            c * e + (1.0 - c) * x
        };
        for v in block.iter_mut() {
            let x = *v;
            let hi = self.hp.run(&self.coeffs, x as f64) as f32;
            self.env_hi = follow(self.env_hi, hi * hi, self.attack, self.release);
            self.env_all = follow(self.env_all, x * x, self.attack, self.release);
            let r = 10.0 * ((self.env_hi + 1e-12) / (self.env_all + 1e-12)).log10();
            self.cut_db =
                ((r - DEESS_THRESHOLD_DB) * (1.0 - 1.0 / DEESS_RATIO)).clamp(0.0, DEESS_MAX_DB);
            *v = (x - hi) + hi * db_to_gain(-self.cut_db);
        }
        self.hp.flush_tiny();
        for e in [&mut self.env_hi, &mut self.env_all] {
            if *e < 1e-20 {
                *e = 0.0;
            }
        }
    }
}

/// Where the soft clipper starts bending (−4 dBFS) and what it bends towards (−1.5 dBFS).
pub const CLIP_KNEE: f32 = 0.630_957_3;
pub const CLIP_CEILING: f32 = 0.841_395_1;

/// Untouched below −4 dBFS; above it, a tanh rounds the peak towards −1.5 dBFS (never past it).
#[inline]
pub fn soft_clip(x: f32) -> f32 {
    let a = x.abs();
    if a <= CLIP_KNEE {
        return x;
    }
    let room = CLIP_CEILING - CLIP_KNEE;
    (CLIP_KNEE + room * ((a - CLIP_KNEE) / room).tanh()).copysign(x)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::TAU;

    const RATE: u32 = 48_000;

    fn sine(hz: f32, amp: f32, secs: f32) -> Vec<f32> {
        (0..(secs * RATE as f32) as usize)
            .map(|i| amp * (TAU * hz * i as f32 / RATE as f32).sin())
            .collect()
    }

    fn rms(b: &[f32]) -> f32 {
        (b.iter().map(|v| v * v).sum::<f32>() / b.len().max(1) as f32).sqrt()
    }

    fn db(x: f32) -> f32 {
        20.0 * x.max(1e-12).log10()
    }

    /// Syllables of a 3-tone "voice" (250 ms on, 100 ms of silence) at peak `amp`.
    fn speech(amp: f32, secs: f32) -> Vec<f32> {
        let (on, period) = (RATE as usize / 4, RATE as usize * 35 / 100);
        (0..(secs * RATE as f32) as usize)
            .map(|i| {
                let p = i % period;
                if p >= on {
                    return 0.0;
                }
                let edge = (p.min(on - p) as f32 / (RATE as f32 * 0.005)).min(1.0);
                let t = i as f32 / RATE as f32;
                amp * edge
                    * ((TAU * 300.0 * t).sin()
                        + (TAU * 1000.0 * t).sin()
                        + (TAU * 2200.0 * t).sin())
                    / 3.0
            })
            .collect()
    }

    fn blocks(x: &mut [f32], mut f: impl FnMut(&mut [f32])) {
        for b in x.chunks_mut(480) {
            f(b);
        }
    }

    #[test]
    fn the_rotator_keeps_every_level_and_lowers_a_lopsided_peak() {
        for hz in [100.0, 250.0, 1000.0, 4000.0] {
            let mut x = sine(hz, 0.5, 1.0);
            let mut r = Rotator::new(RATE);
            blocks(&mut x, |b| r.process(b));
            let settled = &x[RATE as usize / 2..];
            assert!(
                (db(rms(settled)) - db(0.5 / 2f32.sqrt())).abs() < 0.05,
                "{hz} Hz"
            );
        }
        // a pulse train (all harmonics in phase, peaky): the rotation spreads it out
        let mut x: Vec<f32> = (0..RATE as usize)
            .map(|i| if i % 400 == 0 { 0.9 } else { 0.0 })
            .collect();
        let before = x.iter().fold(0.0f32, |m, v| m.max(v.abs()));
        let mut r = Rotator::new(RATE);
        blocks(&mut x, |b| r.process(b));
        let after = x[4800..].iter().fold(0.0f32, |m, v| m.max(v.abs()));
        assert!(after < before * 0.9, "{after} vs {before}");
    }

    #[test]
    fn the_send_leveller_raises_a_quiet_voice_towards_its_target_and_holds_in_silence() {
        let mut lev = SendLeveller::new();
        let mut x = speech(0.03, 20.0);
        blocks(&mut x, |b| lev.process(b, true));
        let g = lev.gain_db();
        assert!(g > 10.0 && g <= SEND_MAX_BOOST_DB, "{g}");
        // silence: the gain stays where it is
        let mut quiet = vec![0.0f32; RATE as usize * 5];
        blocks(&mut quiet, |b| lev.process(b, true));
        assert_eq!(lev.gain_db(), g);
        // a closed mic learns nothing either
        let mut loud = speech(0.9, 5.0);
        blocks(&mut loud, |b| lev.process(b, false));
        assert_eq!(lev.gain_db(), g);
    }

    #[test]
    fn the_send_leveller_never_cuts_and_moves_at_most_4_db_a_second() {
        let mut lev = SendLeveller::new();
        let mut x = speech(0.9, 5.0);
        blocks(&mut x, |b| lev.process(b, true));
        assert_eq!(lev.gain_db(), 0.0);
        let mut lev = SendLeveller::new();
        let mut x = speech(0.001, 1.0);
        blocks(&mut x, |b| lev.process(b, true));
        assert!(lev.gain_db() <= 4.0 + 1e-3, "{}", lev.gain_db());
    }

    #[test]
    fn the_send_leveller_ramps_its_gain_inside_a_block() {
        let mut lev = SendLeveller::new();
        let mut x = speech(0.02, 3.0);
        blocks(&mut x, |b| lev.process(b, true));
        // a steady tone through a block: no sample-to-sample jump bigger than the tone's own slope allows
        let mut b = vec![0.1f32; 480];
        lev.process(&mut b, true);
        let worst = b
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0, f32::max);
        assert!(worst < 1e-3, "{worst}");
    }

    #[test]
    fn the_compressor_follows_its_curve_at_3_to_1() {
        let level = |amp: f32| {
            let mut x = sine(1000.0, amp, 1.0);
            let mut c = Compressor::new(RATE);
            blocks(&mut x, |b| c.process(b));
            db(rms(&x[RATE as usize / 2..]))
        };
        // far under the knee: just the makeup
        let quiet = db(0.01 / 2f32.sqrt());
        assert!((level(0.01) - (quiet + COMP_MAKEUP_DB)).abs() < 0.1);
        // 12 dB over the threshold comes out 4 dB over it (+ makeup)
        let a = 10f32.powf((COMP_THRESHOLD_DB + 12.0) / 20.0) * 2f32.sqrt();
        let out = level(a);
        assert!(
            (out - (COMP_THRESHOLD_DB + 4.0 + COMP_MAKEUP_DB)).abs() < 0.3,
            "{out}"
        );
    }

    #[test]
    fn a_deep_voice_through_the_compressor_stays_clean() {
        // 85 Hz near the top of its range: the 30 ms detector doesn't ripple with each cycle
        let a = 10f32.powf((COMP_THRESHOLD_DB + 15.0) / 20.0) * 2f32.sqrt();
        let mut x = sine(85.0, a, 1.0);
        let mut c = Compressor::new(RATE);
        let mut gains = vec![];
        for b in x.chunks_mut(480) {
            c.process(b);
            gains.push(c.gr_db);
        }
        let tail = &gains[50..];
        let (lo, hi) = tail
            .iter()
            .fold((f32::MAX, f32::MIN), |(l, h), g| (l.min(*g), h.max(*g)));
        assert!(hi - lo < 0.5, "gain ripple {} dB", hi - lo);
    }

    #[test]
    fn the_de_esser_cuts_an_s_and_leaves_a_vowel_alone() {
        let run = |x: &mut Vec<f32>| {
            let mut d = DeEsser::new(RATE);
            let mut most = 0.0f32;
            for b in x.chunks_mut(480) {
                d.process(b);
                most = most.max(d.cut_db());
            }
            most
        };
        // a vowel: low and mid harmonics, little above 3.5 kHz
        let mut vowel: Vec<f32> = sine(250.0, 0.3, 0.5)
            .iter()
            .zip(sine(1200.0, 0.2, 0.5))
            .map(|(a, b)| a + b)
            .collect();
        assert_eq!(run(&mut vowel), 0.0);
        // an "s": mostly 6 kHz
        let mut s: Vec<f32> = sine(6000.0, 0.3, 0.5)
            .iter()
            .zip(sine(250.0, 0.05, 0.5))
            .map(|(a, b)| a + b)
            .collect();
        let before = rms(&s[RATE as usize / 4..]);
        let cut = run(&mut s);
        assert!(cut > 6.0, "{cut}");
        // The low band is the input minus the high band (exact reconstruction), and the high-pass shifts the phase,
        // so the net cut at 6 kHz is gentler than the band's: a few dB, as in the lab where it was listened to.
        let net = db(rms(&s[RATE as usize / 4..])) - db(before);
        assert!(net < -2.0, "{net} dB");
    }

    #[test]
    fn the_de_esser_is_transparent_when_it_is_not_cutting() {
        let mut x = sine(500.0, 0.4, 0.5);
        let orig = x.clone();
        let mut d = DeEsser::new(RATE);
        blocks(&mut x, |b| d.process(b));
        // after the first 20 ms (the high-pass's start-up from silence can trip it for a moment)
        let worst = x[960..]
            .iter()
            .zip(&orig[960..])
            .map(|(a, b)| (a - b).abs())
            .fold(0.0, f32::max);
        assert!(worst < 1e-5, "{worst}");
    }

    #[test]
    fn the_soft_clipper_is_exact_below_its_knee_and_never_passes_its_ceiling() {
        for x in [0.0, 0.1, -0.3, CLIP_KNEE, -CLIP_KNEE] {
            assert_eq!(soft_clip(x), x);
        }
        for x in [0.7f32, 0.9, 1.0, 2.0, 50.0] {
            let y = soft_clip(x);
            assert!(y > CLIP_KNEE && y <= CLIP_CEILING, "{x} → {y}");
            assert_eq!(soft_clip(-x), -y);
        }
        assert!(soft_clip(0.8) < soft_clip(0.9));
    }
}
