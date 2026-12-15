import { describe, expect, it } from "vitest";
import { pinnedFirst } from "../../../../src/features/direct-messages/pinnedFirst";

const dm = (id: number): { id: number } => ({ id });
const ids = (list: readonly { id: number }[]): number[] => list.map((d) => d.id);

describe("pinnedFirst", () => {
  const list = [dm(1), dm(2), dm(3), dm(4)];

  it("puts pinned items first in pin order and keeps the rest in order", () => {
    expect(ids(pinnedFirst(list, (d) => d.id, [3, 1]))).toEqual([3, 1, 2, 4]);
  });

  it("skips pinned ids that are not in the list and ignores repeats", () => {
    expect(ids(pinnedFirst(list, (d) => d.id, [99, 2, 2]))).toEqual([2, 1, 3, 4]);
  });

  it("returns a copy in the original order with nothing pinned", () => {
    const out = pinnedFirst(list, (d) => d.id, []);
    expect(out).toEqual(list);
    expect(out).not.toBe(list);
    expect(ids(pinnedFirst(list, (d) => d.id, [99]))).toEqual([1, 2, 3, 4]);
  });
});
