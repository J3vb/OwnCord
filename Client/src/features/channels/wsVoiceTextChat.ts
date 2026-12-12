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
import { safetyText } from "../../i18n/safety";
import type { Payload } from "../connection/dispatchContext";
import { serverSetting } from "../connection/serverSettingRow";

/**
 * The open channel is a voice channel whose chat is closed: move to the first
 * text channel, as a deleted channel does, and say why. Returns whether it
 * moved. A call on that channel goes on; only its chat goes.
 */
export function leaveClosedVoiceChat(): boolean {
  const active = channelsStore.getState().activeChannelId;
  if (active === null || isTextChatOpen(active)) return false;
  setActiveChannel(firstTextInSidebarOrder(channelsStore.getState().channels)?.id ?? null);
  showToast(safetyText("voiceChat.off"), "info");
  return true;
}

function applyVoiceTextChat(on: boolean): void {
  setVoiceTextChat(on);
  leaveClosedVoiceChat();
}

/**
 * `voice_text_chat_enabled`: the server switch, from `auth_ok` on every
 * connect and resume and from `server_settings` after a save. A server that
 * states none is on.
 */
export const voiceTextChatSetting = serverSetting<boolean>({
  key: "voice_text_chat_enabled",
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  fallback: true,
  legacyAuthOk: (payload) => payload.voice_text_chat?.enabled,
  apply: applyVoiceTextChat,
});

/** `voice_text_chat`: the same switch's own frame, from a server older than `server_settings`. */
export function handleVoiceTextChat(payload: Payload<"voice_text_chat">): void {
  applyVoiceTextChat(payload.enabled);
}

/** After a `channel_update` (the store took its text chat choice with the rest). */
export function afterChannelTextChat(): void {
  leaveClosedVoiceChat();
}
