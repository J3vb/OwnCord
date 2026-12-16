/**
 * Video grid sizing: each tile in the grid layout takes the place and size
 * `packTiles` gives it, drawn in the shape of its own picture.
 */
import { isPhoneLayout } from "@lib/ui/bottomSheet";
import { SURFACE_RESIZE_EVENT } from "@lib/voice/videoSurface";
import {
  CALL_BAR_SPACE_PHONE,
  CALL_BAR_SPACE_VIEWS_ABOVE,
  VIEWS_ABOVE_PX,
  sizeOf,
  type CellEntry,
} from "./gridShared";
import { packTiles, type PackRect, type PackTile, type TileSize } from "./packLayout";
import type { GridState, GridApi } from "./gridState";
import { createPeopleStrip, isAvatarCell } from "./gridPeopleStrip";
import { createGridCards } from "./gridCards";
import { bottomSpaceOf, topSpaceOf } from "./deckSpace";
import { stagePack, type StageBox } from "./stageLayout";

/** The shape of a tile whose picture has no size yet, and of an avatar tile. */
const DEFAULT_ASPECT = 16 / 9;

/** A picture whose shape moved less than this share is not worth a re-pack. */
const ASPECT_TOLERANCE = 0.02;

/** The size a tile takes: the viewer's choice, else a screen share is large
 *  and anything else medium. */
export function tileSizeOf(entry: CellEntry | undefined, choice?: TileSize): TileSize {
  if (choice !== undefined) return choice;
  return entry?.config?.isScreenshare === true ? "large" : "medium";
}

/** Width over height of what a video shows, or the default before it has a size. */
export function aspectOf(video: HTMLVideoElement): number {
  const { width, height } = sizeOf(video);
  return width > 0 && height > 0 ? width / height : DEFAULT_ASPECT;
}

/** Whether `next` differs from `last` by more than the tolerance. */
export function aspectMoved(last: number | undefined, next: number): boolean {
  return last === undefined || Math.abs(next - last) / last > ASPECT_TOLERANCE;
}

export function createGridSizing(st: GridState, api: GridApi) {
  /** The aspect each tile was last packed with. */
  const packedAspect = new WeakMap<HTMLElement, number>();
  const peopleStrip = createPeopleStrip(st, api);
  const cards = createGridCards(st, api, peopleStrip.keepFocus);

  /** The room the call view's control bar takes below the tiles. */
  function barSpaceOf(viewsAbove: boolean): number {
    if (st.callBar === null) return 0;
    if (isPhoneLayout()) return CALL_BAR_SPACE_PHONE;
    return viewsAbove ? CALL_BAR_SPACE_VIEWS_ABOVE : bottomSpaceOf(st);
  }

  /** Too narrow for the View button beside the control bar, it stacks above
   *  it; the Deck status strip is on top instead. */
  function viewsAboveIn(cw: number): boolean {
    if (st.callBar === null || st.deckChrome !== null || isPhoneLayout()) return false;
    return cw > 0 && cw <= VIEWS_ABOVE_PX;
  }

  /** The shown tiles in layout order, with what the packer needs of each. */
  function packInput(shown: readonly HTMLDivElement[]): { el: HTMLDivElement; tile: PackTile }[] {
    const byEl = new Map<HTMLElement, [number, CellEntry]>();
    for (const [tileId, entry] of st.cells) byEl.set(entry.el, [tileId, entry]);
    // Pinned tiles go first, in the order they were pinned.
    const pinOrder = [...st.pinned];
    const rankOf = (el: HTMLElement): number => {
      const tileId = byEl.get(el)?.[0];
      const rank = tileId === undefined ? -1 : pinOrder.indexOf(tileId);
      return rank < 0 ? pinOrder.length : rank;
    };
    const ordered = shown.toSorted((a, b) => rankOf(a) - rankOf(b));
    return ordered.map((el, id) => {
      const [tileId, entry] = byEl.get(el) ?? [undefined, undefined];
      const aspect = entry === undefined ? DEFAULT_ASPECT : aspectOf(entry.video);
      const chosen = tileId === undefined ? undefined : st.tileSizes.get(tileId);
      // An avatar tile left in the packed area keeps to the others' size in focus.
      const size =
        entry === undefined && st.focusedTileId !== null ? "small" : tileSizeOf(entry, chosen);
      const pinned = tileId !== undefined && st.pinned.has(tileId);
      return { el, tile: { id, aspect, size, ...(pinned ? { pinned } : {}) } };
    });
  }

  /** With no camera or screen share on show, the people are compact cards
   *  side by side in their own box, laid out by CSS: true when it drew them
   *  so. Otherwise the box gives its cards back for the strip or the packer. */
  function seatCards(shown: readonly HTMLDivElement[]): boolean {
    const on = shown.length > 0 && shown.every(isAvatarCell);
    st.root?.classList.toggle("video-grid--cards", on);
    if (!on) {
      cards.dissolve();
      return false;
    }
    st.stripInUse = false;
    peopleStrip.dissolve();
    st.root?.classList.remove("video-grid--packed");
    cards.seat(shown);
    return true;
  }

  /** Under the Deck chrome, the focused tile on the stage and the others in
   *  the row below it; null leaves the layout to the packer. */
  function stageRects(
    box: StageBox,
    input: readonly { el: HTMLDivElement }[],
    tiles: readonly PackTile[],
  ): PackRect[] | null {
    if (st.deckChrome === null || st.focusedTileId === null) return null;
    const focused = st.cells.get(st.focusedTileId)?.el;
    const at = input.findIndex((i) => i.el === focused);
    return at < 0 ? null : stagePack(box, tiles, at);
  }

  /** Place the tiles: the packer sets each one's left, top, width and height.
   *  True when the tile with tile focus was laid out as the stage. */
  function placeTiles(root: HTMLDivElement): boolean {
    const { width: cw, height: ch } = root.getBoundingClientRect();
    const viewsAbove = viewsAboveIn(cw);
    root.classList.toggle("video-grid--views-above", viewsAbove);
    api.syncTileArrange();
    const sized = cw > 0 && ch > 0;
    const shown = api.shownTiles();
    if (seatCards(shown)) {
      for (const e of st.cells.values()) e.layoutRect = undefined;
      return false;
    }
    const barSpace = barSpaceOf(viewsAbove);
    const top = topSpaceOf(st);
    // With a video tile on show the people leave the packed area for the strip.
    const space = peopleStrip.seat(cw, ch, shown, barSpace, top);
    st.stripInUse = space.active && [...st.personCells.values()].some((c) => !c.hidden);
    const input = packInput(space.active ? shown.filter((el) => !isAvatarCell(el)) : shown);
    // Tiles go absolute only once there is a size to place them in.
    const packed = input.length > 0 && sized;
    root.classList.toggle("video-grid--packed", packed);
    if (!packed) {
      for (const e of st.cells.values()) e.layoutRect = undefined;
      return false;
    }
    peopleStrip.place(space, cw, ch, barSpace, top);

    // The bar sits below the tiles, and the Deck status strip above them.
    const box = { width: cw - space.w, height: ch - top - barSpace - space.h };
    const tiles = input.map((i) => i.tile);
    const staged = stageRects(box, input, tiles);
    const rects = staged ?? packTiles(box.width, box.height, tiles);
    const entryByEl = new Map<HTMLElement, CellEntry>();
    for (const entry of st.cells.values()) entryByEl.set(entry.el, entry);
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const snap = (v: number): number => Math.round(v * dpr) / dpr;
    input.forEach(({ el, tile }, i) => {
      packedAspect.set(el, tile.aspect);
      const rect = rects[i];
      const entry = entryByEl.get(el);
      if (entry !== undefined) {
        entry.layoutRect =
          rect !== undefined && rect.w > 0 && rect.h > 0 ? { w: rect.w, h: rect.h } : undefined;
      }
      el.classList.toggle("video-cell--no-room", rect === undefined || rect.w <= 0);
      if (rect === undefined) return;
      el.style.left = `${snap(rect.x)}px`;
      el.style.top = `${snap(rect.y + top)}px`;
      el.style.width = `${snap(rect.w)}px`;
      el.style.height = `${snap(rect.h)}px`;
    });
    return staged !== null;
  }

  /** Lay the grid out, mark whether it is a stage, and draw the Deck chrome
   *  to match: the one exit of every layout pass. */
  function applyGridSizes(): void {
    if (st.root === null) return;
    const hadStrip = st.stripInUse;
    const staged = placeTiles(st.root);
    if (st.stripInUse !== hadStrip) api.redrawCallBars();
    st.root.classList.toggle("video-grid--stage", staged);
    api.redrawDeckChrome();
  }

  /** Pack again when a tile's picture changes shape (a rotated phone, a new
   *  share), owned by the tile. */
  function watchTileShape(entry: CellEntry): void {
    const onShape = (): void => {
      if (aspectMoved(packedAspect.get(entry.el), aspectOf(entry.video))) api.scheduleResize();
    };
    const opts = { signal: entry.listeners.signal };
    entry.video.addEventListener("resize", onShape, opts);
    entry.video.addEventListener("loadedmetadata", onShape, opts);
    // A canvas-drawn picture (Linux) reports its new size from inside the tile.
    entry.el.addEventListener(SURFACE_RESIZE_EVENT, onShape, opts);
  }

  return {
    applyGridSizes,
    watchTileShape,
    inPeopleStrip: (el: HTMLElement) => peopleStrip.holds(el) || cards.holds(el),
    keepFocus: peopleStrip.keepFocus,
    resetPeopleStrip: () => {
      peopleStrip.reset();
      cards.reset();
    },
  };
}
