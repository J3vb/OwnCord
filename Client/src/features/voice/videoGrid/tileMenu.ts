/**
 * The context menu on a video tile (right-click, the Menu key or Shift+F10).
 * A remote tile gets the person's menu: Profile, Message, the stream's volume
 * (screen-share audio, 0-100 %) and the person's voice volume (mic, 0-200 %),
 * kept apart and labelled apart, local Mute, Focus, Full screen, Pop out,
 * Stop watching and, where the server allows it, voice moderation. Your own
 * camera tile gets a small one: Hide my camera and Turn off camera. In the
 * grid both menus end with Size and Pin rows. Same
 * keyboard model and dismissal as the voice-roster volume menu
 * (channel-sidebar/volumeMenu.ts), whose Mute and moderation rows it reuses.
 */

import { createElement, setText, appendChildren } from "@lib/dom";
import { createMenuItem, openMenuShell, setMenuItemLabel } from "@lib/ui/contextMenu";
import { createIcon, type IconName } from "@lib/icons";
import {
  getScreenshareAudioMuted,
  getScreenshareAudioVolume,
  getUserLocalMute,
  setUserLocalMute,
  getUserVolume,
  muteScreenshareAudio,
  setScreenshareAudioVolume,
  setUserVolume,
} from "../livekitSession";
import type { TileConfig } from "./VideoGrid";
import {
  appendVoiceModeration,
  createLocalMuteItem,
  type VoiceModMenuOptions,
} from "../../channels/sidebar/volumeMenu";
import { voiceText as t } from "../../../i18n/voice";
import { isAndroidApp } from "@lib/hostOs";
import { appendArrangeRows, type TileMenuArrange } from "./tileArrange";

export interface TileMenuOptions {
  readonly x: number;
  readonly y: number;
  /** The person's display name. */
  readonly name: string;
  readonly config: TileConfig;
  /** The document the tile is in (the call's pop-out window's, or the app's). */
  readonly doc?: Document;
  /** The tile's lifetime: the menu closes when its tile is removed. */
  readonly signal: AbortSignal;
  /** The tiles' own sliders show the same settings; keep them in step. */
  readonly onVolumeChange: (isScreenshare: boolean, volume: number, muted: boolean) => void;
  /** Whether the stream plays here, or shows its Watch cover. */
  readonly watching: boolean;
  readonly onStopWatching: () => void;
  readonly onWatch: () => void;
  /** Focus (pin the tile, the others Small), full screen and pop out for this
   *  tile, in their state now. */
  readonly view: TileMenuView;
  /** Size and Pin rows, except on a full-screen tile. */
  readonly arrange?: TileMenuArrange;
  /** The person's own actions; each row is left out without its handler. */
  readonly person?: TileMenuPerson;
  /** The Focus row's words, in place of Focus and Back to grid. */
  readonly focusWords?: TileFocusWords;
  /** Run once the menu is up, and once it has gone by any path. */
  readonly onOpened?: () => void;
  readonly onClosed?: () => void;
}

export interface TileFocusWords {
  readonly focus: string;
  readonly back: string;
}

export interface TileMenuView {
  readonly focused: boolean;
  readonly fullscreen: boolean;
  readonly poppedOut: boolean;
  readonly onFocus: () => void;
  readonly onFullscreen: () => void;
  readonly onPopout: () => void;
}

export interface TileMenuPerson {
  readonly onProfile?: () => void;
  readonly onMessage?: () => void;
  /** As the voice roster's menu: the section, or why it is unavailable. */
  readonly moderation?: VoiceModMenuOptions | string;
}

export interface SelfTileMenuOptions {
  readonly x: number;
  readonly y: number;
  readonly doc?: Document;
  readonly signal: AbortSignal;
  /** Hide my camera, where the call view's "Show my camera" toggle applies. */
  readonly onHide?: () => void;
  /** Turn off camera; `cameraLocked` greys it with that reason. */
  readonly onCameraOff?: () => void;
  readonly cameraLocked?: string | null;
  /** Size and Pin rows, except on a full-screen tile. */
  readonly arrange?: TileMenuArrange;
  readonly onOpened?: () => void;
  readonly onClosed?: () => void;
}

/** What `openMenu` reports to the control that opened it. */
type MenuHooks = Pick<TileMenuOptions, "onOpened" | "onClosed">;

function volumeRow(
  label: string,
  sliderLabel: string,
  kind: "stream" | "voice",
  max: number,
  value: number,
  onInput: (value: number) => void,
): { readonly rows: HTMLElement[]; readonly set: (value: number) => void } {
  const heading = createElement("div", { class: "context-menu-label" }, label);
  const row = createElement("div", { class: "context-menu-range" });
  const slider = createElement("input", {
    type: "range",
    min: "0",
    max: String(max),
    value: String(value),
    "aria-label": sliderLabel,
    "aria-valuetext": t("tile.percent", { percent: value }),
    "data-menu-volume": kind,
  });
  const out = createElement("span", { class: "slider-val" }, t("tile.percent", { percent: value }));
  const show = (v: number): void => {
    const text = t("tile.percent", { percent: v });
    setText(out, text);
    slider.setAttribute("aria-valuetext", text);
  };
  slider.addEventListener("input", () => {
    const v = Number(slider.value);
    show(v);
    onInput(v);
  });
  appendChildren(row, slider, out);
  return {
    rows: [heading, row],
    set: (v) => {
      slider.value = String(v);
      show(v);
    },
  };
}

/** One action row, led by `icon`, that closes the menu before it runs. */
function actionItem(
  label: string,
  action: string,
  icon: IconName,
  close: () => void,
  run: () => void,
): HTMLElement {
  const item = createMenuItem(label, "context-menu-item", { icon });
  item.setAttribute("data-action", action);
  item.addEventListener("click", () => {
    close();
    run();
  });
  return item;
}

const sep = (): HTMLElement => createElement("div", { class: "context-menu-sep" });

/** The tile's menu in the shared shell (inside the full-screen element when
 *  there is one), closed by a click outside or when its tile goes. `build`
 *  fills it. */
function openMenu(
  x: number,
  y: number,
  label: string,
  signal: AbortSignal,
  build: (menu: HTMLElement, close: () => void) => void,
  doc: Document = document,
  hooks: MenuHooks = {},
): void {
  openMenuShell({
    x,
    y,
    className: "video-tile-menu",
    attrs: { "aria-label": label },
    signal,
    // A long menu in a small window scrolls rather than running off the bottom.
    fit: "scroll",
    doc,
    ...(hooks.onClosed === undefined ? {} : { onClosed: hooks.onClosed }),
    build: (menu, close) => {
      build(menu, close);
      hooks.onOpened?.();
    },
  });
}

/** Your own camera tile's menu. Nothing opens when it would be empty. */
export function showSelfTileMenu(opts: SelfTileMenuOptions): void {
  const { onHide, onCameraOff, arrange } = opts;
  const locked = opts.cameraLocked ?? null;
  // Nothing to offer: no size rows (full screen) and no camera row
  // that works. A menu with only a greyed row could not take focus or close
  // by keyboard.
  if (
    arrange === undefined &&
    onHide === undefined &&
    (onCameraOff === undefined || locked !== null)
  )
    return;
  openMenu(
    opts.x,
    opts.y,
    t("tile.selfMenu"),
    opts.signal,
    (menu, close) => {
      if (onHide !== undefined) {
        menu.append(actionItem(t("tile.hideMyCamera"), "hide-self", "eye-off", close, onHide));
      }
      if (onCameraOff !== undefined) {
        const off = actionItem(
          t("widget.control.cameraOff"),
          "camera-off",
          "camera-off",
          close,
          onCameraOff,
        );
        if (locked !== null) {
          (off as HTMLButtonElement).disabled = true;
          off.classList.add("disabled");
          off.title = locked;
        }
        menu.append(off);
      }
      if (arrange !== undefined) {
        if (menu.childElementCount > 0) menu.append(sep());
        appendArrangeRows(menu, arrange, close);
      }
    },
    opts.doc,
    opts,
  );
}

export function showTileMenu(opts: TileMenuOptions): void {
  openMenu(
    opts.x,
    opts.y,
    opts.name,
    opts.signal,
    (menu, close) => buildTileMenu(menu, opts, close),
    opts.doc,
    opts,
  );
}

/** Focus, full screen and, where there is more than one window, Pop out. */
function appendViewRows(
  menu: HTMLElement,
  view: TileMenuView,
  closeMenu: () => void,
  words: TileFocusWords = { focus: t("tile.focus"), back: t("tile.backToGrid") },
): void {
  menu.append(
    actionItem(
      view.focused ? words.back : words.focus,
      "focus",
      view.focused ? "layout-grid" : "square-user",
      closeMenu,
      view.onFocus,
    ),
    actionItem(
      view.fullscreen ? t("tile.exitFullscreen") : t("tile.fullscreen"),
      "fullscreen",
      view.fullscreen ? "minimize" : "maximize",
      closeMenu,
      view.onFullscreen,
    ),
  );
  // The Android app has one window, so there is nothing to pop out to.
  if (!isAndroidApp()) {
    menu.append(
      actionItem(
        view.poppedOut ? t("tile.popIn") : t("tile.popOut"),
        "popout",
        view.poppedOut ? "pop-in" : "external-link",
        closeMenu,
        view.onPopout,
      ),
    );
  }
}

function buildTileMenu(menu: HTMLElement, opts: TileMenuOptions, closeMenu: () => void): void {
  const { config, name, view, person } = opts;
  const id = config.audioUserId;

  if (person?.onProfile !== undefined) {
    menu.append(actionItem(t("tile.profile"), "profile", "user", closeMenu, person.onProfile));
  }
  if (person?.onMessage !== undefined) {
    menu.append(
      actionItem(t("tile.message"), "message", "message-square", closeMenu, person.onMessage),
    );
  }
  if (menu.childElementCount > 0) menu.append(sep());

  if (config.isScreenshare) {
    let muted = getScreenshareAudioMuted(id);
    const start = muted ? 0 : Math.round(getScreenshareAudioVolume(id) * 100);
    const muteItem = createMenuItem(
      muted ? t("tile.unmuteStream") : t("tile.muteStream"),
      "context-menu-item",
      { icon: muted ? "volume-2" : "volume-x" },
    );
    /** Mute stream leads with volume-x, Unmute stream with volume-2. */
    function showStreamMute(): void {
      setMenuItemLabel(muteItem, muted ? t("tile.unmuteStream") : t("tile.muteStream"));
      muteItem
        .querySelector(":scope > .menu-item-icon")
        ?.replaceChildren(createIcon(muted ? "volume-2" : "volume-x", 16));
    }
    const stream = volumeRow(
      t("tile.menuStream"),
      t("tile.streamVolume", { name }),
      "stream",
      100,
      start,
      (v) => {
        muted = v === 0;
        muteScreenshareAudio(id, muted);
        setScreenshareAudioVolume(id, v / 100);
        showStreamMute();
        opts.onVolumeChange(true, v, muted);
      },
    );
    menu.append(...stream.rows);
    muteItem.addEventListener("click", () => {
      muted = !muted;
      let volume = Math.round(getScreenshareAudioVolume(id) * 100);
      if (!muted && volume === 0) {
        volume = 100;
        setScreenshareAudioVolume(id, 1);
      }
      muteScreenshareAudio(id, muted);
      opts.onVolumeChange(true, volume, muted);
      closeMenu();
    });
    menu.append(muteItem, sep());
  }

  const voice = volumeRow(
    t("tile.menuVoice", { name }),
    t("tile.voiceVolume", { name }),
    "voice",
    200,
    getUserVolume(id),
    (v) => {
      setUserVolume(id, v);
      // Raising the level unmutes, as the sidebar and tile sliders do.
      if (v > 0 && getUserLocalMute(id)) setUserLocalMute(id, false);
      localMute.sync();
      opts.onVolumeChange(false, v, v === 0 || getUserLocalMute(id));
    },
  );
  // Unchecking Mute on a user at 0 % brings them back at 100 %.
  const localMute = createLocalMuteItem(
    id,
    () => {
      voice.set(100);
      opts.onVolumeChange(false, 100, false);
    },
    "volume-x",
  );
  menu.append(...voice.rows, localMute.item, sep());

  appendViewRows(menu, view, closeMenu, opts.focusWords);
  if (opts.arrange !== undefined) appendArrangeRows(menu, opts.arrange, closeMenu);
  menu.append(
    opts.watching
      ? actionItem(
          t("tile.stopWatching"),
          "stop-watching",
          "eye-off",
          closeMenu,
          opts.onStopWatching,
        )
      : actionItem(t("tile.watchStream"), "watch", "eye", closeMenu, opts.onWatch),
  );

  if (person?.moderation !== undefined) {
    appendVoiceModeration(menu, person.moderation, closeMenu, true);
  }
}
