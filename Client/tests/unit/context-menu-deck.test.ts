// The right-click menus in Command Deck on a desktop: a header naming the
// target, the message menu's keys, its Moderate label and checked quick
// reactions, and the frame on the target row. Classic and a Deck phone create
// none of it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useClassic, useDeckDesktop } from "../helpers/layoutMatrix";
import { usePhone } from "../helpers/phoneMedia";
import {
  ME,
  makeMessage,
  makeOpts,
  resetGateStores,
  seedMessages,
  setChannel,
  signInAs,
} from "../helpers/message-actions-fixtures";
import { makeChannel } from "../helpers/channelFactory";
import { resetMembersState } from "../helpers/storeResets";
import {
  closeMessageMenu,
  openMessageMenu,
} from "../../src/features/messaging/message-list/messageMenu";
import { createMemberContextMenu } from "../../src/features/moderation/AdminActions";
import { attachChannelContextMenu } from "../../src/features/channels/sidebar/contextMenu";
import { applyReadyCapabilities, resetServerCapabilities } from "@lib/net/serverCapabilities";
import { saveTimeFormat } from "@lib/text/timeFormat";
import { showContextMenu } from "@lib/ui/contextMenu";
import { membersStore, type Member } from "@stores/members.store";
import type { Channel } from "@stores/channels.store";
import type { Message } from "@stores/messages.store";
import { setConnectionStatus } from "@stores/ui.store";

type Msg = Message;

/** 10:41 local time, so the header reads "10:41" in 24-hour mode. */
const AT_1041 = new Date(2026, 10, 28, 10, 41).toISOString();
const sam = (over: Partial<Msg> = {}): Msg =>
  makeMessage({ user: { id: 11, username: "sam", avatar: null }, timestamp: AT_1041, ...over });
const mine = (over: Partial<Msg> = {}): Msg =>
  sam({ user: { id: ME, username: "me", avatar: null }, ...over });

const DECK_PARTS = ".deck-menu, .deck-menu-head, .deck-menu-heading, .kbd, [aria-keyshortcuts]";
const menu = (): HTMLElement | null => document.querySelector<HTMLElement>(".context-menu");
const row = (testId: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>(".context-menu [data-testid]")].find(
    (el) => el.dataset["testid"] === testId,
  )!;
const keysOf = (): string[] =>
  [...document.querySelectorAll<HTMLElement>("[aria-keyshortcuts]")].map((el) =>
    el.getAttribute("aria-keyshortcuts")!,
  );

let listAc: AbortController;
let targetRow: HTMLElement;
const reply = vi.fn();
const forward = vi.fn();

/** Open the message menu for `msg`, with its row on the page. */
function openFor(msg: Msg, extra: Partial<Parameters<typeof openMessageMenu>[0]> = {}): void {
  seedMessages([msg]);
  targetRow.dataset["testid"] = `message-${msg.id}`;
  openMessageMenu({
    msg,
    opts: makeOpts({
      onReplyClick: reply,
      onForwardClick: forward,
      onReportClick: vi.fn(),
      onCreateThreadClick: vi.fn(),
      channelType: "text",
    }),
    x: 5,
    y: 5,
    target: null,
    signal: listAc.signal,
    markUnread: vi.fn(),
    ...extra,
  });
}

function key(k: string, init: KeyboardEventInit = {}, target?: HTMLElement): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  const active = document.activeElement;
  const inMenu = active instanceof HTMLElement && menu()?.contains(active) === true;
  (target ?? (inMenu ? active : menu()!)).dispatchEvent(e);
  return e;
}

const member = (over: Partial<Member> = {}): Member => ({
  id: 7,
  username: "alice",
  displayName: "Alice",
  role: "member",
  avatar: null,
  status: "online",
  ...over,
});

let memberMenu: { destroy(): void } | null = null;

function openMember(): void {
  memberMenu = createMemberContextMenu({
    x: 5,
    y: 5,
    userId: 7,
    username: "alice",
    currentRole: "member",
    availableRoles: [],
    showAdminActions: false,
    isBlocked: false,
    onToggleBlock: vi.fn(),
    onKick: vi.fn(),
    onBan: vi.fn(),
    onChangeRole: vi.fn(),
  });
}

function openChannel(channel: Channel): void {
  const el = document.createElement("div");
  document.body.appendChild(el);
  attachChannelContextMenu(el, channel, listAc.signal, listAc.signal);
  el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 4, clientY: 4 }));
}

beforeEach(() => {
  resetGateStores();
  signInAs("moderator");
  setChannel();
  resetMembersState();
  applyReadyCapabilities({ threads: true, read_pointer: true });
  saveTimeFormat("24h");
  listAc = new AbortController();
  targetRow = document.createElement("div");
  targetRow.className = "message";
  document.body.appendChild(targetRow);
  reply.mockClear();
  forward.mockClear();
});

afterEach(() => {
  closeMessageMenu();
  memberMenu?.destroy();
  memberMenu = null;
  listAc.abort();
  document.querySelectorAll(".context-menu").forEach((el) => el.remove());
  document.body.replaceChildren();
  resetServerCapabilities();
  resetGateStores();
  useClassic();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("Classic and a Deck phone create nothing new", () => {
  it("Classic: no header, keys, label or frame; today's name", () => {
    useClassic();
    openFor(sam());
    expect(menu()?.getAttribute("aria-label")).toBe("Message actions");
    expect(document.querySelectorAll(DECK_PARTS)).toHaveLength(0);
    expect(targetRow.classList.contains("menu-target")).toBe(false);
    expect(row("msg-menu-quick-\u{1F44D}").getAttribute("role")).toBe("menuitem");
    closeMessageMenu();
    openMember();
    openChannel(makeChannel());
    expect(document.querySelectorAll(DECK_PARTS)).toHaveLength(0);
  });

  it("Deck phone: the message sheet and the member menu have no Deck parts", () => {
    useDeckDesktop();
    usePhone();
    openFor(sam());
    expect(document.querySelector('[data-testid="message-sheet"]')).not.toBeNull();
    expect(document.querySelectorAll(DECK_PARTS)).toHaveLength(0);
    expect(targetRow.classList.contains("menu-target")).toBe(false);
    closeMessageMenu();
    openMember();
    expect(document.querySelectorAll(DECK_PARTS)).toHaveLength(0);
  });
});

describe("the Deck message menu", () => {
  beforeEach(() => useDeckDesktop());

  it("names the message in an aria-hidden header and in the menu's name", () => {
    openFor(sam());
    const head = menu()!.querySelector<HTMLElement>(".deck-menu-head")!;
    expect(head.getAttribute("aria-hidden")).toBe("true");
    expect(head.textContent).toBe("Messagesam · 10:41 · #general");
    expect(menu()!.getAttribute("aria-label")).toBe("Message by sam, 10:41, #general");
    expect(menu()!.classList.contains("deck-menu")).toBe(true);
  });

  it("a voice room is named as it is; a DM has no channel part", () => {
    setChannel({ type: "voice", name: "Lounge" });
    openFor(sam());
    expect(menu()!.getAttribute("aria-label")).toBe("Message by sam, 10:41, Lounge");
    closeMessageMenu();
    setChannel({ type: "dm", name: "dm-1" });
    openFor(sam());
    expect(menu()!.getAttribute("aria-label")).toBe("Message by sam, 10:41");
    expect(menu()!.querySelector(".deck-menu-target")!.textContent).toBe("sam · 10:41");
  });

  it("an imported author is named as the row draws it", () => {
    const importedAuthor = { name: "bob" } as unknown as Msg["importedAuthor"];
    openFor(sam({ importedAuthor }));
    expect(menu()!.getAttribute("aria-label")).toBe("Message by bob, 10:41, #general");
  });

  it("R runs Reply and closes the menu", () => {
    openFor(sam());
    const e = key("r");
    expect(e.defaultPrevented).toBe(true);
    expect(reply).toHaveBeenCalledWith(1);
    expect(menu()).toBeNull();
  });

  it("Shift+F runs Forward: Shift is not a blocking modifier", () => {
    openFor(sam());
    key("F", { shiftKey: true });
    expect(forward).toHaveBeenCalledWith(1);
  });

  it("a key with no row runs nothing: no Forward without its callback", () => {
    openFor(sam(), { opts: makeOpts({ onReplyClick: reply, channelType: "text" }) });
    expect(key("q").defaultPrevented).toBe(false);
    expect(key("F").defaultPrevented).toBe(false);
    expect(menu()).not.toBeNull();
  });

  it("a locked row runs nothing: Forward while the connection is down", () => {
    setConnectionStatus("reconnecting");
    openFor(sam());
    expect(row("msg-menu-forward").getAttribute("aria-disabled")).toBe("true");
    expect(key("f").defaultPrevented).toBe(false);
    expect(forward).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
  });

  it("shortcuts are unique in every message menu variant", () => {
    const variants: Array<[Msg, "member" | "moderator"]> = [
      [sam(), "moderator"],
      [sam(), "member"],
      [mine(), "moderator"],
      [mine({ pinned: true }), "moderator"],
    ];
    for (const [msg, role] of variants) {
      signInAs(role);
      openFor(msg);
      const keys = keysOf();
      expect(keys.length).toBeGreaterThan(0);
      expect(new Set(keys).size).toBe(keys.length);
      closeMessageMenu();
    }
  });

  it("names each key on its row, with a chip", () => {
    openFor(sam());
    expect(keysOf()).toEqual(["R", "F", "T", "P", "U", "Delete"]);
    const del = row("msg-menu-delete");
    expect(del.querySelector(".kbd")!.textContent).toBe("Del");
    expect(del.querySelector(".kbd")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("every quick reaction is a menuitemcheckbox; yours is checked", () => {
    openFor(sam({ reactions: [{ emoji: "\u{1F44D}", count: 2, me: true }] }));
    const quick = [...document.querySelectorAll<HTMLElement>(".context-menu-group > *")];
    expect(quick.length).toBe(3);
    expect(quick.map((el) => el.getAttribute("role"))).toEqual(Array(3).fill("menuitemcheckbox"));
    expect(quick.map((el) => el.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
  });

  it("Moderate labels the first of Delete and Report, once, and describes it", () => {
    openFor(sam());
    const headings = menu()!.querySelectorAll<HTMLElement>(".deck-menu-heading");
    expect(headings).toHaveLength(1);
    expect(headings[0]!.getAttribute("aria-hidden")).toBe("true");
    expect(headings[0]!.getAttribute("role")).toBeNull();
    expect(headings[0]!.nextElementSibling).toBe(row("msg-menu-delete"));
    expect(row("msg-menu-delete").getAttribute("aria-describedby")).toBe(headings[0]!.id);
    expect(row("msg-menu-report").hasAttribute("aria-describedby")).toBe(false);
  });

  it("Down from Report goes to the next item, Right does nothing", () => {
    applyReadyCapabilities({ threads: true });
    openFor(sam(), { markUnread: undefined });
    row("msg-menu-report").focus();
    key("ArrowRight");
    expect(document.activeElement).toBe(row("msg-menu-report"));
    row("msg-menu-delete").focus();
    key("ArrowDown");
    expect(document.activeElement).toBe(row("msg-menu-report"));
  });
});

describe("the target frame comes off exactly once, by every close path", () => {
  beforeEach(() => useDeckDesktop());

  function framedThen(close: () => void): void {
    const remove = vi.spyOn(DOMTokenList.prototype, "remove");
    openFor(sam());
    expect(targetRow.classList.contains("menu-target")).toBe(true);
    close();
    expect(targetRow.classList.contains("menu-target")).toBe(false);
    expect(remove.mock.calls.filter(([c]) => c === "menu-target")).toHaveLength(1);
    expect(menu()).toBeNull();
  }

  it("Escape", () => framedThen(() => key("Escape")));
  it("an outside click", async () => {
    vi.useFakeTimers();
    framedThen(() => {
      vi.runAllTimers();
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    vi.useRealTimers();
  });
  it("an item", () => framedThen(() => row("msg-menu-reply").click()));
  it("a new menu", () =>
    framedThen(() => {
      showContextMenu({ x: 0, y: 0, items: [], signal: listAc.signal });
      document.querySelectorAll(".context-menu").forEach((el) => el.remove());
    }));
  it("the list destroyed", () => framedThen(() => listAc.abort()));
  it("a phone flip", () =>
    framedThen(() => {
      usePhone();
      window.dispatchEvent(new Event("resize"));
    }));
});

describe("a shortcut runs nothing", () => {
  beforeEach(() => useDeckDesktop());

  it.each([
    ["with Ctrl", { ctrlKey: true }],
    ["with Alt", { altKey: true }],
    ["with Meta", { metaKey: true }],
    ["held", { repeat: true }],
    ["during IME", { isComposing: true }],
  ])("%s", (_name, init) => {
    openFor(sam());
    expect(key("r", init).defaultPrevented).toBe(false);
    expect(reply).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
  });

  it("typed into a text field in the menu", () => {
    openFor(sam());
    const field = document.createElement("input");
    menu()!.appendChild(field);
    expect(key("r", {}, field).defaultPrevented).toBe(false);
    expect(reply).not.toHaveBeenCalled();
  });
});

describe("the Deck member and channel menus", () => {
  beforeEach(() => useDeckDesktop());

  it("the member menu is named 'Member Alice' and has no keys", () => {
    membersStore.setState((prev) => ({ ...prev, members: new Map([[7, member()]]) }));
    openMember();
    expect(menu()!.getAttribute("aria-label")).toBe("Member Alice");
    expect(menu()!.querySelector(".deck-menu-head")!.textContent).toBe("MemberAlice");
    expect(keysOf()).toEqual([]);
  });

  it("a member who left the list is named by the username", () => {
    openMember();
    expect(menu()!.getAttribute("aria-label")).toBe("Member alice");
  });

  it("the channel menu is named 'Channel #general', or the voice room's name", () => {
    openChannel(makeChannel());
    expect(menu()!.getAttribute("aria-label")).toBe("Channel #general");
    menu()!.remove();
    openChannel(makeChannel({ id: 2, type: "voice", name: "Lounge" }));
    expect(menu()!.getAttribute("aria-label")).toBe("Channel Lounge");
  });

  it("the channel menu names the channel as the store has it after a rename", () => {
    setChannel({ name: "renamed" });
    openChannel(makeChannel());
    expect(menu()!.getAttribute("aria-label")).toBe("Channel #renamed");
  });
});
