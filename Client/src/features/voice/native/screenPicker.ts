// The Linux screen-share source picker. The web path gets the browser's own
// getDisplayMedia picker; the native path picks here, from the host's
// enumeration (`NativeVoice.screenSources`): screens and windows, each shown
// with a thumbnail of what would be shared, so the user sees it before
// sharing starts. On Wayland the host cannot enumerate anything — the
// desktop portal's dialog is the picker (and the consent) — so the dialog
// shows only the quality step and hands "portal" to the host.
//
// The dialog itself lives in the UI layer (`features/voice/ScreenSharePicker.ts`).
// This module is a lower layer and must not import a component, so
// the UI registers the dialog through `screenPickerSlot.ts` — the same
// injection shape as `stores/readState.ts`'s `setMarkReadSender` — and this
// module adapts the dialog's result to the host capture and the shared publish
// settings, so the per-share quality the user picked drives both. With no
// picker registered (a headless run) a share resolves to null, i.e. cancelled.
import { desktop } from "../../../platform/desktop";
import {
  getEffectiveScreenShareFps,
  getScreenShareCaptureOptions,
  getScreenShareFps,
  getScreenShareMaxBitrate,
  getScreenShareMode,
  getScreenShareQuality,
  isScreenShareSimulcast,
  screenShareDegradation,
  type ScreenShareMode,
  type StreamQuality,
} from "../screenShare";
import type {
  NativeVoiceScreenCapture,
  NativeVoiceScreenSource,
  NativeVoiceScreenSources,
} from "../../../platform/contracts/nativeVoice";
import { getScreenSourcePicker, screenPickGuard } from "./screenPickerSlot";
import { captureOptions } from "./screenTrack";

/** What a quality and frame-rate choice means for a native share: the host
 *  capture's pacing and size cap, and the publish encoding. One mapping for the
 *  picker's pick and for a live quality change. */
export interface ScreenShareSettings {
  /** Host capture pacing and size cap. */
  capture: NativeVoiceScreenCapture;
  maxBitrate: number;
  maxFramerate: number;
  /** Publish with the lower backup simulcast layer. */
  simulcast: boolean;
  /** WebRTC degradation preference mapped from stream mode. */
  degradationPreference: RTCDegradationPreference;
}

export function shareSettings(
  quality: StreamQuality,
  fps: number,
  mode: ScreenShareMode = getScreenShareMode(),
): ScreenShareSettings {
  return {
    capture: captureOptions(getScreenShareCaptureOptions(quality, fps, mode)),
    maxBitrate: getScreenShareMaxBitrate(quality, fps, mode),
    maxFramerate: getEffectiveScreenShareFps(quality, fps),
    simulcast: isScreenShareSimulcast(quality, fps, mode),
    degradationPreference: screenShareDegradation(mode),
  };
}

/** A confirmed share: the host source to capture, plus what it should be
 *  captured and published at. Resolved once the user presses Go Live. */
export interface ScreenSharePick extends ScreenShareSettings {
  /** A host source id, or "portal" on Wayland. */
  source: string;
  /** The quality, frame-rate and mode choice the settings came from, which the
   *  stream card's controls show and change. */
  quality: StreamQuality;
  fps: number;
  mode: ScreenShareMode;
  /** Share other applications' sound with the picture. Absent when the host
   *  cannot capture it (no PulseAudio-protocol sound server); the Share
   *  audio switch's answer otherwise. */
  audio?: boolean;
  /** The source's kind and title from the listing it was picked from, or
   *  null for the portal's pick. */
  sourceInfo: PickedSourceInfo | null;
}

/** The last confirmed pick, for a share restarted after a reconnect. */
let lastPick: ScreenSharePick | null = null;
/** Set while a restart runs: the next pick is this, with no dialog. */
let restartPick: ScreenSharePick | null = null;

/** What a picked source is, for the share card: its kind and title. */
export type PickedSourceInfo = Pick<NativeVoiceScreenSource, "kind" | "title">;

function sourceInfoIn(listed: NativeVoiceScreenSources, id: string): PickedSourceInfo | null {
  const source = listed.sources.find((s) => s.id === id);
  return source === undefined ? null : { kind: source.kind, title: source.title };
}

/** A Change source pick: the host source id and what it is. */
export interface ChangeSourcePick {
  source: string;
  sourceInfo: PickedSourceInfo | null;
}

export async function armScreenRestart(): Promise<boolean> {
  const pick = lastPick;
  if (pick === null || pick.source === "portal") return false;
  const listed = await desktop.nativeVoice.screenSources();
  if (!listed.sources.some((s) => s.id === pick.source)) return false;
  restartPick = pick;
  return true;
}

export function disarmScreenRestart(): void {
  restartPick = null;
}

/** Resolve the source to share and its settings, or null when the user closed
 *  the picker. */
export async function pickScreenSource(): Promise<ScreenSharePick | null> {
  if (restartPick !== null) {
    const pick = restartPick;
    restartPick = null;
    return pick;
  }
  const showPicker = getScreenSourcePicker();
  if (showPicker === null) return null;
  const cancelled = screenPickGuard();
  const listed = await desktop.nativeVoice.screenSources();
  if (cancelled()) return null;
  const defaultMode = getScreenShareMode();
  const pick = await showPicker({
    cancelled,
    sources: listed.sources,
    portal: listed.portal,
    audioAvailable: listed.audio,
    defaultQuality: getScreenShareQuality(defaultMode),
    defaultFps: getScreenShareFps(defaultMode),
    defaultMode,
  });
  if (pick === null) return null;
  const mode = pick.mode ?? defaultMode;
  lastPick = {
    source: pick.source,
    sourceInfo: sourceInfoIn(listed, pick.source),
    quality: pick.quality,
    fps: pick.fps,
    mode,
    ...shareSettings(pick.quality, pick.fps, mode),
    ...(pick.audio === undefined ? {} : { audio: pick.audio }),
  };
  return lastPick;
}

export async function pickChangeSource(): Promise<ChangeSourcePick | null> {
  const listed = await desktop.nativeVoice.screenSources();
  let source = "portal";
  if (!listed.portal) {
    const showPicker = getScreenSourcePicker();
    if (showPicker === null) return null;
    const defaultMode = getScreenShareMode();
    const pick = await showPicker({
      sources: listed.sources,
      portal: false,
      sourceOnly: true,
      defaultQuality: getScreenShareQuality(defaultMode),
      defaultFps: getScreenShareFps(defaultMode),
      defaultMode,
    });
    if (pick === null) return null;
    source = pick.source;
  }
  return { source, sourceInfo: sourceInfoIn(listed, source) };
}

export function noteChangedSource(pick: ChangeSourcePick): void {
  if (lastPick !== null) lastPick = { ...lastPick, ...pick };
}

export function noteChangedQuality(
  quality: StreamQuality,
  fps: number,
  mode: ScreenShareMode = getScreenShareMode(),
): void {
  if (lastPick !== null)
    lastPick = { ...lastPick, quality, fps, mode, ...shareSettings(quality, fps, mode) };
}
