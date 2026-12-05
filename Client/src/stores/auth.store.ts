/**
 * Auth store — holds authentication state after login/auth_ok.
 * Immutable state updates only.
 */

import { createStore } from "@lib/store";
import type { UploadPolicy, UserWithRole } from "@lib/types";
import { createLogger } from "@lib/logger";
import { registerSessionReset, runSessionResets } from "@lib/net/sessionRegistry";
import type { SessionResetReason } from "@lib/net/sessionRegistry";
import { loadVoiceSession } from "@lib/voice/voiceSessionLoader";

const log = createLogger("auth.store");

/**
 * Why the session ended. "user" covers every locally-initiated or
 * invalid-token path (logout, 401, auth_error, ban). A server restart is not
 * one: it keeps the session. "protocol_epoch": the server refused this client's
 * wire epoch — the token is still valid, so main.ts keeps the stored
 * credential and the update it offers relaunches into auto-login.
 * "server_switch": the user quick-switched to another server — main.ts keeps
 * the departed server's credential so switching back resumes it.
 * "unreadable_reply": the server sent a sign-in or ready this client cannot
 * read; the token is fine, so the credential stays and auto-login is not blocked.
 */
export type LogoutReason = SessionResetReason;

export interface AuthState {
  readonly token: string | null;
  readonly user: UserWithRole | null;
  readonly serverName: string | null;
  readonly motd: string | null;
  readonly isAuthenticated: boolean;
  /** Set by clearAuth; cleared again on the next setAuth. Optional so the
   *  many inline AuthState test fixtures need not restate it. */
  readonly logoutReason?: LogoutReason | null;
  /**
   * Snapshot of "was the user in a voice channel", taken by clearAuth before
   * it resets voiceStore. clearAuth applies state synchronously but store
   * notifications are microtask-deferred, so a subscriber reacting to
   * isAuthenticated flipping false always sees voiceStore already reset —
   * this is what such a subscriber must gate a voice_leave send on instead.
   */
  readonly logoutWasInVoice?: boolean;
  /** auth_ok's upload_policy; null or absent means the defaults (100 MiB). */
  readonly uploadPolicy?: UploadPolicy | null;
}

const INITIAL_STATE: AuthState = {
  token: null,
  user: null,
  serverName: null,
  motd: null,
  isAuthenticated: false,
};

export const authStore = createStore<AuthState>(INITIAL_STATE);

let authClearedSeq = 0;

/** Register application session cleanup that must run synchronously on logout.
 *  A thin wrapper over the session registry's `session` phase; module-level
 *  code names its own entry with `registerSessionReset` instead. */
export function onAuthCleared(listener: (reason: LogoutReason) => void): () => void {
  authClearedSeq += 1;
  return registerSessionReset(`auth-cleared#${authClearedSeq}`, listener, { phase: "session" });
}

// voice.store.ts registers its pre-logout snapshot here at module load instead
// of this store importing it: voice.store imports this store, so the direct
// import was a cycle. Its reset is a registry entry in the `voice` phase.
// main.ts imports voice.store statically, so it is registered before any
// clearAuth can run; a store that never loaded holds nothing to reset.
interface VoiceLogoutTeardown {
  /** Read before the voice reset — the last moment the pre-logout state is knowable. */
  readonly snapshot: () => {
    readonly currentChannelId: number | null;
    readonly voiceStatus: string;
  };
}
let voiceLogoutTeardown: VoiceLogoutTeardown | null = null;

/** Called once by voice.store.ts at module load. */
export function registerVoiceLogoutTeardown(teardown: VoiceLogoutTeardown): void {
  voiceLogoutTeardown = teardown;
}

let accountDeleting = false;

/** True from the moment this user asks to delete their account until the
 *  request settles. The server drops the socket mid-erasure, so the redial's
 *  auth_error belongs to the deletion and must not read as a surprise sign-out. */
export function isAccountDeleting(): boolean {
  return accountDeleting;
}

export function setAccountDeleting(deleting: boolean): void {
  accountDeleting = deleting;
}

/** Populate auth state after a successful auth_ok message. An omitted
 *  uploadPolicy keeps the value the last auth_ok set. */
export function setAuth(
  token: string,
  user: UserWithRole,
  serverName: string,
  motd: string,
  uploadPolicy?: UploadPolicy | null,
): void {
  authStore.setState((prev) => ({
    token,
    // auth_ok's user never carries totp_enabled — only GET /auth/me does —
    // so a reconnect must not wipe the value the profile fetch established
    // for the same account.
    user:
      user.totp_enabled === undefined &&
      prev.user?.id === user.id &&
      prev.user.totp_enabled !== undefined
        ? { ...user, totp_enabled: prev.user.totp_enabled }
        : user,
    serverName,
    motd,
    uploadPolicy: uploadPolicy === undefined ? prev.uploadPolicy : uploadPolicy,
    isAuthenticated: true,
  }));
}

/** Replace the upload file-type lists (an `upload_policy` event), keeping the
 *  rest of the policy auth_ok set. */
export function setUploadFileTypes(
  blockedExtensions: readonly string[],
  allowedExtensions: readonly string[],
): void {
  authStore.setState((prev) => ({
    ...prev,
    uploadPolicy: {
      ...prev.uploadPolicy,
      blocked_extensions: blockedExtensions,
      allowed_extensions: allowedExtensions,
    },
  }));
}

/** Reset auth state (logout / disconnect). Also cleans up the voice
 *  session (WebRTC, AudioContext, streams) and clears voice store state —
 *  including camera/screenshare, whose tracks leaveVoice stops and whose
 *  toggles it resets. Safe to call even if no voice session is active —
 *  leaveVoice is idempotent. Also clears messagesStore: otherwise a channel
 *  id that also exists on the next-signed-into server (channel ids are only
 *  unique per-server) would short-circuit its refetch and render the
 *  previous session's messages, and same-account relogin would leave a
 *  permanent hole for messages posted while logged out. Also clears
 *  channelsStore: setChannels' DM-row carry otherwise re-inserts the
 *  previous server's DM channel rows into the next server's channel map.
 *  Also clears blocksStore: block state is keyed by user id, which (like
 *  channel/message ids) is only unique per-server — otherwise a previous
 *  server's blocked-user ids would gate DM composers on the next server
 *  until the next successful GET /blocks refetch. Also resets uiStore's
 *  sidebarMode (and, via setSidebarMode, activeDmUserId): unlike every other
 *  domain store, nothing in the `ready` payload restates sidebarMode, so a
 *  "dms" mode left over from the previous session would otherwise survive
 *  logout as module-global state and mount the DM sidebar (with the old
 *  server's DM peer id) on whatever server is signed into next. */
export function clearAuth(reason: LogoutReason = "user"): void {
  // livekitSession (and the ~1.3 MB livekit-client SDK behind it) is loaded
  // lazily so it stays out of the startup path. Only import it when there is
  // actually a voice session to leave — otherwise a text-only user who never
  // joined voice would pull in the whole LiveKit SDK on every logout/401.
  // When a voice session exists the module is necessarily already loaded, so
  // this import resolves from the module cache in a microtask.
  const voice = voiceLogoutTeardown?.snapshot();
  // Snapshot BEFORE the registry's voice reset clears it — this is the last
  // moment the pre-logout voice state is knowable. It is a read, so it runs
  // ahead of the `session` phase too; no session entry writes voiceStore.
  const wasInVoice = voice !== undefined && voice.currentChannelId !== null;
  if (voice !== undefined && voice.currentChannelId !== null && voice.voiceStatus !== "idle") {
    void loadVoiceSession()
      .then(({ leaveVoice }) => leaveVoice(false))
      .catch((e) => log.warn("Failed to leave voice session during clearAuth", e));
  }
  // Every entry is isolated, so authStore below always clears.
  runSessionResets(reason);
  authStore.setState(() => ({
    ...INITIAL_STATE,
    logoutReason: reason,
    logoutWasInVoice: wasInVoice,
  }));
}

/** Shorthand selector for the current token. */
export function getToken(): string | null {
  return authStore.select((s) => s.token);
}

/** Update the current user fields (e.g. after profile edit). */
export function updateUser(patch: Partial<UserWithRole>): void {
  authStore.setState((prev) => ({
    ...prev,
    user: prev.user ? { ...prev.user, ...patch } : prev.user,
  }));
}

/** Shorthand selector for the current user. */
export function getCurrentUser(): UserWithRole | null {
  return authStore.select((s) => s.user);
}
