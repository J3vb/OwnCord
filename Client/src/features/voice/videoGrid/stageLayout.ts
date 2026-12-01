/**
 * The Deck call view's stage: the focused tile large on top, the other
 * tiles in one centred row of equal tiles below it. Null when the row or
 * the stage would be too small, and the packer lays the tiles out instead.
 */
import { GRID_PAD } from "./gridConstants";
import { MIN_MAIN_PX } from "./gridPeopleStrip";
import type { PackRect, PackTile } from "./packLayout";

/** The gap between the stage and the row, and between row tiles. */
export const STAGE_GAP = 8;

/** The row's height bounds, and the narrowest row tile that still lays out. */
export const ROW_MIN_PX = 96;
export const ROW_MAX_PX = 128;
export const ROW_TILE_MIN_W = 96;

/** The row's share of the usable height, and its tiles' widest shape. */
const ROW_SHARE = 0.2;
const ROW_ASPECT = 16 / 9;

export interface StageBox {
  readonly width: number;
  readonly height: number;
}

/** The largest `aspect` rectangle inside `w` x `h`, in whole pixels. */
function fit(w: number, h: number, aspect: number): { w: number; h: number } {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : ROW_ASPECT;
  return w / h > a ? { w: Math.floor(h * a), h } : { w, h: Math.floor(w / a) };
}

/**
 * One rectangle per tile, positional as `packTiles`'s: `tiles[stageIndex]`
 * on the stage, every other tile in the row in input order. `box` is the
 * area the packer would get, with `GRID_PAD` around the outside.
 */
export function stagePack(
  box: StageBox,
  tiles: readonly PackTile[],
  stageIndex: number,
): PackRect[] | null {
  const stage = tiles[stageIndex];
  if (stage === undefined || !Number.isFinite(box.width) || !Number.isFinite(box.height)) {
    return null;
  }
  const innerW = Math.floor(box.width) - GRID_PAD * 2;
  const h = Math.floor(box.height) - GRID_PAD * 2;
  const n = tiles.length - 1;
  const rowH = n === 0 ? 0 : Math.min(ROW_MAX_PX, Math.max(ROW_MIN_PX, Math.round(ROW_SHARE * h)));
  const w = Math.floor(Math.min(rowH * ROW_ASPECT, (innerW - (n - 1) * STAGE_GAP) / n));
  const areaH = n === 0 ? h : h - rowH - STAGE_GAP;
  if (innerW <= 0 || areaH < MIN_MAIN_PX || (n > 0 && w < ROW_TILE_MIN_W)) return null;

  const big = fit(innerW, areaH, stage.aspect);
  const rowW = n * w + (n - 1) * STAGE_GAP;
  let x = GRID_PAD + Math.floor((innerW - rowW) / 2);
  const rowY = GRID_PAD + areaH + STAGE_GAP;
  return tiles.map((tile, i) => {
    if (i === stageIndex) {
      return {
        id: tile.id,
        x: GRID_PAD + Math.floor((innerW - big.w) / 2),
        y: GRID_PAD + Math.floor((areaH - big.h) / 2),
        ...big,
      };
    }
    const rect = { id: tile.id, x, y: rowY, w, h: rowH };
    x += w + STAGE_GAP;
    return rect;
  });
}
