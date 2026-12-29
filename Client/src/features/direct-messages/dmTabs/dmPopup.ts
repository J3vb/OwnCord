/**
 * The Command Deck's popup chat: a small chat window above a
 * chat tab, holding one DM's messages and a composer beside the main chat.
 * One popup at a time; opening another tab's chat swaps it.
 *
 * Expanded, the popup is a read surface (`stores/popupSurface`): its list
 * marks read what it shows, and the DM counts no unread and raises no alert,
 * as the active channel does. Minimised (−, Esc, a click on the page), its
 * list is destroyed so nothing more is seen, and the composer stays mounted
 * but hidden, so the draft, the reply and any running upload survive. Closed
 * (×, or its tab closed), the draft goes to the draft stash and the saved
 * drafts, as a channel switch leaves it.
 *
 * The popup never sends `channel_focus`: the server keeps the main chat's
 * focus, and every DM frame reaches the participants anyway. Its DM never
 * has two lists: the popup does not mount one for the main chat's DM, and a
 * main list that opens the popup's DM displaces it (`listSurfaces`), which
 * minimises the popup. A composer that mounts for the DM elsewhere takes the
 * popup's draft (`holdDraft`).
 *
 * Loaded on the first tab click (directDock), so none of this is in the
 * startup chunk.
 */
import { Disposable } from "@lib/disposable";
import { setOwnedTimeout } from "@lib/dom";
import { isImeCommit } from "@lib/text/ime";
import type { MountableComponent } from "@lib/text/safeRender";
import { RateLimiter } from "@lib/net/rateLimiter";
import { blocksStore } from "@stores/blocks.store";
import { channelsStore, clearUnread, noteChannelOpened } from "@stores/channels.store";
import {
  addDmToChannelsStore,
  clearDmUnread,
  dmDisplayName,
  dmStore,
  type DmChannel,
} from "@stores/dm.store";
import { messagesStore } from "@stores/messages.store";
import { setPopupSurface } from "@stores/popupSurface";
import { leaveChannel } from "@stores/readState";
import { uiStore } from "@stores/ui.store";
import { composerPlaceholder } from "../../messaging/composerPlaceholder";
import { createConversationPane, type ConversationPane } from "../../messaging/conversationPane";
import { holdDraft, stashDraft, takeDraft } from "../../messaging/draftStash";
import type { MessageController } from "../../messaging/MessageController";
import { createReactionController } from "../../messaging/ReactionController";
import { createTypingIndicator } from "../../messaging/TypingIndicator";
import { safetyStore } from "../../safety/store";
import { newMemberWaitStore } from "../../safety/newMemberWait";
import { currentUserId } from "../../threads/threadSender";
import { createThreadJump } from "../../threads/threadJump";
import { createPopupCall, type PopupCall } from "./dmPopupCall";
import type { DmPopupDeps } from "./dmPopupDeps";
import { createDmPopupHeader, type DmPopupHeader } from "./dmPopupHeader";
import { createPopupResize, type PopupResize } from "./dmPopupResize";
import {
  buildSlots,
  createPopupDrafts,
  layerOnScreen,
  liveDm,
  placeChat,
  popupBounds,
  popupComposerReason,
  POPUP_LAYERS,
  type ChatSlots,
} from "./dmPopupParts";
import { closeTab, openTabIds, subscribeOpenTabs } from "./openTabs";

export interface DmPopupInput {
  readonly deps: DmPopupDeps;
  /** Where the popup element goes (the dock). */
  readonly host: HTMLElement;
  /** Ends the popup with the dock. */
  readonly owner: Disposable;
  /** The tab the popup sits above; null puts it above the host. */
  readonly anchor: (channelId: number) => Element | null;
  /** The status bar, whose top the popup sits above; its parent is the page a click away lands on. */
  readonly base: () => Element | null;
  /** The tab row: a click there is a tab's, not a click away. */
  readonly tabs: () => Element | null;
  /** Show the DM in the main chat (the Direct panel's pick). */
  readonly onOpenInMain: (dm: DmChannel) => void;
  /** Start a 1:1 call; absent, the header has no Call button. */
  readonly onCall: ((channelId: number) => void) | undefined;
}

export interface DmPopup {
  readonly follow: () => void; // Its tab moved: stand above it again.
  /** Expand `dm`'s chat, swapping out another one. Refused (false) for the main chat's DM. */
  open(dm: DmChannel): boolean;
  /** Minimise; `restoreFocus` puts the focus on the chat's tab. */
  minimise(restoreFocus?: boolean): void;
  /** The DM the popup holds, expanded or minimised; null when none. */
  readonly heldId: () => number | null;
  readonly isExpanded: () => boolean;
  /**
   * Close the chat and end the popup. Its draft is stashed for the next composer,
   * or with `stash` false (the session is ending) only saved to disk.
   */
  destroy(stash?: boolean): void;
}

/** What a closed chat's draft becomes: stashed (and saved), only saved, or dropped. */
type CloseMode = "stash" | "save" | "drop";

/** One DM's chat in the popup, from its open to its close. */
interface Chat {
  readonly id: number;
  /** The chat's lifetime: its sends, loads and subscriptions. */
  readonly scope: Disposable;
  readonly pane: ConversationPane;
  readonly header: DmPopupHeader;
  readonly resize: PopupResize;
  readonly slots: ChatSlots;
  readonly typing: MountableComponent;
  /** The call strip under the header, once the page's call code has loaded. */
  readonly call: PopupCall;
  /** Scrolls the list to a message, loading the window around it when it is not loaded. */
  readonly jump: (messageId: number) => Promise<void>;
  /** The mounted composer's lifetime; null while no composer is mounted. */
  composer: Disposable | null;
  releaseHold: (() => void) | null;
  /** Document listeners and watches while expanded; null while minimised. */
  expanded: Disposable | null;
  /** History loads of this chat still running. */
  loads: number;
  cancelSave: () => void;
}

export function createDmPopup(input: DmPopupInput): DmPopup {
  const { deps } = input;
  const owner = new Disposable();
  // The dock's owner ends with the page: a stash written now would outlive the session.
  // Tied to this popup's own lifetime too, so a replaced popup leaves nothing on the dock's owner.
  input.owner.signal.addEventListener("abort", () => destroy(false), {
    once: true,
    signal: owner.signal,
  });
  let chat: Chat | null = null;

  const drafts = createPopupDrafts(deps.api);

  /** Destroy the composer: "stash" saves its draft and stashes it first, "save" only saves it. */
  function dropComposer(c: Chat, mode: CloseMode): void {
    const composer = c.pane.input();
    if (mode !== "drop" && composer !== null) drafts.persist(c.id, composer);
    c.cancelSave();
    if (mode === "stash" && composer !== null) stashDraft(c.id, composer.getDraft());
    c.releaseHold?.();
    c.releaseHold = null;
    c.pane.destroy();
    c.composer?.destroy();
    c.composer = null;
  }

  function paint(c: Chat): void {
    const dm = liveDm(c.id);
    if (dm !== undefined) c.header.paint(dm);
    c.pane.input()?.setDisabled(popupComposerReason(c.id));
  }

  // ── List and composer ─────────────────────────────────────────────────────

  function mountComposer(c: Chat, dm: DmChannel): void {
    const composerOwner = new Disposable();
    c.composer = composerOwner;
    c.pane.mount({
      messagesSlot: c.slots.messages,
      inputSlot: c.slots.input,
      owner: composerOwner,
      channelName: dmDisplayName(dm),
      channelType: "dm",
      placeholder: composerPlaceholder(dm.isGroup ? "group" : "dm", dmDisplayName(dm)),
      dropZone: ".deck-dm-popup",
      onJumpToMessage: (messageId) => void c.jump(messageId),
      onDisplaced: () => displaced(c),
      onDraftChange: () => {
        const composer = c.pane.input();
        if (composer === null || c.composer === null) return;
        c.cancelSave();
        c.cancelSave = drafts.schedule(c.id, composer, c.composer.signal);
      },
    });
    const composer = c.pane.input();
    if (composer !== null) drafts.restore(c.id, composer, takeDraft(c.id));
    // A composer that mounts for this DM elsewhere takes the draft from this one.
    c.releaseHold = holdDraft(c.id, () => {
      c.releaseHold = null;
      collapse(c, true);
      dropComposer(c, "stash");
    });
  }

  /** The history load the pane and the ready watch run, counted while it runs. */
  function trackedLoads(c: () => Chat | null): MessageController {
    return {
      ...deps.msgCtrl,
      loadMessages: async (channelId, signal) => {
        const held = c();
        if (held !== null) held.loads += 1;
        try {
          await deps.msgCtrl.loadMessages(channelId, signal);
        } finally {
          if (held !== null) held.loads -= 1;
        }
      },
    };
  }

  /** While expanded, a full `ready` that drops the DM's loaded window reloads its tail once. */
  function watchLoaded(c: Chat, scope: Disposable, msgCtrl: MessageController): void {
    scope.onStoreChange(
      messagesStore,
      (s) => s.loadedChannels.has(c.id),
      (loaded) => {
        if (loaded || c.loads > 0 || scope.signal.aborted) return;
        void msgCtrl.loadMessages(c.id, c.scope.signal);
      },
    );
  }

  // ── Expand and minimise ───────────────────────────────────────────────────

  /** Bottom-right anchored: the default box's right edge and the bar's top stay put, the rest grows. */
  function place(c: Chat): void {
    const anchor = input.anchor(c.id) ?? input.host;
    const base = input.base() ?? anchor;
    placeChat(c.slots.root, anchor, base, c.resize.apply());
  }

  function onPointerDown(c: Chat, e: Event): void {
    const target = e.target;
    if (!(target instanceof Element) || c.slots.root.contains(target)) return;
    if (input.tabs()?.contains(target) === true || target.closest(POPUP_LAYERS) !== null) return;
    // Only a click on the page: a picker, a viewer or a toast outside it is not one.
    const page = input.base()?.parentElement ?? null;
    if (page?.contains(target) === true) minimise(false);
  }

  function listen(c: Chat, scope: Disposable): void {
    const { signal } = scope;
    document.addEventListener("pointerdown", (e) => onPointerDown(c, e), {
      signal,
      capture: true,
    });
    window.addEventListener("resize", () => place(c), { signal });
    // The main chat opening this DM takes it over.
    scope.onStoreChange(
      channelsStore,
      (s) => s.activeChannelId,
      (active) => {
        if (active === c.id) minimise(false);
      },
    );
  }

  function expand(c: Chat, dm: DmChannel): void {
    if (c.expanded !== null) return;
    const scope = new Disposable();
    c.expanded = scope;
    addDmToChannelsStore(dm);
    // The NEW divider's snapshot, then the visit clears the badges, as a main-chat open does.
    noteChannelOpened(c.id, dm.unreadCount, dm.lastReadMessageId);
    setPopupSurface(c.id);
    clearDmUnread(c.id);
    clearUnread(c.id);
    if (c.composer === null) mountComposer(c, dm);
    else c.pane.remountList();
    c.slots.root.hidden = false;
    c.call.show(c.id);
    c.resize.reload();
    place(c);
    paint(c);
    listen(c, scope);
    watchLoaded(c, scope, loader);
    c.pane.input()?.focus();
  }

  /** Back to the tab: nothing on screen any more, so the list goes. */
  function collapse(c: Chat, leave: boolean): void {
    if (c.expanded === null) return;
    c.call.show(null);
    c.resize.cancelDrag();
    c.expanded.destroy();
    c.expanded = null;
    setPopupSurface(null);
    c.pane.unmountList();
    // What the list saw is sent; the main chat owns the seen state of its own DM.
    if (leave && channelsStore.getState().activeChannelId !== c.id) leaveChannel(c.id);
    c.slots.root.hidden = true;
  }

  /** The main chat's list took this DM: it already wrote this list's state off. */
  function displaced(c: Chat): void {
    if (c.expanded === null) return;
    c.pane.unmountList();
    collapse(c, false);
  }

  function minimise(restoreFocus = false): void {
    const c = chat;
    if (c === null) return;
    const hadFocus = c.slots.root.contains(document.activeElement);
    collapse(c, true);
    if (restoreFocus || hadFocus) {
      input.anchor(c.id)?.querySelector<HTMLElement>("[data-testid=deck-dm-tab]")?.focus();
    }
  }

  // ── Open and close ────────────────────────────────────────────────────────

  function onKeyDown(e: KeyboardEvent): void {
    if (e.key !== "Escape" || e.defaultPrevented || isImeCommit(e) || layerOnScreen()) return;
    // The page's own Escape marks the main chat read; this one is the popup's.
    e.preventDefault();
    e.stopPropagation();
    minimise(true);
  }

  function watchChat(c: Chat): void {
    const { scope } = c;
    c.slots.root.addEventListener("keydown", onKeyDown, { signal: scope.signal });
    scope.addCleanup(
      subscribeOpenTabs(() => {
        if (!openTabIds().includes(c.id)) close(liveDm(c.id) === undefined ? "drop" : "stash");
        // A tab added or closed moves this one: follow it once the row has redrawn.
        else if (c.expanded !== null) setOwnedTimeout(c.expanded.signal, () => place(c), 0);
      }),
    );
    scope.onStoreChange(
      dmStore,
      (s) => s.channels.find((dm) => dm.channelId === c.id),
      (dm) => {
        // A DM that leaves the list (left here or on another device) closes its chat.
        if (dm === undefined) close("drop");
        else paint(c);
      },
    );
    scope.onStoreChange(
      uiStore,
      (s) => s.connectionStatus,
      () => paint(c),
    );
    scope.onStoreChange(
      blocksStore,
      (s) => s,
      () => paint(c),
    );
    // A timeout or a new-member wait starting, ticking or ending changes the composer's lock.
    scope.onStoreChange(
      safetyStore,
      (s) => s.timeout,
      () => paint(c),
    );
    scope.onStoreChange(
      newMemberWaitStore,
      (s) => s?.secondsLeft,
      () => paint(c),
    );
    scope.onStoreChange(
      channelsStore,
      (s) => s.channels.get(c.id),
      () => paint(c),
    );
  }

  /** Every chat's history load runs through here, so the ready watch knows one is running. */
  const loader = trackedLoads(() => chat);

  function createChat(dm: DmChannel): Chat {
    const scope = new Disposable();
    const reactions = createReactionController({
      ws: deps.ws,
      reactionsLimiter: new RateLimiter(5, 1_000),
      getChannelId: () => dm.channelId,
      showError: (msg) => deps.showToast(msg, "error"),
    });
    scope.addCleanup(() => reactions.destroy());
    const pane = createConversationPane({
      ws: deps.ws,
      api: deps.api,
      msgCtrl: loader,
      channelId: dm.channelId,
      signal: scope.signal,
      reactions,
      showToast: deps.showToast,
      deleteTestId: "deck-dm-popup-delete",
      typingLimiter: deps.typingLimiter,
    });
    const header = createDmPopupHeader(
      {
        onCall: input.onCall === undefined ? undefined : () => input.onCall?.(dm.channelId),
        onOpenInMain: () => openInMain(),
        onMinimise: () => minimise(true),
        onClose: () => {
          // The chat first, so its draft is stashed now; the tab's close then finds none.
          close("stash");
          closeTab(dm.channelId);
        },
      },
      scope.signal,
    );
    const slots = buildSlots(dm, header);
    const resize = createPopupResize(
      {
        bounds: () => {
          const anchor = input.anchor(dm.channelId) ?? input.host;
          return popupBounds(anchor, input.base() ?? anchor);
        },
        redraw: () => {
          if (chat?.scope === scope && chat.expanded !== null) place(chat);
        },
      },
      scope,
    );
    slots.root.prepend(resize.edge, resize.grip);
    const typing = createTypingIndicator({
      channelId: dm.channelId,
      currentUserId: currentUserId(),
    });
    typing.mount(slots.typing);
    const c: Chat = {
      id: dm.channelId,
      scope,
      pane,
      header,
      resize,
      slots,
      typing,
      call: createPopupCall(deps.calls, slots.call, scope.signal, () =>
        c.expanded === null ? null : c.id,
      ),
      jump: createThreadJump({
        api: deps.api,
        threadId: dm.channelId,
        signal: scope.signal,
        getList: pane.list,
        showToast: deps.showToast,
      }),
      composer: null,
      releaseHold: null,
      expanded: null,
      loads: 0,
      cancelSave: () => {},
    };
    slots.root.hidden = true;
    input.host.appendChild(slots.root);
    watchChat(c);
    return c;
  }

  /** End the chat; `mode` says what becomes of its draft ("drop": its DM is gone). */
  function close(mode: CloseMode): void {
    const c = chat;
    if (c === null) return;
    chat = null;
    collapse(c, true);
    c.call.end();
    dropComposer(c, mode);
    // A stashed draft for a DM that is gone would only hold its uploads.
    if (mode === "drop") takeDraft(c.id)?.uploads?.forEach((u) => u.owner.destroy());
    c.typing.destroy?.();
    c.scope.destroy();
    c.slots.root.remove();
  }

  /** "Open in main chat": the main list displaces this one and its composer takes the draft. */
  function openInMain(): void {
    const dm = chat === null ? undefined : liveDm(chat.id);
    if (dm !== undefined) input.onOpenInMain(dm);
  }

  function open(dm: DmChannel): boolean {
    if (owner.signal.aborted) return false;
    // A list claim the main chat holds is refused without a word: never mount one beside it.
    if (channelsStore.getState().activeChannelId === dm.channelId) {
      minimise(false);
      return false;
    }
    if (chat !== null && chat.id !== dm.channelId) close("stash");
    chat ??= createChat(dm);
    expand(chat, dm);
    return true;
  }

  function destroy(stash = true): void {
    if (owner.signal.aborted) return;
    close(stash ? "stash" : "save");
    owner.destroy();
  }

  return {
    open,
    minimise,
    follow: () => void (chat?.expanded != null && place(chat)),
    heldId: () => chat?.id ?? null,
    isExpanded: () => chat?.expanded != null,
    destroy,
  };
}
