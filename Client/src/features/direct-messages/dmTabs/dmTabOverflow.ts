/**
 * The tab row's "+N" button and its menu: the open chats whose tab did not fit.
 * The button sits right after the last visible tab, with a red dot while a
 * hidden chat has unread messages. The menu opens above it and lists each
 * hidden chat with its picture, name, last line and unread count; x closes a
 * tab, "Close these tabs" closes the hidden ones, and picking a chat swaps its
 * tab into the row (`promoteTab`) and opens it as a tab click does.
 *
 * The menu is built on open and destroyed on close. Arrow keys step through
 * its rows, Enter picks, Delete closes the
 * row's tab, Esc closes the menu with the focus back on the button, and a click
 * outside, Tab or any other focus move closes it. A change
 * to the hidden chats redraws the rows in place; with none left the menu and
 * the button go, and the focus goes to `focusFallback` when it was inside.
 */
import { Disposable } from "@lib/disposable";
import { appendChildren, createElement } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { createLogger } from "@lib/logger";
import { isChannelMuted } from "@lib/prefs/channelMutes";
import { isImeCommit } from "@lib/text/ime";
import { dmStore, type DmChannel } from "@stores/dm.store";
import { requestsText } from "../../../i18n/requests";
import type { TabMenu, TabMenuInput } from "./dmTabMenu";
import { closeTabs, promoteTab } from "./openTabs";

const log = createLogger("dm-tab-overflow");

/** The "+N" button's width, as deck.css draws it. */
export const MORE_WIDTH = 56;

const CELLS = "[role='menuitem']";

export interface TabOverflowInput {
  /** Opens the conversation as a tab click does, after its tab has been promoted. */
  readonly onSelect: (dm: DmChannel) => void;
  /** Where the focus goes when the control it was in is gone. */
  readonly focusFallback: () => HTMLElement | null;
}

export interface TabOverflow {
  readonly element: HTMLElement;
  /** Show the chats that did not fit, in tab order; none hides the button and the menu. */
  readonly update: (hidden: readonly DmChannel[]) => void;
  readonly destroy: () => void;
}

export function createTabOverflow(input: TabOverflowInput): TabOverflow {
  const owner = new Disposable();
  const element = createElement("div", {
    class: "deck-dm-more",
    hidden: "",
  });
  const button = createElement("button", {
    type: "button",
    class: "deck-dm-more-btn",
    "data-testid": "deck-dm-more",
    "aria-haspopup": "menu",
    "aria-expanded": "false",
  });
  const count = createElement("span", { class: "deck-dm-more-count" });
  const dot = createElement("span", {
    class: "deck-dm-more-dot",
    "aria-hidden": "true",
    hidden: "",
  });
  appendChildren(button, count, createIcon("chevron-up", 14), dot);
  element.appendChild(button);

  let hidden: readonly DmChannel[] = [];
  let menu: TabMenu | null = null;
  let scope: Disposable | null = null;
  /** The menu's chunk is loading: a second open waits for it. */
  let loading = false;
  /** An open asked for while loading; a dismissal before the chunk arrives cancels it. */
  let wanted = false;

  function pickChat(channelId: number): void {
    const dm = dmStore.getState().channels.find((c) => c.channelId === channelId);
    close(true);
    if (dm === undefined) return;
    promoteTab(channelId);
    input.onSelect(dm);
  }

  function onPointerDown(e: Event): void {
    if (e.target instanceof Node && !element.contains(e.target)) close(false);
  }

  function mountMenu(createTabMenu: (input: TabMenuInput) => TabMenu): void {
    if (!wanted || menu !== null || owner.signal.aborted || hidden.length === 0) return;
    wanted = false;
    scope = new Disposable();
    menu = createTabMenu({
      scope,
      anchor: button,
      pickChat,
      closeAll: () => closeTabs(hidden.map((dm) => dm.channelId)),
    });
    element.appendChild(menu.element);
    button.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", onPointerDown, {
      signal: scope.signal,
      capture: true,
    });
    menu.render(hidden);
    menu.focusFirst();
  }

  function open(): void {
    wanted = true;
    if (menu !== null || loading) return;
    loading = true;
    void import("./dmTabMenu").then(
      (mod) => {
        loading = false;
        mountMenu(mod.createTabMenu);
      },
      (err: unknown) => {
        loading = false;
        log.error("The chat tabs' menu failed to load", { error: String(err) });
      },
    );
  }

  function close(restoreFocus: boolean): void {
    wanted = false;
    scope?.destroy();
    scope = null;
    if (menu === null) return;
    menu.element.remove();
    menu = null;
    button.setAttribute("aria-expanded", "false");
    if (restoreFocus && !element.hidden) button.focus();
  }

  button.addEventListener("click", () => (menu === null ? open() : close(true)), {
    signal: owner.signal,
  });
  element.addEventListener(
    "keydown",
    (e) => {
      if (isImeCommit(e)) return;
      if (e.key === "ArrowUp" && e.target === button && menu === null) {
        e.preventDefault();
        open();
      } else if (e.key === "Escape" && (menu !== null || wanted)) {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      } else if (e.key === "Tab" && menu !== null && e.target !== button) {
        // The focus moves to the button first, so the Tab steps on from there, never to body.
        close(true);
      }
    },
    { signal: owner.signal },
  );
  // Shift+Tab from the button, or any focus move out of the control, ends the menu.
  element.addEventListener(
    "focusout",
    (e) => {
      const outside = !(e.relatedTarget instanceof Node && element.contains(e.relatedTarget));
      if (wanted && outside) wanted = false;
      else if (menu !== null && e.relatedTarget instanceof Node && outside) close(false);
    },
    { signal: owner.signal },
  );

  const cellList = (): Element[] => Array.from(element.querySelectorAll(CELLS));

  /** Where the focus was in the control, as the index of its row (-1: the button; -2: outside). */
  function focusedRow(): number {
    const active = document.activeElement;
    return element.contains(active) ? cellList().indexOf(active as Element) : -2;
  }

  /** A removed row or button took the focus with it: the nearest row, the button, or the fallback. */
  function reclaimFocus(was: number): void {
    if (was === -2 || element.contains(document.activeElement)) return;
    const cells = cellList();
    const target =
      cells[Math.min(Math.max(was, 0), cells.length - 1)] ??
      (element.hidden ? input.focusFallback() : button);
    (target as HTMLElement | null)?.focus();
  }

  function update(next: readonly DmChannel[]): void {
    const was = focusedRow();
    hidden = next;
    element.hidden = next.length === 0;
    if (next.length === 0) close(false);
    else menu?.render(next);
    count.textContent = `+${next.length}`;
    // A mention, or unread messages that are not muted, lights the dot.
    const unread = next.some(
      (dm) => dm.mentionCount > 0 || (dm.unreadCount > 0 && !isChannelMuted(dm.channelId)),
    );
    dot.hidden = !unread;
    const label = unread ? "dm.moreLabelUnread" : "dm.moreLabel";
    button.setAttribute("aria-label", requestsText(label, { count: next.length }));
    reclaimFocus(was);
  }

  return {
    element,
    update,
    destroy: () => {
      close(false);
      owner.destroy();
      element.remove();
    },
  };
}
