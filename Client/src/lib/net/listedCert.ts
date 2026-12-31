/**
 * What the public server list says about a server's certificate, for the first-use prompt, and the
 * servers only looked at in Discover. A look never leads to that prompt: the native side refuses the
 * unconfirmed certificate as always, and the refusal is enough to know that the server answers.
 */

import { normalizeHostForCertCompare } from "./hostNormalize";
import { registerSessionReset } from "./sessionRegistry";

/** Both by normalized host, as certificate events name it. */
const listed = new Map<string, string>();
const looks = new Map<string, () => void>();
// A look ends with the sign-in page that started it: ending it here could still raise its prompt.
void registerSessionReset("net:listedCert", () => listed.clear()); // app-lifetime

/** Remember the fingerprint (lowercase colon-hex, "" for none) the list gives for `host`. */
export function noteListedCert(host: string, fingerprint: string): void {
  const key = normalizeHostForCertCompare(host);
  if (fingerprint === "") listed.delete(key);
  else listed.set(key, fingerprint);
}

/** A newer copy of the list is here: it replaces what older copies said. */
export function renewListedCerts(fingerprintOf: (host: string) => string | undefined): void {
  for (const host of listed.keys()) noteListedCert(host, fingerprintOf(host) ?? "");
}

/** Whether `fingerprint` is the one the list gives for `host`; null when the list gives none. */
export function matchesListedCert(host: string, fingerprint: string): boolean | null {
  const known = listed.get(normalizeHostForCertCompare(host));
  return known === undefined ? null : known === fingerprint.toLowerCase();
}

/**
 * Look at `host` without a first-use prompt; `onAnswer` runs when it shows a new certificate. The
 * returned function ends this look, and only this one.
 */
export function startLook(host: string, onAnswer: () => void): () => void {
  const key = normalizeHostForCertCompare(host);
  looks.set(key, onAnswer);
  return () => {
    if (looks.get(key) === onAnswer) looks.delete(key);
  };
}

/** Whether a first certificate from `host` (normalized) came from a look, which is then told. */
export function answeredLook(host: string): boolean {
  const onAnswer = looks.get(host);
  onAnswer?.();
  return onAnswer !== undefined;
}
