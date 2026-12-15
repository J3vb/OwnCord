/**
 * The popup chat's pieces that hold no state of the popup's own: its frame,
 * its composer's gate, the Esc and click-away tests, and its draft on disk.
 * Loaded with dmPopup.ts.
 */
import { createElement, setOwnedTimeout } from "@lib/dom";
import type { ApiClient } from "@lib/api";
import { loadSavedDraft, saveDraft } from "@lib/prefs/savedDrafts";
import { displayedDialogs, isDisplayed } from "@lib/ui/dialogOpen";
import { blocksStore, dmComposerBlockReason } from "@stores/blocks.store";
import { dmDisplayName, dmStore, type DmChannel } from "@stores/dm.store";
import { getChannelMessages } from "@stores/messages.store";
import { uiStore } from "@stores/ui.store";
import { requestsText } from "../../../i18n/requests";
import { shellText } from "../../../i18n/shell";
import { isBlankDraft } from "../../messaging/channelTeardown";
import type { ComposerDraft, MessageInputComponent } from "../../messaging/MessageInput";
import { canSendLock, restrictionLock } from "../../safety/postingGate";
import { currentUserId } from "../../threads/threadSender";
import type { DmPopupHeader } from "./dmPopupHeader";

/** How long a typed draft waits before it is saved to disk, as in the main chat. */
const DRAFT_SAVE_MS = 750;

/** Layers the popup's chat opens outside itself; a click in them is not a click away. */
export const POPUP_LAYERS = '.context-menu, .modal-overlay, [aria-modal="true"]';

/** A menu or dialog on screen takes Esc first; a mounted but hidden one does not. */
export function layerOnScreen(): boolean {
  const menus = Array.from(document.querySelectorAll<HTMLElement>(".context-menu"));
  return displayedDialogs().length > 0 || menus.some(isDisplayed);
}

export function liveDm(channelId: number): DmChannel | undefined {
  return dmStore.getState().channels.find((c) => c.channelId === channelId);
}

/** A stashed or saved reply whose target was deleted meanwhile is dropped. */
function withLiveReply(channelId: number, draft: ComposerDraft): ComposerDraft {
  const target = draft.replyTo;
  if (target === null) return draft;
  const live = getChannelMessages(channelId).some((m) => m.id === target.messageId && !m.deleted);
  return live ? draft : { ...draft, replyTo: null };
}

/** Why the popup's composer takes nothing now: the socket, the posting gate, a block. */
export function popupComposerReason(channelId: number): string | null {
  const status = uiStore.getState().connectionStatus;
  if (status === "reconnecting") return shellText("channel.reconnecting");
  if (status === "disconnected") return shellText("channel.notConnected");
  // The main chat's order: a restriction, then a block, then the channel's own can_send.
  const held = restrictionLock(channelId);
  if (held !== null) return held;
  const dm = liveDm(channelId);
  const blocked =
    dm === undefined || dm.isGroup
      ? null
      : dmComposerBlockReason(blocksStore.getState(), dm.recipient.id);
  return blocked ?? canSendLock(channelId);
}

export interface ChatSlots {
  readonly root: HTMLElement;
  readonly messages: HTMLElement;
  readonly typing: HTMLElement;
  readonly input: HTMLElement;
}

export function buildSlots(dm: DmChannel, header: DmPopupHeader): ChatSlots {
  const root = createElement("section", {
    class: "deck-dm-popup",
    role: "dialog",
    "aria-label": requestsText("dm.popupLabel", { name: dmDisplayName(dm) }),
    "data-testid": "deck-dm-popup",
    "data-channel-id": String(dm.channelId),
  });
  const messages = createElement("div", {
    class: "deck-dm-popup-messages",
    "data-testid": "deck-dm-popup-messages",
  });
  const typing = createElement("div", { class: "deck-dm-popup-typing" });
  const input = createElement("div", { class: "deck-dm-popup-input" });
  root.append(header.element, messages, typing, input);
  return { root, messages, typing, input };
}

export interface PopupDrafts {
  /** Save the composer's draft to disk now (a blank one clears the saved entry). */
  persist(channelId: number, composer: MessageInputComponent): void;
  /** Save it once typing pauses; a blank draft at once. Returns the cancel. */
  schedule(channelId: number, composer: MessageInputComponent, signal: AbortSignal): () => void;
  /** Fill a new composer: the stashed draft `stashed`, else the one saved on disk. */
  restore(
    channelId: number,
    composer: MessageInputComponent,
    stashed: ComposerDraft | undefined,
  ): void;
}

/** The popup's drafts on disk, under the server and the user, as the main chat keeps them. */
export function createPopupDrafts(api: Pick<ApiClient, "getConfig">): PopupDrafts {
  const owner = (): { host: string; userId: number } | null => {
    const host = api.getConfig().host ?? "";
    const userId = currentUserId();
    return host === "" || !(userId > 0) ? null : { host, userId };
  };

  function persist(channelId: number, composer: MessageInputComponent): void {
    const who = owner();
    if (who !== null) saveDraft(who.host, who.userId, channelId, composer.peekDraft());
  }

  return {
    persist,
    schedule: (channelId, composer, signal) => {
      if (isBlankDraft(composer.peekDraft())) {
        persist(channelId, composer);
        return () => {};
      }
      return setOwnedTimeout(signal, () => persist(channelId, composer), DRAFT_SAVE_MS);
    },
    restore: (channelId, composer, stashed) => {
      if (stashed !== undefined) {
        composer.restoreDraft(withLiveReply(channelId, stashed));
        return;
      }
      const who = owner();
      const saved = who === null ? null : loadSavedDraft(who.host, who.userId, channelId);
      if (saved !== null) {
        composer.restoreDraft(withLiveReply(channelId, { ...saved, attachments: [] }));
      }
    },
  };
}
