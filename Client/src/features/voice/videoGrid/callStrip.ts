/**
 * The Command Deck call view's status strip: who is sharing, the Stage | Grid
 * layout choice, Chat, the View menu and Pop out call. Drawing writes only
 * what changed, since it runs on every layout pass.
 */
import { createElement } from "@lib/dom";
import { createIcon, type IconName } from "@lib/icons";
import { isAndroidApp } from "@lib/hostOs";
import { callDeckText } from "../../../i18n/callDeck";
import { voiceText } from "../../../i18n/voice";
import { stageCandidate, stripState } from "./callStripModel";
import type { GridState, GridApi } from "./gridState";

export const STRIP_SELECTOR = ".video-grid__strip";

type Layout = "stage" | "grid";
const STEPS: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

let hintCount = 0;

function setAttr(el: Element, name: string, value: string | null): void {
  if (el.getAttribute(name) === value) return;
  if (value === null) el.removeAttribute(name);
  else el.setAttribute(name, value);
}

function setHidden(el: HTMLElement, hidden: boolean): void {
  if (el.hidden !== hidden) el.hidden = hidden;
}

function setTextOf(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

function part<T extends Element>(strip: HTMLElement, selector: string): T | null {
  return strip.querySelector<T>(selector);
}

function radioOf(layout: Layout, icon: IconName, label: string): HTMLButtonElement {
  const radio = createElement("button", {
    type: "button",
    role: "radio",
    value: layout,
    class: "video-grid__layout-opt",
    "aria-checked": "false",
    tabindex: "-1",
  });
  radio.append(createIcon(icon, 14), createElement("span", {}, label));
  return radio;
}

function stripButton(control: string, label: string): HTMLButtonElement {
  return createElement("button", {
    type: "button",
    class: "video-grid__strip-btn",
    "data-grid-control": control,
    "aria-label": label,
  });
}

/** Stage puts up the tile on stage, or the candidate; Grid ends tile focus.
 *  The layout already on, or an unavailable Stage, does nothing. */
function chooseLayout(st: GridState, api: GridApi, layout: Layout): boolean {
  const state = stripState(st);
  if (layout === "grid") {
    if (!state.stage) return false;
    api.setFocusedTile(null);
    return true;
  }
  const candidate = state.stage ? null : stageCandidate(st);
  if (candidate === null) return false;
  api.setFocusedTile(candidate);
  return true;
}

function buildLayoutGroup(st: GridState, api: GridApi, signal: AbortSignal): HTMLElement {
  const group = createElement("div", {
    class: "video-grid__layout",
    role: "radiogroup",
    "aria-label": callDeckText("strip.layout"),
  });
  const radios = [
    radioOf("stage", "maximize", callDeckText("strip.stage")),
    radioOf("grid", "layout-grid", callDeckText("strip.grid")),
  ];
  for (const radio of radios) {
    radio.addEventListener("click", () => chooseLayout(st, api, radio.value as Layout), {
      signal,
    });
  }
  group.addEventListener(
    "keydown",
    (e) => {
      const usable = radios.filter((r) => r.getAttribute("aria-disabled") !== "true");
      const current = usable.findIndex((r) => r.getAttribute("aria-checked") === "true");
      const target = targetIndex(e, Math.max(current, 0), usable.length);
      if (target === null) return;
      e.preventDefault();
      const radio = usable[target]!;
      chooseLayout(st, api, radio.value as Layout);
      radio.focus();
    },
    { signal },
  );
  group.append(...radios);
  return group;
}

/** Where an arrow (wrapping), Home or End moves among `count` radios. */
function targetIndex(e: KeyboardEvent, from: number, count: number): number | null {
  if (e.altKey || e.ctrlKey || e.metaKey || count === 0) return null;
  if (e.key === "Home") return 0;
  if (e.key === "End") return count - 1;
  const step = STEPS[e.key];
  return step === undefined ? null : (from + step + count) % count;
}

function buildLive(): HTMLElement {
  const live = createElement("span", { class: "video-grid__live" });
  live.hidden = true;
  live.append(
    createElement("span", { class: "vw-live-badge" }, callDeckText("live.badge")),
    createElement("span", { class: "video-grid__live-text" }),
  );
  return live;
}

function buildChat(st: GridState, api: GridApi, signal: AbortSignal): HTMLButtonElement {
  const chat = stripButton("chat", voiceText("grid.showChat"));
  chat.append(
    createIcon("message-square", 14),
    createElement("span", {}, callDeckText("strip.chat")),
  );
  chat.addEventListener(
    "click",
    () => {
      const showChat = st.callbacks.onExitGrid;
      if (showChat === undefined) return;
      api.setFocusedTile(null);
      showChat();
    },
    { signal },
  );
  return chat;
}

function buildView(api: GridApi, signal: AbortSignal): HTMLButtonElement {
  const label = voiceText("grid.viewOptions");
  const view = createElement("button", {
    type: "button",
    class: "video-grid__view-menu",
    "aria-haspopup": "menu",
    "aria-expanded": "false",
    "aria-label": label,
    title: label,
    "data-grid-control": "views",
  });
  view.append(createElement("span", {}, voiceText("grid.view")), createIcon("chevron-down", 14));
  view.addEventListener("click", () => api.openViewMenu(view, true, "bottom"), { signal });
  return view;
}

function buildPopout(st: GridState, api: GridApi, signal: AbortSignal): HTMLButtonElement {
  const pop = stripButton("popout", voiceText("grid.popOutCall"));
  pop.classList.add("video-grid__strip-pop");
  pop.append(
    createIcon("external-link", 14),
    createElement("span", { class: "video-grid__strip-label" }),
  );
  pop.addEventListener(
    "click",
    () => {
      if (st.callPop === null) api.popOutCall();
      else api.closeCallPopout(true);
    },
    { signal },
  );
  return pop;
}

/** The status strip, owned by the Deck chrome's `signal`; the View button is
 *  `st.viewBtn`. */
export function buildCallStrip(st: GridState, api: GridApi, signal: AbortSignal): HTMLElement {
  const strip = createElement("div", {
    class: "video-grid__views video-grid__strip",
    role: "group",
    "aria-label": callDeckText("strip.label"),
  });
  const hintId = `video-grid-stage-hint-${++hintCount}`;
  const hint = createElement(
    "span",
    { id: hintId, class: "video-grid__stage-hint" },
    callDeckText("strip.stageHint"),
  );
  hint.hidden = true;
  const view = buildView(api, signal);
  st.viewBtn = view;
  strip.append(
    buildLive(),
    buildLayoutGroup(st, api, signal),
    hint,
    buildChat(st, api, signal),
    view,
  );
  // The Android app has one window, so there is nothing to pop out to.
  if (!isAndroidApp()) strip.appendChild(buildPopout(st, api, signal));
  drawCallStrip(st, strip);
  return strip;
}

function drawLayout(strip: HTMLElement, stage: boolean, available: boolean): void {
  const hintId = part(strip, ".video-grid__stage-hint")?.id ?? null;
  for (const radio of strip.querySelectorAll<HTMLButtonElement>("[role='radio']")) {
    const on = (radio.value === "stage") === stage;
    setAttr(radio, "aria-checked", String(on));
    setAttr(radio, "tabindex", on ? "0" : "-1");
    if (radio.value !== "stage") continue;
    const off = !available;
    setAttr(radio, "aria-disabled", off ? "true" : null);
    setAttr(radio, "aria-describedby", off ? hintId : null);
    setAttr(radio, "title", off ? callDeckText("strip.stageHint") : null);
  }
}

function drawPopout(strip: HTMLElement, popped: boolean): void {
  const pop = part<HTMLButtonElement>(strip, "[data-grid-control='popout']");
  if (pop === null) return;
  const label = voiceText(popped ? "grid.popInCall" : "grid.popOutCall");
  setAttr(pop, "aria-label", label);
  const text = part(pop, ".video-grid__strip-label");
  if (text !== null) setTextOf(text, label);
  const icon: IconName = popped ? "pop-in" : "external-link";
  const svg = pop.querySelector("svg");
  if (svg?.getAttribute("data-icon") !== icon) {
    svg?.remove();
    pop.prepend(createIcon(icon, 14));
  }
}

/** Bring the strip in line with the grid, writing only what changed. */
export function drawCallStrip(st: GridState, strip: HTMLElement): void {
  if (!strip.matches(STRIP_SELECTOR)) return;
  const state = stripState(st);
  const live = part<HTMLElement>(strip, ".video-grid__live");
  if (live !== null) {
    setHidden(live, state.live === null);
    const text = part(live, ".video-grid__live-text");
    if (text !== null) setTextOf(text, state.live ?? "");
  }
  drawLayout(strip, state.stage, state.stageAvailable);
  const chat = part<HTMLElement>(strip, "[data-grid-control='chat']");
  if (chat !== null) setHidden(chat, !state.chat);
  drawPopout(strip, state.popped);
}
