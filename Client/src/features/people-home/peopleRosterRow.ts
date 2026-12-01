/**
 * One row of the Command Deck People roster: name with role, status,
 * activity (a game with its play time, or the custom status), voice room
 * (with Join), and the Message and Call buttons. The row stays a list item;
 * screen readers read its cells in order, and an empty cell's dash is hidden
 * from them.
 *
 * A row is patched in place: its buttons are kept, so a presence update does
 * not drop their focus, and the minute tick rewrites only the play time.
 */

import { appendChildren, createElement, setText } from "@lib/dom";
import { createIcon, type IconName } from "@lib/icons";
import { applyStatusIndicator, statusIndicatorLabel } from "@lib/ui/statusIndicator";
import { peopleHomeText as home } from "../../i18n/peopleHome";
import { peopleRosterText as t } from "../../i18n/peopleRoster";
import { playingForLine } from "../members/gameActivityLine";
import { roleColorVar } from "../messaging/formatting";
import type { PersonModel } from "./model";
import { refreshPersonAvatar } from "./shared";

/** A roster row's data: the person, and whether Join is offered now. */
export interface RosterItem extends PersonModel {
  readonly canJoin: boolean;
}

/** What the row's buttons do. An absent one hides its button. */
export interface RosterRowActions {
  readonly message?: (userId: number) => void;
  readonly call?: (userId: number) => void;
  readonly join?: (userId: number) => void;
}

export interface RosterRow {
  readonly el: HTMLLIElement;
  sig: string;
  /** Redraw the cells for `item`; the buttons stay. */
  update(item: RosterItem, nowMs: number): void;
  /** Rewrite the play time if the minute changed it. */
  tick(nowMs: number): void;
}

/** The activity cell's text and icon, or null for an empty cell. A game wins
 *  (with its play time), then the custom status or the song; a row whose
 *  line is only its status shows nothing, the status column says it. */
export function activityOf(
  person: PersonModel,
  nowMs: number,
): { readonly text: string; readonly icon: IconName | null } | null {
  if (person.gameName !== null && person.playingSince !== null) {
    const text = playingForLine({ name: person.gameName, startedAt: person.playingSince }, nowMs);
    return { text, icon: "gamepad-2" };
  }
  if (person.line === statusIndicatorLabel(person.status, person.mobile)) return null;
  return { text: person.line, icon: person.lineIcon };
}

function icon(name: IconName, size: number): SVGSVGElement {
  const svg = createIcon(name, size);
  svg.setAttribute("aria-hidden", "true");
  return svg;
}

function dash(): HTMLElement {
  return createElement("span", { class: "pr-none", "aria-hidden": "true" }, "—");
}

function iconButton(cls: string, testId: string, name: IconName): HTMLButtonElement {
  const btn = createElement("button", {
    type: "button",
    class: `pr-btn ${cls}`,
    "data-testid": testId,
  });
  btn.appendChild(icon(name, 14));
  return btn;
}

function labelButton(btn: HTMLButtonElement, label: string): void {
  btn.setAttribute("aria-label", label);
  btn.title = label;
}

function nameCell(person: PersonModel, current: Element | null): HTMLElement[] {
  const avatar = refreshPersonAvatar(current, person);
  // The status column says the status; the dot on the avatar is drawn only.
  avatar.querySelector(".mi-status")?.setAttribute("aria-hidden", "true");
  const name = createElement("span", { class: "pr-name-main" }, person.name);
  name.style.color = roleColorVar(person.role);
  const text = createElement("span", { class: "pr-name-text" });
  appendChildren(text, name, createElement("span", { class: "pr-role" }, person.role));
  return [avatar, text];
}

function statusCell(person: PersonModel): HTMLElement[] {
  const dot = createElement("span", { class: "pr-dot", "aria-hidden": "true" });
  const label = applyStatusIndicator(dot, person.status, person.mobile);
  dot.removeAttribute("title");
  return [dot, createElement("span", { class: "pr-status-text" }, label)];
}

function roomCell(person: PersonModel): Node[] {
  const voice = person.voice;
  if (voice === null) return [dash()];
  const out: Node[] = [
    icon("volume-2", 13),
    createElement("span", { class: "pr-room-name" }, voice.name),
  ];
  if (voice.muted) {
    out.push(icon("mic-off", 12), createElement("span", { class: "sr-only" }, t("muted")));
  }
  return out;
}

export function createRosterRow(
  first: RosterItem,
  sig: string,
  actions: RosterRowActions,
  createdAt: number,
): RosterRow {
  const id = first.id;
  const li = createElement("li", {
    class: "member-item people-row pr-row",
    "data-testid": `people-row-${id}`,
  });
  const name = createElement("div", { class: "pr-cell pr-name" });
  const status = createElement("div", { class: "pr-cell pr-status" });
  const activity = createElement("div", { class: "pr-cell pr-activity" });
  const voice = createElement("div", { class: "pr-cell pr-voice" });
  const room = createElement("span", { class: "pr-room" });
  const ops = createElement("div", { class: "pr-cell pr-ops" });

  const msg = iconButton("people-msg", `people-message-${id}`, "message-square");
  msg.dataset["userId"] = String(id);
  const call = iconButton("pr-call", `people-call-${id}`, "phone");
  call.dataset["userId"] = String(id);
  const join = createElement(
    "button",
    { type: "button", class: "pr-btn pr-join", "data-testid": `people-join-${id}` },
    t("join"),
  );
  join.dataset["userId"] = String(id);
  msg.hidden = actions.message === undefined;
  call.hidden = actions.call === undefined;

  const run = (fn: ((userId: number) => void) | undefined) => (e: Event) => {
    e.stopPropagation();
    fn?.(id);
  };
  msg.addEventListener("click", run(actions.message));
  call.addEventListener("click", run(actions.call));
  join.addEventListener("click", run(actions.join));
  // The whole row opens the DM, as today's list does; Message is its keyboard stop.
  li.addEventListener("click", () => actions.message?.(id));

  appendChildren(voice, room, join);
  appendChildren(ops, msg, call);
  appendChildren(li, name, status, activity, voice, ops);

  let item = first;
  let shownIcon: string | null = null;
  let activityText: HTMLElement | null = null;

  function paintActivity(nowMs: number): void {
    const shown = activityOf(item, nowMs);
    const key = shown === null ? null : (shown.icon ?? "");
    if (shown !== null && key === shownIcon && activityText !== null) {
      // Same kind of line: only its text moves (the play time each minute).
      if (activityText.textContent !== shown.text) setText(activityText, shown.text);
      return;
    }
    shownIcon = key;
    if (shown === null) {
      activityText = null;
      activity.replaceChildren(dash());
      return;
    }
    activityText = createElement("span", { class: "pr-activity-text" });
    setText(activityText, shown.text);
    activity.replaceChildren(...(shown.icon === null ? [] : [icon(shown.icon, 14)]), activityText);
  }

  function update(next: RosterItem, nowMs: number): void {
    item = next;
    name.replaceChildren(...nameCell(next, name.firstElementChild));
    status.replaceChildren(...statusCell(next));
    room.replaceChildren(...roomCell(next));
    paintActivity(nowMs);
    labelButton(msg, home("message", { name: next.name }));
    labelButton(call, t("call", { name: next.name }));
    join.hidden = !next.canJoin || actions.join === undefined || next.voice === null;
    if (next.voice !== null)
      join.setAttribute("aria-label", t("join.label", { channel: next.voice.name }));
  }

  update(first, createdAt);
  return { el: li, sig, update, tick: paintActivity };
}
