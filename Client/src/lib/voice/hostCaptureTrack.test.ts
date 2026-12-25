import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ start: vi.fn(), update: vi.fn(), stop: vi.fn() }));
vi.mock("../../platform/desktop", () => ({ desktop: { hostCapture: host } }));

const { openHostCaptureTrack, HostCaptureError, canBuildHostTrack } =
  await import("./hostCaptureTrack");
const { isHostCaptureTrack, notifyActiveHostCaptureCursor } = await import("./hostCaptureMark");

class FakeGenerator extends EventTarget {
  readyState = "live";
  readonly written: Array<{ init: Record<string, unknown>; bytes: number }> = [];
  desiredSize: number | null = 1;
  readonly writable = {
    getWriter: () => ({
      get desiredSize() {
        return gen.desiredSize;
      },
      write: (frame: FakeFrame) => {
        gen.written.push({ init: frame.init, bytes: frame.bytes });
        return Promise.resolve();
      },
      close: () => Promise.resolve(),
    }),
  };
  constructor() {
    super();
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the writer reads this generator
    gen = this;
  }
  stop(): void {
    this.readyState = "ended";
  }
}
let gen: FakeGenerator;

class FakeFrame {
  readonly bytes: number;
  constructor(
    data: Uint8Array,
    readonly init: Record<string, unknown>,
  ) {
    this.bytes = data.byteLength;
  }
  close(): void {}
}

class FakeSocket extends EventTarget {
  static all: FakeSocket[] = [];
  binaryType = "";
  readonly sent: ArrayBuffer[] = [];
  closed = false;
  constructor(readonly url: string) {
    super();
    FakeSocket.all.push(this);
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  send(data: ArrayBuffer): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
  }
  message(data: ArrayBuffer): void {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
  drop(): void {
    this.dispatchEvent(new Event("close"));
  }
}

function capture(session: number) {
  return {
    ok: true,
    capture: {
      session,
      url: `ws://127.0.0.1:1/t/screen-capture#${session}`,
      width: 1280,
      height: 720,
      buffers: [new ArrayBuffer(1280 * 720 * 2), new ArrayBuffer(8), new ArrayBuffer(8)],
    },
  };
}

function signal(kind: number, slot = 0, seq = 0, width = 0, height = 0): ArrayBuffer {
  const out = new ArrayBuffer(32);
  const v = new DataView(out);
  v.setUint8(0, kind);
  v.setUint8(1, slot);
  v.setUint32(8, seq, true);
  v.setUint32(12, width, true);
  v.setUint32(16, height, true);
  v.setBigUint64(24, 5000n, true);
  return out;
}

function ackOf(buf: ArrayBuffer): [number, number, number] {
  const v = new DataView(buf);
  return [v.getUint8(0), v.getUint8(1), v.getUint32(4, true)];
}

const request = {
  source: "window:42:7",
  surface: "window",
  fps: 60,
  maxWidth: 1920,
  maxHeight: 1080,
} as const;

beforeEach(() => {
  FakeSocket.all = [];
  host.start.mockReset().mockResolvedValueOnce(capture(1)).mockResolvedValueOnce(capture(2));
  host.update.mockReset().mockResolvedValue(false);
  host.stop.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("MediaStreamTrackGenerator", FakeGenerator);
  vi.stubGlobal("VideoFrame", FakeFrame);
  vi.stubGlobal("WebSocket", FakeSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a host capture track", () => {
  it("cannot be built without frame-fed tracks", async () => {
    vi.stubGlobal("MediaStreamTrackGenerator", undefined);
    expect(canBuildHostTrack()).toBe(false);
    await expect(openHostCaptureTrack(request)).rejects.toBeInstanceOf(HostCaptureError);
    expect(host.start).not.toHaveBeenCalled();
  });

  it("passes the host's refusal on as its code", async () => {
    host.start.mockReset().mockResolvedValue({ ok: false, code: "not_found" });
    await expect(openHostCaptureTrack(request)).rejects.toMatchObject({ code: "not_found" });
  });

  it("starts the capture, says it is ready and answers like a share track", async () => {
    const track = await openHostCaptureTrack(request);

    expect(host.start).toHaveBeenCalledWith({
      source: "window:42:7",
      fps: 60,
      maxWidth: 1920,
      maxHeight: 1080,
    });
    expect(ackOf(FakeSocket.all[0]!.sent[0]!)).toEqual([1, 0, 0]);
    expect(track.label).toBe("window:42:7");
    expect(track.getSettings()).toMatchObject({
      width: 1280,
      height: 720,
      frameRate: 60,
      displaySurface: "window",
    });
    expect(isHostCaptureTrack(track)).toBe(true);
  });

  it("writes each frame as BT.709 NV12 and gives the slot back", async () => {
    const track = await openHostCaptureTrack(request);
    const socket = FakeSocket.all[0]!;

    socket.message(signal(1, 0, 9, 640, 360));

    expect(gen.written).toHaveLength(1);
    expect(gen.written[0]!.bytes).toBe((640 * 360 * 3) / 2);
    expect(gen.written[0]!.init).toMatchObject({
      format: "NV12",
      codedWidth: 640,
      codedHeight: 360,
      timestamp: 5000,
      colorSpace: { matrix: "bt709", fullRange: false },
    });
    expect(ackOf(socket.sent[1]!)).toEqual([2, 0, 9]);
    expect(track.getSettings()).toMatchObject({ width: 640, height: 360 });
  });

  it("drops a frame the encoder has no room for, and one too big for its slot", async () => {
    await openHostCaptureTrack(request);
    const socket = FakeSocket.all[0]!;

    gen.desiredSize = 0;
    socket.message(signal(1, 0, 1, 640, 360));
    gen.desiredSize = 1;
    socket.message(signal(1, 1, 2, 640, 360));

    expect(gen.written).toHaveLength(0);
    expect(socket.sent.slice(1).map(ackOf)).toEqual([
      [2, 0, 1],
      [2, 1, 2],
    ]);
  });

  it("ends with an ended event when the source goes away", async () => {
    const track = await openHostCaptureTrack(request);
    const ended = vi.fn();
    track.addEventListener("ended", ended);

    FakeSocket.all[0]!.message(signal(2));

    expect(ended).toHaveBeenCalledOnce();
    expect(track.readyState).toBe("ended");
    expect(host.stop).toHaveBeenCalledOnce();
  });

  it("ends when the frame socket drops", async () => {
    const track = await openHostCaptureTrack(request);
    const ended = vi.fn();
    track.addEventListener("ended", ended);

    FakeSocket.all[0]!.drop();

    expect(ended).toHaveBeenCalledOnce();
  });

  it("stops the capture on stop, with no ended event", async () => {
    const track = await openHostCaptureTrack(request);
    const ended = vi.fn();
    track.addEventListener("ended", ended);

    track.stop();
    track.stop();

    expect(ended).not.toHaveBeenCalled();
    expect(host.stop).toHaveBeenCalledOnce();
    expect(FakeSocket.all[0]!.closed).toBe(true);
  });

  it("restarts the capture at new caps under the same track, then stops the old one", async () => {
    const track = await openHostCaptureTrack(request);

    await track.applyConstraints({ width: { max: 1280 }, height: { max: 720 }, frameRate: 30 });

    expect(host.start).toHaveBeenLastCalledWith({
      source: "window:42:7",
      fps: 30,
      maxWidth: 1280,
      maxHeight: 720,
    });
    expect(host.stop).toHaveBeenCalledOnce();
    expect(host.stop.mock.calls[0]![0]).toMatchObject({ session: 1 });
    expect(track.getSettings()).toMatchObject({ frameRate: 30 });
    // The old capture's end no longer ends the track.
    const ended = vi.fn();
    track.addEventListener("ended", ended);
    FakeSocket.all[0]!.message(signal(2));
    expect(ended).not.toHaveBeenCalled();
    FakeSocket.all[1]!.message(signal(3));
    expect(ended).toHaveBeenCalledOnce();
  });

  it("drops the size cap when the constraints leave the size out, as for Source", async () => {
    const track = await openHostCaptureTrack(request);

    await track.applyConstraints({ frameRate: 60 });

    expect(host.start).toHaveBeenLastCalledWith({
      source: "window:42:7",
      fps: 60,
      maxWidth: 0,
      maxHeight: 0,
    });
  });

  it("keeps the old capture when a restart fails", async () => {
    host.start.mockReset().mockResolvedValueOnce(capture(1)).mockResolvedValueOnce({
      ok: false,
      code: "failed",
    });
    const track = await openHostCaptureTrack(request);

    await expect(track.applyConstraints({ frameRate: 30 })).rejects.toBeInstanceOf(
      HostCaptureError,
    );

    expect(host.stop).not.toHaveBeenCalled();
    expect(track.getSettings()).toMatchObject({ frameRate: 60 });
  });

  it("runs overlapping restarts one after the other, the newest last", async () => {
    host.start
      .mockReset()
      .mockResolvedValueOnce(capture(1))
      .mockResolvedValueOnce(capture(2))
      .mockResolvedValueOnce(capture(3));
    const track = await openHostCaptureTrack(request);

    await Promise.all([
      track.applyConstraints({ frameRate: 30 }),
      track.applyConstraints({ frameRate: 15 }),
    ]);

    expect(host.start).toHaveBeenCalledTimes(3);
    expect(track.getSettings()).toMatchObject({ frameRate: 15 });
    expect(host.stop.mock.calls.map((c) => (c[0] as { session: number }).session)).toEqual([1, 2]);
  });

  it("keeps the capture when the constraints ask for what runs now", async () => {
    const track = await openHostCaptureTrack(request);

    await track.applyConstraints({ width: { max: 1920 }, height: { max: 1080 }, frameRate: 60 });

    expect(host.start).toHaveBeenCalledOnce();
  });

  it("updates active capture in-place when host.update succeeds, avoiding WGC restart", async () => {
    host.update.mockResolvedValue(true);
    const track = await openHostCaptureTrack({ ...request, cursor: true });

    await track.applyConstraints({ width: { max: 1280 }, height: { max: 720 }, frameRate: 30 });

    expect(host.update).toHaveBeenCalledWith({
      session: 1,
      fps: 30,
      maxWidth: 1280,
      maxHeight: 720,
      cursor: true,
    });
    expect(host.start).toHaveBeenCalledOnce();
    expect(host.stop).not.toHaveBeenCalled();
    expect(track.getSettings()).toMatchObject({ frameRate: 30 });

    notifyActiveHostCaptureCursor(false);
    await vi.waitFor(() =>
      expect(host.update).toHaveBeenCalledWith({
        session: 1,
        fps: 30,
        maxWidth: 1280,
        maxHeight: 720,
        cursor: false,
      }),
    );
    expect(host.start).toHaveBeenCalledOnce();
    track.stop();
  });
});
