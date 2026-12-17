/**
 * A conversation beside the main chat: one channel's message list and its
 * composer, with what sending from them needs (the optimistic sender, the
 * queue of sends waiting on uploads, tracked edits, deletes and pins, and the
 * typing frame). The thread side panel is its first host; the host owns the
 * frame around it (header, pins, composer gating) and passes in what differs.
 *
 * Sending is optimistic: the dispatcher's `chat_send_ok` / error handlers
 * settle the row by its correlation id. A send with uploads still running
 * waits for them (threadSendQueue). Created with the host, so its sender and
 * queue live as long as the host's signal; `mount` builds the list and the
 * composer, `destroy` tears both down.
 */

import { createLogger } from "@lib/logger";
import type { Disposable } from "@lib/disposable";
import type { WsClient } from "@lib/ws";
import type { ApiClient } from "@lib/api";
import type { VoiceUploadMeta } from "@lib/types";
import { getChannelMessages, isWindowDetached, reattachToPresent } from "@stores/messages.store";
import { createConfirmModal } from "../dialogs/confirmModal";
import { createMessageList, type MessageListComponent } from "./MessageList";
import { createMessageInput, type MessageInputComponent } from "./MessageInput";
import { lastOwnEditable } from "./lastOwnEditable";
import { watchReplyTarget } from "./composer/replyTargetWatch";
import {
  bindTrackedFailures,
  createTrackedStore,
  restoreFailedEdits,
  sendTrackedDelete,
  sendTrackedEdit,
  settleTrackedError,
  togglePin,
  type TrackedEdit,
} from "./trackedActions";
import { endPoll, votePoll } from "./pollSend";
import { importedName } from "./importedAuthor";
import { webhookName } from "./webhookAuthor";
import type { MessageController } from "./MessageController";
import { messagingText } from "../../i18n/messaging";
import { createThreadSendQueue } from "../threads/threadSendQueue";
import {
  createThreadSender,
  currentUser,
  currentUserId,
  type ThreadSender,
} from "../threads/threadSender";

export interface ConversationPaneOptions {
  readonly ws: WsClient;
  readonly api: ApiClient;
  readonly msgCtrl: MessageController;
  readonly channelId: number;
  /** Ends with the host: nothing queued may post or keep uploading after it. */
  readonly signal: AbortSignal;
  readonly reactions: { handleReaction(msgId: number, emoji: string): void };
  readonly showToast: (msg: string, type: "success" | "error" | "info") => void;
  /** Prefix of the delete confirmation's test ids ("thread-msg-delete"). */
  readonly deleteTestId: string;
  /** Sends `typing_start` through it; absent, the composer sends no typing frames. */
  readonly typingLimiter?: { tryConsume(key?: string): boolean };
}

/** What the host's frame decides at mount time. */
export interface ConversationPaneMount {
  readonly messagesSlot: HTMLElement;
  readonly inputSlot: HTMLElement;
  /** Owns the pane's subscriptions; the host destroys it after `destroy`. */
  readonly owner: Disposable;
  readonly channelName: string;
  readonly channelType: string;
  readonly placeholder: string;
  /** The element a dragged file may be dropped on. */
  readonly dropZone: string;
  readonly onJumpToMessage: (messageId: number) => void;
  readonly onOpenPins?: () => void;
  /** Another list claimed this channel (listSurfaces); absent, this one is never displaced. */
  readonly onDisplaced?: () => void;
  /** The draft's text or reply changed. */
  readonly onDraftChange?: () => void;
}

export interface ConversationPane {
  readonly list: () => MessageListComponent | null;
  readonly input: () => MessageInputComponent | null;
  mount(view: ConversationPaneMount): void;
  /** Destroy the list only; the composer stays mounted with its draft. */
  unmountList(): void;
  /** Mount the list again where the last `mount` put it; a no-op with a list or no composer. */
  remountList(): void;
  /** Destroy the list, then the composer. */
  destroy(): void;
}

const log = createLogger("conversation-pane");

export function createConversationPane(options: ConversationPaneOptions): ConversationPane {
  const { ws, api, msgCtrl, channelId, signal, reactions, showToast } = options;
  let messageList: MessageListComponent | null = null;
  let messageInput: MessageInputComponent | null = null;
  let mounted: ConversationPaneMount | null = null;

  const sender = createThreadSender({
    ws,
    api,
    threadId: channelId,
    signal,
    showToast,
    restoreUnsent: (files, reason) => messageInput?.restoreUnsent(files, reason),
  });

  // ── Uploads ───────────────────────────────────────────────────────────────

  async function uploadFile(
    file: File,
    uploadSignal?: AbortSignal,
    onProgress?: (fraction: number) => void,
    voice?: VoiceUploadMeta,
  ): Promise<{ id: string; url: string; filename: string }> {
    try {
      const result = await api.uploadFile(file, uploadSignal, onProgress, voice);
      return { id: result.id, url: result.url, filename: result.filename };
    } catch (err) {
      // The composer reports a failure inline; a cancel is not one.
      if (uploadSignal?.aborted !== true) log.error("File upload failed", { error: String(err) });
      throw err;
    }
  }

  /** A reply sent from a window that stops short of the newest message
   *  reattaches first, so it lands at the end of what is shown. */
  const sendReply: ThreadSender["sendText"] = (...args) => {
    if (isWindowDetached(channelId) && !signal.aborted) {
      reattachToPresent(channelId);
      void msgCtrl.loadMessages(channelId, signal);
    }
    sender.sendText(...args);
  };

  const queue = createThreadSendQueue({
    threadId: channelId,
    signal,
    currentUser,
    upload: uploadFile,
    discard: (id) => void api.discardUpload(id).catch(() => {}),
    putBack: (files) => messageInput?.restoreUnsent(files, "skipped"),
    dispatch: (content, replyTo, replyPing, files) => {
      const live =
        replyTo === null ||
        getChannelMessages(channelId).some((m) => m.id === replyTo && m.deleted !== true);
      sendReply(content, live ? replyTo : null, live && replyPing, files);
    },
  });

  // ── Edit, delete and pin ──────────────────────────────────────────────────

  const tracked = createTrackedStore();
  const pinsInFlight = new Set<string>();

  function sendDelete(messageId: number): void {
    sendTrackedDelete(tracked, ws, showToast, channelId, messageId);
  }

  function confirmDeleteMessage(messageId: number): void {
    createConfirmModal({
      title: messagingText("delete.title"),
      titleId: `${options.deleteTestId}-title-${messageId}`,
      body: messagingText("delete.body"),
      confirmLabel: messagingText("delete.confirm"),
      confirmTestId: `${options.deleteTestId}-confirm`,
      signal,
      onConfirm: () => sendDelete(messageId),
    });
  }

  const restoreEdits = (edits: readonly TrackedEdit[], toast: boolean): void =>
    restoreFailedEdits(
      {
        currentChannelId: () => channelId,
        messageList: () => messageList,
        messageInput: () => messageInput,
        showToast,
      },
      edits,
      toast,
    );

  /** The Poll dialog loads on the first click, as in a channel. */
  function openPoll(inputSlot: HTMLElement): void {
    import("./PollComposer").then(
      ({ openPollComposer }) => {
        if (signal.aborted) return;
        openPollComposer({
          ws,
          channelId,
          signal,
          fallbackFocus: () => inputSlot.querySelector<HTMLElement>("textarea"),
        });
      },
      () => showToast(messagingText("poll.loadFailed"), "error"),
    );
  }

  function onReplyClick(messageId: number): void {
    const msg = getChannelMessages(channelId).find((m) => m.id === messageId);
    if (msg === undefined) return;
    messageInput?.setReplyTo(
      msg.id,
      msg.webhookAuthor !== undefined
        ? webhookName(msg.webhookAuthor)
        : msg.importedAuthor !== undefined
          ? importedName(msg.importedAuthor)
          : msg.user.display_name || msg.user.username,
      {
        self:
          msg.importedAuthor !== undefined ||
          msg.webhookAuthor !== undefined ||
          msg.user.id === currentUserId(),
      },
    );
  }

  function sendTyping(): void {
    const limiter = options.typingLimiter;
    if (limiter === undefined || !limiter.tryConsume(String(channelId))) return;
    ws.send({ type: "typing_start", payload: { channel_id: channelId } });
  }

  // ── Mount ─────────────────────────────────────────────────────────────────

  function mountList(view: ConversationPaneMount): void {
    messageList = createMessageList({
      channelId,
      channelName: view.channelName,
      channelType: view.channelType,
      currentUserId: currentUserId(),
      onScrollTop: () => msgCtrl.loadOlderMessages(channelId, signal),
      onScrollBottom: () => msgCtrl.loadNewerMessages(channelId, signal),
      onRetryLoad: () => void msgCtrl.loadMessages(channelId, signal),
      onJumpToPresent: () => {
        // Dropping the detached flag clears "loaded", so the reload refetches the live tail.
        reattachToPresent(channelId);
        void msgCtrl.loadMessages(channelId, signal);
      },
      onReplyClick,
      onEditClick: (messageId) => void messageList?.startEdit(messageId),
      onEditSave: (messageId, content) => {
        const original = getChannelMessages(channelId).find((m) => m.id === messageId);
        if (original?.content === content) return true;
        return sendTrackedEdit(tracked, ws, showToast, channelId, messageId, content);
      },
      onEmptyEdit: (messageId) => {
        messageList?.cancelEdit();
        confirmDeleteMessage(messageId);
      },
      onEditEnd: () => messageInput?.focus(),
      onDeleteClick: (messageId, shiftKey) => {
        if (shiftKey) sendDelete(messageId);
        else confirmDeleteMessage(messageId);
      },
      onReactionClick: (messageId, emoji) => reactions.handleReaction(messageId, emoji),
      onPinClick: (messageId, pinChannelId, currentlyPinned) =>
        togglePin(pinsInFlight, api, showToast, messageId, pinChannelId, currentlyPinned),
      onJumpToMessage: view.onJumpToMessage,
      ...(view.onOpenPins === undefined ? {} : { onOpenPins: view.onOpenPins }),
      ...(view.onDisplaced === undefined ? {} : { onDisplaced: view.onDisplaced }),
      // Poll votes and their end come back as poll_update through the dispatcher.
      onPollVote: (messageId, answerIds) => votePoll(ws, messageId, answerIds, signal),
      onPollEnd: (messageId) => endPoll(ws, messageId, signal),
      onRetry: (correlationId) => {
        if (!queue.retry(correlationId)) sender.retryDraft(correlationId);
      },
      renderUploadStrip: queue.renderUploadStrip,
      onDeleteDraft: (correlationId) => {
        if (!queue.remove(correlationId)) sender.discardDraft(correlationId);
      },
    });
    messageList.mount(view.messagesSlot);
    void msgCtrl.loadMessages(channelId, signal);
  }

  function createInput(view: ConversationPaneMount): MessageInputComponent {
    return createMessageInput({
      channelId,
      channelName: view.channelName,
      gifApi: api,
      onSend: (content, replyTo, _attachments, files, replyPing, queued) => {
        if (queued === undefined) sendReply(content, replyTo, replyPing, files);
        else queue.enqueue(content, replyTo, replyPing, queued);
      },
      onSendSticker: (sticker, replyTo, replyPing) => {
        sendReply("", replyTo, replyPing, [], undefined, sticker);
      },
      onUploadFile: uploadFile,
      onDiscardUpload: (id) => api.discardUpload(id),
      onTyping: sendTyping,
      onCreatePoll: () => openPoll(view.inputSlot),
      onReplyTargetChange: (messageId) => messageList?.setReplyTarget(messageId),
      placeholder: view.placeholder,
      dropZone: view.dropZone,
      ...(view.onDraftChange === undefined ? {} : { onDraftChange: view.onDraftChange }),
    });
  }

  function bindFailures(owner: Disposable): void {
    sender.watchUnsentFiles(owner);
    for (const unsub of bindTrackedFailures(tracked, ws, showToast, restoreEdits)) {
      owner.addCleanup(unsub);
    }
    // A refused edit restores the text; the dispatcher's own chain shows the one error.
    owner.addCleanup(
      ws.on("error", (_payload, correlationId) => {
        if (correlationId !== undefined) settleTrackedError(tracked, restoreEdits, correlationId);
      }),
    );
    owner.addCleanup(() => {
      for (const timer of tracked.trackTimers.values()) window.clearTimeout(timer);
      tracked.trackTimers.clear();
    });
  }

  function mount(view: ConversationPaneMount): void {
    // A second mount would orphan the first list's claim and subscriptions.
    if (messageList !== null || messageInput !== null) return;
    mounted = view;
    mountList(view);
    const input = createInput(view);
    messageInput = input;
    bindFailures(view.owner);
    input.mount(view.inputSlot);
    view.owner.addCleanup(watchReplyTarget(input, channelId));
    // ArrowUp in the empty composer edits the newest own message, as in a channel.
    view.inputSlot.addEventListener(
      "edit-last-message",
      () => {
        const own = lastOwnEditable(getChannelMessages(channelId), currentUserId());
        if (own !== undefined) void messageList?.startEdit(own.id);
      },
      { signal: view.owner.signal },
    );
  }

  function unmountList(): void {
    messageList?.destroy?.();
    messageList = null;
  }

  function remountList(): void {
    if (messageList !== null || messageInput === null || mounted === null) return;
    mountList(mounted);
  }

  function destroy(): void {
    unmountList();
    messageInput?.destroy?.();
    messageInput = null;
    mounted = null;
  }

  return {
    list: () => messageList,
    input: () => messageInput,
    mount,
    unmountList,
    remountList,
    destroy,
  };
}
