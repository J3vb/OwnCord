/**
 * Host-string normalisation shared by the transport (lib/ws.ts), the chat
 * invite chip, which must not import the WebSocket client, and the address
 * boxes on the connect page.
 */

/** A host lowercased, unbracketed and stripped of a default ":443" (never the
 *  last hextet of a bare IPv6 literal such as "fd00::443"). */
function bareHostWithoutDefaultPort(host: string): string {
  let stripped = host;
  if (host.endsWith(":443")) {
    const rest = host.slice(0, -":443".length);
    if (!rest.includes(":") || rest.endsWith("]")) stripped = rest;
  }
  return stripped.replace(/^\[(.*)\]$/, "$1").toLowerCase();
}

/** Normalise a connect host to the key the TOFU proxies emit; see lib/ws.ts. */
export function normalizeHostForCertCompare(host: string): string {
  return bareHostWithoutDefaultPort(host);
}

/**
 * Wrap a bare (unbracketed) IPv6 literal in brackets so it can be embedded in
 * a URL authority, mirroring the detection api.ts's `isValidHost` uses: more
 * than one colon means the whole string is the address (a single colon is the
 * host:port separator instead), and RFC 3986 gives a bare IPv6 literal no way
 * to carry a port, so this never needs to split one off. A host that is
 * already bracketed (or is a DNS name / IPv4 literal, with or without a port)
 * is returned unchanged.
 */
export function bracketBareIPv6Host(host: string): string {
  if (
    !host.startsWith("[") &&
    (host.match(/:/g) ?? []).length > 1 &&
    /^[0-9A-Fa-f:.]+$/.test(host)
  ) {
    return `[${host}]`;
  }
  return host;
}

/**
 * A server host as the authority WHATWG `URL.host` reports for it: lowercased,
 * a default ":443" dropped (never the last hextet of a bare IPv6 literal such
 * as "fd00::443"), and an IPv6 literal bracketed.
 */
export function normalizeServerAuthority(host: string): string {
  return bracketBareIPv6Host(bareHostWithoutDefaultPort(host));
}

/** `host` with `defaultPort` appended when it names no port, an IPv6 literal
 *  bracketed first so its last hextet is never read as a port. */
export function hostWithDefaultPort(host: string, defaultPort = 443): string {
  const bracketed = bracketBareIPv6Host(host);
  const hasPort = bracketed.startsWith("[") ? bracketed.includes("]:") : bracketed.includes(":");
  return hasPort ? bracketed : `${bracketed}:${defaultPort}`;
}

/**
 * The form of a typed server address the client saves and compares: trimmed,
 * stripped of a pasted link's scheme and path, and lowercased because host
 * names are case-insensitive. A saved host that differs only in case keeps
 * its own spelling, since its stored sign-in is keyed by that exact string.
 */
export function canonicalServerHost(typed: string, savedHosts: Iterable<string> = []): string {
  const lower = typed
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/[/?#].*$/, "")
    .toLowerCase();
  if (lower === "") return lower;
  for (const saved of savedHosts) {
    if (saved.toLowerCase() === lower) return saved;
  }
  return lower;
}

/** Stop phone keyboards capitalising, correcting or spell-checking a server address box. */
export function setAddressInputHints(input: HTMLInputElement): void {
  input.setAttribute("autocapitalize", "none");
  input.setAttribute("autocorrect", "off");
  input.setAttribute("spellcheck", "false");
  input.setAttribute("inputmode", "url");
}
