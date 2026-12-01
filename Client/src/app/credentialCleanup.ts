// Removal of a saved sign-in the user no longer wants (a deleted profile, an
// auto-connect moved to another server). The native credential store refuses
// to delete one server's credential while another server's session is live,
// so a removal it refused is kept here and tried again once no session runs:
// when the connect page has loaded the saved profiles again. That load also
// quietly removes any stored sign-in no saved server keeps any more. Nothing
// here runs at import time.

import { deleteCredential, loadCredential } from "../features/connection/credentials";

/** Hosts whose saved sign-in removal was refused or failed, this app run. */
const refused = new Set<string>();

/** Remove `host`'s saved sign-in. False when it is still stored; the removal
 *  is then retried by `retryRefusedRemovals`. Never rejects. */
export async function removeSavedSignIn(host: string): Promise<boolean> {
  let removed: boolean;
  try {
    removed = await deleteCredential(host);
  } catch {
    removed = false;
  }
  if (removed) refused.delete(host);
  else refused.add(host);
  return removed;
}

/** Try every refused removal again, for the hosts `stillUnwanted` confirms
 *  (a host signed in to again since keeps its new credential). Resolves to
 *  the hosts whose sign-in is still stored. Never rejects. */
export async function retryRefusedRemovals(
  stillUnwanted: (host: string) => boolean,
): Promise<readonly string[]> {
  const hosts = [...refused];
  const outcomes = await Promise.all(
    hosts.map(async (host) => {
      if (!stillUnwanted(host)) {
        refused.delete(host);
        return true;
      }
      return removeSavedSignIn(host);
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
    (host) => !refused.has(host) && stillUnwanted(host),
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
