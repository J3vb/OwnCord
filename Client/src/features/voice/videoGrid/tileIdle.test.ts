import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Disposable } from "@lib/disposable";
import { cascadedDeclaration, keyword } from "../../../../tests/helpers/app-css";
import type { CellEntry } from "./gridShared";
import { ACTIVE_CLASS, AUTOHIDE_CLASS, TILE_IDLE_MS, bindTileIdle } from "./tileIdle";

function pointer(target: Element, type: string, init: PointerEventInit = {}): void {
  target.dispatchEvent(
    new PointerEvent(type, { bubbles: type !== "pointerleave", pointerType: "mouse", ...init }),
  );
}

describe("tileIdle", () => {
  let entry: CellEntry;
  let cell: HTMLDivElement;
  const active = (): boolean => cell.classList.contains(ACTIVE_CLASS);

  beforeEach(() => {
    vi.useFakeTimers();
    cell = document.createElement("div");
    cell.className = "video-cell";
    document.body.appendChild(cell);
    entry = {
      el: cell,
      video: document.createElement("video"),
      listeners: new Disposable(),
      name: "",
    };
    bindTileIdle(entry);
  });

  afterEach(() => {
    entry.listeners.destroy();
    cell.remove();
    document.querySelectorAll(".video-tile-menu").forEach((m) => m.remove());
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

  it("keeps them while a tile menu is up, and lets them go once it closes and idles", () => {
    pointer(cell, "pointermove");
    const menu = document.createElement("div");
    menu.className = "context-menu video-tile-menu";
    document.body.appendChild(menu);
    pointer(cell, "pointerleave");
    vi.advanceTimersByTime(TILE_IDLE_MS * 3);
    expect(active()).toBe(true);
    menu.remove();
    vi.advanceTimersByTime(TILE_IDLE_MS);
    expect(active()).toBe(false);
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

  it("keeps them through a held pointer (a volume drag), even off the tile", () => {
    const slider = document.createElement("input");
    slider.type = "range";
    cell.appendChild(slider);
    pointer(slider, "pointerdown", { buttons: 1 });
    pointer(cell, "pointerleave", { buttons: 1 });
    vi.advanceTimersByTime(TILE_IDLE_MS * 3);
    expect(active()).toBe(true);
    pointer(slider, "pointerup");
    vi.advanceTimersByTime(TILE_IDLE_MS);
    expect(active()).toBe(false);
  });

  it("brings them back when focus leaves for a menu opened from the keyboard", () => {
    const menu = document.createElement("div");
    menu.className = "context-menu video-tile-menu";
    document.body.appendChild(menu);
    cell.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(active()).toBe(true);
  });

  it("shows them for the idle period after a tap, through the finger lifting", () => {
    pointer(cell, "pointerdown", { pointerType: "touch", buttons: 1 });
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

describe("tileIdle styles", () => {
  const CONTROLS =
    ":is(.video-tile-nav, .video-tile-arrange, .video-tile-overlay, .video-label, .video-quality, .video-viewers, .video-live)";
  const IDLE =
    ".video-cell.video-cell--autohide:not(.video-cell--active, :focus-visible, :has(:focus-visible))";

  it.each([
    ["classic", `${IDLE} ${CONTROLS}`],
    [
      "the Deck stage",
      `html.layout-deck .video-grid--deck > .video-cell.video-cell--autohide:not(:fullscreen, .video-cell--theatre, .video-cell--active, :focus-visible, :has(:focus-visible)) ${CONTROLS}`,
    ],
  ])("hides the controls and the plate of an idle share in %s, unclickable", (_, selector) => {
    expect(keyword(cascadedDeclaration(selector, "opacity"))).toBe("0");
    expect(keyword(cascadedDeclaration(selector, "pointer-events"))).toBe("none");
  });

  it("fades them rather than taking them out, so Tab still reaches them", () => {
    const shown = ".video-cell--autohide :is(.video-label, .video-viewers)";
    expect(cascadedDeclaration(shown, "transition")).toBeDefined();
    expect(cascadedDeclaration(`${IDLE} ${CONTROLS}`, "display")).toBeUndefined();
    expect(cascadedDeclaration(`${IDLE} ${CONTROLS}`, "visibility")).toBeUndefined();
  });
});
