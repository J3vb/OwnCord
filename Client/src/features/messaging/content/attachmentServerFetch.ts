/**
 * Server-content URL rules and the authenticated fetch: which URLs are the
 * configured server's, which are external, the Content-Type allowlist, and the
 * cert-pinned fetch that attaches the session token to the server's own routes.
 */

import { isWebPageContentType } from "@lib/net/gatewayBlock";
import { ensureHttpProxy } from "@lib/net/httpProxy";
import { registerSessionReset } from "@lib/net/sessionRegistry";
import { mediaSuffixEnabled } from "@lib/net/serverCapabilities";
import { authStore, getToken } from "@stores/auth.store";
import { desktop } from "../../../platform/desktop";
import { isConvertedImageMime, log, serverHost } from "./attachmentUrls";

/** Safe MIME types allowed as a server Blob's type — blocks script injection via crafted Content-Type. */
// Note: image/svg+xml is intentionally excluded — SVGs can execute JS if
// loaded in <object>, <embed>, or <iframe> contexts. Only raster formats
// are considered safe for blob: URL rendering via <img>.
const SAFE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "video/mp4",
  "video/webm",
  "video/ogg",
  "video/quicktime",
  "video/3gpp",
  "video/x-m4v",
  "video/x-matroska",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "application/pdf",
]);

/** Sanitize a Content-Type header value for use as a Blob's type. */
export function sanitizeContentType(raw: string): string {
  const mime = raw.split(";")[0]?.trim() ?? "";
  return SAFE_MIME_TYPES.has(mime) ? raw : "application/octet-stream";
}

/** Check if a URL points to the configured OwnCord server. */
export function isServerUrl(url: string): boolean {
  if (serverHost === null) return false;
  try {
    const parsed = new URL(url);
    return parsed.host === serverHost;
  } catch {
    return false;
  }
}

/** An absolute http(s) URL on some host other than the configured server —
 *  content the external-content broker, not the TOFU proxy, fetches. */
export function isExternalUrl(url: string): boolean {
  if (isServerUrl(url)) return false;
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/** Image types the server scales into a bounded preview. A server too old to
 *  scale a WebP answers its /thumb with the file itself. */
const SCALED_IMAGE_MIMES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/webp"]);

/** The server's bounded preview of an image file, or the file itself
 *  on a server that does not advertise thumbnails or for a type the server
 *  passes through unchanged (only JPEG, PNG and WebP are scaled). A HEIC, HEIF
 *  or TIFF always takes the preview: the file itself is not an image to a
 *  webview. */
export function thumbnailUrl(fileUrl: string, mime: string): string {
  if (
    authStore.getState().uploadPolicy?.thumbnails !== true ||
    (!SCALED_IMAGE_MIMES.has(mime) && !isConvertedImageMime(mime)) ||
    !isServerUrl(fileUrl)
  ) {
    return fileUrl;
  }
  const parsed = new URL(fileUrl);
  if (!/^\/api\/v1\/files\/[^/]+$/.test(parsed.pathname)) return fileUrl;
  parsed.pathname += "/thumb";
  return parsed.toString();
}

/** The edge, in pixels, of the small previews the server keeps for avatar-sized slots. */
export type SmallThumbSize = 128 | 256;

/** The server's small preview of an uploaded avatar, `/api/v1/files/{id}/thumb?size=N`, or null for
 *  anything else: an external or data: picture, another route, or a server that does not advertise
 *  thumbnails. The preview is a still; a server that does not know `size` answers its default
 *  preview, which is still far smaller than the original. */
export function smallThumbnailUrl(fileUrl: string, size: SmallThumbSize): string | null {
  if (authStore.getState().uploadPolicy?.thumbnails !== true || !isServerUrl(fileUrl)) return null;
  const parsed = new URL(fileUrl);
  if (parsed.search !== "" || !/^\/api\/v1\/files\/[^/]+$/.test(parsed.pathname)) return null;
  parsed.pathname += "/thumb";
  parsed.search = `?size=${size}`;
  return parsed.toString();
}

/** The URL whose bytes a webview can show in full: the file itself, or for a
 *  HEIC, HEIF or TIFF its JPEG preview. */
export function shownImageUrl(fileUrl: string, mime: string): string {
  return isConvertedImageMime(mime) ? thumbnailUrl(fileUrl, mime) : fileUrl;
}

/**
 * Report whether a URL targets the configured OwnCord server host.
 * @public
 */
export function isTrustedServerUrl(url: string): boolean {
  return isServerUrl(url);
}

/**
 * Server content routes that legitimately require the session bearer token:
 * attachments (channel ACLs), custom emoji and stickers (authenticated so an
 * emoji or sticker is not a tracking pixel) and link preview thumbnails. A server-host URL outside these is fetched without
 * credentials — otherwise a same-host URL someone put in a field the client
 * renders, such as an avatar, makes every viewer issue an authenticated
 * request to an arbitrary path on the server's own origin.
 */
const TOKEN_BEARING_ROUTES = [
  "/api/v1/files/",
  "/api/v1/emoji/",
  "/api/v1/stickers/",
  "/api/v1/link-previews/images/",
];

function isTokenBearingServerPath(pathname: string): boolean {
  return TOKEN_BEARING_ROUTES.some((route) => pathname.startsWith(route));
}

/** The server a request goes to and the sign-in it may carry, read together
 *  from the live session before any await. */
export interface ServerRequestSession {
  readonly host: string;
  readonly token: string | null;
}

/** The current session's server and token, or null when no server is set. */
export function serverRequestSession(): ServerRequestSession | null {
  if (serverHost === null) return null;
  return { host: serverHost, token: getToken() };
}

/** `url` parsed when it is on `session`'s server, else null. Both hosts are in
 *  the normalised form: `setServerHost` normalises the session's, and the URL
 *  parser drops a default port and lowercases. */
export function urlOnSessionServer(url: string, session: ServerRequestSession | null): URL | null {
  if (session === null) return null;
  try {
    const parsed = new URL(url);
    return parsed.host === session.host ? parsed : null;
  } catch {
    return null;
  }
}

/** Whether `session` is still the live one: same server, same sign-in. */
export function isCurrentServerSession(session: ServerRequestSession): boolean {
  return serverHost === session.host && getToken() === session.token;
}

/** Reject when the session a request was started in has been replaced. */
function assertCurrentServerSession(session: ServerRequestSession): void {
  if (isCurrentServerSession(session)) return;
  // i18n-exempt: AbortError cancellation signal, never rendered
  throw new DOMException("The session this request belonged to has ended", "AbortError");
}

/** What an automatic fetch is loading; it picks the label extension on the wire. */
export type MediaKind = "image" | "video" | "audio";

const MEDIA_KIND_EXTENSION: Readonly<Record<MediaKind, string>> = {
  image: "webp",
  video: "mp4",
  audio: "mp3",
};

/** The five server media routes, without an extension, that accept one. */
const SUFFIXABLE_MEDIA_PATHS: readonly RegExp[] = [
  /^\/api\/v1\/files\/[^/.]+(?:\/thumb)?$/,
  /^\/api\/v1\/emoji\/[^/.]+\/image$/,
  /^\/api\/v1\/stickers\/[^/.]+\/image$/,
  /^\/api\/v1\/link-previews\/images\/[^/.]+$/,
];

/** Set once a canonical retry serves the file where the extension path got a proxy's 404: the path in
 *  front of the server does not pass extension paths, so the rest of the session sends canonical ones. */
let suffixingStopped = false;

void registerSessionReset(
  "attachmentServerFetch:suffix",
  () => {
    suffixingStopped = false;
  },
  { phase: "cache" },
); // app-lifetime

/**
 * The path to put on the wire: with the label extension for an automatic
 * media load against a server that advertises `media_suffix`, else the
 * canonical path. Request filters skip paths ending in a media extension; the
 * server ignores which one it is and still sends the file's real type.
 */
export function wireMediaPath(pathname: string, kind: MediaKind | undefined): string {
  if (kind === undefined || suffixingStopped || !mediaSuffixEnabled()) return pathname;
  if (!SUFFIXABLE_MEDIA_PATHS.some((shape) => shape.test(pathname))) return pathname;
  return `${pathname}.${MEDIA_KIND_EXTENSION[kind]}`;
}

/**
 * Fetch a file from the OwnCord server through the Rust HTTP TOFU proxy's
 * loopback origin (cert-pinned) with the session bearer token attached —
 * /api/v1/files/{id} enforces channel ACLs, so an unauthenticated request
 * would 401. The token is only ever sent to the configured server host, and
 * only for the server's own content routes.
 *
 * Server URLs only. An external URL is never fetched directly: images
 * go through the external-content broker (`fetchExternalImage`), and anything
 * else is refused here rather than handed to a general-purpose client.
 *
 * `kind` marks an automatic media load: only then is the label extension added
 * to the fetched path (never to the caller's URL, which stays the cache key).
 * User-initiated downloads pass none.
 */
export async function fetchServerFile(
  url: string,
  extraHeaders: Readonly<Record<string, string>> = {},
  kind?: MediaKind,
): Promise<Response> {
  // Host and token come from one read of the session, before any await.
  const session = serverRequestSession();
  const parsed = urlOnSessionServer(url, session);
  if (session === null || parsed === null) {
    // i18n-exempt: internal guard, logged by the caller, never rendered
    throw new Error("external URLs are fetched only through the broker");
  }
  const origin = await ensureHttpProxy(parsed.host);
  // A session that ended while the tunnel opened sends nothing at all.
  assertCurrentServerSession(session);
  const headers: Record<string, string> = { ...extraHeaders };
  if (session.token !== null && isTokenBearingServerPath(parsed.pathname)) {
    // i18n-exempt: HTTP wire header value, never rendered
    headers["Authorization"] = `Bearer ${session.token}`;
  }
  const wirePath = wireMediaPath(parsed.pathname, kind);
  const reply = await desktop.http.fetch(`${origin}${wirePath}${parsed.search}`, { headers });
  if (wirePath === parsed.pathname || reply.status !== 404 || isServerMediaReply(reply)) {
    return reply;
  }
  // A session that ended meanwhile sends its token nowhere again.
  if (!isCurrentServerSession(session)) return reply;
  return retryCanonical(session, `${origin}${parsed.pathname}${parsed.search}`, headers);
}

/** The server marks every reply to an extension path `Vary: *`; a proxy's own 404 page does not. */
function isServerMediaReply(reply: Response): boolean {
  return reply.headers.get("vary")?.trim() === "*";
}

/**
 * Something in front of the server answered the extension path with its own 404, as a proxy that serves
 * media extensions from disk does. Ask for the canonical path once. Only a real file there means extension
 * paths do not reach the server, so the session stops adding them; any other answer changes nothing.
 */
async function retryCanonical(
  session: ServerRequestSession,
  canonicalUrl: string,
  headers: Record<string, string>,
): Promise<Response> {
  const reply = await desktop.http.fetch(canonicalUrl, { headers });
  const servedFile = reply.ok && !isWebPageContentType(reply.headers.get("content-type"));
  if (servedFile && isCurrentServerSession(session)) {
    suffixingStopped = true;
    log.warn(
      "Media extension paths answered 404 but canonical paths work; sending canonical paths",
    );
  }
  return reply;
}
