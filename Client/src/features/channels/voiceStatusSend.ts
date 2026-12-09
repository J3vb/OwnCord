// Sends a voice channel's status line. Dropped while the socket is down: the
// editor has closed, and a frame queued for a later socket could land after
// the channel emptied and was reused by a new session.
import type { WsClient } from "@lib/ws";
import { uiStore } from "@stores/ui.store";

export function sendVoiceStatus(
  ws: Pick<WsClient, "send">,
  channelId: number,
  status: string,
): void {
  if (uiStore.getState().connectionStatus !== "connected") return;
  ws.send({ type: "voice_status_set", payload: { channel_id: channelId, status } });
}
