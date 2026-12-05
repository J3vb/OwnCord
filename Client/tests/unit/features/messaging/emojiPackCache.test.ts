import { expect, it, vi } from "vitest";
import { KEPT_PACKS, twemojiSvg } from "../../../../src/features/messaging/content/emojiImage";

// Its own file: the pack loader's caches start empty here.
it("keeps the most recently used packs parsed and reads an older one again", async () => {
  const count = KEPT_PACKS + 1;
  const firsts = Array.from({ length: count }, (_, i) => `${i}`);
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const file = String(input).split("/").pop()!;
    if (file === "index.json") return Promise.resolve(Response.json(firsts));
    const i = Number(/^pack-(\d+)\.json$/.exec(file)?.[1]);
    return Promise.resolve(Response.json({ [`${i}`]: `<svg id="${i}"/>` }));
  });
  vi.stubGlobal("fetch", fetchMock);
  const packFetches = () =>
    fetchMock.mock.calls.map(([u]) => String(u).split("/").pop()).filter((f) => f !== "index.json");

  // Every emoji drawn in one pass shares its pack's load.
  expect(await Promise.all([twemojiSvg("0"), twemojiSvg("0")])).toEqual([
    '<svg id="0"/>',
    '<svg id="0"/>',
  ]);
  for (let i = 1; i < count; i++) expect(await twemojiSvg(`${i}`)).toBe(`<svg id="${i}"/>`);
  expect(packFetches()).toEqual(firsts.map((i) => `pack-${i}.json`));

  // Pack 0 was let go when the last pack loaded; the kept ones answer from memory.
  expect(await twemojiSvg(`${count - 1}`)).toBe(`<svg id="${count - 1}"/>`);
  expect(packFetches()).toHaveLength(count);
  expect(await twemojiSvg("0")).toBe('<svg id="0"/>');
  expect(packFetches()).toHaveLength(count + 1);
  expect(packFetches().at(-1)).toBe("pack-0.json");
  vi.unstubAllGlobals();
});
