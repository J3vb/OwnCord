/**
 * What the popup chat needs from the page: the socket, the REST client, the
 * history loader and the page's typing limiter. Type-only, so the dock can
 * take it without loading the popup.
 */
import type { ApiClient } from "@lib/api";
import type { WsClient } from "@lib/ws";
import type { MessageController } from "../../messaging/MessageController";

export interface DmPopupDeps {
  readonly ws: WsClient;
  readonly api: ApiClient;
  readonly msgCtrl: MessageController;
  /** The page's `typing_start` limiter, keyed by channel id. */
  readonly typingLimiter: { tryConsume(key?: string): boolean };
  readonly showToast: (msg: string, type: "success" | "error" | "info") => void;
}
