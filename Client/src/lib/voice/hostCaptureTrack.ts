/**
 * A screen share video track fed by the app's own Windows capture
 * (`platform/contracts/hostCapture.ts`). The host writes NV12 frames into
 * three shared buffers and names the newest one on a loopback socket; each
 * becomes a `VideoFrame` written into a `MediaStreamTrackGenerator`, which
 * livekit-client publishes like any share track (same encoder, same E2EE).
 *
 * The track answers like a browser share track: `getSettings` reports its
 * size, frame rate and surface, `applyConstraints` restarts the capture at the
 * new size or rate under the same track, `label` is the source id, `stop`
 * ends the capture, and the share ending on its own (the window closed, the
 * screen went away, the capture failed) stops it with an "ended" event.
 */

import { desktop } from "../../platform/desktop";
import type {
  HostCaptureErrorCode,
  HostCaptureSession,
} from "../../platform/contracts/hostCapture";
import { createLogger } from "../logger";
import { markHostCaptureTrack, registerHostCaptureCursorUpdater } from "./hostCaptureMark";

const log = createLogger("hostCaptureTrack");

/** What a host share captures. */
export interface HostShareRequest {
  readonly source: string;
  readonly surface: "monitor" | "window";
  readonly fps: number;
  /** 0 for the source's own size (within the encoder's limit). */
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly cursor?: boolean;
}

/** The capture could not start; `code` says why. */
export class HostCaptureError extends Error {
  constructor(readonly code: HostCaptureErrorCode) {
    // i18n-exempt: log text, never displayed
    super(`host capture: ${code}`);
    this.name = "HostCaptureError";
  }
}

const MSG_FRAME = 1;
const MSG_ENDED = 2;
const MSG_FAILED = 3;
const MSG_LEN = 32;
const ACK_READY = 1;
const ACK_RELEASE = 2;
const OPEN_WAIT_MS = 5000;

/** The host's NV12 is BT.709 limited range. */
const COLOR_SPACE: VideoColorSpaceInit = {
  primaries: "bt709",
  transfer: "bt709",
  matrix: "bt709",
  fullRange: false,
};

/** Chromium's frame-fed track (not in the DOM typings yet). */
interface TrackGenerator extends MediaStreamTrack {
  readonly writable: WritableStream<VideoFrame>;
}
type GeneratorConstructor = new (init: { kind: "video" }) => TrackGenerator;

function generatorConstructor(): GeneratorConstructor | null {
  const g = (globalThis as { MediaStreamTrackGenerator?: unknown }).MediaStreamTrackGenerator;
  return typeof g === "function" && typeof globalThis.VideoFrame === "function"
    ? (g as GeneratorConstructor)
    : null;
}

/** Whether this webview can build a track from frames. */
export function canBuildHostTrack(): boolean {
  return generatorConstructor() !== null;
}

interface FrameSink {
  /** Frames the generator can still queue: drop when none. */
  room(): boolean;
  write(frame: VideoFrame, width: number, height: number): void;
  end(): void;
}

/** One running capture and its socket. */
interface Feed {
  readonly capture: HostCaptureSession;
  close(): void;
}

function ack(kind: number, slot: number, seq: number): ArrayBuffer {
  const out = new ArrayBuffer(8);
  const view = new DataView(out);
  view.setUint8(0, kind);
  view.setUint8(1, slot);
  view.setUint32(4, seq, true);
  return out;
}

function onFrame(socket: WebSocket, capture: HostCaptureSession, view: DataView, sink: FrameSink) {
  const slot = view.getUint8(1);
  const seq = view.getUint32(8, true);
  const width = view.getUint32(12, true);
  const height = view.getUint32(16, true);
  const buffer = capture.buffers[slot];
  const bytes = (width * height * 3) / 2;
  let frame: VideoFrame | null = null;
  if (buffer !== undefined && sink.room() && bytes > 0 && bytes <= buffer.byteLength) {
    try {
      frame = new VideoFrame(new Uint8Array(buffer, 0, bytes), {
        format: "NV12",
        codedWidth: width,
        codedHeight: height,
        timestamp: Number(view.getBigUint64(24, true)),
        colorSpace: COLOR_SPACE,
      });
    } catch (err) {
      log.debug("Frame dropped", err);
    }
  }
  // The frame holds its own copy: the host may write the slot again.
  socket.send(ack(ACK_RELEASE, slot, seq));
  if (frame !== null) sink.write(frame, width, height);
}

function openSocket(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    const timer = setTimeout(() => {
      socket.close();
      reject(new HostCaptureError("failed"));
    }, OPEN_WAIT_MS);
    socket.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve(socket);
      },
      { once: true },
    );
    socket.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        reject(new HostCaptureError("failed"));
      },
      { once: true },
    );
  });
}

/** Start a capture for `request` and feed its frames to `sink`. */
async function openFeed(request: HostShareRequest, sink: FrameSink): Promise<Feed> {
  const started = await desktop.hostCapture.start({
    source: request.source,
    fps: request.fps,
    maxWidth: request.maxWidth,
    maxHeight: request.maxHeight,
    ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
  });
  if (!started.ok) throw new HostCaptureError(started.code);
  const { capture } = started;
  let socket: WebSocket;
  try {
    socket = await openSocket(capture.url);
  } catch (err) {
    await desktop.hostCapture.stop(capture);
    throw err;
  }
  let closed = false;
  const onMessage = (e: MessageEvent): void => {
    if (!(e.data instanceof ArrayBuffer) || e.data.byteLength !== MSG_LEN) return;
    const view = new DataView(e.data);
    const kind = view.getUint8(0);
    if (kind === MSG_FRAME) onFrame(socket, capture, view, sink);
    else if (kind === MSG_ENDED || kind === MSG_FAILED) {
      log.info("Host capture ended", { failed: kind === MSG_FAILED });
      sink.end();
    }
  };
  const onClose = (): void => {
    if (!closed) sink.end();
  };
  const close = (): void => {
    if (closed) return;
    closed = true;
    socket.removeEventListener("message", onMessage);
    socket.removeEventListener("close", onClose);
    socket.close();
    void desktop.hostCapture.stop(capture);
  };
  socket.addEventListener("message", onMessage);
  socket.addEventListener("close", onClose, { once: true });
  socket.send(ack(ACK_READY, 0, 0));
  return { capture, close };
}

function maxOf(value: ConstrainULong | undefined): number | undefined {
  if (typeof value === "number") return value;
  return value?.max ?? value?.ideal ?? value?.exact;
}

function rateOf(value: ConstrainDouble | undefined): number | undefined {
  if (typeof value === "number") return value;
  return value?.max ?? value?.ideal ?? value?.exact;
}

/** The request `constraints` ask for, from `current`. As in a browser, a
 *  size left out has no cap (the source's own size); a frame rate left out
 *  keeps the running one. */
function requestFor(
  current: HostShareRequest,
  constraints: MediaTrackConstraints | undefined,
): HostShareRequest {
  const width = maxOf(constraints?.width);
  const height = maxOf(constraints?.height);
  const fps = rateOf(constraints?.frameRate);
  return {
    ...current,
    maxWidth: width === undefined ? 0 : Math.round(width),
    maxHeight: height === undefined ? 0 : Math.round(height),
    fps: fps === undefined ? current.fps : Math.max(1, Math.round(fps)),
  };
}

function sameRequest(a: HostShareRequest, b: HostShareRequest): boolean {
  return (
    a.maxWidth === b.maxWidth &&
    a.maxHeight === b.maxHeight &&
    a.fps === b.fps &&
    (a.cursor ?? true) === (b.cursor ?? true)
  );
}

function evenDim(n: number): number {
  return Math.max(2, Math.floor(n / 2) * 2);
}

function fitSize(
  w: number,
  h: number,
  maxW: number,
  maxH: number,
): { width: number; height: number } {
  if (w <= 0 || h <= 0) return { width: w, height: h };
  const sw = maxW > 0 ? maxW / w : 1;
  const sh = maxH > 0 ? maxH / h : 1;
  const scale = Math.min(1, sw, sh);
  return { width: evenDim(w * scale), height: evenDim(h * scale) };
}

/**
 * Start capturing `request` and return its track once the capture runs.
 * Rejects with a `HostCaptureError` when the host cannot capture it.
 */
export async function openHostCaptureTrack(request: HostShareRequest): Promise<MediaStreamTrack> {
  const Generator = generatorConstructor();
  if (Generator === null) throw new HostCaptureError("unavailable");
  const generator = new Generator({ kind: "video" });
  const writer = generator.writable.getWriter();
  const nativeStop = generator.stop.bind(generator);
  let current = request;
  let size = { width: 0, height: 0 };
  let ended = false;
  let feed: Feed | null = null;
  let unregisterCursor: (() => void) | null = null;

  const finish = (dispatch: boolean): void => {
    if (ended) return;
    ended = true;
    unregisterCursor?.();
    unregisterCursor = null;
    feed?.close();
    feed = null;
    writer.close().catch(() => undefined);
    nativeStop();
    if (dispatch) generator.dispatchEvent(new Event("ended"));
  };

  /** A sink for one capture: only the running capture ends the track, not
   *  one that is being started or replaced. */
  const sink = (mine: { feed: Feed | null }): FrameSink => ({
    room: () => !ended && (writer.desiredSize ?? 1) > 0,
    write: (frame, width, height) => {
      size = { width, height };
      writer.write(frame).catch(() => frame.close());
    },
    end: () => {
      if (mine.feed !== null && mine.feed === feed) finish(true);
    },
  });

  const first = { feed: null as Feed | null };
  try {
    first.feed = await openFeed(current, sink(first));
  } catch (err) {
    nativeStop();
    throw err;
  }
  feed = first.feed;
  size = { width: feed.capture.width, height: feed.capture.height };

  const restart = async (next: HostShareRequest): Promise<void> => {
    const fresh = { feed: null as Feed | null };
    const replacement = await openFeed(next, sink(fresh));
    fresh.feed = replacement;
    if (ended) {
      replacement.close();
      return;
    }
    const old = feed;
    feed = replacement;
    current = next;
    size = { width: replacement.capture.width, height: replacement.capture.height };
    old?.close();
  };

  const reconfigureOrRestart = async (next: HostShareRequest): Promise<void> => {
    if (feed !== null && typeof desktop.hostCapture.update === "function") {
      const updated = await desktop.hostCapture.update({
        session: feed.capture.session,
        fps: next.fps,
        maxWidth: next.maxWidth,
        maxHeight: next.maxHeight,
        ...(next.cursor === undefined ? {} : { cursor: next.cursor }),
      });
      if (updated) {
        current = next;
        size = fitSize(size.width, size.height, next.maxWidth, next.maxHeight);
        return;
      }
    }
    await restart(next);
  };

  let restarts: Promise<void> = Promise.resolve();
  const enqueue = (buildNext: () => HostShareRequest): Promise<void> => {
    const run = restarts.then(async () => {
      if (ended) return;
      const next = buildNext();
      if (!sameRequest(next, current)) await reconfigureOrRestart(next);
    });
    restarts = run.catch(() => undefined);
    return run;
  };
  unregisterCursor = registerHostCaptureCursorUpdater((cursor) =>
    enqueue(() => ({ ...current, cursor })),
  );

  Object.defineProperties(generator, {
    label: { value: request.source },
    getSettings: {
      value: (): MediaTrackSettings => ({
        deviceId: current.source,
        width: size.width,
        height: size.height,
        frameRate: current.fps,
        displaySurface: current.surface,
      }),
    },
    getConstraints: {
      value: (): MediaTrackConstraints => ({
        frameRate: current.fps,
        ...(current.maxWidth > 0 ? { width: { max: current.maxWidth } } : {}),
        ...(current.maxHeight > 0 ? { height: { max: current.maxHeight } } : {}),
      }),
    },
    applyConstraints: {
      // One update/restart at a time, each from the one before: overlapping ones
      // would leave whichever finished last running.
      value: (constraints?: MediaTrackConstraints): Promise<void> =>
        enqueue(() => requestFor(current, constraints)),
    },
    stop: { value: () => finish(false) },
  });
  markHostCaptureTrack(generator);
  return generator;
}
