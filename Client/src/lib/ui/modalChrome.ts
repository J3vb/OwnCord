/**
 * The header and footer most form dialogs share: a title with an icon-only
 * close button, and a Cancel / Save pair. Both buttons close through the
 * caller's `onClose`; the save button's click is the caller's to wire.
 */

import { appendChildren, createElement } from "../dom";
import { createIcon } from "../icons";
import { shellText } from "../../i18n/shell";

/** div.modal-header holding `title` and a labelled close button. */
export function createModalHeader(
  title: HTMLElement,
  onClose: () => void,
  signal: AbortSignal,
): HTMLElement {
  const header = createElement("div", { class: "modal-header" });
  const closeBtn = createElement("button", {
    class: "modal-close",
    type: "button",
    "aria-label": shellText("common.close"),
  });
  closeBtn.appendChild(createIcon("x", 14));
  closeBtn.addEventListener("click", onClose, { signal });
  appendChildren(header, title, closeBtn);
  return header;
}

export interface ModalFooter {
  readonly footer: HTMLElement;
  readonly saveBtn: HTMLButtonElement;
}

/** div.modal-footer with Cancel (closes) and a save button labelled `saveLabel`. */
export function createModalFooter(
  saveLabel: string,
  saveTestId: string,
  onClose: () => void,
  signal: AbortSignal,
): ModalFooter {
  const footer = createElement("div", { class: "modal-footer" });
  const cancelBtn = createElement(
    "button",
    { class: "btn-modal-cancel", type: "button" },
    shellText("common.cancel"),
  );
  cancelBtn.addEventListener("click", onClose, { signal });
  const saveBtn = createElement(
    "button",
    { class: "btn-modal-save", type: "button", "data-testid": saveTestId },
    saveLabel,
  );
  appendChildren(footer, cancelBtn, saveBtn);
  return { footer, saveBtn };
}
