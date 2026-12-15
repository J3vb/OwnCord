/**
 * Which tracks come from the app's own Windows capture
 * (`hostCaptureTrack.ts`). A leaf of its own, so the share code that only asks
 * does not load the capture.
 */

const hostTracks = new WeakSet<MediaStreamTrack>();

export function markHostCaptureTrack(track: MediaStreamTrack): void {
  hostTracks.add(track);
}

/** Whether `track` comes from the app's own capture. */
export function isHostCaptureTrack(track: MediaStreamTrack | undefined): boolean {
  return track !== undefined && hostTracks.has(track);
}
