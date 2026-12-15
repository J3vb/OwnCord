/**
 * The app's own title bar on Windows and Linux, where the main window has no
 * system frame (`src-tauri/src/window_frame.rs`).
 *
 * `installTitleBar` draws a slim bar above `#app` on every screen: the app
 * icon, a title, and the window buttons; the empty space drags the window and
 * a double click maximizes it. Signed in, `attachTitleBar` shows the server's
 * icon and name there, and under Command Deck it merges the bar into the Deck
 * top bar instead: the icon goes before the server name, the buttons to the
 * bar's right end, and the slim bar hides. Detaching puts everything back.
 */
import { Disposable } from "@lib/disposable";
import { createElement } from "@lib/dom";
import { isLinuxDesktop, isWindowsDesktop } from "@lib/hostOs";
import { createLogger } from "@lib/logger";
import { createWindowControls, type WindowControls } from "@lib/ui/windowControls";
import { authStore } from "@stores/auth.store";
import { desktop } from "../../platform/desktop";
import type { FrameState } from "../../platform/contracts/windowFrame";
import { windowFrameText } from "../../i18n/windowFrame";
import { createAppIcon } from "../connection/ocLogo";
import { cachedServerIcon, SERVER_ICON_CHANGED } from "../server-rail/serverIcons";

const log = createLogger("titleBar");

/** Tauri's drag attribute: "deep" drags from anywhere in the subtree but buttons and fields. */
const DRAG_ATTR = "data-tauri-drag-region";
const ICON_SIZE = 18;

interface Installed {
  readonly owner: Disposable;
  readonly bar: HTMLDivElement;
  readonly icon: HTMLSpanElement;
  readonly title: HTMLSpanElement;
  readonly controls: WindowControls;
}

interface AttachRequest {
  readonly serverHost: string;
  readonly bar?: HTMLElement;
}

let installed: Installed | null = null;
/** An attach that came before the bar was drawn (the host's answer is async). */
let pending: { readonly opts: AttachRequest; readonly owner: Disposable } | null = null;

/** The window's state as classes on <html>: the bar hides in full screen. */
function applyState(state: FrameState): void {
  const root = document.documentElement.classList;
  root.toggle("window-maximized", state.maximized);
  root.toggle("window-fullscreen", state.fullscreen);
}

/** Puts the server's icon in `slot`, or the app icon when it has none. */
function drawIcon(slot: HTMLElement, host: string | null): void {
  const cached = host === null || host === "" ? undefined : cachedServerIcon(host);
  if (cached === undefined) {
    slot.replaceChildren(createAppIcon(ICON_SIZE, "-title"));
    return;
  }
  const img = createElement("img", {
    class: "title-bar-server-icon",
    src: cached.dataUrl,
    alt: "",
    width: String(ICON_SIZE),
    height: String(ICON_SIZE),
    draggable: "false",
  });
  slot.replaceChildren(img);
}

function build(tiling: boolean): Installed {
  const owner = new Disposable();
  const icon = createElement("span", { class: "title-bar-icon" });
  drawIcon(icon, null);
  const title = createElement(
    "span",
    { class: "title-bar-title", "data-testid": "title-bar-title" },
    windowFrameText("appName"),
  );
  const controls = createWindowControls({
    frame: desktop.windowFrame,
    tiling,
    signal: owner.signal,
    onState: applyState,
  });
  const bar = createElement("div", {
    class: "title-bar",
    "data-testid": "title-bar",
    [DRAG_ATTR]: "deep",
  });
  bar.append(icon, title, controls.element);
  return { owner, bar, icon, title, controls };
}

/** Draws the title bar when the host says the window is frameless. Once per launch. */
export async function installTitleBar(): Promise<void> {
  if (installed !== null || (!isWindowsDesktop() && !isLinuxDesktop())) return;
  const info = await desktop.windowFrame.info();
  if (!info.frameless || installed !== null) return;
  try {
    installed = build(info.tiling);
    document.body.prepend(installed.bar);
    document.documentElement.classList.add("window-frameless");
    document.documentElement.classList.toggle("window-tiling", info.tiling);
  } catch (err: unknown) {
    log.error("title bar failed to build", err);
    return;
  }
  const waiting = pending;
  pending = null;
  if (waiting !== null && !waiting.owner.signal.aborted) {
    apply(installed, waiting.opts, waiting.owner);
  }
}

/** @internal Tests only: the page keeps the bar for its whole life. */
export function removeTitleBarForTest(): void {
  installed?.owner.destroy();
  installed?.bar.remove();
  installed = null;
  pending = null;
  for (const name of [
    "window-frameless",
    "window-tiling",
    "window-maximized",
    "window-fullscreen",
  ]) {
    document.documentElement.classList.remove(name);
  }
}

/** Shows `serverHost`'s icon and the server's name; under Deck, merges into `bar`.
 *  Before the bar is drawn the request waits for it. Returns the teardown, which
 *  puts the slim bar back as it was. */
export function attachTitleBar(opts: AttachRequest): () => void {
  const owner = new Disposable();
  if (installed !== null) {
    apply(installed, opts, owner);
  } else {
    const request = { opts, owner };
    pending = request;
    owner.addCleanup(() => {
      if (pending === request) pending = null;
    });
  }
  return () => owner.destroy();
}

function apply(parts: Installed, opts: AttachRequest, owner: Disposable): void {
  const redrawIcon = (): void => drawIcon(parts.icon, opts.serverHost);
  redrawIcon();
  window.addEventListener(SERVER_ICON_CHANGED, redrawIcon, { signal: owner.signal });
  owner.onStoreChange(
    authStore,
    (s) => s.serverName,
    (name: string | null) => {
      parts.title.textContent = name ?? windowFrameText("appName");
    },
  );
  parts.title.textContent = authStore.getState().serverName ?? windowFrameText("appName");
  if (opts.bar !== undefined) merge(parts, opts.bar, owner);
  owner.addCleanup(() => {
    drawIcon(parts.icon, null);
    parts.title.textContent = windowFrameText("appName");
  });
}

/** Moves the icon and the buttons into `bar` until `owner` ends. */
function merge(parts: Installed, bar: HTMLElement, owner: Disposable): void {
  const nameCell = bar.querySelector(":scope > .deck-top-name");
  if (nameCell !== null) nameCell.prepend(parts.icon);
  bar.appendChild(parts.controls.element);
  bar.setAttribute(DRAG_ATTR, "deep");
  bar.classList.add("has-window-controls");
  const root = document.documentElement.classList;
  root.add("title-bar-merged");
  parts.controls.relayout();
  owner.addCleanup(() => {
    root.remove("title-bar-merged");
    bar.classList.remove("has-window-controls");
    bar.removeAttribute(DRAG_ATTR);
    parts.bar.replaceChildren(parts.icon, parts.title, parts.controls.element);
    parts.controls.relayout();
  });
}
