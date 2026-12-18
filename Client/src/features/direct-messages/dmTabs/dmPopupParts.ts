/**
 * The popup chat's pieces that hold no state of the popup's own: its frame,
 * its composer's gate, the Esc and click-away tests, and its draft on disk.
 * Loaded with dmPopup.ts.
 */
import { createElement, setOwnedTimeout } from "@lib/dom";
import type { ApiClient } from "@lib/api";
import { loadSavedDraft, saveDraft } from "@lib/prefs/savedDrafts";
import { EDGE, GAP, placePopover } from "@lib/ui/deckPlacement";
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
import { FLOOR, POPUP_DEFAULT, type PopupBounds, type PopupSize } from "./popupSize";

/** The popup's default width, as deck.css draws it; its right edge is where it stays anchored. */
const POPUP_WIDTH = POPUP_DEFAULT.width;

/** A custom property as `el` inherits it, in px; 0 when unset. */
function inheritedPx(el: Element, name: string): number {
  const v = parseFloat(getComputedStyle(el).getPropertyValue(name));
  return Number.isFinite(v) ? v : 0;
}

/**
 * The bottom of the Deck's top bar and its frame, as deck.css's --deck-above-header.
 * The Deck frame measures its bars onto the page root, not <html>, so read them
 * through `base` (the status bar), which inherits them.
 */
function topBarBottom(base: Element): number {
  const measured = inheritedPx(base, "--deck-top-measured");
  return measured === 0 ? 0 : measured + inheritedPx(base, "--deck-gap") + 1;
}

function spotOf(anchor: Element, base: Element): ReturnType<typeof placePopover> {
  return placePopover(
    anchor.getBoundingClientRect(),
    POPUP_WIDTH,
    { width: window.innerWidth, height: window.innerHeight },
    base.getBoundingClientRect().top,
  );
}

/**
 * The largest the popup gets. The right edge is fixed (the default box's), so
 * the width stops at the left margin; the height at the top bar's bottom, less
 * the margin, above the status bar (`base`).
 */
export function popupBounds(anchor: Element, base: Element): PopupBounds {
  const room = base.getBoundingClientRect().top - GAP - EDGE - topBarBottom(base);
  const rightEdge = spotOf(anchor, base).left + POPUP_WIDTH;
  return { maxWidth: rightEdge - EDGE, maxHeight: Math.max(0, room) };
}

/** Draw the popup at `size` above `base`, its default box centred on `anchor`, right edge fixed. */
export function placeChat(el: HTMLElement, anchor: Element, base: Element, size: PopupSize): void {
  const spot = spotOf(anchor, base);
  el.style.width = `${size.width}px`;
  el.style.height = `${size.height}px`;
  el.style.left = `${spot.left + POPUP_WIDTH - size.width}px`;
  el.style.bottom = `${spot.bottom}px`;
  el.style.maxHeight = `${Math.max(FLOOR, popupBounds(anchor, base).maxHeight)}px`;
}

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
  /** Under the header: the call strip, when a call is to show. */
  readonly call: HTMLElement;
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
  const call = createElement("div", { class: "deck-dm-popup-call-slot" });
  const messages = createElement("div", {
    class: "deck-dm-popup-messages",
    "data-testid": "deck-dm-popup-messages",
  });
  const typing = createElement("div", { class: "deck-dm-popup-typing" });
  const input = createElement("div", { class: "deck-dm-popup-input" });
  root.append(header.element, call, messages, typing, input);
  return { root, call, messages, typing, input };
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
