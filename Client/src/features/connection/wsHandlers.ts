// Auth, server-restart and connection-level error handlers — extracted from
// app/dispatcher.ts, which keeps every socket subscription and calls these
// plain functions.
import {
  authStore,
  setAuth,
  clearAuth,
  isAccountDeleting,
  setUploadFileTypes,
} from "../../stores/auth.store";
import {
  setTransientError,
  setUpdateRequiredHost,
  setSessionReplaced,
} from "../../stores/ui.store";
import { channelsStore } from "../../stores/channels.store";
import {
  voiceStore,
  leaveVoiceChannel,
  joinVoiceChannel,
  restateSelfVoiceState,
  noteWatchingResync,
  clearPeerWatching,
} from "../../stores/voice.store";
import { focusPayload } from "../../lib/prefs/lastChannel";
import { deleteCredential } from "./credentials";
import { unregisterPushForHost } from "../push/pushInstance";
import { claimFocusRefusal, noteConnectFocus } from "../channels/focusRefusal";
import { PROTOCOL_EPOCH, ServerRestartReason } from "../../lib/protocolTypes";
import type { ServerRestartReasonValue } from "../../lib/protocolTypes";
import { safetyText } from "../../i18n/safety";
import { connectText } from "../../i18n/connect";
import { noteJoinSent } from "../voice/joinRequest";
import { sendOwedVoiceLeave } from "../voice/leaveOwed";
import { applyVideoBitrateCap } from "../voice/videoBitrateCap";
import { holdCallForRejoin, rejoinAbandoned, releaseCallRejoinHold } from "../voice/rejoinHold";
export { applyReadyPush } from "../push/readyPush";
export { applyAuthOkServerSettings } from "./serverSettings";
import { livekitSession, log, route } from "./dispatchContext";
import type { DispatchApi, DispatchWs, Payload, ReconnectClock, WsRoute } from "./dispatchContext";
import type { ConnectionState } from "../../lib/ws";
import { handleServerSettings } from "./serverSettings";
import { WsErrorCode, ServerMessageType as S } from "@lib/protocolTypes";

/** A join still in flight restates itself when it connects; an error frame
 *  for a send made before then would roll that join back. */
const SETTLED_VOICE = new Set(["connected", "reconnecting", "securing"]);

export function handleAuthOk(
  ws: DispatchWs,
  clock: ReconnectClock,
  payload: Payload<"auth_ok">,
): void {
  if (clock.hasAuthenticatedBefore) {
    clock.lastReconnectHandshakeAt = Date.now();
  }
  clock.hasAuthenticatedBefore = true;
  // A leave made while the socket was down: send it before anything else, so a
  // membership this socket took back on resume ends before ready applies.
  sendOwedVoiceLeave(ws);
  setAuth(
    authStore.getState().token ?? "",
    payload.user,
    payload.server_name,
    payload.motd,
    payload.upload_policy ?? null,
  );
  // The video cap rides every auth_ok, since a resume may have missed its frame
  // while offline; an older server states none, which is no cap.
  applyVideoBitrateCap(payload.video_bitrate_cap?.max_video_bitrate ?? 0);

  // The resume path can land with no ChannelTopic subscription: the hub
  // only transfers a focused channel from an old connection entry, but
  // readPump's unregister deletes that entry as soon as the server
  // observes the socket close — which happens well before the client's
  // first reconnect attempt. Re-asserting focus here (idempotent on the
  // server) covers that gap on every connect, resume included.
  const activeChannelId = channelsStore.select((s) => s.activeChannelId);
  if (activeChannelId !== null) {
    const id = ws.send({ type: "channel_focus", payload: focusPayload(activeChannelId) });
    // Only a full flow's ready explains a refusal; a resumed socket gets none, so its refusal
    // stays with the generic error path.
    noteConnectFocus(
      payload.replay_source === "buffer" || payload.replay_source === "db" ? "" : id,
    );
  }

  // A resumed socket gets no ready, so a mute/deafen toggled while it was down
  // is restated here; a full flow restates from ready instead.
  if (
    (payload.replay_source === "buffer" || payload.replay_source === "db") &&
    SETTLED_VOICE.has(voiceStore.getState().voiceStatus)
  ) {
    restateSelfVoiceState(ws);
    noteWatchingResync();
    clearPeerWatching();
    void livekitSession().then(({ resendWatching }) => resendWatching());
  }
}

const SIGNED_OUT_MESSAGES: ReadonlySet<string> = new Set([
  "invalid token", // i18n-exempt: the server's wire string, matched and never shown
  "session expired", // i18n-exempt: the server's wire string, matched and never shown
  "user not found", // i18n-exempt: the server's wire string, matched and never shown
]);

export function handleAuthError(
  api: DispatchApi | undefined,
  payload: Payload<"auth_error">,
): void {
  log.error("Auth failed", { message: payload.message });
  // The server's refusals for a token it no longer holds (revoked, expired,
  // its account gone) are developer text; say the plain thing instead. Other
  // messages (a malformed handshake, the epoch refusal) stay as sent. Deleting
  // this very account answers its own sign-out with the "Account deleted" toast.
  if (!isAccountDeleting()) {
    setTransientError(
      SIGNED_OUT_MESSAGES.has(payload.message) ? connectText("session.signedOut") : payload.message,
    );
  }
  const epochRefusal = payload.code === WsErrorCode.protocol_epoch_unsupported;
  // Hand the refused host to the connect page so it can name which side
  // updates, and offer the client update when this build is the older one.
  const host = api?.getConfig?.().host;
  if (epochRefusal) {
    if (host) {
      setUpdateRequiredHost({
        host,
        serverEpoch: payload.server_epoch ?? null,
        clientEpoch: PROTOCOL_EPOCH,
      });
    }
  } else if (host) {
    // The server refused the session itself (revoked, expired, the account
    // gone): refused before ready, no push session was set up to end, so the
    // registrations on this server go here.
    unregisterPushForHost(host);
  }
  // The portal's resume fails here, before auth, so isAuthenticated never
  // flips and the logout teardown never deletes the token: a stale one would
  // come back on every reload. Delete it now (both copies).
  if (__OWNCORD_WEB__ && !epochRefusal) {
    // Only the token this attempt sent: startSession puts it in the auth
    // store for this very connection, and a newer attempt tears this
    // handler down first. (The api config's token is redacted.) A different
    // token another tab has saved since must survive.
    const sent = authStore.getState().token;
    if (host) void deleteCredential(host, sent ?? undefined);
  }
  // A protocol refusal is not a bad token: say so, so main.ts keeps the
  // stored credential for the relaunch after the update.
  clearAuth(epochRefusal ? "protocol_epoch" : "user");
}

// A restart that may put us back in our call after it drops. The
// shutdown reason is a stop or restart from outside the server (SIGTERM, a
// supervisor), and it gets its own shorter window: a quick systemctl/
// docker restart is a blip, while a long maintenance stop still ends the call.
const REJOIN_WINDOWS_MS: ReadonlyMap<ServerRestartReasonValue, number> = new Map([
  [ServerRestartReason.UPDATE, 10 * 60_000],
  [ServerRestartReason.BACKUP_RESTORE, 10 * 60_000],
  [ServerRestartReason.SETUP, 10 * 60_000],
  [ServerRestartReason.SHUTDOWN, 2 * 60_000],
]);

export function handleServerRestart(
  clock: ReconnectClock,
  payload: Payload<"server_restart">,
): void {
  log.warn("Server restarting", {
    reason: payload.reason,
    delaySeconds: payload.delay_seconds,
  });
  // Every announced restart keeps the session (Q4): the token stays valid,
  // ws.ts reconnects on its own once the socket drops and resumes into the
  // same channel, and MainPage's banner counts down. A zero delay
  // (update_aborted) withdraws the announcement.
  clock.restartAnnounced = payload.delay_seconds > 0;
  // Mark whether the coming drop may put us back in our call. The hub
  // wipes voice_states on boot, so the resume cannot restore the membership
  // the way it restores chat; the drop records the channel and a later ready
  // sends one voice_join. The notice carries the reason's own window: a
  // planned restart gets 10 minutes, an outside shutdown a shorter 2 minutes.
  const windowMs = REJOIN_WINDOWS_MS.get(payload.reason);
  clock.voiceRejoinExpiresAt =
    clock.restartAnnounced && windowMs !== undefined ? Date.now() + windowMs : null;
}

/**
 * The socket's state changed. When it drops while a restart is announced, the
 * server is really going away and its voice state (and a managed LiveKit)
 * goes with the process, so end the call. Keyed on the drop rather than the
 * notice: the notice names the restart's intent, and an announced update can
 * still be aborted before anything drops.
 */
export function handleRestartDrop(clock: ReconnectClock, state: ConnectionState): void {
  if (!clock.restartAnnounced || (state !== "reconnecting" && state !== "disconnected")) return;
  clock.restartAnnounced = false;
  // Record the call we are in now, before leaveVoiceChannel clears it,
  // so a switch, join, kick or leave during the countdown is already settled.
  const channelId = voiceStore.getState().currentChannelId;
  clock.voiceRejoinChannelId = clock.voiceRejoinExpiresAt === null ? null : channelId;
  // Before the call leaves the store: the Android call service stays up for
  // the rejoin rather than stop now and be refused a start from the
  // background when it comes.
  if (clock.voiceRejoinChannelId !== null && clock.voiceRejoinExpiresAt !== null) {
    holdCallForRejoin(clock.voiceRejoinExpiresAt);
  }
  if (channelId !== null) {
    void livekitSession().then(({ leaveVoice }) => leaveVoice(false));
    leaveVoiceChannel();
  }
}

/**
 * Put the user back in the voice channel a planned restart took them
 * out of. The hub wipes voice_states on boot, so the resume cannot restore the
 * membership the way it restores chat; `handleRestartDrop` recorded the
 * channel, and this runs once from `ready`. It sends one ordinary voice_join —
 * never after a kick, move, ban or leave, which clear the recorded channel —
 * and only when the channel still exists as a joinable voice channel.
 */
export function rejoinVoiceAfterRestart(
  clock: ReconnectClock,
  ws: DispatchWs,
  payload: Payload<"ready">,
): void {
  try {
    rejoinOnce(clock, ws, payload);
  } finally {
    // Rejoined (the store holds the call again) or given up: the hold is
    // over, a step that threw included.
    releaseCallRejoinHold();
  }
}

function rejoinOnce(clock: ReconnectClock, ws: DispatchWs, payload: Payload<"ready">): void {
  const channelId = clock.voiceRejoinChannelId;
  const expiresAt = clock.voiceRejoinExpiresAt;
  clock.voiceRejoinChannelId = null;
  if (channelId === null || expiresAt === null) return;
  if (rejoinAbandoned()) {
    log.info("Not rejoining voice after restart — the user left the call meanwhile", {
      channelId,
    });
    return;
  }
  if (Date.now() > expiresAt) {
    log.info("Not rejoining voice after restart — the server was down too long", { channelId });
    return;
  }
  const isDmCall = (payload.dm_channels ?? []).some((dm) => dm.channel_id === channelId);
  const channel = payload.channels.find((c) => c.id === channelId);
  if (!isDmCall && (channel === undefined || channel.type !== "voice")) {
    log.info("Not rejoining voice after restart — channel is gone or no longer a voice channel", {
      channelId,
    });
    return;
  }
  // Any membership of this user already in the payload means the rejoin is
  // unnecessary: in this channel, the user re-joined manually while ready was
  // in flight; in another one, another device holds the user's call and a
  // voice_join here would move it.
  const currentUserId = authStore.getState().user?.id ?? 0;
  if (payload.voice_states.some((vs) => vs.user_id === currentUserId)) {
    return;
  }
  log.info("Rejoining voice channel after planned restart", { channelId });
  joinVoiceChannel(channelId);
  noteJoinSent(ws.send({ type: "voice_join", payload: { channel_id: channelId } }));
}

/**
 * The `BANNED`, `SESSION_REPLACED` and `ANOTHER_DEVICE_ACTIVE` branches of
 * `error`, plus the refusal of the focus re-sent on connect. Returns true when
 * the frame was one of them and the error chain must stop.
 */
export function handleConnectionError(
  ws: DispatchWs,
  payload: Payload<"error">,
  id?: string,
): boolean {
  // The focus re-sent on connect, refused for a channel that is no longer ours: ready says why.
  if (claimFocusRefusal(payload, id)) return true;
  if (payload.code === WsErrorCode.BANNED) {
    // Banned users must not reconnect — show error and force logout.
    // The server answers a ban with a generic `error` frame (not
    // `auth_error`), so ws.ts never sets intentionalClose for this path.
    // main.ts's authStore subscriber would normally do that teardown,
    // but it only runs once the router has reached "main" — during
    // login / auto-login / the connected-overlay window it hasn't, so
    // left to that subscriber alone the client redials the same banned
    // token via scheduleReconnect() forever. Disconnect here
    // directly: it's idempotent with that subscriber's own
    // ws.disconnect() and covers every router state, not just "main".
    setTransientError(`${connectText("session.banned")} ${safetyText("appeals.unavailable")}`);
    ws.disconnect();
    clearAuth();
    return true;
  }
  if (
    payload.code === WsErrorCode.SESSION_REPLACED ||
    payload.code === WsErrorCode.ANOTHER_DEVICE_ACTIVE
  ) {
    // The same account is live on another device. SESSION_REPLACED is the
    // server closing this socket because a new device took it;
    // ANOTHER_DEVICE_ACTIVE is the server refusing this device's wake
    // reconnect because the other device still holds it (U4). In both cases
    // reconnecting would kick that device, which would reconnect and kick
    // this one, forever — so stop like BANNED. Unlike BANNED this device is
    // still signed in: keep the credential and auth, and let the user take
    // the connection back ("Use here").
    // The voice session moves with the connection, so leave it here.
    ws.disconnect();
    if (voiceStore.getState().currentChannelId !== null) {
      void livekitSession().then(({ leaveVoice }) => leaveVoice(false));
      leaveVoiceChannel();
    }
    setSessionReplaced(true);
    return true;
  }
  return false;
}

/** upload_policy: the owner saved the upload file-type lists, so the
 *  composer's pre-upload check follows them without a reconnect. A missing
 *  list reads as empty, the same as auth_ok's omitted lists. */
export function handleUploadPolicy(payload: Payload<"upload_policy">): void {
  setUploadFileTypes(payload.blocked_extensions ?? [], payload.allowed_extensions ?? []);
}

// The connection events with no ordering against other features.
export const wsRoutes: readonly WsRoute[] = [
  route(S.AUTH_ERROR, (c) => (p) => handleAuthError(c.api, p)),
  route(S.UPLOAD_POLICY, () => handleUploadPolicy),
  route(S.SERVER_SETTINGS, () => handleServerSettings),
  route(S.SERVER_RESTART, (c) => (p) => handleServerRestart(c.clock, p)),
];
