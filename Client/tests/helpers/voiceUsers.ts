import { updateVoiceState, voiceStore, type VoiceUser } from "../../src/stores/voice.store";
import type { VoiceStatePayload } from "../../src/lib/types";

/** Add a connected voice user to a channel (via the same store path the WS uses).
 *  `speaking` is LiveKit's, never voice state, so it is set on the store after. */
export function addVoiceUser(
  channelId: number,
  userId: number,
  username: string,
  flags: Partial<Pick<VoiceStatePayload, "muted" | "deafened" | "camera" | "screenshare">> & {
    readonly speaking?: boolean;
  } = {},
): void {
  const { speaking, ...state } = flags;
  updateVoiceState({
    channel_id: channelId,
    user_id: userId,
    username,
    muted: false,
    deafened: false,
    camera: false,
    screenshare: false,
    ...state,
  });
  if (speaking !== true) return;
  voiceStore.setState((prev) => {
    const channel = prev.voiceUsers.get(channelId);
    const user = channel?.get(userId);
    if (channel === undefined || user === undefined) return prev;
    const voiceUsers = new Map(prev.voiceUsers);
    voiceUsers.set(channelId, new Map(channel).set(userId, { ...user, speaking: true }));
    return { ...prev, voiceUsers };
  });
}

/** A voice-store user `u<id>` with the flags off; `over` wins. */
export function voiceUser(userId: number, over: Partial<VoiceUser> = {}): VoiceUser {
  return {
    userId,
    username: `u${userId}`,
    muted: false,
    deafened: false,
    speaking: false,
    camera: false,
    screenshare: false,
    ...over,
  };
}

/** A voice-store user `user<id>` with every flag off; `over` wins. */
export function makeVoiceUser(userId: number, over: Partial<VoiceUser> = {}): VoiceUser {
  return {
    userId,
    username: `user${userId}`,
    muted: false,
    deafened: false,
    speaking: false,
    camera: false,
    screenshare: false,
    serverMuted: false,
    serverDeafened: false,
    ...over,
  };
}
