/**
 * Stream Mode ("Crisp Text & UI" vs "Smooth Game & Motion") and Quality/FPS
 * option blocks extracted from ScreenSharePicker.ts.
 */

import { createElement, appendChildren, setText } from "@lib/dom";
import { SHARE_FPS_OPTIONS } from "@lib/voice/shareFps";
import { voiceText as t } from "../../i18n/voice";
import {
  getEffectiveScreenShareFps,
  type ScreenShareMode,
  type StreamQuality,
} from "./screenShare";

export interface StreamModeControl {
  readonly el: HTMLDivElement;
  getMode(): ScreenShareMode;
  setMode(mode: ScreenShareMode): void;
}

const MODES: readonly ScreenShareMode[] = ["detail", "motion"];

/** Accessible radiogroup letting users pick Crisp Text & UI vs Smooth Game & Motion. */
export function buildStreamModeControl(
  initialMode: ScreenShareMode,
  onPick: (mode: ScreenShareMode) => void,
): StreamModeControl {
  const wrap = createElement("div", { class: "ssp-opt ssp-opt--wide" });
  wrap.appendChild(createElement("div", { class: "ssp-opt-label" }, t("picker.mode")));

  const group = createElement("div", {
    class: "ssp-mode-group",
    role: "radiogroup",
    "aria-label": t("picker.mode"),
    "data-testid": "screen-share-mode",
  });

  let current: ScreenShareMode = initialMode;
  const buttons = new Map<ScreenShareMode, HTMLButtonElement>();

  for (const mode of MODES) {
    const btn = createElement("button", {
      type: "button",
      role: "radio",
      class: "ssp-mode-btn",
      "data-mode": mode,
      "aria-checked": String(mode === current),
      tabindex: mode === current ? "0" : "-1",
    });
    // i18n-exempt: catalog keys assembled from fixed ScreenShareMode union
    const title = t(`picker.mode.${mode}`);
    // i18n-exempt: catalog keys assembled from fixed ScreenShareMode union
    const hint = t(`picker.mode.${mode}Hint`);
    appendChildren(
      btn,
      createElement("span", { class: "ssp-mode-title" }, title),
      createElement("span", { class: "ssp-mode-desc" }, hint),
    );
    btn.addEventListener("click", () => select(mode, false));
    buttons.set(mode, btn);
    group.appendChild(btn);
  }

  function applyVisual(mode: ScreenShareMode): void {
    current = mode;
    for (const [m, btn] of buttons) {
      const active = m === mode;
      btn.setAttribute("aria-checked", String(active));
      btn.tabIndex = active ? 0 : -1;
    }
  }

  function select(mode: ScreenShareMode, focus: boolean): void {
    if (mode !== current) {
      applyVisual(mode);
      onPick(mode);
    }
    if (focus) buttons.get(mode)?.focus();
  }

  group.addEventListener("keydown", (e: KeyboardEvent) => {
    if (
      e.key !== "ArrowLeft" &&
      e.key !== "ArrowRight" &&
      e.key !== "ArrowUp" &&
      e.key !== "ArrowDown"
    )
      return;
    e.preventDefault();
    const next: ScreenShareMode = current === "detail" ? "motion" : "detail";
    select(next, true);
  });

  wrap.appendChild(group);
  return {
    el: wrap,
    getMode: () => current,
    setMode: applyVisual,
  };
}

export interface QualityControlHandles {
  readonly el: HTMLElement;
  readonly getQuality: () => StreamQuality;
  readonly getFps: () => number;
  readonly syncFpsGates: () => void;
  readonly applyModePreset: (mode: ScreenShareMode) => void;
}

export interface QualityControlDeps {
  readonly initialQuality: StreamQuality;
  readonly initialFps: number;
  readonly portal: boolean;
  readonly osPicker: boolean;
  readonly monitorHz: () => number | null;
}

/** Stream quality + frame rate controls for the share picker modal. */
export function buildQualityControls(deps: QualityControlDeps): QualityControlHandles {
  let selectedQuality: StreamQuality = deps.initialQuality;
  let selectedFps: number = SHARE_FPS_OPTIONS.includes(deps.initialFps) ? deps.initialFps : 30;
  let requestedFps = selectedFps;

  const qualityOptions: ReadonlyArray<{ readonly value: StreamQuality; readonly label: string }> = [
    { value: "low", label: t("picker.quality.low") },
    { value: "medium", label: t("picker.quality.medium") },
    { value: "high", label: t("picker.quality.high") },
    { value: "source", label: t("picker.quality.source") },
  ];

  const wrap = createElement("div", { class: "ssp-opt" });
  wrap.appendChild(createElement("div", { class: "ssp-opt-label" }, t("picker.quality")));
  const row = createElement("div", { class: "ssp-opt-row" });

  const qualitySelect = createElement("select", {
    class: "ssp-select",
    "aria-label": t("picker.quality"),
  });
  for (const opt of qualityOptions) {
    qualitySelect.appendChild(createElement("option", { value: opt.value }, opt.label));
  }
  qualitySelect.value = selectedQuality;

  const fpsSelect = createElement("select", {
    class: "ssp-select",
    "aria-label": t("picker.frameRate"),
  });
  const defaultFpsLabel = (): string =>
    t("picker.fpsDefault", { fps: getEffectiveScreenShareFps(selectedQuality, 30) });
  const defaultFpsOption = createElement("option", { value: "30" }, defaultFpsLabel());
  const maxFps = deps.portal ? 60 : Infinity;
  const fpsOptions = new Map<number, HTMLOptionElement>();
  const orderedFps = [...new Set([30, ...SHARE_FPS_OPTIONS])].toSorted((a, b) => a - b);
  for (const fps of orderedFps) {
    if (fps === 30) {
      fpsSelect.appendChild(defaultFpsOption);
      continue;
    }
    const option = createElement("option", { value: String(fps) }, t("picker.fps", { fps }));
    fpsOptions.set(fps, option);
    fpsSelect.appendChild(option);
  }

  const fps120Hint = deps.osPicker
    ? createElement(
        "div",
        { class: "ssp-hint", id: "ssp-fps120-hint", "data-testid": "ssp-fps120-hint" },
        t("picker.fps120Hint"),
      )
    : null;
  if (fps120Hint !== null) fpsSelect.setAttribute("aria-describedby", fps120Hint.id);

  const syncFpsHint = (): void => {
    if (fps120Hint !== null) fps120Hint.hidden = selectedFps !== 120;
  };

  const syncFpsGates = (): void => {
    const hz = deps.monitorHz();
    for (const [fps, option] of fpsOptions) {
      option.disabled = false;
      option.title = "";
      if (fps > maxFps) {
        option.disabled = true;
        option.title = t("picker.fpsWaylandLimit");
      } else if (fps === 120 && hz !== null && hz < 120) {
        option.disabled = true;
        option.title = t("picker.fpsMonitorLimit", { hz });
      }
    }
    selectedFps =
      fpsOptions.get(requestedFps)?.disabled === true ? Math.min(60, maxFps) : requestedFps;
    fpsSelect.value = String(selectedFps);
    syncFpsHint();
  };

  qualitySelect.addEventListener("change", () => {
    selectedQuality = qualitySelect.value as StreamQuality;
    setText(defaultFpsOption, defaultFpsLabel());
  });

  fpsSelect.addEventListener("change", () => {
    selectedFps = Number(fpsSelect.value);
    requestedFps = selectedFps;
    syncFpsHint();
  });

  const applyModePreset = (mode: ScreenShareMode): void => {
    const targetQuality: StreamQuality =
      mode === "detail" ? "high" : selectedQuality === "low" ? "high" : selectedQuality;
    const targetFps = mode === "detail" ? 30 : 60;
    const qualityChanged = qualitySelect.value !== targetQuality;
    selectedQuality = targetQuality;
    qualitySelect.value = targetQuality;
    setText(defaultFpsOption, defaultFpsLabel());
    if (qualityChanged) qualitySelect.dispatchEvent(new Event("change"));
    requestedFps = SHARE_FPS_OPTIONS.includes(targetFps) || targetFps === 30 ? targetFps : 30;
    syncFpsGates();
  };

  syncFpsGates();
  appendChildren(row, qualitySelect, fpsSelect);
  wrap.appendChild(row);
  wrap.appendChild(createElement("div", { class: "ssp-hint" }, t("picker.qualityHint")));
  if (fps120Hint !== null) wrap.appendChild(fps120Hint);

  return {
    el: wrap,
    getQuality: () => selectedQuality,
    getFps: () => selectedFps,
    syncFpsGates,
    applyModePreset,
  };
}
