/**
 * The automatic half of streamer mode: on while this device shares its screen
 * (when "Turn on while I share my screen" is on) or while OBS, Streamlabs or
 * XSplit runs (when "Turn on while OBS is running" is on and the host can see
 * other programs).
 *
 * When the last reason goes away, streamer mode stays on for `holdMs` more: a
 * share that drops and comes back during a reconnect, or one missed OBS poll,
 * must not uncover the screen for a moment. A reason that comes back inside
 * the hold cancels it. Switching an automatic setting off is the user's own
 * choice and applies at once.
 *
 * OBS is polled only while its setting is on. A poll that answers after the
 * watcher was stopped, or after the setting was switched off, is dropped.
 */

import { setOwnedTimeout } from "@lib/dom";
import { loadPref, onPrefChange } from "@lib/prefs/preferences";
import {
  STREAMER_AUTO_OBS_PREF,
  STREAMER_AUTO_SHARE_PREF,
  setStreamerModeAuto,
} from "@lib/prefs/streamerMode";
import { voiceStore } from "@stores/voice.store";

export const OBS_POLL_MS = 15_000;
export const AUTO_HOLD_MS = 10_000;

export interface StreamerAutoDeps {
  /** False where other programs cannot be seen (browser, phone). */
  readonly canDetectObs: boolean;
  readonly streamingAppRunning: () => Promise<boolean>;
  readonly holdMs?: number;
  readonly pollMs?: number;
}

const autoShareOn = (): boolean => loadPref<boolean>(STREAMER_AUTO_SHARE_PREF, true) === true;
const autoObsOn = (): boolean => loadPref<boolean>(STREAMER_AUTO_OBS_PREF, true) === true;

export function startStreamerAuto(signal: AbortSignal, deps: StreamerAutoDeps): void {
  if (signal.aborted) return;
  const holdMs = deps.holdMs ?? AUTO_HOLD_MS;
  const pollMs = deps.pollMs ?? OBS_POLL_MS;
  let sharing = voiceStore.getState().localScreenshare;
  let obsRunning = false;
  let active = false;
  let cancelHold: (() => void) | null = null;
  let cancelPoll: (() => void) | null = null;
  let pollGeneration = 0;

  const wanted = (): boolean =>
    (autoShareOn() && sharing) || (deps.canDetectObs && autoObsOn() && obsRunning);

  const setActive = (on: boolean): void => {
    cancelHold?.();
    cancelHold = null;
    active = on;
    setStreamerModeAuto(on);
  };

  const evaluate = (immediate: boolean): void => {
    if (wanted()) {
      setActive(true);
      return;
    }
    if (!active) return;
    if (immediate) {
      setActive(false);
      return;
    }
    if (cancelHold !== null) return;
    cancelHold = setOwnedTimeout(
      signal,
      () => {
        cancelHold = null;
        if (!wanted()) setActive(false);
      },
      holdMs,
    );
  };

  const poll = (): void => {
    cancelPoll = null;
    const generation = ++pollGeneration;
    const answered = (running: boolean): void => {
      if (signal.aborted || generation !== pollGeneration || !autoObsOn()) return;
      obsRunning = running;
      evaluate(false);
      cancelPoll = setOwnedTimeout(signal, poll, pollMs);
    };
    // A failed check reads as "not running" and the polls go on.
    void deps.streamingAppRunning().then(answered, () => answered(false));
  };

  const syncPolling = (): void => {
    cancelPoll?.();
    cancelPoll = null;
    pollGeneration += 1;
    obsRunning = false;
    if (deps.canDetectObs && autoObsOn()) poll();
  };

  const unsubscribe = voiceStore.subscribeSelector(
    (s) => s.localScreenshare,
    (now) => {
      sharing = now;
      evaluate(false);
    },
  );
  signal.addEventListener(
    "abort",
    () => {
      unsubscribe();
      pollGeneration += 1;
      if (active) setStreamerModeAuto(false);
    },
    { once: true },
  );

  onPrefChange(
    [STREAMER_AUTO_SHARE_PREF, STREAMER_AUTO_OBS_PREF],
    (key) => {
      if (key === STREAMER_AUTO_OBS_PREF) syncPolling();
      // Switching a reason off ends it at once; switching one on keeps the hold.
      const switchedOff = !(key === STREAMER_AUTO_OBS_PREF ? autoObsOn() : autoShareOn());
      evaluate(switchedOff);
    },
    signal,
  );

  syncPolling();
  evaluate(false);
}
