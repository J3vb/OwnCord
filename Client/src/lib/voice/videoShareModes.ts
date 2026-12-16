/**
 * Stream mode presets (Crisp Desktop/Text vs Smooth Game/Motion), tuned bitrates,
 * degradation preferences, content hints and simulcast backup-layer rules.
 * Re-exported by `videoPresets.ts` and `screenShare.ts`.
 */

import { VideoPreset } from "livekit-client";
import { loadPref, savePref } from "@lib/prefs/preferences";
import { offeredShareFps } from "@lib/voice/shareFps";

export type StreamQuality = "low" | "medium" | "high" | "source";
export type ScreenShareMode = "detail" | "motion";

export const SCREEN_SHARE_MODE_PREF = "screenShareMode";

/** Saved "Send a backup copy" choice: whether a screen share also encodes
 *  a lower layer for viewers on a weak link. */
export const SCREEN_SHARE_BACKUP_LAYER_PREF = "screenShareBackupLayer";

/** Saved "Capture mouse cursor" choice: whether screen shares include the cursor. */
export const SCREEN_SHARE_CURSOR_PREF = "screenShareCursor";

/** Saved "Use the Windows share picker" choice: share through Windows' own
 *  picker instead of OwnCord's list of screens and windows. */
export const SCREEN_SHARE_WINDOWS_PICKER_PREF = "screenShareWindowsPicker";

/** Tuned bitrates for Crisp Text/UI (`detail`) at 30 fps. */
const DETAIL_BITRATES_30: Record<StreamQuality, number> = {
  low: 1_000_000,
  medium: 1_800_000,
  high: 3_000_000,
  source: 5_500_000,
};

/** Tuned bitrates for Smooth Game/Motion (`motion`) at <= 30 fps. */
const MOTION_BITRATES_30: Record<StreamQuality, number> = {
  low: 1_500_000,
  medium: 3_000_000,
  high: 5_000_000,
  source: 10_000_000,
};

/** Tuned bitrates for Smooth Game/Motion (`motion`) at 60 fps. */
const MOTION_BITRATES_60: Record<StreamQuality, number> = {
  low: 2_250_000,
  medium: 4_500_000,
  high: 7_500_000,
  source: 11_000_000,
};

/** Tuned bitrates for Smooth Game/Motion (`motion`) at 120 fps. */
const MOTION_BITRATES_120: Record<StreamQuality, number> = {
  low: 3_000_000,
  medium: 6_000_000,
  high: 12_000_000,
  source: 15_000_000,
};

/** The screen share's lower backup layer for >720p shares: 720p at 15 fps and
 *  1.2 Mbps leaves most of the budget for the top layer while keeping text readable. */
export const SCREENSHARE_SIMULCAST_LAYERS: readonly VideoPreset[] = [
  new VideoPreset(1280, 720, 1_200_000, 15),
];

/** Lower backup layer for <=720p shares (360p 15 fps) so 720p never advertises a
 *  redundant 720p duplicate layer. */
export const SCREENSHARE_LOWRES_SIMULCAST_LAYERS: readonly VideoPreset[] = [
  new VideoPreset(640, 360, 450_000, 15),
];

export function screenShareSimulcastLayers(quality: StreamQuality): readonly VideoPreset[] {
  return quality === "medium" ? SCREENSHARE_LOWRES_SIMULCAST_LAYERS : SCREENSHARE_SIMULCAST_LAYERS;
}

export function loadQuality(key: string, fallback: StreamQuality): StreamQuality {
  const saved = loadPref<string>(key, fallback);
  if (saved === "low" || saved === "medium" || saved === "high" || saved === "source") return saved;
  return fallback;
}

/** The saved stream mode (`detail` for Crisp Desktop / Text by default). */
export function getScreenShareMode(): ScreenShareMode {
  return loadPref<string>(SCREEN_SHARE_MODE_PREF, "detail") === "motion" ? "motion" : "detail";
}

/** The camera's quality: 720p by default (half the encode CPU of 1080p, and a
 *  720p tile is what a grid shows). It keeps the `streamQuality` key it shared
 *  with the screen share before the two were split, so a saved choice carries
 *  over. */
export function getCameraQuality(): StreamQuality {
  return loadQuality("streamQuality", "medium");
}

/** The screen share's quality: Crisp Desktop defaults to 1080p (`high`),
 *  Smooth Game defaults to 720p (`medium`) unless explicitly saved. */
export function getScreenShareQuality(mode: ScreenShareMode = getScreenShareMode()): StreamQuality {
  return loadQuality("screenShareQuality", mode === "detail" ? "high" : "medium");
}

/** Saved screen share FPS preference: 30 by default in `detail` mode,
 *  60 by default in `motion` mode unless explicitly saved. */
export function getScreenShareFps(mode: ScreenShareMode = getScreenShareMode()): number {
  return offeredShareFps(loadPref<number>("screenShareFps", mode === "motion" ? 60 : 30));
}

/** Effective capture/publish frame rate for a quality + fps preference. */
export function getEffectiveScreenShareFps(quality: StreamQuality, fps: number): number {
  if (fps === 15 || fps === 60 || fps === 120) return fps;
  return quality === "low" ? 5 : 30;
}

export function getScreenShareMaxBitrate(
  quality: StreamQuality,
  fps: number,
  mode: ScreenShareMode = getScreenShareMode(),
): number {
  if (mode === "detail") {
    const multiplier = fps === 15 ? 0.75 : fps === 60 ? 1.35 : fps === 120 ? 1.75 : 1;
    return Math.round(DETAIL_BITRATES_30[quality] * multiplier);
  }
  if (fps === 120) return MOTION_BITRATES_120[quality];
  if (fps === 60) return MOTION_BITRATES_60[quality];
  const base = MOTION_BITRATES_30[quality];
  return fps === 15 ? Math.round(base * 0.75) : base;
}

/** WebRTC degradation preference: Crisp Desktop keeps resolution sharp (`maintain-resolution`)
 *  while Smooth Game keeps motion fluid (`maintain-framerate`). */
export function screenShareDegradation(
  mode: ScreenShareMode = getScreenShareMode(),
): RTCDegradationPreference {
  return mode === "detail" ? "maintain-resolution" : "maintain-framerate";
}

/** Track `contentHint` for a quality and stream mode. */
export function screenShareContentHint(
  quality: StreamQuality,
  mode: ScreenShareMode = getScreenShareMode(),
): "detail" | "motion" | undefined {
  if (mode === "detail") return "detail";
  return quality === "low" ? undefined : "motion";
}

/** Whether a screen share sends a lower backup simulcast layer. Defaults on for
 *  >720p (`high` / `source`) Smooth Motion shares so grid/thumbnail viewers do
 *  not need to pull 8-12 Mbps; explicit preference always overrides. */
export function getScreenShareBackupLayer(
  mode: ScreenShareMode = getScreenShareMode(),
  quality?: StreamQuality,
): boolean {
  const saved = loadPref<boolean | null>(SCREEN_SHARE_BACKUP_LAYER_PREF, null);
  if (typeof saved === "boolean") return saved;
  const effectiveQuality = quality ?? getScreenShareQuality(mode);
  return mode === "motion" && (effectiveQuality === "high" || effectiveQuality === "source");
}

/** On by default: whether screen shares include the mouse cursor. */
export function getScreenShareCursor(): boolean {
  return loadPref<boolean>(SCREEN_SHARE_CURSOR_PREF, true) !== false;
}

export function saveScreenShareCursor(enabled: boolean): void {
  savePref(SCREEN_SHARE_CURSOR_PREF, enabled);
}

/** Off by default: OwnCord's own list is one step, Windows' picker two. */
export function getUseWindowsSharePicker(): boolean {
  return loadPref<boolean>(SCREEN_SHARE_WINDOWS_PICKER_PREF, false) === true;
}

/** Whether an H.264/VP8 share at `quality`, `fps`, and `mode` publishes a
 *  lower backup layer. */
export function isScreenShareSimulcast(
  quality: StreamQuality,
  fps: number,
  mode: ScreenShareMode = getScreenShareMode(),
): boolean {
  if (!getScreenShareBackupLayer(mode, quality)) return false;
  return quality === "medium" || ((quality === "high" || quality === "source") && fps !== 120);
}
