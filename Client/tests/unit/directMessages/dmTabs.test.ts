/**
 * The Command Deck's chat tabs: which conversations have a tab,
 * kept per server, and the tab row the Direct dock draws left of its button.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDirectDock,
  type DirectDock,
} from "../../../src/features/direct-messages/directDock";
import type { DmFolderOptions } from "../../../src/features/direct-messages/dmFolder";
import {
  createDmListWatch,
  closeTab,
  MAX_OPEN_TABS,
  closeTabs,
  openTab,
  openTabIds,
  promoteTab,
  resetOpenTabs,
  subscribeOpenTabs,
} from "../../../src/features/direct-messages/dmTabs/openTabs";
import {
  tabsThatFit,
  visibleTabCount,
} from "../../../src/features/direct-messages/dmTabs/dmTabRow";
import {
  callSurfaces,
  noteOutgoing,
  noteRinging,
} from "../../../src/features/direct-messages/callSurfaces";
import { readCallClock, resetCallClock } from "../../../src/features/direct-messages/callClock";
import { Disposable } from "../../../src/lib/disposable";
import { voiceStore } from "../../../src/stores/voice.store";
import { muteChannel, setChannelMutesHost } from "../../../src/lib/prefs/channelMutes";
import { savePref } from "../../../src/lib/prefs/preferences";
import { addDmToChannelsStore, dmStore, type DmChannel } from "../../../src/stores/dm.store";
import { channelsStore, setActiveChannel } from "../../../src/stores/channels.store";
import { membersStore, setTyping, clearTyping } from "../../../src/stores/members.store";
import { dmWithUser, resetDmAndUiState } from "../../helpers/dmHarness";
import { resetChannelsState } from "../../helpers/storeSeeds";
import { ME, signInAs } from "../../helpers/message-actions-fixtures";
import { voiceUser } from "../../helpers/voiceUsers";

const dm = dmWithUser;
const onSelectDm = vi.fn<(dm: DmChannel) => void>();

function options(): DmFolderOptions {
  return {
    onSelectDm,
    onNewDm: vi.fn(),
    menu: undefined,
    destinations: undefined,
    onOpenView: vi.fn(),
  };
}

const flush = (): void => {
  channelsStore.flush();
  dmStore.flush();
  membersStore.flush();
};

/** The open-tab list tells its watchers in a microtask, like every store. */
async function settle(): Promise<void> {
  flush();
  await Promise.resolve();
  flush();
}

function seed(...channels: DmChannel[]): void {
  dmStore.setState(() => ({ channels }));
  for (const c of channels) addDmToChannelsStore(c);
  flush();
}

beforeEach(() => {
  localStorage.clear();
  resetDmAndUiState();
  resetChannelsState();
  setChannelMutesHost("a.example");
  resetOpenTabs();
  onSelectDm.mockClear();
});

afterEach(() => {
  savePref("developerMode", false);
  setChannelMutesHost(null);
  resetOpenTabs();
});

describe("open tabs", () => {
  it("opens newest first, keeps an open tab in place, closes, and keeps each server's own list", () => {
    openTab(1);
    openTab(2);
    openTab(1);
    expect(openTabIds()).toEqual([2, 1]);
    closeTab(2);
    expect(openTabIds()).toEqual([1]);

    setChannelMutesHost("b.example");
    expect(openTabIds()).toEqual([]);
    openTab(9);
    setChannelMutesHost("a.example");
    expect(openTabIds()).toEqual([1]);
    // A sign-out drops what is held; the saved list comes back for the same server.
    resetOpenTabs();
    expect(openTabIds()).toEqual([1]);
  });

  it("drops a corrupt saved list and caps the number of tabs", () => {
    savePref("deckDmTabs:a.example", ["x", 3, -1, 3, 4.5]);
    expect(openTabIds()).toEqual([3]);
    for (let id = 10; id < 10 + MAX_OPEN_TABS + 5; id++) openTab(id);
    expect(openTabIds()).toHaveLength(MAX_OPEN_TABS);
    expect(openTabIds()).not.toContain(3);
  });

  it("a new message brings a closed tab back, the first list after sign-in opens nothing, and a DM that leaves closes its tab", () => {
    const applyDmListChange = createDmListWatch();
    applyDmListChange([dm(1, { unreadCount: 4 }), dm(2)]);
    expect(openTabIds()).toEqual([]);
    openTab(2);
    applyDmListChange([dm(1, { unreadCount: 5 }), dm(2)]);
    expect(openTabIds()).toEqual([1, 2]);
    closeTab(1);
    // The same count again (a read elsewhere, a redraw) opens nothing.
    applyDmListChange([dm(1, { unreadCount: 5 }), dm(2)]);
    expect(openTabIds()).toEqual([2]);
    applyDmListChange([dm(1, { unreadCount: 5 })]);
    expect(openTabIds()).toEqual([]);
  });

  it("a session reset makes the next list a baseline, and two watches agree", () => {
    const a = createDmListWatch([dm(1)]);
    const b = createDmListWatch([dm(1)]);
    a([dm(1, { unreadCount: 1 })]);
    b([dm(1, { unreadCount: 1 })]);
    expect(openTabIds()).toEqual([1]);
    closeTab(1);
    resetOpenTabs();
    a([dm(1, { unreadCount: 9 })]);
    expect(openTabIds()).toEqual([]);
    a([dm(1, { unreadCount: 10 })]);
    expect(openTabIds()).toEqual([1]);
  });
});

describe("promoteTab and closeTabs", () => {
  it("moves a tab to the front or opens it there, and closes several in one change", () => {
    for (const id of [1, 2, 3, 4]) openTab(id);
    expect(openTabIds()).toEqual([4, 3, 2, 1]);
    promoteTab(2);
    expect(openTabIds()).toEqual([2, 4, 3, 1]);
    promoteTab(2);
    expect(openTabIds()).toEqual([2, 4, 3, 1]);
    promoteTab(9);
    expect(openTabIds()).toEqual([9, 2, 4, 3, 1]);
    const seen = vi.fn();
    const stop = subscribeOpenTabs(seen);
    closeTabs([4, 1, 77]);
    expect(openTabIds()).toEqual([9, 2, 3]);
    closeTabs([77]);
    // The store tells its watchers in a microtask: one hop, and the second call (nothing closed) told none.
    return Promise.resolve().then(() => {
      stop();
      expect(seen).toHaveBeenCalledTimes(1);
    });
  });
});

describe("visibleTabCount", () => {
  it("keeps every tab that fits, else leaves room for the +N button", () => {
    expect(visibleTabCount(4, null)).toBe(4);
    expect(visibleTabCount(2, 404)).toBe(2);
    // 812 px holds four tabs, but five leave room for three beside the 56 px button.
    expect(visibleTabCount(4, 812)).toBe(4);
    expect(visibleTabCount(5, 812)).toBe(3);
    expect(visibleTabCount(3, 150)).toBe(0);
  });
});

describe("tabsThatFit", () => {
  it("counts whole 200 px tabs with their gaps, and every tab before a measurement", () => {
    expect(tabsThatFit(null)).toBe(Number.POSITIVE_INFINITY);
    expect(tabsThatFit(199)).toBe(0);
    expect(tabsThatFit(200)).toBe(1);
    expect(tabsThatFit(403)).toBe(1);
    expect(tabsThatFit(404)).toBe(2);
  });
});

describe("the dock's tab row", () => {
  let owner: Disposable;
  let dock: DirectDock;
  const tabs = (): HTMLElement[] =>
    Array.from(dock.element.querySelectorAll<HTMLElement>("[data-testid=deck-dm-tab]"));

  beforeEach(() => {
    owner = new Disposable();
    dock = createDirectDock({ options, base: () => null, owner });
    document.body.appendChild(dock.element);
  });

  afterEach(() => {
    owner.destroy();
    dock.element.remove();
  });

  it("shows while docked, with Developer mode on or off", () => {
    expect(dock.element.querySelector("[data-testid=deck-dm-tabs]")).toBeNull();
    dock.setDocked(true);
    expect(dock.element.querySelector("[data-testid=deck-dm-tabs]")).not.toBeNull();
    savePref("developerMode", true);
    expect(dock.element.querySelector("[data-testid=deck-dm-tabs]")).not.toBeNull();
    dock.setDocked(false);
    expect(dock.element.querySelector("[data-testid=deck-dm-tabs]")).toBeNull();
  });

  it("a pick in the panel gives a tab, the panel marks it, and the tab opens the chat and marks the active one", async () => {
    dock.setDocked(true);
    seed(dm(1), dm(2));
    dock.element.querySelector<HTMLButtonElement>("[data-testid=deck-direct-dock]")!.click();
    document.querySelector<HTMLElement>("[data-testid=dm-entry][data-channel-id='2']")!.click();
    await settle();
    expect(onSelectDm).toHaveBeenCalledTimes(1);
    expect(tabs().map((t) => t.textContent)).toEqual([expect.stringContaining("User2")]);

    dock.element.querySelector<HTMLButtonElement>("[data-testid=deck-direct-dock]")!.click();
    const marked = document.querySelectorAll("[data-testid=dm-entry].has-tab");
    expect(Array.from(marked, (r) => (r as HTMLElement).dataset.channelId)).toEqual(["2"]);
    dock.close();

    tabs()[0]!.click();
    expect(onSelectDm).toHaveBeenLastCalledWith(expect.objectContaining({ channelId: 2 }));
    setActiveChannel(2);
    await settle();
    expect(tabs()[0]!.getAttribute("aria-current")).toBe("page");
  });

  it("shows typing, closes on x or Delete with the focus moving to the next tab, and is one Tab stop", async () => {
    dock.setDocked(true);
    seed(dm(1), dm(2), dm(3));
    openTab(1);
    openTab(2);
    openTab(3);
    await settle();
    expect(tabs().map((t) => t.closest<HTMLElement>(".deck-dm-tab")!.dataset.channelId)).toEqual([
      "3",
      "2",
      "1",
    ]);
    expect(tabs().filter((t) => t.tabIndex === 0)).toHaveLength(1);

    setTyping(2, 2);
    await settle();
    expect(tabs()[1]!.querySelector(".deck-dm-tab-line.typing")).not.toBeNull();
    clearTyping(2, 2);
    await settle();

    dock.element.querySelectorAll<HTMLButtonElement>("[data-testid=deck-dm-tab-close]")[0]!.click();
    await settle();
    expect(openTabIds()).toEqual([2, 1]);
    openTab(3);
    await settle();
    // Delete on the middle tab moves the focus to the tab that takes its place.
    tabs()[1]!.focus();
    tabs()[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    await settle();
    expect(openTabIds()).toEqual([3, 1]);
    expect(document.activeElement).toBe(tabs()[1]);
    expect(tabs()[1]!.tabIndex).toBe(0);
  });

  it("draws no tab for a conversation no longer in the list", async () => {
    dock.setDocked(true);
    seed(dm(1));
    openTab(1);
    openTab(5);
    await settle();
    expect(tabs()).toHaveLength(1);
  });
});

describe("a tab in a call", () => {
  let owner: Disposable;
  let dock: DirectDock;
  const tabs = (): HTMLElement[] =>
    Array.from(dock.element.querySelectorAll<HTMLElement>(".deck-dm-tab"));
  const open = (id: number): HTMLElement => tabs().find((t) => t.dataset.channelId === String(id))!;
  const timerOf = (id: number): HTMLElement | null =>
    open(id).querySelector<HTMLElement>("[data-call-timer]");

  /** You are in `room` with `others` (user ids); null leaves the call. */
  async function setRoom(room: number | null, others: number[] = []): Promise<void> {
    voiceStore.setState((prev) => ({
      ...prev,
      currentChannelId: room,
      voiceUsers:
        room === null
          ? new Map()
          : new Map([
              [
                room,
                new Map([ME, ...others].map((id) => [id, voiceUser(id, { username: `u${id}` })])),
              ],
            ]),
    }));
    voiceStore.flush();
    await settle();
  }

  async function ring(channelId: number | null): Promise<void> {
    noteRinging(channelId);
    callSurfaces.flush();
    await settle();
  }

  /** Your own ring to `channelId` is in `phase`; null is none. */
  async function outgoing(
    channelId: number | null,
    phase: "ringing" | "no-answer" | "declined" | "offline" = "ringing",
  ): Promise<void> {
    noteOutgoing(channelId === null ? null : { channelId, phase, pending: [11] });
    callSurfaces.flush();
    await settle();
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
    signInAs("member");
    resetCallClock();
    owner = new Disposable();
    dock = createDirectDock({ options, base: () => null, owner });
    document.body.appendChild(dock.element);
    dock.setDocked(true);
    seed(dm(1), dm(2));
    openTab(1);
    openTab(2);
    await settle();
  });

  afterEach(async () => {
    await setRoom(null);
    await ring(null);
    await outgoing(null);
    owner.destroy();
    dock.element.remove();
    vi.useRealTimers();
  });

  it("is green with 'In call' and the call's time once someone else is in the room", async () => {
    await setRoom(1, [11]);
    expect(open(1).classList.contains("in-call")).toBe(true);
    expect(open(1).querySelector(".deck-dm-tab-line")!.textContent).toBe("In call · 00:00");
    // Another DM's tab is untouched.
    expect(open(2).classList.contains("in-call")).toBe(false);

    // The time runs from when the other person came in, ticking with no redraw of the tab.
    vi.advanceTimersByTime(252_000);
    expect(timerOf(1)!.textContent).toBe("04:12");
  });

  it("calling out says Calling… until someone else is in the room", async () => {
    await setRoom(1);
    await outgoing(1);
    expect(open(1).classList.contains("calling")).toBe(true);
    expect(open(1).querySelector(".deck-dm-tab-line")!.textContent).toBe("Calling…");
    expect(timerOf(1)).toBeNull();
    await setRoom(1, [11]);
    expect(open(1).classList.contains("in-call")).toBe(true);
    expect(open(1).classList.contains("calling")).toBe(false);
  });

  it.each(["no-answer", "declined", "offline"] as const)(
    "stops saying Calling… once the ring ends %s, and shows In call with no time",
    async (phase) => {
      await setRoom(1);
      await outgoing(1);
      expect(open(1).querySelector(".deck-dm-tab-line")!.textContent).toBe("Calling…");
      await outgoing(1, phase);
      expect(open(1).classList.contains("calling")).toBe(false);
      expect(open(1).classList.contains("in-call")).toBe(true);
      expect(open(1).querySelector(".deck-dm-tab-line")!.textContent).toBe("In call");
      expect(timerOf(1)).toBeNull();
      // Ringing again puts it back; someone answering turns it into the call.
      await outgoing(1);
      expect(open(1).classList.contains("calling")).toBe(true);
      await setRoom(1, [11]);
      await outgoing(null);
      expect(open(1).querySelector(".deck-dm-tab-line")!.textContent).toBe("In call · 00:00");
    },
  );

  it("stays In call, with its time, after the other person leaves; Calling… only before anyone came", async () => {
    await setRoom(1);
    await outgoing(1);
    expect(open(1).classList.contains("calling")).toBe(true);
    await setRoom(1, [11]);
    vi.advanceTimersByTime(5_000);
    await setRoom(1);
    expect(open(1).classList.contains("in-call")).toBe(true);
    expect(open(1).classList.contains("calling")).toBe(false);
    expect(timerOf(1)!.textContent).toBe("00:05");
    // Leaving the room ends the call: joining it empty again is a new one.
    await setRoom(null);
    // The app's syncCallsWithVoice reads the clock on every voice change; do the same here.
    readCallClock(voiceStore.getState(), ME);
    await setRoom(1);
    expect(open(1).classList.contains("calling")).toBe(true);
  });

  it("an incoming ring marks its DM's tab, and not the tab of a call you are in", async () => {
    await ring(2);
    expect(open(2).classList.contains("ringing")).toBe(true);
    expect(open(2).querySelector(".deck-dm-tab-line")!.textContent).toBe("Incoming call…");
    expect(open(1).classList.contains("ringing")).toBe(false);
    // Accepting: you are in the room, so it is a call, not a ring.
    await setRoom(2, [12]);
    await ring(null);
    expect(open(2).classList.contains("ringing")).toBe(false);
    expect(open(2).classList.contains("in-call")).toBe(true);
  });

  it("the time ticks in place: the same element, and the focus stays where it was", async () => {
    await setRoom(1, [11]);
    const tab = open(1).querySelector<HTMLElement>("[data-testid=deck-dm-tab]")!;
    tab.tabIndex = 0;
    tab.focus();
    const before = timerOf(1)!;
    const row = open(1);
    vi.advanceTimersByTime(3_000);
    await settle();
    expect(timerOf(1)).toBe(before);
    expect(open(1)).toBe(row);
    expect(before.textContent).toBe("00:03");
    expect(document.activeElement).toBe(tab);
    vi.advanceTimersByTime(60_000);
    expect(before.textContent).toBe("01:03");
  });

  it("runs one interval while a tab is in a call, and none once the call ends or the dock goes", async () => {
    expect(vi.getTimerCount()).toBe(0);
    await setRoom(1, [11]);
    expect(vi.getTimerCount()).toBe(1);
    // The call moving to the other DM's tab keeps the one interval; a ringing tab (no time) adds none.
    await setRoom(2, [12]);
    expect(vi.getTimerCount()).toBe(1);
    await ring(1);
    expect(open(1).classList.contains("ringing")).toBe(true);
    expect(open(2).classList.contains("in-call")).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    await ring(null);
    await setRoom(null);
    expect(vi.getTimerCount()).toBe(0);

    await setRoom(1, [11]);
    expect(vi.getTimerCount()).toBe(1);
    dock.setDocked(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

/** A ResizeObserver the test drives: `resizeTabs` reports a width for the tab row. */
const observers: Array<(width: number) => void> = [];
class FakeResizeObserver {
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe(): void {
    observers.push((width) =>
      this.callback([{ contentRect: { width } } as ResizeObserverEntry], this),
    );
  }
  unobserve(): void {}
  disconnect(): void {}
}

describe("the +N button and its menu", () => {
  let owner: Disposable;
  let dock: DirectDock;
  const ids = (): string[] =>
    Array.from(
      dock.element.querySelectorAll<HTMLElement>(".deck-dm-tab"),
      (t) => t.dataset.channelId!,
    );
  const more = (): HTMLButtonElement | null =>
    dock.element.querySelector<HTMLButtonElement>(
      ".deck-dm-more:not([hidden]) > .deck-dm-more-btn",
    );
  const picks = (): HTMLElement[] =>
    Array.from(dock.element.querySelectorAll<HTMLElement>("[data-testid=deck-dm-more-pick]"));
  const menu = (): HTMLElement | null =>
    dock.element.querySelector<HTMLElement>("[data-testid=deck-dm-more-menu]");
  const dot = (): HTMLElement => dock.element.querySelector<HTMLElement>(".deck-dm-more-dot")!;
  /** The menu's chunk loads on the first open: wait for it, then for the microtask that mounts. */
  const loaded = async (): Promise<void> => {
    await vi.dynamicImportSettled();
    await Promise.resolve();
  };
  const openMore = async (): Promise<void> => {
    more()!.click();
    await loaded();
  };
  const key = (target: Element, k: string, init: KeyboardEventInit = {}): void => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...init }));
  };
  const resizeTabs = async (width: number): Promise<void> => {
    for (const fire of observers) fire(width);
    await settle();
  };

  beforeEach(async () => {
    observers.length = 0;
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    owner = new Disposable();
    dock = createDirectDock({ options, base: () => null, owner });
    document.body.appendChild(dock.element);
    dock.setDocked(true);
    seed(...[1, 2, 3, 4, 5, 6].map((id) => dm(id, { lastMessage: `line ${id}` })));
    for (const id of [1, 2, 3, 4, 5, 6]) openTab(id);
    await settle();
    // 1000 px: four 200 px tabs fit, three beside the 56 px button.
    await resizeTabs(1000);
  });

  afterEach(() => {
    owner.destroy();
    dock.element.remove();
    vi.unstubAllGlobals();
  });

  it("shows the tabs that fit and a +N button with its count and label", () => {
    expect(ids()).toEqual(["6", "5", "4", "3"]);
    const btn = more()!;
    expect(btn.textContent).toContain("+2");
    expect(btn.getAttribute("aria-label")).toBe("2 more chats");
    expect(btn.getAttribute("aria-haspopup")).toBe("menu");
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(dot().hidden).toBe(true);
  });

  it("opens on click or ArrowUp, lists the hidden chats, and closes on Escape with the focus on the button", async () => {
    await openMore();
    expect(more()!.getAttribute("aria-expanded")).toBe("true");
    expect(menu()!.getAttribute("role")).toBe("menu");
    expect(dock.element.querySelector(".deck-dm-more-title")!.textContent).toBe(
      "More open chats · 2",
    );
    expect(
      picks().map((p) => p.closest<HTMLElement>(".deck-dm-more-row")!.dataset.channelId),
    ).toEqual(["2", "1"]);
    expect(picks()[0]!.textContent).toContain("User2");
    expect(document.activeElement).toBe(picks()[0]);
    picks()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(picks()[1]);
    picks()[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(more());

    more()!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await loaded();
    expect(menu()).not.toBeNull();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(menu()).toBeNull();
    await settle();
  });

  it("picking a hidden chat swaps its tab into the row and opens it", async () => {
    await openMore();
    picks()[0]!.click();
    await settle();
    expect(onSelectDm).toHaveBeenCalledWith(expect.objectContaining({ channelId: 2 }));
    expect(openTabIds()).toEqual([2, 6, 5, 4, 3, 1]);
    expect(ids()).toEqual(["2", "6", "5", "4"]);
    expect(menu()).toBeNull();
    // The tab that dropped out is in the menu now.
    await openMore();
    expect(
      picks().map((p) => p.closest<HTMLElement>(".deck-dm-more-row")!.dataset.channelId),
    ).toEqual(["3", "1"]);
  });

  it("x closes a hidden tab and lowers N; Close these tabs keeps the visible ones and ends the menu", async () => {
    await openMore();
    dock.element.querySelectorAll<HTMLElement>(".deck-dm-more-close")[0]!.click();
    await settle();
    expect(openTabIds()).toEqual([6, 5, 4, 3, 1]);
    expect(more()!.textContent).toContain("+1");
    expect(menu()).not.toBeNull();
    // The focus stayed in the menu, on the row that took its place.
    expect(dock.element.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(picks()[0]);

    dock.element.querySelector<HTMLElement>(".deck-dm-more-all")!.click();
    await settle();
    expect(openTabIds()).toEqual([6, 5, 4, 3]);
    expect(menu()).toBeNull();
    expect(more()).toBeNull();
    expect(ids()).toEqual(["6", "5", "4", "3"]);
  });

  it("a message in a hidden chat lights the dot while closed, and updates its badge in place while open", async () => {
    expect(dot().hidden).toBe(true);
    dmStore.setState((s) => ({
      channels: s.channels.map((c) => (c.channelId === 1 ? { ...c, unreadCount: 2 } : c)),
    }));
    await settle();
    expect(dot().hidden).toBe(false);
    expect(more()!.getAttribute("aria-label")).toBe("2 more chats, with new messages");

    await openMore();
    picks()[1]!.focus();
    expect(picks()[1]!.querySelector(".dm-unread-badge")!.textContent).toBe("2");
    dmStore.setState((s) => ({
      channels: s.channels.map((c) => (c.channelId === 1 ? { ...c, unreadCount: 3 } : c)),
    }));
    await settle();
    expect(menu()).not.toBeNull();
    expect(picks()[1]!.querySelector(".dm-unread-badge")!.textContent).toBe("3");
    expect(document.activeElement).toBe(picks()[1]);
    expect(more()!.getAttribute("aria-expanded")).toBe("true");
  });

  it("a muted unread chat leaves the dot off, and a mention in it lights the dot", async () => {
    muteChannel(1);
    dmStore.setState((s) => ({
      channels: s.channels.map((c) => (c.channelId === 1 ? { ...c, unreadCount: 4 } : c)),
    }));
    await settle();
    expect(dot().hidden).toBe(true);
    dmStore.setState((s) => ({
      channels: s.channels.map((c) => (c.channelId === 1 ? { ...c, mentionCount: 1 } : c)),
    }));
    await settle();
    expect(dot().hidden).toBe(false);
  });

  it("when the window grows to fit every tab, the menu and button go and the focus lands on the last tab", async () => {
    await openMore();
    expect(document.activeElement).toBe(picks()[0]);
    await resizeTabs(1400);
    expect(menu()).toBeNull();
    expect(more()).toBeNull();
    expect(dock.element.querySelector<HTMLElement>(".deck-dm-more")!.hidden).toBe(true);
    expect(ids()).toEqual(["6", "5", "4", "3", "2", "1"]);
    const last = Array.from(
      dock.element.querySelectorAll<HTMLElement>("[data-testid=deck-dm-tab]"),
    ).at(-1)!;
    expect(document.activeElement).toBe(last);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("with no tab left at all, the focus goes to the Direct button", async () => {
    await openMore();
    closeTabs([1, 2, 3, 4, 5, 6]);
    await settle();
    expect(more()).toBeNull();
    expect(ids()).toEqual([]);
    expect(document.activeElement).toBe(
      dock.element.querySelector("[data-testid=deck-direct-dock]"),
    );
  });

  it("Delete or Backspace on a row closes its tab, and the focus goes to the nearest row, then the fallback", async () => {
    await openMore();
    key(picks()[0]!, "Delete");
    await settle();
    expect(openTabIds()).toEqual([6, 5, 4, 3, 1]);
    expect(picks()).toHaveLength(1);
    expect(document.activeElement).toBe(picks()[0]);
    expect(picks()[0]!.getAttribute("aria-keyshortcuts")).toBe("Delete Backspace");
    // The x is a pointer shortcut: out of the menu's ARIA and the Tab order.
    const x = dock.element.querySelector<HTMLElement>(".deck-dm-more-close")!;
    expect(x.getAttribute("aria-hidden")).toBe("true");
    expect(x.tabIndex).toBe(-1);

    key(picks()[0]!, "Backspace");
    await settle();
    expect(openTabIds()).toEqual([6, 5, 4, 3]);
    expect(menu()).toBeNull();
    // Four tabs fit again: the focus is on the last one, never on body.
    expect(document.activeElement).toBe(
      dock.element.querySelectorAll("[data-testid=deck-dm-tab]")[3],
    );
  });

  it("with no tab left after the last hidden row closes, the focus goes to the Direct button", async () => {
    for (const id of [6, 5, 4, 3]) closeTab(id);
    await settle();
    await resizeTabs(100);
    await openMore();
    expect(picks()).toHaveLength(2);
    closeTab(1);
    await settle();
    key(picks()[0]!, "Delete");
    await settle();
    expect(more()).toBeNull();
    expect(document.activeElement).toBe(
      dock.element.querySelector("[data-testid=deck-direct-dock]"),
    );
  });

  it("closing a row with the x while the focus is on another keeps the focus there", async () => {
    await openMore();
    picks()[1]!.focus();
    dock.element.querySelectorAll<HTMLElement>(".deck-dm-more-close")[0]!.click();
    await settle();
    expect(picks()).toHaveLength(1);
    expect(document.activeElement).toBe(picks()[0]);
    expect(picks()[0]!.closest<HTMLElement>(".deck-dm-more-row")!.dataset.channelId).toBe("1");
  });

  it("Tab from a row closes the menu with the focus on the button, and Shift+Tab from the button closes it too", async () => {
    await openMore();
    key(picks()[0]!, "Tab");
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(more());

    await openMore();
    more()!.focus();
    const outside = dock.element.querySelector<HTMLElement>("[data-testid=deck-dm-tab]")!;
    outside.focus();
    expect(menu()).toBeNull();
  });

  it("Escape or a focus move while the menu loads cancels the open, so the focus stays put", async () => {
    more()!.focus();
    more()!.click();
    key(more()!, "Escape");
    await loaded();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(more());

    more()!.click();
    const outside = dock.element.querySelector<HTMLElement>("[data-testid=deck-dm-tab]")!;
    outside.focus();
    await loaded();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  it("a window resize places the open menu again, as a height-only change moves the bar", async () => {
    const at = (top: number) =>
      vi.spyOn(more()!, "getBoundingClientRect").mockReturnValue(new DOMRect(900, top, 56, 32));
    at(700);
    await openMore();
    const panel = dock.element.querySelector<HTMLElement>(".deck-dm-more-menu")!;
    const tall = parseFloat(panel.style.maxHeight);
    at(400);
    window.dispatchEvent(new Event("resize"));
    expect(parseFloat(panel.style.maxHeight)).toBe(tall - 300);
  });
});
