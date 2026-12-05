/**
 * Desktop HTTP: the native surface behind the `HttpClient` contract — the
 * request goes out through the host's own client, so the app never has to
 * trust an unpinned TLS certificate itself.
 *
 * Lifted from `lib/api.ts`. The host client already implements the
 * Web-standard signature, so this is a pass-through: same URL, the caller's
 * init plus a redirect limit of none (and, for loopback, a direct route past
 * any OS proxy), same `Response` back.
 *
 * `onUploadProgress` (B11b) subscribes to the `upload-progress` event the Rust
 * HTTP proxy emits while an upload's body crosses the loopback tunnel — the
 * webview never sees those bytes, so they arrive out of band. The event API
 * is a static import here for the same reason it is in `trayStatus.ts`: it
 * already loads with the entry, so it adds nothing to startup.
 */
import { fetch } from "@tauri-apps/plugin-http";
import { listen } from "@tauri-apps/api/event";
import { createLogger } from "@lib/logger";
import type { HttpClient, UploadProgress } from "../contracts/http";

const log = createLogger("http");

/** The native client's redirect limit: none is followed. */
const NO_REDIRECTS = 0;

/** The hosts our own tunnels listen on. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);

/**
 * Sends a loopback request direct, past any OS proxy. The native client applies
 * the Windows and macOS system proxy settings, which carry no loopback
 * exception (a Windows `<local>` entry does not match `127.0.0.1`), so a tunnel
 * request would go to the proxy, which cannot reach this machine. A request
 * that names its own proxy stops the client reading the system settings, and
 * this one is bypassed for every loopback host, so it is never dialled. That
 * holds only while `NO_REDIRECTS` stops a redirect to another host.
 */
const DIRECT_TO_LOOPBACK = {
  all: { url: "http://127.0.0.1:9", noProxy: "127.0.0.1,::1,localhost" },
};

function isLoopback(url: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

export const http: HttpClient = {
  // Every request through the tunnel names one route on one server and never
  // follows a redirect: a 3xx comes back to the caller as the reply itself,
  // a non-ok `Response` like any other HTTP error. Set here, the one place
  // every tunnel request passes, so no caller can leave it out.
  // A loopback URL (every tunnel request) also goes direct past an OS proxy.
  fetch: (url, init) =>
    fetch(url, {
      ...init,
      maxRedirections: NO_REDIRECTS,
      ...(isLoopback(url) ? { proxy: DIRECT_TO_LOOPBACK } : {}),
    }),
  onUploadProgress(handler: (progress: UploadProgress) => void): () => void {
    let active = true;
    let unlisten: (() => void) | null = null;
    void listen<UploadProgress>("upload-progress", (event) => {
      if (active) handler(event.payload);
    })
      .then((stop) => {
        if (active) unlisten = stop;
        else stop();
      })
      .catch((err: unknown) => log.warn("upload-progress listen failed", err));
    return () => {
      active = false;
      unlisten?.();
    };
  },
};
