//! "Record a mic sample" (#583): about 15 s of the mic at two taps, raw (device + downmix at 48 kHz, before APM) and
//! sent (after the gate, what listeners get), saved as two 48 kHz mono 16-bit WAVs in the log folder. Listening to
//! both says whether damage comes from the device or from our chain.
//!
//! The mic processor taps every block, in a call and in the mic test alike (both run the same processor). Its side
//! never blocks or allocates: the buffers are allocated when a recording starts, the processor only `try_lock`s them
//! (the other taker is the command, at start and finish) and writes within their capacity.
//!
//! Beside the pair goes `mic-sample.json` ([`SampleContext`]): which device was recorded, with which settings, in the
//! mic test or a call, and each tap's levels. A report from the mic test otherwise had none of that (no call, so no
//! settings and no opened device), and the default device it did name wasn't the one recorded.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};

use super::devices::INTERNAL_RATE;

pub const SECONDS: usize = 15;
pub const SAMPLES: usize = SECONDS * INTERNAL_RATE as usize;
pub const RAW_FILE: &str = "mic-sample-raw.wav";
pub const SENT_FILE: &str = "mic-sample-sent.wav";
/// The pair's [`SampleContext`], written and replaced with it.
pub const CONTEXT_FILE: &str = "mic-sample.json";

/// The two taps, sample-aligned (each block lands in both at once).
pub struct Takes {
    pub raw: Vec<i16>,
    pub sent: Vec<i16>,
}

pub struct Recorder {
    armed: AtomicBool,
    takes: Mutex<Option<Takes>>,
    /// The last saved recording (unix seconds), for the bug report's details.
    last: Mutex<Option<u64>>,
}

/// The one recorder: whichever processor runs (call or mic test) feeds it.
pub static RECORDER: Recorder = Recorder::new();

fn to_i16(v: f32) -> i16 {
    (v * 32767.0).round().clamp(-32768.0, 32767.0) as i16
}

impl Recorder {
    pub const fn new() -> Self {
        Self {
            armed: AtomicBool::new(false),
            takes: Mutex::new(None),
            last: Mutex::new(None),
        }
    }

    /// Whether the processor should copy its raw block for [`Self::tap`] (one relaxed load per block).
    pub fn armed(&self) -> bool {
        self.armed.load(Ordering::Acquire)
    }

    /// Start a recording of `samples` per tap, its buffers allocated here. `false` if one is already running.
    pub fn start(&self, samples: usize) -> bool {
        let mut t = self.takes.lock().unwrap_or_else(|e| e.into_inner());
        if self.armed.load(Ordering::Acquire) {
            return false;
        }
        *t = Some(Takes {
            raw: Vec::with_capacity(samples),
            sent: Vec::with_capacity(samples),
        });
        self.armed.store(true, Ordering::Release);
        true
    }

    /// One block at both taps (processor thread). Never blocks: if the command holds the buffers right now the block
    /// is skipped at both taps, so they stay aligned. Never allocates: writes stop at the buffers' capacity, and the
    /// recording disarms itself when full.
    pub fn tap(&self, raw: &[f32], sent: &[i16]) {
        if !self.armed() {
            return;
        }
        let Ok(mut g) = self.takes.try_lock() else {
            return;
        };
        let Some(t) = g.as_mut() else {
            return;
        };
        let room = t.raw.capacity() - t.raw.len();
        let n = raw.len().min(sent.len()).min(room);
        t.raw.extend(raw[..n].iter().map(|v| to_i16(*v)));
        t.sent.extend_from_slice(&sent[..n]);
        if t.raw.len() == t.raw.capacity() {
            self.armed.store(false, Ordering::Release);
        }
    }

    /// Samples per tap so far.
    pub fn recorded(&self) -> usize {
        self.takes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .map_or(0, |t| t.raw.len())
    }

    /// Whether the recording filled up.
    pub fn full(&self) -> bool {
        !self.armed() && self.recorded() > 0
    }

    /// Stop and hand over what was recorded.
    pub fn finish(&self) -> Option<Takes> {
        let mut g = self.takes.lock().unwrap_or_else(|e| e.into_inner());
        self.armed.store(false, Ordering::Release);
        g.take()
    }

    pub fn saved_at(&self, unix: u64) {
        *self.last.lock().unwrap_or_else(|e| e.into_inner()) = Some(unix);
    }

    /// For the bug report: which files were saved and when (`None`: no sample this session), and the pair's
    /// [`SampleContext`] from `dir` when it's there and reads (blocking: a small file read).
    pub fn report_meta(&self, dir: &Path) -> Option<serde_json::Value> {
        let at = (*self.last.lock().unwrap_or_else(|e| e.into_inner()))?;
        let mut m = serde_json::json!({ "files": [RAW_FILE, SENT_FILE], "saved_unix": at });
        if let Some(c) = read_context(dir).and_then(|c| serde_json::to_value(c).ok()) {
            m["context"] = c;
        }
        Some(m)
    }
}

impl Default for Recorder {
    fn default() -> Self {
        Self::new()
    }
}

/// A 48 kHz (or `rate`) mono 16-bit PCM WAV.
pub fn wav_bytes(samples: &[i16], rate: u32) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut b = Vec::with_capacity(44 + data_len as usize);
    b.extend_from_slice(b"RIFF");
    b.extend_from_slice(&(36 + data_len).to_le_bytes());
    b.extend_from_slice(b"WAVEfmt ");
    b.extend_from_slice(&16u32.to_le_bytes()); // fmt chunk size
    b.extend_from_slice(&1u16.to_le_bytes()); // PCM
    b.extend_from_slice(&1u16.to_le_bytes()); // mono
    b.extend_from_slice(&rate.to_le_bytes());
    b.extend_from_slice(&(rate * 2).to_le_bytes()); // bytes per second
    b.extend_from_slice(&2u16.to_le_bytes()); // block align
    b.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    b.extend_from_slice(b"data");
    b.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        b.extend_from_slice(&s.to_le_bytes());
    }
    b
}

/// Peak of a take in dBFS, for the log line.
pub fn peak_dbfs(samples: &[i16]) -> f64 {
    let peak = samples.iter().map(|v| v.unsigned_abs()).max().unwrap_or(0);
    super::miclevels::dbfs(peak as f32 / 32768.0)
}

/// Blocks quieter than this don't count toward a take's RMS: pauses between words would drag it down.
const SILENT_DBFS: f64 = -60.0;
/// 10 ms at 48 kHz, the processor's own block.
const LEVEL_BLOCK: usize = INTERNAL_RATE as usize / 100;

fn tenth(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/// A take's levels: is the voice quiet at the device already (raw), or does our chain take it down (sent)?
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TapLevels {
    pub peak_dbfs: f64,
    /// Over the 10 ms blocks above -60 dBFS (`None`: all of it was quieter).
    pub rms_dbfs: Option<f64>,
}

pub fn levels(samples: &[i16]) -> TapLevels {
    let (mut sum, mut n) = (0f64, 0usize);
    for block in samples.chunks(LEVEL_BLOCK) {
        let sq: f64 = block
            .iter()
            .map(|v| (f64::from(*v) / 32768.0).powi(2))
            .sum();
        let rms = (sq / block.len() as f64).sqrt();
        if super::miclevels::dbfs(rms as f32) > SILENT_DBFS {
            sum += sq;
            n += block.len();
        }
    }
    TapLevels {
        peak_dbfs: tenth(peak_dbfs(samples)),
        rms_dbfs: (n > 0).then(|| tenth(super::miclevels::dbfs((sum / n as f64).sqrt() as f32))),
    }
}

/// Where a sample was recorded.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecordedIn {
    MicTest,
    Call,
}

/// What a saved pair was recorded from and with (`mic-sample.json`). Device names only, never a path.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SampleContext {
    pub recorded_in: RecordedIn,
    /// The input device actually opened (`None`: it couldn't be read at the time).
    pub input: Option<String>,
    /// What already processes that device before Pulse (#588), if known.
    pub processed_by: Option<String>,
    /// [`crate::reports::diag::VoiceSettings`] as it was, kept as JSON: the report shows it as is, so it reads
    /// back whatever version of the shape wrote it.
    pub settings: Option<serde_json::Value>,
    pub raw: TapLevels,
    pub sent: TapLevels,
}

impl SampleContext {
    /// From what the recording processor's owner (the call, or the mic test) says about itself, and the takes.
    pub fn new(recorded_in: RecordedIn, view: &super::ReportView, takes: &Takes) -> Self {
        let input = view.input.as_ref().map(|f| f.device.clone());
        Self {
            recorded_in,
            processed_by: input
                .as_deref()
                .and_then(super::virtualmic::processed_by)
                .map(str::to_owned),
            input,
            settings: crate::reports::diag::voice_report(view)
                .settings
                .and_then(|s| serde_json::to_value(s).ok()),
            raw: levels(&takes.raw),
            sent: levels(&takes.sent),
        }
    }
}

/// The pair's context, if its file is there and reads; anything else is left out of the report (never an error).
pub fn read_context(dir: &Path) -> Option<SampleContext> {
    let b = std::fs::read(dir.join(CONTEXT_FILE)).ok()?;
    serde_json::from_slice(&b)
        .inspect_err(
            |e| tracing::debug!(error = %e, "voice: mic sample context unreadable; left out"),
        )
        .ok()
}

/// The rate a sample travels at in a bug report (#584): half the size, and still all of speech up to 12 kHz,
/// sibilants included.
pub const REPORT_RATE: u32 = 24_000;
/// The most one WAV may be in a report (the server's own cap): 15 s at 24 kHz is 703 KB.
pub const REPORT_MAX_BYTES: usize = 768 * 1024;

/// When the last saved pair was written (unix seconds), if both files are in `dir` (they outlive the session).
pub fn saved(dir: &Path) -> Option<u64> {
    let raw = std::fs::metadata(dir.join(RAW_FILE)).ok()?;
    std::fs::metadata(dir.join(SENT_FILE)).ok()?;
    raw.modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_secs())
}

/// The samples of a WAV this module wrote (48 kHz mono 16-bit PCM); anything else is refused.
pub fn read_wav(b: &[u8]) -> std::io::Result<Vec<i16>> {
    let bad = || std::io::Error::new(std::io::ErrorKind::InvalidData, "not a mic sample WAV");
    if b.len() < 44
        || &b[0..4] != b"RIFF"
        || &b[8..16] != b"WAVEfmt "
        || &b[36..40] != b"data"
        || u16::from_le_bytes([b[20], b[21]]) != 1
        || u16::from_le_bytes([b[22], b[23]]) != 1
        || u32::from_le_bytes([b[24], b[25], b[26], b[27]]) != INTERNAL_RATE
        || u16::from_le_bytes([b[34], b[35]]) != 16
    {
        return Err(bad());
    }
    let len = u32::from_le_bytes([b[40], b[41], b[42], b[43]]) as usize;
    let data = b.get(44..44 + len).ok_or_else(bad)?;
    Ok(data
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| i16::from_le_bytes(*c))
        .collect())
}

/// A take brought down to [`REPORT_RATE`] (band-limited), as a WAV, at most [`SECONDS`] long.
pub fn report_wav(samples: &[i16]) -> Vec<u8> {
    let mut rs = super::resampler::StreamResampler::new(INTERNAL_RATE, REPORT_RATE);
    let input: Vec<f32> = samples.iter().map(|v| f32::from(*v) / 32768.0).collect();
    let mut out = Vec::with_capacity(samples.len() / 2 + REPORT_RATE as usize / 10);
    rs.push(&input, &mut out);
    // flush what the resampler still holds (its delay is under 25 ms)
    rs.push(&[0.0; INTERNAL_RATE as usize / 20], &mut out);
    let n = (samples.len() * REPORT_RATE as usize / INTERNAL_RATE as usize)
        .min(SECONDS * REPORT_RATE as usize);
    out.truncate(n);
    let pcm: Vec<i16> = out.into_iter().map(to_i16).collect();
    wav_bytes(&pcm, REPORT_RATE)
}

/// The last saved pair, ready to go with a bug report: both taps at [`REPORT_RATE`], base64, each within
/// [`REPORT_MAX_BYTES`].
pub fn for_report(dir: &Path) -> std::io::Result<pulse_protocol::rest::ReportMicSample> {
    use base64::Engine;
    let one = |name: &str| -> std::io::Result<String> {
        let wav = report_wav(&read_wav(&std::fs::read(dir.join(name))?)?);
        if wav.len() > REPORT_MAX_BYTES {
            return Err(std::io::Error::other("mic sample too large"));
        }
        Ok(base64::engine::general_purpose::STANDARD.encode(wav))
    };
    Ok(pulse_protocol::rest::ReportMicSample {
        raw: one(RAW_FILE)?,
        sent: one(SENT_FILE)?,
    })
}

/// "Save report" with the sample ticked: copy the pair beside the saved `.txt`, as `<its name>-mic-raw.wav` and
/// `-mic-sent.wav`, and its context as `-mic.json` when there is one (a failed copy of that is only logged). Returns
/// the copies.
pub fn copy_beside(dir: &Path, txt: &Path) -> std::io::Result<Vec<PathBuf>> {
    let stem = txt
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "pulse-report".into());
    let to = txt.parent().unwrap_or(Path::new("."));
    let mut out = Vec::new();
    for (name, tap) in [(RAW_FILE, "raw"), (SENT_FILE, "sent")] {
        let dest = to.join(format!("{stem}-mic-{tap}.wav"));
        std::fs::copy(dir.join(name), &dest)?;
        out.push(dest);
    }
    let ctx = dir.join(CONTEXT_FILE);
    if ctx.exists() {
        let dest = to.join(format!("{stem}-mic.json"));
        match std::fs::copy(&ctx, &dest) {
            Ok(_) => out.push(dest),
            Err(e) => tracing::debug!(error = %e, "voice: couldn't copy the mic sample context"),
        }
    }
    Ok(out)
}

/// Write both takes into `dir` (replacing the last pair), and `ctx` beside them. Without a context (or if it can't
/// be written) the last pair's is removed rather than left describing another recording. Returns (raw, sent) paths.
pub fn save(
    dir: &Path,
    takes: &Takes,
    ctx: Option<&SampleContext>,
) -> std::io::Result<(PathBuf, PathBuf)> {
    std::fs::create_dir_all(dir)?;
    crate::reports::write_atomic(dir, RAW_FILE, &wav_bytes(&takes.raw, INTERNAL_RATE))?;
    crate::reports::write_atomic(dir, SENT_FILE, &wav_bytes(&takes.sent, INTERNAL_RATE))?;
    let written = ctx.is_some_and(|c| {
        serde_json::to_vec_pretty(c)
            .map_err(std::io::Error::other)
            .and_then(|b| crate::reports::write_atomic(dir, CONTEXT_FILE, &b))
            .inspect_err(
                |e| tracing::warn!(error = %e, "voice: couldn't save the mic sample context"),
            )
            .is_ok()
    });
    if !written {
        let _ = std::fs::remove_file(dir.join(CONTEXT_FILE));
    }
    Ok((dir.join(RAW_FILE), dir.join(SENT_FILE)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_both_taps_aligned_until_full_then_stops() {
        let r = Recorder::new();
        assert!(!r.armed());
        r.tap(&[0.5; 4], &[1; 4]); // not armed: ignored
        assert!(r.start(10));
        assert!(!r.start(10), "one at a time");
        let cap = |r: &Recorder| {
            let g = r.takes.lock().unwrap();
            let t = g.as_ref().unwrap();
            (t.raw.capacity(), t.sent.capacity())
        };
        let before = cap(&r);
        for _ in 0..3 {
            r.tap(&[0.5; 4], &[7; 4]);
        }
        assert_eq!(
            cap(&r),
            before,
            "never grows (no allocation on the processor)"
        );
        assert!(r.full());
        r.tap(&[0.5; 4], &[7; 4]); // full: ignored
        let t = r.finish().unwrap();
        assert_eq!(t.raw.len(), 10);
        assert_eq!(t.sent, vec![7; 10]);
        assert_eq!(t.raw[0], 16384);
        assert!(r.start(10), "a new recording can start once finished");
        r.finish();
    }

    #[test]
    fn a_held_buffer_skips_the_block_at_both_taps() {
        let r = Recorder::new();
        r.start(100);
        {
            let _held = r.takes.lock().unwrap();
            r.tap(&[0.1; 4], &[1; 4]);
        }
        r.tap(&[0.1; 4], &[1; 4]);
        let t = r.finish().unwrap();
        assert_eq!((t.raw.len(), t.sent.len()), (4, 4));
    }

    #[test]
    fn a_wav_has_the_standard_header() {
        let b = wav_bytes(&[0, 1, -1], 48_000);
        assert_eq!(b.len(), 44 + 6);
        assert_eq!(&b[0..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(b[4..8].try_into().unwrap()), 36 + 6);
        assert_eq!(&b[8..16], b"WAVEfmt ");
        assert_eq!(u16::from_le_bytes([b[22], b[23]]), 1, "mono");
        assert_eq!(u32::from_le_bytes(b[24..28].try_into().unwrap()), 48_000);
        assert_eq!(u16::from_le_bytes([b[34], b[35]]), 16, "16-bit");
        assert_eq!(&b[36..40], b"data");
        assert_eq!(&b[44..], &[0, 0, 1, 0, 0xff, 0xff]);
    }

    fn tone(freq: f32, n: usize) -> Vec<i16> {
        (0..n)
            .map(|i| {
                to_i16(0.5 * (std::f32::consts::TAU * freq * i as f32 / INTERNAL_RATE as f32).sin())
            })
            .collect()
    }

    #[test]
    fn a_saved_wav_reads_back_and_anything_else_is_refused() {
        let b = wav_bytes(&[0, 1, -1, 300], INTERNAL_RATE);
        assert_eq!(read_wav(&b).unwrap(), vec![0, 1, -1, 300]);
        assert!(
            read_wav(&wav_bytes(&[0, 1], 44_100)).is_err(),
            "another rate"
        );
        assert!(read_wav(b"RIFF").is_err());
        let mut short = b.clone();
        short.truncate(46);
        assert!(read_wav(&short).is_err(), "data shorter than it says");
    }

    #[test]
    fn a_full_sample_shrinks_to_a_third_under_the_cap_and_keeps_speech() {
        let take = tone(1000.0, SAMPLES);
        let wav = report_wav(&take);
        assert_eq!(
            u32::from_le_bytes(wav[24..28].try_into().unwrap()),
            REPORT_RATE
        );
        assert_eq!(wav.len(), 44 + SECONDS * REPORT_RATE as usize * 2);
        assert!(wav.len() <= REPORT_MAX_BYTES);
        // a 1 kHz tone comes through at its level
        let pcm: Vec<f32> = wav[44..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| f32::from(i16::from_le_bytes(*c)) / 32768.0)
            .collect();
        let mid = &pcm[pcm.len() / 4..pcm.len() * 3 / 4];
        let rms = (mid.iter().map(|v| v * v).sum::<f32>() / mid.len() as f32).sqrt();
        assert!((rms - 0.5 / 2f32.sqrt()).abs() < 0.02, "rms {rms}");
    }

    #[test]
    fn the_report_form_needs_both_files_and_is_base64_wavs() {
        use base64::Engine;
        let dir = tempfile::tempdir().unwrap();
        assert!(saved(dir.path()).is_none());
        assert!(for_report(dir.path()).is_err());
        let takes = Takes {
            raw: tone(440.0, INTERNAL_RATE as usize),
            sent: tone(440.0, INTERNAL_RATE as usize),
        };
        save(dir.path(), &takes, None).unwrap();
        assert!(saved(dir.path()).is_some());
        let s = for_report(dir.path()).unwrap();
        for b64 in [&s.raw, &s.sent] {
            let wav = base64::engine::general_purpose::STANDARD
                .decode(b64)
                .unwrap();
            assert_eq!(&wav[0..4], b"RIFF");
            assert_eq!(wav.len(), 44 + REPORT_RATE as usize * 2, "1 s at 24 kHz");
        }
        std::fs::remove_file(dir.path().join(SENT_FILE)).unwrap();
        assert!(saved(dir.path()).is_none(), "half a pair isn't a sample");
    }

    #[test]
    fn saving_a_report_copies_the_pair_beside_its_txt() {
        let logs = tempfile::tempdir().unwrap();
        let downloads = tempfile::tempdir().unwrap();
        save(
            logs.path(),
            &Takes {
                raw: vec![1; 48],
                sent: vec![2; 48],
            },
            None,
        )
        .unwrap();
        let txt = downloads.path().join("pulse-report-20261130-120000.txt");
        let copies = copy_beside(logs.path(), &txt).unwrap();
        let names: Vec<_> = copies
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            names,
            [
                "pulse-report-20261130-120000-mic-raw.wav",
                "pulse-report-20261130-120000-mic-sent.wav"
            ]
        );
        assert_eq!(std::fs::read(&copies[1]).unwrap()[44..46], [2, 0]);
    }

    #[test]
    fn saving_writes_both_files_and_replaces_the_last_pair() {
        let dir = tempfile::tempdir().unwrap();
        let takes = Takes {
            raw: vec![1; 480],
            sent: vec![2; 480],
        };
        let (raw, sent) = save(dir.path(), &takes, None).unwrap();
        save(dir.path(), &takes, None).unwrap();
        assert_eq!(std::fs::read(&raw).unwrap().len(), 44 + 960);
        assert_eq!(std::fs::read(&sent).unwrap()[44..46], [2, 0]);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    fn mic_test_view() -> crate::voice::ReportView {
        use crate::voice::devices::{AudioConfig, OpenedFormat};
        crate::voice::ReportView {
            state: "mic_test",
            cfg: Some(AudioConfig {
                input: Some("Microphone (SteelSeries Sonar - Microphone)".into()),
                input_gain_pct: 80,
                auto_gain: false,
                ..AudioConfig::default()
            }),
            input: Some(OpenedFormat {
                device: "Microphone (SteelSeries Sonar - Microphone)".into(),
                rate: 48_000,
                channels: 2,
                sample_format: "f32".into(),
            }),
            ..Default::default()
        }
    }

    /// Half a second of a tone at half scale, then half a second of silence.
    fn spoken() -> Takes {
        let mut raw = tone(440.0, INTERNAL_RATE as usize / 2);
        raw.extend(std::iter::repeat_n(0, INTERNAL_RATE as usize / 2));
        let sent = raw.iter().map(|v| v / 4).collect();
        Takes { raw, sent }
    }

    #[test]
    fn levels_skip_the_silence() {
        let l = levels(&spoken().raw);
        assert_eq!(l.peak_dbfs, -6.0);
        // a sine at half scale is -9 dBFS RMS; the silent half doesn't drag it down
        assert_eq!(l.rms_dbfs, Some(-9.0));
        let quiet = levels(&[0; 4800]);
        assert_eq!(quiet.rms_dbfs, None);
        assert_eq!(quiet.peak_dbfs, -96.0);
    }

    #[test]
    fn the_context_says_what_was_recorded_and_how() {
        let c = SampleContext::new(RecordedIn::MicTest, &mic_test_view(), &spoken());
        let v = serde_json::to_value(&c).unwrap();
        assert_eq!(v["recorded_in"], "mic_test");
        assert_eq!(v["input"], "Microphone (SteelSeries Sonar - Microphone)");
        assert_eq!(v["processed_by"], "SteelSeries Sonar");
        assert_eq!(v["settings"]["gain_pct"], 80);
        assert_eq!(v["settings"]["auto_gain"], false);
        assert_eq!(v["settings"]["noise_suppression"], "strong");
        assert_eq!(v["settings"]["gate"]["auto"], true);
        assert_eq!(
            v["raw"],
            serde_json::json!({ "peak_dbfs": -6.0, "rms_dbfs": -9.0 })
        );
        assert_eq!(v["sent"]["peak_dbfs"], -18.1);
        assert_eq!(
            SampleContext::new(
                RecordedIn::Call,
                &crate::voice::ReportView::default(),
                &spoken()
            )
            .settings,
            None,
            "nothing known: no settings, not made-up ones"
        );
    }

    #[test]
    fn the_context_is_saved_with_its_pair_and_goes_with_it() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = SampleContext::new(RecordedIn::Call, &mic_test_view(), &spoken());
        save(dir.path(), &spoken(), Some(&ctx)).unwrap();
        assert_eq!(read_context(dir.path()), Some(ctx));
        let text = std::fs::read_to_string(dir.path().join(CONTEXT_FILE)).unwrap();
        assert!(
            !text.contains(&dir.path().display().to_string()),
            "no paths"
        );
        // a later recording without one doesn't keep the old one
        save(dir.path(), &spoken(), None).unwrap();
        assert_eq!(read_context(dir.path()), None);
        assert!(!dir.path().join(CONTEXT_FILE).exists());
    }

    #[test]
    fn the_report_has_the_context_when_it_reads() {
        let dir = tempfile::tempdir().unwrap();
        let r = Recorder::new();
        assert_eq!(r.report_meta(dir.path()), None, "no sample this session");
        r.saved_at(1_700_000_000);
        save(dir.path(), &spoken(), None).unwrap();
        assert_eq!(
            r.report_meta(dir.path()).unwrap(),
            serde_json::json!({ "files": [RAW_FILE, SENT_FILE], "saved_unix": 1_700_000_000u64 })
        );
        let ctx = SampleContext::new(RecordedIn::MicTest, &mic_test_view(), &spoken());
        save(dir.path(), &spoken(), Some(&ctx)).unwrap();
        let m = r.report_meta(dir.path()).unwrap();
        assert_eq!(m["context"]["recorded_in"], "mic_test");
        assert_eq!(m["context"]["settings"]["gain_pct"], 80);
        assert_eq!(m["context"]["raw"]["rms_dbfs"], -9.0);
    }

    #[test]
    fn a_bad_context_is_left_out() {
        let dir = tempfile::tempdir().unwrap();
        let r = Recorder::new();
        r.saved_at(1);
        save(dir.path(), &spoken(), None).unwrap();
        for bad in ["{not json", r#"{"recorded_in":"somewhere"}"#, ""] {
            std::fs::write(dir.path().join(CONTEXT_FILE), bad).unwrap();
            assert_eq!(read_context(dir.path()), None, "{bad}");
            let m = r.report_meta(dir.path()).unwrap();
            assert!(m.get("context").is_none(), "{m}");
            assert_eq!(m["saved_unix"], 1);
        }
    }

    #[test]
    fn saving_a_report_copies_the_context_too() {
        let logs = tempfile::tempdir().unwrap();
        let downloads = tempfile::tempdir().unwrap();
        let ctx = SampleContext::new(RecordedIn::MicTest, &mic_test_view(), &spoken());
        save(logs.path(), &spoken(), Some(&ctx)).unwrap();
        let txt = downloads.path().join("pulse-report-20261203-090000.txt");
        let copies = copy_beside(logs.path(), &txt).unwrap();
        assert_eq!(copies.len(), 3);
        assert_eq!(
            copies[2].file_name().unwrap(),
            "pulse-report-20261203-090000-mic.json"
        );
        let back: SampleContext =
            serde_json::from_slice(&std::fs::read(&copies[2]).unwrap()).unwrap();
        assert_eq!(back, ctx);
    }
}
