// Removal of a saved sign-in the user no longer wants (a deleted profile, an
// auto-connect moved to another server, a sign-out). The native credential
// store refuses to delete one server's credential while another server's
// session is live, and a locked OS keyring can refuse or fail any removal, so
// a removal that did not finish is kept here and tried again once no session
// runs: when the connect page has loaded the saved profiles again. That load
// also quietly removes any stored sign-in no saved server keeps any more.
// Nothing here runs at import time.

import { normalizeHostForCertCompare } from "@lib/net/hostNormalize";
import type { ServerProfile } from "@lib/presence/profiles";
import { deleteCredential, loadCredential } from "../features/connection/credentials";

/** Why a removal is waiting: the saved servers no longer keep the sign-in
 *  (`profile`), or the user signed out of it (`signOut`). */
type RemovalReason = "profile" | "signOut";

/** A host's waiting removal, if any (`reason`), and how many sign-ins to it
 *  have been saved this run (`saves`), so a removal that finishes after a
 *  newer save cannot put that host back on the list. */
interface HostRemoval {
  readonly reason: RemovalReason | null;
  readonly saves: number;
}

/** Hosts whose saved sign-in removal was refused or failed, and hosts signed
 *  in to and saved again, this app run. */
const refused = new Map<string, HostRemoval>();

function savesOf(host: string): number {
  return refused.get(host)?.saves ?? 0;
}

function waiting(host: string): RemovalReason | null {
  return refused.get(host)?.reason ?? null;
}

function setReason(host: string, reason: RemovalReason | null): void {
  const saves = savesOf(host);
  if (reason === null && saves === 0) refused.delete(host);
  else refused.set(host, { reason, saves });
}

/** Delete `host`'s saved sign-in and record the outcome for `reason`, unless
 *  a sign-in to the host was saved while the delete ran. */
async function attemptRemoval(host: string, reason: RemovalReason): Promise<boolean> {
  const saves = savesOf(host);
  let removed: boolean;
  try {
    removed = await deleteCredential(host);
  } catch {
    removed = false;
  }
  if (savesOf(host) !== saves) return removed;
  if (removed) setReason(host, null);
  // A sign-out's removal is retried whatever the profiles keep; a later
  // profile removal does not weaken that.
  else if (waiting(host) !== "signOut") setReason(host, reason);
  return removed;
}

/** Remove `host`'s saved sign-in. False when it is still stored; the removal
 *  is then retried by `retryRefusedRemovals`. Never rejects. */
export function removeSavedSignIn(host: string): Promise<boolean> {
  return attemptRemoval(host, "profile");
}

/** Remove the saved sign-in of a session the user signed out of. False when
 *  it is still stored; `retryRefusedRemovals` then tries again whatever the
 *  saved server's remember choices are, until `keepSavedSignIn` says the host
 *  was signed in to and saved again. Never rejects. */
export function removeSignedOutSignIn(host: string): Promise<boolean> {
  return attemptRemoval(host, "signOut");
}

/** A sign-in to `host` is being saved: a removal waiting for the host, or
 *  still running, must not delete it or come back to the list. */
export function keepSavedSignIn(host: string): void {
  refused.set(host, { reason: null, saves: savesOf(host) + 1 });
}

/** A saved sign-in nobody keeps: not the live session's host, and no profile
 *  on the host keeps the password or auto-connect. A profile saved before
 *  the password flag existed keeps its sign-in. */
export function isSignInUnwanted(
  host: string,
  liveHost: string | undefined,
  profiles: readonly ServerProfile[],
): boolean {
  const key = normalizeHostForCertCompare(host);
  if (liveHost !== undefined && normalizeHostForCertCompare(liveHost) === key) return false;
  return !profiles.some(
    (p) =>
      normalizeHostForCertCompare(p.host) === key &&
      (p.autoConnect === true || p.rememberPassword !== false),
  );
}

/** Try every refused removal again: a sign-out's always, any other for the
 *  hosts `stillUnwanted` confirms (a host signed in to again since keeps its
 *  new credential). Resolves to the hosts whose sign-in is still stored.
 *  Never rejects. */
export async function retryRefusedRemovals(
  stillUnwanted: (host: string) => boolean,
): Promise<readonly string[]> {
  const hosts = [...refused.keys()].filter((host) => waiting(host) !== null);
  const outcomes = await Promise.all(
    hosts.map(async (host) => {
      const reason = waiting(host);
      if (reason === null) return true;
      if (reason !== "signOut" && !stillUnwanted(host)) {
        setReason(host, null);
        return true;
      }
      return attemptRemoval(host, reason);
    }),
  );
  return hosts.filter((_, i) => outcomes[i] !== true);
}

/** Remove the stored sign-in of each of `candidates` that `stillUnwanted`
 *  confirms, both before and after the store is read. Nobody asked for these
 *  removals, so they are quiet: a host with nothing stored is left alone, and
 *  a store that cannot be read or refuses the removal is neither reported nor
 *  retried. A host already waiting on a refused removal is left to
 *  `retryRefusedRemovals`. Never rejects. */
export async function removeUnwantedSignIns(
  stillUnwanted: (host: string) => boolean,
  candidates: readonly string[],
): Promise<void> {
  const hosts = [...new Set(candidates)].filter(
    (host) => waiting(host) === null && stillUnwanted(host),
  );
  await Promise.all(
    hosts.map(async (host) => {
      try {
        if ((await loadCredential(host)) === null || !stillUnwanted(host)) return;
        await deleteCredential(host);
      } catch {
        // Quiet by design: see above.
      }
    }),
  );
}
