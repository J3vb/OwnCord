/**
 * The call bar's People button: it flips the participant strip's View toggle
 * in one click, so it shows only while the strip is in use.
 */
import { voiceText } from "../../../i18n/voice";
import { STRIP_CLASS } from "./gridPeopleStrip";
import type { GridState } from "./gridState";

/** Draw the button from the grid's state, writing only what changed. */
export function drawPeopleControl(st: GridState, bar: Element): void {
  const btn = bar.querySelector<HTMLButtonElement>("[data-call-control='people']");
  if (btn === null) return;
  if (btn.hidden === st.stripInUse) hideKeepingFocus(btn, !st.stripInUse, st.viewBtn);
  const open = st.viewOn.strip;
  const label = voiceText(open ? "grid.hidePeople" : "grid.showPeople");
  if (btn.title !== label) {
    btn.title = label;
    btn.setAttribute("aria-label", label);
  }
  if (btn.getAttribute("aria-expanded") !== String(open)) {
    btn.setAttribute("aria-expanded", String(open));
  }
  const id = st.root?.querySelector(`.${STRIP_CLASS}`)?.id ?? "";
  if (id === "") btn.removeAttribute("aria-controls");
  else if (btn.getAttribute("aria-controls") !== id) btn.setAttribute("aria-controls", id);
}

/** A focused button that goes hands the keyboard to the View button rather
 *  than dropping it to the page. */
function hideKeepingFocus(
  btn: HTMLButtonElement,
  hidden: boolean,
  viewBtn: HTMLButtonElement | null,
): void {
  const hadFocus = hidden && btn.ownerDocument.activeElement === btn;
  btn.hidden = hidden;
  if (hadFocus) viewBtn?.focus({ preventScroll: true });
}
