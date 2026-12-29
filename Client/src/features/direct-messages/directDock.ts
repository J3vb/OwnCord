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
 * The open chats' tabs sit left of the button, and
 * picking a conversation in the panel gives it a tab. With the page's popup
 * inputs, a tab click or a pick opens the chat in the popup above the tab
 * (dmTabs/dmPopup.ts, loaded on first use); a pick or tab of the DM the main
 * chat shows focuses the main chat instead.
 */
import { Disposable } from "@lib/disposable";
import { createElement, setOwnedTimeout } from "@lib/dom";
import { createStore } from "@lib/store";
import { isImeCommit } from "@lib/text/ime";
import { placePopover } from "@lib/ui/deckPlacement";
import { displayedDialogs, isDisplayed } from "@lib/ui/dialogOpen";
import { createDirectButton } from "./directButton";
import { createDirectPanel, type DirectPanel, type DirectTab } from "./directPanel";
import type { DmFolderOptions } from "./dmFolder";
import { createDmTabRow, type DmTabRow } from "./dmTabs/dmTabRow";
import { openTab } from "./dmTabs/openTabs";
import type { DmPopup } from "./dmTabs/dmPopup";
import type { DmPopupDeps } from "./dmTabs/dmPopupDeps";
import { channelsStore } from "@stores/channels.store";
import type { DmChannel } from "@stores/dm.store";
import { createLogger } from "@lib/logger";

const log = createLogger("direct-dock");

/** The main chat's message box, not the popup chat's. */
function focusMainComposer(): void {
  const boxes = document.querySelectorAll<HTMLTextAreaElement>("textarea.msg-textarea");
  Array.from(boxes)
    .find((box) => box.closest(".deck-dm-popup") === null)
    ?.focus();
}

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
  /** What the popup chat needs, once the page has it; absent, a chat opens in the main chat. */
  readonly popup?: () => DmPopupDeps | null;
}

export interface DirectDock {
  /** The dock: a status bar item holding the button, and the panel while open. */
  readonly element: HTMLElement;
  readonly isOpen: () => boolean;
  /** Close the panel; `restoreFocus` puts the focus back on the button. */
  readonly close: (restoreFocus?: boolean) => void;
  /** Mark the dock on screen or not; off closes the panel. */
  readonly setDocked: (on: boolean) => void;
  /** Open the panel (or switch the open one) on `tab`. */
  readonly open: (tab?: DirectTab) => void;
}

/** The dock on screen, which the full People and Message requests pages give way to. */
let current: DirectDock | null = null;
/** Set while the panel itself asks for a full page (People's "full list"), so the
 *  open that follows is not turned back into the panel. */
let fullPageAsked = false;

/**
 * Open the Direct panel on `tab` when the dock is on screen (a wide Command Deck
 * window); false when it is not, or when the panel itself asked for the full
 * page, so the caller opens the full page.
 */
export function openDirectTab(tab: DirectTab): boolean {
  if (fullPageAsked) {
    fullPageAsked = false;
    return false;
  }
  if (current === null) return false;
  current.open(tab);
  return true;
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
  /** The tabs show while the dock is on screen. */
  function placeTabs(): void {
    const want = onScreen && !owner.signal.aborted;
    if (want && tabs === null) {
      tabs = createDmTabRow({
        onSelect: (dm) => {
          close();
          // The tab of the expanded chat folds it back.
          if (popup?.isExpanded() === true && popup.heldId() === dm.channelId) popup.minimise();
          else openChat(dm);
        },
        popup: input.popup !== undefined,
        onDrag: () => popup?.follow(),
        focusFallback: () => button,
      });
      element.insertBefore(tabs.element, button);
    } else if (!want && tabs !== null) {
      endPopup();
      tabs.destroy();
      tabs = null;
    }
    element.classList.toggle("has-tabs", tabs !== null);
  }

  let popup: DmPopup | null = null;
  /** Bumped by each chat asked for, so a popup still loading opens only the last one. */
  let popupWant = 0;

  function endPopup(): void {
    popupWant += 1;
    // Folded to the drawer, the draft is stashed; with the page ending, only saved.
    popup?.destroy(!owner.signal.aborted);
    popup = null;
  }

  /** Open `dm` in the popup above its tab; the main chat's DM, or no popup inputs, in the main chat. */
  function openChat(dm: DmChannel): void {
    if (tabs !== null) openTab(dm.channelId);
    const deps = input.popup?.() ?? null;
    const shownInMain = channelsStore.getState().activeChannelId === dm.channelId;
    if (deps === null || tabs === null || shownInMain) {
      popup?.minimise();
      input.options().onSelectDm(dm);
      // Already on screen, the main chat takes the focus instead.
      if (shownInMain) focusMainComposer();
      return;
    }
    const want = ++popupWant;
    if (popup !== null) {
      popup.open(dm);
      // A tab opened just now is drawn a moment later: stand above it then.
      setOwnedTimeout(owner.signal, () => popup?.follow(), 0);
      return;
    }
    void import("./dmTabs/dmPopup").then(
      ({ createDmPopup }) => {
        if (want !== popupWant || owner.signal.aborted || tabs === null) return;
        popup ??= createDmPopup({
          deps,
          host: element,
          owner,
          anchor: (id) =>
            tabs?.element.querySelector(`.deck-dm-tab[data-channel-id="${id}"]`) ?? null,
          base: input.base,
          tabs: () => tabs?.element ?? null,
          onOpenInMain: (picked) => {
            popup?.minimise();
            input.options().onSelectDm(picked);
          },
          // The popup's Call starts the call where it is; the menu's pulls the chat into the main one.
          onCall: deps.startCall,
        });
        popup.open(dm);
      },
      (err: unknown) => {
        log.error("The popup chat failed to load", { error: String(err) });
        if (want === popupWant) input.options().onSelectDm(dm);
      },
    );
  }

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
        if (tabs === null) opts.onSelectDm(dm);
        else openChat(dm);
      },
      onNewDm: () => {
        close(true);
        opts.onNewDm();
      },
      // Only People's "full list" asks for a view from inside the panel: the full page.
      onOpenView: (id) => {
        close(focusInside());
        fullPageAsked = true;
        try {
          opts.onOpenView?.(id, button);
        } finally {
          fullPageAsked = false;
        }
      },
      // The panel steps aside, so the new DM lands on the page.
      messageUser: (userId) => {
        close(focusInside());
        opts.messageUser?.(userId);
      },
    };
  }

  /** Opened from the keyboard, the focus lands in the search box; a pointer open leaves it,
   *  so a touch screen raises no keyboard. */
  function open(viaKeyboard: boolean, tab?: DirectTab): void {
    if (owner.signal.aborted) return;
    if (panel !== null) {
      if (tab !== undefined) panel.show(tab);
      return;
    }
    panel = createDirectPanel(closingActions(), {
      markTabs: tabs !== null,
      lifetime: owner.signal,
      onAccepted: () => close(),
      ...(tab !== undefined && { tab }),
    });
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
    if (!on) {
      close();
      endPopup();
    }
    onScreen = on;
    if (on) current = dock;
    else if (current === dock) current = null;
    const self = element;
    docked.setState((s) => {
      if (on) return { on: true, by: self };
      return s.by === self ? { on: false, by: null } : s;
    });
    placeTabs();
  }

  owner.addCleanup(() => setDocked(false));
  const dock: DirectDock = {
    element,
    isOpen: () => panel !== null,
    close,
    setDocked,
    open: (tab) => {
      open(false, tab);
      // A keyboard or palette caller lands inside the panel, where Escape and arrows work.
      panel?.focusFirst();
    },
  };
  return dock;
}
