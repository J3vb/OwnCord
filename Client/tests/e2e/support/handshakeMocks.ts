// The mocked sign-in frame and health reply, with the fields the real server
// sends. Kept free of Playwright imports so a contract test can compare them
// with the server's own transcript and structs (tests/contract).

/**
 * `auth_ok` as a server on its default settings sends it to a user with no
 * profile text. upload_policy carries the default 100 MiB cap; the other
 * policies are the values a fresh server starts with.
 */
export const MOCK_AUTH_OK = {
  type: "auth_ok",
  payload: {
    user: {
      id: 1,
      username: "testuser",
      avatar: "",
      role: "admin",
      role_ids: [1],
      display_name: null,
      about: null,
      banner: null,
      banner_color: null,
      custom_status: null,
      custom_status_expires_at: null,
      status: "online",
    },
    server_name: "Test Server",
    motd: "Welcome to the test server",
    replay_source: "none",
    upload_policy: { max_upload_bytes: 100 * 1024 * 1024 },
    game_activity_policy: { enabled: true },
    video_bitrate_cap: { max_video_bitrate: 0 },
    notification_default: { level: "" },
    voice_text_chat: { enabled: true },
    server_settings: {
      default_notification_level: "",
      voice_text_chat_enabled: true,
      voice_video_fec_enabled: true,
      game_activity_enabled: true,
      voice_max_video_kbps: 0,
    },
  },
};

export interface HealthReply {
  status: "ok" | "degraded";
  uptime: number;
  online_users: number;
  /** Only on a degraded reply: the subsystem that failed. */
  reason?: "hub" | "database" | "disk";
}

/** A `GET /api/v1/health` body; a case overrides only what it is about. */
export function healthReply(overrides: Partial<HealthReply> = {}): HealthReply {
  return { status: "ok", uptime: 3600, online_users: 0, ...overrides };
}
