/**
 * What the thread dialogs that send one WebSocket request share: a modal that
 * stays while the request is out, a line for a refusal, and the listeners that
 * wait for the request's failure or silence.
 */

import { setOwnedTimeout } from "@lib/dom";
import { createModal, type ModalInstance } from "./modalFactory";
import type { WsClient } from "@lib/ws";

export interface RequestModalOptions {
  readonly content: HTMLElement;
  readonly ariaLabelledBy: string;
  readonly testId: string;
  readonly signal: AbortSignal;
  /** True while a request is out: Escape is ignored so the answer is not hidden. */
  readonly isBusy: () => boolean;
  readonly onClose: () => void;
  readonly fallbackFocus?: () => HTMLElement | null;
}

/** A modal that neither a backdrop click nor Escape closes while a request is out. */
export function createRequestModal(options: RequestModalOptions): ModalInstance {
  const modal: ModalInstance = createModal({
    content: options.content,
    ariaLabelledBy: options.ariaLabelledBy,
    overlayAttrs: { "data-testid": options.testId },
    signal: options.signal,
    closeOnBackdrop: false,
    onEscape: () => {
      if (!options.isBusy()) modal.close();
    },
    onClose: options.onClose,
    ...(options.fallbackFocus !== undefined && { fallbackFocus: options.fallbackFocus }),
  });
  return modal;
}

/** Show a refusal in the dialog's error line. */
export function showDialogError(errorEl: HTMLElement, text: string): void {
  errorEl.textContent = text;
  errorEl.hidden = false;
}

export interface ReplyWaitOptions {
  readonly ws: WsClient;
  readonly signal: AbortSignal;
  /** The request's envelope id. */
  readonly id: string;
  readonly timeoutMs: number;
  /** An error reply for this id, a failed send or silence ends here. */
  readonly fail: (code: string) => void;
  /** Further listeners (the success reply, say) released together with the rest. */
  readonly extra?: readonly (() => void)[];
  /** First look at an error reply; true means it is handled and not a failure. */
  readonly onError?: (payload: { readonly code: string; readonly thread_id?: number }) => boolean;
}

/** Listen for this request's failure or silence; the returned function stops them all. */
export function waitForReply(options: ReplyWaitOptions): () => void {
  const { ws, id, fail } = options;
  const unsubs = [
    ...(options.extra ?? []),
    ws.on("error", (payload, replyId) => {
      if (replyId !== id) return;
      if (options.onError?.(payload) === true) return;
      fail(payload.code);
    }),
    ws.onSendFailure((failedId) => {
      if (failedId === id) fail("OFFLINE");
    }),
  ];
  const cancelTimer = setOwnedTimeout(options.signal, () => fail("UNCONFIRMED"), options.timeoutMs);
  return () => {
    for (const unsub of unsubs) unsub();
    cancelTimer();
  };
}
