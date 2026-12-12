/**
 * The certificate fingerprint this app last saw trusted for each server, as
 * the native transport reported it. An invite link carries it so the friend's
 * app can pin the same certificate on first connect (Rust `invite_vouch.rs`).
 * Memory only, cleared with the session: every tunneled request reports the
 * pin again, so it refills as soon as the next server answers.
 */

import { normalizeHostForCertCompare } from "./hostNormalize";
import { registerSessionReset } from "./sessionRegistry";

const COLON_HEX = /^[0-9a-f]{2}(?::[0-9a-f]{2}){31}$/;

const trusted = new Map<string, string>();
void registerSessionReset("net:trustedCerts", () => trusted.clear()); // app-lifetime

/** Remember `fingerprint` (lowercase colon-hex) as trusted for `host`. */
export function noteTrustedCert(host: string, fingerprint: string): void {
  const fp = fingerprint.toLowerCase();
  if (!COLON_HEX.test(fp)) return;
  trusted.set(normalizeHostForCertCompare(host), fp);
}

/**
 * The trusted fingerprint for `host` as 64 hex digits, the form an invite link
 * carries, or undefined when none has been seen (the browser client, a server
 * not connected yet).
 */
export function trustedCertForLink(host: string | undefined): string | undefined {
  if (host === undefined || host === "") return undefined;
  return trusted.get(normalizeHostForCertCompare(host))?.replaceAll(":", "");
}
