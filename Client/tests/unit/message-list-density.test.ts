/**
 * The look a message list is drawn in (Cosy or Compact) is part of its height
 * bookkeeping: the estimates use that look's inputs, a measured height is
 * remembered under that look's key, and a change of look re-estimates every
 * row in one resize pass that keeps the reader's place.
 */
import { stubCapturingResizeObserver } from "../helpers/resizeObserverStub";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { observers } = vi.hoisted(() => ({ observers: [] as Array<() => void> }));

vi.mock("../../src/features/messaging/message-list/listDensity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/features/messaging/message-list/listDensity")>();
  return { ...actual, takeEstimateBasis: vi.fn(actual.takeEstimateBasis) };
});

import { createMessageList } from "../../src/features/messaging/MessageList";
import { estimateItemHeight } from "../../src/features/messaging/message-list/virtualItems";
import type { VirtualItem } from "../../src/features/messaging/message-list/virtualItems";
import {
  anchorShift,
  appliedDensity,
  densityKey,
  lookSettled,
  needsReseed,
  readerPlace,
  recordReaderPlace,
  syncLogFit,
  takeEstimateBasis,
  type EstimateBasis,
} from "../../src/features/messaging/message-list/listDensity";
import { createListHeights } from "../../src/features/messaging/message-list/listHeights";
import type { ListState } from "../../src/features/messaging/message-list/listState";
import {
  clearRowHeights,
  rememberedRowHeight,
  rowHeightKey,
} from "../../src/features/messaging/message-list/rowHeights";
import { savePref } from "@lib/prefs/preferences";
import type { Message } from "@stores/messages.store";
import { setChannels, setActiveChannel } from "@stores/channels.store";
import { buildMessage } from "../helpers/messageFactory";
import { resetMembersState, resetMessagesState } from "../helpers/storeResets";
import { makeListOptions } from "../helpers/messageListHarness";

const CHANNEL = 1;
/** A drawn message row in each look; every other drawn item is 32 px. */
const COSY_ROW = 100;
const COMPACT_ROW = 40;
/** What the list records for a first row: its box and its top margin. */
const COSY_SLOT = COSY_ROW + 17;
const COMPACT_SLOT = COMPACT_ROW + 4;

const post = (id: number, content = `Post ${id}`): Message =>
  buildMessage(
    { id },
    {
      channelId: CHANNEL,
      // A new author each row: every row is a first row, none grouped.
      user: { id: 500 + id, username: `Poster${id}`, avatar: "" },
      content,
      timestamp: new Date(Date.UTC(2024, 2, 1, 9, id)).toISOString(),
    },
  );

const messageItem = (content: string, isGrouped = false): VirtualItem => ({
  kind: "message",
  message: post(1, content),
  isGrouped,
});

const html = document.documentElement;
const useCompact = (on: boolean): void => {
  html.classList.toggle("compact-mode", on);
};

describe("applied density and the estimate inputs", () => {
  afterEach(() => {
    useCompact(false);
    localStorage.clear();
  });

  it("applied density reads classes, not the store", () => {
    const root = document.createElement("div");
    savePref("compactMode", true);
    expect(appliedDensity(root)).toBe("cosy");
    useCompact(true);
    expect(appliedDensity(root)).toBe("compact");
    expect(appliedDensity(null)).toBe("compact");
  });

  it("Compact estimates", () => {
    expect(estimateItemHeight(messageItem("hi"), 900, "compact")).toBe(44);
    expect(estimateItemHeight(messageItem("hi", true), 900, "compact")).toBe(20);
    expect(estimateItemHeight(messageItem("a\nb\nc"), 900, "compact")).toBe(44 + 2 * 16.25);
    // The text column is the list less 120 px, as in Cosy: 780 / 7.5 = 104.
    expect(estimateItemHeight(messageItem("x".repeat(104), true), 900, "compact")).toBe(20);
    expect(estimateItemHeight(messageItem("x".repeat(105), true), 900, "compact")).toBe(36.25);
    // Cosy is the default and keeps its own numbers.
    expect(estimateItemHeight(messageItem("hi"), 900)).toBe(61);
    expect(estimateItemHeight({ kind: "new-divider" }, 900, "compact")).toBe(32);
  });

  it("width and density change together: one reseed", () => {
    const basis: EstimateBasis = {
      estimateWidth: 900,
      estimateDensity: "cosy",
      heightCache: new Map([["msg-1", 80]]),
    };
    expect(needsReseed(basis, 900, "cosy")).toBe("none");
    expect(needsReseed(basis, 0, "cosy")).toBe("none");
    expect(needsReseed(basis, 700, "cosy")).toBe("width");
    expect(needsReseed(basis, 700, "compact")).toBe("density");
    // Compact's list padding is 8 px less and a first row's margin 13 px less;
    // Cosy has no margin on the first row under a day divider.
    const items: VirtualItem[] = [
      { kind: "divider", timestamp: "t" },
      messageItem("under the divider"),
      messageItem("a first row"),
      messageItem("grouped", true),
    ];
    expect(anchorShift(basis, "compact", items, 0)).toBe(-8);
    expect(anchorShift(basis, "compact", items, 1)).toBe(-8 + 4);
    expect(anchorShift(basis, "compact", items, 2)).toBe(-8 + 4 - 17);
    expect(anchorShift(basis, "compact", items, 3)).toBe(-8);
    expect(anchorShift(basis, "cosy", items, 2)).toBe(0);
    takeEstimateBasis(basis, 700, "compact");
    expect(basis).toEqual({
      estimateWidth: 700,
      estimateDensity: "compact",
      heightCache: new Map(),
    });
    expect(needsReseed(basis, 700, "compact")).toBe("none");
    // A width change alone keeps what was measured; a hidden list keeps its width.
    basis.heightCache.set("msg-2", 50);
    takeEstimateBasis(basis, 0, "compact");
    expect(basis.estimateWidth).toBe(700);
    expect(basis.heightCache.get("msg-2")).toBe(50);
  });

  it("a new look takes the reader's place from before it, not the clamped one", () => {
    const record = { readerScrollTop: 4000, bottomGapBeforeResize: 300 };
    // Clamped to the bottom by the shorter content: still 300 px up.
    const clamped = { scrollTop: 3700, nearBottom: true };
    expect(readerPlace(record, "density", clamped)).toEqual({ scrollTop: 4000, atBottom: false });
    expect(readerPlace(record, "width", clamped)).toEqual({ scrollTop: 3700, atBottom: true });
    expect(readerPlace(record, "none", { scrollTop: 3700, nearBottom: false })).toEqual({
      scrollTop: 3700,
      atBottom: false,
    });
    const atBottom = { readerScrollTop: 4000, bottomGapBeforeResize: 0 };
    expect(readerPlace(atBottom, "density", clamped).atBottom).toBe(true);
    // A scroll event between the change and its pass is not the reader's.
    const st = {
      root: null,
      estimateDensity: "cosy" as const,
      estimateWidth: 900,
      heightCache: new Map<string, number>(),
      readerScrollTop: 0,
      bottomGapBeforeResize: 0,
    };
    recordReaderPlace(st, { scrollTop: 500, clientHeight: 600 }, 300);
    expect([st.readerScrollTop, st.bottomGapBeforeResize]).toEqual([500, 300]);
    recordReaderPlace(st, { scrollTop: 0, clientHeight: 0 }, 0);
    useCompact(true);
    expect(lookSettled(st)).toBe(false);
    recordReaderPlace(st, { scrollTop: 200, clientHeight: 600 }, 0);
    expect([st.readerScrollTop, st.bottomGapBeforeResize]).toEqual([500, 300]);
  });

  it("the height key is read at measure time", () => {
    const root = document.createElement("div");
    const st = {
      root,
      virtualItems: [messageItem("hi")],
      estimateDensity: "cosy",
    } as unknown as ListState;
    const { rememberKey } = createListHeights(st);
    const base = rowHeightKey(1, false, null);
    expect(rememberKey(0)).toBe(base);
    // The class flips before any pass has re-estimated the list.
    useCompact(true);
    expect(rememberKey(0)).toBe(densityKey(base, "compact"));
    expect(rememberKey(0, "cosy")).toBe(base);
  });
});

describe("MessageList: a change of look", () => {
  const view = { height: 600, width: 900 };
  const scrolled = new WeakMap<Element, number>();
  const saved = new Map<string, PropertyDescriptor | undefined>();
  let host: HTMLDivElement;
  let sheet: HTMLStyleElement;
  let list: ReturnType<typeof createMessageList> | null = null;

  const scroller = (): HTMLElement => host.querySelector(".messages-container")!;
  const drawnHeight = (el: Element): number => {
    if (!(el instanceof HTMLElement) || !el.classList.contains("message")) return 32;
    return html.classList.contains("compact-mode") ? COMPACT_ROW : COSY_ROW;
  };
  /** The list's own top and bottom padding: 16 px, 8 px in Compact. */
  const padding = (): number => (html.classList.contains("compact-mode") ? 8 : 16);
  /** A row's top margin, from the sheet below, as the list reads it. */
  const marginOf = (el: Element): number => parseFloat(getComputedStyle(el).marginTop) || 0;
  const spacerPx = (cls: string): number =>
    parseFloat(host.querySelector<HTMLElement>(`.${cls}`)?.style.height ?? "") || 0;
  const drawnItems = (): Element[] => [...host.querySelector(".virtual-content")!.children];
  const laidOutHeight = (): number =>
    drawnItems().reduce(
      (sum, el) => sum + marginOf(el) + drawnHeight(el),
      spacerPx("virtual-spacer-top") + spacerPx("virtual-spacer-bottom"),
    );
  /** Where a drawn item's top edge sits in the viewport. */
  const edgeOf = (item: Element): number => {
    let y = padding() + spacerPx("virtual-spacer-top") - scroller().scrollTop;
    for (const el of drawnItems()) {
      y += marginOf(el);
      if (el === item) return y;
      y += drawnHeight(el);
    }
    return Number.NaN;
  };
  const topOf = (testId: string): number => {
    const row = drawnItems().find((el) => (el as HTMLElement).dataset["testid"] === testId);
    return row === undefined ? Number.NaN : edgeOf(row);
  };
  /** The first drawn message row that starts in view below the padding, from
   *  the top of its margin: the row the list holds. */
  const firstInView = (): string => {
    let y = padding() + spacerPx("virtual-spacer-top") - scroller().scrollTop;
    for (const el of drawnItems()) {
      const id = (el as HTMLElement).dataset["testid"] ?? "";
      if (y >= padding() && id.startsWith("message-")) return id;
      y += marginOf(el) + drawnHeight(el);
    }
    return "";
  };
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 2; i++) {
      await new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    }
  };
  const observe = (): void => {
    for (const cb of observers) cb();
  };
  const scrollBy = async (top: number): Promise<void> => {
    scroller().scrollTop = top;
    scroller().dispatchEvent(new Event("scroll"));
    await settle();
  };

  const fakeLayout: Record<string, PropertyDescriptor> = {
    offsetHeight: {
      get(this: HTMLElement): number {
        return drawnHeight(this);
      },
    },
    scrollHeight: {
      get(this: HTMLElement): number {
        const shown = view.height > 0 && this.classList.contains("messages-container");
        return shown ? laidOutHeight() + 2 * padding() : 0;
      },
    },
    // The list holds a row on screen by its box's top edge.
    getBoundingClientRect: {
      value(this: HTMLElement): DOMRect {
        const top = this.classList.contains("messages-container") ? 0 : edgeOf(this);
        return DOMRect.fromRect({ y: Number.isNaN(top) ? 0 : top });
      },
    },
    clientWidth: { get: () => view.width },
    clientHeight: { get: () => view.height },
    scrollTop: {
      get(this: HTMLElement): number {
        return scrolled.get(this) ?? 0;
      },
      set(this: HTMLElement, top: number) {
        const max = Math.max(0, this.scrollHeight - view.height);
        scrolled.set(this, Math.min(Math.max(0, top), max));
      },
    },
  };

  beforeEach(() => {
    observers.length = 0;
    stubCapturingResizeObserver(observers);
    clearRowHeights();
    vi.mocked(takeEstimateBasis).mockClear();
    for (const [name, fake] of Object.entries(fakeLayout)) {
      saved.set(
        name,
        Object.getOwnPropertyDescriptor(HTMLElement.prototype, name) ??
          Object.getOwnPropertyDescriptor(Element.prototype, name),
      );
      Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...fake });
    }
    resetMessagesState({
      messagesByChannel: new Map([[CHANNEL, Array.from({ length: 200 }, (_, i) => post(i + 1))]]),
      loadedChannels: new Set([CHANNEL]),
    });
    resetMembersState();
    setChannels([]);
    setActiveChannel(null);
    // The rows' top margins in each look (messages.css, compact-mode.css).
    sheet = document.createElement("style");
    sheet.textContent =
      ".message { margin-top: 17px; } .msg-day-divider + .message { margin-top: 0; } " +
      "html.compact-mode .message { margin-top: 4px; }";
    document.head.appendChild(sheet);
    host = document.createElement("div");
    document.body.appendChild(host);
    list = createMessageList(makeListOptions({ channelId: CHANNEL, onEditEnd: vi.fn() }));
  });

  afterEach(() => {
    list?.destroy?.();
    list = null;
    host.remove();
    sheet.remove();
    useCompact(false);
    view.height = 600;
    view.width = 900;
    vi.unstubAllGlobals();
    for (const [name, d] of saved) {
      if (d) Object.defineProperty(HTMLElement.prototype, name, d);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
    }
    saved.clear();
  });

  /** Mount, read three screens up from the bottom, and return the row the
   *  reader is looking at with its place in the viewport. */
  const readUpstream = async (): Promise<{ id: string; top: number }> => {
    list!.mount(host);
    await settle();
    await scrollBy(laidOutHeight() - view.height * 4);
    const id = firstInView();
    return { id, top: topOf(id) };
  };

  it("estimateDensity is set before the first seed", async () => {
    useCompact(true);
    list!.mount(host);
    // No observer callback yet: the rows above the drawn window are the
    // first seed's Compact estimates, after the 32 px day divider.
    const first = drawnItems().find((el) => el.classList.contains("message")) as HTMLElement;
    const above = Number(first.dataset["testid"]!.slice("message-".length)) - 1;
    expect(above).toBeGreaterThan(0);
    expect(spacerPx("virtual-spacer-top")).toBe(32 + above * 44);
  });

  it("a height remembered in Cosy does not seed Compact", async () => {
    list!.mount(host);
    await settle();
    // Each drawn row is remembered at the Cosy height it was drawn at.
    expect(rememberedRowHeight(rowHeightKey(200, false, null), view.width)).toBe(COSY_SLOT);
    list!.destroy?.();
    useCompact(true);
    list = createMessageList(makeListOptions({ channelId: CHANNEL, onEditEnd: vi.fn() }));
    list.mount(host);
    await settle();
    const key = densityKey(rowHeightKey(200, false, null), "compact");
    expect(rememberedRowHeight(key, view.width)).toBe(COMPACT_SLOT);
    // The rows the first visit drew are seeded at their Compact size, not 100 px.
    expect(laidOutHeight()).toBeLessThan(32 + 200 * 44 + 1);
  });

  it("keeps the reader's row in place when the look changes", async () => {
    const before = await readUpstream();
    useCompact(true);
    observe();
    // Held inside the observer callback, before the next frame (and before a
    // scroll event the browser may send for content it clamped).
    expect(topOf(before.id)).toBeCloseTo(before.top, 0);
    expect(takeEstimateBasis).toHaveBeenCalledTimes(1);
    await settle();
    expect(topOf(before.id)).toBeCloseTo(before.top, 0);
    expect(takeEstimateBasis).toHaveBeenCalledTimes(1);
  });

  it("stays at the bottom when the look changes there", async () => {
    list!.mount(host);
    await settle();
    await scrollBy(laidOutHeight());
    const gap = (): number => scroller().scrollHeight - view.height - scroller().scrollTop;
    expect(gap()).toBeCloseTo(0, 0);
    useCompact(true);
    observe();
    await settle();
    expect(gap()).toBeCloseTo(0, 0);
    useCompact(false);
    observe();
    await settle();
    expect(gap()).toBeCloseTo(0, 0);
  });

  it("a density change that shrinks rows at scrollTop 0 refills the window", async () => {
    list!.mount(host);
    await settle();
    // Back at the top through measured rows: the window holds just the rows
    // a viewport and its overscan need at 100 px each.
    await scrollBy(0);
    await scrollBy(5000);
    await scrollBy(0);
    expect(scroller().scrollTop).toBe(0);
    const tight = laidOutHeight() - spacerPx("virtual-spacer-bottom");
    expect(tight * (COMPACT_SLOT / COSY_SLOT)).toBeLessThan(view.height);
    useCompact(true);
    observe();
    await settle();
    // The drawn rows reach past the bottom of the viewport again.
    const drawnEnd =
      padding() + laidOutHeight() - spacerPx("virtual-spacer-bottom") - scroller().scrollTop;
    expect(drawnEnd).toBeGreaterThan(view.height);
  });

  it("density change while hidden, then shown, keeps the position", async () => {
    const before = await readUpstream();
    // The call grid takes the chat column: nothing is laid out.
    view.height = 0;
    observe();
    useCompact(true);
    observe();
    await settle();
    expect(takeEstimateBasis).not.toHaveBeenCalled();
    view.height = 600;
    observe();
    await settle();
    expect(topOf(before.id)).toBeCloseTo(before.top, 0);
    expect(takeEstimateBasis).toHaveBeenCalledTimes(1);
  });

  it("call grid hide and show keeps the anchor", async () => {
    const before = await readUpstream();
    // The look changes, and the chat column is hidden before the pass runs.
    useCompact(true);
    observe();
    view.height = 0;
    await settle();
    view.height = 600;
    observe();
    await settle();
    expect(topOf(before.id)).toBeCloseTo(before.top, 0);
    expect(takeEstimateBasis).toHaveBeenCalledTimes(1);
  });

  it("density change in the jump branch reseeds once", async () => {
    list!.mount(host);
    await settle();
    // Read the oldest rows first, so rows above the jump's window are measured.
    await scrollBy(0);
    expect(list!.scrollToMessage(40)).toBe(true);
    await settle();
    vi.mocked(takeEstimateBasis).mockClear();
    useCompact(true);
    for (let i = 0; i < 3; i++) {
      observe();
      await settle();
    }
    expect(takeEstimateBasis).toHaveBeenCalledTimes(1);
    // Every row above the window was estimated again in Compact (the Cosy
    // heights measured on the way there were dropped), after the divider.
    const first = drawnItems().find((el) => el.classList.contains("message")) as HTMLElement;
    const above = Number(first.dataset["testid"]!.slice("message-".length)) - 1;
    expect(spacerPx("virtual-spacer-top")).toBe(32 + above * COMPACT_SLOT);
    // The jump target stays centred at its new size (the list centres its
    // heights, which start under the padding and count the row's margin).
    expect(topOf("message-40")).toBeCloseTo((view.height - COMPACT_SLOT) / 2 + 4 + padding(), 0);
  });
});

describe("Log: which lists draw it, and its estimates", () => {
  /** A list root `width` px wide inside `parents`, outermost first. */
  function listIn(parents: readonly string[], width: number): { root: HTMLDivElement } {
    let outer: HTMLElement = document.body;
    for (const cls of parents) {
      const el = document.createElement("div");
      el.className = cls;
      outer.appendChild(el);
      outer = el;
    }
    const root = document.createElement("div");
    root.className = "messages-container";
    Object.defineProperty(root, "clientWidth", { configurable: true, value: width });
    outer.appendChild(root);
    return { root };
  }
  const setWidth = (st: { root: HTMLDivElement }, width: number): void => {
    Object.defineProperty(st.root, "clientWidth", { configurable: true, value: width });
  };
  const fit = (st: { root: HTMLDivElement }): boolean => st.root.classList.contains("log-fit");

  afterEach(() => {
    document.body.replaceChildren();
    html.classList.remove("chat-log");
  });

  it("the thread panel's list never gets log-fit", () => {
    const st = listIn(["thread-panel-slot"], 900);
    st.root.classList.add("log-fit");
    syncLogFit(st);
    expect(fit(st)).toBe(false);
  });

  it("a list in a feature view never gets log-fit", () => {
    const st = listIn(["chat-area feature-view"], 900);
    syncLogFit(st);
    expect(fit(st)).toBe(false);
  });

  it("a list in the call chat never gets log-fit", () => {
    const st = listIn(["chat-area", "call-chat-column"], 900);
    syncLogFit(st);
    expect(fit(st)).toBe(true);
    // The call grid takes the chat column: the area gains the call chat class.
    st.root.closest(".chat-area")!.classList.add("chat-area--call-chat");
    syncLogFit(st);
    expect(fit(st)).toBe(false);
    setWidth(st, 640);
    syncLogFit(st);
    expect(fit(st)).toBe(false);
  });

  it("a width of 0 changes nothing", () => {
    const st = listIn(["chat-area"], 0);
    syncLogFit(st);
    expect(fit(st)).toBe(false);
    st.root.classList.add("log-fit");
    syncLogFit(st);
    expect(fit(st)).toBe(true);
    syncLogFit({ root: null });
  });

  // The state table before the tight step: [state before, width, state after].
  it.each([
    [false, 560, true],
    [false, 559, true],
    [false, 544, true],
    [true, 544, true],
    [true, 543, true],
    [true, 350, true],
    [true, 2000, true],
  ])("in the main chat, log-fit %s at %i px becomes %s", (before, width, after) => {
    const st = listIn(["chat-area"], width);
    st.root.classList.toggle("log-fit", before);
    syncLogFit(st);
    expect(fit(st)).toBe(after);
  });

  it("applied density is Log only with chat-log on the page and log-fit on the list", () => {
    const st = listIn(["chat-area"], 800);
    syncLogFit(st);
    expect(appliedDensity(st.root)).toBe("cosy");
    html.classList.add("chat-log");
    expect(appliedDensity(st.root)).toBe("log");
    expect(appliedDensity(null)).toBe("cosy");
    setWidth(st, 400);
    syncLogFit(st);
    expect(appliedDensity(st.root)).toBe("log-tight");
  });

  // The state table: the state before, then the state at each width band's
  // edges (>= 560, 544-559, 360-543, 344-359, < 344).
  const BANDS = [2000, 560, 559, 544, 543, 360, 359, 344, 343, 1] as const;
  type LogStep = "full" | "tight" | "cosy";
  const TABLE: Record<LogStep, readonly LogStep[]> = {
    full: ["full", "full", "full", "full", "tight", "tight", "tight", "tight", "cosy", "cosy"],
    tight: ["full", "full", "tight", "tight", "tight", "tight", "tight", "tight", "cosy", "cosy"],
    cosy: ["full", "full", "tight", "tight", "tight", "tight", "cosy", "cosy", "cosy", "cosy"],
  };
  const step = (st: { root: HTMLDivElement }): LogStep =>
    st.root.classList.contains("log-tight") ? "tight" : fit(st) ? "full" : "cosy";

  it.each(Object.keys(TABLE) as LogStep[])("every row of the state table: from %s", (before) => {
    for (const [i, width] of BANDS.entries()) {
      const st = listIn(["chat-area"], width);
      st.root.classList.toggle("log-fit", before !== "cosy");
      st.root.classList.toggle("log-tight", before === "tight");
      syncLogFit(st);
      expect(step(st), `${before} at ${width} px`).toBe(TABLE[before][i]);
    }
  });

  it("a list outside the main chat loses log-tight with log-fit", () => {
    const st = listIn(["thread-panel-slot"], 400);
    st.root.classList.add("log-fit", "log-tight");
    syncLogFit(st);
    expect(step(st)).toBe("cosy");
  });

  it("tight Log: its own applied density, key and estimates", () => {
    const st = listIn(["chat-area"], 400);
    html.classList.add("chat-log");
    syncLogFit(st);
    expect(appliedDensity(st.root)).toBe("log-tight");
    html.classList.remove("chat-log");
    expect(appliedDensity(st.root)).toBe("cosy");
    expect(densityKey("k", "log-tight")).toBe("k|log-tight");
    // The text column is the list less 184 px: 216 / 7 = 30 characters at 400 px.
    expect(estimateItemHeight(messageItem("hi"), 400, "log-tight")).toBe(31);
    expect(estimateItemHeight(messageItem("x".repeat(30), true), 400, "log-tight")).toBe(25);
    expect(estimateItemHeight(messageItem("x".repeat(31), true), 400, "log-tight")).toBe(46);
    const reply: VirtualItem = {
      kind: "message",
      message: { ...post(2, "hi"), replyTo: 1 },
      isGrouped: false,
    };
    expect(estimateItemHeight(reply, 400, "log-tight")).toBe(31 + 22);
    const call: VirtualItem = {
      kind: "message",
      message: { ...post(4, "call"), kind: "call" } as Message,
      isGrouped: false,
    };
    expect(estimateItemHeight(call, 400, "log-tight")).toBe(estimateItemHeight(call, 400, "cosy"));
    const basis: EstimateBasis = {
      estimateWidth: 400,
      estimateDensity: "log",
      heightCache: new Map(),
    };
    expect(anchorShift(basis, "log-tight", [messageItem("a")], 0)).toBe(0);
    expect(needsReseed(basis, 400, "log-tight")).toBe("density");
  });

  it("Log estimates", () => {
    // A first row is its 6 px margin and a 25 px line; a grouped row 25 px.
    expect(estimateItemHeight(messageItem("hi"), 800, "log")).toBe(31);
    expect(estimateItemHeight(messageItem("hi", true), 800, "log")).toBe(25);
    expect(estimateItemHeight(messageItem("a\nb\nc"), 800, "log")).toBe(31 + 2 * 21);
    // The text column is the list less 224 px: 576 / 7 = 82 characters.
    expect(estimateItemHeight(messageItem("x".repeat(82), true), 800, "log")).toBe(25);
    expect(estimateItemHeight(messageItem("x".repeat(83), true), 800, "log")).toBe(46);
    const reply: VirtualItem = {
      kind: "message",
      message: { ...post(2, "hi"), replyTo: 1 },
      isGrouped: false,
    };
    expect(estimateItemHeight(reply, 800, "log")).toBe(31 + 22);
    expect(estimateItemHeight(reply, 800, "cosy")).toBe(61);
    // A row of files with no text has no text line: the header is out of the flow.
    const file = {
      id: "f",
      filename: "a.png",
      size: 1,
      mime: "image/png",
      url: "/files/a.png",
      width: 800,
      height: 400,
    };
    const picture: VirtualItem = {
      kind: "message",
      message: { ...post(3, ""), attachments: [file] },
      isGrouped: false,
    };
    // 400 x 200 drawn in full, then 336 px wide (the column at 560 px).
    expect(estimateItemHeight(picture, 800, "log")).toBe(10 + 200 + 4);
    expect(estimateItemHeight(picture, 560, "log")).toBe(10 + 168 + 4);
    expect(estimateItemHeight(picture, 560, "cosy")).toBe(61 + 200 + 4);
    // The YouTube card's player shrinks with the column; Cosy keeps 320.
    const video = messageItem("https://youtu.be/dQw4w9WgXcQ");
    expect(estimateItemHeight(video, 800, "log")).toBe(31 + 320);
    expect(estimateItemHeight(video, 560, "log")).toBe(31 + 84 + 189);
    expect(estimateItemHeight(video, 560, "cosy")).toBe(61 + 320);
    // A server row keeps Cosy's look, and its margin, under Log.
    const call: VirtualItem = {
      kind: "message",
      message: { ...post(4, "call"), kind: "call" } as Message,
      isGrouped: false,
    };
    expect(estimateItemHeight(call, 800, "log")).toBe(estimateItemHeight(call, 800, "cosy"));
    const basis: EstimateBasis = {
      estimateWidth: 800,
      estimateDensity: "cosy",
      heightCache: new Map(),
    };
    const items: VirtualItem[] = [{ kind: "divider", timestamp: "t" }, messageItem("a"), call];
    expect(anchorShift(basis, "log", items, 1)).toBe(0);
    expect(anchorShift(basis, "log", [messageItem("a")], 0)).toBe(6 - 17);
    expect(anchorShift(basis, "log", items, 2)).toBe(0);
  });
});
