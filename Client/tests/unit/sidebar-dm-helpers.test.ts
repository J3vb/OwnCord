import { muteChannel, unmuteChannel } from "@lib/prefs/channelMutes";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ApiClientError } from "@lib/api";
import {
  selectDmConversation,
  handleCreateDm,
  handleCreateGroupDm,
  buildDmConversations,
  type DmHelperDeps,
} from "../../src/features/direct-messages/SidebarDmHelpers";
import { channelsStore } from "../../src/stores/channels.store";
import { dmStore, addDmChannel, addDmToChannelsStore } from "../../src/stores/dm.store";
import { membersStore } from "../../src/stores/members.store";
import { uiStore } from "../../src/stores/ui.store";
import type { Channel } from "../../src/stores/channels.store";
import type { DmChannel } from "../../src/stores/dm.store";
import { dmRecipient, makeDm, resetDmAndUiState } from "../helpers/dmHarness";
import { resetMembersState } from "../helpers/storeResets";
import { resetChannelsState } from "../helpers/storeSeeds";
import { makeChannel } from "../helpers/channelFactory";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function resetStores(): void {
  resetChannelsState();
  resetMembersState();
  resetDmAndUiState();
}

function makeDmChannel(overrides: Partial<DmChannel> = {}): DmChannel {
  const base = makeDm(overrides);
  // A 1:1 DM's participant list IS its recipient, so a fixture that overrides
  // only `recipient` should not silently keep the default's participants.
  return base.participants.length > 0 ? base : { ...base, participants: [base.recipient] };
}

function seedChannel(
  channel: Pick<Channel, "id" | "name" | "type">,
  activeChannelId?: number,
): void {
  channelsStore.setState((prev) => {
    const next = new Map(prev.channels);
    next.set(channel.id, makeChannel(channel));
    return activeChannelId === undefined
      ? { ...prev, channels: next }
      : { ...prev, channels: next, activeChannelId };
  });
}

function makeDeps(overrides: Partial<DmHelperDeps> = {}): DmHelperDeps {
  return {
    api: {
      createDm: vi.fn().mockResolvedValue({
        channel_id: 200,
        recipient: dmRecipient(20, "Bob"),
      }),
    } as unknown as DmHelperDeps["api"],
    getToast: vi.fn().mockReturnValue({ show: vi.fn() }),
    getChannelBeforeDm: vi.fn().mockReturnValue(null),
    setChannelBeforeDm: vi.fn(),
    ...overrides,
  };
}

async function createDmRejecting(reason: unknown): Promise<ReturnType<typeof vi.fn>> {
  const show = vi.fn();
  const deps = makeDeps({
    api: { createDm: vi.fn().mockRejectedValue(reason) } as unknown as DmHelperDeps["api"],
    getToast: vi.fn().mockReturnValue({ show }),
  });
  await handleCreateDm(20, deps);
  return show;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("SidebarDmHelpers", () => {
  beforeEach(() => {
    resetStores();
  });

  // -------------------------------------------------------------------------
  // addDmToChannelsStore
  // -------------------------------------------------------------------------

  describe("addDmToChannelsStore", () => {
    it("adds a DM channel to channelsStore when it does not exist", () => {
      const dm = makeDmChannel({ channelId: 100, unreadCount: 3 });
      addDmToChannelsStore(dm);

      const ch = channelsStore.getState().channels.get(100);
      expect(ch).toBeDefined();
      expect(ch!.id).toBe(100);
      expect(ch!.name).toBe("Alice");
      expect(ch!.type).toBe("dm");
      expect(ch!.category).toBeNull();
      expect(ch!.position).toBe(0);
      expect(ch!.unreadCount).toBe(3);
    });

    it("does not rewrite an existing channel whose name already matches", () => {
      // Pre-populate with a channel that already carries the DM's display name
      seedChannel({ id: 100, name: "Alice", type: "dm" });

      const dm = makeDmChannel({ channelId: 100 });
      addDmToChannelsStore(dm);

      // Name should remain unchanged
      const ch = channelsStore.getState().channels.get(100);
      expect(ch!.name).toBe("Alice");
    });

    it("overwrites an existing channel with an empty name", () => {
      // Pre-populate with a channel that has an empty name (server sends DMs with name='')
      seedChannel({ id: 100, name: "", type: "dm" });

      const dm = makeDmChannel({ channelId: 100 });
      addDmToChannelsStore(dm);

      // Name should be updated to recipient username
      const ch = channelsStore.getState().channels.get(100);
      expect(ch!.name).toBe("Alice");
    });
  });

  // -------------------------------------------------------------------------
  // selectDmConversation
  // -------------------------------------------------------------------------

  describe("selectDmConversation", () => {
    it("saves current non-DM channel before switching", () => {
      // Set a text channel as active
      seedChannel({ id: 1, name: "general", type: "text" }, 1);

      const deps = makeDeps();
      const dm = makeDmChannel();
      selectDmConversation(dm, deps);

      expect(deps.setChannelBeforeDm).toHaveBeenCalledWith(1);
    });

    it("does not save channel if current channel is a DM", () => {
      // Set a DM channel as active
      seedChannel({ id: 50, name: "OtherDm", type: "dm" }, 50);

      const deps = makeDeps();
      const dm = makeDmChannel();
      selectDmConversation(dm, deps);

      expect(deps.setChannelBeforeDm).not.toHaveBeenCalled();
    });

    it("does not save channel when no active channel", () => {
      const deps = makeDeps();
      const dm = makeDmChannel();
      selectDmConversation(dm, deps);

      expect(deps.setChannelBeforeDm).not.toHaveBeenCalled();
    });

    it("sets activeDmUserId in UI store", () => {
      const deps = makeDeps();
      const dm = makeDmChannel({
        recipient: dmRecipient(10, "Alice"),
      });
      selectDmConversation(dm, deps);

      expect(uiStore.getState().activeDmUserId).toBe(10);
    });

    it("switches sidebar mode to dms", () => {
      const deps = makeDeps();
      const dm = makeDmChannel();
      selectDmConversation(dm, deps);

      expect(uiStore.getState().sidebarMode).toBe("dms");
    });

    it("clears DM unread count", () => {
      // Add a DM channel with unreads
      addDmChannel(makeDmChannel({ channelId: 100, unreadCount: 5 }));

      const deps = makeDeps();
      selectDmConversation(makeDmChannel({ channelId: 100, unreadCount: 5 }), deps);

      const dmChannels = dmStore.getState().channels;
      const dm = dmChannels.find((c) => c.channelId === 100);
      expect(dm!.unreadCount).toBe(0);
    });

    it("adds DM channel to channelsStore and sets it as active", () => {
      const deps = makeDeps();
      const dm = makeDmChannel({ channelId: 100 });
      selectDmConversation(dm, deps);

      const ch = channelsStore.getState().channels.get(100);
      expect(ch).toBeDefined();
      expect(channelsStore.getState().activeChannelId).toBe(100);
    });
  });

  // -------------------------------------------------------------------------
  // handleCreateDm
  // -------------------------------------------------------------------------

  describe("handleCreateDm", () => {
    it("creates a DM via API and switches to it", async () => {
      const deps = makeDeps();
      await handleCreateDm(20, deps);

      expect(deps.api.createDm).toHaveBeenCalledWith(20);

      // Should have added to DM store
      const dmChannels = dmStore.getState().channels;
      expect(dmChannels.length).toBe(1);
      expect(dmChannels[0]!.channelId).toBe(200);
      expect(dmChannels[0]!.recipient.username).toBe("Bob");

      // Should have switched sidebar mode to dms
      expect(uiStore.getState().sidebarMode).toBe("dms");
    });

    it("uses member store status as fallback when API returns no status", async () => {
      // Add a member with a known status
      membersStore.setState((prev) => ({
        ...prev,
        members: new Map([
          [20, { id: 20, username: "Bob", avatar: null, role: "member", status: "idle" as const }],
        ]),
      }));

      const mockApi = {
        createDm: vi.fn().mockResolvedValue({
          channel_id: 200,
          recipient: { id: 20, username: "Bob", avatar: "", status: undefined },
        }),
      };
      const deps = makeDeps({ api: mockApi as unknown as DmHelperDeps["api"] });

      await handleCreateDm(20, deps);

      const dmChannels = dmStore.getState().channels;
      expect(dmChannels[0]!.recipient.status).toBe("idle");
    });

    it("falls back to 'offline' when neither API nor member store has status", async () => {
      const mockApi = {
        createDm: vi.fn().mockResolvedValue({
          channel_id: 200,
          recipient: { id: 999, username: "Unknown", avatar: "", status: undefined },
        }),
      };
      const deps = makeDeps({ api: mockApi as unknown as DmHelperDeps["api"] });

      await handleCreateDm(999, deps);

      const dmChannels = dmStore.getState().channels;
      expect(dmChannels[0]!.recipient.status).toBe("offline");
    });

    it("shows error toast on API failure", async () => {
      const mockShow = await createDmRejecting(new Error("Network error"));

      expect(mockShow).toHaveBeenCalledWith("Network error", "error");
    });

    it("shows the app's neutral text for a 403, never the server's", async () => {
      const mockShow = await createDmRejecting(
        new ApiClientError(403, "FORBIDDEN", "cannot create DM: server words"),
      );

      expect(mockShow).toHaveBeenCalledWith("You can't message this user right now.", "error");
    });

    it("keeps the server's own text for a 403 that is not FORBIDDEN", async () => {
      const mockShow = await createDmRejecting(
        new ApiClientError(403, "TIMED_OUT", "You are timed out"),
      );

      expect(mockShow).toHaveBeenCalledTimes(1);
      expect(mockShow.mock.calls[0]![0]).toBe("You are timed out");
    });

    it("keeps the normal error copy for a 404", async () => {
      const mockShow = await createDmRejecting(
        new ApiClientError(404, "NOT_FOUND", "user not found"),
      );

      expect(mockShow).toHaveBeenCalledTimes(1);
      expect(mockShow.mock.calls[0]![0]).toBe("That item no longer exists.");
    });

    it("shows generic error toast for non-Error exceptions", async () => {
      const mockShow = await createDmRejecting("string error");

      expect(mockShow).toHaveBeenCalledWith("Failed to create DM", "error");
    });

    it("handles null toast gracefully on error", async () => {
      const mockApi = {
        createDm: vi.fn().mockRejectedValue(new Error("fail")),
      };
      const deps = makeDeps({
        api: mockApi as unknown as DmHelperDeps["api"],
        getToast: vi.fn().mockReturnValue(null),
      });

      // Should not throw
      await handleCreateDm(20, deps);
    });
  });

  describe("handleCreateGroupDm", () => {
    const created = {
      channel_id: 300,
      recipient: dmRecipient(20, "Bob"),
      recipients: [dmRecipient(20, "Bob"), dmRecipient(21, "Cy")],
      is_group: true,
      name: "Crew",
      last_message_id: null,
      last_message: "",
      last_message_at: "",
      unread_count: 0,
    };

    async function createGroup(
      outcome: { ok: unknown } | { fail: unknown },
    ): Promise<{ result: string | null; show: ReturnType<typeof vi.fn> }> {
      const show = vi.fn();
      const createGroupDm = vi
        .fn()
        .mockImplementation(() =>
          "ok" in outcome ? Promise.resolve(outcome.ok) : Promise.reject(outcome.fail),
        );
      const deps = makeDeps({
        api: { createGroupDm } as unknown as DmHelperDeps["api"],
        getToast: vi.fn().mockReturnValue({ show }),
      });
      return { result: await handleCreateGroupDm([20, 21], "Crew", deps), show };
    }

    it("resolves null and opens the group on success", async () => {
      const { result, show } = await createGroup({ ok: created });
      expect(result).toBeNull();
      expect(show).not.toHaveBeenCalled();
      expect(dmStore.getState().channels.some((c) => c.channelId === 300)).toBe(true);
      expect(channelsStore.getState().activeChannelId).toBe(300);
    });

    it("hands a refusal back for the picker to show, in plain words, without a toast", async () => {
      const { result, show } = await createGroup({
        fail: new ApiClientError(403, "FORBIDDEN", "cannot add this user to a group DM"),
      });
      expect(result).toBe(
        "One of these people can't be added right now. A pending message request can cause this.",
      );
      expect(show).not.toHaveBeenCalled();
      expect(dmStore.getState().channels).toHaveLength(0);
    });

    it("hands back the server's words for other refusals and a fallback for a bare failure", async () => {
      const limited = await createGroup({
        fail: new ApiClientError(429, "RATE_LIMITED", "too many group DMs"),
      });
      expect(limited.result).not.toBeNull();
      expect(limited.result).not.toBe("Failed to create group DM");
      const bare = await createGroup({ fail: "string error" });
      expect(bare.result).toBe("Failed to create group DM");
    });
  });

  // -------------------------------------------------------------------------
  // buildDmConversations
  // -------------------------------------------------------------------------

  describe("buildDmConversations", () => {
    it("returns empty array when no DM channels exist", () => {
      const result = buildDmConversations(null);
      expect(result).toEqual([]);
    });

    it("carries the end of a timed mute and nothing for a plain one", () => {
      addDmChannel(makeDmChannel({ channelId: 100 }));
      addDmChannel(makeDmChannel({ channelId: 101 }));
      muteChannel(100, 3_600_000);
      muteChannel(101);
      try {
        const rows = buildDmConversations(null);
        const timed = rows.find((r) => r.channelId === 100);
        const plain = rows.find((r) => r.channelId === 101);
        expect(timed!.muted).toBe(true);
        expect(timed!.mutedUntil).toBeGreaterThan(Date.now());
        expect(plain!.muted).toBe(true);
        expect("mutedUntil" in plain!).toBe(false);
      } finally {
        unmuteChannel(100);
        unmuteChannel(101);
      }
    });

    it("maps DM channels to DmConversation objects", () => {
      addDmChannel(
        makeDmChannel({
          channelId: 100,
          recipient: { id: 10, username: "Alice", avatar: "alice.png", status: "online" },
          lastMessage: "Hello!",
          lastMessageAt: "2025-01-01T00:00:00Z",
          unreadCount: 3,
          mentionCount: 1,
        }),
      );

      const result = buildDmConversations(null);
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        channelId: 100,
        userId: 10,
        username: "Alice",
        avatar: "alice.png",
        status: "online",
        isGroup: false,
        participants: [{ id: 10, username: "Alice", avatar: "alice.png" }],
        searchText: "alice",
        lastMessage: "Hello!",
        timestamp: "2025-01-01T00:00:00Z",
        unread: true,
        // The real counts ride along so the sidebar can render badges rather
        // than a bare dot, and so DM mentions survive a reconnect.
        unreadCount: 3,
        mentionCount: 1,
        muted: false,
        active: false,
      });
    });

    // Active is keyed on the CHANNEL, not the recipient: a group DM has no
    // single recipient, and the same person can be in both a 1:1 and a group.
    it("marks conversation as active when the channel is the active one", () => {
      addDmChannel(
        makeDmChannel({
          channelId: 100,
          recipient: dmRecipient(10, "Alice"),
        }),
      );

      const result = buildDmConversations(100);
      expect(result[0]!.active).toBe(true);
    });

    it("does not mark conversation as active when the channel does not match", () => {
      addDmChannel(
        makeDmChannel({
          channelId: 100,
          recipient: dmRecipient(10, "Alice"),
        }),
      );

      const result = buildDmConversations(999);
      expect(result[0]!.active).toBe(false);
    });

    it("uses 'No messages yet' when the DM was never messaged", () => {
      addDmChannel(
        makeDmChannel({
          channelId: 100,
          lastMessage: "",
        }),
      );

      const result = buildDmConversations(null);
      expect(result[0]!.lastMessage).toBe("No messages yet");
    });

    it("sets unread to false when unreadCount is 0", () => {
      addDmChannel(
        makeDmChannel({
          channelId: 100,
          unreadCount: 0,
        }),
      );

      const result = buildDmConversations(null);
      expect(result[0]!.unread).toBe(false);
    });

    it("uses avatar null when avatar is empty string", () => {
      addDmChannel(
        makeDmChannel({
          channelId: 100,
          recipient: dmRecipient(10, "Alice"),
        }),
      );

      const result = buildDmConversations(null);
      expect(result[0]!.avatar).toBeNull();
    });

    it("defaults status to 'offline' when status is undefined", () => {
      addDmChannel(
        makeDmChannel({
          channelId: 100,
          recipient: {
            id: 10,
            username: "Alice",
            avatar: "",
            status: undefined as unknown as string,
          },
        }),
      );

      const result = buildDmConversations(null);
      expect(result[0]!.status).toBe("offline");
    });

    it("handles multiple DM channels", () => {
      addDmChannel(
        makeDmChannel({
          channelId: 100,
          recipient: dmRecipient(10, "Alice"),
        }),
      );
      addDmChannel(
        makeDmChannel({
          channelId: 101,
          recipient: dmRecipient(11, "Bob", "idle"),
        }),
      );

      const result = buildDmConversations(101);
      expect(result).toHaveLength(2);
      // Bob was added second so goes first (addDmChannel prepends)
      const bob = result.find((c) => c.username === "Bob");
      const alice = result.find((c) => c.username === "Alice");
      expect(bob!.active).toBe(true);
      expect(alice!.active).toBe(false);
    });
  });
});
