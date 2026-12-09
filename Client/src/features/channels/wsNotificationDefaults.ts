// The admin's default notification levels, split out of wsHandlers.ts. Plain
// functions; wsHandlers.ts re-exports and routes them for app/dispatcher.ts.
// They write only the lib-level holder the level resolution reads, never a store.
import {
  replaceChannelNotificationDefaults,
  setChannelNotificationDefault,
  setServerNotificationDefault,
} from "../../lib/prefs/notificationDefaults";
import type { Payload } from "../connection/dispatchContext";

/**
 * `notification_default`: an admin saved the server's default level. Applied at
 * once, so every open app follows without a reconnect.
 */
export function handleNotificationDefault(payload: Payload<"notification_default">): void {
  setServerNotificationDefault(payload.level);
}

/**
 * `auth_ok.notification_default`: the same default on every connect and resume.
 * An older server states none, which is no default.
 */
export function applyAuthOkNotificationDefault(payload: Payload<"auth_ok">): void {
  setServerNotificationDefault(payload.notification_default?.level);
}

/** `ready.channels`: every channel's default at once; a channel without one follows the server. */
export function applyReadyNotificationDefaults(payload: Payload<"ready">): void {
  replaceChannelNotificationDefaults(
    payload.channels.map((ch) => [ch.id, ch.default_notification_level] as const),
  );
}

/**
 * `channel_create` and `channel_update` carry the whole channel, and leave the
 * default out when the channel follows the server, so absent clears it.
 */
export function applyChannelNotificationDefault(
  payload: Payload<"channel_create"> | Payload<"channel_update">,
): void {
  setChannelNotificationDefault(payload.id, payload.default_notification_level);
}

/** `channel_delete`: the deleted channel's default goes with it. */
export function forgetChannelNotificationDefault(channelId: number): void {
  setChannelNotificationDefault(channelId, null);
}
