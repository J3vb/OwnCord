/**
 * New Post dialog pieces that hold no dialog state: the refusal text for a
 * server error code and the attachment and field types.
 */

import type { Disposable } from "@lib/disposable";
import { createElement, setText } from "@lib/dom";
import { forumsText } from "../../i18n/forums";
import { refusalText } from "../safety/postingGate";
import { MAX_MESSAGE_LEN } from "../messaging/messageLimits";
import { fieldGroup } from "./postTagPicker";

/** The dialog's refusal line for a server error code. */
export function postErrorText(code: string): string {
  return refusalText(code, "forumPost");
}

export interface Attachment {
  readonly file: File;
  id: string | null;
  status: "uploading" | "done" | "failed";
  readonly owner: Disposable;
  readonly chip: HTMLElement;
}

export type ErrorField = "title" | "tags" | "message";

/** The opening message's textarea with its label and a live character count (code points, as the server counts). */
export function buildMessageField(opts: {
  readonly channelId: number;
  readonly onInput: () => void;
  readonly signal: AbortSignal;
}): { input: HTMLTextAreaElement; group: HTMLElement } {
  const id = `forum-post-message-${opts.channelId}`;
  const input = createElement("textarea", {
    class: "form-input",
    id,
    rows: "6",
    placeholder: forumsText("dialog.messagePlaceholder"),
    "data-testid": "forum-post-message",
  });
  const counter = createElement("span", {
    class: "forum-title-count",
    "data-testid": "forum-post-message-count",
  });
  const paint = (): void => {
    const count = Array.from(input.value).length;
    setText(counter, forumsText("dialog.messageCount", { count, max: MAX_MESSAGE_LEN }));
    counter.classList.toggle("over", count > MAX_MESSAGE_LEN);
  };
  paint();
  input.addEventListener(
    "input",
    () => {
      opts.onInput();
      paint();
    },
    { signal: opts.signal },
  );
  const row = createElement("div", { class: "forum-field-head" });
  row.append(
    createElement("label", { class: "form-label", for: id }, forumsText("dialog.messageLabel")),
    counter,
  );
  return { input, group: fieldGroup(row, input) };
}
