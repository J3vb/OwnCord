import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as mocks from "../../helpers/videoGridMocks";
import { useClassic, useDeckDesktop, useDeckPhone } from "../../helpers/layoutMatrix";
import { expectNothingNew, useDeckCallPreview } from "../../helpers/deckGate";
import type { VideoGridComponent } from "../../../src/features/voice/videoGrid/VideoGrid";
import { packTiles } from "../../../src/features/voice/videoGrid/packLayout";
import { CALL_BAR_SPACE } from "../../../src/features/voice/videoGrid/gridShared";
import { GRID_PAD } from "../../../src/features/voice/videoGrid/gridConstants";
import {
  BOTTOM_STRIP_PX,
  MIN_MAIN_PX,
  SIDE_STRIP_RATIO,
} from "../../../src/features/voice/videoGrid/gridPeopleStrip";
import { DECK_DOCK_SPACE, DECK_STRIP_SPACE } from "../../../src/features/voice/videoGrid/deckSpace";
import { fakeStream, makeTileConfig, useVideoGridHarness } from "../../helpers/videoGridHarness";

vi.mock("@lib/ui/toast", () => mocks.uiToastMock());
vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());

const CAMERA = 3;
const OTHER = 5;
const person = { userId: 9, label: "Ada", content: document.createElement("div") };

const controls = () => ({
  onMuteToggle: vi.fn(),
  onDeafenToggle: vi.fn(),
  onLeave: vi.fn(),
});

/** The grid root lays out at `width` x `height`; everything else at 0 x 0. */
function sizeRoot(width: number, height: number): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const size = this.matches("[data-testid='video-grid']")
      ? { width, height }
      : { width: 0, height: 0 };
    return { ...size, top: 0, left: 0, right: size.width, bottom: size.height } as DOMRect;
  });
}

/** One medium 16:9 tile packed into `width` x `height`, as the packer places it. */
function packedOne(width: number, height: number) {
  return packTiles(width, height, [{ id: 0, aspect: 16 / 9, size: "medium" }])[0]!;
}

const box = (el: HTMLElement) => [el.style.left, el.style.top, el.style.width, el.style.height];
const px = (r: { x: number; y: number; w: number; h: number }, top: number) => [
  `${r.x}px`,
  `${r.y + top}px`,
  `${r.w}px`,
  `${r.h}px`,
];

describe("the Deck call view's space and tab order", () => {
  let container: HTMLDivElement;
  let grid: VideoGridComponent;

  useVideoGridHarness((c, g) => {
    container = c;
    grid = g;
  });

  const root = () => container.querySelector<HTMLElement>("[data-testid='video-grid']")!;
  const tile = (id: number) =>
    root().querySelector<HTMLElement>(`.video-cell[data-user-id='${id}']`)!;
  const peopleStrip = () => root().querySelector<HTMLElement>(".video-people-strip");
  /** The root's children as names, in DOM (and tab) order. */
  const order = () =>
    [...root().children].map((el) => {
      if (el.classList.contains("video-grid__strip")) return "status strip";
      if (el.classList.contains("video-grid__views")) return "view bar";
      if (el.classList.contains("video-grid__controls")) return "dock";
      if (el.classList.contains("video-people-strip")) return "people strip";
      if (el.classList.contains("video-grid__cards")) return "cards";
      return `tile ${(el as HTMLElement).dataset["userId"]}`;
    });

  function startCall(): void {
    grid.setCallbacks({ callControls: controls(), onExitGrid: vi.fn() });
    grid.setExitVisible(true);
  }

  function startDeckCall(): void {
    useDeckDesktop();
    useDeckCallPreview();
    startCall();
  }

  const addCamera = (id: number) =>
    grid.addStream(id, `user ${id}`, fakeStream(), makeTileConfig({ audioUserId: id }));

  beforeEach(() => {
    localStorage.clear();
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    useClassic();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("Classic creates nothing new", () => {
    useClassic();
    useDeckCallPreview();
    sizeRoot(1333, 934);
    startCall();
    addCamera(CAMERA);
    expectNothingNew(root(), [".video-grid__strip"]);
    expect(order()).toEqual([`tile ${CAMERA}`, "view bar", "dock"]);
  });

  it("Deck phone shows nothing new", () => {
    useDeckPhone();
    useDeckCallPreview();
    startCall();
    addCamera(CAMERA);
    expectNothingNew(root(), [".video-grid__strip"]);
    expect(order()[0]).toBe(`tile ${CAMERA}`);
  });

  describe("the trailing run new tiles go before", () => {
    it("Classic: the View bar, the dock and the people strip trail; tiles do not", () => {
      useClassic();
      sizeRoot(1333, 934);
      startCall();
      grid.setPeople([person]);
      addCamera(CAMERA);
      addCamera(OTHER);
      expect(order()).toEqual([
        `tile ${CAMERA}`,
        `tile ${OTHER}`,
        "people strip",
        "view bar",
        "dock",
      ]);
    });

    it("Deck: the dock and the people strip trail; the status strip leads", () => {
      sizeRoot(1333, 934);
      startDeckCall();
      grid.setPeople([person]);
      addCamera(CAMERA);
      addCamera(OTHER);
      expect(order()).toEqual([
        "status strip",
        `tile ${CAMERA}`,
        `tile ${OTHER}`,
        "people strip",
        "dock",
      ]);
    });
  });

  it("Classic: top 0, bottom CALL_BAR_SPACE", () => {
    useClassic();
    sizeRoot(1333, 934);
    startCall();
    addCamera(CAMERA);
    expect(box(tile(CAMERA))).toEqual(px(packedOne(1333, 934 - CALL_BAR_SPACE), 0));
  });

  it("Deck: top 38, bottom 68", () => {
    expect([DECK_STRIP_SPACE, DECK_DOCK_SPACE]).toEqual([38, 68]);
    sizeRoot(1333, 934);
    startDeckCall();
    addCamera(CAMERA);
    const usable = 934 - DECK_STRIP_SPACE - DECK_DOCK_SPACE;
    expect(box(tile(CAMERA))).toEqual(px(packedOne(1333, usable), DECK_STRIP_SPACE));
  });

  it("packed tiles start at DECK_STRIP_SPACE + GRID_PAD", () => {
    sizeRoot(1333, 500);
    startDeckCall();
    addCamera(CAMERA);
    expect(tile(CAMERA).style.top).toBe(`${DECK_STRIP_SPACE + GRID_PAD}px`);
  });

  it("the side people strip's top is offset by DECK_STRIP_SPACE", () => {
    sizeRoot(1333, 480);
    startDeckCall();
    grid.setPeople([person]);
    addCamera(CAMERA);
    const strip = root().querySelector<HTMLElement>(".video-people-strip--side")!;
    expect(strip.style.top).toBe(`${DECK_STRIP_SPACE}px`);
    expect(strip.style.height).toBe(`${480 - DECK_STRIP_SPACE - DECK_DOCK_SPACE}px`);
  });

  it("the bottom people strip sits just above the dock's room", () => {
    sizeRoot(1333, 934);
    startDeckCall();
    grid.setPeople([person]);
    addCamera(CAMERA);
    const strip = root().querySelector<HTMLElement>(".video-people-strip")!;
    expect(strip.classList.contains("video-people-strip--side")).toBe(false);
    const bottom = parseFloat(strip.style.top) + parseFloat(strip.style.height);
    expect(bottom).toBe(934 - DECK_DOCK_SPACE);
    expect(parseFloat(strip.style.top)).toBeGreaterThan(DECK_STRIP_SPACE);
  });

  describe("the people strip measures the tiles' height under the status strip", () => {
    it("takes the side once the tiles' height under the strip is wide enough, though the root's is not", () => {
      const [w, h] = [1333, 570];
      expect(w / h).toBeLessThanOrEqual(SIDE_STRIP_RATIO);
      expect(w / (h - DECK_STRIP_SPACE)).toBeGreaterThan(SIDE_STRIP_RATIO);
      sizeRoot(w, h);
      startDeckCall();
      grid.setPeople([person]);
      addCamera(CAMERA);
      expect(peopleStrip()?.classList.contains("video-people-strip--side")).toBe(true);
    });

    it("Classic at the same size keeps the strip at the bottom", () => {
      useClassic();
      sizeRoot(1333, 570);
      startCall();
      grid.setPeople([person]);
      addCamera(CAMERA);
      expect(peopleStrip()?.classList.contains("video-people-strip--side")).toBe(false);
    });

    it("leaves the people in the main area when the strip's room would cut the tiles under MIN_MAIN_PX", () => {
      const [w, h] = [700, 360];
      expect(w / (h - DECK_STRIP_SPACE)).toBeLessThanOrEqual(SIDE_STRIP_RATIO);
      expect(h - DECK_DOCK_SPACE - BOTTOM_STRIP_PX).toBeGreaterThanOrEqual(MIN_MAIN_PX);
      expect(h - DECK_STRIP_SPACE - DECK_DOCK_SPACE - BOTTOM_STRIP_PX).toBeLessThan(MIN_MAIN_PX);
      sizeRoot(w, h);
      startDeckCall();
      grid.setPeople([person]);
      addCamera(CAMERA);
      expect(peopleStrip()).toBeNull();
    });

    it("Classic at that size has the room for a bottom strip", () => {
      useClassic();
      sizeRoot(700, 360);
      startCall();
      grid.setPeople([person]);
      addCamera(CAMERA);
      expect(peopleStrip()?.classList.contains("video-people-strip--side")).toBe(false);
    });
  });

  it("keeps the View bar out of the way of a narrow Deck call: no views-above", () => {
    sizeRoot(600, 700);
    startDeckCall();
    addCamera(CAMERA);
    expect(root().classList.contains("video-grid--views-above")).toBe(false);
    const usable = 700 - DECK_STRIP_SPACE - DECK_DOCK_SPACE;
    expect(box(tile(CAMERA))).toEqual(px(packedOne(600, usable), DECK_STRIP_SPACE));
  });

  describe("edge cases", () => {
    it("a tile arriving at a root of only the strip and the dock goes between them, in tab order too", () => {
      startDeckCall();
      expect(order()).toEqual(["status strip", "dock"]);
      addCamera(CAMERA);
      expect(order()).toEqual(["status strip", `tile ${CAMERA}`, "dock"]);
      const stripControls = root().querySelectorAll(".video-grid__strip button");
      const lastStripControl = stripControls[stripControls.length - 1]!;
      const tileControl = tile(CAMERA).querySelector("button")!;
      const dockControl = root().querySelector(".video-grid__controls button")!;
      const follows = Node.DOCUMENT_POSITION_FOLLOWING;
      expect(lastStripControl.compareDocumentPosition(tileControl) & follows).toBeTruthy();
      expect(tileControl.compareDocumentPosition(dockControl) & follows).toBeTruthy();
    });

    it("an audio-only call lays its cards out by CSS under the Deck root's padding", () => {
      sizeRoot(1333, 934);
      startDeckCall();
      grid.setPeople([person]);
      expect(root().classList.contains("video-grid--cards")).toBe(true);
      expect(root().classList.contains("video-grid--deck")).toBe(true);
      expect(order()).toEqual(["status strip", "cards", "dock"]);
    });
  });
});
