/**
 * The inline editor of a voice channel's status line: the line turns into a
 * text field in place. Enter saves (empty clears), Escape or leaving the field
 * cancels. While it is open the row patches leave the line alone; `onClose`
 * redraws it from the latest model.
 */

import { createElement } from "@lib/dom";
import { isImeCommit } from "@lib/text/ime";
import { shellText } from "../../i18n/shell";

/** The server's cap on a status line, in characters. */
export const VOICE_STATUS_MAX = 128;

export interface VoiceStatusEditorOptions {
  /** The status now ("" for none): the field starts with it. */
  readonly current: string;
  readonly onSave: (status: string) => void;
  /** Runs once, after a save or a cancel. */
  readonly onClose: () => void;
  readonly signal: AbortSignal;
}

/** Replace `line` with the editor and focus it. */
export function openVoiceStatusEditor(line: HTMLElement, opts: VoiceStatusEditorOptions): void {
  const box = createElement("div", { class: "ch-voice-status editing" });
  const input = createElement("input", {
    type: "text",
    class: "ch-voice-status-input",
    maxlength: String(VOICE_STATUS_MAX),
    "aria-label": shellText("channel.voiceStatusInput"),
    placeholder: shellText("channel.voiceStatusPrompt"),
    title: shellText("channel.voiceStatusHint"),
    "data-testid": line.getAttribute("data-testid") ?? "",
  });
  input.value = opts.current;
  box.appendChild(input);
  line.replaceWith(box);

  let closed = false;
  const close = (save: boolean): void => {
    if (closed) return;
    closed = true;
    const next = input.value.trim();
    if (save && next !== opts.current) opts.onSave(next);
    opts.onClose();
  };
  input.addEventListener(
    "keydown",
    (e) => {
      // A row's own keys (arrows, Enter to join) must not see the typing.
      e.stopPropagation();
      if (isImeCommit(e)) return;
      if (e.key === "Enter") {
        e.preventDefault();
        close(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        close(false);
      }
    },
    { signal: opts.signal },
  );
  input.addEventListener("blur", () => close(false), { signal: opts.signal });
  input.addEventListener("click", (e) => e.stopPropagation(), { signal: opts.signal });
  input.focus();
  input.select();
}
