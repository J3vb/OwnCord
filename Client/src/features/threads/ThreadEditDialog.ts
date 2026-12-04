/**
 * The thread settings dialog: how long the thread may sit idle before it is
 * archived and, on a forum post, its tags. Saving sends one `thread_update`
 * with only what changed; the new state reaches everyone as `thread_changed`.
 * Opened from the thread header for whoever may manage the thread. Loaded on
 * first use, never at startup.
 */

import { createElement } from "@lib/dom";
import { Disposable } from "@lib/disposable";
import { createModal } from "@lib/ui/modalFactory";
import type { WsClient } from "@lib/ws";
import type { ForumTag, ThreadAutoArchiveMinutes, ThreadInfo } from "@lib/types";
import { buildTagSection } from "../forums/postTagPicker";
import {
  AUTO_ARCHIVE_CHOICES,
  periodLabel,
  sendThreadUpdate,
  threadEditChanges,
} from "./threadCommands";
import { threadsText } from "../../i18n/threads";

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

  const picked = new Set<number>(thread.post?.tag_ids ?? []);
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

  /** A required forum tag cannot be cleared: Save waits for a pick. */
  const paintSave = (): void => {
    save.disabled = isPost && requireTag && picked.size === 0;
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

  const modal = createModal({
    content,
    ariaLabelledBy: titleId,
    overlayAttrs: { "data-testid": "thread-edit-dialog" },
    signal,
    onClose: () => owner.destroy(),
    ...(options.fallbackFocus !== undefined && { fallbackFocus: options.fallbackFocus }),
  });
  cancel.addEventListener("click", () => modal.close(), { signal: owner.signal });

  form.addEventListener(
    "submit",
    (e) => {
      e.preventDefault();
      if (save.disabled) return;
      const minutes = Number(periodSelect.value) as ThreadAutoArchiveMinutes;
      const changes = threadEditChanges(thread, {
        minutes,
        tagIds: isPost ? [...picked] : null,
      });
      if (changes !== null && !sendThreadUpdate(ws, thread.id, changes)) {
        errorEl.textContent = threadsText("toast.notConnected");
        errorEl.hidden = false;
        return;
      }
      modal.close();
      if (changes !== null) showToast(threadsText("edit.saved"), "success");
    },
    { signal: owner.signal },
  );
  periodSelect.focus();
}
