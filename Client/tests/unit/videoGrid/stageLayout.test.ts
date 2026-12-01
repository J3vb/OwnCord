import { describe, it, expect } from "vitest";
import { stagePack, type StageBox } from "../../../src/features/voice/videoGrid/stageLayout";
import type { PackRect, PackTile } from "../../../src/features/voice/videoGrid/packLayout";

const WIDE = 16 / 9;

/** A stage tile of `aspect` first, then `n` row tiles. */
function tiles(n: number, aspect = WIDE): PackTile[] {
  return Array.from({ length: n + 1 }, (_, id) => ({
    id,
    aspect: id === 0 ? aspect : WIDE,
    size: "medium" as const,
  }));
}

const box = (width: number, height: number): StageBox => ({ width, height });
const size = (r: PackRect) => [r.w, r.h];
const at = (r: PackRect) => [r.x, r.y];

describe("stagePack", () => {
  it.each<[string, StageBox, number, number, number[], number[], number[]]>([
    // name, box, row tiles, picture, stage [x, y, w, h], row tile [w, h], row xs
    [
      "the owner's window",
      box(806, 651),
      4,
      WIDE,
      [8, 36, 790, 444],
      [191, 127],
      [9, 208, 407, 606],
    ],
    [
      "with the people strip",
      box(806, 555),
      4,
      WIDE,
      [27, 8, 752, 423],
      [191, 108],
      [9, 208, 407, 606],
    ],
    ["440 px wide", box(440, 651), 4, WIDE, [8, 139, 424, 238], [100, 127], [8, 116, 224, 332]],
    ["no row", box(806, 651), 0, WIDE, [8, 103, 790, 444], [], []],
    ["one row tile", box(806, 651), 1, WIDE, [8, 36, 790, 444], [225, 127], [290]],
    [
      "seven row tiles",
      box(806, 651),
      7,
      WIDE,
      [8, 36, 790, 444],
      [106, 127],
      [8, 122, 236, 350, 464, 578, 692],
    ],
    [
      "a tall picture",
      box(806, 651),
      4,
      9 / 16,
      [262, 8, 281, 500],
      [191, 127],
      [9, 208, 407, 606],
    ],
    ["a wide picture", box(806, 651), 4, 3, [8, 126, 790, 263], [191, 127], [9, 208, 407, 606]],
  ])("%s", (_name, b, n, aspect, stage, rowTile, xs) => {
    const rects = stagePack(b, tiles(n, aspect), 0)!;
    expect(rects).toHaveLength(n + 1);
    expect([...at(rects[0]!), ...size(rects[0]!)]).toEqual(stage);
    const row = rects.slice(1);
    for (const r of row) expect(size(r)).toEqual(rowTile);
    expect(row.map((r) => r.x)).toEqual(xs);
  });

  it("puts the row 8 px under the stage area, in one line", () => {
    const rects = stagePack(box(806, 651), tiles(4), 0)!;
    expect(new Set(rects.slice(1).map((r) => r.y))).toEqual(new Set([8 + 500 + 8]));
  });

  it.each([
    ["at most", 416, 96],
    ["at least", 816, 128],
  ])("clamps the row's height %s its bound", (_name, height, rowH) => {
    const rects = stagePack(box(806, height), tiles(2), 0)!;
    expect(rects[1]!.h).toBe(rowH);
  });

  it.each([
    ["806 px", 806, 7],
    ["440 px", 440, 4],
  ])("at %s, holds %i row tiles and falls back with one more", (_name, width, most) => {
    expect(stagePack(box(width, 651), tiles(most), 0)).not.toBeNull();
    expect(stagePack(box(width, 651), tiles(most + 1), 0)).toBeNull();
  });

  it("needs a row tile 96 px wide: 95 is null", () => {
    expect(stagePack(box(111, 651), tiles(1), 0)).toBeNull();
    expect(stagePack(box(112, 651), tiles(1), 0)![1]!.w).toBe(96);
  });

  it("needs a stage area 180 px tall: 179 is null", () => {
    expect(stagePack(box(806, 299), tiles(1), 0)).toBeNull();
    const rects = stagePack(box(806, 300), tiles(1), 0)!;
    expect(rects[1]!.y - 8 - 8).toBe(180);
  });

  it("keeps the input order: the stage tile out, the others left to right", () => {
    const rects = stagePack(box(806, 651), tiles(4), 2)!;
    expect(rects.map((r) => r.id)).toEqual([0, 1, 2, 3, 4]);
    expect(size(rects[2]!)).toEqual([790, 444]);
    const row = [0, 1, 3, 4].map((i) => rects[i]!.x);
    expect(row).toEqual(row.toSorted((a, b) => a - b));
  });

  it("draws in whole pixels and centres the row", () => {
    const rects = stagePack(box(777.6, 603.3), tiles(3, 4 / 3), 0)!;
    for (const r of rects) {
      for (const v of [r.x, r.y, r.w, r.h]) expect(Number.isInteger(v)).toBe(true);
    }
    const row = rects.slice(1);
    const left = row[0]!.x - 8;
    const right = 777 - 8 - (row.at(-1)!.x + row.at(-1)!.w);
    expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
  });

  it("is null for a stage index that is not in the input, or a box with no size", () => {
    expect(stagePack(box(806, 651), tiles(2), 3)).toBeNull();
    expect(stagePack(box(Number.NaN, 651), tiles(2), 0)).toBeNull();
    expect(stagePack(box(0, 0), tiles(0), 0)).toBeNull();
  });
});
