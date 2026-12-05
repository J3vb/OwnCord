/**
 * The Command Deck search dropdown (Deck on a desktop only): the head under
 * the field (scope, filter chips, sort) and the placement under the search
 * box it opened from. SearchOverlay creates it at mount and keeps its own
 * open, close and combobox logic; this module adds the Deck parts and their
 * listeners, which go with the overlay's signal.
 */
import { createElement } from "@lib/dom";
import { onPhoneLayoutChange } from "@lib/ui/bottomSheet";
import { EDGE, placeBelow } from "@lib/ui/deckPlacement";
import { isDeckDesktop } from "@lib/ui/deckMode";
import type { SearchResultItem } from "@lib/types";
import { messagingText } from "../../i18n/messaging";
import { paintGroups, regroup } from "./searchGroups";

export type SearchSort = "recent" | "relevance";

/** Query words the chips add; the server parses them (they are not UI text). */
const TOKENS = ["from:", "in:", "has:", "before:"] as const;
/** How many results the server returns for one query when it sorts by best match. */
const BEST_PAGE_SIZE = 50;
const SORTS: readonly SearchSort[] = ["recent", "relevance"];
/** The dropdown is at least this wide under a narrow box, window allowing. */
const MIN_WIDTH = 640;
/** The top-bar button and the chat header box, the two search boxes. */
const BOXES = ".deck-search, [data-testid='search-input']";

export interface SearchDeck {
  /** onSearch's fifth argument: the chosen sort. */
  sortArgs(): [SearchSort];
  /** The note under the results when Best stops at one page (it has no next page); "" otherwise. */
  pageNote(count: number, nextBefore: number | null): string;
  readonly regroup: typeof regroup;
  /** Paint the rows (in grouped order) under their channel groups. */
  paint(list: HTMLElement, results: readonly SearchResultItem[], rows: HTMLElement[]): void;
  /** Back to the box it opened from, if that is still in the page. */
  restoreFocus(): void;
}

function laidOut(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/**
 * The box the dropdown hangs from: the focused search box, else the chat
 * header box, else the top-bar button, whichever is laid out; null opens it
 * centred.
 */
export function findSearchAnchor(): HTMLElement | null {
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && focused.matches(BOXES)) return focused;
  const header = document.querySelector("[data-testid='search-input']");
  if (laidOut(header)) return header;
  const top = document.querySelector(".deck-search");
  return laidOut(top) ? top : null;
}

function createChips(input: HTMLInputElement): HTMLButtonElement[] {
  return TOKENS.map((token) => {
    const chip = createElement(
      "button",
      {
        type: "button",
        class: "search-deck-chip",
        "aria-label": messagingText("search.chip", { token }),
      },
      token,
    );
    chip.addEventListener("click", () => {
      const v = input.value;
      input.value = v === "" || v.endsWith(" ") ? v + token : `${v} ${token}`;
      input.focus();
      // Search the new query as typing would; the old rows must not stay.
      input.dispatchEvent(new Event("input"));
    });
    return chip;
  });
}

/** Newest / Best as one radio group: all four arrows move the choice. */
function createSort(onChange: () => void): { el: HTMLElement; value: () => SearchSort } {
  let value: SearchSort = "recent";
  const el = createElement("div", {
    class: "search-deck-sort",
    role: "radiogroup",
    "aria-label": messagingText("search.sort.label"),
  });
  const options = SORTS.map((sort) =>
    createElement(
      "button",
      { type: "button", role: "radio", "data-sort": sort },
      messagingText(`search.sort.${sort}`),
    ),
  );
  const paint = (): void => {
    for (const o of options) {
      const on = o.dataset["sort"] === value;
      o.setAttribute("aria-checked", String(on));
      o.tabIndex = on ? 0 : -1;
    }
  };
  const choose = (sort: SearchSort): void => {
    if (sort === value) return;
    value = sort;
    paint();
    onChange();
  };
  for (const o of options)
    o.addEventListener("click", () => choose(o.dataset["sort"] as SearchSort));
  el.addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (step === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const next = SORTS[(SORTS.indexOf(value) + step + SORTS.length) % SORTS.length]!;
    choose(next);
    options[SORTS.indexOf(next)]!.focus();
  });
  el.append(...options);
  paint();
  return { el, value: () => value };
}

function eyebrow(key: "search.deck.scope" | "search.deck.filter"): HTMLElement {
  return createElement(
    "span",
    { class: "deck-eyebrow", "aria-hidden": "true" },
    messagingText(key),
  );
}

/** Hang `box` under `anchor`, as wide as the box or MIN_WIDTH, inside the
 *  window; an anchor with no layout box leaves the box where it is. */
function place(box: HTMLElement, anchor: HTMLElement): void {
  if (!laidOut(anchor)) return;
  const rect = anchor.getBoundingClientRect();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const width = Math.min(Math.max(rect.width, MIN_WIDTH), viewport.width - 2 * EDGE);
  const { left, top, maxHeight } = placeBelow(rect, width, viewport);
  Object.assign(box.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    maxHeight: `${maxHeight}px`,
  });
}

/**
 * Add the Deck head after `input` and hang the overlay's box under the search
 * box it opened from. Call it at mount, before the field takes focus.
 */
export function createSearchDeck(
  root: HTMLElement,
  input: HTMLInputElement,
  onSortChange: () => void,
  onClose: () => void,
  signal: AbortSignal,
): SearchDeck {
  const anchor = findSearchAnchor();
  const box = input.parentElement!;
  const sort = createSort(onSortChange);
  const head = createElement("div", { class: "search-deck-head" });
  const scope = box.querySelector(".search-overlay-scope");
  if (scope !== null) head.append(eyebrow("search.deck.scope"), scope);
  head.append(eyebrow("search.deck.filter"), ...createChips(input), sort.el);
  input.after(head);
  root.classList.add("search-deck");
  if (anchor !== null) {
    root.classList.add("search-deck-drop");
    place(box, anchor);
    window.addEventListener("resize", () => place(box, anchor), { signal });
  }
  onPhoneLayoutChange(onClose, signal);
  // The dropdown belongs to Deck: if the layout class goes, it closes.
  const layout = new MutationObserver(() => {
    if (!isDeckDesktop()) onClose();
  });
  layout.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  signal.addEventListener("abort", () => layout.disconnect(), { once: true });
  return {
    sortArgs: () => [sort.value()],
    pageNote: (count, nextBefore) =>
      sort.value() === "relevance" && nextBefore === null && count >= BEST_PAGE_SIZE
        ? messagingText("search.topOnly", { count })
        : "",
    regroup,
    paint: paintGroups,
    restoreFocus: () => {
      if (anchor?.isConnected === true) anchor.focus();
    },
  };
}
