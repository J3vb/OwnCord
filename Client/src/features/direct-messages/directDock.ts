/**
 * The Command Deck's Direct dock: the labelled Direct button at the end of the
 * status bar and the Direct panel it opens above itself. While the dock is on
 * screen (`directDocked`), the server tree leaves its Direct folder out, so
 * every DM lives behind this one button.
 *
 * The panel is built on open and destroyed on close. Esc, a click outside it,
 * the button again, picking a conversation, "+" and opening People or Message
 * requests close it. A row's menu, the leave prompt and other dialogs it opens
 * sit outside it, so a click or Esc there leaves it open.
 *
 * With Developer mode on, the open chats' tabs sit left of the button, and
 * picking a conversation in the panel gives it a tab.
 */
import { Disposable } from "@lib/disposable";
import { createElement } from "@lib/dom";
import { onPrefChange } from "@lib/prefs/preferences";
import { createStore } from "@lib/store";
import { isImeCommit } from "@lib/text/ime";
import { placePopover } from "@lib/ui/deckPlacement";
import { displayedDialogs, isDisplayed } from "@lib/ui/dialogOpen";
import { createDirectButton } from "./directButton";
import { createDirectPanel, type DirectPanel } from "./directPanel";
import type { DmFolderOptions } from "./dmFolder";
import { isDeveloperMode } from "../developer-mode/developerTools";
import { createDmTabRow, type DmTabRow } from "./dmTabs/dmTabRow";
import { openTab } from "./dmTabs/openTabs";

/** `by` is the dock that set it on: a dock torn down after its replacement mounted leaves it on. */
const docked = createStore<{ readonly on: boolean; readonly by: object | null }>({
  on: false,
  by: null,
});

/** Whether the dock is on screen, which takes the Direct folder out of the tree. */
export const directDocked = {
  get: (): boolean => docked.getState().on,
  subscribe: (onChange: (on: boolean) => void): (() => void) =>
    docked.subscribeSelector((s) => s.on, onChange),
};

/** Layers the panel opens that are not inside it: menus and dialogs. */
const LAYERS = '.context-menu, .modal-overlay, [aria-modal="true"]';

/** A menu or dialog on screen takes Esc first; a mounted but hidden one (closed Settings) does not. */
function layerOnScreen(): boolean {
  const menus = Array.from(document.querySelectorAll<HTMLElement>(".context-menu"));
  return displayedDialogs().length > 0 || menus.some(isDisplayed);
}

export interface DirectDockInput {
  /** The DM rows' actions, read at each open. */
  readonly options: () => DmFolderOptions;
  /** The element whose top the panel sits above (the status bar). */
  readonly base: () => Element | null;
  readonly owner: Disposable;
}

export interface DirectDock {
  /** The dock: a status bar item holding the button, and the panel while open. */
  readonly element: HTMLElement;
  readonly isOpen: () => boolean;
  /** Close the panel; `restoreFocus` puts the focus back on the button. */
  readonly close: (restoreFocus?: boolean) => void;
  /** Mark the dock on screen or not; off closes the panel. */
  readonly setDocked: (on: boolean) => void;
}

export function createDirectDock(input: DirectDockInput): DirectDock {
  const { owner } = input;
  const element = createElement("div", { class: "deck-direct-dock" });
  let panel: DirectPanel | null = null;
  /** Ends the open panel's document listeners. */
  let openScope: Disposable | null = null;

  const button = createDirectButton({
    root: element,
    revealSidebar: undefined,
    owner,
    onOpen: (_button, viaKeyboard) => (panel === null ? open(viaKeyboard) : close()),
  });
  button.dataset.testid = "deck-direct-dock";
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", "false");
  element.appendChild(button);

  let onScreen = false;
  let tabs: DmTabRow | null = null;
  /** The tabs follow Developer mode while the dock is on screen. */
  function placeTabs(): void {
    const want = onScreen && isDeveloperMode() && !owner.signal.aborted;
    if (want && tabs === null) {
      tabs = createDmTabRow({
        onSelect: (dm) => {
          close();
          input.options().onSelectDm(dm);
        },
      });
      element.insertBefore(tabs.element, button);
    } else if (!want && tabs !== null) {
      tabs.destroy();
      tabs = null;
    }
    element.classList.toggle("has-tabs", tabs !== null);
  }
  onPrefChange(["developerMode"], placeTabs, owner.signal);

  function place(): void {
    if (panel === null) return;
    const el = panel.element;
    const base = input.base() ?? button;
    const spot = placePopover(
      button.getBoundingClientRect(),
      el.offsetWidth,
      { width: window.innerWidth, height: window.innerHeight },
      base.getBoundingClientRect().top,
    );
    el.style.left = `${spot.left}px`;
    el.style.bottom = `${spot.bottom}px`;
    el.style.maxHeight = `${spot.maxHeight}px`;
  }

  function onPointerDown(e: Event): void {
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (element.contains(target) || target.closest(LAYERS) !== null) return;
    close();
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (e.key !== "Escape" || e.defaultPrevented || isImeCommit(e)) return;
    if (layerOnScreen()) return;
    e.preventDefault();
    const active = document.activeElement;
    close(active !== null && element.contains(active));
  }

  const focusInside = (): boolean => {
    const active = document.activeElement;
    return active !== null && element.contains(active) && active !== button;
  };

  /** The actions with the panel closed first, so each lands on the page, not in it. */
  function closingActions(): DmFolderOptions {
    const opts = input.options();
    return {
      ...opts,
      onSelectDm: (dm) => {
        // A keyboard pick loses its row with the panel: the focus returns to the button.
        close(focusInside());
        if (tabs !== null) openTab(dm.channelId);
        opts.onSelectDm(dm);
      },
      onNewDm: () => {
        close(true);
        opts.onNewDm();
      },
      onOpenView: (id) => {
        close(focusInside());
        opts.onOpenView?.(id, button);
      },
    };
  }

  /** Opened from the keyboard, the focus lands in the search box; a pointer open leaves it,
   *  so a touch screen raises no keyboard. */
  function open(viaKeyboard: boolean): void {
    if (panel !== null || owner.signal.aborted) return;
    panel = createDirectPanel(closingActions(), tabs !== null);
    element.appendChild(panel.element);
    button.setAttribute("aria-expanded", "true");
    openScope = new Disposable();
    const signal = openScope.signal;
    document.addEventListener("pointerdown", onPointerDown, { signal, capture: true });
    document.addEventListener("keydown", onKeyDown, { signal });
    window.addEventListener("resize", place, { signal });
    place();
    if (viaKeyboard) panel.focusFirst();
  }

  function close(restoreFocus = false): void {
    openScope?.destroy();
    openScope = null;
    if (panel === null) return;
    panel.destroy();
    panel = null;
    button.setAttribute("aria-expanded", "false");
    if (restoreFocus) button.focus();
  }

  function setDocked(on: boolean): void {
    if (!on) close();
    onScreen = on;
    const self = element;
    docked.setState((s) => {
      if (on) return { on: true, by: self };
      return s.by === self ? { on: false, by: null } : s;
    });
    placeTabs();
  }

  owner.addCleanup(() => setDocked(false));
  return { element, isOpen: () => panel !== null, close, setDocked };
}
