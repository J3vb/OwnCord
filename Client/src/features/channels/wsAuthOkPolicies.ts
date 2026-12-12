import type { Payload } from "../connection/dispatchContext";
import { applyAuthOkGameActivityPolicy } from "./wsGameActivity";
import { applyAuthOkNotificationDefault } from "./wsNotificationDefaults";
import { applyAuthOkVoiceTextChat } from "./wsVoiceTextChat";

/**
 * The server policies every `auth_ok` restates for the channel feature: the
 * game activity switch, the admin's default notification level and the voice
 * text chat switch. A resume gets no `ready` and none of their frames is
 * replayed, so all are applied here.
 */
export function applyAuthOkChannelPolicies(payload: Payload<"auth_ok">): void {
  applyAuthOkGameActivityPolicy(payload);
  applyAuthOkNotificationDefault(payload);
  applyAuthOkVoiceTextChat(payload);
}
