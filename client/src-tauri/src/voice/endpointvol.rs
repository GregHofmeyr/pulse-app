//! The system's own level on a capture endpoint, for bug reports: a quiet voice can be the Windows input slider at
//! 20 %, or the mic muted there, and Pulse's own gain says nothing about that. Windows only (IAudioEndpointVolume);
//! elsewhere there's nothing to read. Read only: Pulse never sets it.

use serde::Serialize;

/// One capture endpoint's level as Windows has it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EndpointVolume {
    /// The endpoint read (the one in use when it could be found by name, else the system default).
    pub device: String,
    /// The slider in Sound settings, 0-100.
    pub pct: u8,
    /// The same level in dB, as the driver maps it.
    pub db: f64,
    pub muted: bool,
    /// Whether the device applies the level itself (else Windows scales the samples in software).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hardware: Option<bool>,
}

/// The level of the capture endpoint named `device` (as Pulse lists devices), or of the default capture endpoint when
/// `device` is `None` or isn't found. Blocking (COM, device enumeration): call on the blocking pool. `None` off
/// Windows, and on any failure (logged at debug: a report never fails over this).
pub fn input_volume(device: Option<&str>) -> Option<EndpointVolume> {
    imp::input_volume(device)
}

#[cfg(not(windows))]
mod imp {
    pub fn input_volume(_device: Option<&str>) -> Option<super::EndpointVolume> {
        None
    }
}

#[cfg(windows)]
mod imp {
    use super::EndpointVolume;
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::System::Com::CLSCTX_ALL;

    /// `ENDPOINT_HARDWARE_SUPPORT_VOLUME` (endpointvolume.h).
    const HARDWARE_VOLUME: u32 = 0x1;

    pub fn input_volume(device: Option<&str>) -> Option<EndpointVolume> {
        // Fine on a thread that already has COM (either apartment); balanced below when we initialised it.
        let com = wasapi::initialize_mta();
        let r = read(device);
        if com.is_ok() {
            // SAFETY: balances our own successful initialize_mta above on this thread, and every COM
            // object the call made was dropped inside it (only plain values come back).
            unsafe { wasapi::deinitialize() };
        }
        r.inspect_err(
            |e| tracing::debug!(error = %e, "report: couldn't read the input endpoint volume"),
        )
        .ok()
    }

    fn read(device: Option<&str>) -> Result<EndpointVolume, Box<dyn std::error::Error>> {
        let en = wasapi::DeviceEnumerator::new()?;
        let named = device.and_then(|name| {
            en.get_device_collection(wasapi::Direction::Capture)
                .and_then(|c| c.get_device_with_name(name))
                .ok()
        });
        let dev = match named {
            Some(d) => d,
            None => en.get_default_device(wasapi::Direction::Capture)?,
        };
        let name = dev.get_friendlyname()?;
        // SAFETY: COM calls on the apartment initialised above, on the device created there; nothing outlives it.
        let (scalar, db, muted, hw) = unsafe {
            let vol: IAudioEndpointVolume = dev.as_immdevice().Activate(CLSCTX_ALL, None)?;
            (
                vol.GetMasterVolumeLevelScalar()?,
                vol.GetMasterVolumeLevel()?,
                vol.GetMute()?.as_bool(),
                vol.QueryHardwareSupport().ok(),
            )
        };
        // TODO: Microphone Boost (the "Levels" tab's +10/+20/+30 dB) lives in the device topology
        // (IDeviceTopology → the connector's part → IAudioVolumeLevel); not read yet.
        Ok(EndpointVolume {
            device: name,
            pct: (scalar.clamp(0.0, 1.0) * 100.0).round() as u8,
            db: (f64::from(db) * 10.0).round() / 10.0,
            muted,
            hardware: hw.map(|m| m & HARDWARE_VOLUME != 0),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_volume_shape() {
        let v = EndpointVolume {
            device: "Microphone (USB Audio)".into(),
            pct: 20,
            db: -14.0,
            muted: false,
            hardware: Some(true),
        };
        assert_eq!(
            serde_json::to_value(&v).unwrap(),
            serde_json::json!({ "device": "Microphone (USB Audio)", "pct": 20, "db": -14.0, "muted": false,
                                "hardware": true })
        );
        let unknown = EndpointVolume {
            hardware: None,
            ..v
        };
        assert!(
            serde_json::to_value(&unknown)
                .unwrap()
                .get("hardware")
                .is_none()
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn off_windows_there_is_nothing_to_read() {
        assert_eq!(input_volume(None), None);
        assert_eq!(input_volume(Some("Headset Mic")), None);
    }
}
