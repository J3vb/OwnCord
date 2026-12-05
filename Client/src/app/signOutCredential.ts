// What the logout teardown (session.ts) does with the saved sign-in of the
// session that just ended: remove it unless the reason keeps it, and stop the
// connect page from signing straight back in with it. Nothing here runs at
// import time.

import type { LogoutReason } from "@stores/auth.store";
import { setTransientError } from "@stores/ui.store";
import { createLogger } from "@lib/logger";
import * as credentials from "../features/connection/credentials";
import { connectText } from "../i18n/connect";
import { removeSignedOutSignIn } from "./credentialCleanup";

const log = createLogger("main");

/**
 * Settle the saved sign-in of `host` after its session ended for `reason`.
 * `sessionToken` is the token that session ran on, for the web's delete:
 * another tab may have saved a different one since, and that one must
 * survive. `attempt` reads the session's sign-in counter, so a failed removal
 * is not reported over a sign-in started after it.
 */
export function settleSignedOutCredential(
  host: string,
  sessionToken: string,
  reason: LogoutReason | null | undefined,
  attempt: () => number,
): void {
  // A protocol-epoch refusal keeps the credential: the token is still valid,
  // and the update the connect page offers relaunches straight into
  // auto-login with it (sessionStorage — and so the skip flag below — does not
  // survive that relaunch). A quick switch keeps it as well: switching back
  // resumes with it, and the departed session is left for that return.
  if (reason !== "protocol_epoch" && reason !== "server_switch" && reason !== "unreadable_reply") {
    if (__OWNCORD_WEB__) void credentials.deleteCredential(host, sessionToken || undefined);
    else void removeSignOutCredential(host, attempt);
  }
  // Whenever this session must not turn around and auto-login with the
  // credential (removed, or just refused), say so.
  if (reason !== "unreadable_reply") sessionStorage.setItem("owncord:skip-auto-login", "1");
}

/**
 * Remove the saved sign-in of the session the user just signed out of. A
 * removal the store refused or failed waits on the connect page's retry list
 * (credentialCleanup), and the user is told it is still stored, unless a new
 * sign-in has started since.
 */
async function removeSignOutCredential(host: string, attempt: () => number): Promise<void> {
  // A sign-in started since owns the screen: the message is not about it.
  const started = attempt();
  if (await removeSignedOutSignIn(host)) return;
  log.warn("Credential delete failed — the saved sign-in is still stored", { host });
  if (started === attempt()) setTransientError(connectText("session.signInRemoveFailed"));
}
