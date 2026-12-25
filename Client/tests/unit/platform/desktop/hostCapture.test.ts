// The Windows own-capture host calls: buffers posted while a start runs are
// matched to that start by session, a refusal becomes a typed answer, and
// buffers nobody will claim are given back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectConsole } from "../../../helpers/console";

const host = vi.hoisted(() => ({ tryInvoke: vi.fn() }));
vi.mock("../../../../src/platform/desktop/nativeInvoke", () => ({ tryInvoke: host.tryInvoke }));

type Listener = (e: { additionalData?: unknown; getBuffer(): ArrayBuffer }) => void;

let listener: Listener | null = null;
const releaseBuffer = vi.fn();

function post(session: number, slot: number): ArrayBuffer {
  const buffer = new ArrayBuffer(16);
  listener?.({ additionalData: { ownCordCapture: session, slot }, getBuffer: () => buffer });
  return buffer;
}

const ok = (value: unknown) => Promise.resolve({ ok: true, value });
const refused = (reason: unknown) =>
  Promise.resolve({ ok: false, error: { reason, message: String(reason) } });

// One module for the file: its listener is installed once, as in the app, and
// each test uses its own session numbers.
async function service() {
  return (await import("../../../../src/platform/desktop/hostCaptureService")).hostCapture;
}

const request = { source: "screen:5", fps: 30, maxWidth: 1280, maxHeight: 720 };

/** A start whose buffers never all arrive; `onStart` runs as the host answers. */
async function startThatTimesOut(session: number, onStart: () => unknown) {
  const capture = await service();
  host.tryInvoke
    .mockImplementationOnce(() => {
      onStart();
      return ok({ session, url: "ws://x", width: 2, height: 2 });
    })
    .mockImplementationOnce(() => ok(undefined));
  const pending = capture.start(request);
  await vi.advanceTimersByTimeAsync(2000);
  expect(await pending).toEqual({ ok: false, code: "failed" });
  expectConsole("warn", /Shared buffers did not arrive/);
}

beforeEach(() => {
  releaseBuffer.mockReset();
  host.tryInvoke.mockReset();
  vi.stubGlobal("chrome", {
    webview: {
      addEventListener: (_type: string, fn: Listener) => {
        listener = fn;
      },
      releaseBuffer,
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("hostCapture", () => {
  it("is unavailable without the webview bridge, without asking the host", async () => {
    vi.stubGlobal("chrome", undefined);
    const capture = await service();
    expect(await capture.available()).toBe(false);
    expect(await capture.start(request)).toEqual({ ok: false, code: "unavailable" });
    expect(host.tryInvoke).not.toHaveBeenCalled();
  });

  it("asks the host whether it can capture", async () => {
    host.tryInvoke.mockReturnValueOnce(ok(true));
    expect(await (await service()).available()).toBe(true);
    expect(host.tryInvoke).toHaveBeenCalledWith("host_capture_available");
  });

  it("lists sources, or null when the host cannot", async () => {
    const capture = await service();
    const screen = { id: "screen:5", kind: "screen", title: "Screen 1", thumbnail: null };
    host.tryInvoke.mockReturnValueOnce(ok([screen]));
    expect(await capture.sources(true)).toEqual([screen]);
    expect(host.tryInvoke).toHaveBeenCalledWith("list_capture_sources", { thumbnails: true });
    host.tryInvoke.mockReturnValueOnce(refused("unavailable"));
    expect(await capture.sources(false)).toBeNull();
    expectConsole("warn", /list_capture_sources failed/);
  });

  it("hands a start the buffers its session was posted, by slot", async () => {
    const capture = await service();
    let posted: ArrayBuffer[] = [];
    host.tryInvoke.mockImplementationOnce(() => {
      posted = [post(4, 2), post(4, 0), post(4, 1)];
      return ok({ session: 4, url: "ws://x", width: 1280, height: 720, capacity: 16 });
    });

    const started = await capture.start(request);

    expect(host.tryInvoke).toHaveBeenCalledWith("start_host_capture", request);
    expect(started).toEqual({
      ok: true,
      capture: {
        session: 4,
        url: "ws://x",
        width: 1280,
        height: 720,
        buffers: [posted[1], posted[2], posted[0]],
      },
    });
  });

  it("waits for buffers that arrive after the host answered", async () => {
    const capture = await service();
    host.tryInvoke.mockImplementationOnce(() => {
      post(6, 0);
      return ok({ session: 6, url: "ws://x", width: 2, height: 2, capacity: 16 });
    });
    const pending = capture.start(request);
    await vi.waitFor(() => expect(host.tryInvoke).toHaveBeenCalledOnce());
    await Promise.resolve();
    post(6, 1);
    post(6, 2);
    expect((await pending).ok).toBe(true);
  });

  it("stops a capture whose buffers never arrive", async () => {
    vi.useFakeTimers();
    await startThatTimesOut(8, () => undefined);
    expect(host.tryInvoke).toHaveBeenLastCalledWith("stop_host_capture", { session: 8 });
  });

  it("passes the host's refusal on as a code", async () => {
    const capture = await service();
    host.tryInvoke.mockReturnValueOnce(refused("not_found"));
    expect(await capture.start(request)).toEqual({ ok: false, code: "not_found" });
    host.tryInvoke.mockReturnValueOnce(refused("frame socket bind: denied"));
    expect(await capture.start(request)).toEqual({ ok: false, code: "failed" });
    expectConsole("warn", /start_host_capture failed not_found/);
    expectConsole("warn", /start_host_capture failed frame socket/);
  });

  it("gives back buffers nobody claimed for 10 s, and a stopped capture's", async () => {
    vi.useFakeTimers();
    const capture = await service();
    const stray = post(20, 0);
    vi.setSystemTime(Date.now() + 10_000);
    host.tryInvoke.mockImplementationOnce(() => {
      [0, 1, 2].forEach((slot) => post(21, slot));
      return ok({ session: 21, url: "ws://x", width: 2, height: 2 });
    });
    const started = await capture.start(request);
    expect(releaseBuffer).toHaveBeenCalledExactlyOnceWith(stray);

    if (!started.ok) throw new Error("start failed");
    host.tryInvoke.mockReturnValueOnce(ok(undefined));
    await capture.stop(started.capture);
    expect(host.tryInvoke).toHaveBeenLastCalledWith("stop_host_capture", { session: 21 });
    expect(releaseBuffer).toHaveBeenCalledTimes(4);
  });

  it("gives back late buffers of a start that gave up at once", async () => {
    vi.useFakeTimers();
    await startThatTimesOut(30, () => post(30, 0));
    expect(releaseBuffer).toHaveBeenCalledOnce();
    const late = post(30, 1);
    expect(releaseBuffer).toHaveBeenLastCalledWith(late);
  });

  it("updates an active capture in-place and returns false on unavailable/error", async () => {
    const capture = await service();
    const updateReq = { session: 4, fps: 60, maxWidth: 1920, maxHeight: 1080, cursor: false };
    host.tryInvoke.mockReturnValueOnce(ok(true));
    await expect(capture.update(updateReq)).resolves.toBe(true);
    expect(host.tryInvoke).toHaveBeenCalledWith("update_host_capture", updateReq);

    host.tryInvoke.mockReturnValueOnce(ok(false));
    await expect(capture.update(updateReq)).resolves.toBe(false);

    host.tryInvoke.mockReturnValueOnce(refused("internal"));
    await expect(capture.update(updateReq)).resolves.toBe(false);
  });
});
