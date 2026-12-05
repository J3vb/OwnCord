import { expect, it, vi } from "vitest";
import { KEPT_PACKS, twemojiSvg } from "../../../../src/features/messaging/content/emojiImage";
import { stubTwemojiPacks } from "../../../helpers/twemojiStub";

// Its own file: the pack loader's caches start empty here.
it("keeps the most recently used packs parsed and reads an older one again", async () => {
  const count = KEPT_PACKS + 1;
  const packFetches = stubTwemojiPacks(count);

  // Every emoji drawn in one pass shares its pack's load.
  expect(await Promise.all([twemojiSvg("0"), twemojiSvg("0")])).toEqual([
    '<svg id="0"/>',
    '<svg id="0"/>',
  ]);
  for (let i = 1; i < count; i++) expect(await twemojiSvg(`${i}`)).toBe(`<svg id="${i}"/>`);
  expect(packFetches()).toEqual(Array.from({ length: count }, (_, i) => `pack-${i}.json`));

  // Pack 0 was let go when the last pack loaded; the kept ones answer from memory.
  expect(await twemojiSvg(`${count - 1}`)).toBe(`<svg id="${count - 1}"/>`);
  expect(packFetches()).toHaveLength(count);
  expect(await twemojiSvg("0")).toBe('<svg id="0"/>');
  expect(packFetches()).toHaveLength(count + 1);
  expect(packFetches().at(-1)).toBe("pack-0.json");
  vi.unstubAllGlobals();
});
