import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectUrlCache } from "./attachmentObjectUrls";
import { imageCache, mediaCache } from "./attachmentCacheState";
import { runSessionResets } from "../../../lib/net/sessionRegistry";

const revoke = vi.fn<(url: string) => void>();
const realRevoke = URL.revokeObjectURL;

beforeEach(() => {
  revoke.mockReset();
  URL.revokeObjectURL = revoke;
});

afterEach(() => {
  URL.revokeObjectURL = realRevoke;
  imageCache.clear();
  mediaCache.clear();
  document.body.replaceChildren();
});

describe("ObjectUrlCache held images", () => {
  it("holds one off-document image per entry, showing the entry's URL", () => {
    const cache = new ObjectUrlCache(1000, Number.POSITIVE_INFINITY, true, true);
    cache.set("a", "blob:a", 10);
    const held = cache.heldImageOf("a");
    expect(held).toBeInstanceOf(HTMLImageElement);
    expect(held?.getAttribute("src")).toBe("blob:a");
    expect(held?.isConnected).toBe(false);
    // A hit hands back the URL and keeps the same image.
    expect(cache.get("a")).toBe("blob:a");
    expect(cache.heldImageOf("a")).toBe(held);
  });

  it("lets go of an evicted entry's image before its URL is revoked", () => {
    const cache = new ObjectUrlCache(100, Number.POSITIVE_INFINITY, true, true);
    cache.set("old", "blob:old", 60);
    const held = cache.heldImageOf("old");
    // The held image is not in the document, so it does not keep its URL from eviction.
    revoke.mockImplementation(() => expect(held?.hasAttribute("src")).toBe(false));
    cache.set("new", "blob:new", 60);
    expect(cache.heldImageOf("old")).toBeNull();
    expect(held?.hasAttribute("src")).toBe(false);
    expect(revoke).toHaveBeenCalledWith("blob:old");
    expect(cache.heldImageOf("new")?.getAttribute("src")).toBe("blob:new");
  });

  it("still keeps an entry a mounted <img> shows, and only that one", () => {
    const cache = new ObjectUrlCache(100, Number.POSITIVE_INFINITY, true, true);
    cache.set("shown", "blob:shown", 60);
    const img = document.createElement("img");
    img.src = "blob:shown";
    document.body.append(img);
    cache.set("next", "blob:next", 60);
    expect(cache.heldImageOf("shown")?.getAttribute("src")).toBe("blob:shown");
    expect(revoke).not.toHaveBeenCalled();
  });

  it("lets go of the old image when a key is set again", () => {
    const cache = new ObjectUrlCache(1000, Number.POSITIVE_INFINITY, false, true);
    cache.set("a", "blob:a1", 10);
    const first = cache.heldImageOf("a");
    cache.set("a", "blob:a2", 10);
    expect(first?.hasAttribute("src")).toBe(false);
    expect(cache.heldImageOf("a")?.getAttribute("src")).toBe("blob:a2");
  });

  it("keeps the entry and its held image when the same URL is set again", () => {
    const cache = new ObjectUrlCache(1000, Number.POSITIVE_INFINITY, true, true);
    cache.set("a", "blob:a", 10);
    const held = cache.heldImageOf("a");
    cache.set("a", "blob:a", 10);
    expect(revoke).not.toHaveBeenCalled();
    expect(cache.heldImageOf("a")).toBe(held);
    expect(held?.getAttribute("src")).toBe("blob:a");
    expect(cache.get("a")).toBe("blob:a");
  });

  it("tolerates a stand-in Image without removeAttribute", () => {
    vi.stubGlobal(
      "Image",
      class {
        decoding = "";
        src = "";
      },
    );
    try {
      const cache = new ObjectUrlCache(1000, Number.POSITIVE_INFINITY, true, true);
      cache.set("a", "blob:a", 10);
      expect(() => cache.clear()).not.toThrow();
      expect(revoke).toHaveBeenCalledWith("blob:a");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("holds nothing for a cache built without it (media clips)", () => {
    const cache = new ObjectUrlCache(1000);
    cache.set("clip", "blob:clip", 10);
    expect(cache.heldImageOf("clip")).toBeNull();
    mediaCache.set("clip", "blob:clip", 10);
    expect(mediaCache.heldImageOf("clip")).toBeNull();
  });

  it("lets go of every held server image when the session ends", () => {
    imageCache.set("https://srv/a.png", "blob:a", 10);
    imageCache.set("https://srv/b.png", "blob:b", 10);
    const held = [
      imageCache.heldImageOf("https://srv/a.png"),
      imageCache.heldImageOf("https://srv/b.png"),
    ];
    expect(held.every((img) => img?.hasAttribute("src") === true)).toBe(true);
    runSessionResets("user");
    expect(held.every((img) => img?.hasAttribute("src") === false)).toBe(true);
    expect(imageCache.heldImageOf("https://srv/a.png")).toBeNull();
    expect(revoke).toHaveBeenCalledWith("blob:a");
    expect(revoke).toHaveBeenCalledWith("blob:b");
  });
});
