// Streamer mode: the manual switch, the automatic reasons (screen share, OBS)
// with their hold, and what the class and notifications do with them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Disposable } from "../../src/lib/disposable";
import { savePref } from "../../src/lib/prefs/preferences";
import {
  STREAMER_AUTO_OBS_PREF,
  STREAMER_AUTO_SHARE_PREF,
  STREAMER_MODE_PREF,
  isStreamerModeActive,
  markSensitive,
  resetStreamerModeForTest,
  startStreamerMode,
  streamerModeAuto,
} from "../../src/lib/prefs/streamerMode";
import {
  AUTO_HOLD_MS,
  OBS_POLL_MS,
  startStreamerAuto,
} from "../../src/features/streamer-mode/streamerAuto";
import { cascadedDeclaration } from "../helpers/app-css";
import { resetVoiceStore, setLocalScreenshare } from "../../src/stores/voice.store";

const html = (): DOMTokenList => document.documentElement.classList;

describe("streamer mode", () => {
  let owner: Disposable;

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    resetStreamerModeForTest();
    resetVoiceStore();
    html().remove("streamer-mode");
    owner = new Disposable();
  });

  afterEach(() => {
    owner.destroy();
    vi.useRealTimers();
  });

  function startAuto(obs: { running: boolean; canDetect?: boolean } = { running: false }) {
    const streamingAppRunning = vi.fn(async () => obs.running);
    startStreamerMode(owner.signal);
    startStreamerAuto(owner.signal, {
      canDetectObs: obs.canDetect ?? true,
      streamingAppRunning,
    });
    return streamingAppRunning;
  }

  it("follows the manual switch on <html>", () => {
    startStreamerMode(owner.signal);
    expect(html().contains("streamer-mode")).toBe(false);
    savePref(STREAMER_MODE_PREF, true);
    expect(html().contains("streamer-mode")).toBe(true);
    savePref(STREAMER_MODE_PREF, false);
    expect(html().contains("streamer-mode")).toBe(false);
  });

  it("applies a stored on at start, before anything renders", () => {
    savePref(STREAMER_MODE_PREF, true);
    startStreamerMode(owner.signal);
    expect(html().contains("streamer-mode")).toBe(true);
  });

  it("turns on with a screen share and off again after the hold", async () => {
    startAuto();
    setLocalScreenshare(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(isStreamerModeActive()).toBe(true);
    expect(html().contains("streamer-mode")).toBe(true);

    setLocalScreenshare(false);
    await vi.advanceTimersByTimeAsync(AUTO_HOLD_MS - 1);
    expect(isStreamerModeActive()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(isStreamerModeActive()).toBe(false);
    expect(html().contains("streamer-mode")).toBe(false);
  });

  it("stays on through a share that drops and comes back during a reconnect", async () => {
    startAuto();
    setLocalScreenshare(true);
    await vi.advanceTimersByTimeAsync(0);
    setLocalScreenshare(false);
    await vi.advanceTimersByTimeAsync(AUTO_HOLD_MS / 2);
    setLocalScreenshare(true);
    await vi.advanceTimersByTimeAsync(AUTO_HOLD_MS * 2);
    expect(isStreamerModeActive()).toBe(true);
  });

  it("never turns off what the user switched on when the share ends", async () => {
    startAuto();
    savePref(STREAMER_MODE_PREF, true);
    setLocalScreenshare(true);
    await vi.advanceTimersByTimeAsync(0);
    setLocalScreenshare(false);
    await vi.advanceTimersByTimeAsync(AUTO_HOLD_MS * 2);
    expect(streamerModeAuto()).toBe(false);
    expect(isStreamerModeActive()).toBe(true);
    expect(html().contains("streamer-mode")).toBe(true);
  });

  it("ignores a share when its automatic setting is off", async () => {
    savePref(STREAMER_AUTO_SHARE_PREF, false);
    startAuto();
    setLocalScreenshare(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(isStreamerModeActive()).toBe(false);
  });

  it("switching the automatic setting off ends it at once, without the hold", async () => {
    startAuto();
    setLocalScreenshare(true);
    await vi.advanceTimersByTimeAsync(0);
    savePref(STREAMER_AUTO_SHARE_PREF, false);
    expect(isStreamerModeActive()).toBe(false);
  });

  it("switching an automatic setting on keeps a running hold", async () => {
    savePref(STREAMER_AUTO_OBS_PREF, false);
    startAuto();
    setLocalScreenshare(true);
    await vi.advanceTimersByTimeAsync(0);
    setLocalScreenshare(false);
    await vi.advanceTimersByTimeAsync(1);
    savePref(STREAMER_AUTO_OBS_PREF, true);
    expect(isStreamerModeActive()).toBe(true);
  });

  it("keeps polling after a check that fails", async () => {
    startStreamerMode(owner.signal);
    const check = vi.fn().mockRejectedValueOnce(new Error("host")).mockResolvedValue(true);
    startStreamerAuto(owner.signal, { canDetectObs: true, streamingAppRunning: check });
    await vi.advanceTimersByTimeAsync(OBS_POLL_MS);
    expect(check).toHaveBeenCalledTimes(2);
    expect(isStreamerModeActive()).toBe(true);
  });

  it("turns on while OBS runs, checking every poll", async () => {
    const obs = { running: true };
    const check = startAuto(obs);
    await vi.advanceTimersByTimeAsync(0);
    expect(isStreamerModeActive()).toBe(true);

    obs.running = false;
    await vi.advanceTimersByTimeAsync(OBS_POLL_MS);
    expect(isStreamerModeActive()).toBe(true);
    await vi.advanceTimersByTimeAsync(AUTO_HOLD_MS);
    expect(isStreamerModeActive()).toBe(false);
    expect(check.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("does not poll where programs cannot be seen, or with the OBS setting off", async () => {
    const noHost = startAuto({ running: true, canDetect: false });
    await vi.advanceTimersByTimeAsync(OBS_POLL_MS * 2);
    expect(noHost).not.toHaveBeenCalled();
    expect(isStreamerModeActive()).toBe(false);
    owner.destroy();

    owner = new Disposable();
    savePref(STREAMER_AUTO_OBS_PREF, false);
    const off = startAuto({ running: true });
    await vi.advanceTimersByTimeAsync(OBS_POLL_MS * 2);
    expect(off).not.toHaveBeenCalled();
  });

  it("drops a poll that answers after the OBS setting was switched off", async () => {
    let answer: (running: boolean) => void = () => {};
    startStreamerMode(owner.signal);
    startStreamerAuto(owner.signal, {
      canDetectObs: true,
      streamingAppRunning: () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    });
    savePref(STREAMER_AUTO_OBS_PREF, false);
    answer(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(isStreamerModeActive()).toBe(false);
  });

  it("stops and lets go of the automatic state when its owner is destroyed", async () => {
    const check = startAuto({ running: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(isStreamerModeActive()).toBe(true);
    owner.destroy();
    expect(isStreamerModeActive()).toBe(false);
    const calls = check.mock.calls.length;
    await vi.advanceTimersByTimeAsync(OBS_POLL_MS * 3);
    expect(check.mock.calls.length).toBe(calls);
  });

  it.each(["?host=", "&host="])(
    "covers an invite chip's server name wherever the link puts %s",
    (param) => {
      const selector = `.streamer-mode .message-link-chip[data-invite-code][data-raw*="${param}"] .mlc-channel`;
      expect(cascadedDeclaration(selector, "color")?.important).toBe(true);
    },
  );

  it("marks an element with the attribute the CSS covers", () => {
    const span = markSensitive(document.createElement("span"));
    expect(span.hasAttribute("data-sensitive")).toBe(true);
  });
});
