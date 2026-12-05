// The microphone capture request: the browser processing and the chosen input
// device, shared by the call, its restarts and the settings meter.

import { loadPref } from "@lib/prefs/preferences";

/**
 * The browser processing every microphone capture asks for: the three saved
 * toggles, and voice isolation explicitly off. The room passes this as its
 * audioCaptureDefaults, so a join, rejoin or unmute asks for exactly what a
 * settings toggle does; without the explicit `false` livekit-client's own
 * capture defaults add `voiceIsolation: true`, a platform voice effect
 * (Windows, macOS) that Settings never shows and that a toggle then drops.
 */
export function micProcessingOptions(): {
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  voiceIsolation: boolean;
} {
  return {
    echoCancellation: loadPref("echoCancellation", true),
    noiseSuppression: loadPref("noiseSuppression", true),
    autoGainControl: loadPref("autoGainControl", true),
    voiceIsolation: false,
  };
}

/**
 * The microphone capture request: the processing and the chosen input
 * device. A restart takes the whole request, so one that names no device
 * reopens the system default; the settings meter uses the same request so it
 * measures what the call captures. The device is `exact`, as in
 * switchActiveDevice: Chromium resolves a merely preferred device id to the
 * default device. `onDefault` swaps a saved device for the system default,
 * for a retry while that device is unplugged (the pref keeps it).
 */
export function micCaptureOptions(onDefault = false): ReturnType<typeof micProcessingOptions> & {
  deviceId?: { exact: string } | string;
} {
  const deviceId = loadPref<string>("audioInputDevice", "");
  return {
    ...micProcessingOptions(),
    ...(deviceId === "" ? {} : { deviceId: onDefault ? "default" : { exact: deviceId } }),
  };
}

/** True when a capture request failed because its exact device is not
 *  there (unplugged), so a retry with `micCaptureOptions(true)` can help. */
export function isMissingDeviceError(err: unknown, options: { deviceId?: unknown }): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  return (
    options.deviceId !== undefined && (name === "OverconstrainedError" || name === "NotFoundError")
  );
}

export function enhancedNoiseSuppressionEnabled(): boolean {
  return loadPref("noiseSuppression", true) && loadPref("enhancedNoiseSuppression", false);
}
