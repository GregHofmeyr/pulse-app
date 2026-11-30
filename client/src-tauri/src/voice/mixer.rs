//! Per-track receive queues, per-person gain on a dB curve, soft limiter (FINDINGS: dB slider + soft limit).

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering::Relaxed};
use std::sync::{Arc, Mutex};

use super::limiter::Limiter;
use super::meter::Meter;

/// Slider percent (0..=200) → linear gain. 100% = 0 dB; above maps linearly in dB up to +12 dB at 200%;
/// below falls to −40 dB at 1% and true silence at 0%. Loudness is logarithmic, so this feels even.
pub fn percent_to_gain(pct: u16) -> f32 {
    let pct = pct.min(200) as f32;
    if pct == 0.0 {
        return 0.0;
    }
    let db = if pct >= 100.0 {
        (pct - 100.0) / 100.0 * 12.0
    } else {
        (pct - 100.0) / 100.0 * 40.0
    };
    10f32.powf(db / 20.0)
}

/// The safe maximum for any final gain: one slider at 200 % (+12 dB). A volume-mixer section ×
/// item × person can't go past it (200 % × 200 % is no louder than 200 %).
pub fn max_gain() -> f32 {
    percent_to_gain(200)
}

/// Several slider percents together (mixer section × item × …): their gains multiplied, capped at `max_gain()`.
pub fn combined_gain(pcts: &[u16]) -> f32 {
    pcts.iter()
        .map(|p| percent_to_gain(*p))
        .product::<f32>()
        .min(max_gain())
}

const KNEE: f32 = 0.8;

/// A peer that runs dry fades its last sample to silence over this long (µs), and fades back in over
/// `FADE_IN_US` when it resumes: a cut there would click twice per underrun.
const FADE_OUT_US: usize = 2_500;
const FADE_IN_US: usize = 3_000;

/// Identity up to the knee, then a smooth tanh curve towards ±1.0. Only the soundboard's sounds still use it
/// (`sounds.rs`); voices go through `limiter::Limiter` on both sides now (#586, #589), which turns a peak down
/// instead of bending it.
pub fn soft_limit(x: f32) -> f32 {
    let a = x.abs();
    if a <= KNEE {
        return x;
    }
    let y = KNEE + (1.0 - KNEE) * ((a - KNEE) / (1.0 - KNEE)).tanh();
    y.min(1.0).copysign(x)
}

/// Each peer's queue is steered so its lowest point (just after the speakers pull) sits here:
/// margin for the sender's 10 ms timer jitter. It then averages about this plus one 10 ms frame
/// (~20 ms) instead of settling wherever start-up left it (anything up to 55 ms before).
/// Where the cushion starts; it then adapts ([`Cushion`]).
pub const TARGET_MS: usize = 10;
/// The cushion never goes below this: half a frame of margin on a machine whose timers keep time.
const CUSHION_FLOOR_MS: usize = 5;
/// …nor above this: a machine whose clocks are that bursty is better served by an occasional gap.
const CUSHION_CEIL_MS: usize = 40;
/// A window in which a settled peer ran dry adds this.
const CUSHION_GROW_MS: usize = 5;
/// Clean windows (250 ms each: 30 s) before the cushion gives back 1 ms; doubled after every
/// window that ran dry, up to `CUSHION_MAX_BACKOFF` times, so a machine that sits on the edge
/// is retested less and less often rather than clicking every half minute.
const CUSHION_SHRINK_AFTER: u32 = 120;
const CUSHION_MAX_BACKOFF: u32 = 8;
/// How often each peer's fill is judged and its correction budget renewed.
const WINDOW_MS: usize = 250;
/// Most samples dropped or repeated per window: 0.5 % of what plays, inaudible on speech.
const MAX_ADJUST_PER_MILLE: usize = 5;
/// A lowest fill up to this far over the target is left alone (never dropped from): each window's
/// low swings by up to one 10 ms push frame (sender timer jitter, big callbacks beating against
/// the frames), and chasing that would drop and repeat back and forth with no drift at all.
/// Below the target is still repeated straight away (the underrun side).
const DEADBAND_MS: usize = 10;
/// Further over the target than this (an output reopen, a stall): cut straight back, crossfaded.
const CUT_ABOVE_MS: usize = 80;
/// A sample this quiet (1 % of full scale, near a zero crossing) is where one is dropped or
/// repeated: the step can't be heard.
const QUIET: u16 = 328;

/// The receive queue's lowest-fill target, shared by every peer: what it covers is our own two
/// clocks (WebRTC's 10 ms receive pull and the device callback), the same for everyone. It grows
/// at once when a settled peer runs dry and shrinks slowly while nothing does, so a steady
/// machine drifts down towards `CUSHION_FLOOR_MS` and a bursty one keeps what it needs. Plain
/// integers, no allocation: it runs in the audio callback.
struct Cushion {
    samples_per_ms: usize,
    target: usize,
    /// A settled peer ran dry this window.
    ran_dry: bool,
    /// Clean windows since the last change.
    clean: u32,
    /// Current multiplier on `CUSHION_SHRINK_AFTER`.
    backoff: u32,
}

impl Cushion {
    fn new(rate: usize) -> Self {
        let samples_per_ms = (rate / 1000).max(1);
        Self {
            samples_per_ms,
            target: TARGET_MS * samples_per_ms,
            ran_dry: false,
            clean: 0,
            backoff: 1,
        }
    }

    /// Lowest fill wanted (samples).
    fn target(&self) -> usize {
        self.target
    }

    fn ran_dry(&mut self) {
        self.ran_dry = true;
    }

    /// End of a window: grow if anyone ran dry in it, otherwise count towards a shrink.
    fn end_window(&mut self) {
        let ms = self.samples_per_ms;
        if std::mem::take(&mut self.ran_dry) {
            self.target = (self.target + CUSHION_GROW_MS * ms).min(CUSHION_CEIL_MS * ms);
            self.clean = 0;
            self.backoff = (self.backoff * 2).min(CUSHION_MAX_BACKOFF);
            return;
        }
        self.clean += 1;
        if self.clean >= CUSHION_SHRINK_AFTER * self.backoff {
            self.clean = 0;
            self.target = self.target.saturating_sub(ms).max(CUSHION_FLOOR_MS * ms);
        }
    }
}

/// Drop the oldest `n` samples, crossfading what would have played into what plays instead
/// (a hard cut clicks).
fn skip(q: &mut VecDeque<i16>, n: usize) {
    use super::backlog::FADE;
    let n = n.min(q.len());
    // full-length fade even for a small skip (both ends are copied first); stack only: this runs
    // in the audio callback
    let fade = FADE.min(q.len() - n);
    if fade > 0 {
        let (mut old, mut new) = ([0i16; FADE], [0i16; FADE]);
        for k in 0..fade {
            old[k] = q[k];
            new[k] = q[n + k];
        }
        super::backlog::crossfade(&old[..fade], &mut new[..fade]);
        for (k, v) in new[..fade].iter().enumerate() {
            q[n + k] = *v;
        }
    }
    q.drain(..n);
}

/// What a received track is: someone's voice, or the audio of a stream they're sharing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SourceKind {
    Voice,
    Stream,
}

/// Network side → speaker side changes, applied by the speakers at their next pull.
enum Cmd {
    Add {
        id: String,
        ring: rtrb::Consumer<i16>,
        /// The peer's working queue, sized here on the network side: the callback never allocates it.
        queue: VecDeque<i16>,
        filled: Arc<AtomicUsize>,
        gain: f32,
    },
    Gain {
        id: String,
        gain: f32,
    },
    Remove {
        id: String,
    },
    /// A one-shot sound (soundboard) to mix in at `gain`.
    Clip {
        samples: ClipSamples,
        gain: f32,
        queued: std::time::Instant,
        stop: Option<Arc<AtomicBool>>,
    },
    Clear,
}

/// A sound that waited longer than this for the speakers (none open, listen-only #351, or a long output stall) is
/// dropped rather than played late: when the speakers come back, old sounds mustn't all start at once.
const CLIP_STALE: std::time::Duration = std::time::Duration::from_secs(1);

/// Commands queued for the speakers past which the network side compacts them ([`compact`]): with speakers open the
/// queue is emptied every few ms and never gets near this; with none open it would otherwise grow for the whole call.
const COMPACT_AT: usize = 64;

/// Shrink commands the speakers haven't taken yet to what still matters, keeping their order: nothing before the
/// last `Clear` (it drops every peer and clip anyway), no stale clip ([`CLIP_STALE`]) and at most [`MAX_CLIPS`]
/// clips (the newest), and per track only its last `Add` or `Remove` and any `Gain` after it (an earlier one is
/// overridden: an `Add` starts the track afresh, a `Remove` ends it). Runs on the network side, so what it drops
/// (rings, queues, sounds) is freed there.
fn compact(cmds: &mut Vec<Cmd>) {
    if let Some(last_clear) = cmds.iter().rposition(|c| matches!(c, Cmd::Clear)) {
        cmds.drain(..last_clear);
    }
    let mut ended: std::collections::HashSet<String> = std::collections::HashSet::new(); // a later Add/Remove
    let mut gained: std::collections::HashSet<String> = std::collections::HashSet::new(); // a later Gain
    let mut clips = 0;
    let mut keep = vec![true; cmds.len()];
    for (i, c) in cmds.iter().enumerate().rev() {
        keep[i] = match c {
            Cmd::Clear => true,
            Cmd::Clip { queued, .. } => {
                clips += 1;
                clips <= MAX_CLIPS && queued.elapsed() <= CLIP_STALE
            }
            Cmd::Gain { id, .. } => !ended.contains(id) && gained.insert(id.clone()),
            Cmd::Add { id, .. } | Cmd::Remove { id } => ended.insert(id.clone()),
        };
    }
    let mut i = 0;
    cmds.retain(|_| {
        i += 1;
        keep[i - 1]
    });
}

/// Most clips playing at once. Enforced in `intake` (extra ones are dropped there), so the
/// pre-sized `clips` list never grows inside the audio callback.
pub const MAX_CLIPS: usize = 32;

/// Peers the speaker side has room for without growing its map in the callback (a normal call).
const PEERS: usize = 32;

/// Room for what the speakers are done with, on its way back to be freed off the audio thread:
/// clips (#123: a sound's last `Arc` freed in the callback is a ~1 MB free there) and removed
/// peers' queues and rings (#284). A `clear` or a burst over the limit sends at most a list's worth
/// of clips and a room's peers at once, and the network side empties it on every play, clear and
/// voice tick (100 ms); only if it is ever full does the callback free one itself.
const GRAVEYARD: usize = 4 * MAX_CLIPS + PEERS;

/// Something the speakers are done with, handed back through the graveyard to be freed.
/// Never read: it is only held so that dropping it happens on the network side.
#[allow(dead_code)]
enum Dead {
    Clip(Clip),
    /// A removed or replaced peer, with the id it was keyed by.
    Peer(Peer, String),
}

/// A playing one-shot: mono 48 kHz samples (the mixer's rate, so no resampling) and a read position.
/// A soundboard clip's audio: all decoded, or still being decoded (played as far as it's got).
pub(crate) enum ClipSamples {
    Fixed(Arc<[f32]>),
    Stream(Arc<crate::soundboard::pcm::Pcm>),
}

impl ClipSamples {
    /// Sample `i`; None past the end, or (streaming) not decoded yet.
    fn get(&self, i: usize) -> Option<f32> {
        match self {
            Self::Fixed(s) => s.get(i).copied(),
            Self::Stream(p) => p.get(i),
        }
    }

    /// Played to the end: nothing more will come after `pos`.
    fn finished(&self, pos: usize) -> bool {
        match self {
            Self::Fixed(s) => pos >= s.len(),
            Self::Stream(p) => p.is_done() && pos >= p.ready(),
        }
    }
}

impl From<Vec<f32>> for ClipSamples {
    fn from(v: Vec<f32>) -> Self {
        Self::Fixed(v.into())
    }
}

struct Clip {
    samples: ClipSamples,
    pos: usize,
    gain: f32,
    /// Set by the owner (the trimmer's pause): the clip ends on the next pull.
    stop: Option<Arc<AtomicBool>>,
}

/// `MixerInput::clip_start_us` before any clip has played.
const NO_CLIP_YET: u64 = u64::MAX;

/// A mixer in two halves that share no lock the speakers wait on: `MixerInput` for the
/// receive tasks and UI, `Mixer` for the speaker callback only.
pub fn mixer(sample_rate: u32, cap_ms: u32) -> (MixerInput, Mixer) {
    let rate = sample_rate as usize;
    let cap = (rate * cap_ms as usize / 1000).max(1);
    let cmds = Arc::new(Mutex::new(Vec::new()));
    let (underrun, adjusted) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicU64::new(0)));
    let clip_start_us = Arc::new(AtomicU64::new(NO_CLIP_YET));
    let (graveyard, reaper) = rtrb::RingBuffer::new(GRAVEYARD);
    let input = MixerInput {
        clip_start_us: clip_start_us.clone(),
        reaper: Mutex::new(reaper),
        cmds: cmds.clone(),
        sources: Mutex::new(HashMap::new()),
        gains: Mutex::new(HashMap::new()),
        kind_gains: Mutex::new(HashMap::new()),
        generation: AtomicU64::new(0),
        level_voices: AtomicBool::new(true),
        cap,
        pushed: AtomicU64::new(0),
        underrun: underrun.clone(),
        adjusted: adjusted.clone(),
    };
    let speakers = Mixer {
        cmds,
        cap,
        peers: HashMap::with_capacity(PEERS), // no growth in the callback for a normal call
        clips: Vec::with_capacity(MAX_CLIPS), // intake refuses more, so never grows in the callback
        cushion: Cushion::new(rate),
        min_pull: rate / 100,
        pulls: [0; 2],
        window: rate * WINDOW_MS / 1000,
        budget: rate * WINDOW_MS / 1000 * MAX_ADJUST_PER_MILLE / 1000,
        deadband: rate * DEADBAND_MS / 1000,
        cut_above: rate * CUT_ABOVE_MS / 1000,
        pulled: 0,
        fade_out: (rate * FADE_OUT_US / 1_000_000).max(1) as u32,
        fade_in: (rate * FADE_IN_US / 1_000_000).max(1) as u32,
        limiter: Limiter::new(sample_rate),
        underrun,
        adjusted,
        clip_start_us,
        graveyard,
    };
    (input, speakers)
}

/// The receive side: one lock-free ring per source into the speakers, plus what the UI and the
/// stats line read. Its locks are only ever taken by network-side tasks.
pub struct MixerInput {
    cmds: Arc<Mutex<Vec<Cmd>>>,
    /// Keyed by track SID: a person can send voice and stream audio at once.
    pub(crate) sources: Mutex<HashMap<String, SourceIn>>,
    /// Volume per (person, kind), kept with no track and across `clear`, so a slider set early applies.
    gains: Mutex<HashMap<(String, SourceKind), f32>>,
    /// The volume mixer's level per kind (Calls × Voices, Calls × Streams), multiplied into every
    /// source of that kind. Kept like `gains`; 1.0 until set.
    kind_gains: Mutex<HashMap<SourceKind, f32>>,
    /// Bumped by `clear` (under the sources lock): pushes for an older room are dropped.
    generation: AtomicU64,
    /// "Even out voice volumes" (#355 (3)): read by each voice track's receive task, which levels
    /// its samples before pushing them (`leveller`). On unless the settings say otherwise.
    level_voices: AtomicBool,
    cap: usize,
    /// Total samples ever pushed (diagnostics: intake must track real time, see FINDINGS).
    pushed: AtomicU64,
    /// Samples a peer didn't have when the speakers asked (diagnostics: gaps / clicks).
    underrun: Arc<AtomicU64>,
    /// Samples dropped or repeated so far (diagnostics: how hard drift is being corrected).
    adjusted: Arc<AtomicU64>,
    /// How long the last clip waited between `play_clip` and its first pull (µs; soundboard
    /// latency diagnostics). The device's own buffer comes on top.
    clip_start_us: Arc<AtomicU64>,
    /// Clips and peers the speakers are done with, freed here ([`Self::reap`]) rather than in
    /// the callback.
    reaper: Mutex<rtrb::Consumer<Dead>>,
}

pub(crate) struct SourceIn {
    /// Whose track this is (a person's identity).
    owner: String,
    kind: SourceKind,
    ring: rtrb::Producer<i16>,
    /// The person's own volume for this kind (without the kind's mixer level: the meter uses it).
    gain: f32,
    /// Level of what we received (drives the speaking ring: lit = audible).
    meter: Meter,
    /// Queued for this source as of the speakers' last pull.
    filled: Arc<AtomicUsize>,
}

impl MixerInput {
    /// The commands on their way to the speakers, compacted first if they've piled up ([`COMPACT_AT`]).
    fn queue(&self) -> std::sync::MutexGuard<'_, Vec<Cmd>> {
        let mut cmds = self
            .cmds
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if cmds.len() >= COMPACT_AT {
            compact(&mut cmds);
        }
        cmds
    }

    /// Which room's sources the mixer holds now: bumped by every `clear`.
    pub fn generation(&self) -> u64 {
        self.generation.load(Relaxed)
    }

    /// Turn receive-side voice levelling on or off (#355 (3)); takes effect at the next frame.
    pub fn set_level_voices(&self, on: bool) {
        self.level_voices.store(on, Relaxed);
    }

    /// Whether voices are levelled before they're pushed.
    pub fn level_voices(&self) -> bool {
        self.level_voices.load(Relaxed)
    }

    /// Start playing a track (before its receive task starts: earlier pushes are dropped).
    /// Re-adding a SID starts it empty. One for an older room is ignored, as in `push_in`.
    pub fn add_source(&self, generation: u64, source: &str, owner: &str, kind: SourceKind) {
        let mut sources = self.sources.lock().unwrap();
        if generation != self.generation.load(Relaxed) {
            return;
        }
        let gain = self
            .gains
            .lock()
            .unwrap()
            .get(&(owner.to_string(), kind))
            .copied()
            .unwrap_or(1.0);
        let effective = self.effective(gain, kind);
        // twice the cap: a burst while the speakers reopen is trimmed on their side
        let (tx, rx) = rtrb::RingBuffer::new(2 * self.cap);
        let filled = Arc::new(AtomicUsize::new(0));
        self.queue().push(Cmd::Add {
            id: source.to_string(),
            ring: rx,
            // what the speakers work on (trims, drift steps): allocated here, not in the callback
            queue: VecDeque::with_capacity(3 * self.cap),
            filled: filled.clone(),
            gain: effective,
        });
        sources.insert(
            source.to_string(),
            SourceIn {
                owner: owner.to_string(),
                kind,
                ring: tx,
                gain,
                meter: Meter::default(),
                filled,
            },
        );
    }

    /// Queue received samples (mono i16) for the current room.
    pub fn push(&self, source: &str, samples: &[i16]) {
        self.push_in(self.generation(), source, samples);
    }

    /// Queue received samples (mono i16) from a receive task of room `generation`. One of an
    /// older room (still mid-push when a switch cleared the mixer) is dropped, and so is one
    /// for a source that isn't registered: it would bring back a source nobody feeds any more.
    pub fn push_in(&self, generation: u64, source: &str, samples: &[i16]) {
        let mut sources = self.sources.lock().unwrap();
        // under the sources lock, as `clear` bumps it: no push lands after a clear it predates
        if generation != self.generation.load(Relaxed) {
            return;
        }
        let Some(p) = sources.get_mut(source) else {
            return;
        };
        self.pushed.fetch_add(samples.len() as u64, Relaxed);
        for s in samples {
            p.meter.add(*s as f32 / i16::MAX as f32 * p.gain);
        }
        // A full ring means the speakers aren't pulling (a reopen). Only this push's newest part
        // that still fits goes in: the producer can't evict, so once the ring is full the OLDEST
        // audio stays and newer pushes are lost. After a stall longer than the ring (2 × cap),
        // the speakers resume on stale audio (trimmed to the cap, then cut back to the target at
        // the next window: at most the cap's worth plays) before jumping to the present. Rare (an
        // output reopen) and self-limiting.
        let newest = &samples[samples.len().saturating_sub(p.ring.slots())..];
        if let Ok(chunk) = p.ring.write_chunk_uninit(newest.len()) {
            chunk.fill_from_iter(newest.iter().copied());
        }
    }

    /// Volume for `owner`'s `kind` of audio. Stored even with no such track yet (a slider moved
    /// before they join applies when they do) and kept across `clear`: one f32 per person and
    /// kind, never pruned, which stays tiny for a friends server.
    pub fn set_gain(&self, owner: &str, kind: SourceKind, gain: f32) {
        let mut sources = self.sources.lock().unwrap();
        self.gains
            .lock()
            .unwrap()
            .insert((owner.to_string(), kind), gain);
        let effective = self.effective(gain, kind);
        // still under the sources lock: commands reach the speakers in the order sources changed
        let mut cmds = self.queue();
        for (id, s) in sources.iter_mut() {
            if s.owner == owner && s.kind == kind {
                s.gain = gain;
                cmds.push(Cmd::Gain {
                    id: id.clone(),
                    gain: effective,
                });
            }
        }
    }

    /// The volume mixer's level for every source of `kind` (Voices or Streams, each × Calls),
    /// multiplied into each person's own volume. Kept with no call and across `clear`.
    pub fn set_kind_gain(&self, kind: SourceKind, gain: f32) {
        let sources = self.sources.lock().unwrap();
        self.kind_gains.lock().unwrap().insert(kind, gain);
        let mut cmds = self.queue();
        for (id, s) in sources.iter().filter(|(_, s)| s.kind == kind) {
            cmds.push(Cmd::Gain {
                id: id.clone(),
                gain: (s.gain * gain).clamp(0.0, max_gain()),
            });
        }
    }

    /// A person's gain with their kind's mixer level, capped at `max_gain()`.
    fn effective(&self, person: f32, kind: SourceKind) -> f32 {
        let k = self
            .kind_gains
            .lock()
            .unwrap()
            .get(&kind)
            .copied()
            .unwrap_or(1.0);
        (person * k).clamp(0.0, max_gain())
    }

    /// The gain the speakers play `source` at (tests).
    #[cfg(test)]
    pub(crate) fn effective_gain(&self, source: &str) -> Option<f32> {
        let sources = self.sources.lock().unwrap();
        sources.get(source).map(|s| self.effective(s.gain, s.kind))
    }

    /// Stop playing one track. One for an older room is ignored: the same SID may be back.
    pub fn remove_source(&self, generation: u64, source: &str) {
        let mut sources = self.sources.lock().unwrap();
        if generation != self.generation.load(Relaxed) {
            return;
        }
        if sources.remove(source).is_some() {
            self.queue().push(Cmd::Remove {
                id: source.to_string(),
            });
        }
    }

    /// Stop playing everything a person sends (they left). Ignored for an older room.
    pub fn remove_owner(&self, generation: u64, owner: &str) {
        let mut sources = self.sources.lock().unwrap();
        if generation != self.generation.load(Relaxed) {
            return;
        }
        let mut cmds = self.queue();
        sources.retain(|id, s| {
            let keep = s.owner != owner;
            if !keep {
                cmds.push(Cmd::Remove { id: id.clone() });
            }
            keep
        });
    }

    /// Mix a one-shot sound into the call output (soundboard), once, at `gain`.
    pub fn play_clip(&self, samples: Arc<[f32]>, gain: f32) {
        self.push_clip(ClipSamples::Fixed(samples), gain, None);
    }

    /// [`Self::play_clip`] for a sound still being decoded: it plays as far as the decoder has
    /// got, and waits (silent, without skipping) if it ever catches up.
    pub fn play_stream(&self, pcm: Arc<crate::soundboard::pcm::Pcm>, gain: f32) {
        self.push_clip(ClipSamples::Stream(pcm), gain, None);
    }

    /// [`Self::play_stream`] that ends early once `stop` is set (the same person's next sound, #214).
    pub fn play_stream_stoppable(
        &self,
        pcm: Arc<crate::soundboard::pcm::Pcm>,
        gain: f32,
        stop: Arc<AtomicBool>,
    ) {
        self.push_clip(ClipSamples::Stream(pcm), gain, Some(stop));
    }

    /// [`Self::play_clip`] that ends early once `stop` is set (the trimmer's pause).
    pub fn play_clip_stoppable(&self, samples: Arc<[f32]>, gain: f32, stop: Arc<AtomicBool>) {
        self.push_clip(ClipSamples::Fixed(samples), gain, Some(stop));
    }

    fn push_clip(&self, samples: ClipSamples, gain: f32, stop: Option<Arc<AtomicBool>>) {
        self.reap();
        if samples.finished(0) {
            return; // nothing to hear
        }
        self.queue().push(Cmd::Clip {
            samples,
            gain,
            queued: std::time::Instant::now(),
            stop,
        });
    }

    /// Free the clips and peers the speakers have finished with (here, off the audio thread).
    /// Called on every play and clear, and by the call's 100 ms tick; returns how many were freed.
    pub fn reap(&self) -> usize {
        let Ok(mut r) = self.reaper.try_lock() else {
            return 0; // someone else is at it
        };
        let n = r.slots();
        if let Ok(chunk) = r.read_chunk(n) {
            // dropping the iterator's items frees each clip's samples (unless the decode cache
            // still holds them) and stop flag, and each peer's queue and ring
            chunk.into_iter().for_each(drop);
        }
        n
    }

    /// How long the last clip waited for the speakers (µs), once one has played.
    pub fn last_clip_start_us(&self) -> Option<u64> {
        let us = self.clip_start_us.load(Relaxed);
        (us != NO_CLIP_YET).then_some(us)
    }

    /// Forget every source (a channel switch keeps the mixer, not the last room's people).
    /// Volumes stay: they belong to the person, not the track. Playing clips stop too.
    pub fn clear(&self) {
        let mut sources = self.sources.lock().unwrap();
        self.generation.fetch_add(1, Relaxed);
        sources.clear();
        self.queue().push(Cmd::Clear);
        drop(sources);
        self.reap();
    }

    /// (owner, kind, gain) of one registered source (tests).
    #[cfg(test)]
    pub(crate) fn describe(&self, source: &str) -> Option<(String, SourceKind, f32)> {
        let sources = self.sources.lock().unwrap();
        sources
            .get(source)
            .map(|s| (s.owner.clone(), s.kind, s.gain))
    }

    /// How many sources are registered: for diagnostics and tests.
    pub fn source_count(&self) -> usize {
        self.sources.lock().unwrap().len()
    }

    /// (person, rms since the last call): how each person's *voice* sounded, after their volume.
    /// Stream meters are drained too but never reported: a loud game isn't talking.
    /// Read-and-reset: the ring tick in `voice/mod.rs` is the only reader in production;
    /// `VoiceManager::mixer_levels()` is a test hook that races it (#651).
    pub fn take_peer_levels(&self) -> Vec<(String, f32)> {
        let mut out = Vec::new();
        self.take_peer_levels_into(&mut out);
        out
    }

    /// `take_peer_levels` into a caller-owned buffer: the entries of people still here are reused,
    /// so a steady room allocates nothing; people who left are dropped.
    pub fn take_peer_levels_into(&self, out: &mut Vec<(String, f32)>) {
        // unseen until a voice source of theirs reports (a meter's rms is never negative)
        for (_, v) in out.iter_mut() {
            *v = f32::NEG_INFINITY;
        }
        for s in self.sources.lock().unwrap().values_mut() {
            let rms = s.meter.take().0;
            if s.kind != SourceKind::Voice {
                continue;
            }
            match out.iter_mut().find(|(o, _)| *o == s.owner) {
                Some((_, v)) => *v = v.max(rms),
                None => out.push((s.owner.clone(), rms)),
            }
        }
        out.retain(|(_, v)| *v != f32::NEG_INFINITY);
    }

    /// Underrun samples since the last call.
    pub fn take_underrun_samples(&self) -> u64 {
        self.underrun.swap(0, Relaxed)
    }

    /// Samples dropped or repeated (drift correction) since the last call.
    pub fn take_adjusted_samples(&self) -> u64 {
        self.adjusted.swap(0, Relaxed)
    }

    pub fn pushed_total(&self) -> u64 {
        self.pushed.load(Relaxed)
    }

    /// Samples queued for the fullest source, as of the speakers' last pull.
    pub fn max_buffered(&self) -> usize {
        let sources = self.sources.lock().unwrap();
        sources
            .values()
            .map(|p| p.filled.load(Relaxed))
            .max()
            .unwrap_or(0)
    }
}

/// The speaker side: owned by the output callback.
pub struct Mixer {
    cmds: Arc<Mutex<Vec<Cmd>>>,
    cap: usize,
    peers: HashMap<String, Peer>,
    clips: Vec<Clip>,
    /// Lowest fill wanted (adaptive). A dry peer refills to its target plus one pull before playing
    /// on (`refill`): a big device pull must not run it dry again half-way (two gaps for one).
    cushion: Cushion,
    /// The least pull `refill` assumes: one 10 ms frame.
    min_pull: usize,
    /// Largest pull (frames) this window and the last: "recent", so a smaller device later
    /// stops paying for a bigger one's cushion.
    pulls: [usize; 2],
    window: usize,
    /// Samples a peer may drop or repeat per window.
    budget: usize,
    deadband: usize,
    cut_above: usize,
    /// Samples pulled since the last window was judged.
    pulled: usize,
    /// Lengths (samples, at the mixer's rate) of a dry peer's fade-out and a resumed peer's fade-in.
    fade_out: u32,
    fade_in: u32,
    /// The master bus's limiter (#589), at the rate the mixer runs at (the speakers' side of it). The output is
    /// one mono value written to every channel, so one limiter covers them all.
    limiter: Limiter,
    underrun: Arc<AtomicU64>,
    adjusted: Arc<AtomicU64>,
    clip_start_us: Arc<AtomicU64>,
    /// Where finished clips and removed peers go to be freed off this thread (see [`GRAVEYARD`]).
    graveyard: rtrb::Producer<Dead>,
}

/// Write one mono sample to an output frame: front left and right only (channels 0 and 1); on a surround layout
/// (5.1, 7.1: Sonar, virtual surround) the centre, LFE and rear channels stay silent.
pub(crate) fn fill_front(frame: &mut [f32], v: f32) {
    let front = frame.len().min(2);
    frame[..front].fill(v);
    frame[front..].fill(0.0);
}

/// Hand a finished clip or removed peer back to the network side to free (see [`GRAVEYARD`]);
/// freed here only when that queue is full. A free function: the callers hold borrows of other
/// `Mixer` fields.
fn bury(graveyard: &mut rtrb::Producer<Dead>, d: Dead) {
    if let Err(rtrb::PushError::Full(d)) = graveyard.push(d) {
        drop(d);
    }
}

/// Move every clip `dead` says is over from `clips` to the graveyard. Order doesn't matter (the
/// clips are summed), so `swap_remove`: nothing shifts and nothing is allocated or freed.
fn bury_where(
    clips: &mut Vec<Clip>,
    graveyard: &mut rtrb::Producer<Dead>,
    dead: impl Fn(&Clip) -> bool,
) {
    let mut i = 0;
    while i < clips.len() {
        if dead(&clips[i]) {
            bury(graveyard, Dead::Clip(clips.swap_remove(i)));
        } else {
            i += 1;
        }
    }
}

struct Peer {
    ring: rtrb::Consumer<i16>,
    /// What the speakers work on (trims, drift steps): sized once, never grown in the callback.
    queue: VecDeque<i16>,
    /// Published fill (queue + ring) for the network side's `max_buffered`.
    filled: Arc<AtomicUsize>,
    /// Shortest the queue has been (right after a pull) this window.
    low: usize,
    gain: f32,
    /// Drift correction due this window: > 0 samples to drop, < 0 to repeat.
    adjust: i32,
    /// The front sample was just played once and is to be played again (a repeat).
    held: bool,
    /// Ran dry: silent until the queue holds `Mixer::refill` again.
    rebuffering: bool,
    /// The refill is the deliberate one after a deafen (`Mixer::discard`), not a gap: not counted
    /// as underrun.
    resuming: bool,
    /// The last sample played (before the peer's gain), faded to silence over `fade_out` samples when the peer
    /// runs dry instead of cut; samples of that fade still to play.
    last: f32,
    fading_out: u32,
    /// Samples of the fade-in still to play after resuming from a dry spell.
    fading_in: u32,
    /// Registered on subscribe but nothing arrived yet: silent, and not an underrun.
    waiting: bool,
    /// Judged at least once while playing: running dry from here on is the cushion's business
    /// (the start-up fill isn't).
    settled: bool,
}

impl Mixer {
    /// Apply the network side's changes (only if they're not being written right now: never
    /// wait) and move what arrived from the rings into the working queues.
    fn intake(&mut self) {
        let cmds = match self.cmds.try_lock() {
            Ok(cmds) => Some(cmds),
            // a panic on the network side mid-push: the queue is plain commands, carry on with it
            Err(std::sync::TryLockError::Poisoned(e)) => Some(e.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) => None,
        };
        if let Some(mut cmds) = cmds {
            for c in cmds.drain(..) {
                match c {
                    Cmd::Add {
                        id,
                        ring,
                        queue,
                        filled,
                        gain,
                    } => {
                        let p = Peer {
                            ring,
                            queue,
                            filled,
                            low: usize::MAX,
                            gain,
                            adjust: 0,
                            held: false,
                            rebuffering: false,
                            resuming: false,
                            last: 0.0,
                            fading_out: 0,
                            fading_in: 0,
                            waiting: true,
                            settled: false,
                        };
                        // re-adding an id starts it empty: the old one goes back to be freed
                        if let Some((old_id, old)) = self.peers.remove_entry(&id) {
                            bury(&mut self.graveyard, Dead::Peer(old, old_id));
                        }
                        self.peers.insert(id, p);
                    }
                    Cmd::Gain { id, gain } => {
                        if let Some(p) = self.peers.get_mut(&id) {
                            p.gain = gain;
                        }
                    }
                    Cmd::Remove { id } => {
                        // its queue and ring are freed on the network side (#284)
                        if let Some((id, p)) = self.peers.remove_entry(&id) {
                            bury(&mut self.graveyard, Dead::Peer(p, id));
                        }
                    }
                    Cmd::Clip {
                        samples,
                        gain,
                        queued,
                        stop,
                    } => {
                        let clip = Clip {
                            samples,
                            pos: 0,
                            gain,
                            stop,
                        };
                        let waited = queued.elapsed();
                        if waited > CLIP_STALE {
                            // waited for the speakers too long (none open, a long stall): not played late
                            bury(&mut self.graveyard, Dead::Clip(clip));
                        } else if self.clips.len() < MAX_CLIPS {
                            let waited = waited.as_micros();
                            self.clip_start_us
                                .store(u64::try_from(waited).unwrap_or(u64::MAX - 1), Relaxed);
                            self.clips.push(clip);
                        } else {
                            bury(&mut self.graveyard, Dead::Clip(clip)); // over the limit: not played
                        }
                    }
                    Cmd::Clear => {
                        // `drain` keeps the map's room, as `clear` would
                        for (id, p) in self.peers.drain() {
                            bury(&mut self.graveyard, Dead::Peer(p, id));
                        }
                        bury_where(&mut self.clips, &mut self.graveyard, |_| true);
                    }
                }
            }
        }
        for p in self.peers.values_mut() {
            let n = p.ring.slots();
            if let Ok(chunk) = p.ring.read_chunk(n) {
                let (a, b) = chunk.as_slices();
                p.queue.extend(a.iter().chain(b).copied());
                chunk.commit_all();
            }
            if p.queue.len() > self.cap {
                let excess = p.queue.len() - self.cap;
                skip(&mut p.queue, excess); // oldest out, crossfaded
            }
        }
    }

    /// Samples queued for track `source` (tests and diagnostics; takes in what arrived first).
    pub fn buffered(&mut self, source: &str) -> usize {
        self.intake();
        self.peers.get(source).map_or(0, |p| p.queue.len())
    }

    /// What a dry peer refills to before playing on: the target plus the largest recent pull.
    fn refill(&self) -> usize {
        self.cushion.target() + self.pulls[0].max(self.pulls[1]).max(self.min_pull)
    }

    /// Deafened (#705): the speakers play nothing, so nothing is mixed. Take in the network side's
    /// changes, then throw away everything queued (the receive side keeps metering what arrives;
    /// since #744 peers' audio is paused at the SFU, so little does, and the speaking rings light
    /// from LiveKit's levels) and hold each peer silent in a refill, so undeafening plays
    /// only what arrives from then on, once its cushion is back, faded in from silence (no stale
    /// audio, no click, no dribble of gaps). Clips run on silently for `frames`, as if heard,
    /// rather than playing late. Real-time: no allocation.
    pub fn discard(&mut self, frames: usize) {
        self.intake();
        bury_where(&mut self.clips, &mut self.graveyard, |c| {
            c.stop.as_ref().is_some_and(|s| s.load(Relaxed))
        });
        for c in &mut self.clips {
            c.pos = c.pos.saturating_add(frames);
        }
        bury_where(&mut self.clips, &mut self.graveyard, |c| {
            c.samples.finished(c.pos)
        });
        for p in self.peers.values_mut() {
            p.queue.clear();
            p.low = usize::MAX;
            p.adjust = 0;
            p.held = false;
            // one that never sent anything stays waiting; the rest refill before playing on
            p.rebuffering = !p.waiting;
            p.resuming = p.rebuffering;
            p.last = 0.0;
            p.fading_out = 0;
            p.fading_in = 0;
            p.filled.store(p.ring.slots(), Relaxed);
        }
        self.limiter.reset();
    }

    /// Fill interleaved `out` (`channels` per frame), one sample per peer per frame.
    pub fn mix_into(&mut self, out: &mut [f32], channels: usize, master: f32) {
        self.intake();
        // a stopped clip (the trimmer's pause, the same person's next sound) ends here
        bury_where(&mut self.clips, &mut self.graveyard, |c| {
            c.stop.as_ref().is_some_and(|s| s.load(Relaxed))
        });
        let frames = out.len() / channels.max(1);
        self.pulls[0] = self.pulls[0].max(frames);
        let refill = self.refill();
        let (mut underrun, mut adjusted, mut ran_dry) = (0u64, 0u64, false);
        let (fade_out, fade_in) = (self.fade_out, self.fade_in);
        for p in self.peers.values_mut() {
            if p.rebuffering && p.queue.len() >= refill {
                p.rebuffering = false;
                p.resuming = false;
                p.fading_out = 0;
                p.fading_in = self.fade_in; // back in from silence, not mid-waveform at once
            }
            if p.waiting && !p.queue.is_empty() {
                p.waiting = false;
            }
        }
        for frame in out.chunks_mut(channels.max(1)) {
            let mut acc = 0.0f32;
            for p in self.peers.values_mut() {
                if p.waiting {
                    continue;
                }
                if p.rebuffering {
                    underrun += u64::from(!p.resuming);
                    acc += p.fade_step(fade_out);
                    continue;
                }
                match p.next() {
                    Some((s, adj)) => {
                        let mut v = s as f32 / i16::MAX as f32;
                        if p.fading_in > 0 {
                            v *= 1.0 - p.fading_in as f32 / fade_in as f32;
                            p.fading_in -= 1;
                        }
                        p.last = v;
                        acc += v * p.gain;
                        adjusted += adj as u64;
                    }
                    None => {
                        // ran dry: refill before playing on (one gap, not a dribble of clicks),
                        // fading the last sample out rather than stepping to silence
                        underrun += 1;
                        p.rebuffering = true;
                        ran_dry |= p.settled;
                        p.fading_in = 0;
                        p.fading_out = fade_out;
                        acc += p.fade_step(fade_out);
                    }
                }
            }
            // A clip can end mid-pull: past its end it adds nothing (indexing would panic in
            // the audio callback, and then every callback after it).
            for c in &mut self.clips {
                if let Some(v) = c.samples.get(c.pos) {
                    acc += v * c.gain;
                    c.pos += 1;
                }
            }
            fill_front(frame, self.limiter.process(acc * master));
        }
        // Not dropped here: when the decode cache has evicted it (or it was a preview, never
        // cached), this is the sound's last clone, and freeing ~1 MB in the callback can glitch.
        bury_where(&mut self.clips, &mut self.graveyard, |c| {
            c.samples.finished(c.pos)
        });
        for p in self.peers.values_mut().filter(|p| !p.waiting) {
            p.low = p.low.min(p.queue.len()); // a source still waiting isn't drifting
        }
        self.pulled += frames;
        if self.pulled >= self.window {
            self.pulled = 0;
            self.pulls = [0, self.pulls[0]];
            if ran_dry {
                self.cushion.ran_dry(); // counted in the window it happened in
                ran_dry = false;
            }
            self.cushion.end_window();
            let target = self.cushion.target();
            for p in self.peers.values_mut() {
                p.judge(target, self.budget, self.deadband, self.cut_above);
            }
        }
        for p in self.peers.values() {
            p.filled.store(p.queue.len() + p.ring.slots(), Relaxed);
        }
        if ran_dry {
            self.cushion.ran_dry();
        }
        self.underrun.fetch_add(underrun, Relaxed);
        self.adjusted.fetch_add(adjusted, Relaxed);
    }
}

/// Drift steering: each window the queue's lowest fill is judged against the target, and the
/// difference is corrected one quiet sample at a time while it plays.
impl Peer {
    /// One sample of a dry peer's fade-out (gain applied): its last sample, linearly down to silence over `len`.
    fn fade_step(&mut self, len: u32) -> f32 {
        if self.fading_out == 0 {
            return 0.0;
        }
        self.fading_out -= 1;
        self.last * (self.fading_out as f32 / len as f32) * self.gain
    }

    /// End of a window: set this window's correction from how low the queue got (samples).
    fn judge(&mut self, target: usize, budget: usize, deadband: usize, cut_above: usize) {
        if self.low != usize::MAX && !self.rebuffering {
            self.settled = true;
            let over = self.low as i64 - target as i64;
            if over > cut_above as i64 {
                skip(&mut self.queue, over as usize);
                self.adjust = 0;
            } else if (0..=deadband as i64).contains(&over) {
                self.adjust = 0; // within a frame of the target: noise, not drift
            } else {
                self.adjust = over.clamp(-(budget as i64), budget as i64) as i32;
            }
        }
        self.low = usize::MAX;
    }

    /// The next sample to play, steering towards the target: while a correction is due, drop or
    /// repeat one quiet sample. `(sample, adjusted)`; `None` = ran dry.
    fn next(&mut self) -> Option<(i16, bool)> {
        let s = *self.queue.front()?;
        let quiet = s.unsigned_abs() < QUIET;
        if self.adjust < 0 && quiet && !self.held {
            self.adjust += 1;
            self.held = true; // play it again next time (once)
            return Some((s, true));
        }
        self.held = false;
        self.queue.pop_front();
        if self.adjust > 0 && quiet && !self.queue.is_empty() {
            self.adjust -= 1;
            self.queue.pop_front(); // and skip the one after it
            return Some((s, true));
        }
        Some((s, false))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use super::SourceKind::{Stream, Voice};

    /// A mixer with each of `ids` added as a voice source owned by itself (most tests need one).
    fn mixer_with(rate: u32, cap_ms: u32, ids: &[&str]) -> (MixerInput, Mixer) {
        let (input, m) = mixer(rate, cap_ms);
        for id in ids {
            input.add_source(input.generation(), id, id, Voice);
        }
        (input, m)
    }

    /// One person sending two tracks: their mic and the audio of a stream they share.
    fn alex_mic_and_game() -> (MixerInput, Mixer) {
        let (input, m) = mixer(48_000, 200);
        let g = input.generation();
        input.add_source(g, "TR_mic", "alex", Voice);
        input.add_source(g, "TR_game", "alex", Stream);
        (input, m)
    }

    /// Push and pull at the same rate, as a call does once running.
    fn steady(input: &MixerInput, m: &mut Mixer, ms: usize) {
        let mut out = vec![0.0; 480];
        for _ in 0..ms / 10 {
            input.push("a", &[100; 480]);
            m.mix_into(&mut out, 1, 1.0);
        }
    }

    const MS: usize = 48;

    #[test]
    fn the_cushion_grows_at_once_when_something_ran_dry() {
        let mut c = Cushion::new(48_000);
        assert_eq!(c.target(), TARGET_MS * MS);
        c.ran_dry();
        c.ran_dry(); // twice in one window still counts once
        c.end_window();
        assert_eq!(c.target(), (TARGET_MS + CUSHION_GROW_MS) * MS);
        for _ in 0..20 {
            c.ran_dry();
            c.end_window();
        }
        assert_eq!(c.target(), CUSHION_CEIL_MS * MS, "capped");
    }

    #[test]
    fn the_cushion_shrinks_slowly_to_its_floor_while_nothing_runs_dry() {
        let mut c = Cushion::new(48_000);
        for _ in 0..CUSHION_SHRINK_AFTER - 1 {
            c.end_window();
        }
        assert_eq!(c.target(), TARGET_MS * MS, "not before 30 s clean");
        c.end_window();
        assert_eq!(c.target(), (TARGET_MS - 1) * MS, "1 ms back");
        for _ in 0..CUSHION_SHRINK_AFTER * 100 {
            c.end_window();
        }
        assert_eq!(c.target(), CUSHION_FLOOR_MS * MS, "never below the floor");
    }

    #[test]
    fn running_dry_again_makes_the_next_shrink_wait_longer() {
        let mut c = Cushion::new(48_000);
        c.ran_dry();
        c.end_window(); // 15 ms, backoff 2
        let grown = c.target();
        for _ in 0..CUSHION_SHRINK_AFTER * 2 - 1 {
            c.end_window();
        }
        assert_eq!(c.target(), grown, "waits twice as long after an underrun");
        c.end_window();
        assert_eq!(c.target(), grown - MS);
    }

    /// The start-up fill (first pull before a cushion exists) is not a reason to grow.
    #[test]
    fn start_up_doesnt_grow_the_cushion() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        input.push("a", &[1; 240]);
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0); // runs dry at once
        steady(&input, &mut m, 1000);
        assert_eq!(m.cushion.target(), TARGET_MS * MS);
    }

    /// A machine whose receive timer fires in bursts (two 10 ms frames every 20 ms, as a 15.6 ms
    /// Windows timer can): the cushion grows until the bursts fit, then nothing runs dry.
    #[test]
    fn a_bursty_sender_grows_the_cushion_until_it_stops_running_dry() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        let mut out = vec![0.0; 480];
        let mut burst = |input: &MixerInput, m: &mut Mixer, secs: usize| {
            for k in 0..secs * 100 {
                if k % 2 == 0 {
                    input.push("a", &[1000; 960]);
                }
                m.mix_into(&mut out, 1, 1.0);
            }
        };
        // a cushion pushed down to the floor first (a long steady spell)
        m.cushion.target = CUSHION_FLOOR_MS * MS;
        steady(&input, &mut m, 1000);
        burst(&input, &mut m, 1);
        burst(&input, &mut m, 5);
        input.take_underrun_samples();
        burst(&input, &mut m, 20);
        assert_eq!(input.take_underrun_samples(), 0, "ran dry after adapting");
        assert!(m.cushion.target() <= 20 * MS, "grew only as far as needed");
    }

    #[test]
    fn a_standing_backlog_drains_to_the_target() {
        // e.g. the output was reopened while audio kept arriving: the queue sits at the cap
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        input.push("a", &[100; 9600]);
        steady(&input, &mut m, 2500);
        assert!(
            m.buffered("a") <= TARGET_MS * 48 + 480,
            "{} queued",
            m.buffered("a")
        );
    }

    #[test]
    fn trimming_a_backlog_does_not_click() {
        // a 437 Hz tone (not a whole number of cycles in the cut, so the cut lands out of phase):
        // neighbouring samples differ by at most ~600; a hard cut jumps up to ~20000
        let tone = |i: usize| {
            (10_000.0 * (i as f64 * 437.0 * std::f64::consts::TAU / 48_000.0).sin()) as i16
        };
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        let mut next = 0;
        let mut feed = |input: &MixerInput, n: usize| {
            let chunk: Vec<i16> = (next..next + n).map(tone).collect();
            next += n;
            input.push("a", &chunk);
        };
        feed(&input, 9600); // a 200 ms standing backlog
        let mut played = Vec::new();
        let mut out = vec![0.0; 480];
        for _ in 0..250 {
            feed(&input, 480);
            m.mix_into(&mut out, 1, 1.0);
            played.extend(out.iter().map(|v| (v * i16::MAX as f32) as i32));
        }
        assert!(m.buffered("a") < 9600, "the backlog was trimmed");
        let step = played
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .max()
            .unwrap();
        assert!(step < 1500, "a click: step of {step}");
    }

    /// The speakers asked for audio a peer didn't have (yet): heard as a gap or a click.
    #[test]
    fn underruns_are_counted_per_peer_sample_missed() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        input.push("a", &[1; 240]);
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert_eq!(input.take_underrun_samples(), 240);
        assert_eq!(input.take_underrun_samples(), 0, "restarts after a take");
    }

    /// A track is registered on subscribe, before its first frame: that wait isn't an underrun
    /// (on main the peer only appeared with its first push).
    #[test]
    fn a_source_waiting_for_its_first_frame_isnt_an_underrun() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert_eq!(input.take_underrun_samples(), 0);
        input.push("a", &[1000; 480]);
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|s| *s > 0.0), "plays once audio arrives");
        m.mix_into(&mut out, 1, 1.0);
        assert_eq!(input.take_underrun_samples(), 480, "ran dry after: counted");
    }

    #[test]
    fn a_queue_at_the_target_is_left_alone() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        input.push("a", &[100; 480]); // 10 ms: at the target, nothing to drop or repeat
        steady(&input, &mut m, 3000);
        assert_eq!(m.buffered("a"), 480);
    }

    #[test]
    fn gain_curve_anchors_and_monotonic() {
        assert_eq!(percent_to_gain(0), 0.0);
        assert!((percent_to_gain(100) - 1.0).abs() < 1e-6);
        assert!((percent_to_gain(200) - 3.981).abs() < 0.01);
        let mut prev = -1.0;
        for p in 0..=200 {
            let g = percent_to_gain(p);
            assert!(g > prev, "not increasing at {p}");
            prev = g;
        }
    }

    #[test]
    fn a_clip_plays_once_at_its_gain() {
        let (input, mut m) = mixer(48_000, 200);
        input.play_clip(vec![0.5; 480].into(), 0.5);
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|v| (v - 0.25).abs() < 1e-6));
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|v| *v == 0.0));
    }

    #[test]
    fn a_clip_records_its_start_delay() {
        let (input, mut m) = mixer(48_000, 200);
        assert_eq!(input.last_clip_start_us(), None, "nothing played yet");
        input.play_clip(vec![0.5; 480].into(), 1.0);
        std::thread::sleep(std::time::Duration::from_millis(5));
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        let us = input.last_clip_start_us().expect("measured");
        assert!((5_000..1_000_000).contains(&us), "{us} µs");
    }

    #[test]
    fn a_still_decoding_clip_waits_for_its_samples() {
        let (input, mut m) = mixer(48_000, 200);
        let pcm = Arc::new(crate::soundboard::pcm::Pcm::with_capacity(960));
        pcm.push(&[0.5; 480]);
        input.play_stream(pcm.clone(), 1.0);
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert!(
            out.iter().all(|v| (v - 0.5).abs() < 1e-6),
            "what's decoded plays"
        );
        m.mix_into(&mut out, 1, 1.0);
        assert!(
            out.iter().all(|v| *v == 0.0),
            "waiting: silence, nothing skipped"
        );
        pcm.push(&[0.25; 480]);
        pcm.finish();
        m.mix_into(&mut out, 1, 1.0);
        assert!(
            out.iter().all(|v| (v - 0.25).abs() < 1e-6),
            "picks up where it was"
        );
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|v| *v == 0.0));
        assert!(m.clips.is_empty(), "finished and done: dropped");
    }

    /// #123: the speakers never free a finished clip; the network side does, on its next reap.
    #[test]
    fn finished_clips_are_freed_off_the_audio_thread() {
        let (input, mut m) = mixer(48_000, 200);
        let samples: Arc<[f32]> = vec![0.5; 480].into();
        input.play_clip(samples.clone(), 1.0);
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert!(m.clips.is_empty(), "finished: out of the mix");
        assert_eq!(
            Arc::strong_count(&samples),
            2,
            "but still alive: the callback didn't free it"
        );
        assert_eq!(input.reap(), 1);
        assert_eq!(Arc::strong_count(&samples), 1, "freed by the reap");
    }

    /// The decode cache evicted the sound while it played: the mixer's clone is the last one,
    /// and it is still the reap that frees it.
    #[test]
    fn an_evicted_streaming_sound_is_freed_by_the_reap() {
        let (input, mut m) = mixer(48_000, 200);
        let pcm = Arc::new(crate::soundboard::pcm::Pcm::complete(&[0.5; 480]));
        let watch = Arc::downgrade(&pcm);
        input.play_stream(pcm, 1.0); // the cache's clone is gone: this was the last
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert!(watch.upgrade().is_some(), "not freed in the callback");
        input.reap();
        assert!(watch.upgrade().is_none());
    }

    #[test]
    fn stopped_cleared_and_refused_clips_are_freed_by_the_reap_too() {
        let (input, mut m) = mixer(48_000, 200);
        let samples: Arc<[f32]> = vec![0.5; 4800].into();
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        input.play_clip_stoppable(samples.clone(), 1.0, stop.clone());
        for _ in 0..MAX_CLIPS {
            input.play_clip(samples.clone(), 1.0); // one over the limit
        }
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        stop.store(true, std::sync::atomic::Ordering::SeqCst);
        m.mix_into(&mut out, 1, 1.0);
        // the refused one and the stopped one wait for the reap
        assert_eq!(Arc::strong_count(&samples), 1 + MAX_CLIPS + 1);
        input.reap();
        assert_eq!(Arc::strong_count(&samples), 1 + MAX_CLIPS - 1);
        input.clear(); // reaps what it can now (nothing: the callback hasn't seen the clear)
        m.mix_into(&mut out, 1, 1.0);
        assert_eq!(Arc::strong_count(&samples), 1 + MAX_CLIPS - 1);
        input.reap();
        assert_eq!(
            Arc::strong_count(&samples),
            1,
            "everything handed back and freed"
        );
    }

    #[test]
    fn a_full_graveyard_frees_in_the_callback_rather_than_leak_or_panic() {
        let (input, mut m) = mixer(48_000, 200);
        let samples: Arc<[f32]> = vec![0.5; 10].into();
        let mut out = vec![0.0; 480];
        // never reaped (push_clip reaps, so feed the commands directly)
        for _ in 0..GRAVEYARD + 10 {
            input.cmds.lock().unwrap().push(Cmd::Clip {
                samples: ClipSamples::Fixed(samples.clone()),
                gain: 1.0,
                queued: std::time::Instant::now(),
                stop: None,
            });
            m.mix_into(&mut out, 1, 1.0);
        }
        assert_eq!(Arc::strong_count(&samples), 1 + GRAVEYARD);
        assert_eq!(input.reap(), GRAVEYARD);
        assert_eq!(Arc::strong_count(&samples), 1);
    }

    /// A source's speaker-side state (its queue, ring and published fill), watched through the
    /// fill counter it shares with the network side: alive while anything holds the `Peer`.
    fn watch_peer(input: &MixerInput, id: &str) -> std::sync::Weak<AtomicUsize> {
        Arc::downgrade(&input.sources.lock().unwrap()[id].filled)
    }

    /// #284: someone leaving frees their queues on the network side's next reap, not in the
    /// callback (as #123 does for clips).
    #[test]
    fn a_removed_source_is_freed_off_the_audio_thread() {
        let (input, mut m) = mixer_with(48_000, 200, &["a", "b"]);
        input.push("a", &[100; 4800]);
        let (a, b) = (watch_peer(&input, "a"), watch_peer(&input, "b"));
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        input.remove_source(input.generation(), "a");
        input.remove_owner(input.generation(), "b");
        m.mix_into(&mut out, 1, 1.0);
        assert!(m.peers.is_empty(), "out of the mix");
        assert!(
            a.upgrade().is_some() && b.upgrade().is_some(),
            "but still alive: the callback didn't free them"
        );
        assert_eq!(input.reap(), 2);
        assert!(
            a.upgrade().is_none() && b.upgrade().is_none(),
            "freed by the reap"
        );
    }

    /// #284: a call ending (or a channel switch) hands every peer back with the clips.
    #[test]
    fn cleared_sources_are_freed_off_the_audio_thread() {
        let (input, mut m) = mixer_with(48_000, 200, &["a", "b", "c"]);
        let watched: Vec<_> = ["a", "b", "c"]
            .iter()
            .map(|id| watch_peer(&input, id))
            .collect();
        let samples: Arc<[f32]> = vec![0.5; 4800].into();
        input.play_clip(samples.clone(), 1.0);
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        input.clear();
        m.mix_into(&mut out, 1, 1.0);
        assert!(m.peers.is_empty() && m.clips.is_empty());
        assert!(
            watched.iter().all(|w| w.upgrade().is_some()),
            "not freed in the callback"
        );
        assert_eq!(Arc::strong_count(&samples), 2);
        assert_eq!(input.reap(), 4);
        assert!(watched.iter().all(|w| w.upgrade().is_none()));
        assert_eq!(Arc::strong_count(&samples), 1);
    }

    /// A source added again under the same id (before its removal was seen) replaces the old
    /// peer: that one goes back for the reap too.
    #[test]
    fn a_replaced_source_is_freed_off_the_audio_thread() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        let old = watch_peer(&input, "a");
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        input.add_source(input.generation(), "a", "a", Voice);
        m.mix_into(&mut out, 1, 1.0);
        assert!(old.upgrade().is_some(), "not freed in the callback");
        assert_eq!(input.reap(), 1);
        assert!(old.upgrade().is_none());
        assert_eq!(m.peers.len(), 1, "the new one plays on");
    }

    /// #284: with the graveyard full (never reaped), a removed peer is freed in the callback
    /// rather than leaked or the callback panicking.
    #[test]
    fn a_full_graveyard_frees_a_removed_source_in_the_callback() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        let a = watch_peer(&input, "a");
        let samples: Arc<[f32]> = vec![0.5; 10].into();
        let mut out = vec![0.0; 480];
        for _ in 0..GRAVEYARD {
            input.cmds.lock().unwrap().push(Cmd::Clip {
                samples: ClipSamples::Fixed(samples.clone()),
                gain: 1.0,
                queued: std::time::Instant::now(),
                stop: None,
            });
            m.mix_into(&mut out, 1, 1.0);
        }
        input.remove_source(input.generation(), "a");
        m.mix_into(&mut out, 1, 1.0);
        assert!(m.peers.is_empty());
        assert!(a.upgrade().is_none(), "freed in place: nowhere to send it");
        assert_eq!(input.reap(), GRAVEYARD);
        assert_eq!(Arc::strong_count(&samples), 1);
    }

    #[test]
    fn a_stopped_clip_goes_quiet() {
        let (input, mut m) = mixer(48_000, 200);
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        input.play_clip_stoppable(vec![0.5; 4800].into(), 1.0, stop.clone());
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|v| (v - 0.5).abs() < 1e-6));
        stop.store(true, std::sync::atomic::Ordering::SeqCst);
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|v| *v == 0.0), "stopped on the next pull");
    }

    /// #214: a soundboard sound still decoding can be cut off too (a person's next play does).
    #[test]
    fn a_stopped_streaming_clip_goes_quiet() {
        let (input, mut m) = mixer(48_000, 200);
        let pcm = Arc::new(crate::soundboard::pcm::Pcm::with_capacity(4800));
        pcm.push(&[0.5; 4800]);
        pcm.finish();
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        input.play_stream_stoppable(pcm, 1.0, stop.clone());
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|v| (v - 0.5).abs() < 1e-6));
        stop.store(true, std::sync::atomic::Ordering::SeqCst);
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|v| *v == 0.0), "stopped on the next pull");
    }

    #[test]
    fn a_clip_shorter_than_the_pull_plays_then_silence() {
        let (input, mut m) = mixer(48_000, 200);
        input.play_clip(vec![0.5; 10].into(), 1.0);
        let mut out = vec![1.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert!(out[..10].iter().all(|v| (v - 0.5).abs() < 1e-6));
        assert!(out[10..].iter().all(|v| *v == 0.0));
    }

    #[test]
    fn a_clip_ending_mid_pull_finishes_on_the_next_pull() {
        let (input, mut m) = mixer(48_000, 200);
        input.play_clip(vec![0.5; 700].into(), 1.0);
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|v| (v - 0.5).abs() < 1e-6));
        m.mix_into(&mut out, 1, 1.0);
        assert!(out[..220].iter().all(|v| (v - 0.5).abs() < 1e-6));
        assert!(out[220..].iter().all(|v| *v == 0.0));
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|v| *v == 0.0));
    }

    #[test]
    fn an_empty_clip_is_refused_and_does_not_panic() {
        let (input, mut m) = mixer(48_000, 200);
        input.play_clip(Vec::<f32>::new().into(), 1.0);
        assert!(input.cmds.lock().unwrap().is_empty(), "never sent");
        let mut out = vec![1.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|v| *v == 0.0));
    }

    #[test]
    fn an_empty_clip_that_reaches_the_callback_does_not_panic() {
        // belt and braces: the callback itself never reads past a clip's end
        let (input, mut m) = mixer(48_000, 200);
        input.cmds.lock().unwrap().push(Cmd::Clip {
            samples: Vec::<f32>::new().into(),
            gain: 1.0,
            queued: std::time::Instant::now(),
            stop: None,
        });
        let mut out = vec![1.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|v| *v == 0.0));
    }

    #[test]
    fn overlapping_clips_add() {
        let (input, mut m) = mixer(48_000, 200);
        input.play_clip(vec![0.3; 10].into(), 1.0);
        input.play_clip(vec![0.4; 10].into(), 1.0);
        let mut out = vec![0.0; 10];
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|v| (v - 0.7).abs() < 1e-6));
        input.play_clip(vec![0.9; 10].into(), 1.0);
        input.play_clip(vec![0.9; 10].into(), 1.0);
        m.mix_into(&mut out, 1, 1.0);
        // 1.8 is turned down to the master limiter's ceiling (#589)
        let ceiling = crate::voice::limiter::CEILING;
        assert!(
            out.iter().all(|v| *v > 0.5 && *v <= ceiling),
            "limited: {out:?}"
        );
    }

    #[test]
    fn deafened_master_silences_clips() {
        let (input, mut m) = mixer(48_000, 200);
        input.play_clip(vec![0.5; 480].into(), 1.0);
        let mut out = vec![1.0; 480];
        m.mix_into(&mut out, 1, 0.0);
        assert!(out.iter().all(|v| *v == 0.0));
    }

    #[test]
    fn clear_drops_playing_clips() {
        let (input, mut m) = mixer(48_000, 200);
        input.play_clip(vec![0.5; 480].into(), 1.0);
        let mut out = vec![0.0; 100];
        m.mix_into(&mut out, 1, 1.0);
        input.clear();
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|v| *v == 0.0));
    }

    #[test]
    fn clips_beyond_the_limit_are_refused() {
        let (input, mut m) = mixer(48_000, 200);
        for _ in 0..MAX_CLIPS + 5 {
            input.play_clip(vec![0.01; 10].into(), 1.0);
        }
        let mut out = vec![0.0; 1];
        m.mix_into(&mut out, 1, 1.0);
        assert!((out[0] - 0.01 * MAX_CLIPS as f32).abs() < 1e-5);
    }

    #[test]
    fn soft_limit_is_identity_below_knee_and_bounded() {
        for x in [-0.8f32, -0.5, 0.0, 0.3, 0.8] {
            assert_eq!(soft_limit(x), x);
        }
        let mut prev = -2.0;
        for i in -1000..=1000 {
            let x = i as f32 / 100.0;
            let y = soft_limit(x);
            assert!(y.abs() <= 1.0, "{x} -> {y}");
            assert!(y >= prev);
            prev = y;
        }
    }

    #[test]
    fn mixes_two_peers_with_per_peer_gain() {
        let (input, mut m) = mixer_with(48_000, 200, &["a", "b"]);
        input.push("a", &[8192; 4]); // 0.25
        input.push("b", &[8192; 4]);
        input.set_gain("b", Voice, 0.0);
        let mut out = [0.0f32; 8];
        m.mix_into(&mut out, 2, 1.0);
        for v in out {
            assert!((v - 0.25).abs() < 1e-3, "{v}");
        }
    }

    #[test]
    fn empty_peer_contributes_silence() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        input.push("a", &[16384; 2]);
        let mut out = [1.0f32; 400];
        m.mix_into(&mut out, 1, 1.0);
        assert!((out[0] - 0.5).abs() < 1e-3);
        // ran dry: fades out from its last sample (no step), then silence
        assert!(out[2] < 0.5 && out[2] > 0.49, "{}", out[2]);
        assert!(out[2..].windows(2).all(|w| w[1] <= w[0]));
        assert!(out[200..].iter().all(|v| *v == 0.0));
    }

    /// #589: the master bus is a real limiter now, not the tanh: many loud peers at the 200% slider still come
    /// out under its ceiling, and never past full scale.
    #[test]
    fn many_loud_peers_at_200_percent_stay_under_the_ceiling() {
        use crate::voice::limiter::CEILING;
        let ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
        let (input, mut m) = mixer_with(48_000, 200, &ids);
        for id in ids {
            input.set_gain(id, Voice, max_gain());
        }
        let mut out = vec![0.0f32; 480 * 2];
        let (mut t, mut loudest) = (0usize, 0.0f32);
        for _ in 0..100 {
            for (k, id) in ids.iter().enumerate() {
                let f = 90.0 + 37.0 * k as f32;
                let frame: Vec<i16> = (t..t + 480)
                    .map(|i| {
                        (0.9 * 32767.0 * (std::f32::consts::TAU * f * i as f32 / 48_000.0).sin())
                            as i16
                    })
                    .collect();
                input.push(id, &frame);
            }
            t += 480;
            m.mix_into(&mut out, 2, 1.0);
            for v in &out {
                assert!(v.abs() <= CEILING, "{v}");
                loudest = loudest.max(v.abs());
            }
        }
        assert!(
            loudest > 0.8 * CEILING,
            "turned down, not silenced: {loudest}"
        );
    }

    /// Finding 2: a peer running dry fades its last sample out (~2.5 ms) and fades back in (~3 ms) when it
    /// resumes, instead of stepping to silence and back mid-waveform (two clicks per underrun).
    #[test]
    fn running_dry_and_resuming_fade_instead_of_clicking() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        let tone = |from: usize, n: usize| -> Vec<i16> {
            (from..from + n)
                .map(|i| {
                    (0.8 * 32767.0 * (std::f32::consts::TAU * 100.0 * i as f32 / 48_000.0).sin())
                        as i16
                })
                .collect()
        };
        let mut played = Vec::new();
        let mut out = vec![0.0f32; 480];
        let mut t = 0;
        // start a little off a zero crossing, so the cut would land mid-waveform
        for _ in 0..10 {
            input.push("a", &tone(t, 480));
            t += 480;
            m.mix_into(&mut out, 1, 1.0);
            played.extend_from_slice(&out);
        }
        input.push("a", &tone(t, 130)); // a short frame: runs dry 130 samples into the next pull
        t += 130;
        for _ in 0..3 {
            m.mix_into(&mut out, 1, 1.0);
            played.extend_from_slice(&out);
        }
        assert!(input.take_underrun_samples() > 0, "ran dry");
        for _ in 0..10 {
            input.push("a", &tone(t, 480));
            t += 480;
            m.mix_into(&mut out, 1, 1.0);
            played.extend_from_slice(&out);
        }
        // the tone's own steepest step is 0.8 × 2π × 100 / 48000 ≈ 0.0105
        let worst = played
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0f32, f32::max);
        assert!(worst < 0.025, "a {worst} step: a click");
        assert!(
            played[played.len() - 480..].iter().any(|v| v.abs() > 0.7),
            "back at full level after the fade-in"
        );
    }

    #[test]
    fn an_oversized_push_keeps_its_newest_audio_bounded() {
        let (input, mut m) = mixer_with(1000, 10, &["a"]); // cap = 10 samples
        let samples: Vec<i16> = (0..25).collect();
        input.push("a", &samples);
        assert_eq!(m.buffered("a"), 10);
        let mut out = [0.0f32; 10];
        m.mix_into(&mut out, 1, 1.0);
        // the newest 10 are kept, faded in from what was cut: last = 0.1 x 14 + 0.9 x 24 = 23
        // (the crossfade truncates to i16: 23 in f32 can land a hair under, and play as 22)
        let last = (out[9] * i16::MAX as f32).round();
        assert!(last == 22.0 || last == 23.0, "{last}");
    }

    /// The known limit (see `push_in`): with the speakers stalled, the ring fills and keeps its
    /// OLDEST audio; later pushes are lost until the speakers pull again.
    #[test]
    fn a_full_ring_keeps_its_oldest_audio_until_the_speakers_pull() {
        let (input, mut m) = mixer_with(1000, 10, &["a"]); // cap 10, ring 20
        input.push("a", &(0..20).collect::<Vec<i16>>());
        input.push("a", &[1000; 10]); // the ring is full: lost
        let mut out = [0.0f32; 10];
        m.mix_into(&mut out, 1, 1.0);
        assert!(
            out.iter().all(|v| v * (i16::MAX as f32) < 20.5),
            "the later push played: {out:?}"
        );
    }

    #[test]
    fn remove_peer_drops_queue() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        input.push("a", &[1; 10]);
        input.remove_source(input.generation(), "a");
        assert_eq!(m.buffered("a"), 0);
    }

    /// Receive tasks and the speakers share no lock: pushes from another thread arrive.
    #[test]
    fn pushes_from_another_thread_reach_the_speakers() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        let input = std::sync::Arc::new(input);
        let i2 = input.clone();
        std::thread::spawn(move || i2.push("a", &[8192; 480]))
            .join()
            .unwrap();
        let mut out = vec![0.0f32; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert!((out[0] - 0.25).abs() < 1e-3);
        assert_eq!(input.max_buffered(), 0, "fill is published after each pull");
        assert_eq!(input.pushed_total(), 480);
    }

    /// The speakers never wait on the command list either: a network task holding it (a volume
    /// change, a join) only delays that change to a later pull; what is playing plays on.
    #[test]
    fn a_held_command_list_does_not_stop_playback() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        m.buffered("a"); // the add is taken in
        input.push("a", &[8192; 480]);
        let cmds = input.cmds.clone();
        let held = cmds.lock().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut out = vec![0.0f32; 480];
            m.mix_into(&mut out, 1, 1.0);
            let _ = tx.send(out);
        });
        let out = rx.recv_timeout(std::time::Duration::from_millis(500));
        drop(held);
        let out = out.expect("the speakers waited on the command list");
        assert!((out[0] - 0.25).abs() < 1e-3, "{}", out[0]);
    }

    #[test]
    fn clear_forgets_the_last_rooms_peers() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        input.push("a", &[100; 960]);
        input.clear();
        assert_eq!(m.buffered("a"), 0);
    }

    /// A receive task of the last room still mid-push when a switch clears the mixer must not
    /// bring its peer back: one nobody feeds would count underrun for the rest of the call.
    #[test]
    fn a_push_from_before_a_clear_is_ignored() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        let old = input.generation();
        input.push_in(old, "a", &[100; 480]);
        input.clear();
        input.push_in(old, "a", &[100; 480]); // in flight across the clear
        assert!(
            input.take_peer_levels().is_empty(),
            "the old room's peer is back"
        );
        let mut out = vec![0.0f32; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert_eq!(input.take_underrun_samples(), 0);
        input.add_source(input.generation(), "b", "b", Voice); // the new room's
        input.push_in(input.generation(), "b", &[100; 480]);
        assert_eq!(m.buffered("b"), 480);
    }

    #[test]
    fn per_peer_levels_reflect_pushed_audio() {
        let (input, _speakers) = mixer_with(48_000, 200, &["loud", "quiet"]);
        input.push("loud", &[16384; 480]);
        input.push("quiet", &[0; 480]);
        let mut levels = input.take_peer_levels();
        levels.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(levels[0].0, "loud");
        assert!((levels[0].1 - 0.5).abs() < 0.01);
        assert_eq!(levels[1].1, 0.0);
        assert!(
            input.take_peer_levels().iter().all(|(_, v)| *v == 0.0),
            "reset after take"
        );
    }

    /// The ring tick reads levels ~14 times a second all call long: a steady room refills the same
    /// buffer, entries and all, and drops whoever left (#651).
    #[test]
    fn peer_levels_refill_a_reused_buffer_without_reallocating() {
        let (input, _m) = alex_mic_and_game();
        input.add_source(input.generation(), "TR_sam", "sam", Voice);
        input.add_source(input.generation(), "TR_mic2", "alex", Voice);
        input.push("TR_mic", &[16384; 480]);
        input.push("TR_mic2", &[0; 480]);
        let mut levels = Vec::new();
        input.take_peer_levels_into(&mut levels);
        levels.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(
            levels.len(),
            2,
            "voice only, one entry per person: {levels:?}"
        );
        assert!((levels[0].1 - 0.5).abs() < 0.01, "the louder track wins");
        let (buf, names) = (
            levels.as_ptr(),
            levels.iter().map(|l| l.0.as_ptr()).collect::<Vec<_>>(),
        );
        input.push("TR_sam", &[16384; 480]);
        input.take_peer_levels_into(&mut levels);
        assert_eq!(levels.as_ptr(), buf);
        assert_eq!(
            levels.iter().map(|l| l.0.as_ptr()).collect::<Vec<_>>(),
            names
        );
        assert!(levels.iter().any(|(p, l)| p == "sam" && *l > 0.1));
        assert!(
            levels.iter().any(|(p, l)| p == "alex" && *l == 0.0),
            "reset after take"
        );
        input.remove_owner(input.generation(), "alex");
        input.take_peer_levels_into(&mut levels);
        assert_eq!(
            levels.iter().map(|l| l.0.as_str()).collect::<Vec<_>>(),
            ["sam"]
        );
    }

    #[test]
    fn two_tracks_from_one_person_both_play() {
        let (input, mut m) = alex_mic_and_game();
        input.push("TR_mic", &[8192; 4]); // 0.25
        input.push("TR_game", &[8192; 4]); // 0.25
        let mut out = [0.0f32; 4];
        m.mix_into(&mut out, 1, 1.0);
        for v in out {
            assert!((v - 0.5).abs() < 1e-3, "both sources mixed: {v}");
        }
    }

    #[test]
    fn removing_one_track_keeps_the_other() {
        let (input, mut m) = alex_mic_and_game();
        input.remove_source(input.generation(), "TR_game");
        input.push("TR_mic", &[8192; 4]);
        input.push("TR_game", &[8192; 4]); // gone: ignored
        let mut out = [0.0f32; 4];
        m.mix_into(&mut out, 1, 1.0);
        assert!((out[0] - 0.25).abs() < 1e-3, "{}", out[0]);
        assert_eq!(
            input.pushed_total(),
            4,
            "the removed track's push isn't counted"
        );
        assert_eq!(m.buffered("TR_game"), 0);
    }

    #[test]
    fn remove_owner_drops_all_their_sources() {
        let (input, mut m) = alex_mic_and_game();
        input.add_source(input.generation(), "TR_sam", "sam", Voice);
        for s in ["TR_mic", "TR_game", "TR_sam"] {
            input.push(s, &[1; 10]);
        }
        input.remove_owner(input.generation(), "alex");
        assert_eq!(m.buffered("TR_mic"), 0);
        assert_eq!(m.buffered("TR_game"), 0);
        assert_eq!(m.buffered("TR_sam"), 10);
        assert_eq!(input.take_peer_levels().len(), 1, "only sam is left");
    }

    #[test]
    fn voice_volume_does_not_touch_stream_audio() {
        let (input, mut m) = alex_mic_and_game();
        input.set_gain("alex", Voice, 0.0);
        input.push("TR_mic", &[8192; 4]);
        input.push("TR_game", &[8192; 4]);
        let mut out = [0.0f32; 4];
        m.mix_into(&mut out, 1, 1.0);
        assert!(
            (out[0] - 0.25).abs() < 1e-3,
            "only the stream plays: {}",
            out[0]
        );
    }

    #[test]
    fn gain_set_before_the_source_arrives_applies() {
        // the volume slider is restored before the person's track is subscribed
        let (input, mut m) = mixer(48_000, 200);
        input.set_gain("alex", Voice, 0.5);
        input.add_source(input.generation(), "TR_mic", "alex", Voice);
        input.push("TR_mic", &[16384; 2]); // 0.5
        let mut out = [0.0f32; 2];
        m.mix_into(&mut out, 1, 1.0);
        assert!((out[0] - 0.25).abs() < 1e-3, "{}", out[0]);
    }

    #[test]
    fn a_volume_survives_a_clear() {
        // a channel switch clears the room's people, not the person's volume
        let (input, mut m) = mixer(48_000, 200);
        input.set_gain("alex", Voice, 0.5);
        input.clear();
        input.add_source(input.generation(), "TR_mic", "alex", Voice);
        input.push("TR_mic", &[16384; 2]);
        let mut out = [0.0f32; 2];
        m.mix_into(&mut out, 1, 1.0);
        assert!((out[0] - 0.25).abs() < 1e-3, "{}", out[0]);
    }

    #[test]
    fn combined_gain_multiplies_and_caps() {
        assert_eq!(combined_gain(&[100, 50]), percent_to_gain(50));
        assert_eq!(combined_gain(&[0, 200]), 0.0);
        assert_eq!(
            combined_gain(&[200, 200]),
            max_gain(),
            "200 % x 200 % is capped"
        );
        assert_eq!(combined_gain(&[]), 1.0);
    }

    #[test]
    fn kind_gain_multiplies_each_persons_gain() {
        let (input, mut m) = alex_mic_and_game();
        input.set_gain("alex", Voice, 0.5);
        input.set_kind_gain(Voice, 0.5);
        assert_eq!(input.effective_gain("TR_mic"), Some(0.25));
        assert_eq!(
            input.effective_gain("TR_game"),
            Some(1.0),
            "streams untouched"
        );
        input.push("TR_mic", &[16384; 2]); // 0.5
        let mut out = [0.0f32; 2];
        m.mix_into(&mut out, 1, 1.0);
        assert!((out[0] - 0.125).abs() < 1e-3, "{}", out[0]);
    }

    #[test]
    fn stream_kind_gain_leaves_voices_alone() {
        let (input, _m) = alex_mic_and_game();
        input.set_kind_gain(Stream, 0.0);
        assert_eq!(input.effective_gain("TR_game"), Some(0.0));
        assert_eq!(input.effective_gain("TR_mic"), Some(1.0));
    }

    #[test]
    fn kind_gain_set_early_applies_and_survives_a_clear() {
        let (input, mut m) = mixer(48_000, 200);
        input.set_kind_gain(Voice, 0.5);
        input.clear();
        input.add_source(input.generation(), "TR_mic", "alex", Voice);
        assert_eq!(input.effective_gain("TR_mic"), Some(0.5));
        input.push("TR_mic", &[16384; 2]);
        let mut out = [0.0f32; 2];
        m.mix_into(&mut out, 1, 1.0);
        assert!((out[0] - 0.25).abs() < 1e-3, "{}", out[0]);
    }

    #[test]
    fn effective_gain_is_capped() {
        let (input, _m) = alex_mic_and_game();
        input.set_gain("alex", Voice, percent_to_gain(200));
        input.set_kind_gain(Voice, percent_to_gain(200));
        assert_eq!(input.effective_gain("TR_mic"), Some(max_gain()));
    }

    #[test]
    fn speaking_meter_ignores_the_kind_gain() {
        // "Voices 0 %" mutes everyone for you, but the rings still show who's talking
        let (input, _m) = mixer_with(48_000, 200, &["alex"]);
        input.set_kind_gain(Voice, 0.0);
        input.push("alex", &[16384; 480]);
        let levels = input.take_peer_levels();
        assert!(
            levels.iter().any(|(p, l)| p == "alex" && *l > 0.1),
            "{levels:?}"
        );
    }

    #[test]
    fn source_count_follows_adds_and_removes() {
        let (input, _m) = alex_mic_and_game();
        assert_eq!(input.source_count(), 2);
        input.remove_source(input.generation(), "TR_game");
        assert_eq!(input.source_count(), 1);
        input.clear();
        assert_eq!(input.source_count(), 0);
    }

    #[test]
    fn stream_audio_never_lights_the_speaking_ring() {
        let (input, _m) = alex_mic_and_game();
        input.add_source(input.generation(), "TR_sam_game", "sam", Stream);
        input.push("TR_mic", &[0; 480]);
        input.push("TR_game", &[16384; 480]);
        input.push("TR_sam_game", &[16384; 480]);
        assert_eq!(
            input.take_peer_levels(),
            vec![("alex".to_string(), 0.0)],
            "voice owners only, voice level only"
        );
    }

    #[test]
    fn re_adding_a_source_starts_it_empty() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        input.push("a", &[1; 10]);
        input.add_source(input.generation(), "a", "a", Voice);
        assert_eq!(m.buffered("a"), 0);
    }

    /// A late frame from a receive task aborted mid-push (or a source never added) must not
    /// become a peer nobody feeds: it would count underrun for the rest of the call.
    #[test]
    fn a_push_for_an_unknown_source_is_ignored() {
        let (input, mut m) = mixer(48_000, 200);
        input.push("TR_gone", &[100; 480]);
        let mut out = vec![0.0f32; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert_eq!(input.pushed_total(), 0);
        assert_eq!(input.take_underrun_samples(), 0);
        assert!(input.take_peer_levels().is_empty());
    }

    /// The last room's events task, still mid-handler when a switch clears the mixer.
    #[test]
    fn a_source_added_for_the_last_room_is_ignored() {
        let (input, mut m) = mixer(48_000, 200);
        let old = input.generation();
        input.clear();
        input.add_source(old, "TR_mic", "alex", Voice);
        input.push_in(old, "TR_mic", &[100; 480]);
        let mut out = vec![0.0f32; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert_eq!(
            input.take_underrun_samples(),
            0,
            "a source nobody feeds was added"
        );
        assert!(input.take_peer_levels().is_empty());
        assert_eq!(m.buffered("TR_mic"), 0);
    }

    /// The same person in both rooms of a switch: the old room's "left" isn't about the new one.
    #[test]
    fn a_remove_for_the_last_room_leaves_the_new_one_alone() {
        let (input, mut m) = mixer(48_000, 200);
        let old = input.generation();
        input.clear();
        input.add_source(input.generation(), "TR_mic2", "alex", Voice);
        input.push("TR_mic2", &[1; 10]);
        input.remove_owner(old, "alex");
        input.remove_source(old, "TR_mic2");
        assert_eq!(m.buffered("TR_mic2"), 10);
    }

    use std::f64::consts::TAU;

    fn tone(i: usize) -> i16 {
        (10_000.0 * (i as f64 * 437.0 * TAU / 48_000.0).sin()) as i16
    }

    /// One sender, one speaker: per 10 ms pulled, the sender delivers 480 × (1 + ppm/10⁶) samples
    /// (fraction carried). Returns what played, as i16-scaled values.
    fn drifting(
        input: &MixerInput,
        m: &mut Mixer,
        secs: usize,
        ppm: f64,
        next: &mut usize,
    ) -> Vec<i32> {
        let (mut owed, mut out, mut played) = (0.0f64, vec![0.0f32; 480], Vec::new());
        for _ in 0..secs * 100 {
            owed += 480.0 * (1.0 + ppm / 1e6);
            let n = owed as usize;
            owed -= n as f64;
            let chunk: Vec<i16> = (*next..*next + n).map(tone).collect();
            *next += n;
            input.push("a", &chunk);
            m.mix_into(&mut out, 1, 1.0);
            played.extend(out.iter().map(|v| (v * i16::MAX as f32) as i32));
        }
        played
    }

    fn max_step(p: &[i32]) -> i32 {
        p.windows(2).map(|w| (w[1] - w[0]).abs()).max().unwrap_or(0)
    }

    /// The sender's clock runs fast (10× a bad real-world drift, so a minute shows it): the
    /// queue must stay near the target, eased down without clicks, never trimmed in big cuts.
    #[test]
    fn a_fast_sender_is_held_near_the_target() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        let mut next = 0;
        let played = drifting(&input, &mut m, 60, 1000.0, &mut next);
        assert!(
            m.buffered("a") <= (TARGET_MS + 12) * 48,
            "queue grew to {} samples",
            m.buffered("a")
        );
        assert_eq!(input.take_underrun_samples(), 0);
        assert!(
            max_step(&played) < 1500,
            "a click: step of {}",
            max_step(&played)
        );
        assert!(
            input.take_adjusted_samples() > 0,
            "drift was corrected sample by sample"
        );
    }

    /// The sender's clock runs slow: once settled, the speakers must never run dry (today they
    /// do, a few samples at a time, forever).
    #[test]
    fn a_slow_sender_never_underruns_once_settled() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        let mut next = 0;
        drifting(&input, &mut m, 10, -1000.0, &mut next);
        input.take_underrun_samples();
        let played = drifting(&input, &mut m, 50, -1000.0, &mut next);
        assert_eq!(input.take_underrun_samples(), 0, "ran dry while settled");
        assert!(
            max_step(&played) < 1500,
            "a click: step of {}",
            max_step(&played)
        );
    }

    /// After running dry (the sender stalled), playback resumes with a cushion, not at zero
    /// margin where the next late frame is another gap.
    #[test]
    fn after_an_underrun_playback_resumes_with_a_cushion() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        let mut next = 0;
        drifting(&input, &mut m, 1, 0.0, &mut next);
        let mut out = vec![0.0f32; 480];
        for _ in 0..5 {
            m.mix_into(&mut out, 1, 1.0); // 50 ms with nothing arriving
        }
        assert!(input.take_underrun_samples() > 0);
        drifting(&input, &mut m, 1, 0.0, &mut next);
        assert!(
            m.buffered("a") >= TARGET_MS * 48,
            "resumed with {} samples of margin",
            m.buffered("a")
        );
    }

    /// A queue a little over the target (start-up) is eased down, not cut.
    #[test]
    fn a_small_excess_is_eased_out_without_a_cut() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        let pre: Vec<i16> = (0..48 * 45).map(tone).collect(); // 45 ms
        input.push("a", &pre);
        let mut next = pre.len();
        let played = drifting(&input, &mut m, 3, 0.0, &mut next);
        let left = m.buffered("a");
        assert!(left < 48 * 45 && left > TARGET_MS * 48, "{left} queued");
        assert!(
            max_step(&played) < 1500,
            "a click: step of {}",
            max_step(&played)
        );
    }

    /// Big device callbacks (Linux ALSA hands out 2048 frames at a time, ~43 ms): the first pull
    /// runs dry once, the refill then holds, and it never runs dry again (no adaptive target
    /// needed). The sender's frames and the speakers' pulls interleave in real time here.
    #[test]
    fn big_device_callbacks_underrun_once_then_hold() {
        for ppm in [-100.0, 0.0, 100.0] {
            let (input, mut m) = mixer_with(48_000, 200, &["a"]);
            let mut out = vec![0.0f32; 2048];
            let (mut next_push, mut next_pull) = (0.0f64, 0);
            let mut i = 0;
            for t in 0..48_000 * 30 {
                while next_push <= t as f64 {
                    let chunk: Vec<i16> = (i..i + 480).map(tone).collect();
                    i += 480;
                    input.push("a", &chunk);
                    next_push += 480.0 * (1.0 + ppm / 1e6);
                }
                if t == next_pull {
                    m.mix_into(&mut out, 1, 1.0);
                    next_pull += out.len();
                }
                if t == 48_000 {
                    assert!(input.take_underrun_samples() > 0, "the first pull ran dry");
                }
            }
            assert_eq!(
                input.take_underrun_samples(),
                0,
                "ran dry again at {ppm} ppm"
            );
            assert!(m.buffered("a") <= 4096, "{} queued", m.buffered("a"));
        }
    }

    /// A sender stall with big device callbacks (2048 frames): the refill must cover a whole
    /// pull, or the first pull after it runs dry again mid-way (two gaps for one stall).
    #[test]
    fn a_stall_with_big_callbacks_is_one_gap() {
        for pull in [1024, 2048] {
            let (input, mut m) = mixer_with(48_000, 200, &["a"]);
            let mut out = vec![0.0f32; pull];
            let (mut next_push, mut next_pull) = (0, 0);
            let stall = 48_000 * 5..48_000 * 5 + 4_800; // 100 ms with nothing arriving
            let mut played = Vec::new();
            for t in 0..48_000 * 8 {
                while next_push <= t {
                    if !stall.contains(&next_push) {
                        input.push("a", &[8192; 480]);
                    }
                    next_push += 480;
                }
                if t == next_pull {
                    m.mix_into(&mut out, 1, 1.0);
                    next_pull += out.len();
                    if t >= stall.start - 48_000 {
                        played.extend_from_slice(&out);
                    }
                }
            }
            // gaps = runs of silence in a constant signal
            let gaps = played
                .windows(2)
                .filter(|w| w[0] != 0.0 && w[1] == 0.0)
                .count();
            assert_eq!(gaps, 1, "{pull}-frame pulls: {gaps} gaps for one stall");
        }
    }

    /// Big callbacks beat against the sender's 10 ms frames, so each window's lowest fill swings
    /// by up to a frame with no drift at all: that's noise, not a reason to drop and repeat.
    #[test]
    fn big_callbacks_without_drift_are_barely_adjusted() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        let mut out = vec![0.0f32; 2048];
        let (mut next_push, mut next_pull, mut i) = (0, 0, 0);
        for t in 0..48_000 * 40 {
            while next_push <= t {
                let chunk: Vec<i16> = (i..i + 480).map(tone).collect();
                i += 480;
                input.push("a", &chunk);
                next_push += 480;
            }
            if t == next_pull {
                m.mix_into(&mut out, 1, 1.0);
                next_pull += out.len();
            }
            if t == 48_000 * 5 {
                input.take_adjusted_samples(); // start-up settled
                input.take_underrun_samples();
            }
        }
        let per_window = input.take_adjusted_samples() / (35 * 4);
        assert!(per_window < 10, "{per_window} adjusted per window");
        assert_eq!(input.take_underrun_samples(), 0, "ran dry after start-up");
    }

    fn stale_clip() -> Cmd {
        Cmd::Clip {
            samples: vec![0.5f32; 480].into(),
            gain: 1.0,
            queued: std::time::Instant::now() - CLIP_STALE - std::time::Duration::from_millis(10),
            stop: None,
        }
    }

    /// Review 4: a sound that waited over a second for the speakers (none open) isn't played when they come back.
    #[test]
    fn a_clip_that_waited_too_long_for_the_speakers_is_dropped() {
        let (input, mut m) = mixer(48_000, 200);
        input.cmds.lock().unwrap().push(stale_clip());
        input.play_clip(vec![0.25; 480].into(), 1.0);
        let mut out = vec![0.0; 1];
        m.mix_into(&mut out, 1, 1.0);
        assert!(
            (out[0] - 0.25).abs() < 1e-6,
            "only the fresh one plays: {}",
            out[0]
        );
        assert_eq!(input.reap(), 1, "the stale one went back to be freed");
    }

    /// Review 4: with no speakers open the command list doesn't grow for the whole call.
    #[test]
    fn commands_stay_bounded_while_no_speakers_pull() {
        let (input, _m) = mixer(48_000, 200);
        let g = input.generation();
        for i in 0..500 {
            input.add_source(g, "a", "alex", Voice);
            input.set_gain("alex", Voice, (i % 100) as f32 / 100.0);
            input.remove_source(g, "a");
            input.play_clip(vec![0.1; 10].into(), 1.0);
        }
        let n = input.cmds.lock().unwrap().len();
        assert!(n <= COMPACT_AT + MAX_CLIPS + 4, "{n} commands queued");
    }

    #[test]
    fn compact_keeps_what_still_matters_in_order() {
        let (input, _m) = mixer(48_000, 200);
        let g = input.generation();
        input.add_source(g, "old", "kim", Voice);
        input.clear();
        let g = input.generation();
        input.add_source(g, "a", "alex", Voice);
        input.set_gain("alex", Voice, 0.5);
        input.set_gain("alex", Voice, 0.7);
        input.add_source(g, "b", "sam", Voice);
        input.remove_source(g, "b");
        input.cmds.lock().unwrap().push(stale_clip());
        input.play_clip(vec![0.1; 10].into(), 1.0);
        let mut cmds = std::mem::take(&mut *input.cmds.lock().unwrap());
        compact(&mut cmds);
        let kinds: Vec<String> = cmds
            .iter()
            .map(|c| match c {
                Cmd::Clear => "clear".into(),
                Cmd::Add { id, .. } => format!("add {id}"),
                Cmd::Gain { id, gain } => format!("gain {id} {gain}"),
                Cmd::Remove { id } => format!("remove {id}"),
                Cmd::Clip { .. } => "clip".into(),
            })
            .collect();
        assert_eq!(kinds, ["clear", "add a", "gain a 0.7", "remove b", "clip"]);
    }

    /// Review 5: the peer's working queue comes with the `Add`, sized on the network side.
    #[test]
    fn a_new_source_brings_its_queue_with_it() {
        let (input, _m) = mixer(48_000, 200);
        input.add_source(input.generation(), "a", "alex", Voice);
        let cmds = input.cmds.lock().unwrap();
        match &cmds[0] {
            Cmd::Add { queue, .. } => assert!(queue.capacity() >= 3 * input.cap),
            _ => panic!("expected an Add"),
        }
    }

    /// Review 7: on a surround layout voice goes to the front pair only.
    #[test]
    fn surround_output_gets_voice_on_the_front_pair_only() {
        let (_input, mut m) = mixer(48_000, 200);
        m.clips.push(Clip {
            samples: vec![0.5f32; 4].into(),
            pos: 0,
            gain: 1.0,
            stop: None,
        });
        let mut out = vec![9.0f32; 12]; // two 5.1 frames
        m.mix_into(&mut out, 6, 1.0);
        let v = 0.5; // under the master limiter's ceiling: untouched
        assert_eq!(&out[..6], &[v, v, 0.0, 0.0, 0.0, 0.0]);
        assert_eq!(&out[6..], &[v, v, 0.0, 0.0, 0.0, 0.0]);
        let mut stereo = [0.0f32; 2];
        fill_front(&mut stereo, 0.3);
        assert_eq!(stereo, [0.3, 0.3]);
        let mut mono = [0.0f32; 1];
        fill_front(&mut mono, 0.3);
        assert_eq!(mono, [0.3]);
    }

    /// Deafened (#705): nothing queued survives, and undeafening plays only new audio, after a
    /// silent refill and faded in from silence (no stale words, no click).
    #[test]
    fn deafened_audio_is_dropped_and_undeafening_fades_in_new_audio() {
        let (input, mut m) = mixer_with(48_000, 200, &["a"]);
        steady(&input, &mut m, 300);
        input.take_underrun_samples(); // start-up's own
        // deafened: what arrives is dropped every callback
        for _ in 0..10 {
            input.push("a", &[3000; 480]);
            m.discard(480);
        }
        assert_eq!(m.buffered("a"), 0, "nothing stale kept");
        let (old, new) = (3000.0 / i16::MAX as f32, 2000.0 / i16::MAX as f32);
        let mut played = Vec::new();
        for _ in 0..40 {
            input.push("a", &[2000; 480]);
            let mut out = vec![0.0; 480];
            m.mix_into(&mut out, 1, 1.0);
            played.extend(out);
        }
        assert!(
            played.iter().all(|v| (v - old).abs() > 1e-3),
            "old audio played"
        );
        assert_eq!(played[0], 0.0, "refilling first, silent");
        let start = played.iter().position(|v| *v != 0.0).expect("never played");
        let ramp = &played[start..];
        assert!(ramp[0] < new / 2.0, "jumped straight in: {}", ramp[0]);
        assert!(
            ramp.windows(2)
                .take_while(|w| w[1] < new - 1e-4)
                .all(|w| w[1] >= w[0]),
            "the fade-in isn't smooth"
        );
        assert!((played.last().unwrap() - new).abs() < 1e-4);
        assert_eq!(
            input.take_underrun_samples(),
            0,
            "the refill after undeafening isn't a gap"
        );
    }

    /// A sound that started while deafened runs on silently and is over by its end, never
    /// played late on undeafen; a peer that never sent anything stays waiting (no underrun).
    #[test]
    fn deafened_clips_run_out_silently() {
        let (input, mut m) = mixer_with(48_000, 200, &["quiet"]);
        input.play_clip(vec![0.5; 960].into(), 1.0);
        m.discard(480);
        assert_eq!(m.clips.len(), 1, "half way");
        m.discard(480);
        assert!(m.clips.is_empty(), "over");
        let mut out = vec![0.0; 480];
        m.mix_into(&mut out, 1, 1.0);
        assert!(out.iter().all(|v| *v == 0.0));
        assert_eq!(input.take_underrun_samples(), 0);
    }
}
