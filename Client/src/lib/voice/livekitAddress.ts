/**
 * Which voice addresses a voice_token may name. The server sends the path of
 * its own LiveKit proxy (`/livekit/...`), which the client reaches on the
 * server it is signed in to; a local server may also name a loopback direct
 * address. Leaf module: the platform resolvers and the join path share it.
 */

/** A voice address the client does not connect to. The join that asked for it
 *  fails like any other failed join. */
export class LiveKitAddressError extends Error {
  constructor() {
    // i18n-exempt: diagnostic, logged by the join path and never rendered
    super("voice address is not the server's proxy path");
    this.name = "LiveKitAddressError";
  }
}

/** Whether `url` is a path on the signed-in server (the proxy path). */
export function isProxyPath(url: string): boolean {
  return url.startsWith("/");
}

/** Whether `host` (a host or host:port, IPv6 bracketed or bare) names this
 *  machine: localhost in any case, 127.0.0.1 or ::1. */
export function isLoopbackHost(host: string): boolean {
  let name: string;
  if (host.startsWith("[")) {
    name = host.slice(1, host.indexOf("]"));
  } else if ((host.match(/:/g) ?? []).length > 1) {
    name = host;
  } else {
    name = host.split(":")[0] ?? "";
  }
  name = name.toLowerCase();
  return name === "localhost" || name === "127.0.0.1" || name === "::1";
}

/** True when `url` is a plain ws:/http: URL on a loopback host — exactly the
 *  LiveKit origins tauri.conf.json's connect-src allows. */
export function isLoopbackDirectUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    // CSP has no valid bracketed IPv6 host-source, so the webview blocks [::1];
    // a [::1] LiveKit is reached through the 127.0.0.1 tunnel instead.
    if (hostname.startsWith("[")) return false;
    return (protocol === "ws:" || protocol === "http:") && isLoopbackHost(hostname);
  } catch {
    return false;
  }
}
