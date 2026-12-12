import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lib/ui/toast", () => ({ showToast: vi.fn() }));

import { showToast } from "@lib/ui/toast";
import { channelsStore, setVoiceTextChat } from "@stores/channels.store";
import type { Channel } from "@stores/channels.store";
import { applyServerTime } from "@lib/net/serverClock";
import { resetNewMemberWait, setNewMemberWait } from "./newMemberWait";
import {
  actionLock,
  postingLock,
  refuseAction,
  refusalText,
  restrictionText,
  type RefusalSurface,
} from "./postingGate";
import { resetSafetyStore, setActiveTimeout } from "./store";

const SURFACES: readonly RefusalSurface[] = [
  "forumPost",
  "forward",
  "pollCreate",
  "pollVote",
  "threadCreate",
];

const at = (ms: number): string => new Date(Date.now() + ms).toISOString();

function setChannels(...channels: Array<Partial<Channel> & { id: number }>): void {
  channelsStore.setState((prev) => ({
    ...prev,
    channels: new Map(channels.map((c) => [c.id, c as unknown as Channel])),
  }));
}

describe("refusalText", () => {
  it.each([
    ["TIMED_OUT", "You're timed out"],
    ["SLOW_MODE", "Slow mode is on. Try again in a moment"],
    ["NEW_MEMBER_WAIT", "New members wait a few minutes before they can do this."],
    ["MENTION_LIMIT", "Too many mentions, wait a moment."],
  ])("gives %s one text on every surface", (code, text) => {
    for (const surface of SURFACES) expect(refusalText(code, surface)).toBe(text);
  });

  it("tells a moderation timeout from a slow server", () => {
    for (const surface of SURFACES) {
      expect(refusalText("TIMED_OUT", surface)).not.toBe(refusalText("REQUEST_TIMEOUT", surface));
    }
    expect(refusalText("REQUEST_TIMEOUT", "forward")).toBe("The server took too long");
  });

  it("keeps each surface's own wording for its other codes", () => {
    expect(refusalText("FORBIDDEN", "forumPost")).toBe("You can't post in this forum");
    expect(refusalText("FORBIDDEN", "forward")).toBe("You can't post there");
    expect(refusalText("FORBIDDEN", "pollCreate")).toBe("You can't post a poll here");
    expect(refusalText("FORBIDDEN", "pollVote")).toBe("You can't do that here");
    expect(refusalText("FORBIDDEN", "threadCreate")).toBe("You can't start a thread here");
    expect(refusalText("POLL_ENDED", "pollVote")).toBe("This poll has ended");
    expect(refusalText("OFFLINE", "forward")).toBe("Not connected");
  });

  it("falls back to the surface's default for an unknown or missing code", () => {
    expect(refusalText("NOPE", "forumPost")).toBe("Couldn't create the post");
    expect(refusalText(null, "forward")).toBe("Couldn't forward");
    expect(refusalText("constructor", "pollCreate")).toBe("Couldn't post the poll");
    expect(refusalText("POLL_ENDED", "threadCreate")).toBe("Couldn't create the thread");
    expect(refusalText("x", "pollVote")).toBe("Couldn't update the poll");
  });
});

describe("the locks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-11T12:00:00Z"));
    applyServerTime(undefined);
  });

  afterEach(() => {
    resetNewMemberWait();
    resetSafetyStore();
    setChannels();
    setVoiceTextChat(true);
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("orders a timeout, the wait, then can_send", () => {
    setChannels({ id: 1, type: "text", canSend: false });
    expect(postingLock(1)).toBe("You don't have permission to send messages here");
    setNewMemberWait(at(60_000));
    expect(postingLock(1)).toBe("New members can post in 1:00");
    setActiveTimeout(at(3_600_000));
    expect(postingLock(1)).toMatch(/^You can't send messages until /);
  });

  it("says an announcement channel is read-only for the viewer", () => {
    setChannels({ id: 1, type: "announcement", canSend: false });
    expect(postingLock(1)).not.toBeNull();
    expect(postingLock(1)).not.toBe("You don't have permission to send messages here");
  });

  it("lets go when a timeout or wait ends, or can_send flips to true", () => {
    setChannels({ id: 1, type: "text", canSend: false });
    setNewMemberWait(at(30_000));
    setActiveTimeout(at(3_600_000));
    expect(postingLock(1)).not.toBeNull();
    resetSafetyStore();
    expect(postingLock(1)).toBe("New members can post in 0:30");
    // The wait runs out on the server's clock.
    vi.advanceTimersByTime(31_000);
    expect(postingLock(1)).not.toBe("New members can post in 0:00");
    setChannels({ id: 1, type: "text", canSend: true });
    expect(postingLock(1)).toBeNull();
  });

  it("reads a closed voice chat live, from the server switch or the channel's own", () => {
    setChannels({ id: 5, type: "voice", canSend: true });
    expect(postingLock(5)).toBeNull();
    setVoiceTextChat(false);
    expect(postingLock(5)).toBe("Text chat is turned off in this voice channel");
    setChannels({ id: 5, type: "voice", canSend: true, textChat: "on" });
    expect(postingLock(5)).toBeNull();
    setChannels({ id: 5, type: "voice", canSend: true, textChat: "off" });
    setVoiceTextChat(true);
    expect(postingLock(5)).toBe("Text chat is turned off in this voice channel");
  });

  it("locks actions on a timeout, then the wait, and toasts a refused tap", () => {
    expect(actionLock("voice")).toBeNull();
    expect(refuseAction("voice")).toBe(false);
    expect(showToast).not.toHaveBeenCalled();

    setNewMemberWait(at(300_000));
    expect(actionLock("react")).toMatch(/^New members can add reactions at /);
    setActiveTimeout(at(3_600_000));
    expect(actionLock("react")).toMatch(/^You can't add reactions until /);
    expect(refuseAction("voice")).toBe(true);
    expect(showToast).toHaveBeenCalledWith(
      expect.stringMatching(/^You can't join voice until /),
      "info",
    );
  });

  it("builds the restriction text from plain inputs", () => {
    expect(restrictionText("voice", null, null)).toBeNull();
    expect(restrictionText("voice", null, Date.now() + 60_000)).toMatch(
      /^New members can join voice at /,
    );
    expect(restrictionText("react", { expiresAt: at(60_000) }, null)).toMatch(
      /^You can't add reactions until /,
    );
  });
});
