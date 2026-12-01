/**
 * The call view's Command Deck chrome: one owner, `st.deckChrome`, whose
 * presence is the only record that the chrome is up, and the rebuild that
 * follows the switch when it flips.
 */
import { Disposable } from "@lib/disposable";
import { deckCallOn } from "./deckCallFlag";
import { drawCallStrip } from "./callStrip";
import { stageEntry, syncDeckTileParts } from "./deckTiles";
import { drawPlate, watchPlate } from "./stagePlate";
import type { GridState, GridApi } from "./gridState";

/** Put the Deck chrome up when the switch is on, before the call view's bars
 *  are built: bars already up keep their kind until a rebuild. */
export function buildDeckChrome(st: GridState): void {
  if (st.root === null || st.deckChrome !== null) return;
  if (st.viewBar !== null || st.callBar !== null || !deckCallOn()) return;
  st.deckChrome = new Disposable();
  st.root.classList.add("video-grid--deck");
  watchPlate(st, st.deckChrome);
}

/** Take the Deck chrome down: its classes, and everything its owner holds. */
export function dropDeckChrome(st: GridState): void {
  if (st.deckChrome === null) return;
  st.root?.classList.remove("video-grid--deck", "video-grid--stage");
  st.deckChrome.destroy();
  st.deckChrome = null;
}

const CONTROL_ATTRS = ["data-grid-control", "data-call-control"] as const;

/** A tile menu of this grid: inside it (a full-screen tile's) or in the
 *  document its menus open in. */
function ownTileMenu(root: HTMLElement, active: Element): boolean {
  const menu = active.closest(".video-tile-menu");
  return menu !== null && (root.contains(menu) || menu.ownerDocument === root.ownerDocument);
}

/** The control's own attribute, as a selector for its rebuilt twin. */
function controlSelector(active: Element): string | null {
  for (const attr of CONTROL_ATTRS) {
    const value = active.getAttribute(attr);
    if (value !== null) return `[${attr}='${value}']`;
  }
  const radio = active.getAttribute("role") === "radio" ? active.getAttribute("value") : null;
  return radio === null ? null : `[role='radio'][value='${radio}']`;
}

/** A selector for the strip or dock control that has keyboard focus, to find
 *  it again after a rebuild: the View button while its menu is open, "" (the
 *  root) for a tile's menu or an unnamed bar control, which the rebuild takes
 *  too, and null when focus is elsewhere. */
function chromeFocus(st: GridState, active: Element | null): string | null {
  const root = st.root;
  if (root === null || active === null) return null;
  if (st.viewBtn?.getAttribute("aria-expanded") === "true") return "[data-grid-control='views']";
  if (ownTileMenu(root, active)) return "";
  if (!root.contains(active)) return null;
  if (active.matches("[data-tile-control='menu']")) return "";
  const inBar = [st.viewBar, st.callBar].some((bar) => bar?.contains(active) === true);
  return controlSelector(active) ?? (inBar ? "" : null);
}

/** The rebuilt control, looked for in the bars first: a full-screen tile's
 *  bar, earlier in the grid, reuses the dock's control names. */
function restoreChromeFocus(st: GridState, saved: string | null): void {
  if (saved === null || st.root === null) return;
  const scopes = [st.callBar, st.viewBar, st.root];
  const target =
    saved === ""
      ? null
      : scopes
          .map((scope) => scope?.querySelector<HTMLElement>(saved) ?? null)
          .find((el) => el !== null);
  (target ?? st.root).focus();
}

export function createDeckCallGate(st: GridState, api: GridApi) {
  /** Build the call view's bars again in the kind the switch names now. The
   *  call view stays on, so a popped-out call stays popped out. */
  function rebuildCallChrome(): void {
    const saved = chromeFocus(st, api.doc().activeElement);
    api.dropCallChrome();
    dropDeckChrome(st);
    api.setCallView(true);
    restoreChromeFocus(st, saved);
  }

  /** Rebuild when the switch no longer matches the chrome that is up. */
  function recheckDeckGate(): void {
    if (!st.callView || deckCallOn() === (st.deckChrome !== null)) return;
    rebuildCallChrome();
  }

  /** Draw the Deck chrome's parts again, writing only what changed. */
  function redrawDeckChrome(): void {
    if (st.deckChrome === null) return;
    if (st.viewBar !== null) drawCallStrip(st, st.viewBar);
    const stage = stageEntry(st);
    drawPlate(st, stage);
    syncDeckTileParts(st, stage);
  }

  return { recheckDeckGate, rebuildCallChrome, redrawDeckChrome };
}
