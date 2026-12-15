/**
 * The popup chat's header: the conversation's avatar and name, then Call (1:1
 * only, greyed with the reason while a call cannot be placed), Open in the
 * main chat, Minimise and Close.
 */
import { appendChildren, createElement, setText } from "@lib/dom";
import { createIcon, type IconName } from "@lib/icons";
import type { DmChannel } from "@stores/dm.store";
import { requestsText } from "../../../i18n/requests";
import { callUnavailableReason } from "../../profiles/openUserProfilePopup";
import { buildAvatar } from "../dmAvatars";
import { dmConversationOf } from "../SidebarDmHelpers";

export interface DmPopupHeaderActions {
  /** Absent: no Call button (a group, or no call wiring). */
  readonly onCall: (() => void) | undefined;
  readonly onOpenInMain: () => void;
  readonly onMinimise: () => void;
  readonly onClose: () => void;
}

export interface DmPopupHeader {
  readonly element: HTMLElement;
  /** Redraw the avatar, the name and the Call button's state. */
  paint(dm: DmChannel): void;
}

function headerButton(
  icon: IconName,
  label: string,
  testId: string,
  onClick: () => void,
  signal: AbortSignal,
): HTMLButtonElement {
  const button = createElement("button", {
    type: "button",
    class: "deck-dm-popup-btn",
    "data-testid": testId,
    "aria-label": label,
    title: label,
  });
  button.appendChild(createIcon(icon, 16));
  button.addEventListener("click", onClick, { signal });
  return button;
}

export function createDmPopupHeader(
  actions: DmPopupHeaderActions,
  signal: AbortSignal,
): DmPopupHeader {
  const element = createElement("div", { class: "deck-dm-popup-head" });
  const avatarSlot = createElement("span", { class: "deck-dm-popup-avatar" });
  const name = createElement("span", { class: "deck-dm-popup-name" });
  const call =
    actions.onCall === undefined
      ? null
      : headerButton(
          "phone",
          requestsText("dm.call"),
          "deck-dm-popup-call",
          actions.onCall,
          signal,
        );
  appendChildren(element, avatarSlot, name);
  if (call !== null) element.appendChild(call);
  appendChildren(
    element,
    headerButton(
      "maximize",
      requestsText("dm.popupOpenInMain"),
      "deck-dm-popup-main",
      actions.onOpenInMain,
      signal,
    ),
    headerButton(
      "chevron-down",
      requestsText("dm.popupMinimise"),
      "deck-dm-popup-minimise",
      actions.onMinimise,
      signal,
    ),
    headerButton(
      "x",
      requestsText("dm.popupClose"),
      "deck-dm-popup-close",
      actions.onClose,
      signal,
    ),
  );

  function paint(dm: DmChannel): void {
    const convo = dmConversationOf(dm, null);
    avatarSlot.replaceChildren(buildAvatar(convo));
    setText(name, convo.username);
    if (call === null) return;
    call.hidden = dm.isGroup;
    const reason = dm.isGroup ? undefined : callUnavailableReason(dm.recipient.id);
    call.disabled = reason !== undefined;
    call.title = reason ?? requestsText("dm.call");
  }

  return { element, paint };
}
