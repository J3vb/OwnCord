/**
 * The call view's Command Deck chrome: one owner, `st.deckChrome`, whose
 * presence is the only record that the chrome is up, and the rebuild that
 * follows the switch when it flips.
 */
import { Disposable } from "@lib/disposable";
import { deckCallOn } from "./deckCallFlag";
import type { GridState, GridApi } from "./gridState";

/** Put the Deck chrome up. A repeat call while it is up does nothing. */
export function buildDeckChrome(st: GridState): void {
  if (st.root === null || st.deckChrome !== null) return;
  st.deckChrome = new Disposable();
  st.root.classList.add("video-grid--deck");
}

/** Take the Deck chrome down: its classes, and everything its owner holds. */
export function dropDeckChrome(st: GridState): void {
  st.root?.classList.remove("video-grid--deck", "video-grid--stage");
  st.deckChrome?.destroy();
  st.deckChrome = null;
}

const CONTROL_ATTRS = ["data-grid-control", "data-call-control"] as const;

/** A selector for the strip or dock control that has keyboard focus, to find
 *  it again after a rebuild: "" (the root) when focus was on a tile's menu,
 *  which the rebuild takes too, and null when focus is elsewhere. */
function chromeFocus(st: GridState, active: Element | null): string | null {
  if (st.root === null || active === null) return null;
  if (active.closest(".video-tile-menu") !== null) return "";
  if (!st.root.contains(active)) return null;
  if (active.matches("[data-tile-control='menu']")) return "";
  for (const attr of CONTROL_ATTRS) {
    const value = active.getAttribute(attr);
    if (value !== null) return `[${attr}='${value}']`;
  }
  const radio = active.getAttribute("role") === "radio" ? active.getAttribute("value") : null;
  return radio === null ? null : `[role='radio'][value='${radio}']`;
}

function restoreChromeFocus(st: GridState, saved: string | null): void {
  if (saved === null || st.root === null) return;
  const target = saved === "" ? null : st.root.querySelector<HTMLElement>(saved);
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
  }

  return { recheckDeckGate, rebuildCallChrome, redrawDeckChrome };
}
