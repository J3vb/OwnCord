/**
 * Global toast helper — eliminates verbose `toast?.show()` plumbing.
 *
 * Call `initToast(container)` once at app startup (MainPage mount).
 * Then import `showToast` anywhere to display notifications.
 */

import type { ToastAction, ToastContainer, ToastExtras, ToastType } from "@lib/ui/toastContainer";
import type { PartialSuccessResponse } from "@lib/types";
import { registerSessionReset } from "../net/sessionRegistry";

let instance: ToastContainer | null = null;
/** Notices raised before any container was up, shown by the next initToast
 *  while still `wanted`. */
let held: {
  readonly message: string;
  readonly type: ToastType;
  readonly wanted: () => boolean;
  readonly durationMs: number | undefined;
}[] = [];

// A held notice is about the sign-in it was raised in: a new one starts clean.
void registerSessionReset("toast:held", () => {
  held = [];
});

/** A partial-success warning tells the user to go and revoke sessions by
 *  hand, which the default 5 s would not leave time to read. */
const PARTIAL_SUCCESS_TOAST_MS = 12_000;

/**
 * Register the app-wide ToastContainer. Called once during MainPage mount.
 * Subsequent calls replace the previous instance (for hot-reload safety).
 */
export function initToast(container: ToastContainer): void {
  instance = container;
  const waiting = held;
  held = [];
  for (const notice of waiting)
    if (notice.wanted()) container.show(notice.message, notice.type, notice.durationMs);
}

/**
 * Clear the registered instance (called on MainPage destroy).
 */
export function teardownToast(): void {
  instance = null;
  held = [];
}

/**
 * Show a toast notification globally. No-ops silently if the toast
 * container has not been initialized yet.
 */
export function showToast(message: string, type: ToastType = "info", durationMs?: number): void {
  instance?.show(message, type, durationMs);
}

/**
 * Show a toast the user must not miss: one raised before the container is up
 * (work done while signing in, before the main page mounts) is held and shown
 * when it is, unless `wanted` then says it no longer applies (the sign-in it
 * was about was left). The same message is held once; leaving the page drops
 * every held one.
 */
export function showToastWhenReady(
  message: string,
  type: ToastType = "info",
  wanted: () => boolean = () => true,
  durationMs?: number,
): void {
  if (!wanted()) return;
  if (instance !== null) instance.show(message, type, durationMs);
  else if (!held.some((notice) => notice.message === message)) {
    held.push({ message, type, wanted, durationMs });
  }
}

/**
 * Show a toast with a button that acts on it (see ToastAction). Same no-op
 * before init as showToast. Returns a function that removes the toast.
 */
export function showActionToast(
  message: string,
  type: ToastType,
  action: ToastAction,
  durationMs?: number,
  extras?: ToastExtras,
): () => void {
  if (instance === null) return () => {};
  return extras === undefined
    ? instance.show(message, type, durationMs, action)
    : instance.show(message, type, durationMs, action, extras);
}

/**
 * Show a notice that stays while some work runs (a download), with a close
 * button. Same no-op before init as showToast. Returns a function that
 * removes it, which the caller runs when the work ends.
 */
export function showBusyToast(message: string): () => void {
  if (instance === null) return () => {};
  return instance.show(message, "info", Infinity, undefined, { closable: true });
}

/**
 * Dock a persistent notice in the toast stack, nearest the composer (see
 * ToastContainer.dock). Returns false, docking nothing, before init or
 * while the stack is not mounted: the caller then shows the notice where it
 * would without a stack.
 */
export function dockNotice(el: HTMLElement): boolean {
  return instance?.dock(el) ?? false;
}

/**
 * Surface the outcome of a credential change (password, 2FA on or off). The
 * server answers those with 204 on full success and with 200 plus a
 * `warning` when the change committed but the other sessions could not be
 * revoked — a partial success the user has to act on, which an unqualified
 * green toast used to hide. The warning wins whenever it is
 * present.
 */
export function showChangeOutcomeToast(
  outcome: PartialSuccessResponse | undefined,
  successMessage: string,
): void {
  const warning = outcome?.warning;
  if (warning !== undefined && warning !== "") {
    showToast(warning, "warning", PARTIAL_SUCCESS_TOAST_MS);
    return;
  }
  showToast(successMessage, "success");
}
