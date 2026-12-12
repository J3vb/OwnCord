// Server to client WebSocket payloads: typing, presence, channels, voice and direct messages.

import type {
  AdminNotificationLevelWire,
  ChannelType,
  ForumSettings,
  TextChatWire,
  UserStatus,
  VoiceQuality,
} from "./wireCommon";

/** The game a member is playing, as it rides `presence` and `activity_update`. */
export interface GameActivity {
  readonly name: string;
  /** Unix milliseconds the game started (the server clamps it to the last 24 h). */
  readonly started_at: number;
}

/** The song a member is listening to, as it rides `presence` and `listening_update`. */
export interface ListeningActivity {
  readonly title: string;
  /** May be empty. */
  readonly artist: string;
  /** The app that plays it ("Spotify"). */
  readonly player: string;
  /** Unix milliseconds the song would have started at (now minus the position). */
  readonly started_at: number;
  /** The song's length in milliseconds; 0 = unknown. */
  readonly duration_ms: number;
}

export interface TypingPayload {
  readonly channel_id: number;
  readonly user_id: number;
  readonly username: string;
}

export interface PresencePayload {
  readonly user_id: number;
  readonly status: UserStatus;
  /** The user's current custom status line. Always present on the wire
   *  (null = none), so a cleared text is distinguishable from an event that
   *  simply does not mention it. */
  readonly custom_status?: string | null;
  /** The game the user is playing. Always present on a server with
   *  `game_activity` (null = none); absent from an older one, where the store
   *  leaves the shown game alone. */
  readonly activity?: GameActivity | null;
  /** The song the user is listening to. Always present on a server
   *  with `listening_activity` (null = none); absent from an older one. */
  readonly listening?: ListeningActivity | null;
  /** True when the user is on the Android app. Absent means not: the server
   *  omits it when false. */
  readonly mobile?: boolean;
}

/** See ReadyChannel.join_to_create, temp_room, temp_owner_id — absent means unchanged. */
export interface ChannelTempVoiceFields {
  readonly join_to_create?: boolean;
  readonly temp_room?: boolean;
  readonly temp_owner_id?: number;
}

export interface ChannelCreatePayload extends ChannelTempVoiceFields {
  readonly id: number;
  readonly name: string;
  readonly type: ChannelType;
  readonly category: string | null;
  /** See ReadyChannel.category_id. */
  readonly category_id: number;
  /** See ReadyChannel.category_position. */
  readonly category_position?: number;
  readonly topic?: string;
  /** See ReadyChannel.forum. */
  readonly forum?: ForumSettings;
  readonly position: number;
  readonly slow_mode?: number;
  /** See ReadyChannel.nsfw — the age-restriction label the server enforces. */
  readonly nsfw?: boolean;
  /** See ReadyChannel.private — absent means unchanged. */
  readonly private?: boolean;
  /** Voice capacity limits (0 = unlimited). See ReadyChannel. */
  readonly voice_max_users?: number;
  readonly voice_max_video?: number;
  /** See ReadyChannel.password_protected — absent means unchanged. */
  readonly password_protected?: boolean;
  /** See ReadyChannel.afk — absent means unchanged. */
  readonly afk?: boolean;
  /**
   * This viewer's composer affordance — see ReadyChannel.can_send.
   *
   * Every channel_create is addressed to one client — at channel creation
   * and when a role or override edit changes who may post
   * (RefreshChannelVisibility) — and carries this viewer's verdict.
   */
  readonly can_send: boolean;
  /**
   * This viewer's voice-moderation affordance — see
   * ReadyChannel.can_moderate_voice. Same targeted-only, absent-means-
   * unchanged rules as can_send.
   */
  readonly can_moderate_voice?: boolean;
  /** This viewer's move affordance — see ReadyChannel.can_move_voice. Absent means unchanged. */
  readonly can_move_voice?: boolean;
  /** This viewer's message affordances — see ReadyChannel. can_react absent means unchanged. */
  readonly can_delete_others: boolean;
  readonly can_pin: boolean;
  readonly can_react?: boolean;
  /** Composer affordances — see ReadyChannel. Absent means unchanged. */
  readonly can_attach?: boolean;
  readonly can_bypass_slow_mode?: boolean;
  /** See ReadyChannel.default_notification_level. */
  readonly default_notification_level?: AdminNotificationLevelWire;
  /** See ReadyChannel.text_chat. */
  readonly text_chat?: TextChatWire;
}

export interface ChannelUpdatePayload extends ChannelTempVoiceFields {
  readonly id: number;
  readonly name?: string;
  readonly topic?: string;
  /** See ReadyChannel.forum — absent means unchanged. */
  readonly forum?: ForumSettings;
  /**
   * The category the channel now sits under ("" = uncategorized). Moving a
   * channel between categories is an edit, so the broadcast carries it and
   * the sidebar regroups without a reconnect.
   */
  readonly category?: string | null;
  /** See ReadyChannel.category_id — absent means unchanged. */
  readonly category_id?: number;
  /** See ReadyChannel.category_position — absent means unchanged. */
  readonly category_position?: number;
  readonly position?: number;
  readonly slow_mode?: number;
  /** See ReadyChannel.nsfw — the age-restriction label the server enforces. */
  readonly nsfw?: boolean;
  /** See ReadyChannel.private — absent means unchanged. */
  readonly private?: boolean;
  /** Voice capacity limits (0 = unlimited). See ReadyChannel. */
  readonly voice_max_users?: number;
  readonly voice_max_video?: number;
  /** See ReadyChannel.password_protected — absent means unchanged. */
  readonly password_protected?: boolean;
  /** See ReadyChannel.afk — absent means unchanged. */
  readonly afk?: boolean;
  /**
   * See ReadyChannel.default_notification_level. Unlike the fields above,
   * absent here means the channel now follows the server default: the server
   * sends the whole channel on an update and leaves the field out when unset.
   */
  readonly default_notification_level?: AdminNotificationLevelWire;
  /** See ReadyChannel.text_chat. Absent here means the channel now follows the server switch. */
  readonly text_chat?: TextChatWire;
}

/** nsfw_ack — the caller acknowledged or revoked a labelled channel on another device. */
export interface NsfwAckPayload {
  readonly channel_id: number;
  readonly acknowledged: boolean;
}

export interface ChannelDeletePayload {
  readonly id: number;
}

export interface VoiceStatePayload {
  readonly channel_id: number;
  readonly user_id: number;
  readonly username: string;
  readonly muted: boolean;
  readonly deafened: boolean;
  readonly camera: boolean;
  readonly screenshare: boolean;
  /** Moderator-imposed; the user cannot lift these themselves. Optional so an
   *  older server's payload still parses. */
  readonly server_muted?: boolean;
  readonly server_deafened?: boolean;
}

/** Server -> Client: a server voice channel's running session. `started_at_ms`
 *  is when someone joined it while empty (server clock), `status` the line
 *  anyone in it set ("" for none, `status_by` 0 then). `rev` rises on every
 *  change; keep the highest per channel. */
export interface VoiceChannelSessionPayload {
  readonly channel_id: number;
  readonly started_at_ms: number;
  readonly status: string;
  readonly status_by: number;
  readonly rev: number;
}

/** Server -> Client: the server moved this client to another voice channel,
 *  by a moderator (no `reason`), the AFK sweep (`reason: "afk"`), or a join of a
 *  "Join to create" channel, which opened the member's own room (`reason: "temp_room"`). */
export interface VoiceMovedPayload {
  readonly to_channel_id: number;
  readonly reason?: "afk" | "temp_room";
  /** The moderator who made the move; absent for the AFK sweep, a room move and on older servers. */
  readonly by_user_id?: number;
}

/** Server -> Client: a moderator removed this client from voice. */
export interface VoiceDisconnectedPayload {
  readonly channel_id: number;
  readonly reason: string;
}

export interface VoiceLeavePayload {
  readonly channel_id: number;
  readonly user_id: number;
}

export interface VoiceConfigPayload {
  readonly channel_id: number;
  readonly quality: VoiceQuality;
  readonly bitrate: number;
  readonly max_users: number;
}

/** Argument shape for `voice.store.setSpeakers` — fed by LiveKit's
 *  ActiveSpeakersChanged, not by a wire message. */
export interface VoiceSpeakersPayload {
  readonly channel_id: number;
  readonly speakers: readonly number[];
}

export interface VoiceTokenPayload {
  readonly channel_id: number;
  readonly token: string;
  readonly url: string;
  readonly direct_url?: string;
  readonly is_key_holder?: boolean;
}

/**
 * `game_activity_policy` — an admin turned game activity on or off for the
 * server. Unsequenced and not replayed; `auth_ok` carries the same
 * value on every connect and resume.
 */
export interface GameActivityPolicyPayload {
  readonly enabled: boolean;
}

/**
 * `video_bitrate_cap` — an admin saved the server's video upload cap. Bits per
 * second for one person's camera and screen share together; 0 means no cap.
 * Unsequenced and not replayed; `auth_ok` carries the same value on every
 * connect and resume.
 */
export interface VideoBitrateCapPayload {
  readonly max_video_bitrate: number;
}

/**
 * `voice_room_warning` — a voice room reached 80% of its size limit. Sent only
 * to online administrators, at most once per room per 30 minutes.
 * `limit` is the room's limit after the server-wide one, 0 when the server
 * sets none;
 * `measured` is the room size measured on a 2 vCPU server. Unsequenced and
 * never replayed.
 */
export interface VoiceRoomWarningPayload {
  readonly channel_id: number;
  readonly users: number;
  readonly limit: number;
  readonly measured: number;
}

/**
 * `notification_default` — an admin saved the server's default notification
 * level: "all", "mentions", or "" when none is set. Unsequenced and not
 * replayed; `auth_ok` carries the same value on every connect and resume.
 */
export interface NotificationDefaultPayload {
  readonly level: "" | AdminNotificationLevelWire;
}

/**
 * `voice_text_chat` — an admin saved the server switch for voice channel text
 * chat. Unsequenced and not replayed; `auth_ok` carries the same value on
 * every connect and resume.
 */
export interface VoiceTextChatPayload {
  readonly enabled: boolean;
}

/**
 * Server settings by setting key, as the server's settings table names them
 * (`voice_text_chat_enabled`, `default_notification_level`, ...). Values are
 * checked by each setting's own row on the client, so a key this app does not
 * know is ignored.
 */
export type ServerSettingsValues = Readonly<Record<string, unknown>>;

/**
 * `server_settings` — an admin save changed these server settings. Unsequenced
 * and not replayed; `auth_ok.server_settings` carries every one on each
 * connect and resume.
 */
export interface ServerSettingsPayload {
  readonly settings: ServerSettingsValues;
}

// -----------------------------------------------------------------------------
// DM Payloads (Server → Client)
// -----------------------------------------------------------------------------

/** DM recipient object in DM channel payloads. */
export interface DmRecipient {
  readonly id: number;
  readonly username: string;
  readonly avatar: string;
  readonly status: string;
  /** Chosen nickname, "" when unset. Absent from pre-phase-6 servers. */
  readonly display_name?: string;
  /** True when this person is on the Android app. Absent = not. */
  readonly mobile?: boolean;
}

/** DM channel object in ready payload and dm_channel_open event. */
export interface DmChannelPayload {
  readonly channel_id: number;
  /**
   * The other participant of a 1:1 DM. Retained for backward compatibility;
   * for a group it carries the first of `recipients` so an older payload
   * shape still renders something. Prefer `recipients`.
   */
  readonly recipient: DmRecipient;
  /**
   * Every participant except the current user. Absent from pre-group servers,
   * where `recipient` is the whole membership.
   */
  readonly recipients?: readonly DmRecipient[];
  /** Optional group name. "" (or absent) for a 1:1 DM. */
  readonly name?: string;
  /** True for a group DM. Absent from pre-group servers, which had none. */
  readonly is_group?: boolean;
  /**
   * The group's owner (user id). Groups only, and only from a server with
   * group DM member management; its absence on a group means member management is unavailable.
   */
  readonly owner_id?: number;
  /**
   * The group's icon: "/api/v1/files/{id}", or "" for none. Absent from a
   * server without group icons; absent and "" both mean no icon.
   */
  readonly icon?: string;
  readonly last_message_id: number | null;
  readonly last_message: string;
  readonly last_message_at: string;
  readonly unread_count: number;
  /**
   * Unread messages in this DM that mention the current user. Absent from
   * older servers, which shipped no DM mention state at all — treat as 0.
   */
  readonly mention_count?: number;
  /**
   * The caller's read pointer in this DM (see ReadyChannel). Only the ready and
   * GET /dms entries carry it; dm_channel_open frames omit it.
   */
  readonly last_read_message_id?: number;
}

/**
 * The viewer's pinned channels and DMs: the whole list, oldest pin first, and
 * the revision of the list. A higher `rev` supersedes a lower one. Carried by
 * `sidebar_pins_update` and as `ready.sidebar_pins`.
 */
export interface SidebarPinsPayload {
  readonly channel_ids: readonly number[];
  readonly rev: number;
}

/**
 * sidebar_pin_ok: the pin state the server now holds for one channel, with the whole list and rev
 * it left, so the requesting socket is current even if the `sidebar_pins_update` is lost.
 */
export interface SidebarPinOkPayload extends SidebarPinsPayload {
  readonly channel_id: number;
  readonly pinned: boolean;
}
