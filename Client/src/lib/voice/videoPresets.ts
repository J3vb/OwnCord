/** Camera and screen-share quality presets, publish options and saved quality, re-exported by screenShare.ts. */

import {
  type VideoCaptureOptions,
  VideoPresets,
  VideoPreset,
  type TrackPublishOptions,
  Track,
  type AudioCaptureOptions,
  AudioPresets,
  type ScreenShareCaptureOptions,
  ScreenSharePresets,
} from "livekit-client";
import { shareMotionArm, getShareMotionPolicy } from "./shareFlags";
import type { PublishCodec } from "../../features/voice/videoCodec";
import { budgetedRate, shareBudgetFitsLayers } from "./videoBudget";
import {
  getEffectiveScreenShareFps,
  getScreenShareCursor,
  getScreenShareMaxBitrate,
  getScreenShareMode,
  isScreenShareSimulcast,
  screenShareContentHint,
  screenShareDegradation,
  screenShareSimulcastLayers,
  type ScreenShareMode,
  type StreamQuality,
} from "./videoShareModes";

export { budgetedRate } from "./videoBudget";
export {
  type StreamQuality,
  type ScreenShareMode,
  SCREEN_SHARE_MODE_PREF,
  SCREEN_SHARE_BACKUP_LAYER_PREF,
  SCREEN_SHARE_CURSOR_PREF,
  SCREEN_SHARE_WINDOWS_PICKER_PREF,
  getScreenShareMode,
  getCameraQuality,
  getScreenShareQuality,
  getScreenShareFps,
  getEffectiveScreenShareFps,
  getScreenShareMaxBitrate,
  screenShareDegradation,
  getScreenShareBackupLayer,
  getScreenShareCursor,
  saveScreenShareCursor,
  getUseWindowsSharePicker,
  isScreenShareSimulcast,
} from "./videoShareModes";

/** Historical base bitrates kept for contract/admin calculation parity
 *  (`source` 10_000_000 is coupled to Server/admin/static/js/server.js).
 *  @public */
export const SCREENSHARE_PUBLISH_BITRATES: Record<StreamQuality, number> = {
  low: 1_500_000,
  medium: 3_000_000,
  high: 6_000_000,
  source: 10_000_000,
};

// ---------------------------------------------------------------------------
// Stream quality presets
// ---------------------------------------------------------------------------

export const CAMERA_PRESETS: Record<StreamQuality, VideoCaptureOptions> = {
  low: { resolution: { ...VideoPresets.h360.resolution, frameRate: 15 } },
  medium: { resolution: { ...VideoPresets.h720.resolution, frameRate: 30 } },
  high: { resolution: { ...VideoPresets.h1080.resolution, frameRate: 30 } },
  source: { resolution: { width: 3840, height: 2160, frameRate: 30 } },
};

export const CAMERA_PUBLISH_BITRATES: Record<StreamQuality, number> = {
  low: 600_000,
  medium: 1_700_000,
  high: 4_000_000,
  source: 8_000_000,
};

/** A 1080p camera's lower layers (the SDK adds the full-resolution one on
 *  top). Its default 180p/360p pair leaves a viewer on a 1-3 Mbps link a
 *  blurry 360p picture with stalls when a 720p layer would fit. Only the high
 *  preset needs it: the 720p preset's own default layers already end at 360p
 *  below it. Mirrored by `camera_publish_options` in native_voice/session.rs. */
export function cameraSimulcastLayers(quality: StreamQuality): VideoPreset[] | undefined {
  return quality === "high" ? [VideoPresets.h360, VideoPresets.h720] : undefined;
}

/** The simulcast / SVC part of a video publish's options.
 *  VP9 cameras use single-stream spatial SVC (`L2T3_KEY` for 720p, `L3T3_KEY`
 *  for 1080p/4K, `L1T3` at 120fps / low). VP9 screen shares use `L1T3` (one
 *  stream by default, or one `L1T3` per rid when the backup layer is enabled)
 *  because Chromium/libwebrtc VP9 screenshare encoders stall on multi-spatial
 *  SVC. VP8/H.264/H.265 use explicit simulcast layers. */
export function videoLayerOptions(
  kind: "camera" | "screen",
  codec: PublishCodec,
  quality: StreamQuality,
  fps: number,
  budget = 0,
  mode: ScreenShareMode = getScreenShareMode(),
): Pick<
  TrackPublishOptions,
  "simulcast" | "scalabilityMode" | "videoSimulcastLayers" | "screenShareSimulcastLayers"
> {
  if (kind === "screen") {
    const simulcast = isScreenShareSimulcast(quality, fps, mode) && shareBudgetFitsLayers(budget);
    return {
      simulcast,
      ...(codec === "vp9" ? { scalabilityMode: "L1T3" as const } : {}),
      ...(simulcast
        ? { screenShareSimulcastLayers: [...screenShareSimulcastLayers(quality)] }
        : {}),
    };
  }
  if (codec === "vp9") {
    if (fps >= 120 || quality === "low") {
      return { simulcast: false, scalabilityMode: "L1T3" };
    }
    return {
      simulcast: true,
      scalabilityMode: quality === "medium" ? "L2T3_KEY" : "L3T3_KEY",
    };
  }
  const layers = cameraSimulcastLayers(quality);
  return {
    simulcast: quality !== "source",
    ...(layers ? { videoSimulcastLayers: layers } : {}),
  };
}

/** The camera's frame-rate cap: 15 fps at the low preset, else 30. */
export function cameraMaxFramerate(quality: StreamQuality): number {
  return quality === "low" ? 15 : 30;
}

/** The camera's video publish options for `codec`, under `budget` bits per
 *  second (0 = none). One factory for the first publish and for the live codec
 *  switch, so the two cannot drift. */
export function cameraPublishOptions(
  codec: PublishCodec,
  quality: StreamQuality,
  budget = 0,
): TrackPublishOptions {
  const maxFramerate = cameraMaxFramerate(quality);
  return {
    source: Track.Source.Camera,
    ...videoLayerOptions("camera", codec, quality, maxFramerate),
    videoEncoding: {
      maxBitrate: budgetedRate(CAMERA_PUBLISH_BITRATES[quality], budget),
      maxFramerate,
    },
    videoCodec: codec,
  };
}

/** Screen-share audio: capture it, but exclude OwnCord's own playback from the
 *  captured stream. */
const SCREENSHARE_AUDIO: AudioCaptureOptions = {
  restrictOwnAudio: true,
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 2,
};

/** Publish options for the screen-share audio track. */
export const SCREENSHARE_AUDIO_PUBLISH: TrackPublishOptions = {
  dtx: false,
  forceStereo: true,
  audioPreset: AudioPresets.musicHighQualityStereo,
};

export const SCREENSHARE_PRESETS: Record<StreamQuality, ScreenShareCaptureOptions> = {
  low: { audio: SCREENSHARE_AUDIO, resolution: ScreenSharePresets.h720fps5.resolution },
  medium: {
    audio: SCREENSHARE_AUDIO,
    resolution: ScreenSharePresets.h720fps30.resolution,
    contentHint: "motion",
  },
  high: {
    audio: SCREENSHARE_AUDIO,
    resolution: ScreenSharePresets.h1080fps30.resolution,
    contentHint: "motion",
  },
  source: { audio: SCREENSHARE_AUDIO, contentHint: "motion" }, // no resolution cap — use native source resolution
};

/** The share's video publish options for `codec` (`fps` is the saved choice,
 *  30 meaning the quality's own rate), under `budget` bits per second (0 =
 *  none). One factory for the first publish and for the live codec switch. */
export function screenVideoPublishOptions(
  codec: PublishCodec,
  quality: StreamQuality,
  fps: number,
  budget = 0,
  mode: ScreenShareMode = getScreenShareMode(),
): TrackPublishOptions {
  const effectiveFps = getEffectiveScreenShareFps(quality, fps);
  return {
    source: Track.Source.ScreenShare,
    ...videoLayerOptions("screen", codec, quality, fps, budget, mode),
    screenShareEncoding: {
      maxBitrate: budgetedRate(getScreenShareMaxBitrate(quality, fps, mode), budget),
      maxFramerate: effectiveFps,
    },
    videoCodec: codec,
    degradationPreference:
      shareMotionArm(getShareMotionPolicy()).degradation ?? screenShareDegradation(mode),
  };
}

/** Capture options for a quality with the fps and stream mode applied. */
export function getScreenShareCaptureOptions(
  quality: StreamQuality,
  fps: number,
  mode: ScreenShareMode = getScreenShareMode(),
): ScreenShareCaptureOptions {
  const arm = shareMotionArm(getShareMotionPolicy());
  const contentHint = arm.contentHint ?? screenShareContentHint(quality, mode);
  const options = baseScreenShareCaptureOptions(quality, fps);
  return contentHint === undefined ? options : { ...options, contentHint };
}

/** Apply `contentHint` to `track`. VP9 screen shares stay on `"motion"`
 *  (matching livekit-client's own guard) because Chromium's VP9 screencast
 *  encoder throttles `"detail"` shares down to ~5 fps. */
export function applyScreenShareContentHint(
  track: MediaStreamTrack,
  options: ScreenShareCaptureOptions,
  codec?: PublishCodec,
): void {
  if (!("contentHint" in track)) return;
  if (codec === "vp9" && options.contentHint === "detail") {
    track.contentHint = "motion";
    return;
  }
  track.contentHint = options.contentHint ?? "";
}

type ScreenVideoConstraints = NonNullable<Exclude<ScreenShareCaptureOptions["video"], boolean>> & {
  frameRate?: number;
  cursor?: "never";
};

function baseScreenShareCaptureOptions(
  quality: StreamQuality,
  fps: number,
): ScreenShareCaptureOptions {
  const preset = SCREENSHARE_PRESETS[quality];
  const effectiveFps = getEffectiveScreenShareFps(quality, fps);
  const cursorOff = !getScreenShareCursor();
  if (preset.resolution === undefined) {
    const video: ScreenVideoConstraints = cursorOff
      ? { frameRate: effectiveFps, cursor: "never" }
      : { frameRate: effectiveFps };
    return {
      ...preset,
      resolution: { width: 0, height: 0, frameRate: effectiveFps },
      video,
    };
  }
  const video: ScreenVideoConstraints | undefined = cursorOff ? { cursor: "never" } : undefined;
  return {
    ...preset,
    resolution: { ...preset.resolution, frameRate: effectiveFps },
    ...(video !== undefined ? { video } : {}),
  };
}
