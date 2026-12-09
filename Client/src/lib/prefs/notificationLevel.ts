/**
 * Notification level — how much a server is allowed to interrupt you:
 *
 *   - `all`      every message in a channel you are not looking at;
 *   - `mentions` only messages that name you, plus direct messages;
 *   - `nothing`  no popup, no chime, no taskbar flash for the server's
 *                channels. A direct message is never silenced by the level:
 *                it is a person writing to you, not server chatter (Discord
 *                does the same).
 *
 * The default is `mentions` (owner question Q8: "Mentions-only for new
 * installs"), because "every message pings you" is the pain this level exists
 * to answer — an install that has never been configured should not start loud.
 * An install from before the level keeps All (settleNotificationLevelDefault).
 *
 * The level is a device preference, not an account one, for the same reason
 * `channel-mutes.ts`, `desktopNotifications` and `notificationSounds` are: the
 * server has no per-user settings table, and "how much this machine may
 * interrupt me" is a property of the machine. A per-server override is keyed
 * by host (ids are only unique per server, and one webview origin shares one
 * localStorage) and an absent override falls through to the global level.
 *
 * A channel can carry its own level (`channelNotificationLevels:<host>`), which
 * beats the server level in both directions. It is read uncached on purpose:
 * there is no cross-window invalidation to get wrong, and the read is one small
 * JSON parse (the badge reads it once per count via `channelLevelResolver`).
 *
 * An admin can also set a default level for the server and for single
 * channels (`notificationDefaults.ts`), for members who have not chosen a
 * level for that server or channel. The resolution order, first one set wins:
 *
 *   1. the member's device level for the channel;
 *   2. the member's device level for the server;
 *   3. the device global level, with the admin's default for the channel (or,
 *      when the channel has none, for the server) applied to it.
 *
 * The global level is the member's own choice too, but the stored value
 * cannot tell a chosen level from the one `settleNotificationLevelDefault`
 * recorded at first start. So an admin default may only make layer 3 quieter
 * than the global level, never louder: a member who chose Nothing or Only
 * @mentions on this device is never raised to All by a server's default.
 * With no admin default set (an older server, or none chosen) layer 3 is the
 * global level, as it was before admin defaults existed.
 *
 * This module only decides *whether* a level permits a notification; the
 * per-channel mute (`channel-mutes.ts`) and the focused-window check stay
 * where they are. A level of `nothing` is the one case that also silences a
 * channel mention — the mute rule deliberately never does — so the level gate
 * is applied before the mute gate in `notifications.ts`. It never silences a
 * DM; muting that DM still does, through the mute gate.
 */

import { hasInstallEvidence } from "./installEvidence";
import { loadPref, savePref } from "./preferences";
import { getChannelMutesHost } from "./channelMutes";
import {
  getChannelNotificationDefault,
  getServerNotificationDefault,
} from "./notificationDefaults";

export const DEFAULT_NOTIFICATION_LEVEL = "mentions" as const;

/** In the order the settings control offers them, loudest first. */
export const NOTIFICATION_LEVELS = ["all", "mentions", "nothing"] as const;

export type NotificationLevel = (typeof NOTIFICATION_LEVELS)[number];

const GLOBAL_KEY = "notificationLevel";
const SERVER_KEY_PREFIX = "notificationLevel";

function serverKey(): string {
  // The per-server host is owned by channel-mutes (set once on connect); a
  // second copy here and a second MainPage setter would be two writers of the
  // same fact.
  const host = getChannelMutesHost();
  return host === null ? SERVER_KEY_PREFIX : `${SERVER_KEY_PREFIX}:${host}`;
}

/** Sentinel fallback for reads: `loadPref`'s typeof guard rejects a nullish
 *  fallback against a stored string, so an invalid level is spelled "". */
const NO_LEVEL = "";

function asLevel(raw: unknown): NotificationLevel | null {
  return typeof raw === "string" && (NOTIFICATION_LEVELS as readonly string[]).includes(raw)
    ? (raw as NotificationLevel)
    : null;
}

function readLevel(key: string): NotificationLevel | null {
  return asLevel(loadPref<unknown>(key, NO_LEVEL));
}

/** The global level, or the default when unset or corrupt. */
export function getGlobalNotificationLevel(): NotificationLevel {
  return readLevel(GLOBAL_KEY) ?? DEFAULT_NOTIFICATION_LEVEL;
}

/**
 * Records the global level once, at startup. A new install gets `mentions`
 * (owner Q8: "Mentions-only for new installs"). An install with earlier state
 * (`hasInstallEvidence()`) lived with All, so it keeps `all` instead of
 * silently losing channel notifications it used to receive; the user can
 * change it. The caller reads the evidence before any startup write and
 * passes it. Recording the new-install default too is what stops a later
 * launch, which will find this session's keys, from mistaking it for an old
 * install.
 */
export function settleNotificationLevelDefault(evidence: boolean = hasInstallEvidence()): void {
  if (readLevel(GLOBAL_KEY) !== null) return;
  savePref(GLOBAL_KEY, evidence ? "all" : DEFAULT_NOTIFICATION_LEVEL);
}

export function setGlobalNotificationLevel(level: NotificationLevel): void {
  savePref(GLOBAL_KEY, level);
}

/**
 * The connected server's override, or null when it has none (so the caller
 * falls back to the global level).
 */
export function getServerNotificationLevel(): NotificationLevel | null {
  const scopedKey = serverKey();
  // A miss at the scoped key reads nothing; there is no pre-scoping legacy key
  // because this preference is new, so no read-through migration is needed.
  return readLevel(scopedKey);
}

export function setServerNotificationLevel(level: NotificationLevel): void {
  savePref(serverKey(), level);
}

export function clearServerNotificationLevel(): void {
  savePref(serverKey(), null);
}

/** How much each level lets through, so two levels can be compared. */
const LOUDNESS: Readonly<Record<NotificationLevel, number>> = { nothing: 0, mentions: 1, all: 2 };

/**
 * The global level with an admin default applied: the default wins only when
 * it is quieter, so it can lower the member's level and never raise it.
 */
function applyAdminDefault(
  admin: NotificationLevel | null,
  global: NotificationLevel,
): NotificationLevel {
  return admin !== null && LOUDNESS[admin] < LOUDNESS[global] ? admin : global;
}

/**
 * The admin's server default when it decides the server's level for a member
 * who has not chosen one (it is not louder than the global level), else null.
 */
export function serverNotificationDefaultInForce(): NotificationLevel | null {
  const admin = getServerNotificationDefault();
  return admin !== null && LOUDNESS[admin] <= LOUDNESS[getGlobalNotificationLevel()] ? admin : null;
}

/**
 * What a channel resolves to when the member has chosen nothing for it
 * (layers 2 and 3): what "follow the default" means for that channel.
 */
export function defaultNotificationLevelForChannel(channelId: number): NotificationLevel {
  return (
    getServerNotificationLevel() ??
    applyAdminDefault(
      getChannelNotificationDefault(channelId) ?? getServerNotificationDefault(),
      getGlobalNotificationLevel(),
    )
  );
}

const CHANNEL_KEY_PREFIX = "channelNotificationLevels";

function channelKey(): string | null {
  const host = getChannelMutesHost();
  return host === null ? null : `${CHANNEL_KEY_PREFIX}:${host}`;
}

/**
 * The connected server's per-channel overrides, as a map. A malformed entry
 * (an unknown level, a non-positive id) is skipped and the rest kept; a
 * corrupt value reads as no overrides. With no host there is nothing to key
 * on, so it is empty.
 */
export function listChannelNotificationOverrides(): ReadonlyMap<number, NotificationLevel> {
  const out = new Map<number, NotificationLevel>();
  const key = channelKey();
  if (key === null) return out;
  const raw = loadPref<unknown>(key, {});
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  for (const [idText, value] of Object.entries(raw)) {
    const id = Number(idText);
    const level = asLevel(value);
    if (Number.isInteger(id) && id > 0 && level !== null) out.set(id, level);
  }
  return out;
}

/** The channel's own level, or null when it follows the server default. */
export function getChannelNotificationLevel(channelId: number): NotificationLevel | null {
  return listChannelNotificationOverrides().get(channelId) ?? null;
}

/**
 * Sets a channel's level, or clears it with null (back to the server default).
 * Does nothing without a host: channel ids mean nothing without a server.
 */
export function setChannelNotificationLevel(
  channelId: number,
  level: NotificationLevel | null,
): void {
  const key = channelKey();
  if (key === null || !Number.isInteger(channelId) || channelId <= 0) return;
  const next = new Map(listChannelNotificationOverrides());
  if (level === null) next.delete(channelId);
  else next.set(channelId, level);
  savePref(key, Object.fromEntries(next));
}

/**
 * The level in force for one channel, by the order in the header. The
 * member's own channel level wins both ways, so a channel at All notifies in a
 * server at Nothing.
 */
export function channelNotificationLevel(channelId: number): NotificationLevel {
  return getChannelNotificationLevel(channelId) ?? defaultNotificationLevelForChannel(channelId);
}

/** `channelNotificationLevel` for many channels, reading storage once. */
export function channelLevelResolver(): (channelId: number) => NotificationLevel {
  const overrides = listChannelNotificationOverrides();
  const memberServer = getServerNotificationLevel();
  const global = getGlobalNotificationLevel();
  const serverDefault = getServerNotificationDefault();
  return (channelId) =>
    overrides.get(channelId) ??
    memberServer ??
    applyAdminDefault(getChannelNotificationDefault(channelId) ?? serverDefault, global);
}

export interface NotificationSubject {
  /** Whether the message names the reader (@mention or @everyone). */
  readonly mentioned: boolean;
  /** Whether the message is in a direct-message channel. */
  readonly isDm: boolean;
}

/**
 * Whether `level` permits a notification for `subject`.
 *
 * A direct message is addressed to you, so every level lets it through — a DM
 * is a message to you, not server chatter. `nothing` admits nothing else, the
 * one case that overrides the mute module's "a mention is never silenced"
 * rule for a channel; that is what choosing it means.
 */
export function shouldNotifyForLevel(
  level: NotificationLevel,
  subject: NotificationSubject,
): boolean {
  if (subject.isDm) return true;
  switch (level) {
    case "nothing":
      return false;
    case "all":
      return true;
    case "mentions":
      return subject.mentioned || subject.isDm;
    default:
      return false;
  }
}
