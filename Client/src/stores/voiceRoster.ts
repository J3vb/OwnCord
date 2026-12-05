/**
 * Pure reducers over the voice roster and the local speaking ring: each takes
 * the previous VoiceState and returns the next one, handing back the same
 * object when nothing changed so subscribers do not re-render. No store
 * access; voice.store.ts is the facade that runs them inside setState.
 */

import type {
  ReadyVoiceState,
  VoiceStatePayload,
  VoiceLeavePayload,
  VoiceSpeakersPayload,
} from "@lib/types";
import type { VoiceState, VoiceUser } from "./voiceModel";

/** The roster from a ready payload: channel id to user id to row. The payload
 *  carries the authoritative DB flags; blanking them on a mid-call resync
 *  would hide a peer's live camera/screenshare until they toggled it. Absent
 *  (older server) still defaults false. */
export function rosterFromReady(
  states: readonly ReadyVoiceState[],
  usernameOf: (userId: number) => string,
): Map<number, Map<number, VoiceUser>> {
  const channelMap = new Map<number, Map<number, VoiceUser>>();
  for (const vs of states) {
    let userMap = channelMap.get(vs.channel_id);
    if (!userMap) {
      userMap = new Map();
      channelMap.set(vs.channel_id, userMap);
    }
    userMap.set(vs.user_id, {
      userId: vs.user_id,
      username: usernameOf(vs.user_id),
      muted: vs.muted,
      deafened: vs.deafened,
      speaking: false,
      camera: vs.camera ?? false,
      screenshare: vs.screenshare ?? false,
      serverMuted: vs.server_muted ?? false,
      serverDeafened: vs.server_deafened ?? false,
    });
  }
  return channelMap;
}

/** Whether the local mute is a moderator's (see VoiceState.moderatorMuted),
 *  read from the member's own row: a mute laid over an open mic (or one
 *  only the SFU's grant imposed, which a server mute also causes) is the
 *  moderator's, one laid over the member's own mute is not. A mute that only
 *  came with the member's own deafen ends with that deafen, so the mute laid
 *  over it is the moderator's too. */
function moderatorMutedMark(prev: VoiceState, serverMuted: boolean): boolean {
  if (!serverMuted) return false;
  if (prev.localServerMuted === true) return prev.moderatorMuted === true;
  return (
    !prev.localMuted ||
    prev.grantMuted === true ||
    (prev.localDeafened && prev.mutedBeforeDeafen !== true)
  );
}

/** Replace the roster with a ready payload's. `selfState` is this device's
 *  own row (see ownReadyRow): it names the call's channel and carries the
 *  moderator's flags. Without one the channel stands, since the user may be
 *  mid-join and not registered yet (a leave or logout clears a stale one),
 *  and the moderator's flags read false, so a full resync that keeps a live
 *  call cannot leave them stuck at their pre-reconnect values. */
export function withReadyVoice(
  prev: VoiceState,
  voiceUsers: VoiceState["voiceUsers"],
  selfState: ReadyVoiceState | undefined,
): VoiceState {
  const serverMuted = selfState?.server_muted ?? false;
  return {
    ...prev,
    voiceUsers,
    currentChannelId: selfState?.channel_id ?? prev.currentChannelId,
    localServerMuted: serverMuted,
    localServerDeafened: selfState?.server_deafened ?? false,
    moderatorMuted: moderatorMutedMark(prev, serverMuted),
  };
}

/** The signed-in user's own row in a ready payload, when this device holds the
 *  call. While idle that row is another device's call and stays a roster entry
 *  (the sidebar still shows the user in the channel) without becoming this
 *  device's channel. */
export function ownReadyRow(
  states: readonly ReadyVoiceState[],
  userId: number,
  voiceStatus: VoiceState["voiceStatus"],
): ReadyVoiceState | undefined {
  if (userId === 0 || voiceStatus === "idle") return undefined;
  return states.find((vs) => vs.user_id === userId);
}

/** Add or replace one user's row from a voice_state event; for the signed-in
 *  user of a live call it also mirrors the moderator-imposed flags. */
export function withVoiceState(
  prev: VoiceState,
  payload: VoiceStatePayload,
  currentUserId: number,
): VoiceState {
  const serverMuted = payload.server_muted ?? false;
  const serverDeafened = payload.server_deafened ?? false;
  const nextChannels = new Map(prev.voiceUsers);
  const existingChannel = prev.voiceUsers.get(payload.channel_id);
  const nextUsers = new Map(existingChannel ?? []);
  // Preserve the LiveKit-authoritative speaking flag on an existing user:
  // setSpeakers is the only writer (LiveKit's ActiveSpeakersChanged). The
  // server's voice_state always ships speaking:false, so writing
  // payload.speaking verbatim here cleared the speaking ring on any
  // unrelated toggle that arrived between ActiveSpeakersChanged ticks. A
  // brand-new user has no prior value, so the payload seeds it.
  const existingUser = existingChannel?.get(payload.user_id);
  const speaking = existingUser !== undefined ? existingUser.speaking : payload.speaking;

  nextUsers.set(payload.user_id, {
    userId: payload.user_id,
    username: payload.username,
    muted: payload.muted,
    deafened: payload.deafened,
    speaking,
    camera: payload.camera,
    screenshare: payload.screenshare,
    serverMuted,
    serverDeafened,
  });

  nextChannels.set(payload.channel_id, nextUsers);
  // An idle device's own row is another device's call: roster only.
  if (payload.user_id !== currentUserId || prev.voiceStatus === "idle") {
    return { ...prev, voiceUsers: nextChannels };
  }
  return {
    ...prev,
    voiceUsers: nextChannels,
    localServerMuted: serverMuted,
    localServerDeafened: serverDeafened,
    moderatorMuted: moderatorMutedMark(prev, serverMuted),
  };
}

/** Patch a user's username in every voice channel they occupy. */
export function withVoiceUsername(prev: VoiceState, userId: number, username: string): VoiceState {
  let changed = false;
  const nextChannels = new Map(prev.voiceUsers);
  for (const [channelId, users] of prev.voiceUsers) {
    const existing = users.get(userId);
    if (existing === undefined) continue;
    const nextUsers = new Map(users);
    nextUsers.set(userId, { ...existing, username });
    nextChannels.set(channelId, nextUsers);
    changed = true;
  }
  return changed ? { ...prev, voiceUsers: nextChannels } : prev;
}

/** Drop one user from a channel's roster, and from the watch sets. */
export function withoutVoiceUser(prev: VoiceState, payload: VoiceLeavePayload): VoiceState {
  const existingChannel = prev.voiceUsers.get(payload.channel_id);
  if (!existingChannel || !existingChannel.has(payload.user_id)) return prev;

  const nextChannels = new Map(prev.voiceUsers);
  const nextUsers = new Map(existingChannel);
  nextUsers.delete(payload.user_id);

  if (nextUsers.size === 0) {
    nextChannels.delete(payload.channel_id);
  } else {
    nextChannels.set(payload.channel_id, nextUsers);
  }

  const watching = prev.peerWatching;
  const listening = prev.peerListening;
  const hadWatching = watching?.has(payload.user_id) === true;
  const hadListening = listening?.has(payload.user_id) === true;
  if (!hadWatching && !hadListening) return { ...prev, voiceUsers: nextChannels };
  const nextWatching = new Map(watching);
  nextWatching.delete(payload.user_id);
  const nextListening = new Map(listening);
  nextListening.delete(payload.user_id);
  return {
    ...prev,
    voiceUsers: nextChannels,
    peerWatching: nextWatching,
    peerListening: nextListening,
  };
}

/** No LiveKit update reaches a channel this client is no longer in, so a ring
 *  lit there as it left would never clear. */
function withoutRings(
  voiceUsers: VoiceState["voiceUsers"],
  channelId: number | null,
): VoiceState["voiceUsers"] {
  const channel = channelId === null ? undefined : voiceUsers.get(channelId);
  if (channelId === null || channel === undefined) return voiceUsers;
  const next = new Map(voiceUsers);
  next.set(
    channelId,
    new Map(
      [...channel].map(([id, user]) => [id, user.speaking ? { ...user, speaking: false } : user]),
    ),
  );
  return next;
}

/** Record (or clear) the channel a switch out of a live call is waiting for. */
export function withSwitchingTo(prev: VoiceState, channelId: number | null): VoiceState {
  return (prev.switchingTo ?? null) === channelId ? prev : { ...prev, switchingTo: channelId };
}

/** Enter a channel locally. Already in it: the same state, so the timer is kept. */
export function withJoinedChannel(prev: VoiceState, channelId: number, now: number): VoiceState {
  if (prev.currentChannelId === channelId) return prev;
  return {
    ...prev,
    // A direct switch: the old channel's watch sets are not this one's.
    peerWatching: new Map<number, readonly number[]>(),
    peerListening: new Map<number, number>(),
    voiceUsers: withoutRings(prev.voiceUsers, prev.currentChannelId),
    currentChannelId: channelId,
    joinedAt: now,
    // Whatever switch was waiting, this is where the user is heading now.
    switchingTo: null,
    // Optimistic: the widget shows "Connecting…" the moment the user clicks,
    // before the voice_token round-trip. livekitSession advances it from here.
    voiceStatus: "joining",
    shareDenied: false,
    cameraDenied: false,
    // A fresh join starts clean — any degraded flag belongs to the
    // previous session's worker, not this one.
    encryptionDegraded: false,
  };
}

/** The mute and deafen a moderator applied end with the session; the
 *  member's own stay. A deafen of their own still mutes. */
function withoutModeratorAudio(
  prev: VoiceState,
): Pick<VoiceState, "localMuted" | "localDeafened" | "moderatorMuted" | "moderatorDeafened"> {
  const localDeafened = prev.localDeafened && prev.moderatorDeafened !== true;
  return {
    localMuted: prev.moderatorMuted === true ? localDeafened : prev.localMuted,
    localDeafened,
    moderatorMuted: false,
    moderatorDeafened: false,
  };
}

/** Leave the current channel and take the signed-in user off its roster. */
export function withLeftChannel(prev: VoiceState, currentUserId: number): VoiceState {
  const cleared = {
    ...withoutModeratorAudio(prev),
    currentChannelId: null,
    joinedAt: null,
    switchingTo: null,
    voiceStatus: "idle" as const,
    // Server mute lives with the voice session; a new session starts clean.
    localServerMuted: false,
    localServerDeafened: false,
    encryptionDegraded: false,
    shareDenied: false,
    cameraDenied: false,
    peerVideoDecode: new Map<number, readonly string[]>(),
    peerKeySlots: new Set<number>(),
    peerBoundOffers: new Set<number>(),
    peerWatching: new Map<number, readonly number[]>(),
    peerListening: new Map<number, number>(),
    localMusic: false,
    musicSharers: new Set<number>(),
    listeningTo: null,
  };
  const channelId = prev.currentChannelId;
  const voiceUsers = withoutRings(prev.voiceUsers, channelId);
  if (channelId === null || currentUserId === 0) {
    return { ...prev, ...cleared, voiceUsers };
  }
  const existingChannel = voiceUsers.get(channelId);
  if (!existingChannel || !existingChannel.has(currentUserId)) {
    return { ...prev, ...cleared, voiceUsers };
  }
  const nextChannels = new Map(voiceUsers);
  const nextUsers = new Map(existingChannel);
  nextUsers.delete(currentUserId);
  if (nextUsers.size === 0) {
    nextChannels.delete(channelId);
  } else {
    nextChannels.set(channelId, nextUsers);
  }
  return { ...prev, ...cleared, voiceUsers: nextChannels };
}

/** The local user's ring as the input-sensitivity gate decides it, or null
 *  when no gate runs (LiveKit then decides). The ring lights only while the
 *  gate is open and nothing silences the mic (self-mute, push-to-talk). */
export function localRing(state: VoiceState): boolean | null {
  const gate = state.localGateSpeaking;
  if (gate === null || gate === undefined) return null;
  return gate && !state.localMuted && state.pttGated !== true;
}

/** Apply the input-sensitivity gate to the local user's ring. A no-op when no
 *  gate runs. */
export function withLocalRing(state: VoiceState, userId: number): VoiceState {
  const speaking = localRing(state);
  const channelId = state.currentChannelId;
  if (speaking === null || channelId === null) return state;
  const channel = state.voiceUsers.get(channelId);
  const user = channel?.get(userId);
  if (channel === undefined || user === undefined) return state;
  if (user.speaking === speaking) return state;
  const voiceUsers = new Map(state.voiceUsers);
  voiceUsers.set(channelId, new Map(channel).set(userId, { ...user, speaking }));
  return { ...state, voiceUsers };
}

/** Set every member's speaking flag from LiveKit's active speakers. */
export function withSpeakers(
  prev: VoiceState,
  payload: VoiceSpeakersPayload,
  userId: number,
): VoiceState {
  if (payload.channel_id !== prev.currentChannelId) return prev;
  const existingChannel = prev.voiceUsers.get(payload.channel_id);
  if (!existingChannel) return prev;

  const speakerSet = new Set(payload.speakers);
  const nextUsers = new Map<number, VoiceUser>();

  for (const [id, user] of existingChannel) {
    const isSpeaking = speakerSet.has(id);
    if (user.speaking !== isSpeaking) {
      nextUsers.set(id, { ...user, speaking: isSpeaking });
    } else {
      nextUsers.set(id, user);
    }
  }

  const nextChannels = new Map(prev.voiceUsers);
  nextChannels.set(payload.channel_id, nextUsers);
  return withLocalRing({ ...prev, voiceUsers: nextChannels }, userId);
}
