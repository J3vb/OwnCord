// The user's own voice_join: a click on a voice channel, a DM call, or the
// password dialog's submit.
import { joinVoiceChannel, setSwitchingTo, voiceStore } from "../../stores/voice.store";
import { channelsStore } from "../../stores/channels.store";
import { authStore } from "../../stores/auth.store";
import type { DispatchWs } from "../connection/dispatchContext";
import { noteJoinSent } from "./joinRequest";

/**
 * Send the user's join of `channelId`, with the password they typed if any.
 *
 * Out of a live call this is a switch, and the server keeps that call until
 * the switch passed every check (a password, a full channel): so does this
 * device. The store keeps naming the call the user is in and only records
 * where they are heading; the voice_leave of the old call or the new
 * voice_token moves it, and a refusal leaves the call as it was. Any other
 * join names its channel at once, so the widget reads "Connecting…" from the
 * click.
 */
export function sendUserJoin(
  ws: Pick<DispatchWs, "send">,
  channelId: number,
  password?: string,
  userInitiated = true,
): void {
  const { currentChannelId, voiceStatus } = voiceStore.getState();
  // A "Join to create" channel would only send the user back to the room they are in.
  if (inOwnRoomAlready(channelId, currentChannelId)) return;
  const keepsCall = currentChannelId !== null && voiceStatus === "connected";
  if (keepsCall) setSwitchingTo(channelId);
  else joinVoiceChannel(channelId);
  // The user's own join: the server's rejoin block after a moderator move or
  // kick refuses only automatic rejoins (voice_rejoin_block.go).
  // A follow-up the server asked for (the room a "Join to create" channel handed over) is not:
  // the join that led to it already retired the block if it was the user's own.
  const payload =
    password === undefined
      ? { channel_id: channelId, user_initiated: userInitiated }
      : { channel_id: channelId, user_initiated: userInitiated, password };
  noteJoinSent(
    ws.send({ type: "voice_join", payload }),
    password !== undefined,
    keepsCall ? channelId : null,
  );
}

/** True while a switch out of a live call waits for the server: its answer
 *  decides where the user is, so another join has to wait for it. */
export function switchWaiting(): boolean {
  return (voiceStore.getState().switchingTo ?? null) !== null;
}

/** Whether `target` is a "Join to create" channel and the user already sits in their own room. */
function inOwnRoomAlready(target: number, currentChannelId: number | null): boolean {
  if (currentChannelId === null) return false;
  const channels = channelsStore.getState().channels;
  if (channels.get(target)?.joinToCreate !== true) return false;
  const room = channels.get(currentChannelId);
  const self = authStore.getState().user?.id ?? 0;
  return room?.tempRoom === true && self > 0 && room.tempOwnerId === self;
}
