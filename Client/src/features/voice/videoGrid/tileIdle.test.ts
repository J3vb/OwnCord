import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Disposable } from "@lib/disposable";
import { cascadedDeclaration, keyword } from "../../../../tests/helpers/app-css";
import { sheetRules } from "../../../../tests/helpers/deckSheet";
import type { CellEntry } from "./gridShared";
import {
  ACTIVE_CLASS,
  AUTOHIDE_CLASS,
  TILE_IDLE_MS,
  bindTileIdle,
  trackTileMenu,
} from "./tileIdle";

function pointer(target: EventTarget, type: string, init: PointerEventInit = {}): void {
  target.dispatchEvent(
    new PointerEvent(type, { bubbles: type !== "pointerleave", pointerType: "mouse", ...init }),
  );
}

function tile(): CellEntry {
  const el = document.createElement("div");
  el.className = "video-cell";
  document.body.appendChild(el);
  const entry: CellEntry = {
    el,
    video: document.createElement("video"),
    listeners: new Disposable(),
    name: "",
  };
  bindTileIdle(entry);
  return entry;
}

describe("tileIdle", () => {
  let entry: CellEntry;
  let cell: HTMLDivElement;
  const active = (el: HTMLElement = cell): boolean => el.classList.contains(ACTIVE_CLASS);

  beforeEach(() => {
    vi.useFakeTimers();
    entry = tile();
    cell = entry.el;
  });

  afterEach(() => {
    entry.listeners.destroy();
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("marks the tile and shows its controls while the pointer moves, until it idles", () => {
    expect(cell.classList.contains(AUTOHIDE_CLASS)).toBe(true);
    expect(active()).toBe(false);
    pointer(cell, "pointermove");
    expect(active()).toBe(true);
    vi.advanceTimersByTime(TILE_IDLE_MS - 1);
    pointer(cell, "pointermove");
    vi.advanceTimersByTime(TILE_IDLE_MS - 1);
    expect(active()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(active()).toBe(false);
  });

  it("hides them at once when the mouse leaves", () => {
    pointer(cell, "pointermove");
    pointer(cell, "pointerleave");
    expect(active()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps them while the tile's own menu is up, and lets them go once it closes and idles", () => {
    const hooks = trackTileMenu(entry, { onOpened: vi.fn(), onClosed: vi.fn() });
    pointer(cell, "pointermove");
    hooks.onOpened();
    pointer(cell, "pointerleave");
    vi.advanceTimersByTime(TILE_IDLE_MS * 3);
    expect(active()).toBe(true);
    hooks.onClosed();
    vi.advanceTimersByTime(TILE_IDLE_MS);
    expect(active()).toBe(false);
  });

  it("does not hold another tile's controls up for this tile's menu", () => {
    const other = tile();
    const hooks = trackTileMenu(entry, {});
    pointer(cell, "pointermove");
    pointer(other.el, "pointermove");
    hooks.onOpened();
    const menu = document.createElement("div");
    menu.className = "context-menu video-tile-menu";
    document.body.appendChild(menu);
    vi.advanceTimersByTime(TILE_IDLE_MS);
    expect(active(other.el)).toBe(false);
    expect(active()).toBe(true);
    other.listeners.destroy();
  });

  it("keeps them while the stream info box is open or the menu button is expanded", () => {
    const more = document.createElement("button");
    cell.appendChild(more);
    pointer(cell, "pointermove");
    const stats = document.createElement("div");
    stats.className = "video-stats";
    cell.appendChild(stats);
    vi.advanceTimersByTime(TILE_IDLE_MS * 2);
    expect(active()).toBe(true);
    stats.remove();
    more.setAttribute("aria-expanded", "true");
    vi.advanceTimersByTime(TILE_IDLE_MS * 2);
    expect(active()).toBe(true);
    more.setAttribute("aria-expanded", "false");
    vi.advanceTimersByTime(TILE_IDLE_MS);
    expect(active()).toBe(false);
  });

  describe("a press", () => {
    let slider: HTMLInputElement;
    beforeEach(() => {
      slider = document.createElement("input");
      slider.type = "range";
      cell.appendChild(slider);
    });

    it("on a slider keeps them off the tile, until it is released anywhere and idles", () => {
      pointer(slider, "pointerdown", { button: 0, buttons: 1 });
      pointer(cell, "pointerleave", { buttons: 1 });
      vi.advanceTimersByTime(TILE_IDLE_MS * 3);
      expect(active()).toBe(true);
      pointer(document, "pointerup");
      vi.advanceTimersByTime(TILE_IDLE_MS);
      expect(active()).toBe(false);
    });

    it("ends when the window loses focus", () => {
      pointer(slider, "pointerdown", { button: 0, buttons: 1 });
      window.dispatchEvent(new Event("blur"));
      vi.advanceTimersByTime(TILE_IDLE_MS);
      expect(active()).toBe(false);
    });

    it("with the right button does not hold them, released anywhere", () => {
      pointer(cell, "pointerdown", { button: 2, buttons: 2 });
      pointer(document, "pointerup", { button: 2 });
      vi.advanceTimersByTime(TILE_IDLE_MS);
      expect(active()).toBe(false);
    });

    it("on the picture itself does not hold them", () => {
      pointer(cell, "pointerdown", { button: 0, buttons: 1 });
      vi.advanceTimersByTime(TILE_IDLE_MS);
      expect(active()).toBe(false);
    });
  });

  it("brings them back when focus leaves for the tile's menu opened from the keyboard", () => {
    trackTileMenu(entry, {}).onOpened();
    cell.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(active()).toBe(true);
  });

  it("shows them for the idle period after a tap, through the finger lifting", () => {
    pointer(cell, "pointerdown", { pointerType: "touch", button: 0, buttons: 1 });
    pointer(cell, "pointerup", { pointerType: "touch" });
    pointer(cell, "pointerleave", { pointerType: "touch" });
    expect(active()).toBe(true);
    vi.advanceTimersByTime(TILE_IDLE_MS);
    expect(active()).toBe(false);
  });

  it("leaves no timer behind once the tile goes", () => {
    pointer(cell, "pointermove");
    entry.listeners.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });
});

/** [ids, classes, elements]; :not, :is and :has count their weightiest argument. */
function specificity(selector: string): number[] {
  const total = [0, 0, 0];
  let rest = selector;
  while (rest.length > 0) {
    const fn = /^:(not|is|has|where)\(/.exec(rest);
    if (fn !== null) {
      let depth = 1;
      let end = fn[0].length;
      for (; depth > 0; end++) depth += rest[end] === "(" ? 1 : rest[end] === ")" ? -1 : 0;
      const args = splitTop(rest.slice(fn[0].length, end - 1)).map(specificity);
      const top = args.reduce((a, b) => (compare(a, b) >= 0 ? a : b), [0, 0, 0]);
      if (fn[1] !== "where") top.forEach((n, k) => (total[k]! += n));
      rest = rest.slice(end);
      continue;
    }
    const tok = /^(#[\w-]+|\.[\w-]+|\[[^\]]+\]|::[\w-]+|:[\w-]+|[a-z][\w-]*|\*|[\s>+~]+)/.exec(
      rest,
    )!;
    const t = tok[0];
    if (t.startsWith("#")) total[0]! += 1;
    else if (/^[.[:]/.test(t) && !t.startsWith("::")) total[1]! += 1;
    else if (/^(::|[a-z])/.test(t)) total[2]! += 1;
    rest = rest.slice(t.length);
  }
  return total;
}
function splitTop(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === "(") depth++;
    else if (list[i] === ")") depth--;
    else if (list[i] === "," && depth === 0) {
      out.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(list.slice(start).trim());
  return out;
}
function compare(a: number[], b: number[]): number {
  const k = a.findIndex((n, i) => n !== b[i]);
  return k === -1 ? 0 : a[k]! - b[k]!;
}
/** Every rule in `file`, media ones too, that shows one of the controls. */
function showing(file: string): string[] {
  const control =
    /\.(video-tile-(nav|arrange|overlay)|video-label|video-quality|video-viewers|video-live)\b[^ ]*$/;
  return sheetRules(file)
    .filter((r) => r.declarations.some((d) => d.property === "opacity" && d.value.value === 1))
    .flatMap((r) => r.selectors)
    .filter((s) => control.test(s));
}

describe("tileIdle styles", () => {
  const CONTROLS =
    ":is(.video-tile-nav, .video-tile-arrange, .video-tile-overlay, .video-label, .video-quality, .video-viewers, .video-live)";
  const SHOWN =
    ".video-cell--active, .video-cell--stopped, :focus-visible, :has(:focus-visible, .video-stopped, .video-popped)";
  const CLASSIC = `.video-cell.video-cell--autohide:not(${SHOWN}) ${CONTROLS}`;
  const DECK = `html.layout-deck .video-grid--deck > .video-cell.video-cell--autohide:not(:fullscreen, .video-cell--theatre, ${SHOWN}) ${CONTROLS}`;

  it.each([
    ["classic", CLASSIC],
    ["the Deck stage", DECK],
  ])("hides the controls and the plate of an idle share in %s, unclickable", (_, selector) => {
    expect(keyword(cascadedDeclaration(selector, "opacity"))).toBe("0");
    expect(keyword(cascadedDeclaration(selector, "pointer-events"))).toBe("none");
  });

  it("fades them rather than taking them out, so Tab still reaches them", () => {
    const shown = ".video-cell--autohide :is(.video-label, .video-viewers)";
    expect(cascadedDeclaration(shown, "transition")).toBeDefined();
    expect(cascadedDeclaration(CLASSIC, "display")).toBeUndefined();
    expect(cascadedDeclaration(CLASSIC, "visibility")).toBeUndefined();
  });

  it("outweighs every rule that shows the controls: focused, full screen, theatre, hover and touch", () => {
    const classic = showing("app/video.css");
    expect(classic).toContain(".video-cell:fullscreen .video-tile-nav");
    for (const s of classic)
      expect(compare(specificity(CLASSIC), specificity(s)), s).toBeGreaterThan(0);
    const deck = showing("app/deck-stage.css");
    expect(deck).toContain(
      "html.layout-deck .video-grid--deck > .video-cell:not(:fullscreen, .video-cell--theatre) .video-tile-nav",
    );
    for (const s of [...deck, ...classic]) {
      expect(compare(specificity(DECK), specificity(s)), s).toBeGreaterThan(0);
    }
  });
});
