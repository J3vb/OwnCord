// Voice WebSocket handlers — extracted from app/dispatcher.ts, which keeps
// every socket subscription and calls these plain functions. Every LiveKit
// and screen-share call goes through a dynamic import: dispatcher.ts is in the
// startup chunk, and livekit-client must stay out of it.
import { enforceModeratorAudioState } from "./wsReady";
import { prevModeratorFlags } from "./moderatorAudioPlan";
import { authStore } from "../../stores/auth.store";
import {
  voiceStore,
  updateVoiceState,
  removeVoiceUser,
  joinVoiceChannel,
  leaveVoiceChannel,
  setVoiceConfig,
  setPeerVideoDecode,
  setPeerKeySlots,
  setPeerBoundOffers,
  setPeerWatching,
} from "../../stores/voice.store";
import { showToast } from "../../lib/ui/toast";
import { takeWatchRefusal } from "../../lib/voice/watchRequest";
import { applyVideoBitrateCap } from "./videoBitrateCap";
import {
  leaveEndsEarlierStay,
  noteJoinAnswered,
  noteJoinSent,
  setJoinAnswerWait,
} from "./joinRequest";
import { joinAnswerWaitFor } from "./wsErrors";
import { sendUserJoin } from "./joinClick";
import {
  noteVoiceMoved,
  noteAfkMove,
  takeAfkMove,
  clearAfkMove,
  noteCallEndedByServer,
  clearCallEndedByServer,
  callEndedByServerRecently,
} from "./moveHint";
import { settleVoiceLeave } from "./leaveOwed";
import { handleVoiceChannelSession, pruneEmptyVoiceSessions } from "./channelSessions";
import { channelsStore } from "../../stores/channels.store";
import { membersStore, memberDisplayName } from "../../stores/members.store";
import { livekitSession, cancelVoiceRejoin, log, route } from "../connection/dispatchContext";
import type { DispatchWs, Payload, ReconnectClock, WsRoute } from "../connection/dispatchContext";
import { connectText } from "../../i18n/connect";
import { voiceText } from "../../i18n/voice";
import { clearRequestPending } from "../direct-messages/pendingRequests";
import { WsErrorCode, ServerMessageType as S } from "@lib/protocolTypes";

export function handleVoiceState(ws: DispatchWs, payload: Payload<"voice_state">): void {
  // Auto-join voice channel if the event is for the current user
  const currentUserId = authStore.getState().user?.id ?? 0;
  const isSelf = payload.user_id === currentUserId;
  // Snapshot the pre-update moderator flags before updateVoiceState
  // overwrites them, so enforceModeratorAudioState can detect a falling
  // edge (a restriction that WAS in effect and is now lifted) rather than
  // only ever seeing the post-update state.
  const prev = prevModeratorFlags(voiceStore.getState());
  updateVoiceState(payload);
  if (!isSelf) {
    // The other person in the DM's call: they accepted this user's request.
    clearRequestPending(payload.channel_id);
    return;
  }
  // A self row while this device holds no call is another device's call (one
  // account, one call, one device): the roster is updated, nothing else. This
  // device's own join moves voiceStatus off "idle" before the server's answer.
  const { voiceStatus, currentChannelId } = voiceStore.getState();
  if (voiceStatus === "idle") return;
  // Only into the channel this device asked for. A self row naming another one
  // is the old call's echo (a mute or camera toggle sent just before a switch)
  // overtaken by the click: following it would point the store back at the
  // channel the server is about to take this device out of.
  if (currentChannelId === null || currentChannelId === payload.channel_id) {
    joinVoiceChannel(payload.channel_id);
  }
  // The server's answer to the join that followed an AFK move: only now is
  // the move real, so only now does the user hear why.
  if (takeAfkMove(payload.channel_id)) {
    const name = channelsStore.getState().channels.get(payload.channel_id)?.name;
    showToast(
      connectText("voice.movedAfk", { channel: name ?? connectText("voice.afkChannelFallback") }),
      "info",
    );
  }
  enforceModeratorAudioState(
    ws,
    payload.server_muted === true,
    payload.server_deafened === true,
    prev,
    payload.muted,
    payload.deafened,
  );
}

// Tell the member who moved them. A moderator move is final once the
// server sends it, so unlike the AFK notice this does not wait for the join's
// acknowledgement. The mover's name or the channel may be unknown to this
// client; the message degrades rather than names nobody.
function announceModeratorMove(byUserId: number, toChannelId: number): void {
  const channel =
    channelsStore.getState().channels.get(toChannelId)?.name ??
    connectText("voice.movedChannelFallback");
  const mover = membersStore.getState().members.get(byUserId);
  showToast(
    mover === undefined
      ? connectText("voice.movedGeneric", { channel })
      : connectText("voice.movedBy", { name: memberDisplayName(mover), channel }),
    "info",
  );
}

/**
 * Not a move: the server answered a join of a "Join to create" channel with the
 * member's own room. Joining it is the user's own join, so a live call is kept
 * until the room accepts them, and a refusal leaves it as it was.
 */
function joinOwnRoom(ws: DispatchWs, roomId: number, clock: ReconnectClock): void {
  log.info("Joining own voice room", { roomId });
  cancelVoiceRejoin(clock);
  clearAfkMove();
  sendUserJoin(ws, roomId, undefined, false);
}

// A moderator moved this client: tear the media session down and re-join the
// destination through the ordinary join path (the server already removed us
// from the old room and broadcast voice_leave).
/**
 * Whether a voice_moved is for this device: it holds a call (any status but
 * idle, or a channel in the store, which covers a channel switch and the
 * reconnect loop), a restart re-join is still pending, or the server's own
 * voice_leave just ended the call it held — a move evicts first and sends
 * voice_moved right after, so the store is usually idle by the time it lands.
 * A destination the channel list knows as anything but a voice channel is
 * never one a move goes to.
 */
function moveIsForThisDevice(payload: Payload<"voice_moved">, clock: ReconnectClock): boolean {
  const known = channelsStore.getState().channels.get(payload.to_channel_id);
  if (known !== undefined && known.type !== "voice") return false;
  const { voiceStatus, currentChannelId } = voiceStore.getState();
  return (
    voiceStatus !== "idle" ||
    currentChannelId !== null ||
    clock.voiceRejoinChannelId !== null ||
    callEndedByServerRecently()
  );
}

export function handleVoiceMoved(
  ws: DispatchWs,
  payload: Payload<"voice_moved">,
  clock: ReconnectClock,
): void {
  if (!moveIsForThisDevice(payload, clock)) {
    log.info("Ignoring voice_moved: this device holds no call", {
      toChannelId: payload.to_channel_id,
    });
    return;
  }
  clearCallEndedByServer();
  if (payload.reason === "temp_room") {
    joinOwnRoom(ws, payload.to_channel_id, clock);
    return;
  }
  log.info("Moved to another voice channel by a moderator", {
    toChannelId: payload.to_channel_id,
  });
  // A move is a deliberate membership change, so a pending
  // restart-rejoin for the old channel must not fire.
  cancelVoiceRejoin(clock);
  // Noted at once, so the leave sound queued by the voice_leave just before
  // this frame sees the move and stays silent.
  noteVoiceMoved(payload.to_channel_id);
  if (payload.reason === "afk") noteAfkMove(payload.to_channel_id);
  else {
    clearAfkMove();
    if (payload.by_user_id !== undefined)
      announceModeratorMove(payload.by_user_id, payload.to_channel_id);
  }
  void livekitSession().then(({ leaveVoice }) => {
    void leaveVoice(false);
    leaveVoiceChannel();
    joinVoiceChannel(payload.to_channel_id);
    noteJoinSent(ws.send({ type: "voice_join", payload: { channel_id: payload.to_channel_id } }));
  });
}

// A moderator disconnected this client from voice. voice_leave has already
// cleared the store; this only surfaces the reason.
export function handleVoiceDisconnected(
  payload: Payload<"voice_disconnected">,
  clock: ReconnectClock,
): void {
  // This can arrive well after the kick already tore the
  // session down at the SFU (queued behind a backed-up outbound send
  // buffer) — by the time it's delivered the user may have already
  // rejoined this channel or another. Guard on channel match, same as
  // the sibling VOICE_LEAVE handler below (shouldTeardownSession) — a
  // stale frame for a channel already left must not kill a newer join.
  // Read the store before leaveVoiceChannel() below clears
  // currentChannelId.
  //
  // On the ordinary kick path, the server sends voice_leave to
  // the leaver (finishVoiceLeave) BEFORE handleVoiceModKickV2 sends this
  // voice_disconnected, so the sibling VOICE_LEAVE handler has typically
  // already nulled currentChannelId by the time this arrives. That's not
  // the staleness (a rejoin into a *different* channel) — treat
  // a cleared store as not-stale so the kick reason still gets shown.
  const cur = voiceStore.getState().currentChannelId;
  const stale = cur !== null && cur !== payload.channel_id;
  if (stale) {
    log.info("Ignoring stale voice_disconnected for a channel already left", {
      channelId: payload.channel_id,
    });
    return;
  }
  // A kick is a deliberate membership change, so a pending
  // restart-rejoin must not put the user back.
  cancelVoiceRejoin(clock);
  clearAfkMove();
  clearCallEndedByServer();
  log.info("Disconnected from voice by a moderator", { channelId: payload.channel_id });
  void livekitSession().then(({ leaveVoice }) => leaveVoice(false));
  leaveVoiceChannel();
  showToast(payload.reason || connectText("voice.disconnected"), "error");
}

/** The server left the call a waiting switch kept, so the switch is going
 *  ahead: the store follows it, as it would have at the click. Any self leave
 *  of that call counts, an eviction included: the join sent for the new channel
 *  is answered either way. */
function followSwitchOnLeave(channelId: number): void {
  const { currentChannelId, switchingTo } = voiceStore.getState();
  if (switchingTo !== null && switchingTo !== undefined && currentChannelId === channelId) {
    joinVoiceChannel(switchingTo);
  }
}

function clearSameChannelPeerCapabilities(userId: number): void {
  setPeerVideoDecode(userId, undefined);
  setPeerKeySlots(userId, false);
  setPeerBoundOffers(userId, false);
}

export function handleVoiceLeave(payload: Payload<"voice_leave">, clock: ReconnectClock): void {
  const currentUserId = authStore.getState().user?.id ?? 0;
  const isSelf = payload.user_id === currentUserId;
  const earlierStay = isSelf && leaveEndsEarlierStay(payload.channel_id);
  if (!earlierStay) removeVoiceUser(payload);
  if (isSelf && !earlierStay) followSwitchOnLeave(payload.channel_id);
  const sameChannel = !earlierStay && voiceStore.getState().currentChannelId === payload.channel_id;
  const shouldTeardownSession = isSelf && sameChannel;
  if (isSelf) {
    clearAfkMove();
    settleVoiceLeave(payload.channel_id);
  }
  if (shouldTeardownSession) noteCallEndedByServer();
  const loopMayOwn = voiceStore.getState().voiceStatus === "reconnecting";
  if (shouldTeardownSession && !loopMayOwn) leaveVoiceChannel();
  if (sameChannel) clearSameChannelPeerCapabilities(payload.user_id);
  void livekitSession().then(({ handleParticipantLeft, leaveVoice, isAutoReconnecting }) => {
    if (sameChannel) void handleParticipantLeft(payload.user_id);
    if (shouldTeardownSession && !isAutoReconnecting()) {
      void leaveVoice(false);
      if (loopMayOwn) leaveVoiceChannel();
    }
  });
  if (isSelf) cancelVoiceRejoin(clock);
}

export function handleVoiceConfig(payload: Payload<"voice_config">): void {
  setVoiceConfig(payload);
}

/** `video_bitrate_cap`: an admin saved the server's video upload cap. */
export function handleVideoBitrateCap(payload: Payload<"video_bitrate_cap">): void {
  applyVideoBitrateCap(payload.max_video_bitrate);
}

/** How long the room-size warning stays up: it asks the admin to act. */
const ROOM_WARNING_TOAST_MS = 15_000;

/** `voice_room_warning`: a voice room nears its size limit; only administrators get it. */
export function handleVoiceRoomWarning(payload: Payload<"voice_room_warning">): void {
  const name =
    channelsStore.getState().channels.get(payload.channel_id)?.name ??
    voiceText("roomWarning.unknownRoom");
  const text =
    payload.limit > 0
      ? voiceText("roomWarning.nearLimit", { name, users: payload.users, limit: payload.limit })
      : voiceText("roomWarning.noLimit", {
          name,
          users: payload.users,
          measured: payload.measured,
        });
  showToast(text, "warning", ROOM_WARNING_TOAST_MS);
}

export function handleVoiceTokenFrame(payload: Payload<"voice_token">): void {
  noteJoinAnswered(payload.channel_id);
  // The switch a live call was kept for is granted: the store follows it now,
  // and the session below takes the token as it does after any click.
  if (voiceStore.getState().switchingTo === payload.channel_id) {
    joinVoiceChannel(payload.channel_id);
  }
  void livekitSession().then(({ handleVoiceToken }) =>
    handleVoiceToken(
      payload.token,
      payload.url,
      payload.channel_id,
      payload.direct_url,
      payload.is_key_holder,
    ),
  );
}

/** Most decode entries kept from one announce (the server allows 8). */
const MAX_VIDEO_DECODE = 8;

/** The announce's `video_decode` when it is an array of strings (capped), else
 *  undefined. The wire is untrusted: a malformed list must read as absent. */
function narrowVideoDecode(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list: unknown[] = value;
  if (!list.every((entry): entry is string => typeof entry === "string")) return undefined;
  return list.slice(0, MAX_VIDEO_DECODE);
}

export function handleVoiceE2eeAnnounce(payload: Payload<"voice_e2ee_announce">): void {
  let capabilities: import("./e2eePinOutcome").PeerCapabilities | undefined;
  try {
    capabilities = {
      videoDecode: narrowVideoDecode(payload.video_decode),
      keySlots: payload.key_slots === true,
      boundOffers: payload.bound_offers === true,
    };
  } catch (err) {
    log.warn("voice_e2ee_announce: could not parse capabilities", err);
  }
  void livekitSession().then(({ handleE2EEAnnounce }) => {
    const identityKey =
      typeof payload.identity_public_key === "string" && payload.identity_public_key !== ""
        ? payload.identity_public_key
        : undefined;
    return handleE2EEAnnounce(
      payload.user_id,
      payload.public_key,
      payload.signature,
      identityKey,
      capabilities,
    );
  });
}

/** Whose screen shares a member of our channel watches (6.6). The wire is
 *  untrusted: non-integer entries are dropped, and the store ignores a user
 *  who is not in our current channel's roster (one that already left). */
export function handleVoiceWatching(payload: Payload<"voice_watching">): void {
  const raw: unknown = payload.user_ids;
  const ids = Array.isArray(raw)
    ? [...new Set((raw as unknown[]).filter((v): v is number => Number.isInteger(v)))].toSorted(
        (a, b) => a - b,
      )
    : [];
  const music: unknown = payload.music_id;
  setPeerWatching(
    payload.user_id,
    ids,
    typeof music === "number" && Number.isInteger(music) && music > 0 ? music : 0,
  );
}

const list = <T>(value: unknown): readonly T[] => (Array.isArray(value) ? (value as T[]) : []);

/** The other members of the voice channel, up to 200 per frame (a join or a resume):
 *  applied exactly as the voice_state, voice_e2ee_announce and voice_watching
 *  frames it replaces, in that order. The wire is untrusted: a list that is
 *  not an array reads as empty. */
export function handleVoiceRoster(ws: DispatchWs, payload: Payload<"voice_roster">): void {
  const states = list<Payload<"voice_state">>(payload.states);
  for (const state of states) handleVoiceState(ws, state);
  if (states.length > 0) pruneEmptyVoiceSessions();
  for (const key of list<Payload<"voice_e2ee_announce">>(payload.keys)) {
    handleVoiceE2eeAnnounce(key);
  }
  for (const watching of list<Payload<"voice_watching">>(payload.watching)) {
    handleVoiceWatching(watching);
  }
}

/** The speaking ring a member of our channel reports for itself. The wire is
 *  untrusted: anything but a boolean counts as "no verdict", and the session
 *  ignores a user who is not in our room. */
export function handleVoiceSpeaking(payload: Payload<"voice_speaking">): void {
  const raw: unknown = payload.speaking;
  const speaking = typeof raw === "boolean" ? raw : null;
  void livekitSession()
    .then(({ handleRingAnnounced }) => handleRingAnnounced(payload.user_id, speaking))
    .catch((err: unknown) => log.debug("voice_speaking not applied", err));
}

/** An error answering our voice_watch is swallowed (an old server does not
 *  know the type); a rate-limited one re-sends the set once after a second.
 *  True when the frame was ours. */
export function handleVoiceWatchError(payload: Payload<"error">, id: string | undefined): boolean {
  if (!takeWatchRefusal(id)) return false;
  if (payload.code === WsErrorCode.RATE_LIMITED) {
    void livekitSession()
      .then(({ retryWatching }) => retryWatching())
      .catch((err: unknown) => log.debug("voice_watch retry failed", err));
  }
  return true;
}

export function handleVoiceE2eeOffer(payload: Payload<"voice_e2ee_offer">): void {
  void livekitSession().then(({ handleE2EEOffer }) =>
    handleE2EEOffer(payload.from_user_id, payload.encrypted_key, payload.iv),
  );
}

export { snapshotReadyVoice, publishReadyIdentity } from "./wsReady";
export {
  handleVoiceJoinRollback,
  handleVoicePasswordRefusal,
  handleVoiceError,
  rollbackVideoOnError,
} from "./wsErrors";

/** The voice_token route also bounds the wait for that token: a join waits for
 *  its answer only while these routes are wired, on this login's socket. */
const voiceTokenRoute: WsRoute = {
  type: S.VOICE_TOKEN,
  attach: (subscribe, ctx) => {
    const off = subscribe(S.VOICE_TOKEN, handleVoiceTokenFrame);
    setJoinAnswerWait(joinAnswerWaitFor(ctx.ws));
    return () => {
      off();
      setJoinAnswerWait(null);
    };
  },
};

// Voice state, moves, tokens and the client-side E2EE key exchange.
export const wsRoutes: readonly WsRoute[] = [
  route(S.VOICE_STATE, (c) => (p) => {
    handleVoiceState(c.ws, p);
    pruneEmptyVoiceSessions();
  }),
  route(S.VOICE_MOVED, (c) => (p) => handleVoiceMoved(c.ws, p, c.clock)),
  route(S.VOICE_DISCONNECTED, (c) => (p) => handleVoiceDisconnected(p, c.clock)),
  route(S.VOICE_LEAVE, (c) => (p) => {
    handleVoiceLeave(p, c.clock);
    pruneEmptyVoiceSessions();
  }),
  route(S.VOICE_CHANNEL_SESSION, () => handleVoiceChannelSession),
  route(S.VOICE_CONFIG, () => handleVoiceConfig),
  route(S.VIDEO_BITRATE_CAP, () => handleVideoBitrateCap),
  route(S.VOICE_ROOM_WARNING, () => handleVoiceRoomWarning),
  voiceTokenRoute,
  route(S.VOICE_E2EE_ANNOUNCE, () => handleVoiceE2eeAnnounce),
  route(S.VOICE_E2EE_OFFER, () => handleVoiceE2eeOffer),
  route(S.VOICE_WATCHING, () => handleVoiceWatching),
  route(S.VOICE_ROSTER, (c) => (p) => handleVoiceRoster(c.ws, p)),
  route(S.VOICE_SPEAKING, () => handleVoiceSpeaking),
];
