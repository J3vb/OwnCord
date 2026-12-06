/**
 * The main page's ring and call, for the call's screen on a locked phone
 * (`lockedPhone.ts`, `lockedCallCover.ts`). The page hands them in while it is
 * mounted (`provideLockedCallControls`) and says when the ring changes
 * (`refreshLockedCall`); the screen draws them again on each change. Kept out
 * of `lockedPhone.ts`, which is in the startup chunk.
 */

import type { IncomingCallView } from "./incomingCallScreen";

/** The ring and the call, from the main page. */
export interface LockedCallControls {
  /** The ring up now, as the ring screen shows it, or null. */
  readonly ring: () => Pick<IncomingCallView, "title" | "subtitle"> | null;
  readonly accept: () => void;
  readonly decline: () => void;
  readonly toggleMute: () => void;
  readonly leave: () => void;
}

let controls: LockedCallControls | null = null;
const watchers = new Set<() => void>();

function changed(): void {
  for (const watcher of watchers) watcher();
}

/** What the page handed in, or null with no page mounted. */
export function lockedCallControls(): LockedCallControls | null {
  return controls;
}

/** Hear a change of the ring, or of who provides it, until `signal` aborts. */
export function onLockedCallChange(signal: AbortSignal, redraw: () => void): void {
  if (signal.aborted) return;
  watchers.add(redraw);
  signal.addEventListener("abort", () => watchers.delete(redraw), { once: true });
}

/** The main page's ring and call controls, until `signal` aborts. */
export function provideLockedCallControls(next: LockedCallControls, signal: AbortSignal): void {
  if (signal.aborted) return;
  controls = next;
  changed();
  signal.addEventListener(
    "abort",
    () => {
      if (controls !== next) return;
      controls = null;
      changed();
    },
    { once: true },
  );
}

/** The ring changed: the screen, if it is up, draws it again. */
export function refreshLockedCall(): void {
  changed();
}
