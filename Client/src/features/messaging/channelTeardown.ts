/** Steps of tearing down a mounted channel view. */

import type { DraftGif } from "./MessageInput";
import type { ChannelState, ChannelApi } from "../../pages/main-page/channel/channelState";
import { stashDraft } from "./draftStash";

/** A draft with no text, reply or GIF: nothing worth saving. */
export function isBlankDraft(draft: {
  readonly content: string;
  readonly replyTo: unknown;
  readonly gif?: DraftGif;
}): boolean {
  return draft.content === "" && draft.replyTo === null && draft.gif === undefined;
}

/** Destroy the consent UI, the message list and the typing indicator. */
export function dropMountedComponents(st: ChannelState): void {
  st.nsfwConsentUiGen++;
  if (st.nsfwConsentUi !== null) {
    st.nsfwConsentUi.destroy?.();
    st.nsfwConsentUi = null;
  }
  if (st.messageList !== null) {
    st.messageList.destroy?.();
    st.messageList = null;
  }
  if (st.typingIndicator !== null) {
    st.typingIndicator.destroy?.();
    st.typingIndicator = null;
  }
}

/** Save the composer's draft, stash the unsent state, then destroy it. */
export function stashAndDestroyComposer(st: ChannelState, cc: ChannelApi): void {
  if (st.messageInput === null) return;
  cc.saveMountedDraft();
  if (st.currentChannelId !== null) stashDraft(st.currentChannelId, st.messageInput.getDraft());
  st.messageInput.destroy?.();
  st.messageInput = null;
}
