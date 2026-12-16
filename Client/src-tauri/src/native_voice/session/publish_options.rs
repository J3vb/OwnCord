//! The publish options of each local track, from the same presets the web
//! path hands `publishTrack`.

use super::*;
use livekit::options::{
    AudioEncoding, DegradationPreference, TrackPublishOptions, VideoCodec, VideoEncoderBackend,
    VideoEncoding, VideoPreset,
};

/// Select the explicit libwebrtc encoder backend for Linux publishes.
///
/// Follow-up hook (AV1 / Linux VA-API H.264):
/// We intentionally pin H.264 to `VideoEncoderBackend::Nvenc` when available
/// and `VideoEncoderBackend::Software` otherwise—never `Auto` or `Vaapi`—so
/// mandatory SFrame E2EE stays 100% reliable across WebView2 and libwebrtc
/// 0.3.55 peers. Once VA-API H.264 / AV1 SFrame framing is verified, add a
/// gated `VideoEncoderBackend::Vaapi` branch here.
pub(super) fn encoder_backend_for(codec: PublishCodec) -> VideoEncoderBackend {
    match codec {
        PublishCodec::H264 if crate::native_voice::codecs::nvenc_available() => {
            VideoEncoderBackend::Nvenc
        }
        PublishCodec::Vp8 | PublishCodec::H264 | PublishCodec::Vp9 => VideoEncoderBackend::Software,
    }
}

#[derive(Debug, Clone, Copy, serde::Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum PublishDegradationPreference {
    MaintainResolution,
    Balanced,
    MaintainFramerate,
}

impl PublishDegradationPreference {
    fn to_rtc(self) -> DegradationPreference {
        match self {
            Self::MaintainResolution => DegradationPreference::MaintainResolution,
            Self::Balanced => DegradationPreference::Balanced,
            Self::MaintainFramerate => DegradationPreference::MaintainFramerate,
        }
    }
}

/// The video codec a publish asks for.
#[derive(Debug, Clone, Copy, Default, serde::Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum PublishCodec {
    #[default]
    Vp8,
    H264,
    Vp9,
}

impl PublishCodec {
    pub(super) fn video_codec(self) -> VideoCodec {
        match self {
            PublishCodec::Vp8 => VideoCodec::VP8,
            PublishCodec::H264 => VideoCodec::H264,
            PublishCodec::Vp9 => VideoCodec::VP9,
        }
    }

    /// Spatial + temporal SVC scalability mode for VP9 (`L2T3_KEY` for <=720p
    /// cameras, `L3T3_KEY` for >720p cameras; `L1T3` for screen shares, 120fps,
    /// or <=360p because libwebrtc's VP9 screenshare encoder stalls on
    /// multi-spatial SVC). VP8/H.264 use explicit simulcast layers instead.
    pub(super) fn svc_for(
        self,
        is_screen: bool,
        height: u32,
        max_framerate: f64,
    ) -> Option<String> {
        match self {
            PublishCodec::Vp9 => {
                if is_screen || max_framerate >= 120.0 || height <= 360 {
                    Some("L1T3".to_string())
                } else if height <= 720 {
                    Some("L2T3_KEY".to_string())
                } else {
                    Some("L3T3_KEY".to_string())
                }
            }
            PublishCodec::Vp8 | PublishCodec::H264 => None,
        }
    }
}

/// How the screen share is published.
#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenOptions {
    pub width: u32,
    pub height: u32,
    pub max_bitrate: u64,
    pub max_framerate: f64,
    pub simulcast: bool,
    #[serde(default)]
    pub codec: PublishCodec,
    #[serde(default)]
    pub degradation_preference: Option<PublishDegradationPreference>,
}

/// The screen share's publish options. With simulcast it adds a 720p backup
/// layer when `height > 720`, or a 360p backup layer when `360 < height <= 720`,
/// and avoids duplicating a 720p layer on 720p shares.
pub(super) fn screen_publish_options(opts: &ScreenOptions) -> TrackPublishOptions {
    let scalability_mode = opts.codec.svc_for(true, opts.height, opts.max_framerate);
    let simulcast = opts.simulcast && scalability_mode.is_none();
    let simulcast_layers = if !simulcast {
        None
    } else if opts.height > 720 {
        Some(vec![VideoPreset {
            width: 1280,
            height: 720,
            encoding: VideoEncoding {
                max_bitrate: 1_200_000,
                max_framerate: 15.0,
            },
        }])
    } else if opts.height > 360 {
        Some(vec![VideoPreset {
            width: 640,
            height: 360,
            encoding: VideoEncoding {
                max_bitrate: 450_000,
                max_framerate: 15.0,
            },
        }])
    } else {
        None
    };
    TrackPublishOptions {
        source: TrackSource::Screenshare,
        simulcast,
        scalability_mode,
        simulcast_layers,
        video_encoding: Some(VideoEncoding {
            max_bitrate: opts.max_bitrate,
            max_framerate: opts.max_framerate,
        }),
        video_codec: opts.codec.video_codec(),
        video_encoder: encoder_backend_for(opts.codec),
        degradation_preference: Some(opts.degradation_preference.map_or(
            DegradationPreference::MaintainFramerate,
            PublishDegradationPreference::to_rtc,
        )),
        ..Default::default()
    }
}

/// How the camera is published.
#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraOptions {
    pub width: u32,
    pub height: u32,
    pub max_bitrate: u64,
    pub max_framerate: f64,
    pub simulcast: bool,
    #[serde(default)]
    pub codec: PublishCodec,
}

/// The camera's publish options.
pub(super) fn camera_publish_options(opts: &CameraOptions) -> TrackPublishOptions {
    let scalability_mode = opts.codec.svc_for(false, opts.height, opts.max_framerate);
    let simulcast = opts.simulcast && scalability_mode.is_none();
    let layer = |width, height, max_bitrate, max_framerate| VideoPreset {
        width,
        height,
        encoding: VideoEncoding {
            max_bitrate,
            max_framerate,
        },
    };
    TrackPublishOptions {
        source: TrackSource::Camera,
        simulcast,
        scalability_mode,
        simulcast_layers: (simulcast && opts.height > 720).then(|| {
            vec![
                layer(640, 360, 450_000, 20.0),
                layer(1280, 720, 1_700_000, 30.0),
            ]
        }),
        video_encoding: Some(VideoEncoding {
            max_bitrate: opts.max_bitrate,
            max_framerate: opts.max_framerate,
        }),
        video_codec: opts.codec.video_codec(),
        video_encoder: encoder_backend_for(opts.codec),
        ..Default::default()
    }
}

pub fn process_threads() -> usize {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| {
            s.lines()
                .find_map(|l| l.strip_prefix("Threads:"))
                .and_then(|v| v.trim().parse().ok())
        })
        .unwrap_or(0)
}

/// The screen share's audio publish options, the web path's
/// `SCREENSHARE_AUDIO_PUBLISH` (screenShare.ts): no DTX, 128 kbps
/// (`musicHighQualityStereo`) and no RED, which livekit-client leaves off for
/// a stereo track and the Rust SDK forces off under E2EE anyway.
///
/// `stereo` is the flag of the vendored livekit crate
/// (`vendor/livekit/OWNCORD-PATCH.md`): it makes the SFU's publisher answer
/// carry `stereo=1`, so the encoder is built with two channels instead of
/// downmixing the share to mono. The mic, camera and screen video options
/// leave it off.
pub(super) fn screen_audio_publish_options() -> TrackPublishOptions {
    TrackPublishOptions {
        source: TrackSource::ScreenshareAudio,
        dtx: false,
        red: false,
        audio_encoding: Some(livekit::options::audio::MUSIC_HIGH_QUALITY_STEREO.encoding),
        stereo: true,
        ..Default::default()
    }
}

/// The track name of the music share. It goes out as `ScreenshareAudio`
/// (so the server needs no change), and a listener tells it from a screen
/// share's sound by this name.
pub const MUSIC_TRACK_NAME: &str = "music";

/// The source the share audio feeds: 48 kHz stereo, unbuffered (the capture
/// thread paces it).
pub fn screen_audio_source() -> NativeAudioSource {
    NativeAudioSource::new(AudioSourceOptions::default(), 48_000, 2, 0)
}

/// The microphone's publish options: the channel's configured bitrate
/// (`voice_config`, the web path's `audioPreset`), or the SDK's own default
/// (48 kbps) when no config reached the client.
pub(super) fn mic_publish_options(bitrate: Option<u64>) -> TrackPublishOptions {
    TrackPublishOptions {
        source: TrackSource::Microphone,
        audio_encoding: bitrate.map(|max_bitrate| AudioEncoding { max_bitrate }),
        ..Default::default()
    }
}
