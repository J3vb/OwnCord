// The text chat switch for voice channels, split out of wsHandlers.ts. Plain
// functions; wsHandlers.ts routes them for app/dispatcher.ts.
import {
  channelsStore,
  firstTextInSidebarOrder,
  isTextChatOpen,
  setActiveChannel,
  setVoiceTextChat,
} from "../../stores/channels.store";
import { showToast } from "../../lib/ui/toast";
import { connectText } from "../../i18n/connect";
import type { Payload } from "../connection/dispatchContext";

/**
 * The open channel is a voice channel whose chat is closed: move to the first
 * text channel, as a deleted channel does, and say why. Returns whether it
 * moved. A call on that channel goes on; only its chat goes.
 */
export function leaveClosedVoiceChat(): boolean {
  const active = channelsStore.getState().activeChannelId;
  if (active === null || isTextChatOpen(active)) return false;
  setActiveChannel(firstTextInSidebarOrder(channelsStore.getState().channels)?.id ?? null);
  showToast(connectText("app.voiceChatOff"), "info");
  return true;
}

/** `voice_text_chat`: an admin turned the server switch on or off. */
export function handleVoiceTextChat(payload: Payload<"voice_text_chat">): void {
  setVoiceTextChat(payload.enabled);
  leaveClosedVoiceChat();
}

/**
 * `auth_ok.voice_text_chat`: the same switch on every connect and resume, so a
 * client that was away during the save follows it. An older server states
 * none, which is on.
 */
export function applyAuthOkVoiceTextChat(payload: Payload<"auth_ok">): void {
  setVoiceTextChat(payload.voice_text_chat?.enabled ?? true);
  leaveClosedVoiceChat();
}

/** After a `channel_update` (the store took its text chat choice with the rest). */
export function afterChannelTextChat(): void {
  leaveClosedVoiceChat();
}
