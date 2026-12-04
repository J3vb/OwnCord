import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as mocks from "../helpers/attachmentsMocks";

vi.mock("@tauri-apps/plugin-http", () => mocks.httpPluginMock(mocks.fetchMock));
vi.mock("@lib/net/httpProxy", () => mocks.httpProxyMock(mocks.ensureHttpProxyMock));
vi.mock("@stores/auth.store", () => mocks.authStoreMock(mocks.getTokenMock));
vi.mock("@lib/logger", () => mocks.loggerMock());
vi.mock("@tauri-apps/plugin-dialog", () => mocks.dialogMock());
vi.mock("@tauri-apps/plugin-fs", () => mocks.fsMock());
vi.mock("@lib/icons", () => mocks.iconsMock());
vi.mock("/src/features/messaging/content/mediaVisibility", () => mocks.mediaVisibilityMock());
vi.mock("../../src/features/messaging/content/media", () => mocks.contentMediaMock());
vi.mock("../../src/features/content-consent/external", (importOriginal) =>
  mocks.consentExternalMock(importOriginal),
);
vi.mock("../../src/platform/desktop/externalContent", () =>
  mocks.externalContentMock(vi.fn(), mocks.brokerImageMock),
);

vi.stubGlobal("indexedDB", mocks.failingIndexedDb());

import {
  clearAttachmentCaches,
  fetchImageAsObjectUrl,
  renderAttachment,
  setServerHost,
} from "../../src/features/messaging/content/attachments";
import { fetchMediaAsObjectUrl } from "../../src/features/messaging/content/attachmentMedia";
import type { Attachment } from "@lib/types";
import { log } from "../../src/features/messaging/content/attachmentUrls";
import { fetchServerFile } from "../../src/features/messaging/content/attachmentServerFetch";
import { runSessionResets } from "../../src/lib/net/sessionRegistry";
import {
  applyReadyCapabilities,
  resetServerCapabilities,
} from "../../src/lib/net/serverCapabilities";

URL.createObjectURL = vi.fn(() => "blob:test-media");
URL.revokeObjectURL = vi.fn();

const { fetchMock, arrangeServerImage, resetServerMocks } = mocks;
const warnMock = vi.mocked(log.warn);
const BASE = "https://chat.example.com";
const WIRE = "http://127.0.0.1:49812";

/** The URL the last fetch went to. */
function lastWireUrl(): string {
  const call = fetchMock.mock.calls.at(-1);
  return String(call?.[0]);
}

describe("media URL extension on the wire", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetServerMocks();
    warnMock.mockReset();
    runSessionResets("server_switch");
    clearAttachmentCaches();
    setServerHost("chat.example.com");
    arrangeServerImage("session-token");
    applyReadyCapabilities({ media_suffix: true });
  });

  afterEach(() => {
    resetServerCapabilities();
    vi.useRealTimers();
  });

  const shapes: readonly (readonly [string, string])[] = [
    ["file", "/api/v1/files/0b9f1c2e-aaaa-4bbb-8ccc-123456789abc"],
    ["thumb", "/api/v1/files/abc/thumb"],
    ["emoji", "/api/v1/emoji/12/image"],
    ["sticker", "/api/v1/stickers/7/image"],
    ["link preview image", `/api/v1/link-previews/images/${"ab".repeat(32)}`],
  ];

  it.each(shapes)("adds .webp to an image load of a %s path", async (_name, path) => {
    await fetchServerFile(`${BASE}${path}`, {}, "image");
    expect(lastWireUrl()).toBe(`${WIRE}${path}.webp`);
  });

  it("uses .mp4 for video and .mp3 for audio", async () => {
    await fetchServerFile(`${BASE}/api/v1/files/abc`, {}, "video");
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc.mp4`);
    await fetchServerFile(`${BASE}/api/v1/files/abc`, {}, "audio");
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc.mp3`);
  });

  it("keeps the query string", async () => {
    await fetchServerFile(`${BASE}/api/v1/files/abc/thumb?size=128`, {}, "image");
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc/thumb.webp?size=128`);
  });

  it("changes nothing without a kind", async () => {
    await fetchServerFile(`${BASE}/api/v1/files/abc`);
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc`);
  });

  it("changes nothing against a server without media_suffix, or before ready", async () => {
    applyReadyCapabilities({});
    await fetchServerFile(`${BASE}/api/v1/files/abc`, {}, "image");
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc`);
    resetServerCapabilities();
    await fetchServerFile(`${BASE}/api/v1/files/abc`, {}, "image");
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc`);
  });

  it("leaves other server paths and already suffixed paths alone", async () => {
    for (const path of [
      "/admin/api/stats",
      "/api/v1/files/abc.mp4",
      "/api/v1/files/abc/link",
      "/api/v1/files/a.b",
    ]) {
      await fetchServerFile(`${BASE}${path}`, {}, "image");
      expect(lastWireUrl()).toBe(`${WIRE}${path}`);
    }
  });

  it("still refuses an external URL", async () => {
    await expect(
      fetchServerFile("https://other.example.org/api/v1/files/abc", {}, "image"),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the canonical URL as the cache key", async () => {
    const url = `${BASE}/api/v1/files/abc`;
    await fetchImageAsObjectUrl(url);
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc.webp`);
    await fetchImageAsObjectUrl(url);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("passes the media kind from the video and audio blob path", async () => {
    await fetchMediaAsObjectUrl(`${BASE}/api/v1/files/v1`);
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/v1.mp4`);
    await fetchMediaAsObjectUrl(`${BASE}/api/v1/files/a1`, "audio");
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/a1.mp3`);
  });

  it("sends an audio file out with .mp3 and a video with .mp4 from the play button", async () => {
    const att = (id: string, mime: string, filename: string): Attachment => ({
      id,
      url: `${BASE}/api/v1/files/${id}`,
      filename,
      size: 2048,
      mime,
    });
    // jsdom has no media playback; the player only needs play() to settle.
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    // A server that mints no link leaves the video on the play button's download path.
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(
        String(url).includes("/link") ? { ok: false, status: 404 } : mocks.imageResponse(),
      ),
    );
    for (const [file, ext] of [
      [att("a1", "audio/mpeg", "song.mp3"), "mp3"],
      [att("v1", "video/mp4", "clip.mp4"), "mp4"],
    ] as const) {
      const el = document.body.appendChild(renderAttachment(file));
      await vi.waitFor(() => expect(el.querySelector(".msg-media-play")).not.toBeNull());
      (el.querySelector(".msg-media-play") as HTMLButtonElement).click();
      await vi.waitFor(() =>
        expect(fetchMock.mock.calls.map((c) => String(c[0]))).toContain(
          `${WIRE}/api/v1/files/${file.id}.${ext}`,
        ),
      );
    }
    await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(2));
    play.mockRestore();
  });

  describe("when the extension path answers 404", () => {
    const FILE = `${BASE}/api/v1/files/abc`;
    const notFound = { ok: false, status: 404, headers: { get: () => null } };
    const wireCalls = (): string[] => fetchMock.mock.calls.map((c) => String(c[0]));

    it("retries the canonical path, returns it and stops suffixing", async () => {
      fetchMock.mockResolvedValueOnce(notFound);
      const reply = await fetchServerFile(FILE, {}, "image");
      expect(reply.ok).toBe(true);
      expect(wireCalls()).toEqual([`${WIRE}/api/v1/files/abc.webp`, `${WIRE}/api/v1/files/abc`]);
      expect(warnMock).toHaveBeenCalledTimes(1);

      await fetchServerFile(`${BASE}/api/v1/files/def`, {}, "image");
      expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/def`);
      expect(warnMock).toHaveBeenCalledTimes(1);
    });

    it("keeps suffixing when the canonical path is a 404 too", async () => {
      fetchMock.mockResolvedValueOnce(notFound).mockResolvedValueOnce(notFound);
      const reply = await fetchServerFile(FILE, {}, "image");
      expect(reply.status).toBe(404);
      expect(warnMock).not.toHaveBeenCalled();

      await fetchServerFile(`${BASE}/api/v1/files/def`, {}, "image");
      expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/def.webp`);
    });

    it("does not retry a canonical request that answers 404", async () => {
      fetchMock.mockResolvedValueOnce(notFound);
      const reply = await fetchServerFile(FILE);
      expect(reply.status).toBe(404);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("does not retry the server's own 404, which carries Vary: *", async () => {
      const serverNotFound = {
        ok: false,
        status: 404,
        headers: { get: (n: string) => (n === "vary" ? "*" : null) },
      };
      fetchMock.mockResolvedValueOnce(serverNotFound);
      expect((await fetchServerFile(FILE, {}, "image")).status).toBe(404);
      expect(wireCalls()).toEqual([`${WIRE}/api/v1/files/abc.webp`]);
    });

    it.each([
      ["a web page", { ok: true, status: 200, headers: { get: () => "text/html" } }],
      ["a 503", { ok: false, status: 503, headers: { get: () => null } }],
    ])("keeps suffixing when the canonical path answers %s", async (_label, canonical) => {
      fetchMock.mockResolvedValueOnce(notFound).mockResolvedValueOnce(canonical);
      await fetchServerFile(FILE, {}, "image");
      expect(warnMock).not.toHaveBeenCalled();
      await fetchServerFile(`${BASE}/api/v1/files/def`, {}, "image");
      expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/def.webp`);
    });

    it("does not retry once the session has ended", async () => {
      fetchMock.mockImplementationOnce(() => {
        runSessionResets("server_switch");
        return Promise.resolve(notFound);
      });
      expect((await fetchServerFile(FILE, {}, "image")).status).toBe(404);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("suffixes again after a session reset", async () => {
      fetchMock.mockResolvedValueOnce(notFound);
      await fetchServerFile(FILE, {}, "image");
      await fetchServerFile(FILE, {}, "image");
      expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc`);

      runSessionResets("server_switch");
      setServerHost("chat.example.com");
      await fetchServerFile(FILE, {}, "image");
      expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc.webp`);
    });
  });
});
