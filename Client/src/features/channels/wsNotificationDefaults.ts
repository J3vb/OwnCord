// The admin's default notification levels, split out of wsHandlers.ts. Plain
// functions; wsHandlers.ts re-exports and routes them for app/dispatcher.ts.
// They write only the lib-level holder the level resolution reads, never a store.
import {
  replaceChannelNotificationDefaults,
  setChannelNotificationDefault,
  setServerNotificationDefault,
} from "../../lib/prefs/notificationDefaults";
import type { Payload } from "../connection/dispatchContext";
import { serverSetting } from "../connection/serverSettingRow";

/**
 * `default_notification_level`: the admin's server default, from `auth_ok` on
 * every connect and resume and from `server_settings` after a save. A server
 * that states none has no default.
 */
export const notificationDefaultSetting = serverSetting<string>({
  key: "default_notification_level",
  parse: (raw) => (raw === "" || raw === "all" || raw === "mentions" ? raw : undefined),
  fallback: "",
  legacyAuthOk: (payload) => payload.notification_default?.level,
  apply: (level) => {
    setServerNotificationDefault(level);
  },
});

/** `notification_default`: the same default's own frame, from a server older than `server_settings`. */
export function handleNotificationDefault(payload: Payload<"notification_default">): void {
  setServerNotificationDefault(payload.level);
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
