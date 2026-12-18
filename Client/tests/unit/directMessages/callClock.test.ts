/**
 * The call's start, shared by the DM call panel, the popup chat's strip and a
 * chat tab: the moment someone else was first in the room you are in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCallClock, resetCallClock } from "../../../src/features/direct-messages/callClock";
import { runSessionResets } from "../../../src/lib/net/sessionRegistry";
import type { VoiceState } from "../../../src/stores/voice.store";
import { voiceUser } from "../../helpers/voiceUsers";

const SELF = 1;
const OTTO = 2;

/** The slice of the voice store the clock reads. */
function voice(current: number | null, rooms: Record<number, number[]>): VoiceState {
  return {
    currentChannelId: current,
    voiceUsers: new Map(
      Object.entries(rooms).map(([id, users]) => [
        Number(id),
        new Map(users.map((u) => [u, voiceUser(u, { username: `user${u}` })])),
      ]),
    ),
  } as unknown as VoiceState;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
  resetCallClock();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("callClock", () => {
  it("stamps once someone else is in the room, and not while you are alone", () => {
    expect(readCallClock(voice(100, { 100: [SELF] }), SELF)).toBeNull();
    vi.advanceTimersByTime(5_000);
    const joined = Date.now();
    expect(readCallClock(voice(100, { 100: [SELF, OTTO] }), SELF)).toBe(joined);
    // A later read of the same call keeps the first stamp, whoever comes and goes.
    vi.advanceTimersByTime(60_000);
    expect(readCallClock(voice(100, { 100: [SELF, OTTO] }), SELF)).toBe(joined);
    expect(readCallClock(voice(100, { 100: [SELF] }), SELF)).toBe(joined);
  });

  it("two readers of one voice state agree, whenever they read", () => {
    const state = voice(100, { 100: [SELF, OTTO] });
    const first = readCallClock(state, SELF);
    vi.advanceTimersByTime(30_000);
    expect(readCallClock(state, SELF)).toBe(first);
  });

  it("resets when the room changes or you leave it", () => {
    const first = readCallClock(voice(100, { 100: [SELF, OTTO] }), SELF);
    vi.advanceTimersByTime(10_000);
    // Alone in another room: the old call's stamp is gone, nothing new yet.
    expect(readCallClock(voice(101, { 101: [SELF] }), SELF)).toBeNull();
    // Back in the first room with company: a new call, a new stamp.
    const second = readCallClock(voice(100, { 100: [SELF, OTTO] }), SELF);
    expect(second).not.toBe(first);
    expect(second).toBe(Date.now());
    expect(readCallClock(voice(null, {}), SELF)).toBeNull();
  });

  it("a session reset clears it", () => {
    readCallClock(voice(100, { 100: [SELF, OTTO] }), SELF);
    runSessionResets("user");
    // The same room, now with nobody else in it: no call is remembered.
    expect(readCallClock(voice(100, { 100: [SELF] }), SELF)).toBeNull();
  });
});
