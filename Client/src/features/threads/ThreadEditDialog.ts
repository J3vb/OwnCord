/**
 * The thread settings dialog: how long the thread may sit idle before it is
 * archived and, on a forum post, its tags. Saving sends one `thread_update`
 * with only what changed; the new state reaches everyone as `thread_changed`.
 * Opened from the thread header for whoever may manage the thread. Loaded on
 * first use, never at startup.
 */

import { createElement } from "@lib/dom";
import { Disposable } from "@lib/disposable";
import type { WsClient } from "@lib/ws";
import { WsErrorCode } from "@lib/protocolTypes";
import { claimRequest, releaseRequest } from "@lib/net/requestClaims";
import type { ForumTag, ThreadAutoArchiveMinutes, ThreadInfo } from "@lib/types";
import { buildTagSection } from "../forums/postTagPicker";
import {
  AUTO_ARCHIVE_CHOICES,
  isConnected,
  periodLabel,
  threadEditChanges,
} from "./threadCommands";
import { createRequestModal, showDialogError, waitForReply } from "@lib/ui/requestDialog";
import { threadsText } from "../../i18n/threads";

/** How long to wait for the server's answer before saying so. */
const SAVE_TIMEOUT_MS = 20_000;

/** The dialog's refusal line for a server error code. */
function editErrorText(code: string): string {
  switch (code) {
    case WsErrorCode.THREAD_LOCKED:
      return threadsText("edit.error.locked");
    case WsErrorCode.NOT_FOUND:
      return threadsText("edit.error.gone");
    case WsErrorCode.FORBIDDEN:
      return threadsText("edit.error.FORBIDDEN");
    case WsErrorCode.BAD_REQUEST:
      return threadsText("edit.error.BAD_REQUEST");
    case "UNCONFIRMED":
      return threadsText("edit.error.UNCONFIRMED");
    case "OFFLINE":
      return threadsText("toast.notConnected");
    default:
      return threadsText("edit.error.other");
  }
}

export interface ThreadEditDialogOptions {
  readonly ws: WsClient;
  readonly thread: ThreadInfo;
  /** The parent forum's tags; empty for a thread in a text channel. */
  readonly forumTags: readonly ForumTag[];
  /** Whether the forum asks for at least one tag on every post. */
  readonly requireTag: boolean;
  readonly signal: AbortSignal;
  readonly showToast: (msg: string, type: "success" | "error" | "info") => void;
  readonly fallbackFocus?: () => HTMLElement | null;
}

export function openThreadEditDialog(options: ThreadEditDialogOptions): void {
  const { ws, thread, forumTags, requireTag, signal, showToast } = options;
  const owner = new Disposable();
  const isPost = thread.post !== undefined && forumTags.length > 0;

  const titleId = `thread-edit-title-${thread.id}`;
  const content = createElement("div");
  const header = createElement("div", { class: "modal-header" });
  header.appendChild(createElement("h3", { id: titleId }, threadsText("edit.title")));
  const form = createElement("form", { class: "modal-body create-thread-form" });

  const periodId = `thread-edit-period-${thread.id}`;
  const periodField = createElement("label", { for: periodId }, threadsText("create.periodLabel"));
  const periodSelect = createElement("select", {
    id: periodId,
    "data-testid": "thread-edit-period",
  });
  for (const minutes of AUTO_ARCHIVE_CHOICES) {
    const option = createElement("option", { value: String(minutes) }, periodLabel(minutes));
    option.selected = minutes === thread.auto_archive_minutes;
    periodSelect.appendChild(option);
  }
  form.append(periodField, periodSelect);

  // A tag an admin removed from the forum may still be listed on the post; the server refuses it,
  // so the dialog starts from, and compares against, the tags the forum still has.
  const current = new Set(forumTags.map((tag) => tag.id));
  const held = (thread.post?.tag_ids ?? []).filter((id) => current.has(id));
  const base: ThreadInfo =
    thread.post === undefined ? thread : { ...thread, post: { ...thread.post, tag_ids: held } };
  const picked = new Set<number>(held);
  const errorEl = createElement("p", {
    class: "create-thread-error",
    role: "alert",
    "data-testid": "thread-edit-error",
  });
  errorEl.hidden = true;

  const footer = createElement("div", { class: "modal-footer" });
  const cancel = createElement(
    "button",
    { class: "btn-modal-cancel", type: "button", "data-testid": "thread-edit-cancel" },
    threadsText("create.cancel"),
  );
  const save = createElement(
    "button",
    { class: "btn-modal-save", type: "submit", "data-testid": "thread-edit-save" },
    threadsText("rename.save"),
  );
  footer.append(cancel, save);

  /** A required forum tag cannot be cleared: Save waits for a pick. A post left with no current
   *  tag can still change its idle period. */
  const paintSave = (): void => {
    save.disabled = isPost && requireTag && picked.size === 0 && held.length > 0;
  };
  if (isPost) {
    const section = buildTagSection({
      tags: forumTags,
      requireTag,
      channelId: thread.parent_id,
      picked,
      onPick: paintSave,
      signal: owner.signal,
    });
    form.appendChild(section.group);
  }
  form.appendChild(errorEl);
  paintSave();

  content.append(header, form, footer);
  // The Save button sits in the footer, outside the form element.
  form.id = `thread-edit-form-${thread.id}`;
  save.setAttribute("form", form.id);

  let requestId: string | null = null;
  let stopWaiting: (() => void) | null = null;

  const modal = createRequestModal({
    content,
    ariaLabelledBy: titleId,
    testId: "thread-edit-dialog",
    signal,
    isBusy: () => requestId !== null,
    onClose: () => owner.destroy(),
    ...(options.fallbackFocus !== undefined && { fallbackFocus: options.fallbackFocus }),
  });
  cancel.addEventListener("click", () => modal.close(), { signal: owner.signal });

  const showError = (text: string): void => showDialogError(errorEl, text);

  function settle(): void {
    stopWaiting?.();
    stopWaiting = null;
    if (requestId !== null) releaseRequest(requestId);
    requestId = null;
    cancel.disabled = false;
    save.textContent = threadsText("rename.save");
    paintSave();
  }

  function fail(code: string): void {
    settle();
    showError(editErrorText(code));
  }

  form.addEventListener(
    "submit",
    (e) => {
      e.preventDefault();
      if (save.disabled || requestId !== null) return;
      errorEl.hidden = true;
      const minutes = Number(periodSelect.value) as ThreadAutoArchiveMinutes;
      const changes = threadEditChanges(base, {
        minutes,
        tagIds: isPost ? [...picked] : null,
      });
      if (changes === null) {
        modal.close();
        return;
      }
      if (!isConnected()) {
        showError(editErrorText("OFFLINE"));
        return;
      }
      const id = ws.send({
        type: "thread_update",
        payload: { thread_id: thread.id, ...changes },
      });
      requestId = id;
      claimRequest(id);
      save.disabled = true;
      cancel.disabled = true;
      save.textContent = threadsText("edit.sending");
      stopWaiting = waitForReply({
        ws,
        signal: owner.signal,
        id,
        timeoutMs: SAVE_TIMEOUT_MS,
        fail,
        extra: [
          ws.on("thread_update_ok", (_payload, replyId) => {
            if (replyId !== id) return;
            settle();
            modal.close();
            showToast(threadsText("edit.saved"), "success");
          }),
        ],
      });
    },
    { signal: owner.signal },
  );
  owner.addCleanup(() => {
    stopWaiting?.();
    if (requestId !== null) releaseRequest(requestId);
  });
  periodSelect.focus();
}
