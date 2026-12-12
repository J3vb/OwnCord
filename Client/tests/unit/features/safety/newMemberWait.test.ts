import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lib/ui/toast", () => ({ showToast: vi.fn() }));

import { showToast } from "@lib/ui/toast";
import { handleChannelCreate } from "../../../../src/features/channels/wsHandlers";
import { applyServerTime } from "../../../../src/lib/net/serverClock";
import { channelsStore } from "@stores/channels.store";
import type { Channel } from "@stores/channels.store";
import {
  formatCountdown,
  inNewMemberWait,
  newMemberWaitActionText,
  newMemberWaitComposerText,
  newMemberWaitStore,
  noteChannelCanSend,
  refuseJoinDuringWait,
  resetNewMemberWait,
  restrictionComposerText,
  setNewMemberWait,
} from "../../../../src/features/safety/newMemberWait";
import { resetSafetyStore, setActiveTimeout } from "../../../../src/features/safety/store";
import { applyReadySafety } from "../../../../src/features/safety/wsHandlers";
import type { Payload } from "../../../../src/features/connection/dispatchContext";

const ready = (fields: Record<string, unknown>): Payload<"ready"> =>
  fields as unknown as Payload<"ready">;

const at = (ms: number): string => new Date(Date.now() + ms).toISOString();

function withChannel(canSend: boolean): void {
  const channel = { id: 7, name: "general", type: "text", canSend } as unknown as Channel;
  channelsStore.setState((prev) => ({ ...prev, channels: new Map([[7, channel]]) }));
}

describe("the new-member wait", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-11T12:00:00Z"));
    applyServerTime(undefined);
  });

  afterEach(() => {
    resetNewMemberWait();
    resetSafetyStore();
    channelsStore.setState((prev) => ({ ...prev, channels: new Map() }));
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("counts down from ready's end time and clears itself when it passes", () => {
    setNewMemberWait(at(192_000));
    expect(inNewMemberWait()).toBe(true);
    expect(newMemberWaitComposerText(undefined)).toBe("New members can post in 3:12");

    vi.advanceTimersByTime(60_000);
    expect(newMemberWaitComposerText(false)).toBe("New members can post in 2:12");

    vi.advanceTimersByTime(132_000);
    expect(newMemberWaitStore.getState()).toBeNull();
    expect(newMemberWaitComposerText(false)).toBeNull();
    // The ticker stopped with it.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("every ready sets the wait, and one without the field ends it", () => {
    applyReadySafety(undefined, ready({ new_member_wait_until: at(120_000) }));
    expect(newMemberWaitStore.getState()?.secondsLeft).toBe(120);
    applyReadySafety(undefined, ready({}));
    expect(inNewMemberWait()).toBe(false);
  });

  it("is off for a ready without the field, a past time or an unreadable one", () => {
    setNewMemberWait(at(60_000));
    setNewMemberWait(undefined);
    expect(inNewMemberWait()).toBe(false);
    setNewMemberWait(at(-1_000));
    expect(inNewMemberWait()).toBe(false);
    setNewMemberWait("not a time");
    expect(inNewMemberWait()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reads the end on the server's clock", () => {
    // The server runs a minute ahead: a wait ending in 90 s by it has 30 s left.
    applyServerTime(Date.now() + 60_000);
    setNewMemberWait(new Date(Date.now() + 90_000).toISOString());
    expect(newMemberWaitStore.getState()?.secondsLeft).toBe(30);
  });

  it("shows no notice where the server already says the channel is open", () => {
    setNewMemberWait(at(60_000));
    withChannel(true);
    expect(restrictionComposerText(7)).toBeNull();
    withChannel(false);
    expect(restrictionComposerText(7)).toBe("New members can post in 1:00");
    // A DM carries no can_send of its own.
    expect(restrictionComposerText(99)).toBe("New members can post in 1:00");
  });

  it("puts a timeout's own text ahead of the wait", () => {
    setNewMemberWait(at(60_000));
    setActiveTimeout(at(3_600_000));
    expect(restrictionComposerText(99)).toMatch(/^You can't send messages until /);
  });

  it("says when voice and reactions open", () => {
    expect(newMemberWaitActionText("voice")).toBeNull();
    setNewMemberWait(at(300_000));
    expect(newMemberWaitActionText("voice")).toMatch(/^New members can join voice at /);
    expect(newMemberWaitActionText("react")).toMatch(/^New members can add reactions at /);
  });

  it("ends early when a channel frame opens posting, and only then", () => {
    setNewMemberWait(at(300_000));
    noteChannelCanSend(false);
    expect(inNewMemberWait()).toBe(true);
    handleChannelCreate({
      id: 7,
      name: "general",
      type: "text",
      category: null,
      position: 0,
      can_send: true,
    } as unknown as Payload<"channel_create">);
    expect(inNewMemberWait()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a voice join refused by the wait says why", () => {
    expect(refuseJoinDuringWait()).toBe(false);
    expect(showToast).not.toHaveBeenCalled();
    setNewMemberWait(at(300_000));
    expect(refuseJoinDuringWait()).toBe(true);
    expect(showToast).toHaveBeenCalledWith(
      expect.stringMatching(/^New members can join voice at /),
      "info",
    );
  });

  it("formats a countdown in minutes, and hours past one", () => {
    expect(formatCountdown(0)).toBe("0:00");
    expect(formatCountdown(59)).toBe("0:59");
    expect(formatCountdown(600)).toBe("10:00");
    expect(formatCountdown(3_723)).toBe("1:02:03");
  });
});
