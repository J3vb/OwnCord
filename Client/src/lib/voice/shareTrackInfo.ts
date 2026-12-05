// What a share whose picture our own code draws is capturing. The Linux
// native share's track (`features/voice/native/screenTrack.ts`) is a canvas
// capture of its preview, which carries no `displaySurface` and only the
// preview's size; the host knows the source and the capture's real size, so
// the share registers them here and the share card and tile read them first.
// A leaf, like `videoSurface.ts`.

export interface ShareTrackInfo {
  /** The kind of source, or null where the capture does not say (the
   *  Wayland portal picks it out of our sight). */
  readonly surface: "monitor" | "window" | null;
  /** The window's title, or null. */
  readonly title: string | null;
  /** The capture's height and frame rate. */
  readonly height: number;
  readonly fps: number;
}

const infos = new WeakMap<MediaStreamTrack, ShareTrackInfo>();

/** `track` carries the share `info` describes (again, after a change). */
export function describeShareTrack(track: MediaStreamTrack, info: ShareTrackInfo): void {
  infos.set(track, info);
}

/** What `track`'s share captures, or undefined for a browser capture track. */
export function shareTrackInfo(track: MediaStreamTrack | undefined): ShareTrackInfo | undefined {
  return track === undefined ? undefined : infos.get(track);
}
