// Copyright 2025 LiveKit, Inc.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

use crate::impl_thread_safety;

#[cxx::bridge(namespace = "livekit_ffi")]
pub mod ffi {
    /// What AEC3 reports about the echo it sees (Pulse's patch, #565): the fields of webrtc's
    /// `AudioProcessingStats` this libwebrtc fills, each with whether it's set. Only the echo
    /// canceller fills them (nothing while it's off). `divergent_filter_fraction` and the delay
    /// median/deviation belonged to the old AEC and stay empty under AEC3, and
    /// `residual_echo_likelihood` needs a ResidualEchoDetector, which this archive doesn't ship
    /// (no `CreateEchoDetector`), so they aren't bridged.
    #[derive(Clone, Copy, Debug, Default, PartialEq)]
    pub struct ApmStats {
        pub has_echo_return_loss: bool,
        /// ERL = 10 log10(P_far / P_echo), dB: how much quieter the echo is than what played.
        pub echo_return_loss: f64,
        pub has_echo_return_loss_enhancement: bool,
        /// ERLE = 10 log10(P_echo / P_out), dB: how much the linear filter took off the echo.
        pub echo_return_loss_enhancement: f64,
        pub has_delay_ms: bool,
        /// The echo path delay AEC3 estimates right now, ms.
        pub delay_ms: i32,
    }

    unsafe extern "C++" {
        include!("livekit/apm.h");

        type AudioProcessingModule;

        unsafe fn process_stream(
            self: Pin<&mut AudioProcessingModule>,
            src: *const i16,
            src_len: usize,
            dst: *mut i16,
            dst_len: usize,
            sample_rate: i32,
            num_channels: i32,
        ) -> i32;

        unsafe fn process_reverse_stream(
            self: Pin<&mut AudioProcessingModule>,
            src: *const i16,
            src_len: usize,
            dst: *mut i16,
            dst_len: usize,
            sample_rate: i32,
            num_channels: i32,
        ) -> i32;

        fn set_stream_delay_ms(self: Pin<&mut AudioProcessingModule>, delay: i32) -> i32;

        /// The latest statistics (Pulse's patch, #565). Cheap: libwebrtc hands over the last
        /// capture frame's figures through a queue.
        fn get_statistics(self: Pin<&mut AudioProcessingModule>) -> ApmStats;

        fn create_apm(
            echo_canceller_enabled: bool,
            gain_controller_enabled: bool,
            high_pass_filter_enabled: bool,
            noise_suppression_enabled: bool,
        ) -> UniquePtr<AudioProcessingModule>;
    }
}

impl_thread_safety!(ffi::AudioProcessingModule, Send + Sync);
