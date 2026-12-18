/**
 * What the popup chat needs from the page: the socket, the REST client, the
 * history loader and the page's typing limiter. Type-only, so the dock can
 * take it without loading the popup.
 */
import type { ApiClient } from "@lib/api";
import type { WsClient } from "@lib/ws";
import type { MessageController } from "../../messaging/MessageController";
import type { PopupCallKit } from "../callPanelWiring";

export interface DmPopupDeps {
  readonly ws: WsClient;
  readonly api: ApiClient;
  readonly msgCtrl: MessageController;
  /** The page's `typing_start` limiter, keyed by channel id. */
  readonly typingLimiter: { tryConsume(key?: string): boolean };
  readonly showToast: (msg: string, type: "success" | "error" | "info") => void;
  /**
   * What the chat's call strip is made from, once the page has loaded the call
   * panel's code; null before that. It comes through here, not an import, so the
   * popup's own chunk stays free of the panel.
   */
  readonly calls: () => Promise<PopupCallKit | null>;
  /** Join a DM's voice channel and ring it, whatever the main chat shows. */
  readonly startCall: (channelId: number) => void;
}
