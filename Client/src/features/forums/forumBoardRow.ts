/**
 * The forum's List layout as a board, in Command Deck on a desktop: one row per
 * post with its unread dot, the post (title, tags, a one-line preview), who
 * started it, replies with "+N new", and last activity, under a row of column
 * labels. The dot and "+N new" come from the follow map, so only followed posts
 * have them. With no stored layout, Deck on a desktop opens forums in List
 * (nothing is written until the user picks). Every other layout, Classic and a
 * phone keep today's rows.
 *
 * A board row is still today's `li.forum-post-item` > `button.forum-post`, with
 * today's reply text for screen readers; the column labels are drawn only.
 */

import { createElement } from "@lib/dom";
import { loadPref } from "@lib/prefs/preferences";
import { isDeckDesktop } from "@lib/ui/deckMode";
import type { ThreadInfo } from "@lib/types";
import { threadsStore } from "@stores/threads.store";
import { forumsText } from "../../i18n/forums";
import type { ForumViewContext } from "../navigation/destinations";
import { FORUM_LAYOUTS, FORUM_LAYOUT_PREF, replyCount, type ForumLayout } from "./forumModel";
import { postAvatar, postHead, previewLine, replyText } from "./postRowParts";

/** On the view root: Deck on a desktop, and the board on top of that. */
const DECK_CLASS = "deck-forum";
const BOARD_CLASS = "forum-board";
const HEAD_CLASS = "forum-board-head";
const COLUMNS = ["board.post", "board.startedBy", "board.replies", "board.last"] as const;

/** The layout the user picked, or null when none (or no known one) is stored. */
export function storedForumLayout(): ForumLayout | null {
  const stored = loadPref<string>(FORUM_LAYOUT_PREF, "");
  return FORUM_LAYOUTS.find((l) => l === stored) ?? null;
}

/** `picked`, or with none the default for the layout now: List in Deck on a
 *  desktop, Cards elsewhere. Read again on every paint, so a resize between
 *  phone and desktop moves the default with it. */
export function chosenForumLayout(picked: ForumLayout | null): ForumLayout {
  return picked ?? (isDeckDesktop() ? "list" : "grid");
}

/** Whether `shown` draws as the board: List, in Deck on a desktop. */
export function isForumBoard(shown: ForumLayout): boolean {
  return shown === "list" && isDeckDesktop();
}

/** A followed post's unread count; null for a post the user does not follow. */
export function followedUnread(postId: number): number | null {
  return threadsStore.getState().followed.get(postId)?.unread ?? null;
}

/** The part of a row's cache key the board adds: empty off the board (the
 *  layout and the Deck flag decide that), else the post's unread count. */
export function boardKey(shown: ForumLayout, postId: number): string {
  return isForumBoard(shown) ? `board:${followedUnread(postId) ?? "-"}` : "";
}

/** Mark `root` for Deck and the board, and put the column labels over the list
 *  while the board shows. True when the board came or went. */
export function paintBoard(root: HTMLElement, shown: ForumLayout): boolean {
  const board = isForumBoard(shown);
  const changed = root.classList.contains(BOARD_CLASS) !== board;
  root.classList.toggle(DECK_CLASS, isDeckDesktop());
  root.classList.toggle(BOARD_CLASS, board);
  const head = root.querySelector(`.${HEAD_CLASS}`);
  if (!board) head?.remove();
  else if (head === null) root.querySelector(".forum-scroller")?.prepend(boardHead());
  return changed;
}

function boardHead(): HTMLElement {
  const head = createElement("div", { class: HEAD_CLASS, "aria-hidden": "true" });
  head.append(
    createElement("span"),
    ...COLUMNS.map((key) => createElement("span", {}, forumsText(key))),
  );
  return head;
}

/** A filled dot with unread messages, a ring when read, nothing when not followed. */
function dotClass(unread: number | null): string {
  if (unread === null) return "forum-board-dot";
  return `forum-board-dot ${unread > 0 ? "unread" : "read"}`;
}

function repliesCell(post: ThreadInfo, unread: number | null): HTMLElement {
  const replies = replyCount(post);
  const cell = createElement("span", { class: "forum-board-replies" });
  cell.append(
    createElement("span", { class: "forum-board-count", "aria-hidden": "true" }, String(replies)),
    createElement("span", { class: "sr-only" }, replyText(replies)),
  );
  if (unread !== null && unread > 0) {
    cell.append(
      createElement(
        "span",
        { class: "forum-board-new" },
        forumsText("board.new", { count: unread }),
      ),
    );
  }
  return cell;
}

/** One post as a board row, inside today's list item. */
export function buildBoardRow(
  ctx: ForumViewContext,
  signal: AbortSignal,
  post: ThreadInfo,
  labels: readonly string[],
  author: string,
  ago: string,
): HTMLLIElement {
  const li = createElement("li", { class: "forum-post-item" });
  const btn = createElement("button", {
    type: "button",
    class: `forum-post forum-board-row${post.archived ? " archived" : ""}`,
    "data-post-id": String(post.id),
    "data-testid": `forum-post-${post.id}`,
  });
  const unread = followedUnread(post.id);
  const main = createElement("span", { class: "forum-board-post" });
  main.append(postHead(post, labels), previewLine(post));
  const by = createElement("span", { class: "forum-board-by" });
  by.append(
    postAvatar(ctx, post, author, "forum-board-avatar"),
    createElement("span", { class: "forum-board-name" }, author),
  );
  btn.append(
    createElement("span", { class: dotClass(unread), "aria-hidden": "true" }),
    main,
    by,
    repliesCell(post, unread),
    createElement("span", { class: "forum-board-last" }, ago),
  );
  btn.addEventListener("click", () => ctx.openPost(post.id), { signal });
  li.appendChild(btn);
  return li;
}
