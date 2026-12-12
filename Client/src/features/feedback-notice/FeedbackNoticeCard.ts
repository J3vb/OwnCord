/**
 * The feedback card: a short ask with Reddit and GitHub links, in the window's
 * bottom-right corner on a desktop and docked above the composer on a phone.
 * It is not modal; the app stays usable under it. The links open in the
 * system browser through the app's external-link handler (target="_blank").
 * The ✕ or either link calls `onDismissed`; `destroy()` from the page removes
 * it silently.
 */

import { Disposable } from "../../lib/disposable";
import { appendChildren, createElement } from "../../lib/dom";
import { createIcon } from "../../lib/icons";
import { isPhoneLayout } from "../../lib/ui/phoneLayout";
import { dockNotice } from "../../lib/ui/toast";
import { feedbackNoticeText as t } from "../../i18n/feedbackNotice";
import { REPO_URL } from "../whats-new/changelog";

export const REDDIT_URL = "https://www.reddit.com/r/OwnCord/";

export interface FeedbackNoticeCard {
  destroy(): void;
}

function link(
  href: string,
  label: string,
  onClick: () => void,
  signal: AbortSignal,
): HTMLAnchorElement {
  const a = createElement("a", {
    class: "feedback-notice-link",
    href,
    target: "_blank",
    rel: "noopener noreferrer",
  });
  a.append(label, " ");
  a.appendChild(createIcon("external-link", 14));
  a.addEventListener("click", onClick, { signal });
  return a;
}

/** On a phone, the dock above the composer, unless another notice (the
 *  update card) already holds it; the corner otherwise. */
function place(card: HTMLElement, container: Element): void {
  const dockBusy = document.querySelector(".toast-dock:not(:empty)") !== null;
  const docked = isPhoneLayout() && !dockBusy && dockNotice(card);
  card.classList.toggle("feedback-notice--docked", docked);
  if (!docked) container.appendChild(card);
}

export function showFeedbackNoticeCard(
  container: Element,
  onDismissed: () => void,
): FeedbackNoticeCard {
  const disposable = new Disposable();
  const card = createElement("aside", {
    class: "feedback-notice",
    "aria-labelledby": "feedback-notice-title",
    "data-testid": "feedback-notice",
  });

  let removed = false;
  const remove = (): void => {
    if (removed) return;
    removed = true;
    disposable.destroy();
    card.remove();
  };
  const dismiss = (): void => {
    if (removed) return;
    remove();
    onDismissed();
  };

  const close = createElement("button", {
    class: "feedback-notice-close",
    type: "button",
    "aria-label": t("card.closeLabel"),
  });
  close.appendChild(createIcon("x", 16));
  close.addEventListener("click", dismiss, { signal: disposable.signal });

  const title = createElement(
    "h3",
    { class: "feedback-notice-title", id: "feedback-notice-title" },
    t("card.title"),
  );
  const body = createElement("p", { class: "feedback-notice-body" }, t("card.body"));
  const links = createElement("div", { class: "feedback-notice-links" });
  appendChildren(
    links,
    link(REDDIT_URL, t("card.reddit"), dismiss, disposable.signal),
    link(REPO_URL, t("card.github"), dismiss, disposable.signal),
  );
  appendChildren(card, close, title, body, links);

  place(card, container);
  return { destroy: remove };
}
