import { describe, it, expect, vi, afterEach } from "vitest";
import {
  bindTouchZoom,
  bindVideoZoom,
  createZoomPan,
  DOUBLE_TAP_MS,
  SWIPE_CLOSE,
  SWIPE_STEP,
  type ZoomPanOptions,
} from "../../src/lib/ui/zoomPan";

function view(overrides: Partial<ZoomPanOptions> = {}) {
  const apply = vi.fn();
  const onDrag = vi.fn();
  const zp = createZoomPan({
    min: 0.5,
    max: 10,
    apply,
    centre: () => ({ x: 100, y: 100 }),
    onDrag,
    ...overrides,
  });
  return { zp, apply, onDrag };
}

const wheel = (deltaY: number, x = 100, y = 100, init: WheelEventInit = {}): WheelEvent =>
  new WheelEvent("wheel", {
    deltaY,
    clientX: x,
    clientY: y,
    bubbles: true,
    cancelable: true,
    ...init,
  });
const mouse = (type: string, x: number, y: number, init: MouseEventInit = {}): MouseEvent =>
  new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true, ...init });
/** A touch pointer event at a given time (ms). */
function touch(type: string, id: number, x: number, y: number, at = 0): MouseEvent {
  const e = mouse(type, x, y);
  Object.defineProperty(e, "pointerId", { value: id });
  Object.defineProperty(e, "pointerType", { value: "touch" });
  Object.defineProperty(e, "timeStamp", { value: at });
  return e;
}

describe("createZoomPan", () => {
  it("draws nothing until the view changes", () => {
    const { apply } = view();
    expect(apply).not.toHaveBeenCalled();
  });

  it("zooms one wheel notch in or out by 15 % of the scale", () => {
    const { zp, apply } = view();
    zp.wheel(wheel(-1));
    expect(zp.scale).toBeCloseTo(1.15);
    expect(apply).toHaveBeenLastCalledWith("translate(0px, 0px) scale(1.15)");
    zp.wheel(wheel(1));
    expect(zp.scale).toBeCloseTo(1.15 * 0.85);
  });

  it("keeps the point under the pointer where it is", () => {
    const { zp } = view();
    zp.zoomAt(3, 150, 80);
    expect(zp.scale).toBe(3);
    expect(zp.x).toBe(-100);
    expect(zp.y).toBe(40);
  });

  it("clamps the scale to its range", () => {
    const { zp } = view({ min: 1, max: 2 });
    zp.setScale(5);
    expect(zp.scale).toBe(2);
    zp.setScale(0.2);
    expect(zp.scale).toBe(1);
    zp.zoomAt(9, 100, 100);
    expect(zp.scale).toBe(2);
  });

  it("without bounds, pans freely", () => {
    const { zp } = view();
    zp.zoomAt(2, 300, 100);
    expect(zp.x).toBe(-200);
  });

  it("with bounds, never pans an edge into view", () => {
    const { zp } = view({ bounds: () => ({ width: 200, height: 100 }) });
    zp.zoomAt(2, 1000, -1000);
    expect(zp.x).toBe(-100);
    expect(zp.y).toBe(50);
    zp.setScale(1);
    expect(zp.x).toBe(0);
    expect(zp.y).toBe(0);
  });

  it("pans by the pointer's travel while zoomed in", () => {
    const { zp, apply, onDrag } = view();
    zp.setScale(2);
    const target = document.createElement("div");
    document.body.appendChild(target);
    const down = mouse("mousedown", 10, 10);
    target.dispatchEvent(down);
    expect(zp.press(down)).toBe(true);
    expect(onDrag).toHaveBeenLastCalledWith(true);
    document.dispatchEvent(mouse("mousemove", 40, 30));
    expect(zp.x).toBe(30);
    expect(zp.y).toBe(20);
    expect(apply).toHaveBeenLastCalledWith("translate(30px, 20px) scale(2)");
    document.dispatchEvent(mouse("mouseup", 40, 30));
    expect(onDrag).toHaveBeenLastCalledWith(false);
    document.dispatchEvent(mouse("mousemove", 90, 90));
    expect(zp.x).toBe(30);
    target.remove();
  });

  it("does not pan at or near 1x", () => {
    const { zp, onDrag } = view();
    zp.setScale(1.1);
    expect(zp.press(mouse("mousedown", 0, 0))).toBe(false);
    expect(onDrag).not.toHaveBeenCalled();
  });

  it("tells a click from a drag by 5 px", () => {
    const { zp } = view();
    zp.press(mouse("mousedown", 10, 10));
    expect(zp.movedSincePress(15, 5)).toBe(false);
    expect(zp.movedSincePress(16, 10)).toBe(true);
    expect(zp.movedSincePress(10, 4)).toBe(true);
  });

  it("reset ends a drag and goes back to 1x, centred", () => {
    const { zp, apply, onDrag } = view();
    zp.zoomAt(4, 130, 130);
    zp.press(mouse("mousedown", 0, 0));
    zp.reset();
    expect(onDrag).toHaveBeenLastCalledWith(false);
    expect(apply).toHaveBeenLastCalledWith("translate(0px, 0px) scale(1)");
    document.dispatchEvent(mouse("mousemove", 50, 50));
    expect(zp.x).toBe(0);
  });

  it("cancelDrag with no drag does nothing", () => {
    const { zp, onDrag } = view();
    zp.cancelDrag();
    expect(onDrag).not.toHaveBeenCalled();
  });
});

describe("bindVideoZoom", () => {
  let ctl: AbortController;
  afterEach(() => {
    ctl.abort();
    document.body.replaceChildren();
  });

  function host() {
    const el = document.createElement("div");
    const select = document.createElement("button");
    select.className = "video-cell-select";
    const other = document.createElement("button");
    el.append(select, other);
    document.body.appendChild(el);
    Object.defineProperty(el, "clientWidth", { value: 400 });
    Object.defineProperty(el, "clientHeight", { value: 200 });
    el.getBoundingClientRect = () => new DOMRect(0, 0, 400, 200);
    ctl = new AbortController();
    const zp = bindVideoZoom(el, ctl.signal);
    return { el, select, other, zp };
  }

  it("zooms on Ctrl + wheel only, and keeps a plain wheel for scrolling", () => {
    const { el, zp } = host();
    const plain = wheel(-1, 200, 100);
    el.dispatchEvent(plain);
    expect(zp.scale).toBe(1);
    expect(plain.defaultPrevented).toBe(false);

    const ctrl = wheel(-1, 200, 100, { ctrlKey: true });
    el.dispatchEvent(ctrl);
    expect(ctrl.defaultPrevented).toBe(true);
    expect(zp.scale).toBeCloseTo(1.15);
    expect(el.style.getPropertyValue("--video-scale")).toBe(String(zp.scale));
    expect(el.style.getPropertyValue("--video-pan")).toBe("0px 0px");
    expect(el.classList.contains("video-zoomed")).toBe(true);
  });

  it("zooms towards the pointer as shown, after a pan", () => {
    const { el, zp } = host();
    zp.zoomAt(2, 300, 100);
    expect(zp.x).toBe(-100);
    el.dispatchEvent(wheel(-1, 300, 100, { ctrlKey: true }));
    // The pointer is 200 px right of the shown centre (100 left of the box's).
    expect(zp.x).toBeCloseTo(-100 - 200 * 0.15);
  });

  it("drops its variables and class back at 1x", () => {
    const { el, zp } = host();
    zp.setScale(2);
    expect(el.classList.contains("video-zoomed")).toBe(true);
    expect(el.classList.contains("video-zoomed-pixel")).toBe(false);
    zp.setScale(3);
    expect(el.classList.contains("video-zoomed-pixel")).toBe(true);
    zp.setScale(2.5);
    expect(el.classList.contains("video-zoomed-pixel")).toBe(false);
    zp.setScale(4);
    expect(el.classList.contains("video-zoomed-pixel")).toBe(true);
    zp.reset();
    expect(el.style.getPropertyValue("--video-scale")).toBe("");
    expect(el.style.getPropertyValue("--video-pan")).toBe("");
    expect(el.classList.contains("video-zoomed-pixel")).toBe(false);
    expect(el.classList.contains("video-zoomed")).toBe(false);
  });

  it("a drag that pans is no click; a still press is", () => {
    const { el, select, zp } = host();
    const clicks = vi.fn();
    select.addEventListener("click", clicks);
    zp.setScale(2);

    select.dispatchEvent(mouse("mousedown", 100, 100));
    expect(el.classList.contains("video-panning")).toBe(true);
    document.dispatchEvent(mouse("mousemove", 140, 100));
    document.dispatchEvent(mouse("mouseup", 140, 100));
    select.dispatchEvent(mouse("click", 140, 100));
    expect(clicks).not.toHaveBeenCalled();
    expect(zp.x).toBe(40);
    expect(el.classList.contains("video-panning")).toBe(false);

    select.dispatchEvent(mouse("mousedown", 100, 100));
    document.dispatchEvent(mouse("mouseup", 100, 100));
    select.dispatchEvent(mouse("click", 100, 100));
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it("never pans from the host's own controls or a secondary button", () => {
    const { el, other, select, zp } = host();
    zp.setScale(2);
    const onControl = mouse("mousedown", 10, 10);
    other.dispatchEvent(onControl);
    expect(onControl.defaultPrevented).toBe(false);
    select.dispatchEvent(mouse("mousedown", 10, 10, { button: 2 }));
    expect(el.classList.contains("video-panning")).toBe(false);
  });

  it("a click at 1x passes through", () => {
    const { select } = host();
    const clicks = vi.fn();
    select.addEventListener("click", clicks);
    select.dispatchEvent(mouse("mousedown", 10, 10));
    select.dispatchEvent(mouse("click", 50, 10));
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it("two fingers on the picture pinch it; fingers on its controls do not", () => {
    const { el, select, other, zp } = host();
    other.dispatchEvent(touch("pointerdown", 1, 190, 100));
    other.dispatchEvent(touch("pointerdown", 2, 210, 100));
    other.dispatchEvent(touch("pointermove", 2, 230, 100));
    expect(zp.scale).toBe(1);
    other.dispatchEvent(touch("pointerup", 1, 190, 100));
    other.dispatchEvent(touch("pointerup", 2, 230, 100));

    select.dispatchEvent(touch("pointerdown", 3, 190, 100));
    select.dispatchEvent(touch("pointerdown", 4, 210, 100));
    select.dispatchEvent(touch("pointermove", 4, 230, 100));
    expect(zp.scale).toBeCloseTo(2);
    expect(el.classList.contains("video-zoomed")).toBe(true);
  });

  function tap(target: Element, x: number, at: number): { click: MouseEvent } {
    target.dispatchEvent(touch("pointerdown", 9, x, 100, at));
    target.dispatchEvent(touch("pointerup", 9, x, 100, at + 40));
    const click = mouse("click", x, 100);
    Object.defineProperty(click, "timeStamp", { value: at + 50 });
    target.dispatchEvent(click);
    return { click };
  }

  it("a double tap on a zoomed-in picture goes back to 1x and keeps its clicks", () => {
    const { el, select, zp } = host();
    const clicks = vi.fn();
    const fullscreen = vi.fn();
    select.addEventListener("click", clicks);
    el.addEventListener("dblclick", fullscreen);
    zp.setScale(3);
    tap(select, 200, 1000);
    expect(zp.scale).toBe(3);
    const second = tap(select, 210, 1000 + DOUBLE_TAP_MS - 60);
    expect(zp.scale).toBe(1);
    expect(second.click.defaultPrevented).toBe(true);
    const dbl = mouse("dblclick", 210, 100);
    Object.defineProperty(dbl, "timeStamp", { value: 1000 + DOUBLE_TAP_MS });
    select.dispatchEvent(dbl);
    expect(fullscreen).not.toHaveBeenCalled();
    // Only the first tap's click went through, to a picture still zoomed in.
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it("leaves a double tap at 1x, slow taps and the end of a pinch alone", () => {
    const { select, zp } = host();
    const clicks = vi.fn();
    select.addEventListener("click", clicks);
    tap(select, 200, 0);
    tap(select, 200, 100);
    expect(clicks).toHaveBeenCalledTimes(2);

    zp.setScale(3);
    tap(select, 200, 5000);
    tap(select, 200, 5000 + DOUBLE_TAP_MS + 50);
    expect(zp.scale).toBe(3);

    // A pinch's last finger lifting still is no tap.
    select.dispatchEvent(touch("pointerdown", 1, 190, 100, 9000));
    select.dispatchEvent(touch("pointerdown", 2, 210, 100, 9000));
    select.dispatchEvent(touch("pointerup", 2, 210, 100, 9050));
    select.dispatchEvent(touch("pointerup", 1, 190, 100, 9060));
    tap(select, 190, 9100);
    expect(zp.scale).toBeGreaterThan(1);
  });

  it("a pinch that stops short of panning settles at 1x", () => {
    const { select, zp } = host();
    select.dispatchEvent(touch("pointerdown", 1, 190, 100));
    select.dispatchEvent(touch("pointerdown", 2, 210, 100));
    select.dispatchEvent(touch("pointermove", 2, 211, 100));
    expect(zp.scale).toBeGreaterThan(1);
    select.dispatchEvent(touch("pointerup", 2, 211, 100));
    select.dispatchEvent(touch("pointerup", 1, 190, 100));
    expect(zp.scale).toBe(1);
  });

  it("after a reset, a tap on a control still clicks, and a control's finger is no tap", () => {
    const { select, other, zp } = host();
    const controlClicks = vi.fn();
    other.addEventListener("click", controlClicks);
    zp.setScale(3);
    // A lift from a finger that went down on a control ends nothing.
    select.dispatchEvent(touch("pointerdown", 1, 200, 100, 0));
    other.dispatchEvent(touch("pointerdown", 2, 20, 100, 10));
    other.dispatchEvent(touch("pointerup", 2, 20, 100, 20));
    select.dispatchEvent(touch("pointermove", 1, 260, 100, 30));
    select.dispatchEvent(touch("pointerup", 1, 260, 100, 40));
    tap(select, 200, 1000);
    tap(select, 200, 1100);
    expect(zp.scale).toBe(1);
    const click = mouse("click", 20, 100);
    Object.defineProperty(click, "timeStamp", { value: 1200 });
    other.dispatchEvent(click);
    expect(controlClicks).toHaveBeenCalledTimes(1);
  });

  it("stops listening and ends a drag when its signal aborts", () => {
    const { el, select, zp } = host();
    zp.setScale(2);
    select.dispatchEvent(mouse("mousedown", 0, 0));
    ctl.abort();
    expect(el.classList.contains("video-panning")).toBe(false);
    el.dispatchEvent(wheel(-1, 0, 0, { ctrlKey: true }));
    expect(zp.scale).toBe(2);
  });
});

describe("bindTouchZoom", () => {
  function finger(type: string, id: number, x: number, y: number, pointerType = "touch"): Event {
    const e = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true });
    Object.defineProperty(e, "pointerId", { value: id });
    Object.defineProperty(e, "pointerType", { value: pointerType });
    return e;
  }

  function setup() {
    const { zp } = view();
    const el = document.createElement("div");
    const owner = new AbortController();
    bindTouchZoom(el, zp, owner.signal);
    return { zp, el, owner };
  }

  it("two fingers moving apart zoom in by the change in their distance", () => {
    const { zp, el } = setup();
    el.dispatchEvent(finger("pointerdown", 1, 90, 100));
    el.dispatchEvent(finger("pointerdown", 2, 110, 100));
    el.dispatchEvent(finger("pointermove", 2, 130, 100));
    // 20 px apart became 40 px: twice the scale.
    expect(zp.scale).toBeCloseTo(2);
  });

  it("one finger pans only once zoomed in", () => {
    const { zp, el } = setup();
    el.dispatchEvent(finger("pointerdown", 1, 100, 100));
    el.dispatchEvent(finger("pointermove", 1, 140, 100));
    expect(zp.x).toBe(0);
    el.dispatchEvent(finger("pointerup", 1, 140, 100));

    zp.setScale(3);
    el.dispatchEvent(finger("pointerdown", 1, 100, 100));
    el.dispatchEvent(finger("pointermove", 1, 140, 90));
    expect(zp.x).toBe(40);
    expect(zp.y).toBe(-10);
  });

  it("lifting one finger of a pinch ends it, and a mouse never pinches", () => {
    const { zp, el } = setup();
    el.dispatchEvent(finger("pointerdown", 1, 90, 100));
    el.dispatchEvent(finger("pointerdown", 2, 110, 100));
    el.dispatchEvent(finger("pointerup", 2, 110, 100));
    el.dispatchEvent(finger("pointermove", 1, 50, 100));
    expect(zp.scale).toBe(1);

    el.dispatchEvent(finger("pointerdown", 7, 90, 100, "mouse"));
    el.dispatchEvent(finger("pointermove", 7, 200, 100, "mouse"));
    expect(zp.scale).toBe(1);
    expect(zp.x).toBe(0);
  });

  function swipeSetup() {
    const { zp } = view();
    const el = document.createElement("div");
    const step = vi.fn();
    const close = vi.fn();
    bindTouchZoom(el, zp, new AbortController().signal, { step, close });
    const swipe = (dx: number, dy: number, end = "pointerup", id = 1): void => {
      el.dispatchEvent(finger("pointerdown", id, 200, 200));
      el.dispatchEvent(finger("pointermove", id, 200 + dx / 2, 200 + dy / 2));
      el.dispatchEvent(finger(end, id, 200 + dx, 200 + dy));
    };
    return { zp, el, step, close, swipe };
  }

  it("a sideways swipe at 1x steps: left is next, right is previous", () => {
    const { zp, step, close, swipe } = swipeSetup();
    swipe(-SWIPE_STEP, 10);
    expect(step).toHaveBeenLastCalledWith(1);
    swipe(SWIPE_STEP + 40, -20);
    expect(step).toHaveBeenLastCalledWith(-1);
    expect(step).toHaveBeenCalledTimes(2);
    expect(close).not.toHaveBeenCalled();
    expect(zp.x).toBe(0);
  });

  it("a swipe up or down at 1x closes", () => {
    const { step, close, swipe } = swipeSetup();
    swipe(10, SWIPE_CLOSE);
    swipe(-5, -SWIPE_CLOSE - 50);
    expect(close).toHaveBeenCalledTimes(2);
    expect(step).not.toHaveBeenCalled();
  });

  it("a short, diagonal or cancelled swipe does nothing", () => {
    const { step, close, swipe } = swipeSetup();
    swipe(-(SWIPE_STEP - 1), 0);
    swipe(0, SWIPE_CLOSE - 1);
    // Diagonal: as far down as sideways.
    swipe(-120, 100);
    swipe(-120, 0, "pointercancel");
    expect(step).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("no swipe once zoomed in, after a pinch, or from a mouse", () => {
    const { zp, el, step, close, swipe } = swipeSetup();
    zp.setScale(3);
    // It pans by the move (half way), the lift does not step.
    swipe(-120, 0);
    expect(zp.x).toBe(-60);
    zp.reset();

    // Pinch out and back to 1x, then lift both fingers far apart.
    el.dispatchEvent(finger("pointerdown", 1, 190, 200));
    el.dispatchEvent(finger("pointerdown", 2, 210, 200));
    el.dispatchEvent(finger("pointermove", 2, 230, 200));
    el.dispatchEvent(finger("pointermove", 2, 210, 200));
    el.dispatchEvent(finger("pointerup", 2, 210, 200));
    el.dispatchEvent(finger("pointerup", 1, 40, 200));

    el.dispatchEvent(finger("pointerdown", 7, 200, 200, "mouse"));
    el.dispatchEvent(finger("pointerup", 7, 40, 200, "mouse"));
    expect(step).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("stops listening when its signal aborts", () => {
    const { zp, el, owner } = setup();
    owner.abort();
    el.dispatchEvent(finger("pointerdown", 1, 90, 100));
    el.dispatchEvent(finger("pointerdown", 2, 110, 100));
    el.dispatchEvent(finger("pointermove", 2, 130, 100));
    expect(zp.scale).toBe(1);
  });
});
