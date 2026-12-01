/**
 * The Deck call view's parts on tiles: "..." on every tile with a menu, CAM
 * on camera tiles, and, while the stage is laid out, the stage tile's Pop out
 * word. Each part is made once per tile with its own listeners, drawing writes
 * only what changed, and the parts leave with the Deck chrome.
 */
import { Disposable } from "@lib/disposable";
import { createElement } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { callDeckText } from "../../../i18n/callDeck";
import { voiceText } from "../../../i18n/voice";
import type { CellEntry } from "./gridShared";
import type { GridState } from "./gridState";

const LABEL_CLASS = "deck-btn-label";
const CAM_CLASS = "deck-tile-cam";
const MENU = "[data-tile-control='menu']";

/** The focused tile while the stage is laid out; in the fallback, none. */
export function stageEntry(st: GridState): CellEntry | null {
  if (st.focusedTileId === null || st.root?.classList.contains("video-grid--stage") !== true) {
    return null;
  }
  return st.cells.get(st.focusedTileId) ?? null;
}

/** Name the tile's "..." after its person, as `applyNames` does on a rename. */
export function labelMoreButton(entry: CellEntry): void {
  const more = entry.el.querySelector(MENU);
  if (more === null) return;
  const label = callDeckText("tile.more", { name: entry.name });
  if (more.getAttribute("aria-label") === label) return;
  more.setAttribute("aria-label", label);
  more.setAttribute("title", label);
}

/** "...": opens the tile's own menu at its bottom-left, focused first so the
 *  menu gives keyboard focus back to it. One owner per entry at a time. */
function buildMoreButton(entry: CellEntry, open: NonNullable<CellEntry["openMenu"]>) {
  entry.moreOwner?.destroy();
  const owner = new Disposable();
  const more = createElement("button", {
    type: "button",
    class: "video-tile-btn",
    "data-tile-control": "menu",
    "aria-haspopup": "menu",
    "aria-expanded": "false",
  });
  more.appendChild(createIcon("ellipsis", 16));
  more.addEventListener(
    "click",
    (e) => {
      e.stopPropagation();
      more.focus();
      const at = more.getBoundingClientRect();
      open(at.left, at.bottom, more);
    },
    { signal: owner.signal },
  );
  entry.moreOwner = owner;
  if (entry.moreCleanup !== true) {
    entry.moreCleanup = true;
    entry.listeners.addCleanup(() => {
      entry.moreOwner?.destroy();
      delete entry.moreOwner;
    });
  }
  return more;
}

/** Take "..." off the tile. Its owner also bounds a menu it opened, so an open
 *  menu closes with it and keyboard focus stays in the grid. */
function dropMore(entry: CellEntry, more: Element | null): void {
  // Off the page first, so the closing menu sees its opener gone.
  more?.remove();
  entry.moreOwner?.destroy();
  delete entry.moreOwner;
}

/** "..." and CAM on one tile, present exactly when `on`. */
function syncParts(entry: CellEntry, on: boolean): void {
  const more = entry.el.querySelector(MENU);
  const open = entry.openMenu;
  if (!on || open === undefined) dropMore(entry, more);
  else if (more === null) {
    entry.el.querySelector(".video-tile-nav")?.appendChild(buildMoreButton(entry, open));
    labelMoreButton(entry);
  }
  const cam = entry.el.querySelector(`.${CAM_CLASS}`);
  if (!on || entry.config?.isScreenshare !== false) cam?.remove();
  else if (cam === null) {
    entry.el.appendChild(
      createElement("span", { class: CAM_CLASS, "aria-hidden": "true" }, callDeckText("tile.cam")),
    );
  }
}

/** Draw every tile's parts: "..." and CAM while `on` (the Deck chrome is
 *  up), and Pop out's word on the stage tile only. */
export function syncDeckTileParts(st: GridState, stage = stageEntry(st), on = true): void {
  for (const entry of st.cells.values()) {
    syncParts(entry, on);
    const pip = entry.el.querySelector("[data-tile-control='pip']");
    const label = pip?.querySelector(`.${LABEL_CLASS}`) ?? null;
    if (entry !== stage) label?.remove();
    else if (pip != null && label === null) {
      pip.appendChild(createElement("span", { class: LABEL_CLASS }, voiceText("tile.popOut")));
    }
  }
}
