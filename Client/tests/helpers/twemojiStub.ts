import { vi } from "vitest";

/**
 * Serve the Twemoji packs (emojiImage.ts) from `svgs` (FE0F-free name -> SVG)
 * as one pack, and hand out numbered blob URLs. Returns the undo.
 */
export function stubTwemoji(svgs: Record<string, string>): () => void {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/index.json")) return Promise.resolve(Response.json([""]));
    if (url.endsWith("/pack-0.json")) return Promise.resolve(Response.json(svgs));
    return Promise.resolve(new Response(null, { status: 404 }));
  });
  vi.stubGlobal("fetch", fetchMock);
  const original = URL.createObjectURL;
  let next = 0;
  URL.createObjectURL = vi.fn(() => `blob:twemoji-${++next}`);
  return () => {
    vi.unstubAllGlobals();
    URL.createObjectURL = original;
  };
}

/**
 * Serve `count` one-emoji packs: pack `i` starts at, and holds only, the name
 * `${i}`, whose SVG is `<svg id="${i}"/>`. Returns the pack files fetched so
 * far, in order. Undo with `vi.unstubAllGlobals()`.
 */
export function stubTwemojiPacks(count: number): () => string[] {
  const firsts = Array.from({ length: count }, (_, i) => `${i}`);
  // The module fetches by URL string.
  const fetchMock = vi.fn((input: string) => {
    const file = input.split("/").pop()!;
    if (file === "index.json") return Promise.resolve(Response.json(firsts));
    const i = Number(/^pack-(\d+)\.json$/.exec(file)?.[1]);
    return Promise.resolve(Response.json({ [`${i}`]: `<svg id="${i}"/>` }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return () =>
    fetchMock.mock.calls.map(([u]) => u.split("/").pop()!).filter((f) => f !== "index.json");
}
