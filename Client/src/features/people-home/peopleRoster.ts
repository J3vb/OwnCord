/**
 * People in Command Deck on a desktop: a roster with filters (Online, All,
 * In voice, Playing, each with its count), a search that "/" focuses, column
 * labels, and the people grouped by status. Each row is `peopleRosterRow.ts`.
 * The Active now column beside it is today's (PeopleHome.ts).
 *
 * `mountPeopleViews` picks the roster or today's list when the view opens,
 * and again when the window crosses the phone layout: each view lives under
 * its own child lifetime, which the flip ends before it creates the other.
 * Classic always gets today's list and listens for nothing new.
 */

import { Disposable } from "@lib/disposable";
import { appendChildren, createElement, setText } from "@lib/dom";
import { createIcon } from "@lib/icons";
import type { UserStatus } from "@lib/types";
import { onPhoneLayoutChange } from "@lib/ui/bottomSheet";
import { isDeckDesktop } from "@lib/ui/deckMode";
import { keyChip } from "@lib/ui/keyChip";
import { isImeCommit } from "@lib/text/ime";
import type { Member } from "@stores/members.store";
import { channelsStore } from "@stores/channels.store";
import { uiStore } from "@stores/ui.store";
import { voiceStore } from "@stores/voice.store";
import { peopleHomeText as home } from "../../i18n/peopleHome";
import { peopleRosterText as t } from "../../i18n/peopleRoster";
import { currentJoinInputs } from "../members/buddies/joinInputs";
import { joinTarget } from "../members/buddies/joinTarget";
import type { FeatureViewContext } from "../navigation/destinations";
import { safetyStore } from "../safety/store";
import { isTypingTarget } from "../settings/keybindTargets";
import {
  peopleRows,
  tabCounts,
  voiceSeats,
  type PeopleScope,
  type PeopleTab,
  type PersonModel,
} from "./model";
import { createRosterRow, type RosterItem, type RosterRow } from "./peopleRosterRow";

/** The class the view's root carries while the roster is drawn. */
export const ROSTER_CLASS = "people-deck";

const TABS: readonly PeopleTab[] = ["online", "all", "voice", "playing"];
/** Online and All keep today's words; In voice and Playing are the roster's own. */
const TAB_TEXT: Record<PeopleTab, () => string> = {
  online: () => home("tab.online"),
  all: () => home("tab.all"),
  voice: () => t("tab.voice"),
  playing: () => t("tab.playing"),
};
const EMPTY_TEXT: Record<PeopleTab, () => string> = {
  online: () => home("empty.online"),
  all: () => home("empty.all"),
  voice: () => t("empty.voice"),
  playing: () => t("empty.playing"),
};

type Group = "online" | "idle" | "dnd" | "offline";
const GROUPS: readonly Group[] = ["online", "idle", "dnd", "offline"];
const GROUP_TEXT = {
  online: "group.online",
  idle: "group.idle",
  dnd: "group.dnd",
  offline: "group.offline",
} as const;

/** The status group a person is listed under; invisible reads as offline. */
export function groupOf(status: UserStatus): Group {
  return status === "invisible" ? "offline" : status;
}

/** The people in each status group, in the groups' order, each keeping its sort. */
export function rosterGroups<P extends Pick<PersonModel, "status">>(
  rows: readonly P[],
): ReadonlyMap<Group, readonly P[]> {
  const out = new Map<Group, P[]>(GROUPS.map((g) => [g, []]));
  for (const row of rows) out.get(groupOf(row.status))!.push(row);
  return out;
}

/** The part of the view the roster replaces; PeopleHome keeps the rest. */
export interface PeopleMain {
  readonly el: HTMLElement;
  /** Takes focus when the focused card in Active now leaves. */
  readonly fallback: HTMLElement;
  paint(members: ReadonlyMap<number, Member>, scope: PeopleScope): void;
}

interface GroupPart {
  readonly section: HTMLElement;
  readonly title: HTMLElement;
  readonly list: HTMLUListElement;
}

function groupPart(group: Group): GroupPart {
  const titleId = `people-group-${group}`;
  const section = createElement("div", { class: "pr-group", "data-testid": titleId });
  const title = createElement("h3", { class: "pr-group-title deck-eyebrow", id: titleId });
  const list = createElement("ul", { class: "people-list pr-list", "aria-labelledby": titleId });
  appendChildren(section, title, list);
  return { section, title, list };
}

function columnLabels(): HTMLElement {
  const head = createElement("div", { class: "pr-head", "aria-hidden": "true" });
  for (const key of ["col.name", "col.status", "col.activity", "col.voice"] as const) {
    head.appendChild(createElement("span", {}, t(key)));
  }
  head.appendChild(createElement("span"));
  return head;
}

/** The focused button in the roster, by its user id and test id, to put back after a paint. */
function focusedButton(root: HTMLElement): string | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !root.contains(el)) return null;
  return el.dataset["testid"] ?? null;
}

/** "/" focuses the search while the People view holds focus (C6's rules). */
function wantsSearchKey(e: KeyboardEvent, view: Element | null): boolean {
  if (e.key !== "/" || e.ctrlKey || e.altKey || e.metaKey || e.repeat) return false;
  if (e.defaultPrevented || isImeCommit(e) || isTypingTarget(e.target)) return false;
  return (
    e.target === document.body || (e.target instanceof Node && view?.contains(e.target) === true)
  );
}

/** Each voice room's limit and whether you may pass it: the capacity Join reads. */
function capacityKey(channels: ReturnType<typeof channelsStore.getState>["channels"]): string {
  let out = "";
  for (const c of channels.values()) {
    if (c.type === "voice") out += `${c.id}:${c.voiceMaxUsers}:${String(c.canModerateVoice)};`;
  }
  return out;
}

/**
 * Repaint (once a frame) when an input of the Join rule changes that the
 * roster's own watch does not cover: the socket, your moderation timeout (its
 * store clears it when it runs out), a pending voice switch, and the rooms'
 * limits. Room counts and your own room ride the seat watch already.
 */
function watchJoinInputs(rerender: () => void, signal: AbortSignal): void {
  let frame = 0;
  const schedule = (): void => {
    if (frame !== 0 || signal.aborted) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!signal.aborted) rerender();
    });
  };
  const unsubs = [
    uiStore.subscribeSelector((s) => s.connectionStatus === "connected", schedule),
    safetyStore.subscribeSelector((s) => s.timeout !== null, schedule),
    voiceStore.subscribeSelector((s) => s.switchingTo ?? null, schedule),
    channelsStore.subscribeSelector((s) => capacityKey(s.channels), schedule),
  ];
  signal.addEventListener(
    "abort",
    () => {
      unsubs.forEach((u) => u());
      if (frame !== 0) cancelAnimationFrame(frame);
    },
    { once: true },
  );
}

export function createPeopleRoster(
  ctx: FeatureViewContext,
  signal: AbortSignal,
  rerender: () => void,
): PeopleMain {
  let tab: PeopleTab = "online";
  let query = "";
  const el = createElement("section", { class: "people-main pr-main" });

  const filters = createElement("div", {
    class: "people-tabs pr-filters",
    role: "group",
    "aria-label": home("tabs.label"),
  });
  const counts = new Map<PeopleTab, HTMLElement>();
  const tabButtons = new Map<PeopleTab, HTMLButtonElement>();
  for (const id of TABS) {
    const btn = createElement("button", {
      type: "button",
      class: "people-tab pr-filter",
      "data-testid": `people-tab-${id}`,
    });
    const count = createElement("span", { class: "pr-filter-count" });
    appendChildren(btn, createElement("span", {}, TAB_TEXT[id]()), count);
    btn.addEventListener(
      "click",
      () => {
        if (tab === id) return;
        tab = id;
        rerender();
      },
      { signal },
    );
    counts.set(id, count);
    tabButtons.set(id, btn);
    filters.appendChild(btn);
  }

  const search = createElement("input", {
    type: "search",
    class: "dm-search people-search pr-search-input",
    placeholder: home("search"),
    "aria-label": home("search"),
    "aria-keyshortcuts": "/",
    "data-testid": "people-search",
  });
  search.addEventListener(
    "input",
    () => {
      query = search.value;
      rerender();
    },
    { signal },
  );
  const searchIcon = createIcon("search", 14);
  searchIcon.setAttribute("aria-hidden", "true");
  const searchBox = createElement("label", { class: "pr-search" });
  appendChildren(searchBox, searchIcon, search, keyChip("/"));

  const bar = createElement("div", { class: "pr-bar" });
  appendChildren(bar, filters, searchBox);

  const parts = new Map<Group, GroupPart>(GROUPS.map((g) => [g, groupPart(g)]));
  const body = createElement("div", { class: "pr-body", "data-testid": "people-list" });
  for (const part of parts.values()) body.appendChild(part.section);
  const empty = createElement("p", {
    class: "member-list-empty-text people-empty",
    "data-testid": "people-empty",
  });
  appendChildren(el, bar, columnLabels(), body, empty);

  document.addEventListener(
    "keydown",
    (e) => {
      if (!el.isConnected || !wantsSearchKey(e, el.closest(".feature-view") ?? el)) return;
      e.preventDefault();
      search.focus();
    },
    { signal },
  );

  const rows = new Map<number, RosterRow>();
  const actions = {
    message: ctx.messageUser,
    call: ctx.callUser,
    join:
      ctx.joinRoom === undefined
        ? undefined
        : (userId: number) => {
            // Checked again on the click: the room may have filled or the socket dropped.
            const room = joinTarget(userId, currentJoinInputs());
            if (room !== null) ctx.joinRoom?.(room.channelId);
          },
  };

  watchJoinInputs(rerender, signal);

  // Play time moves on once a minute; only text that changed is rewritten.
  const tick = setInterval(() => {
    const now = Date.now();
    for (const row of rows.values()) row.tick(now);
  }, 60_000);
  signal.addEventListener("abort", () => clearInterval(tick), { once: true });

  function placeRows(group: GroupPart, items: readonly RosterItem[], now: number): void {
    let cursor: ChildNode | null = group.list.firstChild;
    for (const item of items) {
      const sig = JSON.stringify(item);
      let row = rows.get(item.id);
      if (row === undefined) {
        row = createRosterRow(item, sig, actions, now);
        rows.set(item.id, row);
      } else if (row.sig !== sig) {
        row.sig = sig;
        row.update(item, now);
      }
      if (cursor === row.el) cursor = cursor.nextSibling;
      else group.list.insertBefore(row.el, cursor);
    }
  }

  function paint(members: ReadonlyMap<number, Member>, scope: PeopleScope): void {
    const focused = focusedButton(el);
    const seats = voiceSeats(voiceStore.getState().voiceUsers, channelsStore.getState().channels);
    const tally = tabCounts(members.values(), scope, seats);
    for (const [id, btn] of tabButtons) {
      btn.setAttribute("aria-pressed", String(id === tab));
      setText(counts.get(id)!, String(tally[id]));
    }
    const inputs = currentJoinInputs();
    const items: RosterItem[] = peopleRows(members.values(), scope, tab, query, seats).map((p) => ({
      ...p,
      canJoin: joinTarget(p.id, inputs) !== null,
    }));
    const now = Date.now();
    const wanted = new Set(items.map((i) => i.id));
    for (const [group, list] of rosterGroups(items)) {
      const part = parts.get(group)!;
      part.section.hidden = list.length === 0;
      setText(part.title, t(GROUP_TEXT[group], { count: String(list.length) }));
      placeRows(part, list, now);
    }
    for (const [id, row] of rows) {
      if (wanted.has(id)) continue;
      row.el.remove();
      rows.delete(id);
    }
    empty.hidden = items.length > 0;
    if (items.length === 0) {
      setText(
        empty,
        query.trim() !== "" ? home("empty.search", { query: query.trim() }) : EMPTY_TEXT[tab](),
      );
    }
    if (focused !== null && document.activeElement !== search) {
      // A row that moved group lost focus with the move; one that left gives it to the search.
      const back = el.querySelector<HTMLElement>(`[data-testid="${focused}"]:not([hidden])`);
      if (back !== document.activeElement) (back ?? search).focus();
    }
  }

  return { el, fallback: search, paint };
}

/** Draws the People view into `root`: the roster in Deck on a desktop, else today's list. */
export type PeopleViewRenderer = (
  root: HTMLElement,
  ctx: FeatureViewContext,
  deck: boolean,
) => void;

/**
 * Mounts the view and, under Deck, swaps roster and list when the window
 * crosses the phone layout. The old view's lifetime ends before the other is
 * created, so its listeners, store watches and tick stop with it.
 */
export function mountPeopleViews(
  root: HTMLElement,
  ctx: FeatureViewContext,
  render: PeopleViewRenderer,
): void {
  if (!document.documentElement.classList.contains("layout-deck")) {
    render(root, ctx, false);
    return;
  }
  let child: Disposable | null = null;
  const create = (): void => {
    child?.destroy();
    if (ctx.signal.aborted) return;
    const own = new Disposable();
    child = own;
    const deck = isDeckDesktop();
    root.replaceChildren();
    root.classList.toggle(ROSTER_CLASS, deck);
    render(root, { ...ctx, signal: own.signal }, deck);
  };
  ctx.signal.addEventListener("abort", () => child?.destroy(), { once: true });
  onPhoneLayoutChange(create, ctx.signal);
  create();
}
