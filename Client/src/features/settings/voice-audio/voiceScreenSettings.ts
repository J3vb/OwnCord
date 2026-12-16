/**
 * Screen-share defaults UI extracted from voiceOutputVideo.ts:
 * stream mode radiogroup ("Crisp Text & UI" vs "Smooth Game & Motion"),
 * screen share quality, FPS selector (15/30/60/120), backup layer toggle,
 * and Windows OS share picker toggle.
 */
import { createElement, appendChildren } from "@lib/dom";
import { SHARE_FPS_OPTIONS } from "@lib/voice/shareFps";
import { isLinuxDesktop, isWindowsDesktop } from "@lib/hostOs";
import {
  SCREEN_SHARE_BACKUP_LAYER_PREF,
  SCREEN_SHARE_CURSOR_PREF,
  SCREEN_SHARE_MODE_PREF,
  SCREEN_SHARE_WINDOWS_PICKER_PREF,
  getScreenShareBackupLayer,
  getScreenShareCursor,
  getScreenShareFps,
  getScreenShareMode,
  getScreenShareQuality,
  getUseWindowsSharePicker,
  saveScreenShareCursor,
  type ScreenShareMode,
} from "@lib/voice/videoPresets";
import { notifyActiveHostCaptureCursor } from "@lib/voice/hostCaptureMark";
import { loadPref, savePref, createToggle } from "../helpers";
import { settingsText as t } from "../../../i18n/settings";
import type { VoiceTabScope } from "./voiceTabScope";

const MODES: readonly ScreenShareMode[] = ["detail", "motion"];

function buildScreenModeGroup(
  signal: AbortSignal,
  onModeChanged: (mode: ScreenShareMode) => void,
): HTMLElement[] {
  const header = createElement(
    "div",
    { class: "settings-field-label" },
    t("voiceAudio.screenMode"),
  );
  const desc = createElement("p", { class: "setting-desc" }, t("voiceAudio.screenModeDesc"));
  const group = createElement("div", {
    class: "settings-mode-group",
    role: "radiogroup",
    "aria-label": t("voiceAudio.screenMode"),
    "data-testid": "screen-share-mode",
  });

  let current = getScreenShareMode();
  const buttons = new Map<ScreenShareMode, HTMLButtonElement>();

  for (const mode of MODES) {
    const btn = createElement("button", {
      type: "button",
      role: "radio",
      class: "settings-mode-btn",
      "data-mode": mode,
      "aria-checked": String(mode === current),
      tabindex: mode === current ? "0" : "-1",
    });
    appendChildren(
      btn,
      // i18n-exempt: catalog keys assembled from fixed ScreenShareMode union
      createElement("span", { class: "settings-mode-title" }, t(`voiceAudio.screenMode.${mode}`)),
      createElement(
        "span",
        { class: "settings-mode-desc" },
        // i18n-exempt: catalog keys assembled from fixed ScreenShareMode union
        t(`voiceAudio.screenMode.${mode}Desc`),
      ),
    );
    btn.addEventListener("click", () => select(mode, false), { signal });
    buttons.set(mode, btn);
    group.appendChild(btn);
  }

  function select(mode: ScreenShareMode, focus: boolean): void {
    if (mode !== current) {
      current = mode;
      savePref(SCREEN_SHARE_MODE_PREF, mode);
      for (const [m, btn] of buttons) {
        const active = m === mode;
        btn.setAttribute("aria-checked", String(active));
        btn.tabIndex = active ? 0 : -1;
      }
      onModeChanged(mode);
    }
    if (focus) buttons.get(mode)?.focus();
  }

  group.addEventListener(
    "keydown",
    (e: KeyboardEvent) => {
      if (
        e.key !== "ArrowLeft" &&
        e.key !== "ArrowRight" &&
        e.key !== "ArrowUp" &&
        e.key !== "ArrowDown"
      )
        return;
      e.preventDefault();
      select(current === "detail" ? "motion" : "detail", true);
    },
    { signal },
  );

  return [header, desc, group];
}

/** The "Send a backup copy" switch, read when a share starts. */
function buildBackupLayerRow(
  signal: AbortSignal,
  mode: ScreenShareMode,
): { row: HTMLDivElement; toggle: HTMLElement } {
  const row = createElement("div", { class: "setting-row", "data-testid": "screen-backup-layer" });
  const info = createElement("div", {});
  appendChildren(
    info,
    createElement("div", { class: "setting-label" }, t("voiceAudio.screenBackupLayer")),
    createElement("div", { class: "setting-desc" }, t("voiceAudio.screenBackupLayerDesc")),
  );
  const toggle = createToggle(getScreenShareBackupLayer(mode), {
    signal,
    label: t("voiceAudio.screenBackupLayer"),
    onChange: (nowOn) => savePref(SCREEN_SHARE_BACKUP_LAYER_PREF, nowOn),
  });
  appendChildren(row, info, toggle);
  return { row, toggle };
}

/** The "Capture mouse cursor" switch, applied live on Windows host shares. */
function buildScreenCursorRow(signal: AbortSignal): HTMLDivElement {
  const row = createElement("div", {
    class: "setting-row",
    "data-testid": "screen-share-cursor",
    "data-pref": SCREEN_SHARE_CURSOR_PREF,
  });
  const info = createElement("div", {});
  appendChildren(
    info,
    createElement("div", { class: "setting-label" }, t("voiceAudio.screenCursor")),
    createElement("div", { class: "setting-desc" }, t("voiceAudio.screenCursorDesc")),
  );
  appendChildren(
    row,
    info,
    createToggle(getScreenShareCursor(), {
      signal,
      label: t("voiceAudio.screenCursor"),
      onChange: (nowOn) => {
        saveScreenShareCursor(nowOn);
        notifyActiveHostCaptureCursor(nowOn);
      },
    }),
  );
  return row;
}

/** The "Use the Windows share picker" switch, read when a share starts. */
function buildWindowsPickerRow(signal: AbortSignal): HTMLDivElement {
  const row = createElement("div", {
    class: "setting-row",
    "data-testid": "screen-windows-picker",
  });
  const info = createElement("div", {});
  appendChildren(
    info,
    createElement("div", { class: "setting-label" }, t("voiceAudio.windowsSharePicker")),
    createElement("div", { class: "setting-desc" }, t("voiceAudio.windowsSharePickerDesc")),
  );
  appendChildren(
    row,
    info,
    createToggle(getUseWindowsSharePicker(), {
      signal,
      label: t("voiceAudio.windowsSharePicker"),
      onChange: (nowOn) => savePref(SCREEN_SHARE_WINDOWS_PICKER_PREF, nowOn),
    }),
  );
  return row;
}

export function mountScreenShareSettings(sc: VoiceTabScope): void {
  const initialMode = getScreenShareMode();

  sc.screenQualityGroup = sc.qualityGroup(
    t("voiceAudio.screenQuality"),
    t("voiceAudio.screenQualityDesc"),
    "screenShareQuality",
    getScreenShareQuality(initialMode),
    [
      ["low", t("voiceAudio.screenQuality.low")],
      ["medium", t("voiceAudio.screenQuality.medium")],
      ["high", t("voiceAudio.screenQuality.high")],
      ["source", t("voiceAudio.screenQuality.source")],
    ],
  );

  sc.fpsHeader = createElement("div", { class: "settings-field-label" }, t("voiceAudio.screenFps"));
  sc.fpsDesc = createElement("p", { class: "setting-desc" }, t("voiceAudio.screenFpsDesc"));
  sc.fpsSelect = createElement("select", {
    class: "form-input",
    style: "width:100%;margin-bottom:16px",
    "aria-label": t("voiceAudio.screenFps"),
  });
  sc.fpsLabels = {
    15: t("voiceAudio.fps.15"),
    60: t("voiceAudio.fps.60"),
    120: t("voiceAudio.fps.120"),
  };
  sc.fpsOptions = [
    [30, t("voiceAudio.fps.30")],
    ...SHARE_FPS_OPTIONS.map((fps): [number, string] => [fps, sc.fpsLabels[fps] ?? String(fps)]),
  ];
  sc.savedFps = getScreenShareFps(initialMode);
  for (const [value, label] of sc.fpsOptions) {
    const opt = createElement("option", { value: String(value) }, label);
    if (value === sc.savedFps) opt.setAttribute("selected", "");
    sc.fpsSelect.appendChild(opt);
  }
  sc.fpsSelect.value = String(sc.savedFps);
  sc.fpsSelect.addEventListener(
    "change",
    () => savePref("screenShareFps", Number(sc.fpsSelect.value)),
    { signal: sc.signal },
  );

  sc.fpsGroup = isLinuxDesktop()
    ? [
        sc.fpsHeader,
        sc.fpsDesc,
        createElement(
          "p",
          { class: "setting-desc", "data-testid": "screen-fps-wayland-note" },
          t("voiceAudio.screenFpsWaylandNote"),
        ),
        sc.fpsSelect,
      ]
    : [sc.fpsHeader, sc.fpsDesc, sc.fpsSelect];

  const backup = buildBackupLayerRow(sc.signal, initialMode);
  const qualitySelect = sc.screenQualityGroup.find(
    (el): el is HTMLSelectElement => el.tagName === "SELECT",
  );
  const syncModeDefaults = (nextMode: ScreenShareMode): void => {
    if (qualitySelect !== undefined) qualitySelect.value = getScreenShareQuality(nextMode);
    sc.fpsSelect.value = String(getScreenShareFps(nextMode));
    if (loadPref<boolean | null>(SCREEN_SHARE_BACKUP_LAYER_PREF, null) === null) {
      backup.toggle.setAttribute(
        "aria-checked",
        String(getScreenShareBackupLayer(nextMode, getScreenShareQuality(nextMode))),
      );
    }
  };

  if (!sc.android) {
    const modeGroup = buildScreenModeGroup(sc.signal, syncModeDefaults);
    sc.cameraCard.append(
      ...modeGroup,
      ...sc.screenQualityGroup,
      ...sc.fpsGroup,
      backup.row,
      buildScreenCursorRow(sc.signal),
    );
  }
  if (isWindowsDesktop()) sc.cameraCard.appendChild(buildWindowsPickerRow(sc.signal));
}
