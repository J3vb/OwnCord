import { expect, it, vi } from "vitest";
import { KEPT_PACKS, twemojiSvg } from "../../../../src/features/messaging/content/emojiImage";
import { stubTwemojiPacks } from "../../../helpers/twemojiStub";

// Its own file: the pack loader's caches start empty here.
it("shares one load per pack when a pass cycles through more packs than it keeps", async () => {
  const count = KEPT_PACKS + 1;
  const packFetches = stubTwemojiPacks(count);
  const names = Array.from({ length: 100 }, (_, i) => `${i % count}`);

  const svgs = await Promise.all(names.map((name) => twemojiSvg(name)));

  expect(svgs).toEqual(names.map((name) => `<svg id="${name}"/>`));
  expect(packFetches()).toHaveLength(count);
  vi.unstubAllGlobals();
});
