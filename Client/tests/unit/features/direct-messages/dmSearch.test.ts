import { describe, expect, it } from "vitest";
import type { DmChannel } from "../../../../src/stores/dm.store";
import { dmMatchesQuery, dmSearchText } from "../../../../src/features/direct-messages/dmSearch";

const bob = { id: 2, username: "bob_77", displayName: "Robert", avatar: "", status: "online" };
const cy = { id: 3, username: "cyan", displayName: "", avatar: "", status: "online" };
const dee = { id: 4, username: "deedee", displayName: "Dee", avatar: "", status: "online" };
const eve = { id: 5, username: "evelyn", displayName: "", avatar: "", status: "online" };

function dm(overrides: Partial<DmChannel>): DmChannel {
  return {
    channelId: 1,
    recipient: bob,
    participants: [bob],
    name: "",
    isGroup: false,
    lastMessageId: null,
    lastMessage: "",
    lastMessageAt: "",
    unreadCount: 0,
    mentionCount: 0,
    ...overrides,
  };
}

const matches = (d: DmChannel, q: string): boolean => dmMatchesQuery(dmSearchText(d), q);

describe("DM search", () => {
  it("finds a 1:1 by its display name and by the account name behind it", () => {
    const d = dm({});
    expect(matches(d, "robert")).toBe(true);
    expect(matches(d, "BOB_7")).toBe(true);
    expect(matches(d, "zed")).toBe(false);
  });

  it("finds a named group by any member, not only its name", () => {
    const d = dm({
      isGroup: true,
      name: "Lunch crew",
      recipient: bob,
      participants: [bob, cy, dee],
    });
    expect(matches(d, "lunch")).toBe(true);
    expect(matches(d, "cyan")).toBe(true);
    expect(matches(d, "dee")).toBe(true);
    expect(matches(d, "robert")).toBe(true);
  });

  it("finds an unnamed group's member the label cuts off after three names", () => {
    const d = dm({ isGroup: true, participants: [bob, cy, dee, eve] });
    expect(matches(d, "evelyn")).toBe(true);
  });

  it("matches everything for a blank query and trims the typed text", () => {
    expect(matches(dm({}), "")).toBe(true);
    expect(matches(dm({}), "   ")).toBe(true);
    expect(matches(dm({}), "  robert ")).toBe(true);
  });
});
