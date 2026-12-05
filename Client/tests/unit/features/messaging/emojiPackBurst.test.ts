import { expect, it, vi } from "vitest";
import { KEPT_PACKS, twemojiSvg } from "../../../../src/features/messaging/content/emojiImage";
import { stubTwemojiPacks } from "../../../helpers/twemojiStub";

// Its own file: the pack loader's caches start empty here.
it("draws every emoji of a pass that spans more packs than it keeps", async () => {
  const count = KEPT_PACKS + 2;
  const packFetches = stubTwemojiPacks(count);
  const names = Array.from({ length: count }, (_, i) => `${i}`);

  // One render pass: the oldest packs are let go while their loads are in
  // flight, and each emoji still gets its picture.
  expect(await Promise.all(names.map((name) => twemojiSvg(name)))).toEqual(
    names.map((name) => `<svg id="${name}"/>`),
  );
  expect(packFetches()).toEqual(names.map((name) => `pack-${name}.json`));

  // The next use of the first pack reads it once more, and only once.
  expect(await Promise.all([twemojiSvg("0"), twemojiSvg("0")])).toEqual([
    '<svg id="0"/>',
    '<svg id="0"/>',
  ]);
  expect(packFetches()).toHaveLength(count + 1);
  expect(packFetches().filter((f) => f === "pack-0.json")).toHaveLength(2);
  vi.unstubAllGlobals();
});
