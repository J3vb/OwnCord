// The Command Deck People roster (features/people-home/peopleRoster.ts and
// peopleRosterRow.ts): the filters and their counts, the status groups, the
// play time tick, Join and Call, "/" to the search, and that Classic and a
// Deck phone keep today's list.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lib/logger", () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import type { ApiClient } from "@lib/api";
import type { UserStatus } from "@lib/types";
import { authStore } from "@stores/auth.store";
import { blocksStore } from "@stores/blocks.store";
import { channelsStore } from "@stores/channels.store";
import { membersStore, type Member } from "@stores/members.store";
import { uiStore } from "@stores/ui.store";
import { voiceStore, type VoiceUser } from "@stores/voice.store";
import { renderPeopleHome } from "../../src/features/people-home/PeopleHome";
import { safetyStore, setActiveTimeout } from "../../src/features/safety/store";
import { activityOf, type RosterItem } from "../../src/features/people-home/peopleRosterRow";
import { groupOf, rosterGroups } from "../../src/features/people-home/peopleRoster";
import { makeChannel } from "../helpers/channelFactory";
import { useClassic, useDeckDesktop } from "../helpers/layoutMatrix";
import { usePhone } from "../helpers/phoneMedia";
import { voiceUser } from "../helpers/voiceUsers";

const ME = 1;
const LOUNGE = 10;
const START = Date.UTC(2026, 10, 28, 12, 0, 0);

function person(id: number, username: string, status: UserStatus, extra: Partial<Member> = {}) {
  return { id, username, avatar: null, role: "member", status, ...extra } satisfies Member;
}

function seat(...users: VoiceUser[]): void {
  voiceStore.setState((prev) => ({
    ...prev,
    currentChannelId: null,
    voiceUsers: new Map([[LOUNGE, new Map(users.map((u) => [u.userId, u]))]]),
  }));
}

function flushAll(): void {
  for (const store of [membersStore, voiceStore, channelsStore, blocksStore, uiStore, safetyStore])
    store.flush();
  vi.advanceTimersToNextFrame();
}

function setPeople(...list: Member[]): void {
  membersStore.setState((prev) => ({ ...prev, members: new Map(list.map((m) => [m.id, m])) }));
  flushAll();
}

let root: HTMLElement;
let owner: AbortController | undefined;
const messageUser = vi.fn();
const callUser = vi.fn();
const joinRoom = vi.fn();

function mount(extra: { callUser?: typeof callUser; joinRoom?: typeof joinRoom } = {}): void {
  root = document.createElement("div");
  document.body.appendChild(root);
  owner = new AbortController();
  renderPeopleHome(root, {
    signal: owner.signal,
    close: vi.fn(),
    api: {} as ApiClient,
    messageUser,
    ...extra,
  });
}

const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
  root.querySelector<T>(`[data-testid='${id}']`);
const rowIds = (): string[] =>
  [...root.querySelectorAll("[data-testid^='people-row-']")].map(
    (el) => el.getAttribute("data-testid") ?? "",
  );
const pick = (tab: string): void => byId<HTMLButtonElement>(`people-tab-${tab}`)!.click();

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  document.body.replaceChildren();
  useDeckDesktop();
  authStore.setState((prev) => ({
    ...prev,
    user: { role_ids: [], id: ME, username: "me", avatar: null, role: "member" },
  }));
  uiStore.setState((prev) => ({ ...prev, connectionStatus: "connected" as const }));
  setActiveTimeout(null);
  channelsStore.setState((prev) => ({
    ...prev,
    channels: new Map([[LOUNGE, makeChannel({ id: LOUNGE, name: "Gaming", type: "voice" })]]),
  }));
  seat(voiceUser(3, { muted: true }), voiceUser(4));
  setPeople(
    person(ME, "me", "online"),
    person(2, "amy", "idle"),
    person(3, "kai", "online", { activity: { name: "Valheim", startedAt: START - 95 * 60_000 } }),
    person(4, "sam", "dnd", { customStatus: "Working" }),
    person(5, "zed", "offline"),
  );
});

afterEach(() => {
  owner?.abort();
  for (const fn of [messageUser, callUser, joinRoom]) fn.mockReset();
  useClassic();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the roster's model", () => {
  it("groups by status, invisible with offline, each group keeping its order", () => {
    expect(groupOf("invisible")).toBe("offline");
    const rows = [{ status: "dnd" }, { status: "online" }, { status: "invisible" }] as const;
    expect([...rosterGroups(rows)].map(([g, list]) => [g, list.length])).toEqual([
      ["online", 1],
      ["idle", 0],
      ["dnd", 1],
      ["offline", 1],
    ]);
  });

  it("shows a game with its play time, else the custom status, else nothing", () => {
    const base = { status: "online", mobile: false, lineIcon: null } as const;
    const game = { ...base, line: "x", gameName: "Valheim", playingSince: START - 61 * 60_000 };
    expect(activityOf(game as unknown as RosterItem, START)?.text).toBe(
      "Playing Valheim · for 1 h 1 min",
    );
    const custom = { ...base, line: "Busy now", gameName: null, playingSince: null };
    expect(activityOf(custom as unknown as RosterItem, START)).toEqual({
      text: "Busy now",
      icon: null,
    });
    const plain = { ...custom, line: "Online" };
    expect(activityOf(plain as unknown as RosterItem, START)).toBeNull();
  });
});

describe("People roster in Command Deck on a desktop", () => {
  it("filters with counts, and you are not listed", () => {
    mount();
    expect(root.classList.contains("people-deck")).toBe(true);
    const count = (tab: string): string =>
      byId(`people-tab-${tab}`)!.querySelector(".pr-filter-count")!.textContent ?? "";
    expect(["online", "all", "voice", "playing"].map(count)).toEqual(["3", "4", "2", "1"]);
    // Grouped by status: online, then away, then do not disturb.
    expect(rowIds()).toEqual(["people-row-3", "people-row-2", "people-row-4"]);
    pick("all");
    expect(rowIds()).toContain("people-row-5");
    expect(rowIds()).not.toContain("people-row-1");
    pick("voice");
    expect(rowIds()).toEqual(["people-row-3", "people-row-4"]);
    pick("playing");
    expect(rowIds()).toEqual(["people-row-3"]);
    expect(byId("people-tab-playing")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("lists people under status groups with the column labels hidden from screen readers", () => {
    mount();
    expect(root.querySelector(".pr-head")!.getAttribute("aria-hidden")).toBe("true");
    expect(root.querySelector("#people-group-online")!.textContent).toBe("Online — 1");
    expect(root.querySelector("#people-group-idle")!.textContent).toBe("Away — 1");
    expect(byId("people-group-offline")!.hidden).toBe(true);
    const kai = byId("people-row-3")!;
    expect(kai.querySelector(".pr-room")!.textContent).toBe("Gamingmuted");
    expect(kai.querySelector(".pr-room .sr-only")!.textContent).toBe("muted");
    expect(byId("people-row-4")!.querySelector(".pr-activity")!.textContent).toBe("Working");
  });

  it("play time updates on the tick", () => {
    mount();
    const text = (): string => byId("people-row-3")!.querySelector(".pr-activity")!.textContent;
    expect(text()).toBe("Playing Valheim · for 1 h 35 min");
    const node = byId("people-row-3")!.querySelector(".pr-activity-text");
    vi.advanceTimersByTime(60_000);
    expect(text()).toBe("Playing Valheim · for 1 h 36 min");
    expect(byId("people-row-3")!.querySelector(".pr-activity-text")).toBe(node);
  });

  it("a presence update keeps focus and the row node", () => {
    mount({ callUser });
    const row = byId("people-row-4");
    byId<HTMLButtonElement>("people-call-4")!.focus();
    setPeople(
      person(ME, "me", "online"),
      person(2, "amy", "idle"),
      person(3, "kai", "online"),
      person(4, "sam", "online", { customStatus: "Back" }),
    );
    expect(byId("people-row-4")).toBe(row);
    expect(row!.closest("[data-testid='people-group-online']")).not.toBeNull();
    expect(document.activeElement?.getAttribute("data-testid")).toBe("people-call-4");
  });

  it("Join calls the join path for the room, and is hidden on null", () => {
    mount({ joinRoom });
    const join = byId<HTMLButtonElement>("people-join-3")!;
    expect(join.hidden).toBe(false);
    expect(join.getAttribute("aria-label")).toBe("Join Gaming");
    join.click();
    expect(joinRoom).toHaveBeenCalledWith(LOUNGE);
    expect(messageUser).not.toHaveBeenCalled();
    // You are in Gaming now: joinTarget returns null, so Join goes.
    voiceStore.setState((prev) => ({ ...prev, currentChannelId: LOUNGE }));
    flushAll();
    expect(join.hidden).toBe(true);
  });

  it("Join appears when the timeout ends", () => {
    setActiveTimeout(new Date(START + 30_000).toISOString());
    flushAll();
    mount({ joinRoom });
    const join = byId<HTMLButtonElement>("people-join-3")!;
    expect(join.hidden).toBe(true);
    // The safety store clears the timeout at its expiry; nothing else changes.
    vi.advanceTimersByTime(30_001);
    flushAll();
    expect(join.hidden).toBe(false);
  });

  it("Join follows the connection and the room's limit", () => {
    mount({ joinRoom });
    const join = byId<HTMLButtonElement>("people-join-3")!;
    uiStore.setState((prev) => ({ ...prev, connectionStatus: "reconnecting" as const }));
    flushAll();
    expect(join.hidden).toBe(true);
    uiStore.setState((prev) => ({ ...prev, connectionStatus: "connected" as const }));
    flushAll();
    expect(join.hidden).toBe(false);
    // Kai and Sam fill a limit of 2; a viewer who may moderate voice there passes it.
    const limit = (canModerateVoice: boolean): void => {
      channelsStore.setState((prev) => ({
        ...prev,
        channels: new Map([
          [
            LOUNGE,
            makeChannel({
              id: LOUNGE,
              name: "Gaming",
              type: "voice",
              voiceMaxUsers: 2,
              canModerateVoice,
            }),
          ],
        ]),
      }));
      flushAll();
    };
    limit(false);
    expect(join.hidden).toBe(true);
    limit(true);
    expect(join.hidden).toBe(false);
  });

  it("no callback, no button", () => {
    mount();
    expect(byId("people-join-3")!.hidden).toBe(true);
    expect(byId("people-call-3")!.hidden).toBe(true);
    expect(byId("people-message-3")!.hidden).toBe(false);
  });

  it("Call and Message call their callbacks; the row opens the DM", () => {
    mount({ callUser });
    byId<HTMLButtonElement>("people-call-2")!.click();
    expect(callUser).toHaveBeenCalledWith(2);
    expect(messageUser).not.toHaveBeenCalled();
    byId<HTMLButtonElement>("people-message-2")!.click();
    byId("people-row-2")!.querySelector<HTMLElement>(".pr-status")!.click();
    expect(messageUser.mock.calls).toEqual([[2], [2]]);
  });

  it('"/" focuses the search, but not while typing or with a modifier', () => {
    mount();
    const search = byId<HTMLInputElement>("people-search")!;
    expect(search.getAttribute("aria-keyshortcuts")).toBe("/");
    byId<HTMLButtonElement>("people-tab-all")!.focus();
    const press = (init: KeyboardEventInit, target: EventTarget = document.activeElement!) =>
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true, ...init }));
    press({ ctrlKey: true });
    expect(document.activeElement).not.toBe(search);
    press({ repeat: true });
    expect(document.activeElement).not.toBe(search);
    press({});
    expect(document.activeElement).toBe(search);
    const other = document.createElement("input");
    document.body.appendChild(other);
    other.focus();
    press({});
    expect(document.activeElement).toBe(other);
  });

  it("a phone flip ends the old roster and draws today's list", () => {
    mount();
    expect(byId("people-row-3")!.classList.contains("pr-row")).toBe(true);
    usePhone(true);
    window.dispatchEvent(new Event("resize"));
    expect(root.classList.contains("people-deck")).toBe(false);
    expect(root.querySelector(".pr-main")).toBeNull();
    expect(byId("people-count")).not.toBeNull();
    // The roster's tick and watches ended with it: nothing throws or redraws it.
    vi.advanceTimersByTime(60_000);
    setPeople(person(ME, "me", "online"), person(2, "amy", "online"));
    expect(root.querySelector(".pr-row")).toBeNull();
    expect(rowIds()).toEqual(["people-row-2"]);
    usePhone(false);
    window.dispatchEvent(new Event("resize"));
    expect(root.querySelector(".pr-main")).not.toBeNull();
  });
});

describe("what other layouts create", () => {
  it("Classic creates nothing new", () => {
    useClassic();
    mount({ callUser, joinRoom });
    expect(root.classList.contains("people-deck")).toBe(false);
    expect(root.querySelector(".pr-main, .pr-row, .pr-join, .pr-call, .kbd")).toBeNull();
    expect(["online", "all"].map((t) => byId(`people-tab-${t}`) !== null)).toEqual([true, true]);
    expect(byId("people-tab-voice")).toBeNull();
  });

  it("Deck phone shows nothing new", () => {
    usePhone(true);
    mount({ callUser, joinRoom });
    expect(root.classList.contains("people-deck")).toBe(false);
    expect(root.querySelector(".pr-main, .pr-row, .pr-join, .pr-call, .kbd")).toBeNull();
    expect(byId("people-tab-playing")).toBeNull();
  });
});
