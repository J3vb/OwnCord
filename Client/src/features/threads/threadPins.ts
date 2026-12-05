/**
 * The thread panel's pinned messages: the same list the channel header's Pins
 * button opens, for the thread's own channel id, shown in place of the thread's
 * messages (the starter, list and composer give way while it is open). Pins made
 * inside a thread belong to the thread, so the parent channel's panel never lists them.
 *
 * Loaded on first use through a dynamic import from the panel.
 */

import type { ApiClient } from "@lib/api";
import { Disposable } from "@lib/disposable";
import { createLogger } from "@lib/logger";
import { channelsStore } from "@stores/channels.store";
import { messagesStore, setMessagePinned } from "@stores/messages.store";
import { channelBitOrRole } from "@stores/permissions";
import { getThread } from "@stores/threads.store";
import type { PinnedMessagesPanel } from "../messaging/PinnedMessages";
import { mapToPinnedMessage } from "../messaging/pinnedPanel";
import { createPinnedMessages } from "../messaging/PinnedMessages";
import { shellText } from "../../i18n/shell";

const log = createLogger("thread-pins");

export interface ThreadPinsOptions {
  readonly api: ApiClient;
  readonly threadId: number;
  /** The slot the list mounts in; the panel shows it only while the list is open. */
  readonly slot: HTMLElement;
  /** The panel's lifetime. */
  readonly signal: AbortSignal;
  readonly onJumpToMessage: (messageId: number) => void;
  readonly showToast: (msg: string, type: "success" | "error" | "info") => void;
  /** Called with true when the list opens and false when it closes. */
  readonly onToggle: (open: boolean) => void;
}

export interface ThreadPins {
  /** Open the list, or close it when it is open. */
  toggle(): Promise<void>;
  isOpen(): boolean;
}

export function createThreadPins(options: ThreadPinsOptions): ThreadPins {
  const { api, threadId, slot, signal, showToast } = options;
  let live: Disposable | null = null;
  let panel: PinnedMessagesPanel | null = null;
  let opening = false;

  function close(): void {
    if (live === null) return;
    live.destroy();
    live = null;
    panel?.destroy();
    panel = null;
    slot.replaceChildren();
    slot.hidden = true;
    options.onToggle(false);
  }
  signal.addEventListener("abort", close, { once: true });

  const mayUnpin = (): boolean => {
    const parent = getThread(threadId)?.parent_id;
    return channelBitOrRole(channelsStore.getState().channels.get(parent ?? 0)?.canPin);
  };

  function unpin(messageId: number): void {
    api.unpinMessage(threadId, messageId).then(
      () => {
        setMessagePinned(threadId, messageId, false);
        panel?.removePin(messageId);
      },
      (err: unknown) => {
        log.error("Failed to unpin message", { messageId, error: String(err) });
        showToast(shellText("pins.unpinFailed"), "error");
      },
    );
  }

  async function open(): Promise<void> {
    opening = true;
    try {
      const resp = await api.getPins(threadId, signal);
      if (signal.aborted) return;
      const scope = new Disposable();
      live = scope;
      panel = createPinnedMessages({
        channelId: threadId,
        pinnedMessages: resp.messages.map(mapToPinnedMessage),
        ...(mayUnpin() ? { onUnpin: unpin } : {}),
        onJumpToMessage: (messageId) => {
          close();
          options.onJumpToMessage(messageId);
        },
        onClose: close,
      });
      slot.hidden = false;
      panel.mount(slot);
      options.onToggle(true);
      // A pin made or removed while the list is open refreshes it.
      scope.onStoreChange(
        messagesStore,
        (s) => s.pinRevision?.get(threadId) ?? 0,
        () => {
          api.getPins(threadId, scope.signal).then(
            (next) => panel?.setPins(next.messages.map(mapToPinnedMessage)),
            (err: unknown) => {
              if (!scope.signal.aborted) log.warn("Pin refresh failed", { error: String(err) });
            },
          );
        },
      );
    } catch (err) {
      if (signal.aborted) return;
      log.error("Failed to load pinned messages", { threadId, error: String(err) });
      showToast(shellText("pins.loadFailed"), "error");
    } finally {
      opening = false;
    }
  }

  return {
    toggle: async () => {
      if (live !== null) close();
      else if (!opening) await open();
    },
    isOpen: () => live !== null,
  };
}
