import type { Payload } from "../connection/dispatchContext";
import { applyAuthOkGameActivityPolicy } from "./wsGameActivity";

/**
 * The server policies every `auth_ok` restates for the channel feature that
 * are not yet server settings rows: the game activity switch. A resume gets no
 * `ready` and its frame is not replayed, so it is applied here.
 */
export function applyAuthOkChannelPolicies(payload: Payload<"auth_ok">): void {
  applyAuthOkGameActivityPolicy(payload);
}
