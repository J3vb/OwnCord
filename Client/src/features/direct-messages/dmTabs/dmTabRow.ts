/**
 * The Command Deck's chat tabs: one wide tab per open conversation in the
 * status bar, left of the Direct button. A tab shows the avatar, the name, the
 * last line (or "typing...") and the unread count; x, a middle click or Delete
 * closes it. Every conversation with a tab is marked in the Direct panel, so one
 * whose tab did not fit is still found there.
 *
 * A tab dragged along the row takes another place, and the others make room
 * (dmTabDrag.ts). Arrow keys step between the tabs, so the row is one Tab stop. Tabs that do
 * not fit collapse into a "+N" button after the last visible one, with a menu
 * of them (dmTabOverflow.ts).
 */
import { Disposable } from "@lib/disposable";
import { appendChildren, createElement, setText } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { reconcileModels } from "@lib/net/reconcile";
import { formatDuration } from "@lib/text/duration";
import { enableRovingNavigation, setRovingTabindex } from "@lib/ui/a11y";
import { authStore } from "@stores/auth.store";
import { channelsStore } from "@stores/channels.store";
import { dmStore, type DmChannel } from "@stores/dm.store";
import { membersStore } from "@stores/members.store";
import { isPopupSurface, popupSurfaceStore } from "@stores/popupSurface";
import { voiceStore, type VoiceState } from "@stores/voice.store";
import { requestsText } from "../../../i18n/requests";
import { readCallClock } from "../callClock";
import { callSurfaces } from "../callSurfaces";
import { buildAvatar } from "../dmAvatars";
import {
  buildCountBadge,
  convoOfModel,
  createRowOwners,
  dmFolderRowModel,
  type DmFolderRowModel,
  watchDmListInputs,
} from "../sidebarDmRow";
import { createTabDrag } from "./dmTabDrag";
import { createTabOverflow, MORE_WIDTH } from "./dmTabOverflow";
import { closeTab, openTabIds, subscribeOpenTabs, watchDmList } from "./openTabs";

/** A tab's width and the gap between tabs, as deck.css draws them. */
export const TAB_WIDTH = 200;
export const TAB_GAP = 4;

const TAB = "[data-testid='deck-dm-tab']";

/**
 * A tab's call: it rings; you are in its room and your ring is going out
 * (calling); someone else has been in the room (in-call, with its time); or
 * you are in it alone with no ring going out (joined: In call, no time).
 */
type TabCall = "none" | "ringing" | "calling" | "in-call" | "joined";

interface DmTabModel extends DmFolderRowModel {
  readonly typing: boolean;
  /** Its chat is expanded in the popup above it. */
  readonly expanded: boolean;
  /** The call's elapsed time is not here: it ticks in place (`tickTimers`), not by rebuilding the tab. */
  readonly call: TabCall;
}

function tabCall(channelId: number): TabCall {
  const voice = voiceStore.getState();
  if (voice.currentChannelId !== channelId) {
    return callSurfaces.getState().ringingChannelId === channelId ? "ringing" : "none";
  }
  // Once someone else has been in the room it is a call, even after they leave.
  if (readCallClock(voice, authStore.getState().user?.id ?? 0) !== null) return "in-call";
  // Alone: ringing only while the ring really goes out; after a decline, a timeout or an offline callee you are just in the room.
  return callSurfaces.getState().callingChannelId === channelId ? "calling" : "joined";
}

function tabModel(dm: DmChannel, activeId: number | null): DmTabModel {
  const typing = (membersStore.getState().typingUsers.get(dm.channelId)?.size ?? 0) > 0;
  const expanded = isPopupSurface(dm.channelId);
  return { ...dmFolderRowModel(dm, activeId), typing, expanded, call: tabCall(dm.channelId) };
}

/** The room you are in and who else is in it: everything a tab's call depends on in the voice store. */
function callRoom(voice: VoiceState): number[] {
  const room = voice.currentChannelId;
  return room === null ? [0] : [room, ...(voice.voiceUsers.get(room)?.keys() ?? [])];
}

const TIMER = "[data-call-timer]";

/** How long the call has run, as the call panel shows it. */
function callElapsed(): string {
  const since = readCallClock(voiceStore.getState(), authStore.getState().user?.id ?? 0);
  return formatDuration(since === null ? 0 : Date.now() - since, true);
}

/** The tab's second line: its call when there is one, else who is typing or the last message. */
function lineOf(model: DmTabModel): (Element | string)[] {
  switch (model.call) {
    case "in-call":
      return [
        requestsText("dm.tabInCall"),
        " · ",
        createElement("span", { "data-call-timer": "" }, callElapsed()),
      ];
    case "ringing":
      return [requestsText("dm.tabIncoming")];
    case "calling":
      return [requestsText("dm.tabCalling")];
    case "joined":
      return [requestsText("dm.tabInCall")];
    default:
      return [model.typing ? requestsText("dm.tabTyping") : model.preview];
  }
}

/** How many tabs fit in `width`; with no measurement, every tab. */
export function tabsThatFit(width: number | null): number {
  if (width === null) return Number.POSITIVE_INFINITY;
  return Math.max(0, Math.floor((width + TAB_GAP) / (TAB_WIDTH + TAB_GAP)));
}

/**
 * How many of `total` tabs are drawn in `width`: all of them when they fit,
 * otherwise as many as fit beside the "+N" button.
 */
export function visibleTabCount(total: number, width: number | null): number {
  if (total <= tabsThatFit(width)) return total;
  return tabsThatFit(width === null ? null : width - MORE_WIDTH - TAB_GAP);
}

export interface DmTabRowInput {
  /** Opens the conversation, as picking it in the Direct panel does. */
  readonly onSelect: (dm: DmChannel) => void;
  /** A tab opens its chat in the popup chat: it says whether that is expanded. */
  readonly popup?: boolean;
  /** A dragged tab moved, or the drag ended. */
  readonly onDrag?: () => void;
  /** Where the focus goes when the "+N" button it was in goes away (the Direct button). */
  readonly focusFallback?: () => HTMLElement | null;
}

export interface DmTabRow {
  readonly element: HTMLElement;
  readonly destroy: () => void;
}

function buildTab(model: DmTabModel, signal: AbortSignal, input: DmTabRowInput): HTMLElement {
  const item = createElement("div", {
    class: `deck-dm-tab${model.active ? " active" : ""}${model.expanded ? " popup-open" : ""}${model.call === "none" ? "" : ` ${model.call === "joined" ? "in-call" : model.call}`}`,
    role: "listitem",
  });
  item.dataset.channelId = String(model.channelId);
  const open = createElement("button", {
    type: "button",
    class: "deck-dm-tab-open",
    "data-testid": "deck-dm-tab",
    tabindex: "-1",
    title: model.preview,
    // i18n-exempt: a key name for assistive tech, not shown text
    "aria-keyshortcuts": "Delete Backspace",
  });
  if (model.active) open.setAttribute("aria-current", "page");
  if (input.popup === true) {
    open.setAttribute("aria-haspopup", "dialog");
    open.setAttribute("aria-expanded", String(model.expanded));
  }
  const body = createElement("span", { class: "deck-dm-tab-body" });
  const typing = model.typing && model.call === "none";
  const line = createElement("span", {
    class: typing ? "deck-dm-tab-line typing" : "deck-dm-tab-line",
  });
  appendChildren(line, ...lineOf(model));
  appendChildren(body, createElement("span", { class: "deck-dm-tab-name" }, model.name), line);
  appendChildren(open, buildAvatar(convoOfModel(model)), body);
  const badge = buildCountBadge(model);
  if (badge !== null) open.appendChild(badge);
  const close = createElement("button", {
    type: "button",
    class: "deck-dm-tab-close",
    "data-testid": "deck-dm-tab-close",
    tabindex: "-1",
    "aria-label": requestsText("dm.tabClose", { name: model.name }),
  });
  close.appendChild(createIcon("x", 14));
  appendChildren(item, open, close);

  const live = (): DmChannel | undefined =>
    dmStore.getState().channels.find((c) => c.channelId === model.channelId);
  open.addEventListener(
    "click",
    () => {
      const dm = live();
      if (dm !== undefined) input.onSelect(dm);
    },
    { signal },
  );
  open.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      e.preventDefault();
      closeTab(model.channelId);
    },
    { signal },
  );
  item.addEventListener(
    "auxclick",
    (e) => {
      if (e.button === 1) closeTab(model.channelId);
    },
    { signal },
  );
  close.addEventListener("click", () => closeTab(model.channelId), { signal });
  return item;
}

export function createDmTabRow(input: DmTabRowInput): DmTabRow {
  const owner = new Disposable();
  const unsubs: Array<() => void> = [];
  const element = createElement("div", { class: "deck-dm-tabs", "data-testid": "deck-dm-tabs" });
  const list = createElement("div", {
    class: "deck-dm-tabs-list",
    role: "list",
    "aria-label": requestsText("dm.tabs"),
  });
  const more = createTabOverflow({
    onSelect: input.onSelect,
    focusFallback: () => lastTab() ?? input.focusFallback?.() ?? null,
  });
  appendChildren(element, list, more.element);
  const rows = createRowOwners<DmTabModel>((model, signal) => buildTab(model, signal, input));
  const drag = createTabDrag({
    list,
    step: TAB_WIDTH + TAB_GAP,
    redraw: render,
    onMoved: () => input.onDrag?.(),
  });
  let width: number | null = null;

  function render(): void {
    const channels = dmStore.getState().channels;
    const byId = new Map(channels.map((dm) => [dm.channelId, dm]));
    const listed = openTabIds().filter((id) => byId.has(id));
    const visible = visibleTabCount(listed.length, width);
    const open = drag
      .arrange(listed, visible)
      .map((id) => byId.get(id))
      .filter((dm): dm is DmChannel => dm !== undefined);
    const shown = open.slice(0, visible);
    const activeId = channelsStore.getState().activeChannelId;
    reconcileModels<DmChannel, DmTabModel>(list, shown, {
      key: (dm) => String(dm.channelId),
      model: (dm) => tabModel(dm, activeId),
      create: rows.create,
      dispose: rows.dispose,
    });
    setRovingTabindex(list, TAB);
    more.update(open.slice(visible));
    syncTicker();
    drag.settle();
  }

  /** One interval while a shown tab is in a call: the elapsed time changes in place, never the tab. */
  let ticker: ReturnType<typeof setInterval> | null = null;

  function tickTimers(): void {
    const text = callElapsed();
    for (const el of list.querySelectorAll<HTMLElement>(TIMER)) {
      if (el.textContent !== text) setText(el, text);
    }
  }

  function syncTicker(): void {
    const wanted = list.querySelector(TIMER) !== null;
    if (wanted && ticker === null) {
      ticker = setInterval(tickTimers, 1000);
    } else if (!wanted && ticker !== null) {
      clearInterval(ticker);
      ticker = null;
    }
  }

  function lastTab(): HTMLElement | null {
    return Array.from(list.querySelectorAll<HTMLElement>(TAB)).pop() ?? null;
  }

  /** A tab closed from the keyboard hands the focus to the tab that takes its place. */
  function refocusAfterClose(): void {
    const active = document.activeElement;
    const before = Array.from(list.querySelectorAll<HTMLElement>(TAB));
    const index = active instanceof HTMLElement ? before.indexOf(active) : -1;
    render();
    if (index < 0 || (active !== null && list.contains(active))) return;
    const after = Array.from(list.querySelectorAll<HTMLElement>(TAB));
    const next = after[Math.min(index, after.length - 1)];
    if (next === undefined) return;
    for (const cell of after) cell.tabIndex = cell === next ? 0 : -1;
    next.focus();
  }

  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect === undefined) return;
      const next = Math.round(rect.width);
      if (next === width) return;
      width = next;
      render();
    });
    observer.observe(element);
    owner.addCleanup(() => observer.disconnect());
  }

  render();
  enableRovingNavigation(list, TAB, owner.signal, "horizontal");
  watchDmList(owner.signal);
  watchDmListInputs(owner.signal, unsubs, render);
  unsubs.push(subscribeOpenTabs(refocusAfterClose));
  owner.onStoreChange(channelsStore, (s) => s.activeChannelId, render);
  owner.onStoreChange(membersStore, (s) => s.typingUsers, render);
  owner.onStoreChange(popupSurfaceStore, (s) => s.channelId, render);
  owner.onStoreChange(voiceStore, callRoom, render);
  owner.onStoreChange(callSurfaces, (s) => `${s.ringingChannelId}:${s.callingChannelId}`, render);

  return {
    element,
    destroy: () => {
      if (ticker !== null) clearInterval(ticker);
      ticker = null;
      drag.destroy();
      owner.destroy();
      for (const unsub of unsubs) unsub();
      more.destroy();
      rows.destroyAll();
      element.remove();
    },
  };
}
