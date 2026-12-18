/**
 * Draws the call in the Deck popup chat: one row under the popup's header, never
 * the stage. A ring is Accept and Decline; a call is the status line, the timer
 * and the call controls; a call you could join is the Join strip. The building
 * blocks (avatar, buttons, controls) are the main panel's own, so the strip
 * and the panel cannot disagree.
 */
import { createElement, appendChildren } from "@lib/dom";
import { voiceStore } from "@stores/voice.store";
import { callStatusText } from "../../voice/voiceStatusText";
import { dmCallText as d } from "../../../i18n/dmCall";
import { callName, caption, currentUserId, type DmCallView } from "../DmCallViewModel";
import { unansweredText } from "./dmCallRender";
import type { DmCallState, DmCallApi } from "./dmCallState";

export function createDmCallPopupRender(st: DmCallState, dc: DmCallApi) {
  function renderIncoming(v: Extract<DmCallView, { kind: "incoming" }>): void {
    st.root.classList.add("dm-call-panel--strip");
    const faces = createElement("div", { class: "dcp-faces" });
    faces.appendChild(dc.avatar(v.ring.fromUserId, v.dm, "sm", "dcp-avatar--ringing"));
    const text = createElement("div", { class: "dcp-row-text" });
    appendChildren(text, ...caption(d("isCalling", { name: v.ring.fromUsername }), d("voiceCall")));
    const actions = createElement("div", { class: "dcp-controls dcp-controls--compact" });
    appendChildren(
      actions,
      dc.roundButton(d("accept"), "phone", "dcp-btn--accept", "dcp-accept", () =>
        st.options.onAccept(false),
      ),
      dc.roundButton(d("decline"), "phone-off", "dcp-btn--hang", "dcp-decline", () =>
        st.options.onDecline(),
      ),
    );
    const row = createElement("div", { class: "dcp-row" });
    appendChildren(row, faces, text, actions);
    st.body.appendChild(row);
  }

  function renderUnanswered(v: Extract<DmCallView, { kind: "unanswered" }>): void {
    const name = callName(v.dm, currentUserId());
    const again = dc.textButton(d("ringAgain"), "btn-primary dcp-pill", "dcp-ring-again", () =>
      st.options.onRingAgain(v.dm.channelId),
    );
    dc.renderCollapsed(v.dm, [currentUserId()], unansweredText(v.reason, name, true), [again]);
  }

  /** The call's row, or the Join strip, or the ring: whichever the view is. */
  function renderPopup(view: DmCallView): void {
    switch (view.kind) {
      case "none":
        break;
      case "incoming":
        renderIncoming(view);
        break;
      case "live":
        dc.renderLive(view);
        break;
      case "outgoing":
        dc.renderCollapsed(view.dm, [currentUserId()], d("calling"), []);
        break;
      case "unanswered":
        renderUnanswered(view);
        break;
      case "connected":
        dc.renderCollapsed(view.dm, view.inRoom, callStatusText(voiceStore.getState()), []);
        break;
    }
  }

  return { renderPopup };
}
