import { describe, it, expect, vi, afterEach } from "vitest";
import { createRingController } from "@lib/voice/callRing";
import type { VoiceState } from "@stores/voice.store";
import { syncCallsWithVoice } from "./callVoiceSync";
import { readCallClock, resetCallClock } from "./callClock";

function voiceState(currentChannelId: number | null, roster: readonly number[]): VoiceState {
  return {
    currentChannelId,
    voiceStatus: "idle",
    voiceUsers: new Map([[77, new Map(roster.map((id) => [id, {}]))]]),
    localCamera: false,
  } as unknown as VoiceState;
}

function ringing() {
  const onMissed = vi.fn();
  const ringCtrl = createRingController({
    onRingStateChange: () => {},
    onChime: () => {},
    onAccept: () => {},
    onDecline: () => {},
    onMissed,
  });
  ringCtrl.incoming({ channelId: 77, fromUserId: 2, fromUsername: "bob" });
  return { ringCtrl, onMissed };
}

const host = (ringCtrl: ReturnType<typeof ringing>["ringCtrl"]) => ({
  ringCtrl,
  outgoingCall: null,
  cameraOnJoin: null,
});

describe("an incoming ring answered on another device of the account", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stops ringing, without a missed call, once the account's own row is in the room", () => {
    vi.useFakeTimers();
    const { ringCtrl, onMissed } = ringing();
    syncCallsWithVoice(voiceState(null, [1, 2]), host(ringCtrl), () => 1);
    expect(ringCtrl.current()).toBeNull();
    vi.advanceTimersByTime(30_000);
    expect(onMissed).not.toHaveBeenCalled();
  });

  it("keeps ringing while only other people are in the room", () => {
    vi.useFakeTimers();
    const { ringCtrl, onMissed } = ringing();
    syncCallsWithVoice(voiceState(null, [2, 3]), host(ringCtrl), () => 1);
    expect(ringCtrl.current()).not.toBeNull();
    vi.advanceTimersByTime(30_000);
    expect(onMissed).toHaveBeenCalledTimes(1);
  });
});

describe("the call's start", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetCallClock();
  });

  it("is stamped by a voice change with no panel or tab mounted, so a later reader gets that time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
    resetCallClock();
    const joined = Date.now();
    const state = voiceState(77, [1, 2]);
    syncCallsWithVoice(state, host(ringing().ringCtrl), () => 1);
    // A surface that mounts 40 s later is the first reader: it must not time from now.
    vi.advanceTimersByTime(40_000);
    expect(readCallClock(state, 1)).toBe(joined);
  });
});
