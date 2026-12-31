/**
 * Shared E2E test helpers — Tauri mock injection for browser-based testing.
 *
 * The app uses Tauri IPC through __TAURI_INTERNALS__.invoke:
 * - HTTP: plugin:http|fetch → plugin:http|fetch_send → plugin:http|fetch_read_body
 * - WS:   ws_connect, ws_send, ws_disconnect + events ws-state, ws-message
 * - Events: plugin:event|listen, plugin:event|unlisten
 */

import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { MOCK_AUTH_OK, healthReply } from "./support/handshakeMocks";
import { installHttpFetchArgs } from "./support/httpFetchArgs";

// ---------------------------------------------------------------------------
// Mock data — basic
// ---------------------------------------------------------------------------

declare global {
  interface Window {
    /** Every `login_with_saved_password` the client issued, in order. Lets a
     *  test assert the saved-password path ran rather than a typed-password
     *  login, which is otherwise indistinguishable from the outside. */
    __mockSavedPasswordLogins?: Array<{ host?: string; username?: string }>;
    /** Hosts the client asked to delete a credential for. The delete stays a
     *  no-op on the stored value, so this records intent, not effect. */
    __mockDeletedCredentials?: Array<string | undefined>;
  }
}

export const MOCK_TOKEN = "mock-session-token-abc123";

export const MOCK_LOGIN_RESPONSE = {
  token: MOCK_TOKEN,
  requires_2fa: false,
};

export const MOCK_LOGIN_2FA_RESPONSE = {
  requires_2fa: true,
  partial_token: "mock-partial-token",
};

export const MOCK_CHANNELS = [
  { id: 1, name: "general", type: "text", position: 0, category: null },
  { id: 2, name: "random", type: "text", position: 1, category: null },
];

/** A channel-1 message as the history endpoint serves it; `over` sets whatever differs. */
function mockMessage(over: {
  id: number;
  user: { id: number; username: string; avatar: string };
  content: string;
  timestamp: string;
  [field: string]: unknown;
}) {
  return {
    channel_id: 1,
    edited_at: null,
    attachments: [],
    reactions: [],
    reply_to: null,
    pinned: false,
    deleted: false,
    ...over,
  };
}

const TESTUSER = { id: 1, username: "testuser", avatar: "" };
const OTHERUSER = { id: 2, username: "otheruser", avatar: "" };
const MEMBER1 = { id: 3, username: "member1", avatar: "" };

export const MOCK_MESSAGES = {
  messages: [
    mockMessage({
      id: 101,
      user: TESTUSER,
      content: "Hello world!",
      timestamp: "2026-03-15T10:00:00Z",
    }),
  ],
  has_more: false,
};

export const MOCK_ROLES = [
  { id: 1, name: "admin", color: "#ff0000", permissions: 0x40000000 },
  { id: 2, name: "moderator", color: "#00aaff", permissions: 0x1000000 },
  { id: 3, name: "member", color: null, permissions: 0x3 },
];

export const MOCK_READY_PAYLOAD = {
  type: "ready",
  payload: {
    channels: MOCK_CHANNELS.map(wireChannel),
    members: [
      { id: 1, username: "testuser", avatar: "", status: "online", role: "admin", role_ids: [1] },
      { id: 2, username: "otheruser", avatar: "", status: "online", role: "member", role_ids: [3] },
    ],
    voice_states: [],
    roles: MOCK_ROLES,
  },
};

export { MOCK_AUTH_OK, healthReply };

// ---------------------------------------------------------------------------
// Mock data — rich (for extended tests)
// ---------------------------------------------------------------------------

export const MOCK_CHANNELS_WITH_CATEGORIES = [
  { id: 1, name: "general", type: "text", position: 0, category: "Text Channels" },
  { id: 2, name: "random", type: "text", position: 1, category: "Text Channels" },
  { id: 3, name: "announcements", type: "text", position: 2, category: "Information" },
  { id: 10, name: "Voice Chat", type: "voice", position: 3, category: "Voice Channels" },
  { id: 11, name: "Music", type: "voice", position: 4, category: "Voice Channels" },
];

export const MOCK_MEMBERS_MULTI_ROLE = [
  { id: 1, username: "testuser", avatar: "", status: "online", role: "admin", role_ids: [1] },
  { id: 2, username: "moderator1", avatar: "", status: "online", role: "moderator", role_ids: [2] },
  { id: 3, username: "member1", avatar: "", status: "idle", role: "member", role_ids: [3] },
  { id: 4, username: "member2", avatar: "", status: "dnd", role: "member", role_ids: [3] },
  { id: 5, username: "offlineuser", avatar: "", status: "offline", role: "member", role_ids: [3] },
];

export const MOCK_MESSAGES_RICH = {
  messages: [
    mockMessage({
      id: 101,
      user: TESTUSER,
      content: "Hello world!",
      timestamp: "2026-03-15T10:00:00Z",
    }),
    mockMessage({
      id: 102,
      user: OTHERUSER,
      content: "Hey @testuser, check this out!",
      timestamp: "2026-03-15T10:01:00Z",
      reactions: [{ emoji: "\uD83D\uDC4D", count: 2, me: true }],
    }),
    mockMessage({
      id: 103,
      user: OTHERUSER,
      content: "```js\nconsole.log('code block');\n```",
      timestamp: "2026-03-15T10:01:30Z",
    }),
    mockMessage({
      id: 104,
      user: TESTUSER,
      content: "Replying to your message",
      timestamp: "2026-03-15T10:02:00Z",
      edited_at: "2026-03-15T10:02:30Z",
      reply_to: 102,
    }),
    mockMessage({
      id: 105,
      user: MEMBER1,
      content: "Check this image",
      timestamp: "2026-03-15T10:03:00Z",
      attachments: [
        {
          id: "1",
          filename: "screenshot.png",
          size: 102400,
          mime: "image/png",
          url: "/uploads/screenshot.png",
        },
      ],
    }),
    mockMessage({
      id: 106,
      user: MEMBER1,
      content: "And this document",
      timestamp: "2026-03-15T10:03:30Z",
      attachments: [
        {
          id: "2",
          filename: "report.pdf",
          size: 512000,
          mime: "application/pdf",
          url: "/uploads/report.pdf",
        },
      ],
    }),
  ],
  // The whole channel: the mock serves this same page for every `before=`
  // fetch, so claiming more history would prepend duplicate rows.
  has_more: false,
};

// Remote users only — the ready payload must never claim the LOCAL user
// (id 1) is in a voice channel. A device whose voice status is idle reads its
// own user's row (in ready.voice_states or a voice_state frame) as ANOTHER
// device's call: the roster shows it, but this device holds no call, so the
// widget stays hidden. Tests that need the widget visible must join via the
// real click path (see joinVoiceChannelByName).
/**
 * Right-click `row` with the same `contextmenu` event the browser would send,
 * from a safe coordinate. The menu is `position:fixed` at the click point and
 * rows sit low in the sidebar, so a real right-click can put the lower items
 * below the viewport or under another menu.
 */
export async function dispatchContextMenu(row: Locator, timeout = 5_000): Promise<void> {
  await expect(row).toBeVisible({ timeout });
  await row.evaluate((el) =>
    el.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 640,
        clientY: 80,
        button: 2,
      }),
    ),
  );
}

/** `dispatchContextMenu`, then the open `.context-menu`. */
export async function openContextMenuOn(
  page: Page,
  row: Locator,
  timeout = 5_000,
): Promise<Locator> {
  await dispatchContextMenu(row, timeout);
  const menu = page.locator(".context-menu").first();
  await expect(menu).toBeVisible({ timeout });
  return menu;
}

/** One row of `GET /users/me/moderation`; `over` sets the identifying fields and any others. */
export function moderationHistoryEntry(
  over: { id: number; kind: string; reason: string; created_at: string } & Record<string, unknown>,
) {
  return {
    expires_at: null,
    lifted_at: null,
    acknowledged_at: null,
    appealable: true,
    appeal: null,
    ...over,
  };
}

/** A DM list entry; `over` overrides any field. */
export function dmChannel(
  channelId: number,
  recipient: { id: number; username: string; status?: string; display_name?: string } = {
    id: 2,
    username: "otheruser",
  },
  over: Record<string, unknown> = {},
) {
  return {
    channel_id: channelId,
    recipient: { avatar: "", status: "online", ...recipient },
    last_message_id: 500,
    last_message: "Hey there!",
    last_message_at: "2026-03-15T12:00:00Z",
    unread_count: 0,
    ...over,
  };
}

/** The second DM most DM specs seed next to `dmChannel`'s default. */
export function thirdDmChannel(channelId = 101, over: Record<string, unknown> = {}) {
  return dmChannel(
    channelId,
    { id: 3, username: "thirduser", status: "idle" },
    {
      last_message_id: 501,
      last_message: "See you later",
      last_message_at: "2026-03-15T11:00:00Z",
      ...over,
    },
  );
}

/** A group DM of member1 and member2 as the ready payload carries it. */
export function groupDmChannel(channelId: number, over: Record<string, unknown> = {}) {
  return {
    channel_id: channelId,
    recipient: { id: 3, username: "member1", avatar: "", status: "idle" },
    recipients: [
      { id: 3, username: "member1", avatar: "", status: "idle" },
      { id: 4, username: "member2", avatar: "", status: "dnd" },
    ],
    name: "Study Group",
    is_group: true,
    last_message_id: null,
    last_message: "Hey everyone",
    last_message_at: "2026-03-15T12:00:00Z",
    unread_count: 0,
    mention_count: 0,
    ...over,
  };
}

export const MOCK_VOICE_STATE = [
  { user_id: 2, channel_id: 10, muted: true, deafened: false },
  { user_id: 3, channel_id: 10, muted: false, deafened: false },
];

export const MOCK_PINNED_MESSAGES = {
  messages: [
    mockMessage({
      id: 101,
      user: TESTUSER,
      content: "Hello world!",
      timestamp: "2026-03-15T10:00:00Z",
      pinned: true,
    }),
  ],
  has_more: false,
};

/** GET /invites, in the server's field names (Server/api/invite_handler.go). */
export const MOCK_INVITES = [
  {
    id: 1,
    code: "abc123",
    max_uses: 10,
    uses: 3,
    expires_at: "2026-04-15T00:00:00Z",
    revoked: false,
    created_at: "2026-03-08T00:00:00Z",
    creator_username: "admin",
  },
  {
    id: 2,
    code: "xyz789",
    max_uses: 1,
    uses: 0,
    expires_at: null,
    revoked: false,
    created_at: "2026-03-09T00:00:00Z",
    creator_username: "admin",
  },
];

/**
 * POST /invites: the one invite the server made. Its creator_username is empty,
 * as the server's create reply leaves it.
 */
export const MOCK_CREATED_INVITE = {
  id: 3,
  code: "new456",
  max_uses: null,
  uses: 0,
  expires_at: null,
  revoked: false,
  created_at: "2026-03-10T00:00:00Z",
  creator_username: "",
};

// ---------------------------------------------------------------------------
// Ready payload builders
// ---------------------------------------------------------------------------

/**
 * A ready channel as the epoch-2 server sends it: category_id, can_send,
 * can_delete_others and can_pin are always present. The mock user is an admin,
 * so its verdicts default to allowed; a channel's own keys win.
 */
export function wireChannel<T extends object>(ch: T): T & Record<string, unknown> {
  return { category_id: 0, can_send: true, can_delete_others: true, can_pin: true, ...ch };
}

/** A member as the epoch-2 server sends it: role_ids is always present. */
export function wireMember<T extends object>(m: T): T & Record<string, unknown> {
  return { role_ids: [], ...m };
}

function buildReadyPayload(overrides?: {
  channels?: unknown[];
  members?: unknown[];
  voice_states?: unknown[];
  roles?: unknown[];
  dm_channels?: unknown[];
  notices?: unknown[];
  categories?: unknown[];
  capabilities?: Record<string, boolean>;
  listening?: unknown[];
}): unknown {
  return {
    type: "ready",
    payload: {
      ...(overrides?.capabilities === undefined ? {} : { capabilities: overrides.capabilities }),
      ...(overrides?.categories === undefined ? {} : { categories: overrides.categories }),
      ...(overrides?.listening === undefined ? {} : { listening: overrides.listening }),
      channels: (overrides?.channels ?? MOCK_CHANNELS).map((ch) => wireChannel(ch as object)),
      members: (overrides?.members ?? MOCK_READY_PAYLOAD.payload.members).map((m) =>
        wireMember(m as object),
      ),
      voice_states: overrides?.voice_states ?? [],
      roles: overrides?.roles ?? MOCK_ROLES,
      dm_channels: overrides?.dm_channels ?? [],
      notices: overrides?.notices ?? [],
    },
  };
}

// ---------------------------------------------------------------------------
// WS handler registry helpers
// ---------------------------------------------------------------------------

/**
 * Chat echo handlers for E2E testing.
 * Returns wsHandler entries that simulate server-side chat_send, chat_edit,
 * and chat_delete echo responses.
 */
export function chatEchoHandlers(): Array<{ type: string; handler: string }> {
  return [
    {
      type: "chat_send",
      handler: `
        var p = parsed.payload;
        var messageId = Date.now();
        var sentAt = new Date().toISOString();
        var ack = {
          type: "chat_send_ok",
          id: parsed.id,
          payload: { message_id: messageId, timestamp: sentAt, client_message_id: p.client_message_id, deduplicated: false }
        };
        var echo = {
          type: "chat_message",
          payload: {
            id: messageId,
            client_message_id: p.client_message_id,
            channel_id: p.channel_id,
            user: { id: 1, username: "testuser", avatar: "" },
            content: p.content,
            timestamp: sentAt,
            edited_at: null,
            attachments: p.attachments || [],
            reactions: [],
            reply_to: p.reply_to || null,
            pinned: false,
            deleted: false
          }
        };
        // A real server answers the sender first, then broadcasts the message.
        setTimeout(function() {
          __tauriEmitEvent("ws-message", JSON.stringify(ack));
          __tauriEmitEvent("ws-message", JSON.stringify(echo));
        }, 50);
      `,
    },
    {
      type: "chat_edit",
      handler: `
        var echo = {
          type: "chat_edited",
          payload: {
            message_id: parsed.payload.message_id,
            channel_id: parsed.payload.channel_id || 1,
            content: parsed.payload.content,
            edited_at: new Date().toISOString()
          }
        };
        setTimeout(function() {
          __tauriEmitEvent("ws-message", JSON.stringify(echo));
        }, 50);
      `,
    },
    {
      type: "chat_delete",
      handler: `
        var echo = {
          type: "chat_deleted",
          payload: {
            message_id: parsed.payload.message_id,
            channel_id: parsed.payload.channel_id || 1
          }
        };
        setTimeout(function() {
          __tauriEmitEvent("ws-message", JSON.stringify(echo));
        }, 50);
      `,
    },
  ];
}

/**
 * Voice WS flow handlers for E2E testing.
 * Simulates the server-side voice protocol defined in:
 *   docs/protocol.md (voice_join, voice_leave, voice_token, voice_token_refresh)
 *   protocol/schema.json (message type schemas)
 *
 * When docs/protocol.md voice message types change, update these handlers to match.
 */
export function voiceWsHandlers(): Array<{ type: string; handler: string }> {
  return [
    {
      type: "voice_join",
      handler: `
        var p = parsed.payload;
        // Remember the joined channel so the voice_leave echo can carry the
        // real channel id, like the server does (dispatcher's self-leave
        // teardown is gated on a channel match, so a wrong id is ignored).
        globalThis.__mockVoiceChannel = p.channel_id;
        setTimeout(function() {
          // Full VoiceStatePayload shape — the server always sends username
          // (and the flag fields); the sidebar renders user.username directly,
          // so an omitted username breaks the voice-user list render.
          __tauriEmitEvent("ws-message", JSON.stringify({
            type: "voice_state",
            payload: { user_id: 1, channel_id: p.channel_id, username: "testuser", muted: false, deafened: false, speaking: false, camera: false, screenshare: false }
          }));
        }, 50);
        // Deliberately NO voice_token reply: a token makes the client start a
        // real LiveKit session, which in the browser mock deterministically
        // self-destructs (E2EE key exchange times out after ~15s, and
        // Room.connect to the fake port fails after ~3 retries), tearing the
        // widget down mid-test. These web tests validate the WS/UI layer only
        // (see voice-lifecycle.spec.ts header); real LiveKit is covered by the
        // native suite.
      `,
    },
    {
      type: "voice_leave",
      handler: `
        var ch = globalThis.__mockVoiceChannel || 0;
        globalThis.__mockVoiceChannel = 0;
        setTimeout(function() {
          __tauriEmitEvent("ws-message", JSON.stringify({
            type: "voice_leave",
            payload: { user_id: 1, channel_id: ch }
          }));
          // Counted after the echo is handled, so a test can wait it out.
          globalThis.__mockVoiceLeaveEchoes = (globalThis.__mockVoiceLeaveEchoes || 0) + 1;
        }, 50);
      `,
    },
    {
      type: "voice_token_refresh",
      handler: `
        setTimeout(function() {
          __tauriEmitEvent("ws-message", JSON.stringify({
            type: "voice_token",
            payload: { token: "mock-livekit-token-refreshed", url: "ws://localhost:7880", channel_id: 0, direct_url: "" }
          }));
        }, 50);
      `,
    },
  ];
}

/**
 * voiceWsHandlers plus a voice_token on join, so the session leaves "joining"
 * (to "securing" once LiveKit is parked, see parkLiveKitSocket). A DM call
 * rings only after its join has left "joining"; the stock handlers withhold
 * the token and would never ring. is_key_holder skips the 15s key-exchange stall.
 */
export function voiceJoinWithTokenHandlers(): Array<{ type: string; handler: string }> {
  return voiceWsHandlers().map((h) =>
    h.type !== "voice_join"
      ? h
      : {
          type: h.type,
          handler:
            h.handler +
            `
        setTimeout(function() {
          __tauriEmitEvent("ws-message", JSON.stringify({
            type: "voice_token",
            payload: { token: "mock-token", url: "ws://localhost:7880", channel_id: p.channel_id, direct_url: "", is_key_holder: true }
          }));
        }, 80);
      `,
        },
  );
}

/**
 * Park the LiveKit signal WebSocket forever: room.connect neither succeeds nor
 * fails, so a session that was granted a voice_token sits stably in "securing"
 * instead of self-destructing mid-test.
 */
export async function parkLiveKitSocket(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const RealWS = window.WebSocket;
    function ParkedOrReal(url: string | URL, protocols?: string | string[]): WebSocket {
      const s = String(url);
      if (s.includes("localhost:7880") || s.includes("127.0.0.1:7880")) {
        const parked = new EventTarget() as unknown as Record<string, unknown>;
        parked.url = s;
        parked.readyState = 0; // CONNECTING, forever
        parked.binaryType = "arraybuffer";
        parked.send = () => {};
        parked.close = () => {
          parked.readyState = 3;
        };
        parked.onopen = null;
        parked.onmessage = null;
        parked.onerror = null;
        parked.onclose = null;
        return parked as unknown as WebSocket;
      }
      return new RealWS(url, protocols);
    }
    ParkedOrReal.prototype = RealWS.prototype;
    Object.assign(ParkedOrReal, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    (window as unknown as { WebSocket: unknown }).WebSocket = ParkedOrReal;
  });
}

/**
 * Voice join failure handler for E2E testing.
 * Simulates a server refusing a voice join: a real join code, with the
 * request's envelope id echoed as the server does (voice_join.go).
 */
export function voiceJoinFailureHandler(): { type: string; handler: string } {
  return {
    type: "voice_join",
    handler: `
      var p = parsed.payload;
      setTimeout(function() {
        __tauriEmitEvent("ws-message", JSON.stringify({
          type: "error",
          id: parsed.id,
          payload: { code: "VOICE_ERROR", message: "Failed to join voice channel" }
        }));
      }, 50);
    `,
  };
}

// ---------------------------------------------------------------------------
// Tauri mock script builder
// ---------------------------------------------------------------------------

export function buildTauriMockScript(opts: {
  /** `method`, when set, restricts a route to that HTTP method — for one path
   *  that answers GET and DELETE differently. */
  httpRoutes: Array<{
    pattern: string;
    status: number;
    body: unknown;
    method?: string;
    /** Raw response bytes, served instead of the JSON-encoded `body` — for a
     *  route the app must decode (an image), not parse. */
    bodyBytes?: number[];
    /** Content type for `bodyBytes`; JSON routes keep application/json. */
    contentType?: string;
  }>;
  simulateWsFlow: boolean;
  deferReady?: boolean;
  echoChatSend?: boolean;
  wsHandlers?: Array<{ type: string; handler: string }>;
  readyOverrides?: {
    channels?: unknown[];
    members?: unknown[];
    voice_states?: unknown[];
    roles?: unknown[];
    dm_channels?: unknown[];
    notices?: unknown[];
    /** The manager's category list (WP 6.5a); omitted = the key is absent from ready. */
    categories?: unknown[];
    /** The server capability flags of `ready` (for example `{ forums: true }`); omitted = absent. */
    capabilities?: Record<string, boolean>;
    /** `ready.listening` (WP 8.10): the songs members are listening to; omitted = absent. */
    listening?: unknown[];
  };
  /** What `detect_media` answers (WP 8.10), for a spec that needs a song playing on
   *  this device. Omitted = `{ state: "none" }`, which every other spec relies on. */
  detectMedia?: unknown;
  /** Functions run after the mock installs `__TAURI_INTERNALS__`, inside the
   *  same init script, because Playwright does not order separate
   *  `addInitScript` registrations. Each is serialised with `toString()`, so it
   *  must be self-contained (no closure variables). */
  wrappers?: Array<() => void>;
  /** Pinned peer identity keys served by get_identity_pin, keyed by userId
   *  (string). Absent key = null = "never pinned". */
  identityPins?: Record<string, string>;
  /** Make get_identity_pin REJECT — models a transient keyring failure, the
   *  DC-08 fail-closed path. */
  identityPinError?: boolean;
  /** Seeds the `get_settings` payload — pass `{"owncord:profiles": {schemaVersion, profiles}}`
   *  to give the connect page saved server profiles (e.g. one with
   *  autoConnect) instead of the default empty store. */
  storedSettings?: Record<string, unknown>;
  /** Seeds the stored sign-in. Default null = nothing stored. As in the app,
   *  `load_credential` answers the username and `has_password` only, and
   *  `resume_saved_session` hands the token over. `delete_credential` stays a
   *  no-op, so a test can assert behaviour that must hold even when the
   *  credential is still readable. */
  storedCredential?: { username: string; token: string; has_password?: boolean } | null;
  /** Seeds `login_with_saved_password` — the relay the client uses when the
   *  password box holds the saved-password placeholder. Rust returns the
   *  server's raw status and body, so this mirrors that shape exactly. Every
   *  call is recorded on `window.__mockSavedPasswordLogins` so a test can
   *  assert the saved-password path ran instead of a typed-password login. */
  savedPasswordLogin?: { status: number; body: unknown };
  /** Stub the external-content broker (B7-16) so link previews, oEmbed titles
   *  and external images can be exercised. Without it every broker call is
   *  refused as "unavailable" (the mocked suite has no external network).
   *  `preview` keys on the requested URL; `image` keys on `url:<url>` or
   *  `handle:<handle>`. A preview or image value that is a bare failure-class
   *  string refuses just that request; a request with no entry keeps the
   *  refusing default. */
  externalContent?: {
    preview?: Record<string, Record<string, unknown> | string>;
    image?: Record<string, number[] | string>;
    /** The rows of the public server list, or the broker's refusal class. */
    serverList?: Record<string, unknown>[] | string;
  };
  /** The apps the music share picker lists (the Windows and the Linux host
   *  answer the same shape). Without it the list is empty. */
  musicApps?: Array<{ id: string; name: string; icon?: string; playing?: boolean }>;
}): string {
  const readyPayload = buildReadyPayload(opts.readyOverrides);
  // A profile read is GET /auth/me; /users/me only supports PATCH. Keep the
  // authenticated default explicit, with scenario-provided routes taking priority.
  const httpRoutes = [
    ...opts.httpRoutes,
    {
      pattern: "/api/v1/auth/me",
      status: 200,
      body: { ...MOCK_AUTH_OK.payload.user, totp_enabled: false },
    },
  ];

  // Merge explicit wsHandlers with auto-generated chat echo handlers
  const allWsHandlers: Array<{ type: string; handler: string }> = [
    ...(opts.wsHandlers ?? []),
    ...(opts.echoChatSend ? chatEchoHandlers() : []),
  ];

  return `
    // -----------------------------------------------------------------------
    // Event system
    // -----------------------------------------------------------------------
    const __eventListeners = {};
    let __callbackId = 0;

    function __tauriEmitEvent(eventName, payload) {
      const listeners = __eventListeners[eventName] || [];
      for (const { handler } of listeners) {
        try { handler({ payload, event: eventName, id: 0 }); }
        catch (e) { console.error("[tauri-mock] event error", eventName, e); }
      }
    }
    window.__tauriEmitEvent = __tauriEmitEvent;
    // Exposed so tests can wait until a listener is registered before
    // emitting — registration goes through an async invoke roundtrip, so
    // emitting straight after page load races it.
    window.__tauriEventListeners = __eventListeners;
    // Chronological record of every IPC invoke ({ cmd, args }) — lets tests
    // assert side effects with no DOM footprint (pin writes, restart calls).
    window.__invokeLog = [];

    // The Android app's call audio (the plugin behind mobile_audio_*): the
    // phone's routes and its pause for a phone call. With nothing set the phone
    // reports no route control. A spec sets the state with
    // window.__mobileAudioPush(state), which also sends it as the plugin's
    // "state" event; every state is numbered, as the host numbers them.
    let __mobileAudio = { supported: false, routes: [], active: "speaker", manual: null, interrupted: false, lost: 0 };
    let __mobileAudioSeq = 0;
    let __mobileAudioChannel = null;
    let __mobileAudioIndex = 0;
    const __mobileAudioState = () => ({ ...__mobileAudio, seq: ++__mobileAudioSeq });
    window.__mobileAudioPush = (state) => {
      __mobileAudio = { ...__mobileAudio, ...state };
      const cb = __mobileAudioChannel === null ? undefined : window["__tcb_" + __mobileAudioChannel];
      if (cb) cb({ message: __mobileAudioState(), index: __mobileAudioIndex++ });
    };

    // -----------------------------------------------------------------------
    // HTTP mock state
    // -----------------------------------------------------------------------
    const HTTP_ROUTES = ${JSON.stringify(httpRoutes)};
    let __nextRid = 1;
    const __pendingFetch = {};   // rid → { url, route }
    const __pendingBody = {};    // responseRid → Uint8Array (body bytes)
    let __bodyRead = {};         // responseRid → boolean (already read)

    // Sort routes by pattern length (longest first) to match most specific route
    HTTP_ROUTES.sort((a, b) => b.pattern.length - a.pattern.length);

    function matchRoute(url, method) {
      for (const route of HTTP_ROUTES) {
        if (url.includes(route.pattern) && (!route.method || route.method === method)) return route;
      }
      // Default: nobody blocked, so the Privacy & safety tab loads without its
      // load-failure alert. A spec's own /blocks route wins (matched above).
      if (method === "GET" && url.split("?")[0].endsWith("/api/v1/blocks")) {
        return { status: 200, body: { blocked_user_ids: [] } };
      }
      return null;
    }

    // -----------------------------------------------------------------------
    // __TAURI_INTERNALS__
    // -----------------------------------------------------------------------
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener(event, id) {
        __eventListeners[event] = (__eventListeners[event] || []).filter(entry => entry.id !== id);
        delete window["__tcb_" + id];
      },
    };
    window.__TAURI_INTERNALS__ = {
      unregisterCallback(id) { delete window["__tcb_" + id]; },
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { label: "main" },
      },

      transformCallback: (callback, once) => {
        const id = __callbackId++;
        if (typeof callback === "function") {
          window["__tcb_" + id] = callback;
        }
        return id;
      },

      invoke: async (cmd, args) => {
        // Every IPC call is recorded so tests can assert side effects that
        // have no DOM footprint (e.g. store_identity_pin, plugin:process|restart).
        window.__invokeLog.push({ cmd, args });

        // ---- Events ----
        if (cmd === "plugin:event|listen") {
          const eventName = args?.event;
          const handlerId = args?.handler;
          const cb = window["__tcb_" + handlerId];
          if (eventName && cb) {
            if (!__eventListeners[eventName]) __eventListeners[eventName] = [];
            __eventListeners[eventName].push({ id: handlerId, handler: cb });
          }
          return handlerId || 0;
        }
        if (cmd === "plugin:event|unlisten") {
          const listeners = __eventListeners[args?.event] || [];
          __eventListeners[args?.event] = listeners.filter((entry) => entry.id !== args?.eventId);
          return;
        }

        // ---- HTTP: fetch (step 1 — register request, return rid) ----
        if (cmd === "plugin:http|fetch") {
          const url = args?.clientConfig?.url || args?.url || "";
          const rid = __nextRid++;
          const route = matchRoute(url, args?.clientConfig?.method || "GET");
          __pendingFetch[rid] = { url, route };
          return rid;
        }

        // ---- HTTP: fetch_send (step 2 — return status + headers) ----
        if (cmd === "plugin:http|fetch_send") {
          const rid = args?.rid;
          const pending = __pendingFetch[rid];
          delete __pendingFetch[rid];

          const responseRid = __nextRid++;

          if (pending?.route) {
            const rawBytes = pending.route.bodyBytes;
            const bodyBytes = rawBytes
              ? new Uint8Array(rawBytes)
              : new TextEncoder().encode(JSON.stringify(pending.route.body));
            __pendingBody[responseRid] = bodyBytes;
            __bodyRead[responseRid] = false;

            return {
              status: pending.route.status,
              statusText: pending.route.status === 200 ? "OK" : "Error",
              url: pending.url,
              headers: [["content-type", rawBytes ? pending.route.contentType : "application/json"]],
              rid: responseRid,
            };
          }

          // No matching route — 404
          const fallback = JSON.stringify({ error: "NOT_FOUND", message: "mocked 404" });
          const encoder = new TextEncoder();
          __pendingBody[responseRid] = encoder.encode(fallback);
          __bodyRead[responseRid] = false;
          return {
            status: 404,
            statusText: "Not Found",
            url: pending?.url || "",
            headers: [["content-type", "application/json"]],
            rid: responseRid,
          };
        }

        // ---- HTTP: fetch_read_body (step 3 — return body bytes) ----
        if (cmd === "plugin:http|fetch_read_body") {
          const rid = args?.rid;
          const body = __pendingBody[rid];

          if (body && !__bodyRead[rid]) {
            __bodyRead[rid] = true;
            const result = Array.from(body);
            result.push(0); // 0 = not end yet
            return result;
          }

          // End signal: [1]
          delete __pendingBody[rid];
          delete __bodyRead[rid];
          return [1];
        }

        // ---- HTTP: cancel ----
        if (cmd === "plugin:http|fetch_cancel" || cmd === "plugin:http|fetch_cancel_body") {
          return;
        }

        // ---- WS commands ----
        if (cmd === "ws_connect") {
          ${
            opts.simulateWsFlow
              ? `
          setTimeout(() => __tauriEmitEvent("ws-state", "open"), 100);
          `
              : ""
          }
          return;
        }
        if (cmd === "ws_send") {
          ${
            opts.simulateWsFlow
              ? `
          try {
            var parsed = JSON.parse(args?.message || "{}");
            if (parsed.type === "auth") {
              setTimeout(function() {
                __tauriEmitEvent("ws-message", JSON.stringify(${JSON.stringify(MOCK_AUTH_OK)}));
              }, 100);
              if (!${!!opts.deferReady}) setTimeout(function() {
                __tauriEmitEvent("ws-message", JSON.stringify(${JSON.stringify(readyPayload)}));
              }, 200);
            }
            var WS_HANDLERS = ${JSON.stringify(allWsHandlers)};
            for (var i = 0; i < WS_HANDLERS.length; i++) {
              var h = WS_HANDLERS[i];
              if (parsed.type === h.type) {
                (new Function('parsed', '__tauriEmitEvent', h.handler))(parsed, __tauriEmitEvent);
              }
            }
          } catch (e) { console.error("[tauri-mock] WS handler error", e); throw e; }
          `
              : ""
          }
          return;
        }
        if (cmd === "ws_disconnect") return;

        // ---- HTTP TOFU proxy ----
        // api.ts routes all REST calls through the Rust loopback proxy:
        // baseUrl() awaits start_http_proxy and builds
        // http://127.0.0.1:{port}/{token}/api/v1/... — if this returns null
        // (the unhandled-command fallback), the tunnel start is refused and
        // every login fails before the plugin:http mock above is ever
        // consulted. Any numeric port and non-empty token work: the
        // transport is still plugin:http|fetch and route matching is
        // substring-based, so the fake origin never has to be listened on.
        if (cmd === "start_http_proxy") return { port: 45123, token: "e2e-tunnel" };

        // ---- LiveKit proxy ----
        if (cmd === "start_livekit_proxy") return { port: 7880, token: "e2e-tunnel" };
        if (cmd === "stop_livekit_proxy") return;

        // ---- Credentials ----
        window.__mockDeletedCredentials ??= [];
        // Still a no-op on the stored credential (load_credential and
        // resume_saved_session keep returning it) — only the call is recorded,
        // so a test can assert the client asked for a delete without that
        // delete winning a race.
        if (cmd === "delete_credential") { window.__mockDeletedCredentials.push(args?.host); return null; }
        if (cmd === "save_credential") return null;
        if (cmd === "load_credential") return ${JSON.stringify(
          opts.storedCredential
            ? {
                username: opts.storedCredential.username,
                has_password: opts.storedCredential.has_password === true,
              }
            : null,
        )};
        if (cmd === "resume_saved_session") return ${JSON.stringify(
          opts.storedCredential
            ? {
                outcome: "resumed",
                username: opts.storedCredential.username,
                token: opts.storedCredential.token,
              }
            : null,
        )};
        window.__mockSavedPasswordLogins ??= [];
        if (cmd === "login_with_saved_password") {
          window.__mockSavedPasswordLogins.push({ host: args?.host, username: args?.username });
          ${
            opts.savedPasswordLogin
              ? `return ${JSON.stringify({
                  status: opts.savedPasswordLogin.status,
                  body: JSON.stringify(opts.savedPasswordLogin.body),
                })};`
              : `throw new Error("no saved password for this host");`
          }
        }

        window.__mockPendingMessages ??= {};
        const pendingOwner = JSON.stringify([args?.host, args?.userId]);
        if (cmd === "save_pending_messages") { window.__mockPendingMessages[pendingOwner] = args.value; return; }
        if (cmd === "load_pending_messages") return window.__mockPendingMessages[pendingOwner] ?? null;
        if (cmd === "delete_pending_messages") { delete window.__mockPendingMessages[pendingOwner]; return; }

        // ---- Settings ----
        if (cmd === "get_settings") return ${JSON.stringify(opts.storedSettings ?? {})};
        if (cmd === "save_settings") return;

        // ---- Certs ----
        if (cmd === "accept_cert_fingerprint") return null;

        // ---- E2EE identity (keyring blob + TOFU pins) ----
        // null = "no stored key/pin". ensureIdentityKeyPublished on the ready
        // event is fire-and-forget (void), so a null store is safe and just
        // exercises the fresh-key path. Pins are configurable per test:
        // identityPins seeds get_identity_pin per userId, identityPinError
        // makes the read REJECT (the DC-08 "store unreadable" path).
        window.__mockIdentityKeys ??= {};
        if (cmd === "save_identity_key") { window.__mockIdentityKeys[args.host] = args.key; return; }
        if (cmd === "load_identity_key") return window.__mockIdentityKeys[args.host] ?? null;
        if (cmd === "delete_identity_key") { delete window.__mockIdentityKeys[args.host]; return; }
        if (cmd === "get_identity_pin") {
          ${
            opts.identityPinError === true
              ? `throw new Error("keyring unavailable (mock)");`
              : `window.__mockIdentityPins ??= ${JSON.stringify(opts.identityPins ?? {})};
          return window.__mockIdentityPins[String(args?.userId)] ?? null;`
          }
        }
        // A pin write must be visible to the next read, exactly as the real
        // keyring is: re-pinning a mismatched peer replays the announce that
        // was blocked and re-verifies it against the pin just stored
        // (OC-0212). A no-op store would serve the stale pin straight back,
        // so the replay would re-fail and the mock would report a permanent
        // mismatch the real keyring never produces.
        if (cmd === "store_identity_pin") {
          // Same validation as store_identity_pin in src-tauri/src/commands.rs
          // (1-512 chars of [A-Za-z0-9+/=_-]), so an encoding the real store
          // refuses cannot pass here.
          const pin = args?.pin;
          if (typeof pin !== "string" || pin.length < 1 || pin.length > 512 ||
              !/^[A-Za-z0-9+/=_-]+$/.test(pin)) {
            throw "pin must be 1-512 characters of [A-Za-z0-9+/=_-]";
          }
          window.__mockIdentityPins ??= ${JSON.stringify(opts.identityPins ?? {})};
          window.__mockIdentityPins[String(args?.userId)] = args?.pin ?? null;
          return null;
        }

        if (cmd === "plugin:path|resolve_directory") return "/test-logs";
        if (cmd === "plugin:path|join") return (args?.paths || []).join("/");
        if (cmd === "plugin:fs|read_dir" || cmd === "plugin:window|available_monitors") return [];
        if (cmd === "plugin:fs|exists") return false;

        // ---- Window/webview plugin stubs ----
        if (cmd.startsWith("plugin:window|") || cmd.startsWith("plugin:webview|")) return null;

        // Explicit desktop-only no-ops. Unknown commands are never success.
        if (["plugin:process|restart", "plugin:app|version", "plugin:app|name",
             "plugin:deep-link|get_current", "plugin:deep-link|register", "plugin:fs|mkdir", "plugin:fs|write_text_file", "plugin:fs|remove", "plugin:autostart|is_enabled",
             "plugin:notification|is_permission_granted", "plugin:notification|notify", "notify_message", "clear_call_notification",
             // plugin:dialog|save cancels; a spec that needs a real save must override it.
             "open_external_url", "plugin:dialog|save", "ptt_set_key", "ptt_start", "ptt_stop",
             "voice_shortcuts_start", "voice_shortcuts_set_keys",
             "open_devtools", "frontend_ready"].includes(cmd)) return null;
        // The Android app's notifier: Android allows notifications, shows and
        // withdraws them, and no notification was tapped.
        if (cmd === "android_notification_permission") return "granted";
        if (["android_notification_channels", "android_notify", "android_clear_notifications",
             "take_notification_tap", "take_shared", "plugin:notification|registerListener",
             "plugin:notification|register_listener", "plugin:notification|remove_listener"].includes(cmd)) return null;
        // Auto-idle's OS idle poll (DP-33): null is "the OS cannot say", so the
        // mocked app keeps the in-window idle timer it had before the poll.
        if (cmd === "system_idle_ms") return null;
        // The Android app's idle plugin: it takes the delay and sends no event.
        if (["system_idle_follow", "plugin:owncord-idle|register_listener",
             "plugin:owncord-idle|remove_listener"].includes(cmd)) return null;
        // The OS region: unknown, so dates follow the browser language.
        if (cmd === "system_region_locale") return null;
        // The game scan (WP 8.3): no game is running in the mocked app.
        if (cmd === "detect_game") return null;
        // The song read (WP 8.10): nothing is playing in the mocked app.
        if (cmd === "detect_media") return ${JSON.stringify(opts.detectMedia ?? { state: "none" })};
        // The "Add a game" picker's program list: nothing is running here.
        if (cmd === "list_running_programs") return [];
        // Streamer mode's OBS check: no streaming program runs here.
        if (cmd === "streaming_app_running") return false;
        // The taskbar/tray unread badge (DP-27); calls stay in __invokeLog.
        if (cmd === "set_unread_badge") return null;
        // The window's attention request reaches the desktop (not Wayland).
        if (cmd === "window_attention_supported") return true;
        // The Android call service, its notifications' buttons (none is
        // pressed here) and the ringing call's notification; calls stay in
        // __invokeLog.
        if (["set_call_service", "show_call_ring", "clear_call_ring",
             "plugin:owncord-call-service|register_listener",
             "plugin:owncord-call-service|remove_listener"].includes(cmd)) return null;
        // The phone is unlocked in the mocked app, and an unlock goes through.
        if (cmd === "call_lock_state" || cmd === "call_unlock") return { locked: false, seq: 1 };
        if (cmd === "is_metered") return { metered: false };
        // The Android app's push (UnifiedPush): no push app is installed in
        // the mocked app, so Settings offers to get one; calls stay in __invokeLog.
        if (cmd === "push_status") return { distributors: [], current: null };
        if (cmd === "push_register") throw "push register: NO_DISTRIBUTOR";
        if (["push_choose", "push_unregister", "push_unregister_host", "push_set_live",
             "plugin:owncord-push|register_listener",
             "plugin:owncord-push|remove_listener"].includes(cmd)) return null;
        if (["plugin:owncord-metered-network|register_listener",
             "plugin:owncord-metered-network|remove_listener"].includes(cmd)) return null;
        // The Android app's share-in plugin: it sends no share event.
        if (["plugin:owncord-share-in|registerListener", "plugin:owncord-share-in|register_listener",
             "plugin:owncord-share-in|remove_listener"].includes(cmd)) return null;
        // The Android app's call audio (see __mobileAudio above). A picked route
        // becomes the one in use; the one the phone would pick itself (a headset
        // when there is one, else the speaker) and an empty pick count as no
        // pick, and a call's start and its end forget the pick, as on the host.
        if (cmd === "plugin:owncord-mobile-audio|register_listener") {
          __mobileAudioChannel = args?.handler?.id ?? null;
          __mobileAudioIndex = 0;
          return null;
        }
        if (cmd === "plugin:owncord-mobile-audio|remove_listener") return null;
        if (cmd === "mobile_audio_set_route" || cmd === "mobile_audio_set_session") {
          const kinds = __mobileAudio.routes.map((r) => r.kind);
          const auto = ["wired", "bluetooth"].find((k) => kinds.includes(k)) ?? "speaker";
          const picked = cmd === "mobile_audio_set_route" && kinds.includes(args?.kind);
          const kind = picked ? args.kind : auto;
          __mobileAudio = { ...__mobileAudio, active: kind, manual: kind === auto ? null : kind };
        }
        if (["mobile_audio_state", "mobile_audio_set_session", "mobile_audio_set_route"].includes(cmd))
          return __mobileAudioState();
        if (cmd === "ptt_polling_supported") return false;
        // Windows per-app share audio (6.7): no WASAPI host, no picker switch.
        if (cmd === "app_audio_available") return ${opts.musicApps !== undefined};
        // Windows own screen capture: none in the mocked app, so a share
        // takes the web path.
        if (cmd === "host_capture_available") return false;
        if (cmd === "list_capture_sources") throw "unavailable";
        if (cmd === "start_host_capture") throw "unavailable";
        if (cmd === "update_host_capture") return false;
        if (cmd === "stop_host_capture") return null;
        // Music share host: no apps to list, nothing to capture.
        if (cmd === "list_audio_apps") return ${JSON.stringify(opts.musicApps ?? [])};
        if (cmd === "stop_music_audio") return null;
        if (cmd === "voice_shortcuts_supported") return false;
        // Global keys backend (LP-9b): matches the two probes above, nothing delivers a key.
        if (cmd === "global_keys_status")
          return { backend: "none", portalVersion: 0, triggers: { ptt: null, mute: null, deafen: null }, canConfigure: false };
        if (cmd === "check_client_update") return { available: false, version: null, body: null };
        // Close to tray / Start minimized (WP 2B-3): the host's defaults.
        if (cmd === "get_window_prefs") return { minimizeToTray: true, startMinimized: false };
        // The app's own title bar: the system frame stays, so specs keep their layout.
        if (cmd === "window_frame_info") return { frameless: false, tiling: false };
        if (cmd === "window_frame_snap_target") return null;
        if (cmd === "set_window_pref" || cmd === "show_next_launch") return null;
        // A fresh start, not an app restart: no start-up link was copied.
        if (cmd === "restart_startup_link") return null;
        // Graphics card for video: no cards, so the row stays hidden.
        if (cmd === "get_gpu_adapters")
          return { cards: [], saved: "auto", active: null, notFound: false, resetAfterCrash: false };
        if (cmd === "set_gpu_adapter") return null;
        if (cmd === "native_voice_set_video_bitrate") return;
        // Music share (Linux host): nothing plays in the mocked app.
        if (cmd === "native_voice_list_audio_apps") return ${JSON.stringify(opts.musicApps ?? [])};
        if (cmd === "native_voice_start_music") return "TR_music";
        if (cmd === "native_voice_stop_music" || cmd === "native_voice_set_music_volume") return;
        // ---- External-content broker (B7-16) ----
        // No external network here: refuse the way the native broker does,
        // with a bare failure-class string. Teardown also names a fresh
        // partition with an empty-URL preview, which the broker refuses.
        // A test can opt in to a canned answer per URL/handle via the
        // externalContent option; anything unmatched stays refused.
        window.__mockExternalPreview ??= ${JSON.stringify(opts.externalContent?.preview ?? {})};
        window.__mockExternalImage ??= ${JSON.stringify(opts.externalContent?.image ?? {})};
        if (cmd === "external_preview") {
          var preview = window.__mockExternalPreview[args?.url];
          if (preview !== undefined) {
            if (typeof preview === "string") throw preview;
            return preview;
          }
          throw "unavailable";
        }
        if (cmd === "external_image") {
          var source = args?.handle !== undefined ? "handle:" + args.handle : "url:" + args.url;
          var bytes = window.__mockExternalImage[source];
          if (bytes !== undefined) {
            // A string names a broker refusal class (blocked-destination,
            // oversized, wrong-type, ...), exactly like the preview mock; an
            // array is the image's bytes.
            if (typeof bytes === "string") throw bytes;
            return new Uint8Array(bytes).buffer;
          }
          throw "unavailable";
        }
        if (cmd === "external_server_list") {
          window.__mockServerList ??= ${JSON.stringify(opts.externalContent?.serverList ?? "unavailable")};
          if (typeof window.__mockServerList === "string") throw window.__mockServerList;
          return window.__mockServerList;
        }
        const error = new Error("Unexpected IPC command: " + cmd);
        console.error("[tauri-mock]", error.message);
        throw error;
      },

      convertFileSrc: (path) => path,
    };
    ;(${installHttpFetchArgs.toString()})();
    ${(opts.wrappers ?? []).map((fn) => `;(${fn.toString()})();`).join("\n")}
  `;
}

// ---------------------------------------------------------------------------
// Public API — mock injection
// ---------------------------------------------------------------------------

/** Route literals the presets below share. `buildTauriMockScript` only reads
 *  its options (spread + `JSON.stringify`), so one copy per route is safe. */
export const ROUTE_HEALTH = {
  pattern: "/api/v1/health",
  status: 200,
  body: healthReply(),
};
export const ROUTE_LOGIN = {
  pattern: "/api/v1/auth/login",
  status: 200,
  body: MOCK_LOGIN_RESPONSE,
};
const ROUTE_LOGIN_2FA = {
  pattern: "/api/v1/auth/login",
  status: 200,
  body: MOCK_LOGIN_2FA_RESPONSE,
};
export const ROUTE_MESSAGES = { pattern: "/messages", status: 200, body: MOCK_MESSAGES };
const ROUTE_MESSAGES_RICH = { pattern: "/messages", status: 200, body: MOCK_MESSAGES_RICH };
export const ROUTE_PINS = { pattern: "/pins", status: 200, body: MOCK_PINNED_MESSAGES };
export const ROUTE_MESSAGES_EMPTY = {
  pattern: "/messages",
  status: 200,
  body: { messages: [], has_more: false },
};
/** The invite list and the create call. Opening the invite manager creates an
 *  invite when the signed-in user has no open-ended one to show. */
export const INVITE_ROUTES = inviteRoutes(MOCK_INVITES);

/** INVITE_ROUTES with `list` as the GET reply. */
export function inviteRoutes(
  list: readonly unknown[],
): Array<{ pattern: string; method: string; status: number; body: unknown }> {
  return [
    { pattern: "/api/v1/invites", method: "GET", status: 200, body: list },
    { pattern: "/api/v1/invites", method: "POST", status: 201, body: MOCK_CREATED_INVITE },
  ];
}

/** The three routes nearly every mocked session needs: health, login and the message history. */
export const BASE_SESSION_ROUTES = [ROUTE_HEALTH, ROUTE_LOGIN, ROUTE_MESSAGES];

/** The category/member ready state most presets share. */
const READY_MULTI_ROLE = {
  channels: MOCK_CHANNELS_WITH_CATEGORIES,
  members: MOCK_MEMBERS_MULTI_ROLE,
};
const READY_VOICE = { ...READY_MULTI_ROLE, voice_states: MOCK_VOICE_STATE };

/** A nullary preset: `mock(opts)` returns the `(page) => inject` helper the
 *  suites import. `voiceWsHandlers()` and `voiceJoinFailureHandler()` return
 *  fresh literals, so calling them once here changes nothing. */
const mock =
  (opts: Parameters<typeof buildTauriMockScript>[0]) =>
  async (page: Page): Promise<void> => {
    await page.addInitScript(buildTauriMockScript(opts));
  };

export const mockTauriConnect = mock({
  httpRoutes: [ROUTE_HEALTH],
  simulateWsFlow: false,
});

export const mockTauriConnectWith2FA = mock({
  httpRoutes: [ROUTE_HEALTH, ROUTE_LOGIN_2FA],
  simulateWsFlow: false,
});

export async function mockTauriFullSession(
  page: Page,
  options: { deferReady?: boolean } = {},
): Promise<void> {
  await page.addInitScript(
    buildTauriMockScript({
      httpRoutes: [ROUTE_HEALTH, ROUTE_LOGIN, ROUTE_MESSAGES, ROUTE_PINS],
      simulateWsFlow: true,
      deferReady: options.deferReady,
    }),
  );
}

/** Stores the left-section member list layout, which is not the default. */
export async function useLeftMemberList(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("owncord:settings:memberListLayout", JSON.stringify("left"));
  });
}

/** The plain full session, signed in; `ready` also waits for the WS handshake. */
export async function startFullSession(
  page: Page,
  options: { ready?: boolean } = {},
): Promise<void> {
  await mockTauriFullSession(page);
  await page.goto("/");
  await (options.ready === true ? navigateToMainPageReady(page) : navigateToMainPage(page));
}

/**
 * Full session where the connect page ALSO has a saved auto-connect profile
 * for the same host, and `resume_saved_session` still returns a usable credential.
 * `delete_credential` remains a no-op, so a logout test built on this asserts
 * the client refuses to auto-login on its own account rather than relying on
 * the credential delete having already won a race.
 */
export const mockTauriFullSessionWithAutoConnect = mock({
  httpRoutes: [ROUTE_HEALTH, ROUTE_LOGIN, ROUTE_MESSAGES, ROUTE_PINS],
  simulateWsFlow: true,
  storedCredential: { username: "testuser", token: "stored-token" },
  storedSettings: {
    "owncord:profiles": {
      schemaVersion: 1,
      profiles: [
        {
          id: "p1",
          name: "Local",
          host: "localhost:8443",
          username: "testuser",
          autoConnect: true,
          rememberPassword: true,
          color: "#5865f2",
          lastConnected: null,
        },
      ],
    },
  },
});

/** This device and one other desktop, whose sign-in nobody has reviewed. */
export const MOCK_SESSIONS = [
  {
    id: 9,
    device: "tauri-plugin-http/2.6.0",
    ip: "198.51.100.2",
    created_at: "2026-09-21 08:00:00",
    last_used: "2026-09-21 08:30:00",
    is_current: false,
    unseen: true,
  },
  {
    id: 7,
    device: "OwnCord-Client/1.4.0",
    ip: "203.0.113.5",
    created_at: "2026-09-20 10:00:00",
    last_used: "2026-09-21 09:00:00",
    is_current: true,
    unseen: true,
  },
];

/** Full session with the device list: GET lists, DELETE {id} signs one out,
 *  DELETE on the collection signs out everywhere (this device included). */
export const mockTauriFullSessionWithSessions = mock({
  httpRoutes: [
    ROUTE_HEALTH,
    ROUTE_LOGIN,
    ROUTE_MESSAGES,
    ROUTE_PINS,
    {
      pattern: "/api/v1/users/me/sessions",
      method: "GET",
      status: 200,
      body: { sessions: MOCK_SESSIONS },
    },
    { pattern: "/api/v1/users/me/sessions/9", method: "DELETE", status: 204, body: null },
    {
      pattern: "/api/v1/users/me/sessions",
      method: "DELETE",
      status: 200,
      body: { sessions_revoked: 2, current_session_revoked: true },
    },
  ],
  simulateWsFlow: true,
});

export const mockTauriFullSessionWithMessages = mock({
  httpRoutes: [ROUTE_HEALTH, ROUTE_LOGIN, ROUTE_MESSAGES_RICH, ROUTE_PINS, ...INVITE_ROUTES],
  simulateWsFlow: true,
  readyOverrides: READY_MULTI_ROLE,
});

export const mockTauriFullSessionWithVoice = mock({
  httpRoutes: [ROUTE_HEALTH, ROUTE_LOGIN, ROUTE_MESSAGES],
  simulateWsFlow: true,
  wsHandlers: voiceWsHandlers(),
  readyOverrides: READY_VOICE,
});

/** A voice session whose host lists one playing app to share as music. */
export const mockTauriFullSessionWithMusic = mock({
  httpRoutes: [ROUTE_HEALTH, ROUTE_LOGIN, ROUTE_MESSAGES],
  simulateWsFlow: true,
  wsHandlers: voiceWsHandlers(),
  readyOverrides: READY_VOICE,
  musicApps: [
    { id: "p1", name: "Test Player", playing: true },
    { id: "p2", name: "Idle Player", playing: false },
  ],
});

export const mockTauriFullSessionWithVoiceFailure = mock({
  httpRoutes: [ROUTE_HEALTH, ROUTE_LOGIN, ROUTE_MESSAGES],
  simulateWsFlow: true,
  wsHandlers: [voiceJoinFailureHandler()],
  readyOverrides: READY_VOICE,
});

export const mockTauriFullSessionWithEcho = mock({
  httpRoutes: [ROUTE_HEALTH, ROUTE_LOGIN, ROUTE_MESSAGES],
  simulateWsFlow: true,
  echoChatSend: true,
});

export const mockTauriFullSessionWithMessagesAndEcho = mock({
  httpRoutes: [ROUTE_HEALTH, ROUTE_LOGIN, ROUTE_MESSAGES_RICH, ROUTE_PINS, ...INVITE_ROUTES],
  simulateWsFlow: true,
  echoChatSend: true,
  readyOverrides: READY_MULTI_ROLE,
});

export const mockTauriFullSessionWithFailingMessages = mock({
  httpRoutes: [
    ROUTE_HEALTH,
    ROUTE_LOGIN,
    {
      pattern: "/messages",
      status: 500,
      body: { error: "INTERNAL_ERROR", message: "Failed to load messages" },
    },
  ],
  simulateWsFlow: true,
});

export const mockTauriLoginError = mock({
  httpRoutes: [
    ROUTE_HEALTH,
    {
      pattern: "/api/v1/auth/login",
      status: 401,
      body: { error: "INVALID_CREDENTIALS", message: "Invalid username or password" },
    },
  ],
  simulateWsFlow: false,
});

// ---------------------------------------------------------------------------
// Public API — page actions
// ---------------------------------------------------------------------------

/**
 * Hold every HTTP response whose request URL contains `urlPart` open for
 * `delayMs`, so an in-flight loading state is observable. Call before `page.goto`.
 */
export async function delayHttpResponses(
  page: Page,
  urlPart: string,
  delayMs = 800,
): Promise<void> {
  await page.addInitScript(
    ({ part, delay }) => {
      const t = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__;
      const orig = t.invoke.bind(t);
      const urls = new Map<number, string>();
      t.invoke = async (cmd: string, args?: unknown) => {
        if (cmd === "plugin:http|fetch") {
          const a = args as { rid?: number; clientConfig?: { url?: string } };
          const rid = (await orig(cmd, args)) as number;
          urls.set(rid, a.clientConfig?.url ?? "");
          return rid;
        }
        if (cmd === "plugin:http|fetch_send") {
          const rid = (args as { rid?: number }).rid ?? -1;
          if (urls.get(rid)?.includes(part)) {
            await new Promise((r) => setTimeout(r, delay));
          }
        }
        return orig(cmd, args);
      };
    },
    { part: urlPart, delay: delayMs },
  );
}

/** Click a user-bar control and expect its `active-ctrl` state to flip. */
export async function expectUserBarToggle(page: Page, label: string): Promise<void> {
  const button = page.locator(`.user-bar button[aria-label='${label}']`);
  const hadActive = await button.evaluate((el) => el.classList.contains("active-ctrl"));
  await button.click();
  const hasActive = await button.evaluate((el) => el.classList.contains("active-ctrl"));
  expect(hasActive).not.toBe(hadActive);
}

export async function submitLogin(page: Page): Promise<void> {
  await page.locator("#host").fill("localhost:8443");
  await page.locator("#username").fill("testuser");
  await page.locator("#password").fill("password123");
  await page.locator("button.btn-primary[type='submit']").click();
}

/**
 * Pre-grant "Load automatically" external-content consent (B9-8) for the
 * mocked server, so a spec about rendering media is not stopped at the
 * concealed stand-in. Call before `page.goto`.
 */
export async function grantExternalConsent(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem(
      "owncord:settings:externalContentConsent",
      JSON.stringify({ "localhost:8443": "auto" }),
    );
  });
}

/**
 * Login and wait for the main app layout to appear.
 */
export async function navigateToMainPage(page: Page): Promise<void> {
  await submitLogin(page);
  const appLayout = page.locator("[data-testid='app-layout']");
  await expect(appLayout).toBeVisible({ timeout: 15_000 });
}

/**
 * Open the settings overlay via the user bar gear button.
 */
export async function openSettings(page: Page): Promise<void> {
  const settingsBtn = page.locator("button[aria-label='Settings']");
  await settingsBtn.click();

  const overlay = page.locator("[data-testid='settings-overlay']");
  await expect(overlay).toHaveClass(/open/, { timeout: 5_000 });
}

/**
 * Switch to a settings tab by name.
 */
export async function switchSettingsTab(page: Page, tabName: string): Promise<void> {
  const tab = page.locator(".settings-sidebar button.settings-nav-item", { hasText: tabName });
  await tab.click();
  await expect(tab).toHaveClass(/active/);
}

/**
 * Wait until the transport's Tauri listener for `eventName` is registered.
 *
 * `setupEventListeners()` (platform/desktop/socket.ts) registers ws-message /
 * ws-state / ws-error through an async `tauriListen` invoke roundtrip, so an
 * event emitted straight after login can land before the listener exists and
 * be dropped silently. Tests that emit a synthetic frame must wait for the
 * listener instead of racing it.
 */
export async function waitForWsListeners(
  page: Page,
  eventName = "ws-message",
  timeout = 10_000,
): Promise<void> {
  await page.waitForFunction(
    (name) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ((window as any).__tauriEventListeners?.[name]?.length ?? 0) > 0,
    eventName,
    { timeout },
  );
}

/**
 * Emit a WebSocket event from the mock server to the client.
 * Waits for the transport listener first so the frame cannot be dropped by
 * a listener-registration race (see waitForWsListeners).
 */
export async function emitWsEvent(page: Page, eventName: string, payload: unknown): Promise<void> {
  await waitForWsListeners(page, eventName);
  await page.evaluate(
    ({ event, data }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__tauriEmitEvent(
        event,
        typeof data === "string" ? data : JSON.stringify(data),
      );
    },
    { event: eventName, data: payload },
  );
}

/**
 * Emit a WS message event (shorthand for ws-message).
 */
export async function emitWsMessage(page: Page, message: unknown): Promise<void> {
  await emitWsEvent(page, "ws-message", JSON.stringify(message));
}

/**
 * With the mock's `deferReady`, assert the connected overlay shows from
 * auth_ok, then release `ready` and assert the main app replaces it.
 */
export async function expectOverlayUntilReady(page: Page, timeout: number): Promise<void> {
  await expect(page.getByTestId("connected-overlay")).toBeVisible({ timeout });
  await emitWsMessage(page, MOCK_READY_PAYLOAD);
  await expect(page.getByTestId("app-layout")).toBeVisible({ timeout });
}

// ---------------------------------------------------------------------------
// Anti-flakiness utilities
// ---------------------------------------------------------------------------

/**
 * Wait for the WS mock to finish its auth + ready handshake.
 * The mock uses setTimeout(100ms) for ws-state open, then
 * setTimeout(100/200ms) for auth_ok/ready — so the handshake
 * completes within ~300ms. This helper polls for a reliable
 * DOM signal instead of relying on hardcoded delays.
 */
export async function waitForWsReady(page: Page): Promise<void> {
  // The channel sidebar populates after the ready payload is processed.
  // Wait for the first visible channel item as proof the WS flow completed.
  // At desktop width the embedded DM rows are hidden (DMs live behind the
  // server rail's Home button), so the first .channel-item in DOM order can be
  // a hidden DM entry.
  await expect(page.locator(".channel-item").filter({ visible: true }).first()).toBeVisible({
    timeout: 10_000,
  });
}

/** Whether the page runs Command Deck, read from the running document. */
export function isDeckLayout(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.classList.contains("layout-deck"));
}

/** Command Deck's way into the DMs: the status bar's Direct button in a wide window,
 *  else the Direct folder's header in the tree. */
function deckDirectEntry(page: Page) {
  return page
    .locator("[data-testid=deck-direct-dock], .server-tree-direct-head")
    .filter({ visible: true })
    .first();
}

/**
 * Reach the DM list. Classic: the server rail's Home button, because at desktop
 * width DMs live behind it. Command Deck: in a wide window the status bar's
 * Direct button opens the Direct panel; folded, the Direct folder is part of
 * the channel tree, so there is nothing to click and its header is the signal.
 */
export async function openHome(page: Page): Promise<void> {
  if (await isDeckLayout(page)) {
    const entry = deckDirectEntry(page);
    await expect(entry).toBeVisible({ timeout: 5_000 });
    if ((await entry.getAttribute("data-testid")) !== "deck-direct-dock") return;
    if ((await entry.getAttribute("aria-expanded")) !== "true") await entry.click();
    await expect(page.getByTestId("deck-direct-panel")).toBeVisible({ timeout: 5_000 });
    return;
  }
  await page.getByTestId("server-rail-home").click();
  await expect(page.locator(".dm-sidebar-header")).toBeVisible({ timeout: 5_000 });
}

/**
 * The DM rows: Classic's Home list rows, or Command Deck's Direct folder rows.
 * The `layout-deck` class on <html> picks the branch each time the locator
 * resolves, so Classic's hidden embedded DM rows never match.
 */
export function dmRows(page: Page) {
  return page.locator(
    "html:not(.layout-deck) .dm-conversation-list .dm-item, html.layout-deck [data-testid=dm-entry]",
  );
}

/**
 * Open the People view. Classic: Home shows it. Command Deck in a wide window: the Direct
 * panel's People tab (the full page is no longer reached from there). Folded, the Direct
 * folder's People entry opens the page.
 */
export async function openPeople(page: Page): Promise<void> {
  await openHome(page);
  if (!(await isDeckLayout(page))) return;
  if (await page.getByTestId("deck-direct-dock").isVisible()) {
    await page.getByTestId("deck-direct-tab-people").click();
    return;
  }
  await page.getByTestId("dm-people-entry").click();
}

/**
 * Open the full People page on a Command Deck desktop: the Direct panel's People
 * tab links to it ("Open the full People list").
 */
export async function openPeopleRoster(page: Page): Promise<void> {
  await openPeople(page);
  await page.getByTestId("direct-people-full").click();
}

/**
 * Leave DM mode or the People view. Classic: the back header. Command Deck: the
 * tree stays on screen, so a click on a channel ends DM mode.
 */
export async function leaveDmMode(page: Page): Promise<void> {
  if (await isDeckLayout(page)) {
    await page
      .locator(".channel-item:not([data-testid=dm-entry])")
      .filter({ visible: true })
      .first()
      .click();
  } else {
    await page.getByTestId("dm-back-header").click();
  }
}

/** The DM row of one conversation, in whichever layout runs. */
export function dmRow(page: Page, channelId: number | string) {
  return dmRows(page).and(page.locator(`[data-channel-id='${channelId}']`));
}

/** The way into the DM list is on screen: Classic's Home button or Deck's Direct folder. */
export async function expectDirectReachable(page: Page): Promise<void> {
  const entry = (await isDeckLayout(page))
    ? deckDirectEntry(page)
    : page.getByTestId("server-rail-home");
  await expect(entry).toBeVisible({ timeout: 5_000 });
}

/**
 * DM mode is showing: Classic swaps the sidebar for the DM list under a back
 * header; Command Deck keeps the channel tree, with the Direct folder's (or
 * the open Direct panel's) Message requests entry in it.
 */
export async function expectDmMode(page: Page): Promise<void> {
  const marker = (await isDeckLayout(page))
    ? page.locator("[data-testid=dm-requests-entry], [data-testid=deck-direct-tab-requests]")
    : page.getByTestId("dm-back-header");
  await expect(marker).toBeVisible();
}

/**
 * Pick a DM row so the conversation opens in the main chat. On a Command Deck
 * desktop a pick opens the popup chat above its tab, so this moves it over
 * with the popup's Open in the main chat; the main chat's own DM opens no popup.
 */
export async function pickDmIntoMainChat(page: Page, row: Locator): Promise<void> {
  const docked =
    (await isDeckLayout(page)) && (await page.getByTestId("deck-direct-dock").isVisible());
  const alreadyMain = docked && /\bactive\b/.test((await row.getAttribute("class")) ?? "");
  await row.click();
  if (!docked || alreadyMain) return;
  const popup = page.getByTestId("deck-dm-popup");
  await expect(popup).toBeVisible();
  // From the keyboard: an incoming call's card may sit over the popup's header.
  await popup.getByTestId("deck-dm-popup-main").press("Enter");
  await expect(popup).toBeHidden();
}

/** Click one conversation's DM row, opening Command Deck's Direct panel first when it is shut. */
export async function clickDmRow(page: Page, channelId: number | string): Promise<void> {
  await openHome(page);
  await pickDmIntoMainChat(page, dmRow(page, channelId));
}

/** Shut Command Deck's Direct panel if it is open, as a click elsewhere or Esc would. */
export async function closeDirectPanel(page: Page): Promise<void> {
  const panel = page.getByTestId("deck-direct-panel");
  if (!(await panel.isVisible())) return;
  await page.getByTestId("deck-direct-dock").click();
  await expect(panel).toBeHidden();
}

/** Open the nth DM through Home, the way a desktop user reaches it. */
export async function openDmRow(page: Page, index = 0): Promise<void> {
  await openHome(page);
  await pickDmIntoMainChat(page, dmRows(page).nth(index));
}

/**
 * Navigate to main page and wait for WS ready handshake to complete.
 * Combines login + WS readiness in one call to reduce boilerplate
 * and ensure tests start from a stable state.
 */
export async function navigateToMainPageReady(page: Page): Promise<void> {
  await navigateToMainPage(page);
  await waitForWsReady(page);
}

/**
 * Join a voice channel through the real click path and wait for the voice
 * widget to become visible. This is the only supported way for tests to get
 * the local user into voice: a self row in ready or a self voice_state on an
 * idle device is treated as another device's call (roster only), so it never
 * shows the widget.
 */
export async function joinVoiceChannelByName(
  page: Page,
  channelName = "Voice Chat",
): Promise<void> {
  await page.locator(".channel-item.voice", { hasText: channelName }).click();
  await expect(page.locator("[data-testid='voice-widget']")).toHaveClass(/visible/, {
    timeout: 10_000,
  });
}

/**
 * Emit a WS message and wait for a DOM change to confirm it was processed.
 * Prevents flakiness from tests asserting before the message handler runs.
 *
 * @param page - Playwright page
 * @param message - WS message payload to emit
 * @param confirmLocator - Locator that should become visible/attached after processing
 * @param timeout - Max wait time (default 5000ms)
 */
export async function emitWsMessageAndWait(
  page: Page,
  message: unknown,
  confirmLocator: ReturnType<Page["locator"]>,
  timeout = 5_000,
): Promise<void> {
  await emitWsMessage(page, message);
  await expect(confirmLocator).toBeVisible({ timeout });
}

/**
 * Stand in for room.connect() succeeding: wait for the parked join to reach
 * "securing", then mark the session "connected" (the real status writer's
 * transition). A DM call rings only from there. Goes through the
 * `__owncord` status seam, which the production build exposes too.
 */
export async function connectVoiceSession(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const ns = (
      window as unknown as {
        __owncord: { voiceStatus(): string; setVoiceStatus(s: string): void };
      }
    ).__owncord;
    const deadline = Date.now() + 5000;
    while (ns.voiceStatus() !== "securing") {
      if (Date.now() > deadline) throw new Error("voice join never reached securing");
      await new Promise((r) => setTimeout(r, 25));
    }
    ns.setVoiceStatus("connected");
  });
}
