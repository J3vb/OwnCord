/**
 * The Windows one-step share: OwnCord's own dialog lists the screens and
 * windows the app can capture itself (`platform/contracts/hostCapture.ts`),
 * with pictures that refresh while it is open, and the pick starts that
 * capture directly, so no Windows picker follows. Off when the user chose
 * Windows' own picker in Settings, or when the app cannot capture here; the
 * share then takes the web path as before.
 */

import {
  LocalVideoTrack,
  Track,
  type LocalTrack,
  type ScreenShareCaptureOptions,
} from "livekit-client";
import { desktop } from "../../platform/desktop";
import type { HostCaptureSource } from "../../platform/contracts/hostCapture";
import { isWindowsDesktop, PICKER_DISMISSED } from "@lib/hostOs";
import {
  canBuildHostTrack,
  openHostCaptureTrack,
  type HostShareRequest,
} from "@lib/voice/hostCaptureTrack";
import { getScreenShareCursor, getUseWindowsSharePicker } from "@lib/voice/videoPresets";
import type { ScreenShareMode, StreamQuality } from "@lib/voice/videoPresets";
import { getScreenSourcePicker } from "./native/screenPickerSlot";

/** A source picked in OwnCord's dialog. */
export interface HostSharePick {
  readonly source: string;
  readonly surface: "monitor" | "window";
  readonly quality: StreamQuality;
  readonly fps: number;
  readonly mode?: ScreenShareMode;
  /** The Share audio switch: a screen's sound, or a window's app's sound. */
  readonly audio: boolean;
}

/** Whether a share on this machine goes through OwnCord's own list. It
 *  needs the host's sound capture too (Windows 10 2004 or later): without it
 *  a screen would go out silent, where Windows' picker shares its sound. */
export async function hostShareWanted(): Promise<boolean> {
  if (!isWindowsDesktop() || getUseWindowsSharePicker() || !canBuildHostTrack()) return false;
  const [capture, sound] = await Promise.all([
    desktop.hostCapture.available(),
    desktop.appAudio.available(),
  ]);
  return capture && sound;
}

function surfaceOf(id: string, listed: readonly HostCaptureSource[]): "monitor" | "window" {
  return listed.find((s) => s.id === id)?.kind === "screen" ? "monitor" : "window";
}

/** List with pictures, for the dialog's refresh. */
function relist(): Promise<readonly HostCaptureSource[] | null> {
  return desktop.hostCapture.sources(true);
}

/** Show OwnCord's dialog with the app's own sources. Null when the user
 *  closed it; "unavailable" when nothing could be listed, so the caller can
 *  fall back to the web path. */
export async function pickHostShare(
  quality: StreamQuality,
  fps: number,
  cancelled: () => boolean,
  mode?: ScreenShareMode,
): Promise<HostSharePick | null | "unavailable"> {
  const showPicker = getScreenSourcePicker();
  if (showPicker === null) return "unavailable";
  const listed = await desktop.hostCapture.sources(true);
  if (listed === null || listed.length === 0) return "unavailable";
  if (cancelled()) return null;
  const pick = await showPicker({
    sources: listed,
    portal: false,
    // hostShareWanted made sure the host can capture the sound.
    audioAvailable: true,
    cancelled,
    refresh: relist,
    defaultQuality: quality,
    defaultFps: fps,
    ...(mode === undefined ? {} : { defaultMode: mode }),
  });
  if (pick === null) return null;
  return {
    source: pick.source,
    surface: surfaceOf(pick.source, listed),
    quality: pick.quality,
    fps: pick.fps,
    ...(pick.mode === undefined ? {} : { mode: pick.mode }),
    audio: pick.audio === true,
  };
}

/** Change source on a live host share: only the source is picked. */
async function pickHostChangeSource(): Promise<{
  source: string;
  surface: "monitor" | "window";
}> {
  const showPicker = getScreenSourcePicker();
  const listed = showPicker === null ? null : await desktop.hostCapture.sources(true);
  if (showPicker === null || listed === null || listed.length === 0)
    throw new DOMException(PICKER_DISMISSED, "NotAllowedError");
  const pick = await showPicker({
    sources: listed,
    portal: false,
    sourceOnly: true,
    refresh: relist,
    defaultQuality: "medium",
    defaultFps: 30,
  });
  if (pick === null) throw new DOMException(PICKER_DISMISSED, "NotAllowedError");
  return { source: pick.source, surface: surfaceOf(pick.source, listed) };
}

/** What the capture options ask the host for. Unset is 1080p at 30 fps, as
 *  the web capture's default. */
export function hostRequest(
  source: string,
  surface: "monitor" | "window",
  options: ScreenShareCaptureOptions,
): HostShareRequest {
  const resolution = options.resolution ?? { width: 1920, height: 1080, frameRate: 30 };
  return {
    source,
    surface,
    fps: resolution.frameRate ?? 30,
    maxWidth: resolution.width,
    maxHeight: resolution.height,
    cursor: getScreenShareCursor(),
  };
}

/** The share's tracks for a host capture: its video, as a screen share. */
export async function createHostShareTracks(request: HostShareRequest): Promise<LocalTrack[]> {
  const media = await openHostCaptureTrack(request);
  const video = new LocalVideoTrack(media, undefined, true);
  video.source = Track.Source.ScreenShare;
  return [video];
}

/** Change source's new capture on a host share, at the live share's options. */
export async function createHostChangeTracks(
  options: ScreenShareCaptureOptions,
): Promise<LocalTrack[]> {
  const { source, surface } = await pickHostChangeSource();
  return createHostShareTracks(hostRequest(source, surface, options));
}
