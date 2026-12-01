// Removal of a saved sign-in the user no longer wants (a deleted profile, an
// auto-connect moved to another server). The native credential store refuses
// to delete one server's credential while another server's session is live,
// so a removal it refused is kept here and tried again once no session runs:
// when the connect page has loaded the saved profiles again, together with the
// removal of any saved sign-in a profile no longer keeps. Nothing here runs at
// import time.

import { deleteCredential } from "../features/connection/credentials";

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

/** Try every refused removal again, and remove the saved sign-in of each of
 *  `candidates` too, for the hosts `stillUnwanted` confirms (a host signed in
 *  to again since keeps its new credential). Resolves to the hosts whose
 *  sign-in is still stored. Never rejects. */
export async function retryRefusedRemovals(
  stillUnwanted: (host: string) => boolean,
  candidates: readonly string[] = [],
): Promise<readonly string[]> {
  const hosts = [...new Set([...refused, ...candidates])];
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
