/**
 * The confirm-to-keep prompt shown after a custom theme is switched on. A
 * theme can hide or blank the very controls that would turn it off, and a
 * phone has no keyboard shortcut, so the prompt is drawn where the theme's CSS
 * cannot reach: a shadow root under <html>, every property inline and
 * `!important` (which beats a stylesheet's `!important`). Not pressing Keep
 * within the countdown puts the previous theme back.
 */

import { Disposable } from "@lib/disposable";
import { settingsText as t } from "../../i18n/settings";
import {
  customThemeTrialFallback,
  endCustomThemeTrial,
  getActiveCustomThemeId,
  onCustomThemeChange,
  revertCustomThemeTrial,
} from "./customTheme";

export const KEEP_THEME_SECONDS = 15;
const HOST_ID = "owncord-custom-theme-keep";

const HOST_STYLE: Readonly<Record<string, string>> = {
  all: "initial",
  position: "fixed",
  left: "0",
  right: "0",
  bottom: "0",
  "z-index": "2147483647",
  display: "block",
  visibility: "visible",
  opacity: "1",
  "pointer-events": "auto",
  transform: "none",
  filter: "none",
};

const BAR_STYLE =
  "display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:12px;" +
  // i18n-exempt: inline CSS, never rendered as text
  "padding:12px 16px calc(12px + env(safe-area-inset-bottom,0px));background:#1e1f22;color:#f2f3f5;" +
  // i18n-exempt: inline CSS, never rendered as text
  "font:14px/1.4 system-ui,sans-serif;border-top:2px solid #5865f2;box-sizing:border-box";
const BUTTON_STYLE =
  // i18n-exempt: inline CSS, never rendered as text
  "min-height:44px;min-width:44px;padding:8px 16px;border-radius:8px;border:1px solid #f2f3f5;" +
  "font:inherit;font-weight:600;cursor:pointer;background:transparent;color:#f2f3f5";
const KEEP_STYLE = BUTTON_STYLE.replace(
  "background:transparent;color:#f2f3f5",
  "background:#5865f2;color:#ffffff",
);

let stop: (() => void) | null = null;

function button(label: string, onClick: () => void, style: string): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = label;
  btn.setAttribute("style", style);
  btn.addEventListener("click", onClick);
  return btn;
}

/**
 * Show the prompt for the theme now active. The trial's fallback must already
 * be stored (`beginCustomThemeTrial`), so a restart before the user answers
 * also goes back. `focusAfter` finds the control to give focus back to once the
 * prompt is answered (the one that switched the theme on may have been redrawn).
 */
export function showCustomThemeKeepPrompt(focusAfter?: () => HTMLElement | null): void {
  stop?.();
  const trialId = getActiveCustomThemeId();
  if (trialId === null || customThemeTrialFallback() === undefined) return;

  const host = document.createElement("div");
  host.id = HOST_ID;
  for (const [name, value] of Object.entries(HOST_STYLE))
    host.style.setProperty(name, value, "important");
  const root = host.attachShadow({ mode: "open" });

  const bar = document.createElement("div");
  bar.setAttribute("role", "alert");
  bar.setAttribute("style", BAR_STYLE);
  const message = document.createElement("span");
  let remaining = KEEP_THEME_SECONDS;
  const paintMessage = (): void => {
    message.textContent = t("appearance.customThemes.keepPrompt", { seconds: remaining });
  };
  paintMessage();

  // Where focus was (the Settings control that switched the theme on), so it
  // can go back there once the prompt is answered.
  const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const life = new Disposable();
  let timer: ReturnType<typeof setInterval> | null = null;
  const finish = (): void => {
    if (timer !== null) clearInterval(timer);
    timer = null;
    life.destroy();
    const hadFocus = document.activeElement === host;
    host.remove();
    const target = focusAfter?.() ?? returnTo;
    if (hadFocus && target?.isConnected === true) target.focus();
    if (stop === finish) stop = null;
  };
  stop = finish;

  const keep = button(
    t("appearance.customThemes.keep"),
    () => {
      endCustomThemeTrial();
      finish();
    },
    KEEP_STYLE,
  );
  const undo = button(
    t("appearance.customThemes.undo"),
    () => {
      finish();
      revertCustomThemeTrial();
    },
    BUTTON_STYLE,
  );
  bar.append(message, keep, undo);
  root.append(bar);
  document.documentElement.appendChild(host);
  // The prompt sits outside any open dialog, whose Tab trap cannot reach it,
  // so it takes focus and keeps Tab between its own two buttons.
  bar.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Tab") return;
      const inside = root.activeElement;
      if (e.shiftKey && inside === keep) {
        e.preventDefault();
        undo.focus();
      } else if (!e.shiftKey && inside === undo) {
        e.preventDefault();
        keep.focus();
      }
    },
    { signal: life.signal },
  );
  keep.focus();

  timer = setInterval(() => {
    remaining -= 1;
    if (remaining > 0) {
      paintMessage();
      return;
    }
    finish();
    revertCustomThemeTrial();
  }, 1000);

  // The theme was turned off or swapped: this prompt is done. Whoever changed
  // it ends the trial (turning off) or carries it on (a new prompt takes this
  // one's place with the original fallback).
  onCustomThemeChange(() => {
    const active = getActiveCustomThemeId();
    if (active === trialId) return;
    finish();
  }, life.signal);
}
