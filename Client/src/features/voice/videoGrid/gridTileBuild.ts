/**
 * The video grid's tile construction, split from gridStreams.ts: the tile's
 * elements, controls, zoom, keys, menu and the self-share cover. One factory
 * per grid, sharing the grid's state and api.
 */
import { createElement, appendChildren, setOwnedTimeout } from "@lib/dom";
import { Disposable } from "@lib/disposable";
import { openMenuOnKeyboard } from "@lib/ui/contextMenu";
import { syncVideoSurface } from "@lib/voice/videoSurface";
import { bindVideoZoom } from "@lib/ui/zoomPan";
import { isPhoneLayout } from "@lib/ui/bottomSheet";
import { voiceText } from "../../../i18n/voice";
import { isAndroidApp } from "@lib/hostOs";
import type { ShareSenderSample } from "../shareSenderStats";
import { shareSource } from "../voiceWidget/shareSource";
import { shareTrackInfo } from "@lib/voice/shareTrackInfo";
import {
  STATS_POLL_MS,
  log,
  tileButton,
  type CellEntry,
  buildVolumeControls,
  isFullscreenKey,
  isSelfCamera,
} from "./gridShared";
import type { GridState, GridApi } from "./gridState";
import type { TileConfig } from "./VideoGrid";
import type { GridMenus } from "./gridMenus";
import { buildTileLabel, buildTileVideo, buildViewersBadge } from "./tileParts";
import { bindTileIdle, trackTileMenu } from "./tileIdle";

function selfChip(text: string): HTMLSpanElement {
  return createElement("span", { class: "vw-chip" }, text);
}

/** The cover's chips: the height and the rate actually sent (never the
 *  requested one: the capture can fall short of it, on a 60 Hz monitor or
 *  a busy encoder), then whether audio goes out. */
function selfChips(
  track: MediaStreamTrack | undefined,
  fps: number | null,
  audio: boolean,
): HTMLSpanElement[] {
  const chips: HTMLSpanElement[] = [];
  // Read each time: the share's quality can change while it runs. A native
  // share's track is its preview, so the host's capture height comes first.
  const shown = shareTrackInfo(track)?.height ?? track?.getSettings?.().height;
  // Plain strings: the catalog would group 1080 as "1,080".
  if (shown === undefined) return [selfChip(audioText(audio))];
  chips.push(selfChip(voiceText("tile.qualityHeight", { height: String(shown) })));
  if (fps !== null) chips.push(selfChip(voiceText("card.fps", { fps: String(Math.round(fps)) })));
  chips.push(selfChip(audioText(audio)));
  return chips;
}

function audioText(audio: boolean): string {
  return audio ? voiceText("card.audioOn") : voiceText("card.audioOff");
}

export function createGridTileBuild(st: GridState, api: GridApi, menus: GridMenus) {
  const { selfMenuOptions, tileMenuOptions } = menus;

  /** Your own share's actions: Hide preview, then Stop. */
  function selfActions(tileId: number): HTMLDivElement {
    const actions = createElement("div", { class: "video-self-actions" });
    const stop = createElement(
      "button",
      {
        type: "button",
        class: "video-self-stop",
        "aria-label": voiceText("tile.stopSharing"),
        "data-tile-control": "stop-sharing",
      },
      voiceText("card.stop"),
    );
    stop.addEventListener("click", (e) => {
      e.stopPropagation();
      st.callbacks.onStopSharing?.();
    });
    const hide = createElement(
      "button",
      { type: "button", class: "video-self-hide", "data-tile-control": "hide-preview" },
      voiceText("tile.hidePreview"),
    );
    hide.addEventListener("click", (e) => {
      e.stopPropagation();
      api.setStopped(tileId, true);
    });
    appendChildren(actions, hide, stop);
    return actions;
  }

  /** Your own screen share's tile: a compact card of what is going out (LIVE,
   *  the kind of source and its name, the format chips) with Hide preview and
   *  Stop, and below it why the share sends what it does. */
  function buildSelfCover(
    tileId: number,
    stream: MediaStream,
    hasAudio: boolean,
    signal: AbortSignal,
  ): HTMLDivElement {
    const track = stream.getVideoTracks()[0];
    const source = shareSource(track);
    const detail = createElement("div", { class: "video-self-detail vw-chips" });
    const renderDetail = (fps: number | null): void => {
      detail.replaceChildren(...selfChips(track, fps, hasAudio));
    };
    renderDetail(null);
    // Why the share sends what it does: the capture rate, what limits
    // the encoder, and which encoder. Filled once the first poll is back.
    const senderLine = createElement("div", { class: "video-self-stats" });
    senderLine.hidden = true;
    const pollSender = async (): Promise<void> => {
      let sample: ShareSenderSample | null = null;
      try {
        sample = (await st.callbacks.getLocalShareStats?.()) ?? null;
        st.infoModule ??= await import("./streamInfo");
      } catch (err) {
        log.debug("Local share stats unavailable", { tileId, err });
      }
      if (signal.aborted) return;
      renderDetail(sample?.sentFps ?? null);
      const text = st.infoModule?.senderText(sample) ?? "";
      senderLine.textContent = text;
      senderLine.title = st.infoModule?.layersText(sample) ?? "";
      senderLine.hidden = text === "";
      setOwnedTimeout(signal, () => void pollSender(), STATS_POLL_MS);
    };
    setOwnedTimeout(signal, () => void pollSender(), STATS_POLL_MS);

    const head = createElement("div", { class: "video-self-head" });
    appendChildren(
      head,
      createElement("span", { class: "vw-live-badge" }, voiceText("card.live")),
      createElement("div", { class: "video-self-title" }, source.kind),
    );
    const sub = createElement("div", { class: "video-self-sub" }, source.name ?? "");
    sub.hidden = source.name === null;
    const row = createElement("div", { class: "video-self-row" });
    appendChildren(row, detail, selfActions(tileId));
    const card = createElement("div", { class: "video-self-card" });
    appendChildren(card, head, sub, row, senderLine);
    const cover = createElement("div", { class: "video-self-cover" });
    cover.appendChild(card);
    return cover;
  }

  /** Filled by the stats poll while you watch this screen share. */
  function buildStatsChip(userId: number): HTMLElement {
    const chip = createElement("button", {
      type: "button",
      class: "video-quality",
      "aria-expanded": "false",
      "data-tile-control": "stats",
    });
    chip.hidden = true;
    chip.addEventListener("click", (e) => {
      e.stopPropagation();
      api.toggleStats(userId, chip);
    });
    return chip;
  }

  function buildTileNav(
    userId: number,
    config: TileConfig | undefined,
  ): { nav: HTMLElement; back: HTMLElement } {
    const nav = createElement("div", { class: "video-tile-nav" });
    const back = tileButton(voiceText("tile.backToGrid"), "layout-grid", "grid", () =>
      api.setFocusedTile(null),
    );
    back.hidden = true;
    nav.appendChild(back);
    // Pop out: the stream in a window of its own (togglePopout), and the
    // same control brings it back. The Android app has one window, and your
    // own screen share shows its cover, not the picture.
    const ownShare = config?.isSelf === true && config.isScreenshare;
    if (!isAndroidApp() && !ownShare) {
      const pip = tileButton(voiceText("tile.popOut"), "picture-in-picture-2", "pip", () =>
        api.togglePopout(userId),
      );
      pip.setAttribute("aria-pressed", "false");
      nav.appendChild(pip);
    }
    const fullscreen = tileButton(voiceText("tile.fullscreen"), "maximize", "fullscreen", () =>
      api.toggleFullscreen(userId),
    );
    nav.appendChild(fullscreen);
    return { nav, back };
  }

  /** A click anywhere on another tile while one is focused (not on one of its
   *  controls) focuses it instead, as the tile button does. On a phone a tap on the
   *  focused tile itself gives the focus back (a tile is focused by a tap on
   *  it, so it is unfocused the same way); an open tile menu or a pinch-zoomed
   *  picture takes the tap for itself. */
  function onTileClick(e: MouseEvent, userId: number, cell: HTMLElement): void {
    if ((e.target as Element).closest("button, input, .context-menu") !== null) return;
    if (st.focusedTileId !== null && st.focusedTileId !== userId) {
      api.setFocusedTile(userId);
      return;
    }
    if (st.focusedTileId !== userId || !isPhoneLayout()) return;
    if (api.isFullscreen(userId) || cell.classList.contains("video-zoomed")) return;
    if (api.doc().querySelector(".video-tile-menu") !== null) return;
    api.setFocusedTile(null);
  }

  /** F toggles full screen from anywhere in the tile (not while typing), a
   *  double-click too. The theatre fallback's own keys are on the document
   *  (onTheatreKey). */
  function bindFullscreenKeys(cell: HTMLElement, userId: number, signal: AbortSignal): void {
    cell.addEventListener(
      "keydown",
      (e) => {
        if (isFullscreenKey(e)) {
          e.preventDefault();
          api.toggleFullscreen(userId);
        }
      },
      { signal },
    );
    cell.addEventListener(
      "dblclick",
      (e) => {
        const skip = "button:not(.video-cell-select), input, .context-menu";
        if ((e.target as Element).closest(skip) !== null) return;
        api.toggleFullscreen(userId);
      },
      { signal },
    );
  }

  /** Remote tiles: volume, Stop watching and the tile menu. */
  function addRemoteControls(
    userId: number,
    entry: CellEntry,
    config: TileConfig,
    nav: HTMLElement,
    back: HTMLElement,
  ): void {
    const volume = buildVolumeControls(config);
    entry.applyVolume = volume.apply;
    entry.rewireVolume = volume.rewire;
    entry.volumeOverlay = volume.overlay;
    entry.el.appendChild(volume.overlay);
    nav.insertBefore(
      tileButton(voiceText("tile.stopWatching"), "eye-off", "stop", () =>
        api.setWatching(userId, false),
      ),
      back,
    );
    st.resizeObserver?.observe(entry.el);
    // Someone else's screen share: its controls show while the pointer is on it.
    if (config.isScreenshare) bindTileIdle(entry);
  }

  /** Loaded on first use: the menu opens only on a right-click or Shift+F10,
   *  so it stays out of the eager bundle. */
  function bindTileMenu(userId: number, entry: CellEntry, config: TileConfig): void {
    const cell = entry.el;
    const openMenu = (x: number, y: number, opener?: HTMLElement): void =>
      void import("./tileMenu").then((tileMenus) => {
        if (entry.listeners.signal.aborted || st.root?.contains(cell) !== true) return;
        if (config.isSelf) tileMenus.showSelfTileMenu(selfMenuOptions(x, y, userId, entry, opener));
        else
          tileMenus.showTileMenu(
            trackTileMenu(entry, tileMenuOptions(x, y, userId, entry, config, opener)),
          );
      });
    entry.openMenu = openMenu;
    cell.addEventListener(
      "contextmenu",
      (e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY);
      },
      { signal: entry.listeners.signal },
    );
    openMenuOnKeyboard(cell, openMenu, entry.listeners.signal);
  }

  function buildTile(
    userId: number,
    stream: MediaStream | null,
    config: TileConfig | undefined,
  ): CellEntry {
    const video = buildTileVideo(userId, stream);
    const cell = createElement("div", {
      class: isSelfCamera(config) ? "video-cell video-cell--self" : "video-cell",
      "data-user-id": String(userId),
      "data-stream-type": config?.isScreenshare ? "screenshare" : "camera",
    });

    // The whole tile is one real button (click, Enter, Space) that opens it
    // in focus; the tile's own controls sit above it, never inside it.
    const select = createElement("button", {
      type: "button",
      class: "video-cell-select",
      "data-tile-control": "select",
    });
    select.addEventListener("click", () => api.setFocusedTile(userId));

    const label = buildTileLabel(config);
    const viewers = config?.isScreenshare === true ? buildViewersBadge() : null;
    if (config !== undefined && !config.isSelf && config.isScreenshare) {
      label.appendChild(buildStatsChip(userId));
    }
    const { nav, back } = buildTileNav(userId, config);

    appendChildren(cell, video, select, label, nav, api.buildTileArrange(userId));
    syncVideoSurface(video);
    if (viewers !== null) cell.appendChild(viewers);
    cell.addEventListener("click", (e) => onTileClick(e, userId, cell));

    const entry: CellEntry = { el: cell, video, config, listeners: new Disposable(), name: "" };
    equipTile(userId, entry, stream, nav, back);
    return entry;
  }

  /** The tile's zoom, keys, remote controls, menu and self-share cover. */
  function equipTile(
    userId: number,
    entry: CellEntry,
    stream: MediaStream | null,
    nav: HTMLElement,
    back: HTMLElement,
  ): void {
    const { el: cell, config } = entry;
    // Your own screen share shows its cover, not the picture: nothing to zoom.
    if (config?.isSelf !== true || !config.isScreenshare) {
      entry.zoom = bindVideoZoom(cell, entry.listeners.signal, () => api.scheduleViewSync());
    }
    bindFullscreenKeys(cell, userId, entry.listeners.signal);
    api.watchTileShape(entry);
    if (config !== undefined && !config.isSelf) addRemoteControls(userId, entry, config, nav, back);
    // Your own screen share has no menu.
    if (config !== undefined && (!config.isSelf || !config.isScreenshare)) {
      bindTileMenu(userId, entry, config);
    }

    // Your own screen share: say what is going out instead of showing a
    // hall of mirrors, with Stop sharing always at hand.
    if (config?.isSelf === true && config.isScreenshare && stream !== null) {
      cell.appendChild(
        buildSelfCover(userId, stream, config.hasAudio === true, entry.listeners.signal),
      );
    }
  }

  return { buildTile, buildSelfCover };
}
