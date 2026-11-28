/**
 * Small pieces of a forum post row, kept out of ForumView.ts: who wrote a
 * post, its preview line, the parts today's rows and the Deck board both draw
 * (title with tags, preview, avatar, reply text), and putting a list's rows in
 * order in place.
 */

import { createElement } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { avatarInitial, resolveDisplayName } from "@lib/ui/avatar";
import { previewMentionsToNames } from "@lib/text/mentionNames";
import type { ThreadInfo } from "@lib/types";
import { membersStore } from "@stores/members.store";
import { forumsText } from "../../i18n/forums";
import type { ForumViewContext } from "../navigation/destinations";

export function authorOf(post: ThreadInfo) {
  const id = post.owner_id ?? post.post?.first_message?.author_id ?? null;
  return id === null ? undefined : membersStore.getState().members.get(id);
}

export function authorName(post: ThreadInfo): string {
  const member = authorOf(post);
  return member === undefined ? forumsText("post.unknownAuthor") : resolveDisplayName(member);
}

export function previewOf(post: ThreadInfo): { text: string; muted: boolean } {
  const first = post.post?.first_message ?? null;
  if (first === null || first.deleted) return { text: forumsText("post.deleted"), muted: true };
  if (first.preview !== "") return { text: previewMentionsToNames(first.preview), muted: false };
  return first.has_attachments
    ? { text: forumsText("post.attachment"), muted: true }
    : { text: "", muted: true };
}

/** The title, a lock on a locked post, and the post's tags. */
export function postHead(post: ThreadInfo, labels: readonly string[]): HTMLElement {
  const head = createElement("span", { class: "forum-post-head" });
  head.appendChild(createElement("span", { class: "forum-post-title" }, post.name));
  if (post.locked) head.appendChild(createIcon("lock", 12));
  if (labels.length > 0) {
    const tags = createElement("span", { class: "forum-tags" });
    for (const label of labels)
      tags.appendChild(createElement("span", { class: "forum-tag" }, label));
    head.appendChild(tags);
  }
  return head;
}

/** The preview line under the title. */
export function previewLine(post: ThreadInfo): HTMLElement {
  const preview = previewOf(post);
  return createElement(
    "span",
    { class: `forum-post-preview${preview.muted ? " muted" : ""}` },
    preview.text,
  );
}

/** The author's avatar, or their initial when the UI layer gives no builder. */
export function postAvatar(
  ctx: ForumViewContext,
  post: ThreadInfo,
  author: string,
  className: string,
): HTMLElement {
  const subject = authorOf(post) ?? { username: author };
  return (
    ctx.avatar?.(subject, className) ??
    createElement("span", { class: className }, avatarInitial(subject))
  );
}

/** "3 replies", or "No replies yet". */
export function replyText(replies: number): string {
  return replies === 0
    ? forumsText("post.noReplies")
    : forumsText("post.replies", { count: replies });
}

/** Put `els` in `ul` in order, moving only what is out of place. */
export function syncChildren(ul: HTMLElement, els: readonly HTMLElement[]): void {
  els.forEach((el, i) => {
    if (ul.children[i] !== el) ul.insertBefore(el, ul.children[i] ?? null);
  });
  while (ul.children.length > els.length) ul.lastElementChild?.remove();
}
