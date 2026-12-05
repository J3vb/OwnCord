/**
 * The Android app on a locked phone. A ring, and the call answered from it,
 * bring the app over the lock screen (`CallRing.kt`, `RingOverLock`), as a
 * phone's own dialer comes up. While the phone is locked the page then shows
 * the call's screen alone (`lockedCallCover.ts`: the ring's Accept and
 * Decline, the call's Mute, speaker and Leave) and nothing else of the app:
 * everything else on the page is inert and hidden behind it. Its "Open app"
 * asks the host for the unlock, and the rest of the app comes back only once
 * the host says the phone is unlocked.
 *
 * The host reports the lock (`CallService.onLock`); until its first report
 * the phone counts as locked. Everywhere else there is no lock to report and
 * this does nothing. It is in the startup chunk, so the page is covered from
 * its first frame; the screen itself is loaded on first use, and the class on
 * the root element hides the page meanwhile.
 */

import { Disposable } from "../../lib/disposable";
import { isAndroidApp } from "../../lib/hostOs";
import { createLogger } from "../../lib/logger";
import { desktop } from "../../platform/desktop";

/** The cover's own class: the one element on the page left alive. */
export const COVER_CLASS = "locked-call-cover";

let locked = false;
/** The body children this made inert, to give back on unlock. */
const madeInert = new Set<Element>();
let observer: MutationObserver | null = null;
let cover: { close(): void } | null = null;

function shut(el: Element): void {
  if (el.classList.contains(COVER_CLASS) || el.hasAttribute("inert")) return;
  el.setAttribute("inert", "");
  madeInert.add(el);
}

/** Everything on the page but the cover goes inert, focus in it included,
 *  and so does anything added while the phone stays locked (a toast, a
 *  sheet, a dialog). */
function shutPage(): void {
  for (const el of document.body.children) shut(el);
  observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) if (node instanceof Element) shut(node);
    }
  });
  observer.observe(document.body, { childList: true });
}

function openPage(): void {
  observer?.disconnect();
  observer = null;
  for (const el of madeInert) el.removeAttribute("inert");
  madeInert.clear();
}

function setLocked(next: boolean): void {
  if (next === locked) return;
  locked = next;
  document.documentElement.classList.toggle("phone-locked", next);
  if (!next) {
    cover?.close();
    cover = null;
    openPage();
    return;
  }
  shutPage();
  import("./lockedCallCover").then(
    (mod) => {
      // Still locked, with no screen up from an earlier load.
      if (locked && cover === null) cover = mod.openLockedCallCover();
    },
    // i18n-exempt: a log line, never shown
    (err: unknown) => createLogger("lockedPhone").warn("Locked call screen failed to load", err),
  );
}

/**
 * Follow the phone's lock for the life of the page. The phone counts as
 * locked until the host first says otherwise.
 */
export function installLockedPhone(): void {
  if (!isAndroidApp()) return;
  setLocked(true);
  desktop.callService.onLock(new Disposable().signal, setLocked);
}
