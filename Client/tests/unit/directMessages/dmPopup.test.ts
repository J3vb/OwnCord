/**
 * The Command Deck's popup chat: one DM's list and composer above its tab.
 * Minimised it keeps the composer (and its draft) and drops the list, so it
 * marks nothing read; closed it stashes the draft; the main chat opening its
 * DM displaces it and takes the draft; a full ready reloads its tail once.
 */
import { expectConsole } from "../../helpers/console";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDmPopup, type DmPopup } from "../../../src/features/direct-messages/dmTabs/dmPopup";
import type { DmPopupDeps } from "../../../src/features/direct-messages/dmTabs/dmPopupDeps";
import {
  closeTab,
  openTab,
  openTabIds,
  resetOpenTabs,
} from "../../../src/features/direct-messages/dmTabs/openTabs";
import { createDirectDock } from "../../../src/features/direct-messages/directDock";
import type { DmFolderOptions } from "../../../src/features/direct-messages/dmFolder";
import { createMessageList } from "../../../src/features/messaging/MessageList";
import { takeDraft } from "../../../src/features/messaging/draftStash";
import { canMention, mentionInComposer } from "../../../src/features/messaging/activeComposer";
import { setActiveTimeout } from "../../../src/features/safety/store";
import { setConnectionStatus } from "../../../src/stores/ui.store";
import { Disposable } from "../../../src/lib/disposable";
import { setChannelMutesHost } from "../../../src/lib/prefs/channelMutes";
import { channelsStore, setActiveChannel } from "../../../src/stores/channels.store";
import { dmStore, type DmChannel } from "../../../src/stores/dm.store";
import { messagesStore, resetMessagesStore } from "../../../src/stores/messages.store";
import { popupSurfaceId } from "../../../src/stores/popupSurface";
import { noteMessageSeen, setMarkReadSender } from "../../../src/stores/readState";
import { dmRecipient, makeDm } from "../../helpers/dmHarness";
import { fakeCallKit, makePopup, mountPopupPage, popupDeps } from "../../helpers/dmPopupHarness";
import type { PopupCallKit } from "../../../src/features/direct-messages/callPanelWiring";
import { makeOpts, signInAs } from "../../helpers/message-actions-fixtures";
import { resetChannelsState } from "../../helpers/storeSeeds";
import "../../helpers/resizeObserverStub";

const MIRA = 50;
const TESS = 60;

const mira = makeDm({ channelId: MIRA, recipient: dmRecipient(10, "Mira"), unreadCount: 2 });
const tess = makeDm({ channelId: TESS, recipient: dmRecipient(11, "Tess") });

const loadMessages = vi.fn<(channelId: number, signal: AbortSignal) => Promise<void>>(
  async () => {},
);
const deps = (): DmPopupDeps => popupDeps(loadMessages);

/** The page: a chat area beside a status bar that holds the dock. */
let page: HTMLElement;
let chatArea: HTMLElement;
let statusBar: HTMLElement;
let host: HTMLElement;
let owner: Disposable;
let popup: DmPopup;
const onOpenInMain = vi.fn<(dm: DmChannel) => void>();
let marks: Array<[number, number | undefined]>;

const root = (): HTMLElement | null => host.querySelector("[data-testid=deck-dm-popup]");
const textarea = (): HTMLTextAreaElement | null =>
  root()?.querySelector<HTMLTextAreaElement>("textarea") ?? null;
const listMounted = (): boolean =>
  (root()?.querySelector("[data-testid=deck-dm-popup-messages]")?.childElementCount ?? 0) > 0;
const dmUnread = (id: number): number | undefined =>
  dmStore.getState().channels.find((c) => c.channelId === id)?.unreadCount;

function type(text: string): void {
  const box = textarea()!;
  box.value = text;
  box.dispatchEvent(new Event("input", { bubbles: true }));
}

function open(dm: DmChannel): boolean {
  openTab(dm.channelId);
  return popup.open(dm);
}

beforeEach(() => {
  localStorage.clear();
  resetChannelsState();
  resetMessagesStore();
  signInAs("member");
  setChannelMutesHost("popup.example");
  resetOpenTabs();
  dmStore.setState(() => ({ channels: [mira, tess] }));
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  marks = [];
  setMarkReadSender((c, m) => marks.push([c, m]));
  loadMessages.mockClear();
  onOpenInMain.mockClear();
  ({ page, chatArea, statusBar, host } = mountPopupPage());
  owner = new Disposable();
  popup = makePopup({ page, chatArea, statusBar, host }, owner, onOpenInMain, deps());
});

afterEach(() => {
  owner.destroy();
  setConnectionStatus("disconnected");
  page.remove();
  setMarkReadSender(null);
  takeDraft(MIRA);
  takeDraft(TESS);
  resetOpenTabs();
  setChannelMutesHost(null);
  vi.restoreAllMocks();
});

describe("the popup chat", () => {
  it("opens expanded as the DM's read surface, and another chat takes its place", () => {
    expect(open(mira)).toBe(true);
    expect(root()?.hidden).toBe(false);
    expect(popupSurfaceId()).toBe(MIRA);
    expect(dmUnread(MIRA)).toBe(0);
    expect(listMounted()).toBe(true);
    expect(loadMessages).toHaveBeenCalledTimes(1);
    expect(loadMessages.mock.calls[0]![0]).toBe(MIRA);

    open(tess);
    expect(host.querySelectorAll("[data-testid=deck-dm-popup]")).toHaveLength(1);
    expect(root()?.dataset.channelId).toBe(String(TESS));
    expect(popupSurfaceId()).toBe(TESS);
  });

  it("minimises on -, a click on the page and Esc, keeping the draft and dropping the list", () => {
    open(mira);
    type("see you at eight");
    root()!.querySelector<HTMLButtonElement>("[data-testid=deck-dm-popup-minimise]")!.click();
    expect(root()?.hidden).toBe(true);
    expect(popupSurfaceId()).toBeNull();
    expect(listMounted()).toBe(false);
    expect(textarea()?.value).toBe("see you at eight");

    open(mira);
    expect(listMounted()).toBe(true);
    expect(textarea()?.value).toBe("see you at eight");
    // A click inside the popup is not a click away; one on the page is.
    textarea()!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(popupSurfaceId()).toBe(MIRA);
    chatArea.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(root()?.hidden).toBe(true);
    expect(textarea()?.value).toBe("see you at eight");

    open(mira);
    textarea()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(root()?.hidden).toBe(true);
    expect(textarea()?.value).toBe("see you at eight");
  });

  it("takes Esc for itself, so the page's Escape (mark the main chat read) never sees it", () => {
    open(mira);
    const page = vi.fn();
    const scope = new Disposable();
    document.addEventListener("keydown", page, { signal: scope.signal });
    try {
      const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      textarea()!.dispatchEvent(esc);
      expect(esc.defaultPrevented).toBe(true);
      expect(page).not.toHaveBeenCalled();
    } finally {
      scope.destroy();
    }
  });

  it("leaves an Esc that something inside it took (an open autocomplete) alone", () => {
    open(mira);
    textarea()!.addEventListener("keydown", (e) => e.preventDefault(), { once: true });
    textarea()!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(root()?.hidden).toBe(false);
    expect(popupSurfaceId()).toBe(MIRA);
  });

  it("minimising sends what the list saw once, and with no list nothing reads it after", () => {
    open(mira);
    noteMessageSeen(MIRA, 99);
    popup.minimise();
    expect(marks).toEqual([[MIRA, 99]]);
    expect(popupSurfaceId()).toBeNull();
    expect(listMounted()).toBe(false);
    popup.minimise();
    expect(marks).toEqual([[MIRA, 99]]);
  });

  it("minimised, its hidden composer takes no Mention; expanded again, it does", () => {
    setConnectionStatus("connected");
    open(mira);
    type("hi ");
    popup.minimise();
    expect(canMention()).toBe(false);
    expect(mentionInComposer("bob", 10)).toBe(false);
    expect(textarea()?.value).toBe("hi ");

    open(mira);
    expect(mentionInComposer("bob", 10)).toBe(true);
    expect(textarea()?.value).toContain("@bob");
  });

  it("locks and unlocks its composer as a timeout starts and ends", async () => {
    setConnectionStatus("connected");
    open(mira);
    expect(textarea()?.readOnly).toBe(false);
    setActiveTimeout(new Date(Date.now() + 3_600_000).toISOString());
    try {
      await Promise.resolve();
      expect(textarea()?.readOnly).toBe(true);
    } finally {
      setActiveTimeout(null);
    }
    await Promise.resolve();
    expect(textarea()?.readOnly).toBe(false);
  });

  it("follows its tab when another tab is added while it is open", async () => {
    const tabEl = document.createElement("div");
    let left = 400;
    vi.spyOn(tabEl, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(left, 760, 200, 32),
    );
    const placed = createDmPopup({
      deps: deps(),
      host,
      owner,
      anchor: () => tabEl,
      base: () => statusBar,
      tabs: () => null,
      onOpenInMain,
      onCall: undefined,
    });
    vi.useFakeTimers();
    try {
      openTab(MIRA);
      placed.open(mira);
      const before = root()!.style.left;
      left = 500;
      openTab(TESS);
      await Promise.resolve();
      vi.advanceTimersByTime(0);
      expect(root()!.style.left).not.toBe(before);
    } finally {
      vi.useRealTimers();
      placed.destroy();
    }
  });

  it("a replaced popup leaves no cleanup behind on the dock's owner", () => {
    const cleanups = vi.spyOn(owner, "addCleanup");
    const next = createDmPopup({
      deps: deps(),
      host,
      owner,
      anchor: () => null,
      base: () => statusBar,
      tabs: () => null,
      onOpenInMain,
      onCall: undefined,
    });
    next.destroy();
    expect(cleanups).not.toHaveBeenCalled();
  });

  it("x closes the tab and the chat, and the draft goes to the stash", () => {
    open(mira);
    type("later");
    root()!.querySelector<HTMLButtonElement>("[data-testid=deck-dm-popup-close]")!.click();
    expect(openTabIds()).not.toContain(MIRA);
    expect(root()).toBeNull();
    expect(popupSurfaceId()).toBeNull();
    expect(takeDraft(MIRA)?.content).toBe("later");
  });

  it("a tab closed elsewhere closes its chat", () => {
    open(mira);
    closeTab(MIRA);
    return Promise.resolve().then(() => {
      dmStore.flush();
      expect(root()).toBeNull();
    });
  });

  it("closes, dropping its draft, when the DM leaves the list", async () => {
    open(mira);
    type("gone soon");
    dmStore.setState(() => ({ channels: [tess] }));
    dmStore.flush();
    expect(root()).toBeNull();
    expect(popupSurfaceId()).toBeNull();
    expect(takeDraft(MIRA)).toBeUndefined();
  });

  it("is never opened for the main chat's DM", () => {
    setActiveChannel(MIRA);
    expect(open(mira)).toBe(false);
    expect(root()).toBeNull();
    expect(popupSurfaceId()).toBeNull();
  });

  it("the main chat opening its DM displaces it, takes the draft, and leaves the seen state alone", () => {
    open(mira);
    type("moved over");
    noteMessageSeen(MIRA, 99);
    marks.length = 0;
    // What the main chat does: activate the DM, mount its list, then its composer takes the draft.
    setActiveChannel(MIRA);
    const main = document.createElement("div");
    document.body.appendChild(main);
    const list = createMessageList(makeOpts({ channelId: MIRA }));
    list.mount(main);
    try {
      expect(popupSurfaceId()).toBeNull();
      expect(root()?.hidden).toBe(true);
      expect(listMounted()).toBe(false);
      expect(takeDraft(MIRA)?.content).toBe("moved over");
      // The composer went with its draft.
      expect(textarea()).toBeNull();
      expect(marks).toEqual([]);
    } finally {
      list.destroy?.();
      main.remove();
    }
  });

  it("a full ready while expanded reloads the tail once; minimised, nothing until it expands", async () => {
    open(mira);
    // The open's own load has finished.
    await Promise.resolve();
    await Promise.resolve();
    const setLoaded = (on: boolean): void => {
      messagesStore.setState((prev) => {
        const loaded = new Set(prev.loadedChannels);
        if (on) loaded.add(MIRA);
        else loaded.delete(MIRA);
        return { ...prev, loadedChannels: loaded };
      });
      messagesStore.flush();
    };
    setLoaded(true);
    loadMessages.mockClear();
    setLoaded(false);
    expect(loadMessages).toHaveBeenCalledTimes(1);

    setLoaded(true);
    popup.minimise();
    loadMessages.mockClear();
    setLoaded(false);
    expect(loadMessages).not.toHaveBeenCalled();
    open(mira);
    expect(loadMessages).toHaveBeenCalledTimes(1);
  });

  it("a teardown during a load hands that load an ended signal, so nothing is installed", () => {
    open(mira);
    const signal = loadMessages.mock.calls[0]![1];
    expect(signal.aborted).toBe(false);
    type("unsent");
    owner.destroy();
    expect(signal.aborted).toBe(true);
    expect(root()).toBeNull();
    expect(popupSurfaceId()).toBeNull();
    // The page is ending: the draft is saved to disk, never stashed past the session.
    expect(takeDraft(MIRA)).toBeUndefined();
  });
});

describe("the dock with the popup chat", () => {
  const onSelectDm = vi.fn<(dm: DmChannel) => void>();
  // Only the pick is under test: the panel's other actions are inert.
  const options = (): DmFolderOptions => ({
    destinations: undefined,
    menu: undefined,
    onOpenView: undefined,
    onNewDm: () => {},
    onSelectDm,
  });

  afterEach(() => {
    onSelectDm.mockClear();
  });

  it("a tab opens its chat in the popup; the main chat's DM focuses the main chat instead", async () => {
    const dockOwner = new Disposable();
    const dock = createDirectDock({
      options,
      base: () => statusBar,
      owner: dockOwner,
      popup: deps,
    });
    statusBar.appendChild(dock.element);
    dock.setDocked(true);
    try {
      openTab(MIRA);
      dmStore.flush();
      await Promise.resolve();
      const tab = (): HTMLElement =>
        dock.element.querySelector<HTMLElement>("[data-testid=deck-dm-tab]")!;
      tab().click();
      await vi.dynamicImportSettled();
      expect(dock.element.querySelector("[data-testid=deck-dm-popup]")).not.toBeNull();
      expect(popupSurfaceId()).toBe(MIRA);
      expect(onSelectDm).not.toHaveBeenCalled();
      // The expanded chat's tab folds it back.
      tab().click();
      expect(popupSurfaceId()).toBeNull();

      setActiveChannel(MIRA);
      channelsStore.flush();
      tab().click();
      expect(onSelectDm).toHaveBeenCalledWith(expect.objectContaining({ channelId: MIRA }));
      expect(popupSurfaceId()).toBeNull();
    } finally {
      dockOwner.destroy();
      dock.element.remove();
    }
  });
});

describe("Call in the popup's header", () => {
  it("starts the call in the popup's DM through the page's startCall, leaving the main chat on its channel", async () => {
    const dockOwner = new Disposable();
    const popupInputs = deps();
    const dock = createDirectDock({
      // The menu's Call would select the DM in the main chat; the popup's must not.
      options: () => ({
        destinations: undefined,
        onOpenView: undefined,
        onNewDm: () => {},
        onSelectDm: vi.fn(),
        menu: { onCall: vi.fn() },
      }),
      base: () => statusBar,
      owner: dockOwner,
      popup: () => popupInputs,
    });
    statusBar.appendChild(dock.element);
    dock.setDocked(true);
    try {
      // A button that cannot place a call (the socket is down) is disabled.
      setConnectionStatus("connected");
      setActiveChannel(TESS);
      channelsStore.flush();
      openTab(MIRA);
      dmStore.flush();
      await Promise.resolve();
      dock.element.querySelector<HTMLElement>("[data-testid=deck-dm-tab]")!.click();
      await vi.dynamicImportSettled();
      dock.element.querySelector<HTMLButtonElement>("[data-testid=deck-dm-popup-call]")!.click();
      expect(popupInputs.startCall).toHaveBeenCalledExactlyOnceWith(MIRA);
      expect(channelsStore.getState().activeChannelId).toBe(TESS);
    } finally {
      dockOwner.destroy();
      dock.element.remove();
    }
  });
});

describe("the call strip", () => {
  const rootOf = (): HTMLElement => root()!;
  const slot = (): HTMLElement => rootOf().querySelector<HTMLElement>(".deck-dm-popup-call-slot")!;

  /** A popup whose page has the call kit ready, with `resolveKit` to hold or release it. */
  function popupWithKit(kitReady: Promise<PopupCallKit | null>): DmPopup {
    const d = deps();
    (d as { calls: DmPopupDeps["calls"] }).calls = () => kitReady;
    return makePopup({ page, chatArea, statusBar, host }, owner, onOpenInMain, d);
  }

  it("sits between the header and the messages, and mounts once the page's kit resolves", async () => {
    const fake = fakeCallKit();
    popup = popupWithKit(Promise.resolve(fake.kit));
    open(mira);
    await Promise.resolve();
    const parts = Array.from(rootOf().children).map((el) => el.className);
    expect(parts.indexOf("deck-dm-popup-call-slot")).toBe(parts.indexOf("deck-dm-popup-head") + 1);
    expect(parts.indexOf("deck-dm-popup-messages")).toBe(
      parts.indexOf("deck-dm-popup-call-slot") + 1,
    );
    expect(slot().querySelector("[data-testid=fake-call-strip]")).not.toBeNull();
    // Attached, then told which DM it shows; the ring surface is re-decided.
    expect(fake.log).toEqual(["attach", `showDm:${MIRA}`, "syncRing"]);
  });

  it("shows no strip when the page has no kit yet", async () => {
    popup = popupWithKit(Promise.resolve(null));
    open(mira);
    await Promise.resolve();
    expect(slot().childElementCount).toBe(0);
    popup.minimise();
    open(mira);
    expect(slot().childElementCount).toBe(0);
  });

  /** A popup whose kit is not there yet; the returned function hands it over. */
  function popupWithDeferredKit(): (kit: PopupCallKit | null) => void {
    let release: (kit: PopupCallKit | null) => void = () => {};
    popup = popupWithKit(new Promise((resolve) => (release = resolve)));
    return release;
  }

  it("a chat opened before the page has the kit still gets its strip when it arrives", async () => {
    const fake = fakeCallKit();
    const release = popupWithDeferredKit();
    open(mira);
    expect(slot().childElementCount).toBe(0);
    release(fake.kit);
    await vi.waitFor(() => expect(fake.log).toContain(`showDm:${MIRA}`));
    expect(slot().childElementCount).toBe(1);
  });

  it("a kit that fails to load leaves the chat without a strip, logs it, and raises nothing unhandled", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      popup = popupWithKit(Promise.reject(new Error("chunk failed")));
      open(mira);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(slot().childElementCount).toBe(0);
      expect(root()?.hidden).toBe(false);
      expect(unhandled).not.toHaveBeenCalled();
      expectConsole("warn", /call strip failed to load/);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("a chat closed before the kit resolves mounts nothing", async () => {
    const fake = fakeCallKit();
    const release = popupWithDeferredKit();
    open(mira);
    root()!.querySelector<HTMLButtonElement>("[data-testid=deck-dm-popup-close]")!.click();
    expect(root()).toBeNull();
    release(fake.kit);
    await Promise.resolve();
    await Promise.resolve();
    expect(fake.panels).toHaveLength(0);
    expect(fake.log).toEqual([]);
  });

  it("minimising tells the strip to show nothing before the chat hides or lets go of its surface", async () => {
    const fake = fakeCallKit();
    popup = popupWithKit(Promise.resolve(fake.kit));
    open(mira);
    await Promise.resolve();
    fake.log.length = 0;
    const seen: Array<{ hidden: boolean; surface: number | null }> = [];
    const panel = fake.panels[0]!;
    const showDm = panel.showDm;
    (panel as { showDm: typeof showDm }).showDm = (id) => {
      if (id === null) seen.push({ hidden: rootOf().hidden === true, surface: popupSurfaceId() });
      showDm(id);
    };
    popup.minimise();
    expect(seen).toEqual([{ hidden: false, surface: MIRA }]);
    expect(fake.log).toEqual(["showDm:null", "syncRing"]);
    // The strip stays mounted for the next expand, which shows the DM again.
    open(mira);
    expect(fake.log.slice(-2)).toEqual([`showDm:${MIRA}`, "syncRing"]);
  });

  it("close lets the strip go before its chat's root is removed: nothing shown, detached, destroyed", async () => {
    const fake = fakeCallKit();
    popup = popupWithKit(Promise.resolve(fake.kit));
    open(mira);
    await Promise.resolve();
    fake.log.length = 0;
    root()!.querySelector<HTMLButtonElement>("[data-testid=deck-dm-popup-close]")!.click();
    expect(root()).toBeNull();
    expect(fake.log.filter((step) => step !== "syncRing")).toEqual([
      "showDm:null",
      "detach",
      "destroy",
    ]);
    // Still in the document at "destroy": a strip hosting video must be emptied while its root is there.
    expect(fake.connected.get("destroy")).toBe(true);
    expect(fake.connected.get("detach")).toBe(true);
  });

  it("closing a chat that never expanded again, and swapping chats, each let go of exactly one strip", async () => {
    const fake = fakeCallKit();
    popup = popupWithKit(Promise.resolve(fake.kit));
    open(mira);
    await Promise.resolve();
    open(tess);
    await Promise.resolve();
    expect(fake.panels).toHaveLength(2);
    expect(fake.log.filter((step) => step === "destroy")).toHaveLength(1);
    owner.destroy();
    expect(fake.log.filter((step) => step === "destroy")).toHaveLength(2);
    expect(fake.log.filter((step) => step === "detach")).toHaveLength(2);
  });
});
