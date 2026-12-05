/**
 * The Android app on a locked phone. A ring, and the call answered from it,
 * bring the app over the lock screen (`CallRing.kt`, `RingOverLock`), as a
 * phone's own dialer comes up. While the phone is locked and the app shows
 * over the lock screen, or the page itself rings or holds a call, the page
 * shows the call's screen alone (`lockedCallCover.ts`: the ring's Accept and
 * Decline, the call's Mute, speaker and Leave) and nothing else of the app:
 * everything else on the page is inert and hidden behind it. Its "Open app"
 * asks the host for the unlock, and the rest of the app comes back only once
 * the host says the phone is unlocked.
 *
 * The host reports the lock (`CallService.onLock`); until its first report
 * the phone counts as locked, with the app over the lock screen. A page that
 * starts ringing while the phone is locked covers itself at once, before the
 * host brings it over the lock screen. A phone locked with no ring or call
 * leaves the page as it is: it is not on screen then. Everywhere else there
 * is no lock to report and this does nothing.
 *
 * It is in the startup chunk, so the page is covered from its first frame;
 * the screen itself is loaded on first use, and the class on the root element
 * hides the page meanwhile.
 */

import { Disposable } from "../../lib/disposable";
import { isAndroidApp } from "../../lib/hostOs";
import { createLogger } from "../../lib/logger";
import { desktop } from "../../platform/desktop";
import type { PhoneLock } from "../../platform/contracts/callService";

/** The cover's own class: the one element on the page left alive. */
export const COVER_CLASS = "locked-call-cover";

let installed = false;
let lock: PhoneLock = { locked: true, overLock: true };
/** The page rings or holds a call (`setPageCall`). */
let pageCall = false;
/** The page elements this made inert, to give back on unlock. */
const madeInert = new Set<Element>();
let observer: MutationObserver | null = null;
/** Where the focus was as the page was covered, to give it back. */
let focusBefore: Element | null = null;
let cover: { close(): void } | null = null;
let loading = false;

function shut(el: Element): void {
  if (el.classList.contains(COVER_CLASS) || el.hasAttribute("inert")) return;
  el.setAttribute("inert", "");
  madeInert.add(el);
}

function shutAll(): void {
  for (const el of document.documentElement.children)
    if (el !== document.body && el !== document.head) shut(el);
  for (const el of document.body.children) shut(el);
}

/** Everything on the page but the cover goes inert, focus in it included,
 *  and so does anything added while it stays covered (a toast, a sheet, a
 *  dialog, a prompt beside the body). */
function shutPage(): void {
  focusBefore = document.activeElement;
  shutAll();
  observer = new MutationObserver(shutAll);
  observer.observe(document.body, { childList: true });
  observer.observe(document.documentElement, { childList: true });
}

function openPage(): void {
  observer?.disconnect();
  observer = null;
  for (const el of madeInert) el.removeAttribute("inert");
  madeInert.clear();
  const back = focusBefore;
  focusBefore = null;
  if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
}

function sync(): void {
  const covered = lock.locked && (lock.overLock || pageCall);
  if (covered === (observer !== null)) {
    if (covered) loadCover();
    return;
  }
  document.documentElement.classList.toggle("phone-locked", covered);
  if (!covered) {
    cover?.close();
    cover = null;
    openPage();
    return;
  }
  shutPage();
  loadCover();
}

/** The screen, loaded on first use; one that failed to load is tried again
 *  at the next report, and the page stays covered meanwhile. */
function loadCover(): void {
  if (cover !== null || loading) return;
  loading = true;
  import("./lockedCallCover").then(
    (mod) => {
      loading = false;
      if (observer !== null && cover === null) cover = mod.openLockedCallCover();
    },
    (err: unknown) => {
      loading = false;
      // i18n-exempt: a log line, never shown
      createLogger("lockedPhone").warn("Locked call screen failed to load", err);
    },
  );
}

/** The page rings or holds a call (true), or no longer does. */
export function setPageCall(active: boolean): void {
  pageCall = active;
  if (installed) sync();
}

/**
 * Follow the phone's lock for the life of the page. The phone counts as
 * locked, with the app over the lock screen, until the host first says
 * otherwise.
 */
export function installLockedPhone(): void {
  if (!isAndroidApp()) return;
  installed = true;
  lock = { locked: true, overLock: true };
  pageCall = false;
  sync();
  desktop.callService.onLock(new Disposable().signal, (next) => {
    lock = next;
    sync();
  });
}
