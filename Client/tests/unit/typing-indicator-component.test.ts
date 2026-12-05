import { describe, it, expect, beforeEach, vi } from "vitest";
import { useMountContainer } from "../helpers/mountContainer";
import { createTypingIndicator } from "../../src/features/messaging/TypingIndicator";
import { membersStore, setMembers, setTyping, updateMemberProfile } from "@stores/members.store";
import type { ReadyMember } from "@lib/types";

const MEMBER_BOB: ReadyMember = {
  role_ids: [],
  id: 2,
  username: "bob",
  avatar: null,
  role: "member",
  status: "online",
  display_name: "Bobby",
};

const MEMBER_CAROL: ReadyMember = {
  role_ids: [],
  id: 3,
  username: "carol",
  avatar: null,
  role: "member",
  status: "online",
  display_name: "Caro",
};

function resetStore(): void {
  membersStore.setState(() => ({
    members: new Map(),
    typingUsers: new Map(),
    roleRevision: 0,
  }));
}

describe("TypingIndicator", () => {
  let container: HTMLDivElement;

  useMountContainer(
    (c) => {
      container = c;
    },
    () => vi.useRealTimers(),
  );

  beforeEach(() => {
    vi.useFakeTimers();
    resetStore();
  });

  it("renders the member's display name, not the raw username, for a single typer", () => {
    setMembers([MEMBER_BOB]);
    setTyping(100, 2);

    const indicator = createTypingIndicator({ channelId: 100, currentUserId: 1 });
    indicator.mount(container);

    expect(container.textContent).toContain("Bobby is typing...");
    expect(container.textContent).not.toContain("bob is typing...");

    indicator.destroy?.();
  });

  it("renders display names, not raw usernames, for two typers", () => {
    setMembers([MEMBER_BOB, MEMBER_CAROL]);
    setTyping(100, 2);
    setTyping(100, 3);

    const indicator = createTypingIndicator({ channelId: 100, currentUserId: 1 });
    indicator.mount(container);

    const text = container.textContent ?? "";
    expect(text).toContain("Bobby");
    expect(text).toContain("Caro");
    expect(text).not.toContain("bob and");
    expect(text).not.toContain("carol are");

    indicator.destroy?.();
  });

  describe("a repeated typing heartbeat", () => {
    /** Mounts channel 100's indicator with Bob typing and records its DOM writes. */
    function watched(): { records: MutationRecord[]; destroy: () => void } {
      setMembers([MEMBER_BOB, MEMBER_CAROL]);
      setTyping(100, 2);
      membersStore.flush();
      const indicator = createTypingIndicator({ channelId: 100, currentUserId: 1 });
      indicator.mount(container);
      const records: MutationRecord[] = [];
      const observer = new MutationObserver((list) => records.push(...list));
      observer.observe(container.querySelector(".typing-bar")!, {
        childList: true,
        characterData: true,
        subtree: true,
      });
      return {
        records,
        destroy: () => {
          records.push(...observer.takeRecords());
          observer.disconnect();
          indicator.destroy?.();
        },
      };
    }

    it("leaves the store's typing map as it is and only restarts the 5 s timer", () => {
      setTyping(100, 2);
      membersStore.flush();
      const before = membersStore.getState().typingUsers;
      vi.advanceTimersByTime(4_000);
      setTyping(100, 2);
      membersStore.flush();
      expect(membersStore.getState().typingUsers).toBe(before);
      vi.advanceTimersByTime(4_000);
      expect(membersStore.getState().typingUsers.get(100)?.has(2)).toBe(true);
      vi.advanceTimersByTime(1_000);
      membersStore.flush();
      expect(membersStore.getState().typingUsers.get(100)?.has(2) ?? false).toBe(false);
    });

    it("does not rewrite the live region when the same person is still typing", () => {
      const w = watched();
      setTyping(100, 2);
      membersStore.flush();
      w.destroy();
      expect(w.records).toEqual([]);
    });

    it("does not touch the indicator when someone types in another channel", () => {
      const w = watched();
      setTyping(200, 3);
      membersStore.flush();
      w.destroy();
      expect(w.records).toEqual([]);
    });

    it("follows a typer's new display name", () => {
      const w = watched();
      updateMemberProfile(2, { username: "bob", avatar: null, displayName: "Robert" });
      membersStore.flush();
      const text = container.textContent;
      w.destroy();
      expect(text).toContain("Robert is typing...");
    });

    it("still rewrites it when who is typing changes", () => {
      const w = watched();
      setTyping(100, 3);
      membersStore.flush();
      const text = container.textContent;
      w.destroy();
      expect(w.records.length).toBeGreaterThan(0);
      expect(text).toContain("Bobby and Caro are typing");
    });
  });
});
