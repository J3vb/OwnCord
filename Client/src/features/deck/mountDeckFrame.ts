/**
 * Mounts the Command Deck bars around the page's `.app` row.
 *
 * Build first, attach last: every bar is built detached inside a `try`, so a
 * bar that fails to build leaves the page exactly as Classic would draw it
 * (the slots never leave the sidebar). Only once every bar exists are they
 * attached and the sidebar's slots moved in. The slots' components stay owned
 * by the SidebarArea, so the teardown here never moves them back.
 */
import { Disposable } from "@lib/disposable";
import { runningScreenLayout } from "@lib/prefs/screenLayout";
import { DECK_SLOT_MOVED } from "@lib/ui/deckPlacement";
import { PHONE_LAYOUT_QUERY } from "@lib/ui/phoneLayout";
import { createLogger } from "@lib/logger";
import { buddiesText } from "../../i18n/buddies";
import { shellText } from "../../i18n/shell";
import { createDirectButton } from "../direct-messages/directButton";
import { createDirectDock } from "../direct-messages/directDock";
import type { DmFolderOptions } from "../direct-messages/dmFolder";
import type { DmPopupDeps } from "../direct-messages/dmTabs/dmPopupDeps";
import { mountServerTabs } from "../server-rail/mountServerTabs";
import type { ServerSwitcherDeps } from "../server-rail/switcherOptions";
import { createDeckPing } from "./deckPing";
import { createDeckStatusBar } from "./deckStatusBar";
import { createDeckTopBar } from "./deckTopBar";
import { attachTitleBar } from "../window-frame/titleBar";

const log = createLogger("deck");

export interface DeckFrameInput {
  readonly root: HTMLElement;
  readonly slots: {
    readonly userBar: HTMLElement;
    readonly voiceWidget: HTMLElement;
    /** The DM rows' actions; with them, a wide window gets the status bar's Direct dock. */
    readonly direct?: () => DmFolderOptions;
  };
  readonly notify: (text: string) => void;
  /** Opens the chat search, as the Ctrl+F keybind does. */
  readonly onSearch: () => void;
  /** Opens the sidebar drawer, where the tree sits in a narrow window. */
  readonly revealSidebar?: () => void;
  /** The server switcher's inputs; the tabs are drawn when given (null in the web portal). */
  readonly serverTabs?: ServerSwitcherDeps | null;
  /** The chat header's member toggle, moved to the end of the top bar's connection cell. */
  readonly memberToggle?: HTMLButtonElement;
  /** `api.getConfig().host`: the server whose icon the merged title bar shows. */
  readonly serverHost?: string;
  /** What the Direct dock's popup chat needs, once the page has it. */
  readonly popup?: () => DmPopupDeps | null;
}

/** Writes each bar's measured height on `root`, where the overlays read it. */
function observeBars(
  root: HTMLElement,
  bars: ReadonlyMap<Element, string>,
  owner: Disposable,
): void {
  if (typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const property = bars.get(entry.target);
      const size = entry.borderBoxSize[0];
      if (property !== undefined && size !== undefined) {
        root.style.setProperty(property, `${size.blockSize}px`);
      }
    }
  });
  for (const bar of bars.keys()) observer.observe(bar);
  owner.addCleanup(() => observer.disconnect());
}

/** Where the sidebar is folded into the drawer: SidebarDrawer's width and the phone layout.
 *  Wider, the Direct folder is on screen and the button would only repeat it. */
const DRAWER_QUERY = `(max-width: 800px), ${PHONE_LAYOUT_QUERY}`;

/** Builds the Direct button and keeps it as the top bar's last child while the sidebar is
 *  folded into the drawer, and out of the bar otherwise. A button that fails to build
 *  releases what it subscribed, is logged, and leaves the bar as it was. */
function mountDirectButton(topBar: HTMLElement, input: DeckFrameInput, owner: Disposable): void {
  const child = new Disposable();
  owner.addCleanup(() => child.destroy());
  let button: HTMLButtonElement;
  try {
    button = createDirectButton({
      root: input.root,
      revealSidebar: input.revealSidebar,
      owner: child,
    });
  } catch (err: unknown) {
    child.destroy();
    log.warn("Command Deck Direct button failed to build", err);
    return;
  }
  const folded = typeof window.matchMedia === "function" ? window.matchMedia(DRAWER_QUERY) : null;
  const place = (): void => {
    if (folded === null || folded.matches) {
      topBar.appendChild(button);
      topBar.classList.add("has-deck-direct");
    } else {
      button.remove();
      topBar.classList.remove("has-deck-direct");
    }
  };
  place();
  folded?.addEventListener("change", place, { signal: child.signal });
}

/** Builds the Direct dock and keeps it as the status bar's last child while the sidebar
 *  is on screen, where it takes the Direct folder's place; folded into the drawer, the
 *  tree keeps its folder and the top bar's Direct button leads there. A dock that fails
 *  to build releases what it subscribed, is logged, and leaves the folder in the tree. */
function mountDirectDock(statusBar: HTMLElement, input: DeckFrameInput, owner: Disposable): void {
  const options = input.slots.direct;
  if (options === undefined || typeof window.matchMedia !== "function") return;
  const child = new Disposable();
  owner.addCleanup(() => child.destroy());
  let dock: ReturnType<typeof createDirectDock>;
  try {
    dock = createDirectDock({
      options,
      base: () => statusBar,
      owner: child,
      ...(input.popup === undefined ? {} : { popup: input.popup }),
    });
  } catch (err: unknown) {
    child.destroy();
    log.warn("Command Deck Direct dock failed to build", err);
    return;
  }
  const folded = window.matchMedia(DRAWER_QUERY);
  const place = (): void => {
    const on = !folded.matches;
    if (on) statusBar.appendChild(dock.element);
    else dock.element.remove();
    dock.setDocked(on);
  };
  place();
  folded.addEventListener("change", place, { signal: child.signal });
}

/** Keeps the voice widget's slot in the sidebar, under the tree, while the
 *  sidebar is on screen, and in the status bar while the sidebar is folded
 *  into the drawer or the phone layout runs, so the call controls never hide
 *  in a closed drawer. The sidebar spot is the slot's own place, the end of
 *  its parent; the teardown moves nothing back, as for the user bar. */
function placeVoiceSlot(slot: HTMLElement, statusBar: HTMLElement, owner: Disposable): void {
  const home = slot.parentElement;
  const folded = typeof window.matchMedia === "function" ? window.matchMedia(DRAWER_QUERY) : null;
  const place = (): void => {
    const inBar = home === null || folded === null || folded.matches;
    const target = inBar ? statusBar : home;
    slot.classList.toggle("deck-slot", inBar);
    if (slot.parentElement === target) return;
    // A move detaches the slot, which drops the focus of a control inside it.
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && slot.contains(active) ? active : null;
    target.appendChild(slot);
    focused?.focus();
    window.dispatchEvent(new Event(DECK_SLOT_MOVED));
  };
  place();
  folded?.addEventListener("change", place, { signal: owner.signal });
}

/** Puts the ping, the connection state and the member toggle in one group, in the
 *  connection state's grid cell. All or nothing: if the connection state is missing
 *  or the ping fails to build, nothing moves and the toggle stays in the chat header.
 *  The teardown moves nothing back, as for the slots. */
function mountTopEnd(topBar: HTMLElement, input: DeckFrameInput, owner: Disposable): void {
  const connection = topBar.querySelector(":scope > .deck-connection");
  if (connection === null) {
    log.warn("Command Deck top bar has no connection state; the member toggle stays put");
    return;
  }
  const child = new Disposable();
  owner.addCleanup(() => child.destroy());
  let group: HTMLDivElement;
  let ping: HTMLElement;
  try {
    group = document.createElement("div");
    group.className = "deck-top-end";
    group.dataset["testid"] = "deck-top-end";
    ping = createDeckPing(child);
  } catch (err: unknown) {
    child.destroy();
    log.warn("Command Deck top bar end group failed to build", err);
    return;
  }
  connection.replaceWith(group);
  group.append(ping, connection);
  const toggle = input.memberToggle;
  if (toggle !== undefined) {
    const label = buddiesText("title");
    toggle.title = label;
    toggle.setAttribute("aria-label", label);
    group.appendChild(toggle);
  }
}

/** Mounts the Deck bars when runningScreenLayout() is "deck" and returns their teardown.
 *  Returns null in Classic, and when a bar fails to build; then nothing was attached
 *  and the slots never left the sidebar. */
export function mountDeckFrame(input: DeckFrameInput): (() => void) | null {
  if (runningScreenLayout() !== "deck") return null;
  const owner = new Disposable();
  let topBar: HTMLDivElement;
  let statusBar: HTMLDivElement;
  try {
    // The top bar first: it subscribes to stores on `owner`, which a later
    // failure releases with the destroy below.
    topBar = createDeckTopBar({ onSearch: input.onSearch, owner });
    statusBar = createDeckStatusBar();
  } catch (err: unknown) {
    owner.destroy();
    log.error("Command Deck bars failed to build", err);
    input.notify(shellText("deck.fallback"));
    return null;
  }

  const { root, slots } = input;
  root.prepend(topBar);
  root.appendChild(statusBar);
  slots.userBar.classList.add("deck-slot");
  statusBar.appendChild(slots.userBar);
  placeVoiceSlot(slots.voiceWidget, statusBar, owner);
  try {
    observeBars(
      root,
      new Map([
        [topBar, "--deck-top-measured"],
        [statusBar, "--deck-status-measured"],
      ]),
      owner,
    );
  } catch (err: unknown) {
    log.warn("Command Deck bar sizes are not observed", err);
  }
  mountDirectButton(topBar, input, owner);
  mountDirectDock(statusBar, input, owner);
  mountTopEnd(topBar, input, owner);
  if (input.serverTabs !== undefined && input.serverTabs !== null) {
    mountServerTabs(input.serverTabs, topBar, owner);
  }
  // Where the window has no system frame, the top bar becomes the title bar.
  owner.addCleanup(attachTitleBar({ serverHost: input.serverHost ?? "", bar: topBar }));
  owner.addCleanup(() => {
    root.style.removeProperty("--deck-top-measured");
    root.style.removeProperty("--deck-status-measured");
  });
  return () => owner.destroy();
}
