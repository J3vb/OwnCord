/**
 * ThreadPanel — a thread beside the channel: its starter message on
 * top, the thread's own message list below it, and a composer.
 *
 * The list is an ordinary `createMessageList` keyed by the thread's id (the
 * messages store is keyed by channel, so a second instance mounts beside the
 * channel's). A thread is never in `channelsStore`, so the pieces that read a
 * channel row (send permission, the moderator verdict) read the parent's.
 *
 * The list, the composer and sending from them are a conversation pane
 * (messaging/conversationPane), the same shape as the channel composer's.
 * Files upload as in a channel (paste, drop, the + menu). Typing frames and
 * draft stashing are not wired here; a closed panel drops its unsent text and
 * files.
 *
 * Loaded on first use (ThreadPanelHost), so none of this is in the startup
 * closure.
 */

import { createElement } from "@lib/dom";
import { Disposable } from "@lib/disposable";
import { createLogger } from "@lib/logger";
import { claimBackOnPhone } from "@lib/ui/bottomSheet";
import type { MountableComponent } from "@lib/text/safeRender";
import type { WsClient } from "@lib/ws";
import type { ApiClient } from "@lib/api";
import { channelsStore, isTextChatOpen } from "@stores/channels.store";
import { uiStore } from "@stores/ui.store";
import { messagesStore } from "@stores/messages.store";
import { getThread, threadsStore } from "@stores/threads.store";
import { safetyStore } from "../safety/store";
import { newMemberWaitStore } from "../safety/newMemberWait";
import { postingLock } from "../safety/postingGate";
import { threadComposerReason } from "./threadCommands";
import { createConversationPane } from "../messaging/conversationPane";
import { createThreadJump } from "./threadJump";
import { onThreadJump, takeThreadJump } from "./threadNavigation";
import type { MessageController } from "../messaging/MessageController";
import { shellText } from "../../i18n/shell";
import { threadsText } from "../../i18n/threads";
import { createThreadHeader } from "./threadHeader";
import type { ThreadPins } from "./threadPins";
import { createThreadStarter } from "./threadStarter";

export interface ThreadPanelOptions {
  readonly ws: WsClient;
  readonly api: ApiClient;
  readonly msgCtrl: MessageController;
  readonly threadId: number;
  /** Toggles reactions for this thread's messages; the panel destroys it with itself. */
  readonly reactions: { handleReaction(msgId: number, emoji: string): void; destroy(): void };
  readonly showToast: (msg: string, type: "success" | "error" | "info") => void;
  /** The panel's own close button. */
  readonly onClose: () => void;
}

export type ThreadPanelComponent = MountableComponent & {
  /** Put the caret in the thread's composer. */
  focusComposer(): void;
};

const log = createLogger("thread-panel");

export function createThreadPanel(options: ThreadPanelOptions): ThreadPanelComponent {
  const { ws, api, msgCtrl, threadId, reactions, showToast, onClose } = options;
  const disposable = new Disposable();
  const { signal } = disposable;
  let root: HTMLElement | null = null;
  let pins: ThreadPins | null = null;

  const thread = () => getThread(threadId);
  const parentId = (): number => thread()?.parent_id ?? 0;

  const header = createThreadHeader({
    ws,
    threadId,
    signal,
    showToast,
    onClose,
    setRootLabel: (name) => root?.setAttribute("aria-label", name),
    onTogglePins: () => void pins?.toggle(),
  });
  const starter = createThreadStarter({ api, threadId, signal });
  const pane = createConversationPane({
    ws,
    api,
    msgCtrl,
    channelId: threadId,
    signal,
    reactions,
    showToast,
    deleteTestId: "thread-msg-delete",
  });

  // ── Composer state ────────────────────────────────────────────────────────

  function composerReason(): string | null {
    const status = uiStore.getState().connectionStatus;
    if (status === "reconnecting") return shellText("channel.reconnecting");
    if (status === "disconnected") return shellText("channel.notConnected");
    const t = thread();
    // A timeout, the new-member wait, a closed voice chat or the parent's can_send.
    const held = postingLock(t?.parent_id ?? 0);
    if (held !== null) return held;
    if (t === undefined) return null;
    return threadComposerReason(t);
  }

  function paintComposer(): void {
    const messageInput = pane.input();
    messageInput?.setDisabled(composerReason());
    const t = thread();
    messageInput?.setSlowModeNote(
      t?.archived === true ? threadsText("composer.archivedNote") : null,
    );
  }

  const jumpTo = createThreadJump({
    api,
    threadId,
    signal,
    getList: pane.list,
    showToast,
  });

  /** The pinned list loads on the first click, as the channel's does. */
  function createPinsLazy(slot: HTMLElement): ThreadPins {
    let loaded: ThreadPins | null = null;
    // Shared so two clicks before the import lands build one list, not two.
    let loading: Promise<ThreadPins> | null = null;
    return {
      isOpen: () => loaded?.isOpen() === true,
      toggle: async () => {
        try {
          loading ??= import("./threadPins").then(({ createThreadPins }) =>
            createThreadPins({
              api,
              threadId,
              slot,
              signal,
              showToast,
              onJumpToMessage: (messageId) => void jumpTo(messageId),
              onToggle: (open) => root?.classList.toggle("pins-open", open),
            }),
          );
          loaded = await loading;
        } catch (err) {
          loading = null;
          log.error("Pinned messages failed to load", { error: String(err) });
          showToast(shellText("pins.loadFailed"), "error");
          return;
        }
        await loaded.toggle();
      },
    };
  }

  // ── Mount ─────────────────────────────────────────────────────────────────

  function mount(container: Element): void {
    const t = thread();
    root = createElement("section", {
      class: "thread-panel",
      "data-testid": "thread-panel",
      "data-thread-id": String(threadId),
      "aria-label": t?.name ?? threadsText("panel.label"),
    });
    const messagesSlot = createElement("div", {
      class: "thread-panel-messages",
      "data-testid": "thread-panel-messages",
    });
    const inputSlot = createElement("div", { class: "thread-panel-input" });
    // The thread's pinned messages take the place of its messages while open.
    const pinsSlot = createElement("div", {
      class: "thread-panel-pins",
      "data-testid": "thread-panel-pins",
    });
    pinsSlot.hidden = true;
    root.append(header.element, pinsSlot, starter.element, messagesSlot, inputSlot);
    pins = createPinsLazy(pinsSlot);
    container.appendChild(root);
    // On a phone the panel covers the chat: Back closes it, as Close does.
    claimBackOnPhone(onClose, signal);

    pane.mount({
      messagesSlot,
      inputSlot,
      owner: disposable,
      channelName: t?.name ?? "",
      channelType: "thread",
      placeholder: threadsText("composer.placeholder"),
      dropZone: ".thread-panel",
      onJumpToMessage: (messageId) => void jumpTo(messageId),
      onOpenPins: () => void pins?.toggle(),
    });

    header.paint();
    starter.paint();
    starter.fetchIfMissing();
    // A link into this thread scrolls it, now or once it has opened.
    const start = takeThreadJump(threadId);
    if (start !== undefined) void jumpTo(start);
    disposable.addCleanup(
      onThreadJump((id, messageId) => {
        if (id !== threadId) return false;
        // The pinned list hides the messages, so it closes before the jump.
        if (pins?.isOpen() === true) void pins.toggle().then(() => jumpTo(messageId));
        else void jumpTo(messageId);
        return true;
      }),
    );
    paintComposer();

    // Everything the panel shows follows the stores it reads.
    disposable.onStoreChange(
      threadsStore,
      (s) => s.byId.get(threadId),
      () => {
        header.paint();
        starter.paint();
        paintComposer();
      },
    );
    disposable.onStoreChange(threadsStore, (s) => s.followed.has(threadId), header.paint);
    disposable.onStoreChange(
      messagesStore,
      (s) => s.messagesByChannel.get(thread()?.parent_id ?? 0),
      () => starter.paint(),
    );
    disposable.onStoreChange(
      channelsStore,
      (s) => s.channels.get(parentId()),
      () => {
        header.paint();
        paintComposer();
      },
    );
    disposable.onStoreChange(channelsStore, () => isTextChatOpen(parentId()), paintComposer);
    disposable.onStoreChange(uiStore, (s) => s.connectionStatus, paintComposer);
    disposable.onStoreChange(safetyStore, (s) => s.timeout, paintComposer);
    disposable.onStoreChange(newMemberWaitStore, (s) => s?.secondsLeft, paintComposer);
  }

  function destroy(): void {
    reactions.destroy();
    pane.destroy();
    disposable.destroy();
    root?.remove();
    root = null;
  }

  return {
    mount,
    destroy,
    focusComposer: () => pane.input()?.focus(),
  };
}
