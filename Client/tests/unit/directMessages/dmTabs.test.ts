/**
 * The Command Deck's chat tabs (Developer mode): which conversations have a tab,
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
  openTab,
  openTabIds,
  resetOpenTabs,
} from "../../../src/features/direct-messages/dmTabs/openTabs";
import { tabsThatFit } from "../../../src/features/direct-messages/dmTabs/dmTabRow";
import { Disposable } from "../../../src/lib/disposable";
import { setChannelMutesHost } from "../../../src/lib/prefs/channelMutes";
import { savePref } from "../../../src/lib/prefs/preferences";
import { addDmToChannelsStore, dmStore, type DmChannel } from "../../../src/stores/dm.store";
import { channelsStore, setActiveChannel } from "../../../src/stores/channels.store";
import { membersStore, setTyping, clearTyping } from "../../../src/stores/members.store";
import { dmWithUser, resetDmAndUiState } from "../../helpers/dmHarness";
import { resetChannelsState } from "../../helpers/storeSeeds";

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

  it("shows only with Developer mode on while docked", () => {
    dock.setDocked(true);
    expect(dock.element.querySelector("[data-testid=deck-dm-tabs]")).toBeNull();
    savePref("developerMode", true);
    expect(dock.element.querySelector("[data-testid=deck-dm-tabs]")).not.toBeNull();
    dock.setDocked(false);
    expect(dock.element.querySelector("[data-testid=deck-dm-tabs]")).toBeNull();
    dock.setDocked(true);
    savePref("developerMode", false);
    expect(dock.element.querySelector("[data-testid=deck-dm-tabs]")).toBeNull();
  });

  it("a pick in the panel gives a tab, the panel marks it, and the tab opens the chat and marks the active one", async () => {
    savePref("developerMode", true);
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
    savePref("developerMode", true);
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
    savePref("developerMode", true);
    dock.setDocked(true);
    seed(dm(1));
    openTab(1);
    openTab(5);
    await settle();
    expect(tabs()).toHaveLength(1);
  });
});
