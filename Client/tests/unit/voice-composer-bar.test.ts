// The voice composer's recording bar: its DOM, the live levels, every way a
// start can fail, the recorder's own hooks and who owns Escape.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  VoiceRecordError,
  type VoiceRecordErrorKind,
} from "../../src/features/voice-messages/recorder";
import {
  TEXT,
  bar,
  cancelBtn,
  clipOf,
  comp,
  flush,
  hooks,
  host,
  makeRec,
  opts,
  press,
  primary,
  rebuild,
  rec,
  recorderCount,
  root,
  startRecording,
  status,
  ticks,
  timeText,
  toReady,
  useComposerHarness,
  useRecorder,
} from "../helpers/voiceComposerHarness";

useComposerHarness();

describe("the recording bar", () => {
  it("is built with its labels, test ids and 48 quiet ticks", async () => {
    await startRecording();
    const el = bar()!;
    expect(el.className).toBe("voice-bar recording");
    expect(el.getAttribute("role")).toBe("group");
    expect(el.getAttribute("aria-label")).toBe("Voice message");
    expect(el.dataset["phase"]).toBe("recording");
    const cancel = cancelBtn();
    expect(cancel.className).toBe("voice-bar-btn voice-bar-cancel");
    expect(cancel.type).toBe("button");
    expect(cancel.title).toBe("Discard voice message");
    expect(cancel.getAttribute("aria-label")).toBe("Discard voice message");
    expect(cancel.querySelector("svg")).not.toBeNull();
    expect(el.querySelector(".voice-bar-dot")?.getAttribute("aria-hidden")).toBe("true");
    expect(el.querySelector(".voice-bar-wave")?.getAttribute("aria-hidden")).toBe("true");
    expect(timeText()).toBe("0:00");
    expect(ticks()).toHaveLength(48);
    for (const t of ticks()) expect(t.style.height).toBe("10%");
    expect(status().hidden).toBe(true);
    expect(status().getAttribute("role")).toBe("status");
    expect(status().textContent).toBe("");
    expect(status().className).toBe("voice-bar-status");
  });

  it("labels the send button and focuses it", async () => {
    await startRecording();
    const p = primary();
    expect(p.className).toBe("voice-bar-btn voice-bar-send");
    expect(p.type).toBe("button");
    expect(p.title).toBe("Send voice message");
    expect(p.getAttribute("aria-label")).toBe("Send voice message");
    expect(p.getAttribute("aria-busy")).toBe("false");
    expect(p.disabled).toBe(false);
    expect(p.querySelector("svg")).not.toBeNull();
    expect(p.textContent).toBe("");
    expect(document.activeElement).toBe(p);
  });

  it("marks the root active, inserts before the given node and reports it", async () => {
    const anchor = document.createElement("i");
    host.append(anchor);
    rebuild({ before: anchor });
    await startRecording();
    expect(root.classList.contains("voice-active")).toBe(true);
    expect(bar()!.nextSibling).toBe(anchor);
    expect(opts.onActiveChange).toHaveBeenCalledTimes(1);
    expect(opts.onActiveChange).toHaveBeenCalledWith(true);
  });

  it("appends to the host end without a before node", async () => {
    await startRecording();
    expect(host.lastElementChild).toBe(bar());
  });

  it("closes the bar and the active class on cancel", async () => {
    await startRecording();
    comp.cancel();
    expect(bar()).toBeNull();
    expect(root.classList.contains("voice-active")).toBe(false);
    expect(opts.onActiveChange).toHaveBeenLastCalledWith(false);
    expect(opts.onActiveChange).toHaveBeenCalledTimes(2);
    expect(rec.dispose).toHaveBeenCalledTimes(1);
    expect(comp.isActive()).toBe(false);
  });

  it("Discard click cancels", async () => {
    await startRecording();
    cancelBtn().click();
    expect(bar()).toBeNull();
    expect(comp.isActive()).toBe(false);
  });
});

describe("live levels", () => {
  it("paints peaks into the leftmost ticks and the clock", async () => {
    await startRecording();
    hooks.onLevel(1, 3_999);
    hooks.onLevel(0.5, 65_000);
    hooks.onLevel(7, 0);
    const heights = ticks().map((t) => t.style.height);
    expect(heights.slice(0, 4)).toEqual(["100%", "55%", "100%", "10%"]);
    expect(timeText()).toBe("0:00");
    hooks.onLevel(0, 65_999);
    expect(timeText()).toBe("1:05");
  });

  it("keeps only the newest 48 peaks, newest on the right", async () => {
    await startRecording();
    for (let i = 0; i < 48; i++) hooks.onLevel(0, 0);
    expect(ticks().every((t) => t.style.height === "10%")).toBe(true);
    hooks.onLevel(1, 0);
    const heights = ticks().map((t) => t.style.height);
    expect(heights[47]).toBe("100%");
    expect(heights[0]).toBe("10%");
    expect(heights.filter((h) => h === "100%")).toHaveLength(1);
    hooks.onLevel(1, 0);
    expect(
      ticks()
        .map((t) => t.style.height)
        .slice(-2),
    ).toEqual(["100%", "100%"]);
  });

  it("ignores levels once recording stopped", async () => {
    await toReady();
    const before = ticks().map((t) => t.style.height);
    hooks.onLevel(0.2, 9_000);
    expect(ticks().map((t) => t.style.height)).toEqual(before);
    expect(timeText()).toBe("0:03");
  });

  it("drops recorded peaks when the bar is reopened", async () => {
    await startRecording();
    hooks.onLevel(1, 0);
    comp.cancel();
    await startRecording();
    expect(ticks().every((t) => t.style.height === "10%")).toBe(true);
    hooks.onLevel(0, 0);
    expect(ticks()[0]!.style.height).toBe("10%");
    expect(ticks()[1]!.style.height).toBe("10%");
  });
});

describe("start", () => {
  it("surfaces the gate's reason and opens nothing", () => {
    opts.gate.mockReturnValue("You can't attach files here");
    comp.start();
    expect(opts.onError).toHaveBeenCalledWith("You can't attach files here");
    expect(opts.onClearError).not.toHaveBeenCalled();
    expect(recorderCount).toBe(0);
    expect(comp.isActive()).toBe(false);
  });

  it("clears the composer error and goes active while the prompt is up", async () => {
    let grant: () => void = () => {};
    rec.start.mockImplementation(() => new Promise<void>((r) => (grant = r)));
    comp.start();
    expect(opts.onClearError).toHaveBeenCalledTimes(1);
    expect(comp.isActive()).toBe(true);
    expect(bar()).toBeNull();
    comp.start();
    expect(recorderCount).toBe(1);
    grant();
    await flush();
    expect(bar()).not.toBeNull();
  });

  it("does not start a second recorder while recording", async () => {
    await startRecording();
    comp.start();
    await flush();
    expect(recorderCount).toBe(1);
    expect(rec.start).toHaveBeenCalledTimes(1);
  });

  it("disposes a recorder whose permission arrived after the discard", async () => {
    let grant: () => void = () => {};
    rec.start.mockImplementation(() => new Promise<void>((r) => (grant = r)));
    comp.start();
    comp.cancel();
    expect(rec.dispose).toHaveBeenCalledTimes(1);
    grant();
    await flush();
    expect(rec.dispose).toHaveBeenCalledTimes(2);
    expect(bar()).toBeNull();
    expect(comp.isActive()).toBe(false);
  });

  it("disposes a recorder whose permission arrived after destroy", async () => {
    let grant: () => void = () => {};
    rec.start.mockImplementation(() => new Promise<void>((r) => (grant = r)));
    comp.start();
    comp.destroy();
    grant();
    await flush();
    expect(bar()).toBeNull();
    expect(opts.onActiveChange).not.toHaveBeenCalled();
  });

  it.each<[VoiceRecordErrorKind, string]>([
    ["denied", "Microphone access was denied — allow it in your system settings and try again"],
    ["no-device", "No microphone was found"],
    ["unsupported", "This device can't record audio"],
    ["suspended", "Audio capture is blocked on this device"],
    ["failed", "Couldn't start recording"],
  ])("says why a %s start failed and returns to idle", async (kind, text) => {
    rec.start.mockRejectedValue(new VoiceRecordError(kind, "x"));
    comp.start();
    await flush();
    expect(opts.onError).toHaveBeenCalledTimes(1);
    expect(opts.onError).toHaveBeenCalledWith(text);
    expect(comp.isActive()).toBe(false);
    expect(bar()).toBeNull();
    rec.start.mockResolvedValue(undefined);
    comp.start();
    await flush();
    expect(bar()).not.toBeNull();
  });

  it("treats a plain error as a failed start", async () => {
    rec.start.mockRejectedValue(new Error("boom"));
    comp.start();
    await flush();
    expect(opts.onError).toHaveBeenCalledWith("Couldn't start recording");
  });

  it("stays quiet for a cancelled start", async () => {
    rec.start.mockRejectedValue(new VoiceRecordError("cancelled", "x"));
    comp.start();
    await flush();
    expect(opts.onError).not.toHaveBeenCalled();
    expect(comp.isActive()).toBe(false);
  });

  it("stays quiet when a failure lands after destroy", async () => {
    let fail: (e: unknown) => void = () => {};
    rec.start.mockImplementation(() => new Promise<void>((_, rej) => (fail = rej)));
    comp.start();
    comp.destroy();
    fail(new VoiceRecordError("denied", "x"));
    await flush();
    expect(opts.onError).not.toHaveBeenCalled();
  });

  it("ignores a failure from a recorder that was replaced", async () => {
    let fail: (e: unknown) => void = () => {};
    rec.start.mockImplementationOnce(() => new Promise<void>((_, rej) => (fail = rej)));
    comp.start();
    comp.cancel();
    useRecorder(makeRec());
    comp.start();
    await flush();
    expect(bar()).not.toBeNull();
    fail(new VoiceRecordError("denied", "x"));
    await flush();
    expect(opts.onError).not.toHaveBeenCalled();
    expect(comp.isActive()).toBe(true);
  });
});

describe("recorder hooks", () => {
  it("limit with a clip holds it with the info line and the drawn clip", async () => {
    await startRecording();
    hooks.onLimit(clipOf({ durationMs: 300_000, bars: new Uint8Array(64) }));
    expect(bar()!.dataset["phase"]).toBe("ready");
    expect(bar()!.classList.contains("recording")).toBe(false);
    expect(status().hidden).toBe(false);
    expect(status().textContent).toBe(TEXT.limit);
    expect(status().getAttribute("role")).toBe("status");
    expect(status().classList.contains("voice-bar-error")).toBe(false);
    expect(timeText()).toBe("5:00");
    expect(ticks().every((t) => t.style.height === "10%")).toBe(true);
  });

  it("draws the held clip's bars scaled from bytes and rounds its length", async () => {
    const bars = new Uint8Array(48);
    bars[0] = 255;
    bars[1] = 127.5;
    await startRecording();
    hooks.onLimit(clipOf({ durationMs: 2500, bars }));
    expect(ticks()[0]!.style.height).toBe("100%");
    expect(ticks()[1]!.style.height).toBe("55%");
    expect(ticks()[2]!.style.height).toBe("10%");
    expect(timeText()).toBe("0:03");
  });

  it("limit without a clip resets and reports a too-short recording", async () => {
    await startRecording();
    hooks.onLimit(null);
    expect(bar()).toBeNull();
    expect(opts.onError).toHaveBeenCalledWith(TEXT.tooShort);
    expect(opts.onActiveChange).toHaveBeenLastCalledWith(false);
    expect(comp.isActive()).toBe(false);
  });

  it("ignores limit and failure hooks outside recording and after destroy", async () => {
    await toReady();
    hooks.onLimit(null);
    hooks.onLimitFailed();
    expect(bar()).not.toBeNull();
    expect(opts.onError).not.toHaveBeenCalled();
    comp.cancel();
    await startRecording();
    comp.destroy();
    hooks.onLimit(null);
    hooks.onLimitFailed();
    hooks.onDeviceLost();
    expect(opts.onError).not.toHaveBeenCalled();
  });

  it("a failed limit stop resets with a recording-failed line", async () => {
    await startRecording();
    hooks.onLimitFailed();
    expect(bar()).toBeNull();
    expect(opts.onError).toHaveBeenCalledWith(TEXT.recordingFailed);
    expect(opts.onActiveChange).toHaveBeenLastCalledWith(false);
  });

  it("a lost device resets with its own line while recording only", async () => {
    await startRecording();
    hooks.onDeviceLost();
    expect(bar()).toBeNull();
    expect(opts.onError).toHaveBeenCalledWith(TEXT.deviceLost);
    expect(rec.dispose).toHaveBeenCalledTimes(1);
    hooks.onDeviceLost();
    expect(opts.onError).toHaveBeenCalledTimes(1);
  });

  it("a lost device on a held clip leaves the clip alone", async () => {
    await toReady();
    hooks.onDeviceLost();
    expect(bar()).not.toBeNull();
    expect(opts.onError).not.toHaveBeenCalled();
  });
});

describe("Escape", () => {
  beforeEach(async () => {
    await startRecording();
  });

  it("cancels the bar and swallows the key", () => {
    const e = press("Escape");
    expect(e.defaultPrevented).toBe(true);
    expect(bar()).toBeNull();
    expect(comp.isActive()).toBe(false);
  });

  it("stops the key before later listeners see it", () => {
    const later = vi.fn();
    document.addEventListener("keydown", later);
    press("Escape");
    document.removeEventListener("keydown", later);
    expect(later).not.toHaveBeenCalled();
  });

  it("cancels from inside the composer, from the document and from the root element", () => {
    press("Escape", {}, root);
    expect(bar()).toBeNull();
    comp.start();
    return flush().then(() => {
      press("Escape", {}, document);
      expect(bar()).toBeNull();
    });
  });

  it("leaves other keys alone", () => {
    const e = press("Enter");
    expect(e.defaultPrevented).toBe(false);
    expect(bar()).not.toBeNull();
  });

  it("leaves an input-method Escape and a handled Escape alone", () => {
    press("Escape", { isComposing: true });
    expect(bar()).not.toBeNull();
    const handled = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    handled.preventDefault();
    document.body.dispatchEvent(handled);
    expect(bar()).not.toBeNull();
  });

  it.each([".image-lightbox", ".msg-inline-edit", "[role='menu']"])(
    "yields to an open %s",
    (selector) => {
      const el = document.createElement("div");
      if (selector.startsWith("[")) el.setAttribute("role", "menu");
      else el.className = selector.slice(1);
      document.body.append(el);
      const e = press("Escape");
      expect(e.defaultPrevented).toBe(false);
      expect(bar()).not.toBeNull();
    },
  );

  it("yields to an open dialog", () => {
    const dlg = document.createElement("div");
    dlg.className = "modal-overlay";
    document.body.append(dlg);
    press("Escape");
    expect(bar()).not.toBeNull();
  });

  it("yields to a displayed settings overlay but not a hidden one", () => {
    const settings = document.createElement("div");
    settings.className = "settings-overlay";
    settings.hidden = true;
    document.body.append(settings);
    press("Escape");
    expect(bar()).toBeNull();
    comp.start();
    return flush().then(() => {
      settings.hidden = false;
      press("Escape");
      expect(bar()).not.toBeNull();
    });
  });

  it("yields to a key pressed in some other control", () => {
    const other = document.createElement("input");
    document.body.append(other);
    press("Escape", {}, other);
    expect(bar()).not.toBeNull();
  });

  it("stops listening once the bar is closed", async () => {
    comp.cancel();
    const e = press("Escape");
    expect(e.defaultPrevented).toBe(false);
    expect(opts.onActiveChange).toHaveBeenCalledTimes(2);
  });
});
