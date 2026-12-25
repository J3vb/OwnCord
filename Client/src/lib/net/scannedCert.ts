/**
 * The certificate a scanned "Add a phone" code names for its server, while that sign-in runs. The
 * first connection to the server is checked against it (`app/certPrompts.ts`). It never trusts a
 * certificate by itself: the native dialog still asks. Once a server answered with another
 * certificate, the expectation stays until a new code is scanned or the app closes.
 */

import { normalizeHostForCertCompare } from "./hostNormalize";

export interface ScannedCert {
  /** Normalized, as certificate events name it. */
  readonly host: string;
  /** Lowercase colon-hex, as certificate events carry it. */
  readonly fingerprint: string;
  /** The scanned text, which the native side reads again for itself. */
  readonly text: string;
}

let expected: (ScannedCert & { readonly onRefused: () => void }) | null = null;
/** By host: the certificate a code named while the server showed another one. */
const kept = new Map<string, ScannedCert>();

/** Expect `fingerprint` (64 hex digits) from `host` until `signal` aborts; `onRefused` runs when the
 *  server shows another one. */
export function expectScannedCert(
  host: string,
  fingerprint: string,
  text: string,
  signal: AbortSignal,
  onRefused: () => void,
): void {
  if (signal.aborted) return;
  const mine = {
    host: normalizeHostForCertCompare(host),
    fingerprint: fingerprint.replace(/..(?!$)/g, "$&:"),
    text,
    onRefused,
  };
  expected = mine;
  kept.delete(mine.host);
  signal.addEventListener(
    "abort",
    () => {
      if (expected === mine) expected = null;
    },
    { once: true },
  );
}

/** The certificate a code names for `host` (normalized), if any. */
export function scannedCertFor(host: string): ScannedCert | null {
  return expected?.host === host ? expected : (kept.get(host) ?? null);
}

/** The server showed another certificate than `cert`. Whether the running sign-in tells the user. */
export function refuseOtherCert(cert: ScannedCert): boolean {
  kept.set(cert.host, cert);
  if (expected !== cert) return false;
  expected.onRefused();
  return true;
}
