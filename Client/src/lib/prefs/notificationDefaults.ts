/**
 * The admin's default notification levels for the connected server: one for
 * the server (`auth_ok.notification_default`, the `notification_default`
 * frame) and one per channel (`default_notification_level` on a channel in
 * `ready`, `channel_create` and `channel_update`).
 *
 * These are the two layers of the level resolution that sit between the
 * member's own choices and the device's global level (see
 * `lib/prefs/notificationLevel.ts`). They belong to the signed-in server, so
 * the holder is emptied on every session reset. A server that states nothing
 * (an older one, or an admin who set no default) leaves both layers empty, so
 * resolution behaves exactly as it did before the layers existed.
 *
 * Only the dispatcher's handlers write here; `lib/` cannot import the stores
 * the values arrive through, which is why this is a small holder and not a
 * store.
 */

import { registerSessionReset } from "../net/sessionRegistry";

/** The two levels an admin can set; "nothing" is a member's choice alone. */
export const ADMIN_NOTIFICATION_LEVELS = ["all", "mentions"] as const;

export type AdminNotificationLevel = (typeof ADMIN_NOTIFICATION_LEVELS)[number];

function asAdminLevel(raw: unknown): AdminNotificationLevel | null {
  return typeof raw === "string" && (ADMIN_NOTIFICATION_LEVELS as readonly string[]).includes(raw)
    ? (raw as AdminNotificationLevel)
    : null;
}

let serverDefault: AdminNotificationLevel | null = null;
let channelDefaults: ReadonlyMap<number, AdminNotificationLevel> = new Map();

/** Who wants to hear a default change. Owners remove their own listener. */
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** The admin's server default, or null when none is set. */
export function getServerNotificationDefault(): AdminNotificationLevel | null {
  return serverDefault;
}

/** The admin's default for one channel, or null when it follows the server default. */
export function getChannelNotificationDefault(channelId: number): AdminNotificationLevel | null {
  return channelDefaults.get(channelId) ?? null;
}

/**
 * Set the server default. Anything but "all" or "mentions" (an empty string,
 * a missing field, an unknown value) means none. Returns whether it changed.
 */
export function setServerNotificationDefault(level: unknown): boolean {
  const next = asAdminLevel(level);
  if (next === serverDefault) return false;
  serverDefault = next;
  notify();
  return true;
}

/**
 * Set or clear one channel's default (a missing or unknown value clears it).
 * Returns whether it changed.
 */
export function setChannelNotificationDefault(channelId: number, level: unknown): boolean {
  const next = asAdminLevel(level);
  if ((channelDefaults.get(channelId) ?? null) === next) return false;
  const map = new Map(channelDefaults);
  if (next === null) map.delete(channelId);
  else map.set(channelId, next);
  channelDefaults = map;
  notify();
  return true;
}

/**
 * Replace every channel default at once, as a full `ready` does. Returns
 * whether anything changed.
 */
export function replaceChannelNotificationDefaults(
  entries: Iterable<readonly [number, unknown]>,
): boolean {
  const next = new Map<number, AdminNotificationLevel>();
  for (const [id, raw] of entries) {
    const level = asAdminLevel(raw);
    if (level !== null) next.set(id, level);
  }
  const same =
    next.size === channelDefaults.size &&
    [...next].every(([id, level]) => channelDefaults.get(id) === level);
  if (same) return false;
  channelDefaults = next;
  notify();
  return true;
}

/** Forget every default: the session that learned them is gone. */
export function resetServerNotificationDefaults(): void {
  if (serverDefault === null && channelDefaults.size === 0) return;
  serverDefault = null;
  channelDefaults = new Map();
  notify();
}

/** Call `listener` after any default changes. Returns the remover. */
export function onServerNotificationDefaultsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

void registerSessionReset("notificationDefaults:holder", resetServerNotificationDefaults); // app-lifetime
