import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectConsole } from "../../../tests/helpers/console";
import { openScanDialog, type ScanDialogOptions } from "./scanDialog";

const reader = vi.hoisted(() => ({ text: null as string | null }));
vi.mock("qr/decode.js", () => ({
  decodeQR: () => {
    if (reader.text === null) throw new Error("no code");
    return reader.text;
  },
}));

let owner = new AbortController();
const stopTrack = vi.fn();
const getUserMedia = vi.fn<(constraints: MediaStreamConstraints) => Promise<MediaStream>>();
const stream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;

function open(onText: ScanDialogOptions["onText"] = () => () => {}) {
  return openScanDialog({ signal: owner.signal, onText });
}
const dialog = () => document.querySelector('[data-testid="qr-scan"]');
const problem = () => document.querySelector('[data-testid="qr-scan-problem"]')?.textContent;

beforeEach(() => {
  vi.useFakeTimers();
  owner = new AbortController();
  reader.text = null;
  stopTrack.mockClear();
  getUserMedia.mockReset().mockResolvedValue(stream);
  vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia } });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(1280);
  vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(720);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
    getImageData: () => ({}),
  } as unknown as null);
});
afterEach(() => {
  owner.abort();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the QR code camera", () => {
  it("keeps looking past a wrong code, then closes and stops the camera on the right one", async () => {
    const taken = vi.fn(() => expect(dialog()).toBeNull());
    open((text) => (text === "right" ? taken : "Not that one"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(dialog()?.textContent).toContain("Only scan a code on a computer in front of you.");
    expect(getUserMedia.mock.calls[0]?.[0]).toMatchObject({ audio: false });

    reader.text = "wrong";
    await vi.advanceTimersByTimeAsync(200);
    expect(problem()).toBe("Not that one");
    expect(stopTrack).not.toHaveBeenCalled();

    reader.text = "right";
    await vi.advanceTimersByTimeAsync(1000);
    expect(taken).toHaveBeenCalledOnce();
    expect(stopTrack).toHaveBeenCalledOnce();
  });

  it("stops a camera that starts after the dialog was closed", async () => {
    let started!: (stream: MediaStream) => void;
    getUserMedia.mockReturnValue(new Promise((resolve) => (started = resolve)));
    open().close();
    started(stream);
    await vi.advanceTimersByTimeAsync(1000);
    expect(stopTrack).toHaveBeenCalledOnce();
  });

  it("says why there is no picture", async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException("no", "NotAllowedError"));
    open();
    await vi.advanceTimersByTimeAsync(0);
    expect(problem()).toContain("Allow it in your phone's settings");
    owner.abort();
    owner = new AbortController();
    getUserMedia.mockRejectedValueOnce(new DOMException("busy", "NotReadableError"));
    open();
    await vi.advanceTimersByTimeAsync(0);
    expect(problem()).toBe("The camera could not be started.");
    expectConsole("warn", "NotAllowedError");
    expectConsole("warn", "NotReadableError");
  });
});
