/**
 * ScreenSharePicker — the "ask before you share" dialog (design state 12).
 *
 * Screens/Applications tabs with a live thumbnail per source, a quality
 * override and Go Live. Nothing is captured before Go Live: the caller starts
 * the capture after this resolves.
 *
 * Wayland has no enumerable sources: the system portal owns the source choice
 * and the consent, so `portal: true` shows only the Quality step and
 * resolves `"portal"` for the host to hand to the portal.
 *
 * Linux shares other apps' sound when the host can (`audioAvailable`): the
 * Audio option is a Share audio switch, else a note.
 *
 * On the web path (Windows) the OS picker owns the source and the audio
 * switch, so `osPicker: true` shows only the Quality step and resolves
 * `"os"`; the caller opens the OS picker after it. On Windows, when the host
 * can capture one app's sound (`appAudioAvailable`), the step also has a
 * "Share the app's sound" switch (on by default, like Linux's Share audio):
 * a shared window then carries its app's sound, which Chromium's picker never
 * offers for a window.
 *
 * Built on `createModal` (role, focus trap, Escape, focus restore); copy lives
 * in the `voice` catalog.
 *
 * Registered from the UI side (`MainPage` -> `screenPickerSlot.ts`) and loaded
 * on demand; the native picker adapter is a lower layer and may not import
 * this component directly.
 */

import { createElement, appendChildren } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { createModal, type ModalInstance } from "@lib/ui/modalFactory";
import type { NativeVoiceScreenSource } from "../../platform/contracts/nativeVoice";
import { voiceText as t } from "../../i18n/voice";
import { desktop } from "../../platform/desktop";
import { getScreenShareMode, type ScreenShareMode, type StreamQuality } from "./screenShare";
import { buildAudioNote, buildAudioSwitch } from "./screenSharePickerAudio";
import { isDeckDesktop } from "@lib/ui/deckMode";
import { decorateSharePicker } from "./screenSharePickerDeck";
import { buildQualityControls, buildStreamModeControl } from "./screenSharePickerMode";
import { refreshThumbnails } from "./screenSharePickerRefresh";

export interface ScreenSharePick {
  /** The host source id, "portal" on Wayland, or "os" on the web path. */
  source: string;
  quality: StreamQuality;
  fps: number;
  mode?: ScreenShareMode;
  /** Present only when the Share audio switch was offered: whether it was on. */
  audio?: boolean;
}

export interface ScreenSharePickerOptions {
  /** Enumerated sources. Empty on Wayland, where the portal picks. */
  readonly sources: readonly NativeVoiceScreenSource[];
  /** True on Wayland: the portal owns the source choice and the consent. */
  readonly portal: boolean;
  /** True on the web path: the OS picker that opens next owns the source
   *  and the audio choice. */
  readonly osPicker?: boolean;
  readonly cancelled?: () => boolean; // true once this share attempt ended: do not open
  /** True for Change source on a live share: its quality and audio stay as
   *  they are, so only the source is picked. */
  readonly sourceOnly?: boolean;
  /** True on Linux when the host can capture other applications' sound
   *  (`NativeVoiceScreenSources.audio`): the Audio option is a switch. */
  readonly audioAvailable?: boolean;
  readonly defaultQuality: StreamQuality;
  readonly defaultFps: number;
  readonly defaultMode?: ScreenShareMode;
  /** Fresh pictures of the listed sources while the dialog is open (Windows). */
  readonly refresh?: () => Promise<readonly NativeVoiceScreenSource[] | null>;
}

/** Resolve the source to share, or null when the user closed the dialog. On
 *  the Windows web path the dialog waits for the host to say whether it can
 *  capture one app's sound (a host that cannot say counts as no); everywhere
 *  else it opens at once. */
export function showScreenSharePicker(
  opts: ScreenSharePickerOptions,
): Promise<ScreenSharePick | null> {
  const webWindows =
    opts.osPicker === true && !opts.sourceOnly && /\bWindows\b/.test(navigator.userAgent);
  if (!webWindows) return openPicker(opts, false);
  return desktop.appAudio
    .available()
    .then((a) => (opts.cancelled?.() ? null : openPicker(opts, a)));
}

function buildPickerOptions(
  opts: ScreenSharePickerOptions,
  appAudio: boolean,
  callbacks: { onAudioChange: (on: boolean) => void; getSelectedSource: () => string | null },
) {
  const el = createElement("div", { class: "ssp-options" });
  const qualityCtrl = buildQualityControls({
    initialQuality: opts.defaultQuality,
    initialFps: opts.defaultFps,
    portal: opts.portal,
    osPicker: opts.osPicker === true,
    monitorHz: () => {
      const id = callbacks.getSelectedSource();
      const hz = opts.sources.find((s) => s.id === id)?.refreshHz;
      return hz !== undefined && hz !== null && hz > 0 ? hz : null;
    },
  });
  const modeCtrl = buildStreamModeControl(opts.defaultMode ?? getScreenShareMode(), (mode) => {
    qualityCtrl.applyModePreset(mode);
  });
  el.appendChild(modeCtrl.el);
  if (appAudio) {
    el.appendChild(
      buildAudioSwitch(callbacks.onAudioChange, {
        label: t("picker.shareAppAudio"),
        hint: t("picker.shareAppAudioHint"),
      }),
    );
  }
  if (opts.osPicker !== true) {
    el.appendChild(
      opts.audioAvailable === true
        ? buildAudioSwitch(callbacks.onAudioChange, {
            label: t("picker.shareAudio"),
            // X11 knows which app owns a window; the portal does not say.
            hint: t(opts.portal ? "picker.shareAudioHint" : "picker.shareAudioHintWindow"),
          })
        : buildAudioNote(),
    );
  }
  el.appendChild(qualityCtrl.el);
  return { el, qualityCtrl, modeCtrl };
}

function buildFooterAndWireGoLive(
  opts: ScreenSharePickerOptions,
  appAudio: boolean,
  getSelection: () => {
    source: string | null;
    audio: boolean;
    qualityCtrl: ReturnType<typeof buildQualityControls> | null;
    modeCtrl: ReturnType<typeof buildStreamModeControl> | null;
  },
  onAccept: (pick: ScreenSharePick) => void,
  onCancel: () => void,
): { footer: HTMLDivElement; goLive: HTMLButtonElement } {
  const footer = createElement("div", { class: "modal-footer" });
  const cancel = createElement(
    "button",
    { class: "btn-modal-cancel", type: "button" },
    t("picker.cancel"),
  );
  const goLive = createElement("button", {
    class: "btn-modal-save ssp-go",
    type: "button",
    "data-testid": "screen-share-go-live",
  });
  goLive.appendChild(createIcon("monitor", 16));
  goLive.appendChild(document.createTextNode(t("picker.goLive")));
  appendChildren(footer, cancel, goLive);
  const hasAudioSwitch =
    opts.sourceOnly !== true &&
    (appAudio || (opts.audioAvailable === true && opts.osPicker !== true));
  goLive.addEventListener("click", () => {
    const sel = getSelection();
    if (sel.source === null) return;
    onAccept({
      source: sel.source,
      quality: sel.qualityCtrl?.getQuality() ?? opts.defaultQuality,
      fps: sel.qualityCtrl?.getFps() ?? opts.defaultFps,
      ...(sel.modeCtrl === null ? {} : { mode: sel.modeCtrl.getMode() }),
      ...(hasAudioSwitch ? { audio: sel.audio } : {}),
    });
  });
  cancel.addEventListener("click", onCancel);
  return { footer, goLive };
}

/** `appAudio`: offer the "Share the app's sound" switch (Windows web path). */
function nextCardIndex(key: string, current: number, count: number): number {
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowRight" || key === "ArrowDown") return (current + 1) % count;
  return (current - 1 + count) % count;
}

function buildSourceCard(
  source: NativeVoiceScreenSource,
  thumbnails: ReadonlyMap<string, string | null>,
  onSelect: (id: string) => void,
): HTMLButtonElement {
  const card = createElement("button", {
    class: "ssp-source",
    type: "button",
    role: "radio",
    "aria-checked": "false",
    tabindex: "-1",
    "data-source-id": source.id,
  });
  const kind = source.kind === "screen" ? t("picker.screen") : t("picker.window");
  card.setAttribute("aria-label", t("picker.shareLabel", { name: `${kind}: ${source.title}` }));
  const thumb = createElement("span", { class: "ssp-thumb" });
  const picture = thumbnails.get(source.id) ?? source.thumbnail;
  if (picture !== null) {
    thumb.appendChild(createElement("img", { src: picture, alt: "" }));
  } else {
    thumb.appendChild(createElement("span", { class: "ssp-nothumb" }, t("picker.noPreview")));
  }
  const title = createElement("span", { class: "ssp-title" }, source.title);
  const sub = createElement("span", { class: "ssp-sub" }, kind);
  appendChildren(card, thumb, title, sub);
  card.addEventListener("click", () => onSelect(source.id));
  return card;
}

function buildSourceTabs(
  body: HTMLElement,
  sources: readonly NativeVoiceScreenSource[],
  thumbnails: ReadonlyMap<string, string | null>,
  onSelect: (id: string | null) => void,
): void {
  const screens = sources.filter((s) => s.kind === "screen");
  const windows = sources.filter((s) => s.kind !== "screen");
  const tablist = createElement("div", {
    class: "ssp-tabs",
    role: "tablist",
    "aria-label": t("picker.tabsLabel"),
  });
  const panel = createElement("div", {
    class: "ssp-sources",
    role: "radiogroup",
    "aria-label": t("picker.sourcesLabel"),
  });
  const tabs: Array<{
    id: "screens" | "windows";
    label: string;
    items: readonly NativeVoiceScreenSource[];
  }> = [
    { id: "screens", label: t("picker.screensTab", { count: screens.length }), items: screens },
    { id: "windows", label: t("picker.appsTab", { count: windows.length }), items: windows },
  ];
  let activeTab: "screens" | "windows" = screens.length > 0 ? "screens" : "windows";
  const tabButtons = new Map<"screens" | "windows", HTMLButtonElement>();
  /** The source last chosen in each tab, restored when the tab is shown. */
  const tabSelection = new Map<"screens" | "windows", string>();

  function selectSource(id: string): void {
    tabSelection.set(activeTab, id);
    onSelect(id);
    for (const card of panel.querySelectorAll<HTMLButtonElement>(".ssp-source")) {
      const on = card.dataset["sourceId"] === id;
      card.setAttribute("aria-checked", String(on));
      card.tabIndex = on ? 0 : -1;
    }
  }

  function renderPanel(): void {
    while (panel.firstChild) panel.removeChild(panel.firstChild);
    const items = tabs.find((tab) => tab.id === activeTab)?.items ?? [];
    if (items.length === 0) {
      panel.appendChild(createElement("p", { class: "ssp-empty" }, t("picker.tabEmpty")));
      return;
    }
    for (const source of items) {
      panel.appendChild(buildSourceCard(source, thumbnails, selectSource));
    }
  }

  function setActiveTab(id: "screens" | "windows", focus: boolean): void {
    activeTab = id;
    for (const [tabId, btn] of tabButtons) {
      const on = tabId === id;
      btn.setAttribute("aria-selected", String(on));
      btn.tabIndex = on ? 0 : -1;
    }
    renderPanel();
    const cards = [...panel.querySelectorAll<HTMLButtonElement>(".ssp-source")];
    const remembered = tabSelection.get(id);
    const shown = cards.find((c) => c.dataset["sourceId"] === remembered) ?? cards[0];
    if (shown?.dataset["sourceId"] !== undefined) selectSource(shown.dataset["sourceId"]);
    else onSelect(null);
    if (focus) tabButtons.get(id)?.focus();
  }

  for (const tab of tabs) {
    const btn = createElement("button", {
      class: "ssp-tab",
      type: "button",
      role: "tab",
      "aria-selected": "false",
      tabindex: "-1",
      id: `screen-share-tab-${tab.id}`,
    });
    btn.appendChild(document.createTextNode(tab.label));
    btn.addEventListener("click", () => setActiveTab(tab.id, false));
    tabButtons.set(tab.id, btn);
    tablist.appendChild(btn);
  }

  tablist.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    setActiveTab(activeTab === "screens" ? "windows" : "screens", true);
  });

  panel.addEventListener("keydown", (e: KeyboardEvent) => {
    // i18n-exempt: KeyboardEvent.key values, wire identifiers, never displayed
    const keys = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"];
    if (!keys.includes(e.key)) return;
    const cards = [...panel.querySelectorAll<HTMLButtonElement>(".ssp-source")];
    if (cards.length === 0) return;
    e.preventDefault();
    const current = cards.findIndex((c) => c.getAttribute("aria-checked") === "true");
    const target = cards[nextCardIndex(e.key, current, cards.length)]!;
    target.click();
    target.focus();
  });

  body.appendChild(tablist);
  body.appendChild(panel);
  setActiveTab(activeTab, false);
}

function buildSourceSection(
  body: HTMLElement,
  opts: ScreenSharePickerOptions,
  thumbnails: ReadonlyMap<string, string | null>,
  onSelect: (id: string | null) => void,
): void {
  if (opts.osPicker === true) {
    const windows = /\bWindows\b/.test(navigator.userAgent);
    const key = windows ? "picker.windowsNote" : "picker.browserNote";
    body.appendChild(createElement("p", { class: "ssp-portal" }, t(key)));
    onSelect("os");
    return;
  }
  if (opts.portal) {
    body.appendChild(createElement("p", { class: "ssp-portal" }, t("picker.portalNote")));
    // The portal's dialog is the source choice, so a source id is fixed.
    onSelect("portal");
    return;
  }
  if (opts.sources.length === 0) {
    body.appendChild(createElement("p", { class: "ssp-empty" }, t("picker.none")));
    return;
  }
  buildSourceTabs(body, opts.sources, thumbnails, onSelect);
}

function openPicker(
  opts: ScreenSharePickerOptions,
  appAudio: boolean,
): Promise<ScreenSharePick | null> {
  return new Promise((resolve) => {
    let picked: ScreenSharePick | null = null;

    const content = createElement("div", { class: "screen-share-picker" });
    /** Each source's newest picture, so a tab shown again keeps it. */
    const thumbnails = new Map(opts.sources.map((s) => [s.id, s.thumbnail]));

    const header = createElement("div", { class: "modal-header" });
    header.appendChild(createElement("h3", { id: "screen-share-picker-title" }, t("picker.title")));
    content.appendChild(header);

    let selectedSource: string | null = null;
    /** Re-applies the frame-rate gates; set once the Quality step is built. */
    let syncFpsGates: (() => void) | null = null;
    let selectedAudio = true;
    /** Set once the footer is built; the source list is built first, so a
     *  source pre-selection before then is a safe no-op. */
    let goLive: HTMLButtonElement | null = null;

    /** Go Live stays disabled until a source is chosen. */
    function updateGoLive(): void {
      if (goLive !== null) goLive.disabled = selectedSource === null;
    }

    // ---- Source list (X11) or portal note (Wayland) ------------------------
    const body = createElement("div", { class: "modal-body" });
    buildSourceSection(body, opts, thumbnails, (id) => {
      selectedSource = id;
      syncFpsGates?.();
      updateGoLive();
    });

    // ---- Options: stream mode + audio + quality ----------------------------
    const builtOptions =
      opts.sourceOnly === true
        ? null
        : buildPickerOptions(opts, appAudio, {
            onAudioChange: (on) => {
              selectedAudio = on;
            },
            getSelectedSource: () => selectedSource,
          });
    if (builtOptions !== null) {
      syncFpsGates = builtOptions.qualityCtrl.syncFpsGates;
      syncFpsGates();
      body.appendChild(builtOptions.el);
    }
    const qualityCtrl = builtOptions?.qualityCtrl ?? null;
    const modeCtrl = builtOptions?.modeCtrl ?? null;
    content.appendChild(body);

    // ---- Footer -------------------------------------------------------------
    let modal: ModalInstance | null = null;
    const close = (): void => {
      modal?.close();
    };
    const builtFooter = buildFooterAndWireGoLive(
      opts,
      appAudio,
      () => ({ source: selectedSource, audio: selectedAudio, qualityCtrl, modeCtrl }),
      (result) => {
        picked = result;
        close();
      },
      close,
    );
    goLive = builtFooter.goLive;
    content.appendChild(builtFooter.footer);
    updateGoLive();
    const initialQuality = qualityCtrl?.getQuality() ?? opts.defaultQuality;
    const undecorate = isDeckDesktop()
      ? decorateSharePicker(content, { quality: initialQuality, sourceOnly: opts.sourceOnly })
      : null;
    const stopRefresh = refreshThumbnails(content, opts, thumbnails);

    modal = createModal({
      content,
      ariaLabelledBy: "screen-share-picker-title",
      overlayAttrs: { "data-testid": "screen-share-picker" },
      onClose: () => {
        stopRefresh?.();
        undecorate?.();
        resolve(picked);
      },
    });
    // The shared .modal is a fixed 440px; widen it so the source grid fits.
    modal.modal.style.width = "min(720px, 92vw)";

    // Prefer source cards when listed, else quality select so Deck/Classic focus stays predictable.
    const firstInteractive = content.querySelector<HTMLElement>(
      ".ssp-source, .ssp-select, button, select",
    );
    firstInteractive?.focus();
  });
}
