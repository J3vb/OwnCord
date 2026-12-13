/**
 * The Command Deck dock: today's call view control bar with a text label in
 * each button, a divider after Deafen and the room line before Leave.
 * Drawing writes only what changed, since the bar redraws on every voice
 * store tick.
 */
import type { Disposable } from "@lib/disposable";
import { createElement } from "@lib/dom";
import { select } from "@lib/ui/select";
import { authStore } from "@stores/auth.store";
import { channelsStore } from "@stores/channels.store";
import { voiceStore } from "@stores/voice.store";
import { callDeckText } from "../../../i18n/callDeck";
import { roomInfoInputs, roomInfoModel } from "../../deck/roomInfoModel";
import { dockLine, type DockLine } from "./dockLine";
import type { CallState } from "./VideoGrid";

const DOCK_CLASS = "deck-dock";
const LABEL_CLASS = "deck-btn-label";

/** Each labelled control's label, by its `data-call-control`. */
const LABELS: Readonly<Record<string, (cs: CallState) => string>> = {
  mute: () => callDeckText("dock.mute"),
  deafen: () => callDeckText("dock.deafen"),
  camera: () => callDeckText("dock.camera"),
  "camera-flip": () => callDeckText("dock.flip"),
  share: (cs) => callDeckText(cs.screenshare === true ? "dock.stop" : "dock.share"),
  music: () => callDeckText("dock.music"),
  people: () => callDeckText("dock.people"),
  leave: () => callDeckText("dock.leave"),
};

function setTextOf(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** Write each label of a decorated dock; any other bar is left alone. */
export function drawDockLabels(bar: Element, cs: CallState): void {
  if (!bar.classList.contains(DOCK_CLASS)) return;
  for (const [control, label] of Object.entries(LABELS)) {
    const span = bar.querySelector(`[data-call-control='${control}'] > .${LABEL_CLASS}`);
    if (span === null) continue;
    setTextOf(span, label(cs));
    // A swapped icon is appended: the label goes back after it.
    if (span.nextElementSibling !== null) span.parentElement?.appendChild(span);
  }
}

function buildLine(owner: Disposable): HTMLElement {
  const line = createElement("div", { class: "deck-dock-line" });
  const drawn = createElement("span", { "aria-hidden": "true" });
  const spoken = createElement("span", { class: "sr-only" });
  line.append(drawn, spoken);
  const draw = (next: DockLine): void => {
    setTextOf(drawn, next.text);
    setTextOf(spoken, next.sr);
  };
  const room = select(
    [voiceStore, channelsStore, authStore],
    (v, c, a) => dockLine(roomInfoModel(roomInfoInputs(v, c, a))),
    draw,
    { signal: owner.signal, equals: (x, y) => x.text === y.text && x.sr === y.sr },
  );
  draw(room.get());
  return line;
}

/** Mark the call view's bar as the dock and add its labels, divider and room
 *  line, owned by `owner`. A bar already marked is left as it is. */
export function decorateDock(bar: HTMLElement, owner: Disposable, cs: CallState): void {
  if (bar.classList.contains(DOCK_CLASS)) return;
  bar.classList.add(DOCK_CLASS);
  for (const control of Object.keys(LABELS)) {
    bar
      .querySelector(`[data-call-control='${control}']`)
      ?.appendChild(createElement("span", { class: LABEL_CLASS }));
  }
  const deafen = bar.querySelector("[data-call-control='deafen']");
  deafen?.after(createElement("span", { class: "deck-dock-sep", "aria-hidden": "true" }));
  const leave = bar.querySelector("[data-call-control='leave']");
  bar.insertBefore(buildLine(owner), leave);
  drawDockLabels(bar, cs);
}
