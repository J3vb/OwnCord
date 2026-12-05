/**
 * The channel_focus the client re-sends on every connect can be refused when access to the open
 * channel was lost while offline. The refusal carries no news (the following ready drops the
 * channel and says why), so it is claimed here instead of surfacing as a context-free toast.
 */
import { WsErrorCode } from "@lib/protocolTypes";
import type { Payload } from "../connection/dispatchContext";

let focusFrameId: string | undefined;

/** Remember the frame id of the focus just sent on connect, replacing the last attempt's; "" claims none. */
export function noteConnectFocus(id: string): void {
  focusFrameId = id;
}

/** True when this error answers the connect-time focus with FORBIDDEN: nothing more to show. */
export function claimFocusRefusal(payload: Payload<"error">, id: string | undefined): boolean {
  if (id === undefined || id === "" || id !== focusFrameId) return false;
  focusFrameId = undefined;
  return payload.code === WsErrorCode.FORBIDDEN;
}
