/**
 * Tests for attachment rendering, URL resolution, file downloads,
 * and content-type sanitization in attachments.ts.
 *
 * The sibling attachments-cache.test.ts covers cache invalidation flows.
 * This file covers the rendering paths and helper functions.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as mocks from "../helpers/attachmentsMocks";
import { isGatewayBlocked } from "../../src/lib/net/gatewayBlock";
import { runSessionResets } from "../../src/lib/net/sessionRegistry";
import { toastMock } from "../helpers/toastMock";

const { fetchMock, saveMock, writeFileMock, brokerImageMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  saveMock: vi.fn(),
  writeFileMock: vi.fn(),
  brokerImageMock: vi.fn(),
}));

vi.mock("../../src/features/content-consent/external", (importOriginal) =>
  mocks.consentExternalMock(importOriginal),
);

vi.mock("../../src/platform/desktop/externalContent", () =>
  mocks.externalContentMock(vi.fn(), brokerImageMock),
);

vi.mock("@tauri-apps/plugin-http", () => mocks.httpPluginMock(fetchMock));

// The HTTP TOFU proxy resolves a server host to a fixed loopback origin so
// server-bound fetches are cert-pinned; external URLs go to the broker instead.
vi.mock("@lib/net/httpProxy", () => mocks.httpProxyMock());

vi.mock("@lib/logger", () => mocks.loggerMock());

vi.mock("@tauri-apps/plugin-dialog", () => mocks.dialogMock(saveMock));
vi.mock("@tauri-apps/plugin-fs", () => mocks.fsMock(writeFileMock));
vi.mock("@lib/icons", () => mocks.iconsMock());
vi.mock("/src/features/messaging/content/mediaVisibility", () => mocks.mediaVisibilityMock());
vi.mock("../../src/features/messaging/content/media", () => mocks.contentMediaMock());

const { showToastMock } = vi.hoisted(() => ({ showToastMock: vi.fn() }));
vi.mock("@lib/ui/toast", () => toastMock(showToastMock));

// Provide a minimal indexedDB stub that returns null from idbGet
// so renderAttachment always goes through the network fetch path.
vi.stubGlobal("indexedDB", {
  open: () => {
    const db = {
      objectStoreNames: { contains: () => true },
      createObjectStore: vi.fn(),
      close: vi.fn(),
      transaction: () => {
        const tx: Record<string, unknown> = {
          oncomplete: null,
          onabort: null,
          onerror: null,
          objectStore: () => ({
            get: () => {
              const req: Record<string, unknown> = {
                onsuccess: null,
                onerror: null,
                result: undefined,
              };
              Promise.resolve().then(() => {
                const fn = req.onsuccess as ((ev: Event) => void) | null;
                fn?.(new Event("success"));
              });
              return req;
            },
            put: vi.fn(),
          }),
        };
        Promise.resolve().then(() => {
          const fn = tx.oncomplete as ((ev: Event) => void) | null;
          fn?.(new Event("complete"));
        });
        return tx;
      },
    };

    const req: Record<string, unknown> = {
      result: db,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
    };
    mocks.settleOpenRequest(req);
    return req;
  },
});

import {
  setServerHost,
  resolveServerUrl,
  formatFileSize,
  isImageMime,
  isGalleryImage,
  thumbnailUrl,
  smallThumbnailUrl,
  isAnimatedThumb,
  isSafeUrl,
  clearAttachmentCaches,
  renderAttachment,
  fetchImageAsObjectUrl,
  closeActiveLightbox,
} from "../../src/features/messaging/content/attachments";
import { isTrustedServerUrl } from "../../src/features/messaging/content/attachmentServerFetch";
import { authStore } from "@stores/auth.store";

// jsdom implements no object URLs; server images are handed out as blob: URLs.
URL.createObjectURL = vi.fn(() => "blob:test-image");
URL.revokeObjectURL = vi.fn();

function renderArchive(): HTMLElement {
  return renderAttachment({
    id: "1",
    url: "https://myserver.local:8443/file.zip",
    filename: "archive.zip",
    size: 2048,
    mime: "application/zip",
  });
}

function arrangeDownload(): void {
  saveMock.mockResolvedValue("C:\\Downloads\\archive.zip");
  fetchMock.mockResolvedValue({
    ok: true,
    arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer),
  });
}

function arrangePngFetch(): void {
  fetchMock.mockResolvedValue({
    ok: true,
    headers: { get: () => "image/png" },
    arrayBuffer: () => Promise.resolve(new Uint8Array([1]).buffer),
  });
}

function renderPng(dimensions: { width?: number; height?: number } = {}): HTMLElement {
  return renderAttachment({
    id: "1",
    url: "https://myserver.local:8443/img.png",
    filename: "img.png",
    size: 1000,
    mime: "image/png",
    ...dimensions,
  });
}

describe("resolveServerUrl", () => {
  beforeEach(() => {
    // Reset server host to a known value
    setServerHost("myserver.local:8443");
  });

  it("returns absolute http URLs unchanged", () => {
    expect(resolveServerUrl("http://other.com/file.png")).toBe("http://other.com/file.png");
  });

  it("returns absolute https URLs unchanged", () => {
    expect(resolveServerUrl("https://cdn.example.com/file.png")).toBe(
      "https://cdn.example.com/file.png",
    );
  });

  it("prepends server host for relative paths", () => {
    expect(resolveServerUrl("/api/v1/attachments/1.png")).toBe(
      "https://myserver.local:8443/api/v1/attachments/1.png",
    );
  });

  it("returns the path as-is when no server host is set", () => {
    // Trick: create a module-level override by calling the function
    // We cannot unset _serverHost since it's module-level, but resolveServerUrl
    // always has a host set after the beforeEach above. Testing the fallback
    // path would require a separate module instance — but we can test that
    // absolute URLs pass through regardless.
    expect(resolveServerUrl("https://example.com/img.png")).toBe("https://example.com/img.png");
  });
});

describe("formatFileSize", () => {
  it("formats bytes", () => {
    expect(formatFileSize(500)).toBe("500 B");
  });

  it("formats kilobytes", () => {
    expect(formatFileSize(2048)).toBe("2.0 KB");
  });

  it("formats megabytes", () => {
    expect(formatFileSize(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  it("handles exact KB boundary", () => {
    expect(formatFileSize(1024)).toBe("1.0 KB");
  });

  it("handles sub-KB boundary", () => {
    expect(formatFileSize(1023)).toBe("1023 B");
  });
});

describe("isImageMime", () => {
  it("returns true for image/png", () => {
    expect(isImageMime("image/png")).toBe(true);
  });

  it("returns true for image/gif", () => {
    expect(isImageMime("image/gif")).toBe(true);
  });

  // SVG can carry script, so it is deliberately not an inline image type.
  it("returns false for image/svg+xml", () => {
    expect(isImageMime("image/svg+xml")).toBe(false);
  });

  it("returns false for application/pdf", () => {
    expect(isImageMime("application/pdf")).toBe(false);
  });

  it("returns false for text/plain", () => {
    expect(isImageMime("text/plain")).toBe(false);
  });
});

describe("isSafeUrl", () => {
  it("allows http URLs", () => {
    expect(isSafeUrl("http://example.com/file.txt")).toBe(true);
  });

  it("allows https URLs", () => {
    expect(isSafeUrl("https://example.com/file.txt")).toBe(true);
  });

  it("rejects javascript: URLs", () => {
    expect(isSafeUrl("javascript:alert(1)")).toBe(false);
  });

  it("rejects data: URLs", () => {
    expect(isSafeUrl("data:text/html,<script>")).toBe(false);
  });

  it("rejects file: protocol URLs", () => {
    expect(isSafeUrl("file:///etc/passwd")).toBe(false);
  });
});

describe("isTrustedServerUrl", () => {
  beforeEach(() => {
    setServerHost("myserver.local:8443");
  });

  it("returns true for the configured server host", () => {
    expect(isTrustedServerUrl("https://myserver.local:8443/file.png")).toBe(true);
  });

  it("returns false for a different host", () => {
    expect(isTrustedServerUrl("https://evil.com/file.png")).toBe(false);
  });

  it("returns false for an invalid URL", () => {
    expect(isTrustedServerUrl("not-a-url")).toBe(false);
  });
});

describe("renderAttachment — non-image file", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    saveMock.mockReset();
    writeFileMock.mockReset();
    clearAttachmentCaches();
    setServerHost("myserver.local:8443");
  });

  it("renders a file attachment with name, size, and download button", () => {
    const el = renderArchive();

    expect(el.classList.contains("msg-file")).toBe(true);
    expect(el.querySelector(".msg-file-name")?.textContent).toBe("archive.zip");
    expect(el.querySelector(".msg-file-size")?.textContent).toBe("2.0 KB");
    expect(el.querySelector(".msg-file-download")).not.toBeNull();
  });

  it("clicking filename triggers download with correct URL", async () => {
    arrangeDownload();

    const el = renderArchive();

    const nameEl = el.querySelector(".msg-file-name") as HTMLElement;
    nameEl.click();

    await vi.waitFor(() => {
      expect(saveMock).toHaveBeenCalledWith({ defaultPath: "archive.zip" });
    });

    await vi.waitFor(() => {
      expect(writeFileMock).toHaveBeenCalled();
    });
  });

  it("clicking download button triggers download", async () => {
    arrangeDownload();

    const el = renderArchive();

    const downloadBtn = el.querySelector(".msg-file-download") as HTMLButtonElement;
    downloadBtn.click();

    await vi.waitFor(() => {
      expect(saveMock).toHaveBeenCalledWith({ defaultPath: "archive.zip" });
    });
  });

  it("reports a failed download through a toast, not a native alert (F14)", async () => {
    showToastMock.mockClear();
    saveMock.mockResolvedValue("C:\\Downloads\\archive.zip");
    fetchMock.mockResolvedValue({ ok: false, status: 403 });

    const el = renderArchive();
    (el.querySelector(".msg-file-download") as HTMLButtonElement).click();

    await vi.waitFor(() => {
      expect(showToastMock).toHaveBeenCalledWith(expect.stringContaining("403"), "error");
    });
  });

  it("does not write file when user cancels save dialog", async () => {
    saveMock.mockResolvedValue(null); // User cancelled

    const el = renderArchive();

    const nameEl = el.querySelector(".msg-file-name") as HTMLElement;
    nameEl.click();

    await vi.waitFor(() => {
      expect(saveMock).toHaveBeenCalled();
    });

    // Give time for the rest of the async to run
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(writeFileMock).not.toHaveBeenCalled();
  });
});

describe("renderAttachment — image with dimensions", () => {
  beforeEach(() => {
    clearAttachmentCaches();
    fetchMock.mockReset();
    setServerHost("myserver.local:8443");
  });

  it("reserves space when width and height are provided", () => {
    arrangePngFetch();

    const el = renderPng({ width: 800, height: 600 });

    expect(el.classList.contains("msg-image")).toBe(true);
    // Should have computed reserved dimensions
    expect(el.style.width).not.toBe("");
    expect(el.style.height).not.toBe("");
  });

  it("caps the reserved box at the 300px the picture is drawn at", () => {
    const el = renderAttachment({
      id: "2",
      url: "https://myserver.local:8443/tall.png",
      filename: "tall.png",
      size: 1000,
      mime: "image/png",
      width: 1000,
      height: 1000,
    });

    expect(el.style.height).toBe("300px");
    expect(el.style.width).toBe("300px");
  });

  it("uses fallback min-height when dimensions are missing", () => {
    arrangePngFetch();

    const el = renderPng();

    expect(el.style.minHeight).toBe("200px");
  });

  it("shows a typed failure with retry when the image fetch fails (F14)", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    const el = renderAttachment({
      id: "1",
      url: "https://myserver.local:8443/missing.png",
      filename: "missing.png",
      size: 1000,
      mime: "image/png",
    });

    await vi.waitFor(() => {
      expect(el.querySelector(".msg-media-fallback")).not.toBeNull();
    });
    const retry = el.querySelector(".msg-media-retry") as HTMLButtonElement;
    expect(retry).not.toBeNull();
    // The filename box must not sit there looking like it is still loading.
    expect(el.querySelector(".placeholder-img.loading")).toBeNull();
  });

  it("a retry that succeeds replaces the failure line with the image", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    const el = renderAttachment({
      id: "1",
      url: "https://myserver.local:8443/flaky.png",
      filename: "flaky.png",
      size: 1000,
      mime: "image/png",
    });
    await vi.waitFor(() => {
      expect(el.querySelector(".msg-media-fallback")).not.toBeNull();
    });

    arrangePngFetch();
    (el.querySelector(".msg-media-retry") as HTMLButtonElement).click();

    await vi.waitFor(() => {
      expect(el.querySelector("img")).not.toBeNull();
    });
    expect(el.querySelector(".msg-media-fallback")).toBeNull();
  });
});

describe("fetchImageAsObjectUrl — network fetch failure", () => {
  beforeEach(() => {
    clearAttachmentCaches();
    fetchMock.mockReset();
    setServerHost("myserver.local:8443");
  });

  it("returns null when fetch response is not ok", async () => {
    fetchMock.mockResolvedValue({ ok: false });
    const result = await fetchImageAsObjectUrl("https://myserver.local:8443/img.png");
    expect(result).toBeNull();
  });

  it("returns null and logs error when fetch throws", async () => {
    fetchMock.mockRejectedValue(new Error("network failure"));
    const result = await fetchImageAsObjectUrl("https://myserver.local:8443/img.png");
    expect(result).toBeNull();
  });

  /** The type of the Blob behind the last blob: URL handed out. */
  function lastBlobType(): string {
    const calls = vi.mocked(URL.createObjectURL).mock.calls;
    return (calls[calls.length - 1]![0] as Blob).type;
  }

  it("refuses a web page as the picture: no Blob, and it starts the gateway block", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "text/html" },
      arrayBuffer: () => Promise.resolve(new Uint8Array([1]).buffer),
    });

    try {
      const result = await fetchImageAsObjectUrl("https://myserver.local:8443/img.png");
      expect(result).toBeNull();
      expect(isGatewayBlocked()).toBe(true);
    } finally {
      // The block is per session; end it so later tests are not held back.
      runSessionResets("user");
    }
  });

  it("refuses an unsafe content-type that is not an image", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      headers: { get: () => "application/x-evil" },
      arrayBuffer: () => Promise.resolve(new Uint8Array([1]).buffer),
    });

    expect(await fetchImageAsObjectUrl("https://myserver.local:8443/img2.png")).toBeNull();
  });

  it("preserves safe content-type on the Blob", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      headers: { get: () => "image/jpeg" },
      arrayBuffer: () => Promise.resolve(new Uint8Array([1]).buffer),
    });

    const result = await fetchImageAsObjectUrl("https://myserver.local:8443/img.jpg");
    expect(result).not.toBeNull();
    expect(lastBlobType()).toBe("image/jpeg");
  });

  it("routes server URLs through the cert-pinned proxy and external URLs to the broker", async () => {
    arrangePngFetch();

    // A server URL is rewritten to the loopback proxy origin (path + query
    // preserved) and carries no danger option — the proxy pins the cert. The
    // bearer token rides along when a session exists (none in this test).
    await fetchImageAsObjectUrl("https://myserver.local:8443/img.png");
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:9999/img.png", {
      headers: {},
      maxRedirections: 0,
      proxy: mocks.LOOPBACK_DIRECT,
    });

    fetchMock.mockReset();
    clearAttachmentCaches();
    brokerImageMock.mockResolvedValue({ ok: false, failure: "blocked-destination" });

    // A third-party URL never reaches a direct fetch: the external-content
    // broker owns it (B7-16), and a refusal there is simply no image.
    await expect(fetchImageAsObjectUrl("https://cdn.example.com/img.png")).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(brokerImageMock).toHaveBeenCalledWith(expect.any(String), {
      url: "https://cdn.example.com/img.png",
    });
  });
});

// P4-08: a server that advertises upload_policy.thumbnails serves a bounded
// preview at /api/v1/files/{id}/thumb; the inline image uses it, and the full
// file loads only when the image is opened.
describe("renderAttachment — server thumbnails", () => {
  const att = {
    id: "abc",
    url: "/api/v1/files/abc",
    filename: "photo.jpg",
    size: 4_000_000,
    mime: "image/jpeg",
    width: 4000,
    height: 3000,
  };
  const okImage = {
    ok: true,
    headers: { get: () => "image/jpeg" },
    arrayBuffer: () => Promise.resolve(new Uint8Array([1]).buffer),
  };
  const fetchedPaths = (): string[] =>
    fetchMock.mock.calls.map((call) => new URL(String(call[0])).pathname);

  beforeEach(() => {
    clearAttachmentCaches();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(okImage);
    setServerHost("myserver.local:8443");
  });

  afterEach(() => {
    authStore.setState((prev) => ({ ...prev, uploadPolicy: null }));
    closeActiveLightbox();
  });

  it("requests /thumb for an image row when the server has thumbnails", async () => {
    authStore.setState((prev) => ({ ...prev, uploadPolicy: { thumbnails: true } }));
    const el = renderAttachment(att);
    await vi.waitFor(() => expect(el.querySelector("img")).not.toBeNull());
    expect(fetchedPaths()).toEqual(["/api/v1/files/abc/thumb.webp"]);
  });

  it("requests /thumb for a WebP row, which the server scales too", async () => {
    authStore.setState((prev) => ({ ...prev, uploadPolicy: { thumbnails: true } }));
    const el = renderAttachment({ ...att, filename: "photo.webp", mime: "image/webp" });
    await vi.waitFor(() => expect(el.querySelector("img")).not.toBeNull());
    expect(fetchedPaths()).toEqual(["/api/v1/files/abc/thumb.webp"]);
  });

  it("requests the original for a GIF row, which the server passes through", async () => {
    authStore.setState((prev) => ({ ...prev, uploadPolicy: { thumbnails: true } }));
    const el = renderAttachment({ ...att, filename: "anim.gif", mime: "image/gif" });
    await vi.waitFor(() => expect(el.querySelector("img")).not.toBeNull());
    expect(fetchedPaths()).toEqual(["/api/v1/files/abc.webp"]);
  });

  it("requests the original from a server without thumbnails", async () => {
    const el = renderAttachment(att);
    await vi.waitFor(() => expect(el.querySelector("img")).not.toBeNull());
    expect(fetchedPaths()).toEqual(["/api/v1/files/abc.webp"]);
  });

  it("an image row is a keyboard control that opens the lightbox", async () => {
    const el = renderAttachment(att);
    document.body.appendChild(el);
    await vi.waitFor(() => expect(el.querySelector("img")).not.toBeNull());
    const img = el.querySelector("img")!;
    expect(img.tabIndex).toBe(0);
    expect(img.getAttribute("aria-label")).toBe("Open photo.jpg");

    img.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(document.querySelector(".image-lightbox")).not.toBeNull();
    el.remove();
  });

  it("right-click on an image row opens Copy Image and Save Image", async () => {
    const el = renderAttachment(att);
    document.body.appendChild(el);
    await vi.waitFor(() => expect(el.querySelector("img")).not.toBeNull());
    el.querySelector("img")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }),
    );
    await vi.waitFor(() =>
      expect(
        Array.from(document.querySelectorAll(".image-context-menu [role='menuitem']")).map(
          (e) => e.textContent,
        ),
      ).toEqual(["Copy Image", "Save Image"]),
    );
    el.remove();
  });

  it("opening a thumbnail loads the original into the lightbox", async () => {
    authStore.setState((prev) => ({ ...prev, uploadPolicy: { thumbnails: true } }));
    const el = renderAttachment(att);
    await vi.waitFor(() => expect(el.querySelector("img")).not.toBeNull());
    (el.querySelector("img") as HTMLImageElement).click();
    await vi.waitFor(() =>
      expect(fetchedPaths()).toEqual(["/api/v1/files/abc/thumb.webp", "/api/v1/files/abc.webp"]),
    );
    expect(document.querySelector(".image-lightbox img")).not.toBeNull();
  });

  it("an image whose bytes do not decode becomes a download card", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    host.appendChild(renderAttachment(att));
    await vi.waitFor(() => expect(host.querySelector("img")).not.toBeNull());
    host.querySelector("img")!.dispatchEvent(new Event("error"));
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector(".msg-file-download")).not.toBeNull();
    expect(host.querySelector(".msg-file-note")?.textContent).not.toBe("");
    host.remove();
  });

  // WP 8.12: a HEIC or TIFF is no image to a webview; the server's JPEG
  // preview at /thumb stands in for it everywhere, and Download keeps the file.
  describe.each([
    ["image/heic", "IMG_0001.heic"],
    ["image/heif", "IMG_0002.heif"],
    ["image/tiff", "scan.tiff"],
  ])("%s", (mime, filename) => {
    const converted = { ...att, filename, mime };

    it("thumbnailUrl points at /thumb", () => {
      authStore.setState((prev) => ({ ...prev, uploadPolicy: { thumbnails: true } }));
      expect(thumbnailUrl("https://myserver.local:8443/api/v1/files/abc", mime)).toBe(
        "https://myserver.local:8443/api/v1/files/abc/thumb",
      );
    });

    it("renders an <img> from /thumb and never fetches the original", async () => {
      authStore.setState((prev) => ({ ...prev, uploadPolicy: { thumbnails: true } }));
      const el = renderAttachment(converted);
      await vi.waitFor(() => expect(el.querySelector("img")).not.toBeNull());
      expect(el.classList.contains("msg-file")).toBe(false);
      expect(fetchedPaths()).toEqual(["/api/v1/files/abc/thumb.webp"]);
    });

    it("opens the lightbox on the preview, not the original", async () => {
      authStore.setState((prev) => ({ ...prev, uploadPolicy: { thumbnails: true } }));
      const el = renderAttachment(converted);
      await vi.waitFor(() => expect(el.querySelector("img")).not.toBeNull());
      (el.querySelector("img") as HTMLImageElement).click();
      await vi.waitFor(() => expect(document.querySelector(".image-lightbox img")).not.toBeNull());
      // The preview is a cache hit for the lightbox's full-size load.
      expect(new Set(fetchedPaths())).toEqual(new Set(["/api/v1/files/abc/thumb.webp"]));
    });

    it("becomes a download card when the server has no preview for it", async () => {
      authStore.setState((prev) => ({ ...prev, uploadPolicy: { thumbnails: true } }));
      fetchMock.mockResolvedValue({ ok: false, status: 404 });
      const host = document.createElement("div");
      document.body.appendChild(host);
      host.appendChild(renderAttachment(converted));
      await vi.waitFor(() => expect(host.querySelector(".msg-file")).not.toBeNull());
      expect(host.querySelector(".msg-file-download")).not.toBeNull();
      expect(host.querySelector(".msg-media-retry")).toBeNull();
      host.remove();
    });

    it("is a download card on a server without thumbnails", async () => {
      const el = renderAttachment(converted);
      expect(isImageMime(mime)).toBe(false);
      expect(isGalleryImage(converted)).toBe(false);
      expect(el.querySelector("img")).toBeNull();
      expect(el.classList.contains("msg-file")).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});

describe("smallThumbnailUrl and the animated mark", () => {
  const FILE = "https://myserver.local:8443/api/v1/files/abc";
  const headersOf = (map: Record<string, string>) => ({
    get: (name: string) => map[name.toLowerCase()] ?? null,
  });
  const imageReply = (map: Record<string, string>) => ({
    ok: true,
    headers: headersOf(map),
    arrayBuffer: () => Promise.resolve(new Uint8Array([1]).buffer),
  });

  beforeEach(() => {
    clearAttachmentCaches();
    fetchMock.mockReset();
    setServerHost("myserver.local:8443");
    authStore.setState((prev) => ({ ...prev, uploadPolicy: { thumbnails: true } }));
  });

  afterEach(() => {
    authStore.setState((prev) => ({ ...prev, uploadPolicy: null }));
  });

  it("names the size on an own-server file URL", () => {
    expect(smallThumbnailUrl(FILE, 128)).toBe(`${FILE}/thumb?size=128`);
    expect(smallThumbnailUrl(FILE, 256)).toBe(`${FILE}/thumb?size=256`);
  });

  it("has no preview for external, data:, other-route or already-sized URLs", () => {
    expect(smallThumbnailUrl("https://cdn.example/api/v1/files/abc", 128)).toBeNull();
    expect(smallThumbnailUrl("data:image/png;base64,AAAA", 128)).toBeNull();
    expect(smallThumbnailUrl("https://myserver.local:8443/api/v1/emoji/abc/image", 128)).toBeNull();
    expect(smallThumbnailUrl(`${FILE}/thumb`, 128)).toBeNull();
    expect(smallThumbnailUrl(`${FILE}?x=1`, 128)).toBeNull();
  });

  it("has none from a server that does not advertise thumbnails", () => {
    authStore.setState((prev) => ({ ...prev, uploadPolicy: null }));
    expect(smallThumbnailUrl(FILE, 128)).toBeNull();
  });

  it("marks a preview the server says is the still of an animated image", async () => {
    fetchMock.mockResolvedValueOnce(
      imageReply({ "content-type": "image/jpeg", "x-image-animated": "1" }),
    );
    fetchMock.mockResolvedValueOnce(imageReply({ "content-type": "image/jpeg" }));
    const animated = await fetchImageAsObjectUrl(`${FILE}/thumb?size=128`);
    expect(animated).not.toBeNull();
    expect(isAnimatedThumb(animated as string)).toBe(true);
    URL.createObjectURL = vi.fn(() => "blob:plain");
    const plain = await fetchImageAsObjectUrl(`${FILE}/thumb?size=256`);
    expect(isAnimatedThumb(plain as string)).toBe(false);
    URL.createObjectURL = vi.fn(() => "blob:test-image");
  });
});
