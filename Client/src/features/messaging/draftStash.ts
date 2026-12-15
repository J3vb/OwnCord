/**
 * The unsent composer state of each channel, kept while its composer is not
 * mounted: switching away and back keeps the text, the reply target, the
 * staged upload ids and any upload still in flight (it keeps running in the
 * draft until restored). Module scope, not one controller's, so every surface
 * that mounts a composer for a channel hands its draft to the next one.
 * Entries are dropped once a composer takes them, and all of them (with their
 * running uploads) at the end of the session.
 */
import { registerSessionReset } from "@lib/net/sessionRegistry";
import type { ComposerDraft, ReplyTarget, SentAttachment } from "./MessageInput";

const draftByChannel = new Map<number, ComposerDraft>();

/** Empty drafts are not stored, so leaving a channel with nothing typed
 *  leaves no entry behind. */
export function hasDraftContent(draft: ComposerDraft): boolean {
  return (
    draft.content !== "" ||
    draft.replyTo !== null ||
    draft.gif !== undefined ||
    draft.attachments.length > 0 ||
    (draft.uploads?.length ?? 0) > 0
  );
}

/** Keep a channel's draft until a composer takes it; an empty one drops the entry. */
export function stashDraft(channelId: number, draft: ComposerDraft): void {
  if (hasDraftContent(draft)) draftByChannel.set(channelId, draft);
  else draftByChannel.delete(channelId);
}

/** The channel's stashed draft, removed from the stash; undefined when none is held. */
export function takeDraft(channelId: number): ComposerDraft | undefined {
  const draft = draftByChannel.get(channelId);
  draftByChannel.delete(channelId);
  return draft;
}

/** Files a send did not carry go back into the stashed draft of the channel
 *  they were sent to, with `reply` when that draft has no reply of its own. */
export function stashUnsentFiles(
  channelId: number,
  files: readonly SentAttachment[],
  reply: ReplyTarget | null,
): void {
  const stashed = draftByChannel.get(channelId);
  draftByChannel.set(channelId, {
    ...stashed,
    content: stashed?.content ?? "",
    replyTo: stashed?.replyTo ?? reply,
    attachments: [
      ...(stashed?.attachments ?? []),
      ...files.map((f) => ({ ...f, uploadedAt: 0, unsent: true })),
    ],
  });
}

/** Drop every stashed draft, stopping the uploads they still carry. */
export function clearDraftStash(): void {
  for (const draft of draftByChannel.values()) {
    for (const upload of draft.uploads ?? []) upload.owner.destroy();
  }
  draftByChannel.clear();
}

void registerSessionReset("messaging:draftStash", clearDraftStash); // app-lifetime
