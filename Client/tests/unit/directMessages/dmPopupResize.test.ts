/**
 * The popup chat's resize: the clamp maths, a pointer drag on the corner and
 * the top edge, the keyboard (16 px steps, Shift 64 px, Home), the size kept per
 * server, a window that shrinks below it, and a drag that the popup ends
 * (minimise, close, the main chat) before the pointer is released.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DmPopup } from "../../../src/features/direct-messages/dmTabs/dmPopup";
import { openTab, resetOpenTabs } from "../../../src/features/direct-messages/dmTabs/openTabs";
import {
  POPUP_DEFAULT,
  FLOOR,
  STEP,
  STEP_BIG,
  clampSize,
  loadPopupSize,
  savePopupSize,
  sizeAfterKey,
} from "../../../src/features/direct-messages/dmTabs/popupSize";
import { takeDraft } from "../../../src/features/messaging/draftStash";
import { Disposable } from "../../../src/lib/disposable";
import { setChannelMutesHost } from "../../../src/lib/prefs/channelMutes";
import { channelsStore, setActiveChannel } from "../../../src/stores/channels.store";
import { dmStore, type DmChannel } from "../../../src/stores/dm.store";
import { resetMessagesStore } from "../../../src/stores/messages.store";
import { setConnectionStatus } from "../../../src/stores/ui.store";
import { dmRecipient, makeDm } from "../../helpers/dmHarness";
import { makePopup, mountPopupPage } from "../../helpers/dmPopupHarness";
import { signInAs } from "../../helpers/message-actions-fixtures";
import { resetChannelsState } from "../../helpers/storeSeeds";
import "../../helpers/resizeObserverStub";

const MIRA = 50;
const mira = makeDm({ channelId: MIRA, recipient: dmRecipient(10, "Mira") });
const KEY = "owncord:settings:deckDmPopupSize:popup.example";

let page: HTMLElement;
let statusBar: HTMLElement;
let host: HTMLElement;
let owner: Disposable;
let popup: DmPopup;
const onOpenInMain = vi.fn<(dm: DmChannel) => void>();

const root = (): HTMLElement => host.querySelector<HTMLElement>("[data-testid=deck-dm-popup]")!;
const grip = (): HTMLElement =>
  root().querySelector<HTMLElement>("[data-testid=deck-dm-popup-grip]")!;
const edge = (): HTMLElement =>
  root().querySelector<HTMLElement>("[data-testid=deck-dm-popup-edge]")!;
const px = (v: string): number => parseFloat(v);
const size = (): { w: number; h: number } => ({
  w: px(root().style.width),
  h: px(root().style.height),
});

function setWindow(width: number, height: number): void {
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("innerHeight", height);
}

/** A pointer event jsdom builds as a mouse event, with the pointer's id. */
function pointer(type: string, x: number, y: number, id = 1): Event {
  const e = new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true });
  Object.defineProperty(e, "pointerId", { value: id });
  return e;
}

/** A pointer event on `el`: `[type, x, y]`, one after the other, of pointer `id`. */
function fire(el: HTMLElement, id: number, ...steps: Array<[string, number, number]>): void {
  for (const [type, x, y] of steps) el.dispatchEvent(pointer(type, x, y, id));
}

function press(key: string, shiftKey = false): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  grip().dispatchEvent(e);
  return e;
}

function openMira(): void {
  openTab(MIRA);
  popup.open(mira);
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  resetChannelsState();
  resetMessagesStore();
  signInAs("member");
  setChannelMutesHost("popup.example");
  resetOpenTabs();
  dmStore.setState(() => ({ channels: [mira] }));
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  setWindow(1280, 800);
  const where = mountPopupPage();
  ({ page, statusBar, host } = where);
  // jsdom lays nothing out: the status bar's top is the room above the bar, and the
  // popup's default box is centred on its anchor (the host): 460..840.
  statusBar.getBoundingClientRect = () =>
    ({ top: 740, bottom: 800, left: 0, right: 1280 }) as DOMRect;
  host.getBoundingClientRect = () => ({ top: 740, left: 600, width: 100, height: 40 }) as DOMRect;
  owner = new Disposable();
  popup = makePopup(where, owner, onOpenInMain);
});

afterEach(() => {
  owner.destroy();
  setConnectionStatus("disconnected");
  page.remove();
  takeDraft(MIRA);
  resetOpenTabs();
  setChannelMutesHost(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the size maths", () => {
  const bounds = { maxWidth: 1000, maxHeight: 600 };

  it("keeps a size between the default and the bounds", () => {
    expect(clampSize({ width: 100, height: 100 }, bounds)).toEqual(POPUP_DEFAULT);
    expect(clampSize({ width: 700.4, height: 500.6 }, bounds)).toEqual({ width: 700, height: 501 });
    expect(clampSize({ width: 5000, height: 5000 }, bounds)).toEqual({ width: 1000, height: 600 });
  });

  it("lets a window too small for the default win, so the popup stays on screen", () => {
    expect(clampSize(POPUP_DEFAULT, { maxWidth: 300, maxHeight: 200 })).toEqual({
      width: 300,
      height: FLOOR,
    });
  });

  it("never draws the popup below the floor, however short the window", () => {
    expect(clampSize(POPUP_DEFAULT, { maxWidth: -5, maxHeight: -5 })).toEqual({
      width: FLOOR,
      height: FLOOR,
    });
    expect(clampSize({ width: 10, height: 10 }, { maxWidth: 9000, maxHeight: 100 }).height).toBe(
      FLOOR,
    );
  });

  it("moves the corner with the arrows: Left and Up grow, Right and Down shrink, Home resets", () => {
    const big = { width: 600, height: 600 };
    expect(sizeAfterKey(big, "ArrowLeft", false).width).toBe(600 + STEP);
    expect(sizeAfterKey(big, "ArrowUp", true).height).toBe(600 + STEP_BIG);
    expect(sizeAfterKey(big, "ArrowRight", false).width).toBe(600 - STEP);
    expect(sizeAfterKey(big, "ArrowDown", true).height).toBe(600 - STEP_BIG);
    expect(sizeAfterKey(big, "Home", false)).toEqual(POPUP_DEFAULT);
  });

  it("reads a damaged pref as the default", () => {
    localStorage.setItem(KEY, JSON.stringify({ width: "wide", height: 500 }));
    expect(loadPopupSize()).toEqual(POPUP_DEFAULT);
    localStorage.setItem(KEY, "not json");
    expect(loadPopupSize()).toEqual(POPUP_DEFAULT);
  });
});

describe("the popup's size", () => {
  it("opens at 380 x 470 with a focusable separator and an edge handle", () => {
    openMira();
    expect(size()).toEqual({ w: 380, h: 470 });
    expect(grip().getAttribute("role")).toBe("separator");
    expect(grip().tabIndex).toBe(0);
    expect(grip().getAttribute("aria-label")).toBe("Resize the chat window");
    expect(grip().getAttribute("aria-valuetext")).toBe("380 by 470 pixels");
    expect(edge().getAttribute("aria-hidden")).toBe("true");
  });

  it("grows up and to the left when the corner is dragged, and keeps the right edge and the bar", () => {
    openMira();
    const right = px(root().style.left) + 380;
    const bottom = root().style.bottom;
    fire(grip(), 1, ["pointerdown", 500, 400], ["pointermove", 400, 340]);
    expect(size()).toEqual({ w: 480, h: 530 });
    expect(px(root().style.left) + size().w).toBe(right);
    expect(root().style.bottom).toBe(bottom);
    // Nothing is kept until the pointer is released.
    expect(localStorage.getItem(KEY)).toBeNull();
    fire(grip(), 1, ["pointerup", 400, 340]);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ width: 480, height: 530 });
  });

  it("changes only the height from the top edge", () => {
    openMira();
    fire(edge(), 1, ["pointerdown", 500, 400], ["pointermove", 380, 350], ["pointerup", 380, 350]);
    expect(size()).toEqual({ w: 380, h: 520 });
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ width: 380, height: 520 });
  });

  it("takes pointer capture and never shrinks below 380 x 470 or grows past the page", () => {
    openMira();
    const capture = vi.fn();
    grip().setPointerCapture = capture;
    fire(grip(), 7, ["pointerdown", 500, 400]);
    expect(capture).toHaveBeenCalledWith(7);
    fire(grip(), 7, ["pointermove", 900, 700]);
    expect(size()).toEqual({ w: 380, h: 470 });
    fire(grip(), 7, ["pointermove", -4000, -4000]);
    // The right edge (840) is fixed, so the width stops 8 px short of the left edge;
    // 740 (the bar) less the gap and the margin is the height.
    expect(size()).toEqual({ w: 840 - 8, h: 740 - 10 - 8 });
    // Another pointer's moves are not this drag's.
    fire(grip(), 8, ["pointermove", 500, 400]);
    expect(size()).toEqual({ w: 832, h: 722 });
  });

  it("keeps the right edge fixed at the biggest size, with the grip at the left margin", () => {
    openMira();
    const right = px(root().style.left) + 380;
    fire(grip(), 1, ["pointerdown", 500, 400], ["pointermove", -4000, 400]);
    expect(size().w).toBe(right - 8);
    expect(px(root().style.left)).toBe(8);
    expect(px(root().style.left) + size().w).toBe(right);
  });

  it("subtracts the top bar from the room", () => {
    document.documentElement.style.setProperty("--deck-top-measured", "40px");
    document.documentElement.style.setProperty("--deck-gap", "6px");
    try {
      openMira();
      fire(grip(), 1, ["pointerdown", 500, 400], ["pointermove", 500, -4000]);
      // 740 - 10 - 8 - (40 + 6 + 1)
      expect(size().h).toBe(675);
    } finally {
      document.documentElement.style.removeProperty("--deck-top-measured");
      document.documentElement.style.removeProperty("--deck-gap");
    }
  });

  it("resizes from the keyboard in 16 px steps, 64 px with Shift, and Home resets", () => {
    openMira();
    expect(press("ArrowLeft").defaultPrevented).toBe(true);
    expect(size()).toEqual({ w: 396, h: 470 });
    press("ArrowUp");
    expect(size()).toEqual({ w: 396, h: 486 });
    press("ArrowUp", true);
    press("ArrowLeft", true);
    expect(size()).toEqual({ w: 460, h: 550 });
    press("ArrowRight");
    press("ArrowDown", true);
    expect(size()).toEqual({ w: 444, h: 486 });
    expect(grip().getAttribute("aria-valuenow")).toBe("486");
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ width: 444, height: 486 });
    press("Home");
    expect(size()).toEqual({ w: 380, h: 470 });
    expect(localStorage.getItem(KEY)).toBeNull();
    // A key it does not own is left to the page.
    expect(press("a").defaultPrevented).toBe(false);
  });

  it("resets on a double-click on the grip", () => {
    savePopupSize({ width: 500, height: 600 });
    openMira();
    expect(size()).toEqual({ w: 500, h: 600 });
    grip().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(size()).toEqual({ w: 380, h: 470 });
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("writes a held key once down and once up, not on every repeat", () => {
    openMira();
    const write = vi.spyOn(Storage.prototype, "setItem");
    const sizeWrites = (): number =>
      write.mock.calls.filter(([k]) => String(k).includes("deckDmPopupSize")).length;
    const hold = (repeat: boolean): void => {
      grip().dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", repeat, bubbles: true, cancelable: true }),
      );
    };
    hold(false);
    hold(true);
    hold(true);
    expect(size().h).toBe(470 + 3 * 16);
    expect(sizeWrites()).toBe(1);
    grip().dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowUp", bubbles: true }));
    expect(sizeWrites()).toBe(2);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ width: 380, height: 518 });
    grip().dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowUp", bubbles: true }));
    expect(sizeWrites()).toBe(2);
  });

  it("never reports a value below its minimum, even in a window too short for 470 px", () => {
    setWindow(1280, 500);
    statusBar.getBoundingClientRect = () => ({ top: 400 }) as DOMRect;
    openMira();
    const now = size().h;
    expect(now).toBe(400 - 10 - 8);
    expect(grip().getAttribute("aria-valuenow")).toBe(String(now));
    expect(Number(grip().getAttribute("aria-valuemin"))).toBeLessThanOrEqual(now);
  });

  it("keeps a floor under the popup in a very short window", () => {
    statusBar.getBoundingClientRect = () => ({ top: 150 }) as DOMRect;
    openMira();
    expect(size().h).toBe(FLOOR);
    expect(root().style.maxHeight).toBe(`${FLOOR}px`);
  });

  it("writes a key press under the server it is on now, after a host switch with the popup open", () => {
    savePopupSize({ width: 500, height: 600 });
    openMira();
    setChannelMutesHost("other.example");
    press("ArrowUp");
    // The other server had no size: its 470 grows, the first server's 600 is not carried over.
    expect(
      JSON.parse(localStorage.getItem("owncord:settings:deckDmPopupSize:other.example")!),
    ).toEqual({
      width: 380,
      height: 486,
    });
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ width: 500, height: 600 });
  });

  it("is remembered per server, across minimise, reopen and a new popup", () => {
    savePopupSize({ width: 500, height: 600 });
    openMira();
    expect(size()).toEqual({ w: 500, h: 600 });
    popup.minimise();
    popup.open(mira);
    expect(size()).toEqual({ w: 500, h: 600 });
    // Another server has its own size.
    setChannelMutesHost("other.example");
    expect(loadPopupSize()).toEqual(POPUP_DEFAULT);
    setChannelMutesHost("popup.example");
    popup.destroy();
    const next = makePopup({ page, chatArea: page, statusBar, host }, owner, onOpenInMain);
    next.open(mira);
    expect(size()).toEqual({ w: 500, h: 600 });
    next.destroy();
  });

  it("leaves Open in the main chat as it was", () => {
    openMira();
    root().querySelector<HTMLButtonElement>("[data-testid=deck-dm-popup-main]")!.click();
    expect(onOpenInMain).toHaveBeenCalledWith(mira);
  });
});

describe("a window that shrinks below the saved size", () => {
  it("draws the popup inside the window and keeps the saved size, open", () => {
    savePopupSize({ width: 800, height: 700 });
    openMira();
    expect(size()).toEqual({ w: 800, h: 700 });
    setWindow(600, 500);
    statusBar.getBoundingClientRect = () => ({ top: 460 }) as DOMRect;
    window.dispatchEvent(new Event("resize"));
    expect(size()).toEqual({ w: 584, h: 460 - 10 - 8 });
    expect(px(root().style.left)).toBeGreaterThanOrEqual(8);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ width: 800, height: 700 });
    // Widening again brings the chosen size back.
    setWindow(1280, 800);
    statusBar.getBoundingClientRect = () => ({ top: 740 }) as DOMRect;
    window.dispatchEvent(new Event("resize"));
    expect(size()).toEqual({ w: 800, h: 700 });
  });

  it("re-clamps a minimised popup when it opens, and never writes the clamp", () => {
    savePopupSize({ width: 900, height: 700 });
    const stored = localStorage.getItem(KEY);
    openMira();
    popup.minimise();
    setWindow(700, 600);
    statusBar.getBoundingClientRect = () => ({ top: 560 }) as DOMRect;
    window.dispatchEvent(new Event("resize"));
    popup.open(mira);
    expect(size()).toEqual({ w: 684, h: 560 - 10 - 8 });
    expect(localStorage.getItem(KEY)).toBe(stored);
  });
});

describe("a drag the popup ends", () => {
  /** Starts a drag that has moved, and returns the size it drew. */
  function dragging(): { w: number; h: number } {
    fire(grip(), 1, ["pointerdown", 500, 400], ["pointermove", 400, 300]);
    return size();
  }

  /** The first pointer is still dragging: it moves on to 580 x 670, and its release keeps that. */
  function expectStillDragging(): void {
    fire(grip(), 1, ["pointermove", 300, 200]);
    expect(size()).toEqual({ w: 580, h: 670 });
    fire(grip(), 1, ["pointerup", 300, 200]);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ width: 580, height: 670 });
  }

  function expectEnded(): void {
    // No listener is left: a later move or release changes and writes nothing.
    const after = size();
    fire(grip(), 1, ["pointermove", 300, 200], ["pointerup", 300, 200]);
    expect(size()).toEqual(after);
    expect(localStorage.getItem(KEY)).toBeNull();
  }

  it("is dropped, not kept, when the popup is minimised mid-drag", () => {
    openMira();
    expect(dragging()).toEqual({ w: 480, h: 570 });
    popup.minimise();
    expectEnded();
    popup.open(mira);
    expect(size()).toEqual({ w: 380, h: 470 });
  });

  it("is dropped when the pointer is cancelled", () => {
    openMira();
    dragging();
    fire(grip(), 1, ["pointercancel", 400, 300]);
    expect(size()).toEqual({ w: 380, h: 470 });
    expectEnded();
  });

  it("is dropped when the capture is lost without a release", () => {
    openMira();
    dragging();
    fire(grip(), 1, ["lostpointercapture", 400, 300]);
    expect(size()).toEqual({ w: 380, h: 470 });
    expectEnded();
  });

  it("is not ended, kept or cancelled by another pointer's up, cancel or lost capture", () => {
    openMira();
    dragging();
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      grip().dispatchEvent(pointer(type, 100, 100, 2));
    }
    expect(localStorage.getItem(KEY)).toBeNull();
    expectStillDragging();
  });

  it("ignores a second pointerdown mid-drag, so it neither restarts nor stacks a drag", () => {
    openMira();
    dragging();
    fire(grip(), 2, ["pointerdown", 450, 350]);
    fire(edge(), 3, ["pointerdown", 450, 350]);
    fire(grip(), 2, ["pointermove", 400, 300]);
    expect(size()).toEqual({ w: 480, h: 570 });
    expectStillDragging();
  });

  it("a release keeps it once, and the capture that follows writes nothing more", () => {
    openMira();
    dragging();
    const write = vi.spyOn(Storage.prototype, "setItem");
    fire(grip(), 1, ["pointerup", 400, 300], ["lostpointercapture", 400, 300]);
    expect(write.mock.calls.filter(([k]) => String(k).includes("deckDmPopupSize"))).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ width: 480, height: 570 });
  });

  it("is dropped when the chat is closed or the popup is destroyed, with no write after", () => {
    openMira();
    dragging();
    const el = grip();
    const box = root();
    const drawn = box.style.width;
    popup.destroy();
    expect(popup.heldId()).toBeNull();
    el.dispatchEvent(pointer("pointermove", 300, 200));
    el.dispatchEvent(pointer("pointerup", 300, 200));
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(box.style.width).toBe(drawn);
  });

  it("is dropped when the chat moves to the main chat by its own button", () => {
    // The page's pick makes the DM the main chat's, which takes it from the popup.
    onOpenInMain.mockImplementation((dm) => setActiveChannel(dm.channelId));
    openMira();
    dragging();
    root().querySelector<HTMLButtonElement>("[data-testid=deck-dm-popup-main]")!.click();
    expect(onOpenInMain).toHaveBeenCalledWith(mira);
    channelsStore.flush();
    expect(popup.isExpanded()).toBe(false);
    expectEnded();
  });

  it("owns every listener it puts on the grip and the edge: all end with the popup", () => {
    const real = EventTarget.prototype.addEventListener;
    const seen: Array<{ target: EventTarget; type: string; signal: AbortSignal | undefined }> = [];
    vi.spyOn(EventTarget.prototype, "addEventListener").mockImplementation(function (
      this: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      seen.push({
        target: this,
        type,
        signal: typeof options === "object" ? options.signal : undefined,
      });
      real.call(this, type, listener, options);
    });
    openMira();
    dragging();
    const mine = (t: EventTarget): boolean => t === grip() || t === edge();
    const handles = seen.filter((c) => mine(c.target));
    expect(handles.map((c) => c.type)).toEqual(
      expect.arrayContaining(["pointermove", "pointerup", "pointercancel", "lostpointercapture"]),
    );
    popup.destroy();
    expect(handles.filter((c) => c.signal === undefined)).toEqual([]);
    expect(handles.filter((c) => c.signal?.aborted !== true)).toEqual([]);
  });
});
