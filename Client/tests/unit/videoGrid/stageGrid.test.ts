import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as mocks from "../../helpers/videoGridMocks";
import { useClassic, useDeckPhone } from "../../helpers/layoutMatrix";
import { expectNothingNew, useDeckCallPreview } from "../../helpers/deckGate";
import type { VideoGridComponent } from "../../../src/features/voice/videoGrid/VideoGrid";
import { packTiles, type PackTile } from "../../../src/features/voice/videoGrid/packLayout";
import { DECK_STRIP_SPACE } from "../../../src/features/voice/videoGrid/deckSpace";
import {
  box,
  fakeStream,
  installFullscreenApi,
  makeTileConfig,
  px,
  sizeRoot,
  useCallGrid,
  viewMenuRow,
} from "../../helpers/videoGridHarness";

vi.mock("@lib/ui/toast", () => mocks.uiToastMock());
vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());

/** The owner's window: the packer's box is 806 x 651 under the strip and dock. */
const W = 806;
const H = 757;
const BOX_H = 651;
const TOP = DECK_STRIP_SPACE;
const person = { userId: 99, label: "Ada", content: document.createElement("div") };

/** The packer's input with `focused` in focus: it pinned first, the rest Small. */
function focusInput(focused: number, ids: number[]): PackTile[] {
  const rest = ids.filter((id) => id !== focused);
  return [focused, ...rest].map((id, i) => ({
    id: i,
    aspect: 16 / 9,
    size: id === focused ? "medium" : "small",
    ...(id === focused ? { pinned: true } : {}),
  }));
}

describe("the Deck call view's stage", () => {
  let container: HTMLDivElement;
  let grid: VideoGridComponent;
  const { root, startCall, startDeckCall, ...call } = useCallGrid();
  const tile = (id: number) =>
    root().querySelector<HTMLElement>(`.video-cell[data-user-id='${id}']`)!;
  const staged = () => root().classList.contains("video-grid--stage");
  const layoutChecked = () =>
    root()
      .querySelector<HTMLElement>(".video-grid__layout [aria-checked='true']")
      ?.getAttribute("value");
  const sizeRadio = (id: number, size: string) =>
    tile(id).querySelector<HTMLElement>(`.video-tile-arrange [data-size='${size}']`)!;

  function addCameras(...ids: number[]): void {
    for (const id of ids) {
      grid.addStream(id, `user ${id}`, fakeStream(), makeTileConfig({ audioUserId: id }));
    }
  }

  /** A Deck call at `width` x `H` with cameras `ids`, the first on stage. */
  function stageCall(width: number, ids: number[]): void {
    sizeRoot(width, H);
    startDeckCall();
    addCameras(...ids);
    grid.setFocusedTile(ids[0]!);
  }

  /** Each video cell's parent and index among its siblings. */
  const places = (ids: number[]) =>
    ids.map((id) => {
      const el = tile(id);
      return [el.parentElement, [...el.parentElement!.children].indexOf(el)];
    });

  beforeEach(() => {
    container = call.container();
    grid = call.grid();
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
    sizeRoot(W, H);
    startCall();
    addCameras(2, 3);
    grid.setFocusedTile(2);
    expectNothingNew(root(), [".video-grid--stage"]);
  });

  it("Deck phone shows nothing new", () => {
    useDeckPhone();
    useDeckCallPreview();
    sizeRoot(W, H);
    startCall();
    addCameras(2, 3);
    grid.setFocusedTile(2);
    expectNothingNew(root(), [".video-grid--stage"]);
  });

  it("Grid (no tile focus) packs as today", () => {
    sizeRoot(W, H);
    startDeckCall();
    addCameras(2, 3, 4);
    expect(staged()).toBe(false);
    const rects = packTiles(
      W,
      BOX_H,
      [0, 1, 2].map((id) => ({ id, aspect: 16 / 9, size: "medium" as const })),
    );
    expect([2, 3, 4].map((id) => box(tile(id)))).toEqual(rects.map((r) => px(r, TOP)));
  });

  it("puts the focused tile on a 790 x 444 stage over a row of 191 x 127 tiles", () => {
    stageCall(W, [2, 3, 4, 5, 6]);
    expect(staged()).toBe(true);
    expect(box(tile(2))).toEqual(px({ x: 8, y: 36, w: 790, h: 444 }, TOP));
    for (const id of [3, 4, 5, 6]) {
      expect(box(tile(id)).slice(1)).toEqual([`${516 + TOP}px`, "191px", "127px"]);
    }
  });

  it("row order is the packer's input order", () => {
    stageCall(W, [2, 3, 4, 5, 6]);
    grid.setFocusedTile(4);
    const xs = [2, 3, 5, 6].map((id) => parseFloat(tile(id).style.left));
    expect(xs).toEqual([9, 208, 407, 606]);
  });

  it("avatars stay in the people strip during Stage, and the stage makes room for it", () => {
    sizeRoot(W, H);
    startDeckCall();
    grid.setPeople([person]);
    addCameras(2, 3);
    grid.setFocusedTile(2);
    const avatar = root().querySelector(".video-cell--avatar")!;
    expect(avatar.parentElement?.classList.contains("video-people-strip")).toBe(true);
    expect(staged()).toBe(true);
    expect(box(tile(2)).slice(2)).toEqual(["752px", "423px"]);
  });

  it("Show participant strip off: avatars are in the hidden people strip, as today", () => {
    sizeRoot(W, H);
    startDeckCall();
    grid.setPeople([person]);
    addCameras(2, 3);
    viewMenuRow(root(), "strip")!.click();
    grid.setFocusedTile(2);
    const strip = root().querySelector(".video-cell--avatar")!.parentElement!;
    expect(strip.classList.contains("video-people-strip")).toBe(true);
    expect(strip.hidden).toBe(true);
    expect(staged()).toBe(true);
    expect(box(tile(2))).toEqual(px({ x: 8, y: 36, w: 790, h: 444 }, TOP));
  });

  it("every video cell keeps its parent and its index across Stage and Grid", () => {
    sizeRoot(W, H);
    startDeckCall();
    addCameras(2, 3, 4);
    const before = places([2, 3, 4]);
    grid.setFocusedTile(3);
    expect(staged()).toBe(true);
    expect(places([2, 3, 4])).toEqual(before);
    grid.setFocusedTile(null);
    expect(places([2, 3, 4])).toEqual(before);
  });

  it.each([
    ["full screen", true],
    ["theatre", false],
  ])("%s takes over and gives back; Stage draws again", (_name, api) => {
    const fullscreen = api ? installFullscreenApi() : null;
    stageCall(W, [2, 3]);
    const control = tile(2).querySelector<HTMLElement>("[data-tile-control='fullscreen']")!;
    control.click();
    expect(
      fullscreen === null
        ? tile(2).classList.contains("video-cell--theatre")
        : fullscreen.fullscreenElement === tile(2),
    ).toBe(true);
    control.click();
    expect(tile(2).classList.contains("video-cell--theatre")).toBe(false);
    expect(staged()).toBe(true);
    expect(box(tile(2))).toEqual(px({ x: 8, y: 36, w: 790, h: 444 }, TOP));
    fullscreen?.restore();
  });

  it("Size on the stage tile ends tile focus, and the segment reads Grid", () => {
    stageCall(W, [2, 3]);
    expect(layoutChecked()).toBe("stage");
    expect(staged()).toBe(true);
    sizeRadio(2, "large").click();
    expect(staged()).toBe(false);
    expect(layoutChecked()).toBe("grid");
  });

  it("a size chosen on a row tile is back when Grid returns", () => {
    stageCall(W, [2, 3]);
    sizeRadio(3, "large").click();
    expect(staged()).toBe(true);
    grid.setFocusedTile(null);
    expect(sizeRadio(3, "large").getAttribute("aria-checked")).toBe("true");
  });

  it("the chrome drops: video-grid--stage is gone", () => {
    stageCall(W, [2, 3]);
    expect(staged()).toBe(true);
    grid.setExitVisible(false);
    expect(staged()).toBe(false);
  });

  describe("too many row tiles fall back to the packer", () => {
    it.each([
      [440, 4],
      [W, 7],
    ])("at %i px wide, %i row tiles lay out and one more falls back", (width, most) => {
      const ids = Array.from({ length: most + 1 }, (_, i) => i + 2);
      stageCall(width, ids);
      expect(staged()).toBe(true);
      const extra = most + 3;
      addCameras(extra);
      expect(staged()).toBe(false);
      const all = [...ids, extra];
      const rects = packTiles(width, BOX_H, focusInput(2, all));
      expect(all.map((id) => box(tile(id)))).toEqual(rects.map((r) => px(r, TOP)));
    });
  });

  it("a picture resize with the same shape schedules no re-pack while Stage is up", () => {
    stageCall(W, [2, 3]);
    expect(staged()).toBe(true);
    const frames = vi.spyOn(window, "requestAnimationFrame");
    const video = tile(2).querySelector("video")!;
    video.dispatchEvent(new Event("resize"));
    expect(frames).not.toHaveBeenCalled();
    Object.defineProperty(video, "videoWidth", { configurable: true, value: 640 });
    Object.defineProperty(video, "videoHeight", { configurable: true, value: 480 });
    video.dispatchEvent(new Event("resize"));
    expect(frames).toHaveBeenCalledTimes(1);
  });
});
