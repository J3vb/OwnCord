import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_IMAGE_PREVIEW_BYTES,
  appendPreview,
} from "../../../../../src/features/messaging/composer/inputPreview";

function makeSizedImage(name: string, size: number, type = "image/png"): File {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

describe("inputPreview", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("renders a data URL <img> preview for small images within the cap", async () => {
    const readSpy = vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (
      this: FileReader,
    ) {
      Object.defineProperty(this, "result", { value: "data:image/png;base64,QQ==" });
      this.dispatchEvent(new Event("load"));
    });

    const item = document.createElement("div");
    document.body.appendChild(item);
    const ac = new AbortController();

    appendPreview(item, makeSizedImage("small.png", 1024), "small.png", ac.signal);

    expect(readSpy).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      const img = item.querySelector("img");
      expect(img).not.toBeNull();
      expect(img?.src).toBe("data:image/png;base64,QQ==");
    });
    expect(item.querySelector(".attachment-preview-file")).toBeNull();
  });

  it("skips FileReader and falls back to a file chip for images larger than MAX_IMAGE_PREVIEW_BYTES", () => {
    const readSpy = vi.spyOn(FileReader.prototype, "readAsDataURL");

    const item = document.createElement("div");
    document.body.appendChild(item);
    const ac = new AbortController();

    appendPreview(
      item,
      makeSizedImage("huge.jpg", MAX_IMAGE_PREVIEW_BYTES + 1, "image/jpeg"),
      "huge.jpg",
      ac.signal,
    );

    expect(readSpy).not.toHaveBeenCalled();
    expect(item.querySelector("img")).toBeNull();
    expect(item.querySelector(".attachment-preview-file")).not.toBeNull();
    expect(item.querySelector(".attachment-preview-name")?.textContent).toBe("huge.jpg");
  });

  it("falls back to a file chip for non-images and undrawable image types", () => {
    const readSpy = vi.spyOn(FileReader.prototype, "readAsDataURL");

    const item = document.createElement("div");
    const ac = new AbortController();
    appendPreview(item, makeSizedImage("photo.heic", 100, "image/heic"), "photo.heic", ac.signal);

    expect(readSpy).not.toHaveBeenCalled();
    expect(item.querySelector("img")).toBeNull();
    expect(item.querySelector(".attachment-preview-name")?.textContent).toBe("photo.heic");
  });

  it("replaces a failed FileReader preview with a file chip", async () => {
    vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) {
      this.dispatchEvent(new Event("error"));
    });

    const item = document.createElement("div");
    document.body.appendChild(item);
    const ac = new AbortController();
    appendPreview(item, makeSizedImage("corrupt.png", 128), "corrupt.png", ac.signal);

    await vi.waitFor(() => {
      expect(item.querySelector("img")).toBeNull();
      expect(item.querySelector(".attachment-preview-name")?.textContent).toBe("corrupt.png");
    });
  });
});
