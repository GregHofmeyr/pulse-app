//! A bug report's diagnostics beyond the basics (#605): the voice settings in effect, the formats the audio devices
//! opened, the stream state the page knows, and what netwatch knows about the network. Shapes only: gathering is
//! [`super::meta`]. Nothing here carries an address, SSID, hostname, user name or path (device names are fine: the
//! report already had them).

use serde::{Deserialize, Serialize};

use crate::voice::ReportView;
use crate::voice::denoise::NsLevel;
use crate::voice::devices::OpenedFormat;
use crate::voice::echo::{EchoMode, Output};

/// The settings voice runs with, and what its processing actually does.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct VoiceSettings {
    pub noise_suppression: NsLevel,
    /// What runs, where the processor has said; differs from the setting when it stepped down.
    pub noise_suppression_active: Option<NsLevel>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub noise_suppression_note: Option<String>,
    pub gain_pct: u16,
    pub auto_gain: bool,
    pub gate: Gate,
    pub echo_cancellation: EchoMode,
    pub echo_cancellation_running: Option<bool>,
    /// What the system says the output is (it no longer decides anything: #354).
    pub output_kind: Option<Output>,
    /// "Even out voice volumes".
    pub even_out_voices: bool,
    /// "Voice clarity EQ" (#590).
    pub clarity_eq: bool,
    /// Push-to-talk doesn't exist yet: the mic sends on voice activity.
    pub transmit: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mic_bitrate: Option<MicBitrate>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Gate {
    /// On detected speech above the room's noise floor; else on `threshold`.
    pub auto: bool,
    /// The manual gate's RMS threshold (0 = always open).
    pub threshold: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MicBitrate {
    /// The channel's setting; `None` = Default.
    pub channel_kbps: Option<u32>,
    /// What the mic is capped at from it.
    pub max_bps: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct VoiceReport {
    /// `in_call`, `not_in_call` (settings are then a rejoin's, if one is under way) or `busy`.
    pub state: &'static str,
    pub settings: Option<VoiceSettings>,
}

pub fn voice_report(v: &ReportView) -> VoiceReport {
    let settings = v.cfg.as_ref().map(|c| VoiceSettings {
        noise_suppression: c.noise_suppression,
        noise_suppression_active: v.ns.as_ref().map(|n| n.active),
        noise_suppression_note: v.ns.as_ref().and_then(|n| n.note.clone()),
        gain_pct: c.input_gain_pct,
        auto_gain: c.auto_gain,
        gate: Gate {
            auto: c.auto_sensitivity,
            // f32 → f64 prints 0.019999999552965164; four places is all it ever had
            threshold: (f64::from(c.sensitivity) * 10_000.0).round() / 10_000.0,
        },
        echo_cancellation: c.echo_mode,
        echo_cancellation_running: v.echo.map(|e| e.running),
        output_kind: v.echo.map(|e| e.output),
        even_out_voices: c.even_out_voices,
        clarity_eq: c.voice_clarity_eq,
        transmit: "voice_activity",
        mic_bitrate: v.mic_kbps.zip(v.mic_max_bps).map(|(k, max)| MicBitrate {
            channel_kbps: (k != 0).then_some(k),
            max_bps: max,
        }),
    });
    VoiceReport {
        state: v.state,
        settings,
    }
}

/// The devices a call opened (with their formats) and the system's defaults.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AudioDevices {
    pub input: Option<InputFormat>,
    pub output: Option<OpenedFormat>,
    pub default_input: Option<String>,
    pub default_output: Option<String>,
    /// Out of a call, the device Settings selects for the side no call has open: the system default isn't always
    /// the one Pulse uses (a mic test or the next call opens this one). Absent in a call, and when the page didn't
    /// say (a crash report).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub configured_input: Option<Configured>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub configured_output: Option<Configured>,
    /// Windows: the system's own level and mute on the input endpoint (a quiet voice can be a mic at 20 % there).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_volume: Option<crate::voice::endpointvol::EndpointVolume>,
}

/// A device Settings selects: a named one, or none (Pulse then follows the system default), reported in words so
/// a reader doesn't mistake "none chosen" for "unknown".
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Configured {
    SystemDefault,
    Device(String),
}

impl Configured {
    /// The saved setting (`None` = system default).
    pub fn from_setting(name: Option<&str>) -> Self {
        match name {
            Some(n) if !n.is_empty() => Self::Device(n.to_owned()),
            _ => Self::SystemDefault,
        }
    }

    /// The device to look at: the named one, or `None` for the system default.
    pub fn device(&self) -> Option<&str> {
        match self {
            Self::SystemDefault => None,
            Self::Device(n) => Some(n),
        }
    }
}

impl Serialize for Configured {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(self.device().unwrap_or("system default"))
    }
}

/// `audio_devices` for a report: what a call opened, the system's defaults, and for a side no call has open the
/// device Settings selects (`configured`, from the page; `None` from a crash report or an older page).
pub fn audio_devices(
    view: &ReportView,
    defaults: (Option<String>, Option<String>),
    configured: Option<&AudioUi>,
) -> AudioDevices {
    let (default_input, default_output) = defaults;
    AudioDevices {
        input: view.input.clone().map(InputFormat::from),
        output: view.output.clone(),
        default_input,
        default_output,
        configured_input: configured
            .filter(|_| view.input.is_none())
            .map(|c| Configured::from_setting(c.input.as_deref())),
        configured_output: configured
            .filter(|_| view.output.is_none())
            .map(|c| Configured::from_setting(c.output.as_deref())),
        input_volume: None,
    }
}

impl AudioDevices {
    /// The input whose system level is worth reading: the one a call opened, else the one Settings selects (`None`:
    /// the system default).
    pub fn input_in_use(&self) -> Option<String> {
        match (&self.input, &self.configured_input) {
            (Some(i), _) => Some(i.format.device.clone()),
            (None, Some(c)) => c.device().map(str::to_owned),
            (None, None) => None,
        }
    }
}

/// The opened mic, and what already processes it before Pulse (#588: Sonar, NVIDIA Broadcast, ...), if known.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct InputFormat {
    #[serde(flatten)]
    pub format: OpenedFormat,
    pub processed_by: Option<&'static str>,
}

impl From<OpenedFormat> for InputFormat {
    fn from(format: OpenedFormat) -> Self {
        Self {
            processed_by: crate::voice::virtualmic::processed_by(&format.device),
            format,
        }
    }
}

/// What the page knows and Rust doesn't, sent with a report: typed, so nothing else rides along.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ReportUi {
    pub stream: Option<StreamUi>,
    /// #607: the page's own memory (none from an older page).
    pub page: Option<PageUi>,
    /// The devices Settings has saved (none from an older page).
    pub audio: Option<AudioUi>,
}

/// The saved audio settings' device choices (`None` = system default). Only these two: the rest of the settings
/// are in `voice_settings` when a call or rejoin has them.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AudioUi {
    pub input: Option<String>,
    pub output: Option<String>,
}

/// The page's JS heap (WebView2 says; WebKit doesn't) and DOM size.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct PageUi {
    pub js_heap_used_mb: Option<u32>,
    pub js_heap_total_mb: Option<u32>,
    pub js_heap_limit_mb: Option<u32>,
    pub dom_nodes: Option<u32>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct StreamUi {
    /// Our own share, if we're live (never its window title).
    pub live: Option<LiveUi>,
    /// Streams being watched (`watching_ghost` of them from outside their voice channel).
    pub watching: u32,
    pub watching_ghost: u32,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct LiveUi {
    pub height: u16,
    pub fps: u8,
    pub audio: bool,
    pub sound: Option<SoundSource>,
    pub source: Option<SourceKind>,
    pub reconnecting: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SoundSource {
    App,
    Everything,
    #[serde(other)]
    Unknown,
}

/// The capture's `displaySurface`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Monitor,
    Window,
    Browser,
    #[serde(other)]
    Unknown,
}

/// What netwatch can say without an address: whether there's a route out over each family, the path's masked shape
/// (label, interface kind, VPN, address shapes) and this session's changes and reconnects.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Network {
    pub ipv4_route: bool,
    pub ipv6_route: bool,
    #[serde(flatten)]
    pub path: crate::netwatch::path::PathInfo,
    #[serde(flatten)]
    pub events: super::tally::NetSummary,
    /// Voice rejoins this session (LiveKit gave up and we joined again).
    pub voice_rejoins: u32,
}

pub fn network(
    route: crate::netwatch::Route,
    path: crate::netwatch::path::PathInfo,
    voice_rejoins: u32,
) -> Network {
    Network {
        ipv4_route: route.v4.is_some(),
        ipv6_route: route.v6.is_some(),
        path,
        events: super::tally::net(),
        voice_rejoins,
    }
}

/// The server refuses a meta over 16 KB, and a crash report adds up to ~2 KB to this one: keep the base under
/// [`META_BUDGET`] by dropping the least needed extras first.
pub const META_BUDGET: usize = 12 * 1024;
const DROP_ORDER: [&str; 6] = [
    "warnings",
    "network",
    "system",
    "audio_devices",
    "streams",
    "page",
];

pub fn fit(meta: &mut serde_json::Value, budget: usize) {
    for key in DROP_ORDER {
        if meta.to_string().len() <= budget {
            return;
        }
        if let Some(m) = meta.as_object_mut()
            && m.remove(key).is_some()
        {
            m.insert(
                key.into(),
                serde_json::json!("dropped: report details too large"),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice::devices::{AudioConfig, EchoStatus, NsStatus};

    fn in_call() -> ReportView {
        ReportView {
            state: "in_call",
            cfg: Some(AudioConfig {
                input: Some("Headset Mic (alex's)".into()),
                input_gain_pct: 150,
                sensitivity: 0.02,
                auto_sensitivity: false,
                auto_gain: true,
                noise_suppression: NsLevel::StrongLowDelay,
                ..AudioConfig::default()
            }),
            ns: Some(NsStatus {
                active: NsLevel::Standard,
                note: Some("Strong unavailable, using Standard".into()),
            }),
            echo: Some(EchoStatus {
                mode: EchoMode::Auto,
                running: true,
                output: Output::Headphones,
            }),
            mic_kbps: Some(0),
            mic_max_bps: Some(64_000),
            input: Some(OpenedFormat {
                device: "Headset Mic".into(),
                rate: 48_000,
                channels: 1,
                sample_format: "f32".into(),
            }),
            output: None,
        }
    }

    /// #601: Light reads as itself in a report, chosen and running, as does its step-down to Standard.
    #[test]
    fn light_shows_in_the_report() {
        let mut view = in_call();
        view.cfg.as_mut().unwrap().noise_suppression = NsLevel::Light;
        view.ns = Some(NsStatus {
            active: NsLevel::Light,
            note: None,
        });
        let v = serde_json::to_value(voice_report(&view)).unwrap();
        assert_eq!(v["settings"]["noise_suppression"], "light");
        assert_eq!(v["settings"]["noise_suppression_active"], "light");
        assert!(v["settings"].get("noise_suppression_note").is_none());
        view.ns = Some(NsStatus {
            active: NsLevel::Standard,
            note: Some("Light was too heavy for this PC, using Standard".into()),
        });
        let v = serde_json::to_value(voice_report(&view)).unwrap();
        assert_eq!(v["settings"]["noise_suppression_active"], "standard");
        assert_eq!(
            v["settings"]["noise_suppression_note"],
            "Light was too heavy for this PC, using Standard"
        );
    }

    #[test]
    fn voice_settings_shape() {
        let v = serde_json::to_value(voice_report(&in_call())).unwrap();
        assert_eq!(
            v,
            serde_json::json!({
                "state": "in_call",
                "settings": {
                    "noise_suppression": "strong_low_delay",
                    "noise_suppression_active": "standard",
                    "noise_suppression_note": "Strong unavailable, using Standard",
                    "gain_pct": 150,
                    "auto_gain": true,
                    "gate": { "auto": false, "threshold": 0.02 },
                    "echo_cancellation": "auto",
                    "echo_cancellation_running": true,
                    "output_kind": "headphones",
                    "even_out_voices": true,
                    "clarity_eq": true,
                    "transmit": "voice_activity",
                    "mic_bitrate": { "channel_kbps": null, "max_bps": 64000 },
                }
            })
        );
        // the device names belong to `audio_devices` / `voice`, not here
        assert!(!v.to_string().contains("Headset"));
    }

    #[test]
    fn a_channel_bitrate_is_reported_as_set() {
        let mut view = in_call();
        view.mic_kbps = Some(96);
        view.mic_max_bps = Some(96_000);
        let r = voice_report(&view);
        assert_eq!(
            r.settings.unwrap().mic_bitrate,
            Some(MicBitrate {
                channel_kbps: Some(96),
                max_bps: 96_000
            })
        );
    }

    #[test]
    fn out_of_a_call_there_are_no_settings() {
        let v = serde_json::to_value(voice_report(&ReportView {
            state: "not_in_call",
            ..Default::default()
        }))
        .unwrap();
        assert_eq!(
            v,
            serde_json::json!({ "state": "not_in_call", "settings": null })
        );
    }

    #[test]
    fn a_pre_processed_mic_is_named() {
        let i = InputFormat::from(OpenedFormat {
            device: "Microphone (SteelSeries Sonar - Microphone)".into(),
            rate: 48_000,
            channels: 2,
            sample_format: "f32".into(),
        });
        let v = serde_json::to_value(&i).unwrap();
        assert_eq!(v["processed_by"], "SteelSeries Sonar");
        assert_eq!(v["rate"], 48000);
    }

    #[test]
    fn devices_shape() {
        let view = in_call();
        let d = AudioDevices {
            input: view.input.clone().map(InputFormat::from),
            output: None,
            default_input: Some("Headset Mic".into()),
            default_output: None,
            configured_input: None,
            configured_output: None,
            input_volume: None,
        };
        assert_eq!(
            serde_json::to_value(&d).unwrap(),
            serde_json::json!({
                "input": { "device": "Headset Mic", "rate": 48000, "channels": 1, "sample_format": "f32",
                           "processed_by": null },
                "output": null,
                "default_input": "Headset Mic",
                "default_output": null,
            })
        );
    }

    /// Out of a call, the device Settings selects is named (or said to be the system default), not just the
    /// system's default: a mic test records from the selected one.
    #[test]
    fn out_of_a_call_the_configured_devices_are_reported() {
        let view = ReportView {
            state: "not_in_call",
            ..Default::default()
        };
        let saved = AudioUi {
            input: Some("Headset Mic (USB)".into()),
            output: None,
        };
        let d = audio_devices(
            &view,
            (
                Some("Microphone (Voicemod)".into()),
                Some("Speakers".into()),
            ),
            Some(&saved),
        );
        assert_eq!(
            serde_json::to_value(&d).unwrap(),
            serde_json::json!({
                "input": null,
                "output": null,
                "default_input": "Microphone (Voicemod)",
                "default_output": "Speakers",
                "configured_input": "Headset Mic (USB)",
                "configured_output": "system default",
            })
        );
        assert_eq!(d.input_in_use().as_deref(), Some("Headset Mic (USB)"));
        // an older page (or a crash report) says nothing: nothing is made up
        let d = audio_devices(&view, (None, None), None);
        let v = serde_json::to_value(&d).unwrap();
        assert!(v.get("configured_input").is_none() && v.get("configured_output").is_none());
        assert_eq!(d.input_in_use(), None);
    }

    /// In a call the opened device is the truth: the configured one isn't repeated beside it.
    #[test]
    fn in_a_call_the_opened_device_wins() {
        let saved = AudioUi {
            input: Some("Other Mic".into()),
            output: Some("".into()),
        };
        let d = audio_devices(&in_call(), (None, None), Some(&saved));
        assert_eq!(d.configured_input, None);
        // the call opened no output in this view: that side still says what Settings selects
        assert_eq!(d.configured_output, Some(Configured::SystemDefault));
        assert_eq!(d.input_in_use().as_deref(), Some("Headset Mic"));
    }

    #[test]
    fn the_input_volume_sits_in_audio_devices() {
        let mut d = audio_devices(&in_call(), (None, None), None);
        d.input_volume = Some(crate::voice::endpointvol::EndpointVolume {
            device: "Headset Mic".into(),
            pct: 20,
            db: -14.0,
            muted: true,
            hardware: None,
        });
        let v = serde_json::to_value(&d).unwrap();
        assert_eq!(
            v["input_volume"],
            serde_json::json!({ "device": "Headset Mic", "pct": 20, "db": -14.0, "muted": true })
        );
    }

    #[test]
    fn the_pages_audio_choice_is_typed() {
        let ui: ReportUi = serde_json::from_value(serde_json::json!({
            "audio": { "input": "Headset Mic", "output": null, "gain": 150 },
        }))
        .unwrap();
        assert_eq!(
            ui.audio,
            Some(AudioUi {
                input: Some("Headset Mic".into()),
                output: None
            })
        );
    }

    #[test]
    fn the_pages_stream_state_is_typed_and_drops_anything_else() {
        let ui: ReportUi = serde_json::from_value(serde_json::json!({
            "stream": {
                "live": { "height": 1080, "fps": 60, "audio": true, "sound": "app", "source": "window",
                          "label": "Secret window title", "channelId": "123" },
                "watching": 1,
                "watching_ghost": 0,
            },
            "extra": "/home/alex/notes.txt",
        }))
        .unwrap();
        let back = serde_json::to_value(&ui).unwrap();
        let s = back.to_string();
        assert!(
            !s.contains("Secret") && !s.contains("alex") && !s.contains("123"),
            "{s}"
        );
        assert_eq!(back["stream"]["live"]["source"], "window");
        assert_eq!(back["stream"]["watching"], 1);
    }

    /// #607: the page's memory arrives typed; an older page without it is fine.
    #[test]
    fn the_pages_memory_is_typed() {
        let ui: ReportUi = serde_json::from_value(serde_json::json!({
            "page": { "js_heap_used_mb": 120, "js_heap_total_mb": 180, "js_heap_limit_mb": null,
                      "dom_nodes": 5321, "url": "https://example.test/alex" },
        }))
        .unwrap();
        let page = ui.page.unwrap();
        assert_eq!(page.js_heap_used_mb, Some(120));
        assert_eq!(page.js_heap_limit_mb, None);
        assert_eq!(page.dom_nodes, Some(5321));
        assert!(!serde_json::to_string(&page).unwrap().contains("alex"));
        let old: ReportUi =
            serde_json::from_value(serde_json::json!({ "stream": { "watching": 1 } })).unwrap();
        assert_eq!(old.page, None);
    }

    #[test]
    fn unknown_words_from_the_page_dont_fail_the_report() {
        let ui: ReportUi = serde_json::from_value(serde_json::json!({
            "stream": { "live": { "height": 720, "fps": 30, "source": "application", "sound": "nope" } }
        }))
        .unwrap();
        let live = ui.stream.unwrap().live.unwrap();
        assert_eq!(live.source, Some(SourceKind::Unknown));
        assert_eq!(live.sound, Some(SoundSource::Unknown));
        // and nothing at all is fine too
        assert_eq!(
            serde_json::from_value::<ReportUi>(serde_json::json!({})).unwrap(),
            ReportUi::default()
        );
    }

    #[test]
    fn network_has_no_addresses() {
        let route = crate::netwatch::Route {
            v4: Some(std::net::Ipv4Addr::new(192, 168, 1, 23)),
            v6: None,
        };
        let path = crate::netwatch::path::PathInfo {
            network: Some("network a3f9".into()),
            kind: Some(crate::netwatch::path::Kind::Wifi),
            vpn_active: false,
            ipv4: Some(crate::netwatch::path::V4Shape::Private),
            ipv6: None,
        };
        let v = serde_json::to_value(network(route, path, 2)).unwrap();
        assert_eq!(v["ipv4_route"], true);
        assert_eq!(v["network"], "network a3f9");
        assert_eq!(v["kind"], "wifi");
        assert_eq!(v["ipv4"], "private");
        assert_eq!(v["ipv6_route"], false);
        assert_eq!(v["voice_rejoins"], 2);
        assert!(v["gateway_reconnects"].is_number());
        assert!(!v.to_string().contains("192.168"), "{v}");
    }

    #[test]
    fn fit_drops_extras_until_it_fits() {
        let mut meta = serde_json::json!({
            "app_version": "0.1.0",
            "warnings": "w".repeat(5000),
            "network": "n".repeat(5000),
            "system": { "uptime_s": 1 },
        });
        fit(&mut meta, 6000);
        assert_eq!(meta["app_version"], "0.1.0");
        assert!(meta["warnings"].as_str().unwrap().starts_with("dropped"));
        assert_eq!(meta["network"].as_str().unwrap().len(), 5000);
        assert!(meta.to_string().len() <= 6000);

        let mut small = serde_json::json!({ "warnings": { "warn": 1 } });
        fit(&mut small, META_BUDGET);
        assert_eq!(small["warnings"]["warn"], 1);
    }

    /// The sample's context and the out-of-call device fields are small: a full report still fits with them, and
    /// when it doesn't, `audio_devices` (which carries the new device fields) still goes as a whole while the
    /// sample's context stays.
    #[test]
    fn fit_still_fits_with_the_sample_context_and_device_fields() {
        let mut devices = audio_devices(
            &ReportView {
                state: "not_in_call",
                ..Default::default()
            },
            (
                Some("Microphone (Voicemod)".into()),
                Some("Speakers (Realtek(R) Audio)".into()),
            ),
            Some(&AudioUi {
                input: Some("Microphone (SteelSeries Sonar - Microphone)".into()),
                output: None,
            }),
        );
        devices.input_volume = Some(crate::voice::endpointvol::EndpointVolume {
            device: "Microphone (SteelSeries Sonar - Microphone)".into(),
            pct: 100,
            db: 0.0,
            muted: false,
            hardware: Some(false),
        });
        let mut view = in_call();
        view.state = "mic_test";
        let ctx = crate::voice::micsample::SampleContext::new(
            crate::voice::micsample::RecordedIn::MicTest,
            &view,
            &crate::voice::micsample::Takes {
                raw: vec![1000; 4800],
                sent: vec![500; 4800],
            },
        );
        let base = serde_json::json!({
            "app_version": "0.2.26",
            "mic_sample": { "files": ["a.wav", "b.wav"], "saved_unix": 1, "context": ctx },
            "voice_settings": voice_report(&view),
            "audio_devices": devices,
        });
        assert!(base.to_string().len() < 2048, "{}", base.to_string().len());
        let mut meta = base.clone();
        fit(&mut meta, META_BUDGET);
        assert_eq!(meta, base, "nothing dropped when it fits");

        let mut big = base.clone();
        big["voice"] = serde_json::json!("v".repeat(META_BUDGET)); // never dropped: everything droppable goes
        fit(&mut big, META_BUDGET);
        assert!(
            big["audio_devices"]
                .as_str()
                .unwrap()
                .starts_with("dropped")
        );
        assert_eq!(big["mic_sample"]["context"]["recorded_in"], "mic_test");
    }
}
