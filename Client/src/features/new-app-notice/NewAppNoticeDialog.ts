/**
 * The "There is a new OwnCord app" dialog, in the What's new dialog's look.
 * Its download button is a link that the app's external-link handler opens in
 * the system browser. Every way a person closes it (✕, Esc, the backdrop,
 * either button) calls `onDismissed`; `destroy()` from the page removes it
 * silently.
 */

import { Disposable } from "../../lib/disposable";
import { appendChildren, createElement } from "../../lib/dom";
import { buildEyebrowHeader } from "../../lib/ui/eyebrowHeader";
import { createModal } from "../../lib/ui/modalFactory";
import { newAppNoticeText as t } from "../../i18n/newAppNotice";

/** Always the newest release of the new app. */
export const NEW_APP_URL = "https://github.com/J3vb/OwnCord-GPUI/releases/latest";

const TITLE_ID = "new-app-notice-title";

export interface NewAppNoticeDialog {
  destroy(): void;
}

function buildBody(): HTMLElement {
  const body = createElement("div", { class: "modal-body new-app-notice-body" });
  const along = createElement("p", {});
  appendChildren(
    along,
    createElement("strong", {}, t("dialog.comesAlong")),
    " ",
    t("dialog.signIn"),
  );
  appendChildren(
    body,
    createElement("p", {}, `${t("dialog.same")} ${t("dialog.noScreenReader")}`),
    along,
    createElement("p", {}, t("dialog.keepsWorking")),
  );
  return body;
}

function buildFooter(onClose: () => void, signal: AbortSignal): HTMLElement {
  const footer = createElement("div", { class: "modal-footer" });
  const later = createElement(
    "button",
    { class: "ac-btn secondary", type: "button" },
    t("dialog.later"),
  );
  const download = createElement(
    "a",
    { class: "ac-btn", href: NEW_APP_URL, target: "_blank", rel: "noopener noreferrer" },
    t("dialog.download"),
  );
  later.addEventListener("click", onClose, { signal });
  download.addEventListener("click", onClose, { signal });
  const actions = createElement("div", { class: "whats-new-actions" });
  appendChildren(actions, later, download);
  footer.appendChild(actions);
  return footer;
}

export function showNewAppNoticeDialog(
  container: Element,
  onDismissed: () => void,
): NewAppNoticeDialog {
  const disposable = new Disposable();
  let removedByPage = false;
  const close = (): void => modal.close();

  const content = createElement("div", {});
  appendChildren(
    content,
    buildEyebrowHeader({
      eyebrow: t("dialog.eyebrow"),
      title: t("dialog.title"),
      titleId: TITLE_ID,
      closeLabel: t("dialog.closeLabel"),
      onClose: close,
      signal: disposable.signal,
    }),
    buildBody(),
    buildFooter(close, disposable.signal),
  );
  const modal = createModal(
    {
      content,
      className: "new-app-notice",
      ariaLabelledBy: TITLE_ID,
      overlayAttrs: { "data-testid": "new-app-notice" },
      onClose: () => {
        disposable.destroy();
        if (!removedByPage) onDismissed();
      },
    },
    container,
  );

  return {
    destroy(): void {
      removedByPage = true;
      modal.destroy();
    },
  };
}
