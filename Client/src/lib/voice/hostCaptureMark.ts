/**
 * Which tracks come from the app's own Windows capture
 * (`hostCaptureTrack.ts`). A leaf of its own, so the share code that only asks
 * does not load the capture.
 */

import { registerSessionReset } from "../net/sessionRegistry";

const hostTracks = new WeakSet<MediaStreamTrack>();
type CursorUpdater = (cursor: boolean) => Promise<void>;
let cursorUpdaters: readonly CursorUpdater[] = [];
// App-lifetime reset hook: clears active host-capture cursor updaters on session teardown.
void registerSessionReset(
  "voice:host-capture-cursor",
  () => {
    cursorUpdaters = [];
  },
  { phase: "voice" },
);

export function markHostCaptureTrack(track: MediaStreamTrack): void {
  hostTracks.add(track);
}

/** Whether `track` comes from the app's own capture. */
export function isHostCaptureTrack(track: MediaStreamTrack | undefined): boolean {
  return track !== undefined && hostTracks.has(track);
}

/** Register a per-track callback that updates cursor capture on a running
 *  Windows host capture track (returns an unregister closure). Supports
 *  overlapping tracks during Change Source without clobbering each other. */
export function registerHostCaptureCursorUpdater(fn: CursorUpdater): () => void {
  cursorUpdaters = [...cursorUpdaters, fn];
  return () => {
    cursorUpdaters = cursorUpdaters.filter((entry) => entry !== fn);
  };
}

/** Push a live cursor preference toggle to all running host capture tracks. */
export function notifyActiveHostCaptureCursor(cursor: boolean): void {
  for (const fn of cursorUpdaters) void fn(cursor).catch(() => undefined);
}
