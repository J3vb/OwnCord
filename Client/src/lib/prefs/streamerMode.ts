/**
 * Streamer mode: while it is on, the `streamer-mode` class on <html> covers
 * anything tagged `data-sensitive` (server addresses, invite links, IP
 * addresses, 2FA secrets) with a solid bar, and OS notifications leave out
 * who wrote and what. It is on when the user switched it on, or while one of
 * the automatic reasons holds (sharing the screen, OBS running), which
 * `features/streamer-mode/streamerAuto.ts` reports through
 * `setStreamerModeAuto`. Turning the automatic reason off never turns off
 * what the user switched on.
 */

import { loadPref, onPrefChange } from "./preferences";

export const STREAMER_MODE_PREF = "streamerMode";
export const STREAMER_AUTO_SHARE_PREF = "streamerModeAutoShare";
export const STREAMER_AUTO_OBS_PREF = "streamerModeAutoObs";

/** The attribute that marks an element as hidden in streamer mode. */
export const SENSITIVE_ATTR = "data-sensitive";

let autoOn = false;
const listeners = new Set<() => void>();

/** Whether the user switched streamer mode on by hand. */
export function streamerModeManual(): boolean {
  return loadPref<boolean>(STREAMER_MODE_PREF, false) === true;
}

/** Whether an automatic reason holds right now. */
export function streamerModeAuto(): boolean {
  return autoOn;
}

/** Whether streamer mode is in effect, for any reason. */
export function isStreamerModeActive(): boolean {
  return streamerModeManual() || autoOn;
}

/** Write the `streamer-mode` class from the current state. */
export function applyStreamerMode(): void {
  document.documentElement.classList.toggle("streamer-mode", isStreamerModeActive());
}

function changed(): void {
  applyStreamerMode();
  for (const listener of listeners) listener();
}

/** Set by the automatic watcher only. */
export function setStreamerModeAuto(on: boolean): void {
  if (autoOn === on) return;
  autoOn = on;
  changed();
}

/** Called after either the manual or the automatic state changes, until
 *  `signal` aborts. */
export function onStreamerModeChange(listener: () => void, signal: AbortSignal): void {
  if (signal.aborted) return;
  listeners.add(listener);
  signal.addEventListener("abort", () => listeners.delete(listener), { once: true });
}

/** Apply the stored state now and follow the manual switch from here on. */
export function startStreamerMode(signal: AbortSignal): void {
  applyStreamerMode();
  onPrefChange([STREAMER_MODE_PREF], changed, signal);
}

/** Mark an element as hidden in streamer mode. Returns it, for chaining. */
export function markSensitive<T extends Element>(el: T): T {
  el.setAttribute(SENSITIVE_ATTR, "");
  return el;
}

/** @internal Tests only: forget the automatic state and every listener. */
export function resetStreamerModeForTest(): void {
  autoOn = false;
  listeners.clear();
}
