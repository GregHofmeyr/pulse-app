//! Self-heal for a subscribed voice track that WebRTC stops handing frames to while the peer's
//! packets still arrive (#216, #217). Resubscribing (`netreact::Resubscribes`) is tried first;
//! when the track is still stalled `Timing::after` its first stall report, the call rejoins on a
//! freshly built WebRTC runtime (`LkRuntime::fresh`, a new peer-connection factory and audio
//! device), which is what an app restart did. At most once per `Timing::every` in an app run,
//! and never again in the run once a heal didn't help (the same peer stalled again), so it can
//! never loop. Pure decisions; the room loop and `VoiceManager::heal` carry them out.
//!
//! What counts as stalled: the receive task's own report (`rx::Flow::Stalled`, no frame for
//! `rx::STALL_AFTER`) for a voice track, timed only while we play out (deafened, tracks are paused
//! at the SFU on purpose, #744: nothing is counted then, and a deafen toggle starts every stall's
//! clock again), the track isn't muted, and its packets arrive at `MIN_PPS` or more (the peer is
//! talking).

use std::collections::HashMap;
use std::time::Duration;

use tokio::time::Instant;

/// Production: how long a track stays stalled (from its first report, through the resubscribes
/// at 0 s and 30 s) before the runtime is rebuilt for it.
pub const HEAL_AFTER: Duration = Duration::from_secs(45);
/// Production: at most one heal this often in an app run.
pub const HEAL_EVERY: Duration = Duration::from_secs(10 * 60);
/// The window a stalled track's packets are counted over.
pub const PROBE_WINDOW: Duration = Duration::from_secs(2);
/// The wait before a stalled track whose packets didn't qualify is counted again.
pub const PROBE_AGAIN: Duration = Duration::from_secs(5);
/// After a reconnect or a deafen toggle, the wait before stalled tracks are resubscribed again:
/// they are still resuming, and a resubscribe then only restarts them (#799).
pub const SETTLE: Duration = Duration::from_secs(5);
/// Packets per second that mean the peer is talking. Opus DTX sends ~2.5/s while someone is
/// silent, speech 50/s: a stall during silence isn't heard, so it waits until they talk.
pub const MIN_PPS: f64 = 10.0;

/// When to heal and how often (shorter in tests).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Timing {
    pub after: Duration,
    pub every: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Timing {
            after: HEAL_AFTER,
            every: HEAL_EVERY,
        }
    }
}

/// A track's receive counters (its `inbound-rtp` stats).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Counters {
    /// RTP packets received.
    pub packets: u64,
    /// Samples NetEq put out (`totalSamplesReceived`): moves only while WebRTC pulls the track.
    pub neteq_samples: u64,
}

/// What a heal is based on: packets in versus audio out over one window.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Evidence {
    pub packets_in: u64,
    pub pps: f64,
    /// Audio NetEq put out over the window, in ms (0: WebRTC isn't pulling the track).
    pub neteq_ms: f64,
    pub window: Duration,
}

/// 48 kHz stats: samples per ms.
const SAMPLES_PER_MS: f64 = 48.0;

/// The evidence for a heal from two looks `window` apart, if packets arrived at `MIN_PPS`.
pub fn evidence(before: Counters, after: Counters, window: Duration) -> Option<Evidence> {
    let secs = window.as_secs_f64();
    if secs <= 0.0 {
        return None;
    }
    let packets_in = after.packets.saturating_sub(before.packets);
    let pps = packets_in as f64 / secs;
    (pps >= MIN_PPS).then(|| Evidence {
        packets_in,
        pps,
        neteq_ms: after.neteq_samples.saturating_sub(before.neteq_samples) as f64 / SAMPLES_PER_MS,
        window,
    })
}

struct Stall<T> {
    peer: String,
    item: T,
    since: Instant,
    /// Not counted again before then.
    next_probe: Instant,
    probing: bool,
    /// Handed to the heal already: once per stall.
    reported: bool,
}

/// One call's stalled tracks (by track SID), as their receive tasks report them. A resubscribe
/// keeps a track's entry (and its start), so a stall is timed across resubscribes; a frame, the
/// track or peer going ends it; a deafen toggle starts its clock again. `T` is the track's
/// publication.
pub struct Stalls<T> {
    map: HashMap<String, Stall<T>>,
    /// No resubscribes before then: the tracks are resuming after a restart (#799).
    settle_until: Option<Instant>,
}

impl<T> Default for Stalls<T> {
    fn default() -> Self {
        Stalls {
            map: HashMap::new(),
            settle_until: None,
        }
    }
}

impl<T: Clone> Stalls<T> {
    /// `track` of `peer` reported a stall at `now` (again, after a resubscribe: it keeps its start).
    pub fn stalled(&mut self, track: &str, peer: &str, item: T, now: Instant) {
        match self.map.get_mut(track) {
            Some(s) => s.item = item, // a resubscribe's publication handle
            None => {
                self.map.insert(
                    track.to_owned(),
                    Stall {
                        peer: peer.to_owned(),
                        item,
                        since: now,
                        next_probe: now,
                        probing: false,
                        reported: false,
                    },
                );
            }
        }
    }

    /// A frame from `track`: its stall (if any) is over. How long it lasted, if it had one.
    pub fn flowing(&mut self, track: &str, now: Instant) -> Option<Duration> {
        self.map
            .remove(track)
            .map(|s| now.saturating_duration_since(s.since))
    }

    /// `track` was unsubscribed: nothing to heal.
    pub fn gone(&mut self, track: &str) {
        self.map.remove(track);
    }

    /// `peer` left: nothing of theirs to heal.
    pub fn peer_gone(&mut self, peer: &str) {
        self.map.retain(|_, s| s.peer != peer);
    }

    /// Deafened or undeafened at `now`: a paused track stalls on purpose, so every stall is timed
    /// afresh from here (one still stalled once resumed is healed `after` that). A receive task
    /// reports a stall once, so the entries are kept rather than dropped. They aren't resubscribed
    /// for [`SETTLE`] (#799).
    pub fn restart(&mut self, now: Instant) {
        self.settle_until = Some(now + SETTLE);
        for s in self.map.values_mut() {
            s.since = now;
            s.next_probe = now;
            s.probing = false;
            s.reported = false;
        }
    }

    /// The stalled tracks (SID, publication), for driving resubscribes while they stay stalled; none
    /// while they settle after a restart (#799).
    pub fn resubscribable(&self, now: Instant) -> Vec<(String, T)> {
        if self.settle_until.is_some_and(|t| now < t) {
            return Vec::new();
        }
        self.map
            .iter()
            .map(|(k, s)| (k.clone(), s.item.clone()))
            .collect()
    }

    /// Tracks stalled for `after` or more, not being counted or reported already: (SID, peer,
    /// publication, stalled for). Each is marked as being counted.
    pub fn due(&mut self, now: Instant, after: Duration) -> Vec<(String, String, T, Duration)> {
        let mut out = Vec::new();
        for (k, s) in &mut self.map {
            let stalled_for = now.saturating_duration_since(s.since);
            if !s.probing && !s.reported && stalled_for >= after && now >= s.next_probe {
                s.probing = true;
                out.push((k.clone(), s.peer.clone(), s.item.clone(), stalled_for));
            }
        }
        out
    }

    /// `track` was counted: `reported` if it went to the heal (no more counting for this stall),
    /// else it is counted again from `again` on. False if its stall ended meanwhile.
    pub fn counted(&mut self, track: &str, reported: bool, again: Instant) -> bool {
        let Some(s) = self.map.get_mut(track) else {
            return false;
        };
        s.probing = false;
        s.reported |= reported;
        s.next_probe = again;
        true
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }
}

/// What the room loop does with a stall that qualifies (`Healer::peek`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Peek {
    /// Ask for the heal (the heal's own `request` decides, and logs a heal that didn't help).
    Send,
    /// Rate limited: count it again then.
    RetryIn(Duration),
    /// This run heals no more.
    Stop,
}

/// Whether a heal may go ahead now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gate {
    Go,
    /// The last heal was `ago`: within `Timing::every`.
    RateLimited {
        ago: Duration,
    },
    /// The peer the last heal was for stalled again: it didn't help, and this run stops healing.
    DidntHelp,
    /// A heal didn't help earlier in this run.
    GaveUp,
}

struct Verifying {
    peer: String,
    at: Instant,
}

/// Heals in this app run: the rate limit, and whether the last one helped.
pub struct Healer {
    every: Duration,
    last: Option<Instant>,
    verifying: Option<Verifying>,
    given_up: bool,
}

impl Default for Healer {
    fn default() -> Self {
        Self::new(HEAL_EVERY)
    }
}

impl Healer {
    pub fn new(every: Duration) -> Self {
        Healer {
            every,
            last: None,
            verifying: None,
            given_up: false,
        }
    }

    /// `peer`'s track stalled with packets arriving: may it be healed now? A `Go` is recorded
    /// (the rate limit starts, and `peer` is watched for frames coming back).
    pub fn request(&mut self, peer: &str, now: Instant) -> Gate {
        if self.given_up {
            return Gate::GaveUp;
        }
        // waiting for frames from the peer of the last heal, within the rate limit's window
        if let Some(v) = self.verifying.take()
            && now.saturating_duration_since(v.at) < self.every
        {
            if v.peer == peer {
                self.given_up = true;
                return Gate::DidntHelp;
            }
            self.verifying = Some(v);
        }
        if let Some(last) = self.last {
            let ago = now.saturating_duration_since(last);
            if ago < self.every {
                return Gate::RateLimited { ago };
            }
        }
        self.last = Some(now);
        self.verifying = Some(Verifying {
            peer: peer.to_owned(),
            at: now,
        });
        Gate::Go
    }

    /// What `request` would answer for `peer` at `now`, without recording anything: a stall the
    /// rate limit holds back stays armed for when the window ends.
    pub fn peek(&self, peer: &str, now: Instant) -> Peek {
        if self.given_up {
            return Peek::Stop;
        }
        if self
            .verifying
            .as_ref()
            .is_some_and(|v| v.peer == peer && now.saturating_duration_since(v.at) < self.every)
        {
            return Peek::Send; // didn't help: `request` says so and gives up
        }
        match self.last {
            Some(last) if now.saturating_duration_since(last) < self.every => {
                Peek::RetryIn(self.every - now.saturating_duration_since(last))
            }
            _ => Peek::Send,
        }
    }

    /// The heal's rejoin didn't get a call back: nothing to verify, the rate limit stands.
    pub fn rejoin_failed(&mut self) {
        self.verifying = None;
    }

    /// A frame from `peer`: `Some(after)` the heal when it is the first since the heal that
    /// waited for them (it helped).
    pub fn frames_from(&mut self, peer: &str, now: Instant) -> Option<Duration> {
        if self.verifying.as_ref()?.peer != peer {
            return None;
        }
        let v = self.verifying.take()?;
        Some(now.saturating_duration_since(v.at))
    }

    /// Whether this run has stopped healing.
    pub fn given_up(&self) -> bool {
        self.given_up
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: Duration = PROBE_WINDOW;

    fn c(packets: u64, neteq_samples: u64) -> Counters {
        Counters {
            packets,
            neteq_samples,
        }
    }

    #[test]
    fn packets_in_with_no_audio_out_is_evidence() {
        let e = evidence(c(1_000, 0), c(1_100, 0), W).expect("evidence");
        assert_eq!(e.packets_in, 100);
        assert_eq!(e.pps, 50.0);
        assert_eq!(e.neteq_ms, 0.0);
        assert_eq!(e.window, W);
        let e = evidence(c(0, 48_000), c(100, 96_000), W).unwrap();
        assert_eq!(e.neteq_ms, 1000.0, "NetEq's output is part of the evidence");
    }

    /// DTX (a packet each 400 ms while silent) or nothing arriving: no heal.
    #[test]
    fn a_trickle_or_nothing_is_no_evidence() {
        assert_eq!(evidence(c(1_000, 0), c(1_005, 0), W), None);
        assert_eq!(evidence(c(1_000, 0), c(1_000, 0), W), None);
        assert_eq!(evidence(c(1_000, 0), c(1_100, 0), Duration::ZERO), None);
        // counters that went backwards (a new receiver) are no packets
        assert_eq!(evidence(c(1_000, 0), c(10, 0), W), None);
    }

    const AFTER: Duration = Duration::from_secs(45);

    #[test]
    fn a_stall_is_due_after_its_time_across_resubscribes() {
        let t0 = Instant::now();
        let mut s = Stalls::<u8>::default();
        s.stalled("TR_a", "sam", 1, t0);
        assert!(s.due(t0 + Duration::from_secs(10), AFTER).is_empty());
        // resubscribed, and its new receive task stalled too: same stall, same start
        s.stalled("TR_a", "sam", 2, t0 + Duration::from_secs(36));
        let due = s.due(t0 + AFTER, AFTER);
        assert_eq!(due, vec![("TR_a".into(), "sam".into(), 2, AFTER)]);
        // being counted: not due twice
        assert!(s.due(t0 + AFTER, AFTER).is_empty());
    }

    #[test]
    fn a_count_without_evidence_waits_then_counts_again() {
        let t0 = Instant::now();
        let mut s = Stalls::<u8>::default();
        s.stalled("TR_a", "sam", 1, t0);
        assert_eq!(s.due(t0 + AFTER, AFTER).len(), 1);
        let t1 = t0 + AFTER + W;
        assert!(s.counted("TR_a", false, t1 + PROBE_AGAIN));
        assert!(s.due(t1, AFTER).is_empty());
        assert_eq!(s.due(t1 + PROBE_AGAIN, AFTER).len(), 1);
        // reported: never due again in this stall
        assert!(s.counted("TR_a", true, t1 + PROBE_AGAIN * 2));
        assert!(s.due(t1 + PROBE_AGAIN * 10, AFTER).is_empty());
    }

    #[test]
    fn frames_or_a_leave_end_a_stall() {
        let t0 = Instant::now();
        let mut s = Stalls::<u8>::default();
        s.stalled("TR_a", "sam", 1, t0);
        s.stalled("TR_b", "kim", 1, t0);
        s.stalled("TR_c", "kim", 1, t0);
        assert_eq!(
            s.flowing("TR_a", t0 + Duration::from_secs(3)),
            Some(Duration::from_secs(3))
        );
        assert_eq!(s.flowing("TR_a", t0), None, "no stall: nothing to end");
        s.peer_gone("kim");
        assert!(s.is_empty());
        s.stalled("TR_a", "sam", 1, t0);
        s.gone("TR_a");
        assert!(s.is_empty());
        // a count landing after its stall ended changes nothing
        assert!(!s.counted("TR_a", true, t0));
    }

    /// Deafened, a track paused at the SFU stalls on purpose: a toggle starts its clock again, and
    /// one still stalled once resumed is due `after` that, even if it was reported before.
    #[test]
    fn a_deafen_toggle_times_every_stall_afresh() {
        let t0 = Instant::now();
        let mut s = Stalls::<u8>::default();
        s.stalled("TR_a", "sam", 1, t0);
        assert_eq!(s.due(t0 + AFTER, AFTER).len(), 1);
        s.counted("TR_a", true, t0 + AFTER);
        let undeafened = t0 + AFTER * 3;
        s.restart(undeafened);
        assert!(s.due(undeafened + AFTER / 2, AFTER).is_empty());
        assert_eq!(s.due(undeafened + AFTER, AFTER).len(), 1);
    }

    /// Right after a reconnect (or a deafen toggle) the stalled tracks are resuming: none is
    /// resubscribed again until they've had [`SETTLE`] to (#799).
    #[test]
    fn stalled_tracks_settle_after_a_restart_before_resubscribing() {
        let t0 = Instant::now();
        let mut s = Stalls::<u8>::default();
        s.stalled("TR_a", "sam", 1, t0);
        assert_eq!(s.resubscribable(t0), vec![("TR_a".into(), 1)]);
        let back = t0 + Duration::from_secs(20);
        s.restart(back);
        assert!(s.resubscribable(back).is_empty());
        assert!(s.resubscribable(back + SETTLE / 2).is_empty());
        assert_eq!(s.resubscribable(back + SETTLE), vec![("TR_a".into(), 1)]);
        // a new stall reported meanwhile still gets its first resubscribe from its own report;
        // the tick's further ones wait the same
        s.restart(back + SETTLE);
        s.stalled("TR_b", "kim", 2, back + SETTLE);
        assert!(s.resubscribable(back + SETTLE).is_empty());
    }

    const EVERY: Duration = HEAL_EVERY;

    #[test]
    fn one_heal_per_window() {
        let t0 = Instant::now();
        let mut h = Healer::new(EVERY);
        assert_eq!(h.request("sam", t0), Gate::Go);
        assert_eq!(
            h.frames_from("sam", t0 + Duration::from_secs(1)),
            Some(Duration::from_secs(1))
        );
        let later = t0 + Duration::from_secs(60);
        assert_eq!(
            h.request("kim", later),
            Gate::RateLimited {
                ago: Duration::from_secs(60)
            }
        );
        assert_eq!(h.request("kim", t0 + EVERY), Gate::Go);
        assert!(!h.given_up());
    }

    /// The healed peer stalls again: the rebuild didn't help, and this run stops trying however
    /// long it waits, so a heal can never loop.
    #[test]
    fn no_second_attempt_after_a_heal_that_didnt_help() {
        let t0 = Instant::now();
        let mut h = Healer::new(EVERY);
        assert_eq!(h.request("sam", t0), Gate::Go);
        assert_eq!(
            h.request("sam", t0 + Duration::from_secs(50)),
            Gate::DidntHelp
        );
        assert!(h.given_up());
        assert_eq!(h.request("sam", t0 + EVERY * 10), Gate::GaveUp);
        assert_eq!(h.request("kim", t0 + EVERY * 10), Gate::GaveUp);
    }

    /// Someone else stalling while the heal waits for its peer is rate limited, not a failure.
    #[test]
    fn another_peer_within_the_window_is_rate_limited() {
        let t0 = Instant::now();
        let mut h = Healer::new(EVERY);
        assert_eq!(h.request("sam", t0), Gate::Go);
        assert!(matches!(
            h.request("kim", t0 + Duration::from_secs(5)),
            Gate::RateLimited { .. }
        ));
        assert!(
            h.frames_from("kim", t0).is_none(),
            "kim's frames say nothing"
        );
        assert!(
            h.frames_from("sam", t0).is_some(),
            "sam is still waited for"
        );
        assert!(h.frames_from("sam", t0).is_none(), "reported once");
    }

    /// Frames came back: a later stall of the same peer, past the window, is healed again.
    #[test]
    fn a_heal_that_helped_allows_another_later() {
        let t0 = Instant::now();
        let mut h = Healer::new(EVERY);
        assert_eq!(h.request("sam", t0), Gate::Go);
        assert!(h.frames_from("sam", t0).is_some());
        assert_eq!(h.request("sam", t0 + EVERY), Gate::Go);
    }

    /// No frames from them ever came (they left) and the window passed: not held against a new stall.
    #[test]
    fn an_unverified_heal_expires_with_the_window() {
        let t0 = Instant::now();
        let mut h = Healer::new(EVERY);
        assert_eq!(h.request("sam", t0), Gate::Go);
        assert_eq!(h.request("sam", t0 + EVERY), Gate::Go);
        assert!(!h.given_up());
    }

    /// The room loop's look: a stall within the window waits for its end instead of being dropped.
    #[test]
    fn peek_holds_a_stall_until_the_window_ends() {
        let t0 = Instant::now();
        let mut h = Healer::new(EVERY);
        assert_eq!(h.peek("sam", t0), Peek::Send);
        assert_eq!(h.request("sam", t0), Gate::Go);
        let later = t0 + Duration::from_secs(60);
        assert_eq!(
            h.peek("kim", later),
            Peek::RetryIn(EVERY - Duration::from_secs(60))
        );
        assert_eq!(
            h.peek("sam", later),
            Peek::Send,
            "the didn't-help check is the heal's"
        );
        assert_eq!(h.peek("kim", t0 + EVERY), Peek::Send);
        assert_eq!(h.request("sam", later), Gate::DidntHelp);
        assert_eq!(h.peek("kim", t0 + EVERY), Peek::Stop);
    }

    /// A heal whose rejoin failed has nothing to verify; the rate limit still holds.
    #[test]
    fn a_failed_rejoin_is_not_a_failed_heal() {
        let t0 = Instant::now();
        let mut h = Healer::new(EVERY);
        assert_eq!(h.request("sam", t0), Gate::Go);
        h.rejoin_failed();
        assert!(h.frames_from("sam", t0).is_none());
        assert!(matches!(
            h.request("sam", t0 + Duration::from_secs(5)),
            Gate::RateLimited { .. }
        ));
        assert!(!h.given_up());
    }
}
