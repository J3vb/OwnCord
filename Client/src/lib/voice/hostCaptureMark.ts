/**
 * Which tracks come from the app's own Windows capture
 * (`hostCaptureTrack.ts`). A leaf of its own, so the share code that only asks
 * does not load the capture.
 */

const hostTracks = new WeakSet<MediaStreamTrack>();
type CursorUpdater = (cursor: boolean) => Promise<void>;
let activeCursorUpdater: CursorUpdater | null = null;

export function markHostCaptureTrack(track: MediaStreamTrack): void {
  hostTracks.add(track);
}

/** Whether `track` comes from the app's own capture. */
export function isHostCaptureTrack(track: MediaStreamTrack | undefined): boolean {
  return track !== undefined && hostTracks.has(track);
}

/** Register a callback that updates cursor capture on the currently running
 *  Windows host capture track (returns an unregister closure). */
export function registerHostCaptureCursorUpdater(fn: CursorUpdater): () => void {
  activeCursorUpdater = fn;
  return () => {
    if (activeCursorUpdater === fn) activeCursorUpdater = null;
  };
}

/** Push a live cursor preference toggle to the running host capture track, if any. */
export function notifyActiveHostCaptureCursor(cursor: boolean): void {
  void activeCursorUpdater?.(cursor).catch(() => undefined);
}
