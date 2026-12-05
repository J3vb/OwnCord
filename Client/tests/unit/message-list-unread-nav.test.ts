/**
 * P4-03 (DP-14 part 1): unread navigation within the loaded window.
 *
 * - Step A: a channel counts as read once the reader has seen its bottom with
 *   the window focused, or focus returns while the bottom is in view.
 * - Step B: opening a channel with unread messages shows the "N new messages
 *   since <time>" bar with "Mark as read", and lands on the NEW divider
 *   instead of the bottom.
 * - Step C: the ↓ button shows how many messages arrived below the view.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { createMessageList } from "../../src/features/messaging/MessageList";
import type { MessageListOptions } from "../../src/features/messaging/MessageList";
import {
  messagesStore,
  setAroundMessages,
  setChannelLoading,
  setMessages as setTailMessages,
} from "@stores/messages.store";
import type { MessageResponse } from "@lib/types";
import type { Message } from "@stores/messages.store";
import {
  channelsStore,
  setChannels,
  setActiveChannel,
  noteChannelMessage,
} from "@stores/channels.store";
import { setMarkReadSender, writeReadPointer } from "../../src/stores/readState";
import { closeSettings, openSettings } from "@stores/ui.store";
import { handleChatMessage } from "../../src/features/messaging/wsHandlers";
import { createReconnectClock } from "../../src/features/connection/dispatchContext";
import { formatMessageTimestamp } from "../../src/features/messaging/formatting";
import { resetMessagesState, resetMembersState } from "../helpers/storeResets";
import "../helpers/resizeObserverStub";
import { resetChannelsState } from "../helpers/storeSeeds";
import {
  makeListOptions,
  setMessagesFlushed,
  setDetached as setChannelDetached,
  openChannel,
  nextFrame,
  stubElementHeights,
} from "../helpers/messageListHarness";
import { buildMessage } from "../helpers/messageFactory";
import { CHANNEL_VERDICTS, readyChannel } from "../helpers/channelVerdicts";

const CHANNEL_ID = 1;
const ME = 1;
/** Stubbed scroller geometry: jsdom lays nothing out, so without these every
 *  scroll position reads as "at the bottom". */
const SCROLL_HEIGHT = 100_000;
const CLIENT_HEIGHT = 600;
/** Estimated heights MessageList uses before anything is measured (jsdom
 *  measures 0): a day or NEW divider is 32 px, an ungrouped text row 61 px. */
const DIVIDER_PX = 32;
const ROW_PX = 61;

function resetStores(): void {
  resetMessagesState();
  resetMembersState();
  resetChannelsState();
}

/** Authors alternate between two other users so no row is ever grouped, and
 *  every message is within one minute so there is exactly one day divider. */
function makeMessage(id: number, userId = 2 + (id % 2)): Message {
  return buildMessage(
    { id },
    {
      channelId: CHANNEL_ID,
      user: { id: userId, username: `user${userId}`, avatar: null },
      timestamp: new Date(Date.UTC(2024, 0, 15, 12, 0, id % 60)).toISOString(),
    },
  );
}

function range(from: number, to: number): Message[] {
  return Array.from({ length: to - from + 1 }, (_, i) => makeMessage(from + i));
}

/** The newest message the test seeded: where the server's read pointer sits when nothing is unread. */
let seededTop = 0;

function setMessages(messages: readonly Message[]): void {
  seededTop = messages.reduce((top, m) => Math.max(top, m.id), 0);
  setMessagesFlushed(CHANNEL_ID, messages);
}

function setDetached(detached: boolean): void {
  setChannelDetached(CHANNEL_ID, detached);
}

/** Seed the channel with `unread` unread messages and open it the way the app
 *  does (the badge clears and the count is snapshotted for the divider). */
function openChannelWithUnread(unread: number, pointer = Math.max(0, seededTop - unread)): void {
  openChannel(CHANNEL_ID, unread);
  writeReadPointer(CHANNEL_ID, pointer);
}

function toResponse(m: Message): MessageResponse {
  return {
    id: m.id,
    channel_id: m.channelId,
    user: m.user,
    content: m.content,
    reply_to: null,
    attachments: [],
    reactions: [],
    pinned: false,
    edited_at: null,
    deleted: false,
    timestamp: m.timestamp,
  };
}

const unreadCount = () => channelsStore.getState().channels.get(CHANNEL_ID)!.unreadCount;

describe("MessageList — unread navigation", () => {
  let container: HTMLDivElement;
  let msgList: ReturnType<typeof createMessageList> | null = null;
  let options: MessageListOptions;
  let sendMarkRead: ReturnType<typeof vi.fn<(channelId: number) => void>>;
  let hasFocus: ReturnType<typeof vi.spyOn>;
  let restoreHeights: () => void;

  beforeEach(() => {
    resetStores();
    container = document.createElement("div");
    document.body.appendChild(container);
    options = makeListOptions({ channelId: CHANNEL_ID, currentUserId: ME });
    sendMarkRead = vi.fn<(channelId: number) => void>();
    setMarkReadSender(sendMarkRead);
    hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    restoreHeights = stubElementHeights({
      scrollHeight: SCROLL_HEIGHT,
      clientHeight: CLIENT_HEIGHT,
    });
  });

  afterEach(() => {
    msgList?.destroy?.();
    msgList = null;
    container.remove();
    setMarkReadSender(null);
    hasFocus.mockRestore();
    restoreHeights();
  });

  function mount(): void {
    msgList = createMessageList(options);
    msgList.mount(container);
  }

  const root = () => container.querySelector(".messages-container") as HTMLDivElement;

  function scrollTo(top: number): void {
    root().scrollTop = top;
    root().dispatchEvent(new Event("scroll"));
  }
  const scrollToEnd = () => scrollTo(SCROLL_HEIGHT - CLIENT_HEIGHT);
  const scrollUp = () => scrollTo(300);

  // ---------------------------------------------------------------------------
  // Step A — read when seen
  // ---------------------------------------------------------------------------

  describe("Step A: marks read when the bottom is seen", () => {
    it("marks the channel read when the reader reaches the bottom with the window focused", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0, 49);
      mount();
      scrollUp();
      // A message counted while the window was unfocused (wsHandlers, Step A).
      noteChannelMessage(CHANNEL_ID, 51, false, true);

      scrollToEnd();

      expect(sendMarkRead).toHaveBeenCalledWith(CHANNEL_ID, 50);
      expect(unreadCount()).toBe(0);
    });

    it("does not mark read at the bottom while the window is unfocused", () => {
      hasFocus.mockReturnValue(false);
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      noteChannelMessage(CHANNEL_ID, 51, false, true);

      scrollUp();
      scrollToEnd();

      expect(sendMarkRead).not.toHaveBeenCalled();
      expect(unreadCount()).toBe(1);
    });

    it("marks read when focus returns with the bottom in view", () => {
      hasFocus.mockReturnValue(false);
      setMessages(range(1, 50));
      openChannelWithUnread(0, 49);
      mount();
      scrollToEnd();
      noteChannelMessage(CHANNEL_ID, 51, false, true);

      hasFocus.mockReturnValue(true);
      window.dispatchEvent(new Event("focus"));

      expect(sendMarkRead).toHaveBeenCalledWith(CHANNEL_ID, 50);
      expect(unreadCount()).toBe(0);
    });

    it("does not mark read while 50px above the bottom", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0, 49);
      mount();
      noteChannelMessage(CHANNEL_ID, 51, false, true);

      scrollTo(SCROLL_HEIGHT - CLIENT_HEIGHT - 50);

      expect(sendMarkRead).not.toHaveBeenCalled();
      expect(unreadCount()).toBe(1);

      scrollToEnd();

      expect(sendMarkRead).toHaveBeenCalledWith(CHANNEL_ID, 50);
      expect(unreadCount()).toBe(0);
    });

    it("does not mark read when focus returns while the reader is scrolled up", () => {
      hasFocus.mockReturnValue(false);
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      scrollUp();
      noteChannelMessage(CHANNEL_ID, 51, false, true);

      hasFocus.mockReturnValue(true);
      window.dispatchEvent(new Event("focus"));

      expect(sendMarkRead).not.toHaveBeenCalled();
      expect(unreadCount()).toBe(1);
    });

    // mark_read has a 5/s per-user budget the server enforces by dropping
    // frames; every scroll to the bottom must not spend it.
    it("sends no mark_read when nothing is unread", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();

      scrollUp();
      scrollToEnd();
      window.dispatchEvent(new Event("focus"));

      expect(sendMarkRead).not.toHaveBeenCalled();
    });

    // OC-0204: the bottom of a detached window is not the present.
    it("does not mark read at the bottom of a detached window", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      setDetached(true);
      mount();
      noteChannelMessage(CHANNEL_ID, 51, false, true);

      scrollUp();
      scrollToEnd();
      window.dispatchEvent(new Event("focus"));

      expect(sendMarkRead).not.toHaveBeenCalled();
      expect(unreadCount()).toBe(1);
    });

    it("does not mark read from a scroll while its channel is not the active one", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      noteChannelMessage(CHANNEL_ID, 51, false, true);
      setActiveChannel(999);

      scrollUp();
      scrollToEnd();

      expect(sendMarkRead).not.toHaveBeenCalled();
      expect(unreadCount()).toBe(1);
    });

    it("stops listening for focus once destroyed", () => {
      hasFocus.mockReturnValue(false);
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      scrollToEnd();
      noteChannelMessage(CHANNEL_ID, 51, false, true);
      msgList!.destroy!();
      msgList = null;

      hasFocus.mockReturnValue(true);
      window.dispatchEvent(new Event("focus"));

      expect(sendMarkRead).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // Step B — the unread bar and opening at the NEW divider
  // ---------------------------------------------------------------------------

  describe("Step B: unread bar and open at the divider", () => {
    const bar = () => container.querySelector<HTMLElement>('[data-testid="unread-bar"]');
    const barShown = () => bar() !== null && !bar()!.hidden;
    const barLabel = () =>
      container.querySelector('[data-testid="unread-bar-label"]')?.textContent ?? "";
    const markReadButton = () =>
      container.querySelector<HTMLButtonElement>('[data-testid="unread-bar-mark-read"]');

    it("shows the count and the time of the first unread message", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(5);
      mount();

      expect(barShown()).toBe(true);
      expect(barLabel()).toBe(
        `5 new messages since ${formatMessageTimestamp(makeMessage(46).timestamp)}`,
      );
      expect(markReadButton()?.textContent).toBe("Mark as read");
    });

    it("uses the singular for one new message", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(1);
      mount();

      expect(barLabel()).toBe(
        `1 new message since ${formatMessageTimestamp(makeMessage(50).timestamp)}`,
      );
    });

    // With #2024 a capped count (ready reports 100 for 100 or more) puts the
    // divider at the top of the loaded page, which is not the first unread
    // message, so the bar gives no time.
    it("says 99+ new messages when the count is capped", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(100);
      mount();

      expect(barShown()).toBe(true);
      expect(barLabel()).toBe("99+ new messages");
    });

    it("shows no bar when the channel opened with nothing unread", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();

      expect(barShown()).toBe(false);
    });

    it("shows no bar while the window is detached", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(5);
      setDetached(true);
      mount();

      expect(barShown()).toBe(false);
    });

    it("Mark as read clears the badge, sends mark_read and hides the bar", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(5);
      mount();
      noteChannelMessage(CHANNEL_ID, 51, false, true);

      markReadButton()!.click();

      expect(sendMarkRead).toHaveBeenCalledWith(CHANNEL_ID);
      expect(unreadCount()).toBe(0);
      expect(barShown()).toBe(false);
      // The divider stays for the rest of the visit.
      expect(container.querySelector('[data-testid="new-messages-divider"]')).not.toBeNull();
    });

    it("hides the bar once the reader reaches the bottom with the window focused", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(5);
      mount();

      hasFocus.mockReturnValue(false);
      scrollToEnd();
      expect(barShown()).toBe(true);

      hasFocus.mockReturnValue(true);
      scrollUp();
      scrollToEnd();
      expect(barShown()).toBe(false);
    });

    /** The NEW divider and the first unread row below it are inside the viewport. */
    function expectDividerInView(dividerOffset: number): void {
      const top = root().scrollTop;
      expect(top).toBeLessThanOrEqual(dividerOffset);
      expect(top + CLIENT_HEIGHT).toBeGreaterThanOrEqual(dividerOffset + DIVIDER_PX + ROW_PX);
    }

    it("opens at the NEW divider instead of the bottom", async () => {
      setMessages(range(1, 50));
      openChannelWithUnread(5);
      mount();
      await nextFrame();

      // Day divider + 45 read rows above the NEW line.
      expectDividerInView(DIVIDER_PX + 45 * ROW_PX);
      const divider = container.querySelector('[data-testid="new-messages-divider"]');
      expect(divider).not.toBeNull();
      expect((divider!.nextElementSibling as HTMLElement).dataset.testid).toBe("message-46");
    });

    describe("a revisit with nothing new", () => {
      function leaveAt(top: number): void {
        setMessages(range(1, 50));
        openChannelWithUnread(0);
        mount();
        scrollTo(top);
        msgList!.destroy?.();
      }

      it("opens where the reader left the channel", async () => {
        leaveAt(1500);
        mount();
        await nextFrame();

        expect(Math.abs(root().scrollTop - 1500)).toBeLessThanOrEqual(1);
      });

      it("opens at the bottom when the row it was left at is no longer loaded", async () => {
        leaveAt(1500);
        setMessages(range(100, 149));
        mount();
        await nextFrame();

        expect(root().scrollTop).toBeGreaterThanOrEqual(SCROLL_HEIGHT - CLIENT_HEIGHT - 100);
      });

      it("gives way to the NEW divider when unread arrived while away", async () => {
        leaveAt(300);
        openChannelWithUnread(5);
        mount();
        await nextFrame();

        expectDividerInView(DIVIDER_PX + 45 * ROW_PX);
      });

      it("gives way to a jump made before the window could be placed", async () => {
        leaveAt(1500);
        setDetached(true);
        mount();
        await nextFrame();

        expect(Math.abs(root().scrollTop - 1500)).toBeGreaterThan(1);
      });

      it("follows the tail when it was left at the bottom", async () => {
        leaveAt(SCROLL_HEIGHT - CLIENT_HEIGHT);
        mount();
        await nextFrame();

        expect(root().scrollTop).toBeGreaterThanOrEqual(SCROLL_HEIGHT - CLIENT_HEIGHT - 100);
      });
    });

    it("still opens at the bottom when nothing is unread", async () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      await nextFrame();

      expect(root().scrollTop).toBeGreaterThanOrEqual(SCROLL_HEIGHT - CLIENT_HEIGHT - 100);
    });

    // DP-10/R2: a revisit renders the cached rows first and places the divider
    // when the refetched tail lands; the view moves to it then, since the
    // reader has not scrolled yet.
    it("moves to a deferred divider when the revisit's refetch lands", async () => {
      setMessages(range(1, 50));
      messagesStore.setState((prev) => ({
        ...prev,
        historyLoadState: new Map([[CHANNEL_ID, "loading" as const]]),
      }));
      openChannelWithUnread(10);
      mount();
      await nextFrame();

      messagesStore.setState((prev) => {
        const next = new Map(prev.messagesByChannel);
        next.set(CHANNEL_ID, range(1, 60));
        return { ...prev, messagesByChannel: next, historyLoadState: new Map() };
      });
      messagesStore.flush();
      await nextFrame();

      expectDividerInView(DIVIDER_PX + 50 * ROW_PX);
    });

    function loadRevisit(): void {
      setMessages(range(1, 50));
      messagesStore.setState((prev) => ({
        ...prev,
        historyLoadState: new Map([[CHANNEL_ID, "loading" as const]]),
      }));
      openChannelWithUnread(10);
    }

    function settleHistory(state: "error" | null): void {
      messagesStore.setState((prev) => {
        const next = new Map(prev.messagesByChannel);
        next.set(CHANNEL_ID, range(1, 60));
        const load = new Map(prev.historyLoadState);
        if (state === null) load.delete(CHANNEL_ID);
        else load.set(CHANNEL_ID, state);
        return { ...prev, messagesByChannel: next, historyLoadState: load };
      });
      messagesStore.flush();
    }

    it("a revisit's cached-bottom scroll does not dismiss the unread bar before the refetch lands", () => {
      loadRevisit();
      mount();
      scrollToEnd();

      settleHistory(null);

      expect(barShown()).toBe(true);
      expect(barLabel()).not.toBe("");
    });

    it("a failed refetch leaves the bar dismissable", () => {
      loadRevisit();
      mount();
      settleHistory("error");
      expect(barShown()).toBe(true);

      scrollToEnd();

      expect(barShown()).toBe(false);
    });

    it("announces the unread count once when the deferred divider resolves", () => {
      loadRevisit();
      mount();
      const announcer = container.querySelector('[role="status"]');
      expect(announcer).not.toBeNull();
      expect(announcer!.textContent).toBe("");

      settleHistory(null);
      expect(announcer!.textContent).toBe(barLabel());
      expect(announcer!.textContent).not.toBe("");

      // A refresh with the same text does not rewrite the live region.
      const rewrite = vi.fn();
      new MutationObserver(rewrite).observe(announcer!, { childList: true, characterData: true });
      setMessages(range(1, 61));
      expect(rewrite).not.toHaveBeenCalled();

      markReadButton()!.click();
      expect(announcer!.textContent).toBe("");
    });

    it("keeps following new messages at the bottom once the reader has scrolled down", async () => {
      setMessages(range(1, 50));
      openChannelWithUnread(5);
      mount();
      await nextFrame();
      scrollToEnd();

      setMessages(range(1, 51));

      expect(root().scrollTop).toBeGreaterThanOrEqual(SCROLL_HEIGHT - CLIENT_HEIGHT - 100);
    });
  });

  // ---------------------------------------------------------------------------
  // Step C — the ↓ button counts what arrived below
  // ---------------------------------------------------------------------------

  describe("Step C: the scroll-to-bottom button counts new messages", () => {
    const button = () => container.querySelector<HTMLButtonElement>(".scroll-to-bottom-btn")!;
    function countText(): string {
      const el = container.querySelector<HTMLElement>('[data-testid="scroll-to-bottom-count"]');
      return el === null || el.hidden ? "" : (el.textContent ?? "");
    }

    it("shows how many messages arrived while scrolled up", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      scrollUp();

      setMessages(range(1, 53));

      expect(countText()).toBe("3");
      expect(button().getAttribute("aria-label")).toContain("3 new messages");
    });

    it("counts nothing while the reader is at the bottom", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      scrollToEnd();

      setMessages(range(1, 53));

      expect(countText()).toBe("");
    });

    it("does not count the reader's own messages", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      scrollUp();

      setMessages([...range(1, 50), makeMessage(51, ME)]);

      expect(countText()).toBe("");
    });

    it("still counts while the reader's own send is pending at the tail", () => {
      const pending = { ...makeMessage(0, ME), status: "pending" as const };
      setMessages([...range(1, 50), pending]);
      openChannelWithUnread(0);
      mount();
      scrollUp();

      // Live messages land before the trailing optimistic row.
      setMessages([...range(1, 52), pending]);

      expect(countText()).toBe("2");
    });

    it("does not count older history prepended above", () => {
      setMessages(range(51, 100));
      openChannelWithUnread(0);
      mount();
      scrollUp();

      setMessages(range(1, 100));

      expect(countText()).toBe("");
    });

    it("does not count a wholesale window replacement", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      scrollUp();

      setMessages(range(200, 249));

      expect(countText()).toBe("");
    });

    it("clears when the reader jumps back to the bottom", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      scrollUp();
      setMessages(range(1, 52));
      expect(countText()).toBe("2");

      button().click();

      expect(countText()).toBe("");
      expect(button().getAttribute("aria-label")).not.toContain("new message");
    });

    it("turns the badge to the mention count when a new message mentions the reader", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      scrollUp();

      setMessages([...range(1, 52), { ...makeMessage(53), mentionsEveryone: true }]);

      const badge = container.querySelector('[data-testid="scroll-to-bottom-count"]')!;
      expect(countText()).toBe("1");
      expect(badge.classList.contains("mention")).toBe(true);
      expect(button().getAttribute("aria-label")).toBe("Scroll to bottom, 3 new, 1 mentions you");

      button().click();

      expect(countText()).toBe("");
      expect(badge.classList.contains("mention")).toBe(false);
    });

    it("caps the count at 99+", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      scrollUp();

      setMessages(range(1, 150));

      expect(countText()).toBe("99+");
    });
  });

  describe("arrivals while the live tail is out of view", () => {
    const liveMessage = (id: number) => ({
      id,
      channel_id: CHANNEL_ID,
      user: { id: 2, username: "user2", avatar: null },
      content: `Message ${id}`,
      reply_to: null,
      attachments: [],
      timestamp: new Date().toISOString(),
    });

    it("counts a live message while scrolled up, and clears it at the bottom", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      scrollUp();

      handleChatMessage(createReconnectClock(), liveMessage(51));
      messagesStore.flush();
      expect(unreadCount()).toBe(1);

      scrollToEnd();

      expect(sendMarkRead).toHaveBeenCalledWith(CHANNEL_ID, 51);
      expect(unreadCount()).toBe(0);
    });

    it("stops counting once the list is destroyed", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      scrollUp();
      msgList?.destroy?.();
      msgList = null;

      handleChatMessage(createReconnectClock(), liveMessage(51));

      expect(unreadCount()).toBe(0);
    });
  });

  // WP 2B-7: a jump into another channel mounts the list while the channel is
  // loading (ChannelController order), then installs the around-window.
  describe("jump into another channel", () => {
    const bar = () => container.querySelector<HTMLElement>('[data-testid="unread-bar"]');
    const barShown = () => bar() !== null && !bar()!.hidden;

    function mountThenJump(unread: number): void {
      openChannelWithUnread(unread);
      setChannelLoading(CHANNEL_ID);
      mount();
      setAroundMessages(CHANNEL_ID, range(1, 30).map(toResponse), true, true);
      messagesStore.flush();
    }

    /** Jump to Present: the tail lands (newest-first, as the API sends it). */
    function returnToTail(): void {
      setTailMessages(CHANNEL_ID, range(1, 60).reverse().map(toResponse), true);
      messagesStore.flush();
    }

    it("draws no NEW line and no bar in the around-window", async () => {
      mountThenJump(5);
      await nextFrame();

      expect(container.querySelector('[data-testid="new-messages-divider"]')).toBeNull();
      expect(barShown()).toBe(false);
    });

    it("places the NEW line above the first unread row once the tail returns", async () => {
      mountThenJump(5);
      await nextFrame();
      scrollUp();
      returnToTail();
      await nextFrame();
      // The window follows the reader (a viewport of buffer, not the whole
      // 60-row tail), so bring the unread rows into it before looking.
      scrollTo(60 * ROW_PX - CLIENT_HEIGHT - 100);
      await nextFrame();

      const divider = container.querySelector('[data-testid="new-messages-divider"]');
      expect((divider?.nextElementSibling as HTMLElement | null)?.dataset.testid).toBe(
        "message-56",
      );
    });

    it("hides a capped bar while detached and shows it again at the tail", async () => {
      mountThenJump(500);
      await nextFrame();
      expect(barShown()).toBe(false);

      scrollUp();
      returnToTail();
      await nextFrame();
      expect(barShown()).toBe(true);
      expect(container.querySelector('[data-testid="new-messages-divider"]')).not.toBeNull();
    });

    it("does not pull the reader up to the NEW line when a live row arrives after returning", async () => {
      vi.useFakeTimers();
      try {
        mountThenJump(5);
        await vi.advanceTimersByTimeAsync(50);
        scrollUp();
        returnToTail();
        await vi.advanceTimersByTimeAsync(50);
        scrollToEnd();
        const bottom = root().scrollTop;

        handleChatMessage(createReconnectClock(), {
          id: 61,
          channel_id: CHANNEL_ID,
          user: { id: 2, username: "user2", avatar: null },
          content: "Message 61",
          reply_to: null,
          attachments: [],
          timestamp: new Date(Date.UTC(2024, 0, 15, 12, 1, 1)).toISOString(),
        });
        messagesStore.flush();
        await vi.advanceTimersByTimeAsync(50);

        // Following the live tail moves the view down, never back up to the line.
        expect(root().scrollTop).toBeGreaterThanOrEqual(bottom);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  // A message watched arriving at the bottom of the active, focused channel is
  // read, but wsHandlers deliberately does not count it unread, so nothing
  // else tells the server: after a restart the channel came back as "N new".
  describe("live arrivals the reader watches", () => {
    const liveMessage = (id: number) => ({
      id,
      channel_id: CHANNEL_ID,
      user: { id: 2, username: "user2", avatar: null },
      content: `Message ${id}`,
      reply_to: null,
      attachments: [],
      timestamp: new Date().toISOString(),
    });

    function arrive(id: number): void {
      handleChatMessage(createReconnectClock(), liveMessage(id));
      messagesStore.flush();
    }

    function mountAtBottom(): void {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      scrollToEnd();
      // After mount: mount() queues animation frames the fake clock must not own.
      vi.useFakeTimers();
    }

    afterEach(() => {
      vi.clearAllTimers();
      vi.useRealTimers();
    });

    it("sends exactly one mark_read for a message landing at the bottom", () => {
      mountAtBottom();

      arrive(51);
      vi.advanceTimersByTime(2000);

      expect(sendMarkRead).toHaveBeenCalledTimes(1);
      expect(sendMarkRead).toHaveBeenCalledWith(CHANNEL_ID, 51);
      expect(unreadCount()).toBe(0);
    });

    it("sends a mark_read for the first message landing in an empty channel", () => {
      setMessages([]);
      openChannelWithUnread(0);
      mount();
      vi.useFakeTimers();

      arrive(1);
      vi.advanceTimersByTime(2000);

      expect(sendMarkRead).toHaveBeenCalledTimes(1);
      expect(sendMarkRead).toHaveBeenCalledWith(CHANNEL_ID, 1);
    });

    it("coalesces three messages within 500 ms into one trailing send", () => {
      mountAtBottom();

      arrive(51);
      vi.advanceTimersByTime(200);
      arrive(52);
      vi.advanceTimersByTime(200);
      arrive(53);
      expect(sendMarkRead).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2000);

      expect(sendMarkRead).toHaveBeenCalledTimes(1);
    });

    it("sends again for a later message once the window has elapsed", () => {
      mountAtBottom();

      arrive(51);
      vi.advanceTimersByTime(2000);
      arrive(52);
      vi.advanceTimersByTime(2000);

      expect(sendMarkRead).toHaveBeenCalledTimes(2);
    });

    it("sends nothing for a message landing while scrolled up", () => {
      mountAtBottom();
      scrollUp();

      arrive(51);
      vi.advanceTimersByTime(2000);

      expect(sendMarkRead).not.toHaveBeenCalled();
      expect(unreadCount()).toBe(1);
    });

    it("sends nothing while the window is not focused", () => {
      mountAtBottom();
      hasFocus.mockReturnValue(false);

      arrive(51);
      vi.advanceTimersByTime(2000);

      expect(sendMarkRead).not.toHaveBeenCalled();
      expect(unreadCount()).toBe(1);
    });

    // The list stays mounted and the window stays focused behind the full-screen
    // Settings overlay, so isChannelAway is false although nothing is on screen.
    it("sends nothing while the Settings overlay covers the chat", () => {
      mountAtBottom();
      openSettings();

      try {
        arrive(51);
        vi.advanceTimersByTime(2000);

        expect(sendMarkRead).not.toHaveBeenCalled();
      } finally {
        closeSettings();
      }
    });

    it("sends nothing for a detached history window", () => {
      mountAtBottom();
      setDetached(true);

      arrive(51);
      vi.advanceTimersByTime(2000);

      expect(sendMarkRead).not.toHaveBeenCalled();
    });

    it("sends nothing for a channel that is not the active one", () => {
      mountAtBottom();
      setChannels([
        {
          ...CHANNEL_VERDICTS,
          id: CHANNEL_ID,
          name: "general",
          type: "text",
          category: null,
          position: 0,
          unread_count: 0,
          mention_count: 0,
        },
        {
          ...readyChannel(2, "other", 1),
          unread_count: 0,
          mention_count: 0,
        },
      ]);
      setActiveChannel(2);

      arrive(51);
      vi.advanceTimersByTime(2000);

      expect(sendMarkRead).not.toHaveBeenCalled();
    });

    it("does not mark read a message that arrived after the reader looked away", () => {
      mountAtBottom();
      arrive(51);
      vi.advanceTimersByTime(500);
      hasFocus.mockReturnValue(false);
      arrive(52);
      expect(unreadCount()).toBe(1);

      vi.advanceTimersByTime(2000);

      // Only the message watched at the bottom went to the server; 52 stays unread.
      expect(sendMarkRead.mock.calls).toEqual([[CHANNEL_ID, 51]]);
      expect(unreadCount()).toBe(1);
    });

    it("drops the pending send when the list is destroyed", () => {
      mountAtBottom();

      arrive(51);
      msgList?.destroy?.();
      msgList = null;
      vi.advanceTimersByTime(2000);

      expect(sendMarkRead).not.toHaveBeenCalled();
    });
  });
  // ---------------------------------------------------------------------------
  // 3A-1 — Escape and the page keys
  // ---------------------------------------------------------------------------

  describe("Escape and PageUp/PageDown (3A-1)", () => {
    const bar = () => container.querySelector<HTMLElement>('[data-testid="unread-bar"]');

    it("Escape marks read once, drops the unread bar and goes to the bottom", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(5, 0);
      mount();
      expect(bar()?.hidden).toBe(false);
      scrollUp();
      // A message counted while the reader was scrolled up.
      noteChannelMessage(CHANNEL_ID, 51, false, true);

      msgList!.markReadAndJumpToPresent();

      expect(sendMarkRead).toHaveBeenCalledOnce();
      expect(sendMarkRead).toHaveBeenCalledWith(CHANNEL_ID, expect.any(Number));
      expect(unreadCount()).toBe(0);
      expect(bar()?.hidden).toBe(true);
      expect(root().scrollTop).toBe(SCROLL_HEIGHT);

      // Nothing left unread: a second Escape spends no mark_read.
      msgList!.markReadAndJumpToPresent();
      expect(sendMarkRead).toHaveBeenCalledOnce();
    });

    it("Escape in a detached window jumps to the present", () => {
      const onJumpToPresent = vi.fn();
      options = { ...options, onJumpToPresent };
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      setDetached(true);
      mount();
      scrollUp();

      msgList!.markReadAndJumpToPresent();

      expect(onJumpToPresent).toHaveBeenCalledOnce();
      expect(root().scrollTop).toBe(300);
    });

    it("scrollPage moves about one screen, keeping a line of context", () => {
      setMessages(range(1, 50));
      openChannelWithUnread(0);
      mount();
      scrollTo(5_000);

      msgList!.scrollPage(-1);
      expect(root().scrollTop).toBe(5_000 - 525);
      msgList!.scrollPage(1);
      expect(root().scrollTop).toBe(5_000);
    });
  });
});
