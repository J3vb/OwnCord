/**
 * A remote camera in a mocked run. There is no LiveKit, so the remote stream is
 * a canvas capture handed to the app's own remote-video callback, caught on its
 * way in through the dev server's module graph (see support/devGraph.ts).
 */
import type { Page } from "@playwright/test";

type Win = Window & {
  __remoteVideo?: (userId: number, stream: MediaStream, isScreenshare: boolean) => void;
  __remoteVideoRemoved?: (userId: number, isScreenshare: boolean) => void;
};

/**
 * Catch the remote-video callbacks MainPage registers on mount. Call after the
 * page has loaded and before the main page mounts. False when the dev server's
 * module cannot be reached (the production preview): pass it to `requireDevGraph`.
 */
export async function hookRemoteVideo(page: Page): Promise<boolean> {
  return page.evaluate(async (url) => {
    let mod;
    try {
      mod = await import(/* @vite-ignore */ url);
    } catch {
      return false;
    }
    const proto = mod.RemoteTracks.prototype;
    const setVideo = proto.setOnRemoteVideo;
    const setRemoved = proto.setOnRemoteVideoRemoved;
    proto.setOnRemoteVideo = function (cb: never) {
      (window as Win).__remoteVideo = cb;
      return setVideo.call(this, cb);
    };
    proto.setOnRemoteVideoRemoved = function (cb: never) {
      (window as Win).__remoteVideoRemoved = cb;
      return setRemoved.call(this, cb);
    };
    return true;
  }, "/src/features/voice/remoteTracks.ts");
}

/** `userId`'s camera (or screen) arrives: a moving canvas, as a MediaStream. Returns its video track id. */
export async function deliverRemoteStream(
  page: Page,
  userId: number,
  isScreenshare = false,
): Promise<string> {
  return page.evaluate(
    ([id, share]) => {
      // A moving picture, so playback after a move is observable.
      const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 180 });
      const pen = canvas.getContext("2d")!;
      let hue = 0;
      const paint = (): void => {
        pen.fillStyle = `hsl(${hue++ % 360} 80% 50%)`;
        pen.fillRect(0, 0, 320, 180);
      };
      paint();
      window.setInterval(paint, 50);
      const stream = canvas.captureStream(20);
      (window as Win).__remoteVideo!(id, stream, share);
      return stream.getVideoTracks()[0]!.id;
    },
    [userId, isScreenshare] as const,
  );
}

/** The `<video>` elements in the page whose stream carries `trackId`: where the track is attached. */
export async function videosCarrying(
  page: Page,
  trackId: string,
): Promise<{ inside: string; paused: boolean; connected: boolean }[]> {
  return page.evaluate((id) => {
    const where = (el: Element): string => {
      for (const t of ["deck-dm-popup-callstrip", "dm-call-panel", "chat-area"]) {
        if (el.closest(`[data-testid='${t}']`) !== null) return t;
      }
      return "elsewhere";
    };
    return Array.from(document.querySelectorAll("video"))
      .filter((v) => (v.srcObject as MediaStream | null)?.getVideoTracks()[0]?.id === id)
      .map((v) => ({ inside: where(v), paused: v.paused, connected: v.isConnected }));
  }, trackId);
}

/** Whether the first `<video>` carrying `trackId` is playing: a stream moved between hosts must not be left paused. */
export async function isPlaying(page: Page, trackId: string): Promise<boolean> {
  const [first] = await videosCarrying(page, trackId);
  return first !== undefined && !first.paused;
}
