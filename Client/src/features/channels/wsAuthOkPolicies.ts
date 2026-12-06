import type { Payload } from "../connection/dispatchContext";
import { applyAuthOkGameActivityPolicy } from "./wsGameActivity";
import { applyAuthOkNotificationDefault } from "./wsNotificationDefaults";

/**
 * The server policies every `auth_ok` restates for the channel feature: the
 * game activity switch and the admin's default notification level. A resume
 * gets no `ready` and neither frame is replayed, so both are applied here.
 */
export function applyAuthOkChannelPolicies(payload: Payload<"auth_ok">): void {
  applyAuthOkGameActivityPolicy(payload);
  applyAuthOkNotificationDefault(payload);
}
