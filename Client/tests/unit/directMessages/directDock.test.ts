/**
 * The Command Deck's Direct dock: the status bar's labelled Direct button and
 * the panel it opens above itself, holding every DM. While the dock is on
 * screen the tree leaves out its Direct folder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChannelSidebar } from "../../../src/features/channels/ChannelSidebar";
import {
  createDirectDock,
  directDocked,
  openDirectTab,
  type DirectDock,
} from "../../../src/features/direct-messages/directDock";
import {
  createDmFolder,
  type DmFolderOptions,
} from "../../../src/features/direct-messages/dmFolder";
import { Disposable } from "../../../src/lib/disposable";
import { addDmToChannelsStore, dmStore, type DmChannel } from "../../../src/stores/dm.store";
import { channelsStore, setActiveChannel, setChannels } from "../../../src/stores/channels.store";
import { readyChannel } from "../../helpers/channelVerdicts";
import { uiStore } from "../../../src/stores/ui.store";
import { dmWithUser, resetDmAndUiState } from "../../helpers/dmHarness";
import { resetChannelsState } from "../../helpers/storeSeeds";

const onSelectDm = vi.fn<(dm: DmChannel) => void>();
const onNewDm = vi.fn<() => void>();
const onOpenView = vi.fn();

function options(): DmFolderOptions {
  return {
    onSelectDm,
    onNewDm,
    menu: undefined,
    destinations: { people: { build: vi.fn() } },
    onOpenView,
  };
}

const dm = dmWithUser;

const flush = (): void => {
  channelsStore.flush();
  dmStore.flush();
  uiStore.flush();
};

function seed(...channels: DmChannel[]): void {
  dmStore.setState(() => ({ channels }));
  for (const c of channels) addDmToChannelsStore(c);
  flush();
}

let owner: Disposable;
let bar: HTMLElement;
let dock: DirectDock;

const button = (): HTMLButtonElement =>
  dock.element.querySelector<HTMLButtonElement>("[data-testid=deck-direct-dock]")!;
const panel = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-testid=deck-direct-panel]");
const rows = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-testid=dm-entry]"));
const esc = (target: Element): void => {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
};

beforeEach(() => {
  resetDmAndUiState();
  resetChannelsState();
  onSelectDm.mockClear();
  onNewDm.mockClear();
  onOpenView.mockClear();
  owner = new Disposable();
  bar = document.createElement("div");
  document.body.appendChild(bar);
  dock = createDirectDock({ options, base: () => bar, owner });
  bar.appendChild(dock.element);
});

afterEach(() => {
  owner.destroy();
  bar.remove();
  for (const el of document.querySelectorAll(".modal-overlay, .context-menu")) el.remove();
});

describe("Direct dock", () => {
  it("lets People's full-list link open the full page instead of the panel", () => {
    dock.setDocked(true);
    let routedToPanel: boolean | null = null;
    onOpenView.mockImplementationOnce((id: "people" | "requests") => {
      routedToPanel = openDirectTab(id);
    });
    expect(openDirectTab("people")).toBe(true);
    document.querySelector<HTMLElement>("[data-testid=direct-people-full]")!.click();
    expect(onOpenView).toHaveBeenCalledWith("people", expect.any(HTMLElement));
    expect(routedToPanel).toBe(false);
    expect(panel()).toBeNull();
    // Only that one open: the next caller gets the panel again.
    expect(openDirectTab("people")).toBe(true);
  });

  it("opens on a tab for the full pages' callers, and says no while it is off screen", () => {
    expect(openDirectTab("people")).toBe(false);
    dock.setDocked(true);
    expect(openDirectTab("people")).toBe(true);
    expect(panel()).not.toBeNull();
    // The focus lands inside, in the shown tab's search box.
    expect(document.activeElement).toBe(
      document.querySelector("[data-testid=direct-people-search]"),
    );
    expect(
      document.querySelector("[data-testid=deck-direct-tab-people]")!.getAttribute("aria-selected"),
    ).toBe("true");
    // Open already: the tab switches.
    expect(openDirectTab("chats")).toBe(true);
    expect(
      document.querySelector("[data-testid=deck-direct-tab-chats]")!.getAttribute("aria-selected"),
    ).toBe("true");
    dock.setDocked(false);
    expect(openDirectTab("people")).toBe(false);
  });

  it("is a labelled button that opens and closes a dialog holding every DM, pinned first", () => {
    seed(dm(1, { unreadCount: 2 }), dm(2));
    expect(button().textContent).toContain("Direct");
    expect(button().getAttribute("aria-haspopup")).toBe("dialog");
    expect(button().getAttribute("aria-expanded")).toBe("false");
    expect(button().querySelector(".deck-direct-badge")!.textContent).toBe("2");
    button().click();
    expect(panel()).not.toBeNull();
    expect(panel()!.getAttribute("role")).toBe("dialog");
    expect(button().getAttribute("aria-expanded")).toBe("true");
    expect(rows().map((r) => r.dataset.channelId)).toEqual(["1", "2"]);
    // People and Message requests are tabs now, not rows.
    expect(document.querySelector("[data-testid=dm-people-entry]")).toBeNull();
    expect(document.querySelector("[data-testid=dm-requests-entry]")).toBeNull();
    expect(
      Array.from(document.querySelectorAll("[role=tab]")).map((t) => t.getAttribute("data-testid")),
    ).toEqual(["deck-direct-tab-chats", "deck-direct-tab-people"]);
    expect(document.activeElement).toBe(document.querySelector("[data-testid=dm-folder-search]"));
    button().click();
    expect(panel()).toBeNull();
    expect(button().getAttribute("aria-expanded")).toBe("false");
  });

  it("filters by the typed name and says when there is no DM at all", () => {
    seed(dm(1), dm(2));
    button().click();
    const search = document.querySelector<HTMLInputElement>("[data-testid=dm-folder-search]")!;
    search.value = "User2";
    search.dispatchEvent(new Event("input"));
    expect(rows().map((r) => r.dataset.channelId)).toEqual(["2"]);
    expect(document.querySelector<HTMLElement>(".deck-direct-panel-empty")!.hidden).toBe(true);
    seed();
    expect(rows()).toHaveLength(0);
    expect(document.querySelector<HTMLElement>(".deck-direct-panel-empty")!.hidden).toBe(false);
  });

  it("draws a DM that arrives while open and marks the open conversation", () => {
    seed(dm(1));
    button().click();
    seed(dm(1), dm(3));
    expect(rows().map((r) => r.dataset.channelId)).toEqual(["1", "3"]);
    setActiveChannel(3);
    flush();
    expect(
      rows()
        .find((r) => r.dataset.channelId === "3")!
        .classList.contains("active"),
    ).toBe(true);
  });

  it("closes before it opens a conversation or a new DM", () => {
    seed(dm(1));
    button().click();
    rows()[0]!.click();
    expect(panel()).toBeNull();
    expect(onSelectDm).toHaveBeenCalledTimes(1);
    button().click();
    document.querySelector<HTMLElement>("[data-testid=dm-folder-new]")!.click();
    expect(panel()).toBeNull();
    expect(onNewDm).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(button());
  });

  it("closes on Esc with the focus back on the button, and on a click outside", () => {
    button().click();
    esc(document.activeElement!);
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(button());
    button().click();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(panel()).toBeNull();
  });

  it("leaves the focus where it was when opened with the pointer", () => {
    const before = document.activeElement;
    button().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(panel()).not.toBeNull();
    expect(document.activeElement).toBe(before);
  });

  it("gives the focus back to the button after a keyboard pick", () => {
    seed(dm(1));
    button().click();
    rows()[0]!.focus();
    rows()[0]!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    expect(onSelectDm).toHaveBeenCalledTimes(1);
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(button());
  });

  it("still closes on Esc while a closed dialog stays mounted and hidden", () => {
    const closed = document.createElement("div");
    closed.style.display = "none";
    const dialog = document.createElement("div");
    dialog.setAttribute("aria-modal", "true");
    closed.appendChild(dialog);
    document.body.appendChild(closed);
    button().click();
    esc(document.activeElement!);
    expect(panel()).toBeNull();
    closed.remove();
  });

  it("stays open for a click or Esc in a menu or dialog it opened", () => {
    button().click();
    const menu = document.createElement("div");
    menu.className = "context-menu";
    document.body.appendChild(menu);
    menu.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    esc(menu);
    expect(panel()).not.toBeNull();
    menu.remove();
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    document.body.appendChild(overlay);
    overlay.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(panel()).not.toBeNull();
  });

  it("closes when taken off screen, and with its owner", () => {
    dock.setDocked(true);
    flush();
    expect(directDocked.get()).toBe(true);
    button().click();
    dock.setDocked(false);
    expect(panel()).toBeNull();
    dock.setDocked(true);
    button().click();
    owner.destroy();
    expect(panel()).toBeNull();
    expect(directDocked.get()).toBe(false);
  });

  it("stays on when a replaced dock is torn down after its successor mounted", () => {
    dock.setDocked(true);
    const nextOwner = new Disposable();
    const next = createDirectDock({ options, base: () => bar, owner: nextOwner });
    next.setDocked(true);
    owner.destroy();
    expect(directDocked.get()).toBe(true);
    nextOwner.destroy();
    expect(directDocked.get()).toBe(false);
  });
});

/** A tree-mode channel sidebar with the Direct folder, mounted in a fresh container. */
function mountTree() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const sidebar = createChannelSidebar({
    tree: true,
    onVoiceJoin: vi.fn(),
    onOpenCall: vi.fn(),
    direct: () => createDmFolder(options()),
  });
  sidebar.mount(container);
  return { container, sidebar };
}

describe("the tree's Direct folder", () => {
  it("leaves the tree while the dock is on screen and comes back after", async () => {
    const { container, sidebar } = mountTree();
    const folder = (): Element | null => container.querySelector(".server-tree-direct");
    expect(folder()).not.toBeNull();
    dock.setDocked(true);
    await Promise.resolve();
    expect(folder()).toBeNull();
    dock.setDocked(false);
    await Promise.resolve();
    expect(folder()).not.toBeNull();
    sidebar.destroy?.();
    container.remove();
  });

  it("comes back with no second Tab stop, and a focused row hands its focus to the tree", async () => {
    setChannels([readyChannel(1, "chat")]);
    channelsStore.flush();
    const { container, sidebar } = mountTree();
    const head = container.querySelector<HTMLElement>(".server-tree-direct-head")!;
    head.focus();
    expect(head.getAttribute("tabindex")).toBe("0");
    dock.setDocked(true);
    await Promise.resolve();
    expect(head.isConnected).toBe(false);
    expect(container.contains(document.activeElement)).toBe(true);
    dock.setDocked(false);
    await Promise.resolve();
    expect(container.querySelectorAll('[role="treeitem"][tabindex="0"]')).toHaveLength(1);
    sidebar.destroy?.();
    container.remove();
  });

  it("is left out from the start when the dock is already on screen", async () => {
    dock.setDocked(true);
    await Promise.resolve();
    const { container, sidebar } = mountTree();
    expect(container.querySelector(".server-tree-direct")).toBeNull();
    sidebar.destroy?.();
    container.remove();
  });
});
