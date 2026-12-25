/**
 * The "+N" menu's body: the panel, its rows and their keyboard. It loads on
 * the first open (dmTabOverflow.ts), so the tab row's own chunk keeps only the
 * button and its dot.
 */
import type { Disposable } from "@lib/disposable";
import { appendChildren, createElement } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { reconcileModels } from "@lib/net/reconcile";
import { isImeCommit } from "@lib/text/ime";
import { enableRovingNavigation, setRovingTabindex } from "@lib/ui/a11y";
import { placePopover } from "@lib/ui/deckPlacement";
import { channelsStore } from "@stores/channels.store";
import type { DmChannel } from "@stores/dm.store";
import { requestsText } from "../../../i18n/requests";
import { buildAvatar } from "../dmAvatars";
import {
  buildCountBadge,
  convoOfModel,
  createRowOwners,
  dmFolderRowModel,
  type DmFolderRowModel,
} from "../sidebarDmRow";
import { closeTab } from "./openTabs";

const CELLS = "[role='menuitem']";

export interface TabMenuInput {
  /** Ends with the menu: its listeners and row owners go with it. */
  readonly scope: Disposable;
  /** The "+N" button the menu sits above. */
  readonly anchor: HTMLElement;
  readonly pickChat: (channelId: number) => void;
  readonly closeAll: () => void;
}

export interface TabMenu {
  readonly element: HTMLElement;
  /** Draw the hidden chats in place. */
  readonly render: (hidden: readonly DmChannel[]) => void;
  readonly focusFirst: () => void;
}

function buildRow(
  model: DmFolderRowModel,
  signal: AbortSignal,
  pickChat: (channelId: number) => void,
): HTMLElement {
  const row = createElement("div", { class: "deck-dm-more-row", role: "none" });
  row.dataset.channelId = String(model.channelId);
  const pick = createElement("button", {
    type: "button",
    class: "deck-dm-more-pick",
    role: "menuitem",
    tabindex: "-1",
    "data-testid": "deck-dm-more-pick",
    // i18n-exempt: a key name for assistive tech, not shown text
    "aria-keyshortcuts": "Delete Backspace",
  });
  const body = createElement("span", { class: "deck-dm-more-body" });
  appendChildren(
    body,
    createElement("span", { class: "deck-dm-more-name" }, model.name),
    createElement("span", { class: "deck-dm-more-line" }, model.preview),
  );
  appendChildren(pick, buildAvatar(convoOfModel(model)), body);
  const badge = buildCountBadge(model);
  if (badge !== null) pick.appendChild(badge);
  const close = createElement("button", {
    type: "button",
    class: "deck-dm-more-close",
    tabindex: "-1",
    // A pointer shortcut: the keyboard closes the row with Delete, so this stays out of the menu's ARIA.
    "aria-hidden": "true",
  });
  close.appendChild(createIcon("x", 14));
  appendChildren(row, pick, close);
  pick.addEventListener("click", () => pickChat(model.channelId), { signal });
  pick.addEventListener(
    "keydown",
    (e) => {
      if (isImeCommit(e) || (e.key !== "Delete" && e.key !== "Backspace")) return;
      e.preventDefault();
      closeTab(model.channelId);
    },
    { signal },
  );
  close.addEventListener("click", () => closeTab(model.channelId), { signal });
  return row;
}

export function createTabMenu(input: TabMenuInput): TabMenu {
  const { scope } = input;
  const { signal } = scope;
  const rows = createRowOwners<DmFolderRowModel>((model, rowSignal) =>
    buildRow(model, rowSignal, input.pickChat),
  );
  scope.addCleanup(rows.destroyAll);
  const panel = createElement("div", { class: "deck-dm-more-menu" });
  const title = createElement("div", { class: "deck-dm-more-title", id: "deck-dm-more-title" });
  const items = createElement("div", {
    class: "deck-dm-more-list",
    role: "menu",
    "aria-labelledby": "deck-dm-more-title",
    "data-testid": "deck-dm-more-menu",
  });
  const list = createElement("div", { class: "deck-dm-more-rows", role: "none" });
  const all = createElement(
    "button",
    { type: "button", class: "deck-dm-more-all", role: "menuitem", tabindex: "-1" },
    requestsText("dm.moreCloseAll"),
  );
  all.addEventListener("click", input.closeAll, { signal });
  appendChildren(
    items,
    list,
    createElement("div", { class: "deck-dm-more-rule", role: "separator" }),
    all,
  );
  appendChildren(panel, title, items);
  enableRovingNavigation(items, CELLS, signal, "vertical");

  function place(): void {
    const spot = placePopover(input.anchor.getBoundingClientRect(), panel.offsetWidth, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    panel.style.left = `${spot.left}px`;
    panel.style.bottom = `${spot.bottom}px`;
    panel.style.maxHeight = `${spot.maxHeight}px`;
  }

  window.addEventListener("resize", place, { signal });

  return {
    element: panel,
    render: (hidden) => {
      title.textContent = requestsText("dm.moreTitle", { count: hidden.length });
      const activeId = channelsStore.getState().activeChannelId;
      reconcileModels<DmChannel, DmFolderRowModel>(list, hidden, {
        key: (dm) => String(dm.channelId),
        model: (dm) => dmFolderRowModel(dm, activeId),
        create: rows.create,
        dispose: rows.dispose,
      });
      setRovingTabindex(panel, CELLS);
      place();
    },
    focusFirst: () => panel.querySelector<HTMLElement>(CELLS)?.focus(),
  };
}
