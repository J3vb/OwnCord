// Touch input for phones and touchscreens. Loaded lazily by
// app/globalGuards.ts, only when a coarse pointer exists. Everything is
// closure state, so nothing is module-level; the one session reset clears the
// typing class, which a sign-out could otherwise leave on `body`.
//
// - Long-press (500 ms) sends the existing `contextmenu` event at the finger,
//   so every menu handler opens without new wiring. iOS fires no native one.
// - A native `contextmenu` (Chrome on Android, WebView2) wins: no
//   synthetic event while it is pending or within 300 ms, and a late native one
//   after a synthetic one is swallowed. One menu, never two.
// - On the Android app (`haptics`), a long-press that opens a bottom sheet
//   gives one short buzz, as Discord does. The sheet may load lazily, so the
//   buzz waits a moment for one; a long-press that opens a popover menu or
//   nothing is silent.
// - The click that follows the lift is cancelled once, so the menu does not
//   open and close, and the row under the finger is not activated.
// - A tap on a message does nothing: like Discord, the hold is the only way
//   to a message's actions on a touch screen.
// - visualViewport drives --app-height so the keyboard does not hide the composer;
//   a field still under the keyboard keeps the WebView's pan to it.
// - On a phone, `body.composer-typing` is set while the message box has focus;
//   `deck.css` reads it. Android's Back closes the keyboard but leaves focus in
//   the box, so a keyboard closing (the visual viewport growing back) lets go of it.

import { Disposable } from "../disposable";
import { setOwnedTimeout, wantsNativeMenu } from "../dom";
import { registerSessionReset } from "../net/sessionRegistry";
import { onPhoneLayoutChange, watchNextBottomSheet } from "./bottomSheet";
import { isPhoneLayout } from "./phoneLayout";

const LONG_PRESS_MS = 500;
const MOVE_TOLERANCE_PX = 10;
const NATIVE_DEDUPE_MS = 300;
const CLICK_SUPPRESS_MS = 600;
/** How long after a long-press a sheet still counts as the one it opened. */
const SHEET_WAIT_MS = 1500;
const BUZZ_MS = 10;
/** How far the visual viewport drops below its tallest at this width when a keyboard is open. */
const KEYBOARD_MIN_PX = 120;

export interface TouchInputOptions {
  /** Buzz when a long-press opens a sheet. The caller decides where that is wanted (the Android app). */
  readonly haptics?: boolean;
}

export function installTouchInput(signal: AbortSignal, options: TouchInputOptions = {}): void {
  if (signal.aborted) return;
  const haptics = options.haptics === true;

  let cancelTimer: (() => void) | null = null;
  let startX = 0;
  let startY = 0;
  let fired = false;
  let touching = false;
  let nativeAt = Number.NEGATIVE_INFINITY;
  let syntheticAt = Number.NEGATIVE_INFINITY;
  let suppressClickUntil = Number.NEGATIVE_INFINITY;
  // The events this module sent. Any other contextmenu is "native" to it: the
  // webview's own, or one the app dispatched for the Menu key. Keyed by identity
  // rather than isTrusted, which is unforgeable and so cannot be tested.
  const ours = new WeakSet<Event>();

  const clearTimer = (): void => {
    cancelTimer?.();
    cancelTimer = null;
  };

  // The long-press watch: armed just before a menu handler runs, it buzzes
  // once if a sheet opens within SHEET_WAIT_MS and is dropped otherwise.
  let buzzWatch: Disposable | null = null;
  const armBuzz = (): void => {
    if (!haptics) return;
    buzzWatch?.destroy();
    const watch = new Disposable();
    buzzWatch = watch;
    watchNextBottomSheet(() => {
      watch.destroy();
      try {
        navigator.vibrate(BUZZ_MS);
      } catch {
        // No vibrator, or the WebView lacks the permission: a buzz is a nicety.
      }
    }, watch.signal);
    setOwnedTimeout(watch.signal, () => watch.destroy(), SHEET_WAIT_MS);
  };

  const on = <K extends keyof DocumentEventMap>(
    type: K,
    handler: (e: DocumentEventMap[K]) => void,
    capture = false,
  ): void => {
    document.addEventListener(type, handler, { capture, passive: false, signal });
  };

  on("pointerdown", (e) => {
    // A new press owns its own click: a menu item tapped right after the menu
    // opened (iOS often sends no click for the long hold) must go through.
    suppressClickUntil = Number.NEGATIVE_INFINITY;
    if (e.pointerType !== "touch") return;
    if (!e.isPrimary) {
      // A second finger is a pinch or a scroll, never a long-press.
      clearTimer();
      return;
    }
    clearTimer();
    touching = true;
    fired = false;
    startX = e.clientX;
    startY = e.clientY;
    const target = e.target instanceof Element ? e.target : null;
    if (target === null || wantsNativeMenu(target)) return;
    cancelTimer = setOwnedTimeout(
      signal,
      () => {
        cancelTimer = null;
        const now = Date.now();
        if (now - nativeAt < NATIVE_DEDUPE_MS || !target.isConnected) return;
        fired = true;
        syntheticAt = now;
        suppressClickUntil = now + CLICK_SUPPRESS_MS;
        const menu = new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: startX,
          clientY: startY,
        });
        ours.add(menu);
        armBuzz();
        target.dispatchEvent(menu);
      },
      LONG_PRESS_MS,
    );
  });

  on("pointermove", (e) => {
    if (e.pointerType !== "touch" || !e.isPrimary || !touching) return;
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > MOVE_TOLERANCE_PX) clearTimer();
  });

  on("pointercancel", (e) => {
    if (e.pointerType !== "touch" || !e.isPrimary) return;
    touching = false;
    clearTimer();
  });

  on("pointerup", (e) => {
    if (e.pointerType !== "touch" || !e.isPrimary) return;
    touching = false;
    clearTimer();
    // The click comes after the lift, which can be long after the timer fired.
    if (fired) suppressClickUntil = Date.now() + CLICK_SUPPRESS_MS;
  });

  // A scroll (the capture phase sees scrolls of any inner list) cancels a pending press.
  document.addEventListener("scroll", clearTimer, { capture: true, passive: true, signal });

  on(
    "contextmenu",
    (e) => {
      if (ours.has(e)) return;
      const now = Date.now();
      if (now - syntheticAt < NATIVE_DEDUPE_MS || (touching && fired)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      nativeAt = now;
      clearTimer();
      // The webview's own long-press: its lift is not a tap either.
      if (touching) {
        fired = true;
        armBuzz();
      }
    },
    true,
  );

  on(
    "click",
    (e) => {
      if (Date.now() > suppressClickUntil) return;
      suppressClickUntil = Number.NEGATIVE_INFINITY;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
  // The compatibility mouse events of the lift too: a menu that closes on a
  // document mousedown (the member menu) must survive the finger leaving.
  const swallowCompat = (e: MouseEvent): void => {
    if (Date.now() > suppressClickUntil) return;
    e.preventDefault();
    e.stopPropagation();
  };
  on("mousedown", swallowCompat, true);
  on("mouseup", swallowCompat, true);

  const vv = window.visualViewport;
  if (vv) {
    const root = document.documentElement;
    const sync = (): void => {
      // Pinch-zoomed, the visual viewport is a window onto the page, not the
      // room left by the keyboard: let #app keep its own height.
      if (vv.scale > 1.01) {
        root.style.removeProperty("--app-height");
        return;
      }
      root.style.setProperty("--app-height", `${vv.height}px`);
      // Line the page back up with the top of the screen, unless the focused
      // field would then sit under the keyboard: the WebView panned to it.
      if (focusedFieldFits(vv)) window.scrollTo(0, 0);
    };
    sync();
    vv.addEventListener("resize", sync, { signal });
    watchKeyboard(vv, signal);
    vv.addEventListener("scroll", sync, { signal });
    signal.addEventListener("abort", () => root.style.removeProperty("--app-height"), {
      once: true,
    });
  }

  signal.addEventListener(
    "abort",
    () => {
      clearTimer();
      buzzWatch?.destroy();
    },
    { once: true },
  );

  watchTyping(signal);
}

const TEXT_FIELD = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

/**
 * Whether the focused text field, if any, would be in view with the page
 * scrolled to the top and the visual viewport's height of it on screen. Read
 * after --app-height is set, so the layout is the keyboard-aware one.
 */
function focusedFieldFits(vv: VisualViewport): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !active.matches(TEXT_FIELD)) return true;
  // The rect is in layout-viewport terms; add that viewport's own scroll.
  const layoutScroll = vv.pageTop - vv.offsetTop;
  return active.getBoundingClientRect().bottom + layoutScroll <= vv.height;
}

const TYPING_CLASS = "composer-typing";

/**
 * Sets `body.composer-typing` while the chat's or the thread's message box has
 * focus on a phone. Only that box counts: not the inline editor or any search
 * field. The text field starts it; Send, Emoji and Attach only keep it. A first
 * tap on Emoji would otherwise move the box under the finger (the bar above it
 * folds away between the press and the click), and the click would miss.
 */
function recomputeTyping(): void {
  const active = document.activeElement;
  const box = active instanceof Element ? active.closest(".message-input-box") : null;
  const field = box?.querySelector("textarea.msg-textarea") ?? null;
  const was = document.body.classList.contains(TYPING_CLASS);
  const typing =
    isPhoneLayout() &&
    box !== null &&
    box.isConnected &&
    field !== null &&
    (was || active === field);
  document.body.classList.toggle(TYPING_CLASS, typing);
}

function clearTyping(): void {
  document.body.classList.remove(TYPING_CLASS);
}

/**
 * Lets go of the message box when the keyboard closes with focus still in it:
 * Android's Back does that, and the typing class would otherwise keep the
 * bottom bar folded until a tap elsewhere. The blur's focusout clears the
 * class; a tap on the box opens the keyboard and sets it again. A keyboard that
 * only changes height (a suggestion strip) is still open and changes nothing.
 */
function watchKeyboard(vv: VisualViewport, signal: AbortSignal): void {
  let width = window.innerWidth;
  let tallest = vv.height;
  let open = false;
  const onResize = (): void => {
    if (vv.scale > 1.01) return;
    if (window.innerWidth !== width) {
      // Turned on its side: a new screen, measured afresh.
      width = window.innerWidth;
      tallest = vv.height;
      open = false;
      return;
    }
    tallest = Math.max(tallest, vv.height);
    const nowOpen = tallest - vv.height >= KEYBOARD_MIN_PX;
    if (open && !nowOpen) releaseBox();
    // Only a drop that comes while the box has focus is its keyboard; a window
    // shrunk for something else (split screen) never counts as one closing.
    open = nowOpen && (open || focusInBox());
  };
  vv.addEventListener("resize", onResize, { signal });
}

function focusInBox(): boolean {
  const active = document.activeElement;
  return active instanceof HTMLElement && active.closest(".message-input-box") !== null;
}

function releaseBox(): void {
  // A tablet the keyboard had put in the phone layout leaves it now, and that
  // change clears the class; its box keeps focus, as on any wide screen.
  if (!document.body.classList.contains(TYPING_CLASS) || !isPhoneLayout()) return;
  const active = document.activeElement;
  if (focusInBox() && active instanceof HTMLElement) active.blur();
}

/**
 * While typing in a call, a press on a status-bar button keeps focus in the
 * message box: the bar keeps its one row, so the button stays under the finger
 * until its click, and the keyboard stays open. Keys still reach the buttons.
 */
function keepBoxFocus(event: MouseEvent): void {
  if (!document.body.classList.contains(TYPING_CLASS)) return;
  const target = event.target instanceof Element ? event.target : null;
  const bar = target?.closest(".deck-status-bar") ?? null;
  if (bar === null || target?.closest("button") == null) return;
  if (bar.querySelector(".voice-widget.visible") === null) return;
  event.preventDefault();
}

/**
 * Keeps the typing class in step with focus. On Android, Back closes the
 * keyboard but leaves focus in the box; watchKeyboard lets go of it then. The
 * one session reset clears the class.
 */
function watchTyping(signal: AbortSignal): void {
  document.addEventListener("focusin", recomputeTyping, { signal });
  // focusout fires before focus lands on the next element.
  document.addEventListener("focusout", () => queueMicrotask(recomputeTyping), { signal });
  // A box removed while focused sends no focusout in WebKit (a channel change,
  // a thread closing); the next press anywhere catches it.
  document.addEventListener("pointerdown", recomputeTyping, { capture: true, signal });
  document.addEventListener("mousedown", keepBoxFocus, { capture: true, signal });
  onPhoneLayoutChange(recomputeTyping, signal);

  const dispose = registerSessionReset("touchInput:typing", clearTyping);
  signal.addEventListener(
    "abort",
    () => {
      dispose();
      clearTyping();
    },
    { once: true },
  );
}
