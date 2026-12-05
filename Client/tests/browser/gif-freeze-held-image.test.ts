import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { imageCache } from "../../src/features/messaging/content/attachmentCacheState";
import { discardMedia, observeMedia } from "../../src/features/messaging/content/mediaVisibility";

// A 16x16 GIF that loops red, blue, 120 ms a frame.
const GIF_B64 =
  "R0lGODlhEAAQAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQADAAAACwAAAAAEAAQAAAIHQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFgQEBACH5BAEMAAEALAAAAAAQABAAgQAA/wAAAAAAAAAAAAgdAAEIHEiwoMGDCBMqXMiwocOHECNKnEixosWBAQEAOw==";

function gifBlob(): Blob {
  const bytes = Uint8Array.from(atob(GIF_B64), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: "image/gif" });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The colour `img` shows on screen right now: "red", "blue" or something
 *  else. Read from a screenshot: a canvas draws only an animation's first frame. */
async function shown(img: HTMLImageElement): Promise<string> {
  const png = await page.screenshot({ element: img, save: false });
  const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bitmap, bitmap.width / 2, bitmap.height / 2, 1, 1, 0, 0, 1, 1);
  const [r, , b] = ctx.getImageData(0, 0, 1, 1).data;
  if (r! > 200 && b! < 50) return "red";
  if (b! > 200 && r! < 50) return "blue";
  return `other(${r},${b})`;
}

/** The colours `img` shows over `ms`. */
async function coloursOver(img: HTMLImageElement, ms: number): Promise<Set<string>> {
  const seen = new Set<string>();
  const end = performance.now() + ms;
  while (performance.now() < end) {
    seen.add(await shown(img));
    await sleep(30);
  }
  return seen;
}

async function loaded(img: HTMLImageElement): Promise<void> {
  if (img.complete && img.naturalWidth > 0) return;
  await new Promise((r) => img.addEventListener("load", r, { once: true }));
}

afterEach(() => {
  imageCache.clear();
  document.body.replaceChildren();
});

// The image cache holds one off-document image per entry, so every <img> of a
// cached GIF shares one image resource. The freeze still and the replay after
// it must work on that shared resource.
describe("GIF freeze with the image cache holding the image", () => {
  it("freezes to a still and plays again on the same blob: URL", async () => {
    const url = URL.createObjectURL(gifBlob());
    imageCache.set("https://srv/a.gif", url, GIF_B64.length, gifBlob());
    expect(imageCache.heldImageOf("https://srv/a.gif")?.src).toBe(url);

    const wrapper = document.createElement("div");
    const img = document.createElement("img");
    img.width = 16;
    img.height = 16;
    img.src = url;
    wrapper.append(img);
    document.body.append(wrapper);
    await loaded(img);
    observeMedia(img, url, wrapper);

    // Playing: both frames show.
    expect(await coloursOver(img, 800)).toEqual(new Set(["red", "blue"]));

    // Pause: the image shows one captured frame and stays on it.
    wrapper.querySelector<HTMLButtonElement>(".gif-play-btn")!.click();
    await expect.poll(() => img.src !== url, { timeout: 2000 }).toBe(true);
    await loaded(img);
    const still = await coloursOver(img, 500);
    expect(still.size).toBe(1);
    expect(["red", "blue"]).toContain([...still][0]);

    // Play: back on the cached URL, animating again.
    wrapper.querySelector<HTMLButtonElement>(".gif-play-btn")!.click();
    expect(img.src).toBe(url);
    await loaded(img);
    await sleep(50);
    expect(await coloursOver(img, 800)).toEqual(new Set(["red", "blue"]));

    discardMedia(img);
  });

  it("a second image of the same GIF animates too", async () => {
    const url = URL.createObjectURL(gifBlob());
    imageCache.set("https://srv/b.gif", url, GIF_B64.length, gifBlob());
    const first = document.createElement("img");
    first.src = url;
    document.body.append(first);
    await loaded(first);
    first.remove();
    // A revisit: a new element for the same cached URL.
    const again = document.createElement("img");
    again.src = url;
    document.body.append(again);
    await loaded(again);
    expect(await coloursOver(again, 800)).toEqual(new Set(["red", "blue"]));
  });
});
