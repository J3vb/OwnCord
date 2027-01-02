/** What the two QR code sign-in screens share: the text in the code, the countdown and the polling. */

import { ApiClientError, errorText } from "@lib/api";
import { Disposable } from "@lib/disposable";
import type { DeviceCodePoll } from "@lib/types";
import { isValidHost } from "@lib/net/hostValidation";
import { createElement, setOwnedTimeout } from "@lib/dom";
import { markSensitive } from "@lib/prefs/streamerMode";
import { deviceSignInText as t } from "../../i18n/deviceSignIn";

const PREFIX = "owncord-signin:";

/** How often a screen asks the server how its sign-in stands. */
export const POLL_MS = 2000;

/** How long after its countdown a code waits for the server's last word: a phone may have scanned it
 *  just in time. Longer than the longest `retryDelay`. */
export const LAST_WORD_MS = 35_000;

/** The text of the code a signed-out device shows: a signed-in phone scans it and approves. */
export function approveCodeText(host: string, code: string): string {
  // i18n-exempt: machine-read QR code text
  return `${PREFIX}ok?${new URLSearchParams({ v: "1", h: host, c: code })}`;
}

/** The text of the code a signed-in device shows: a new phone scans it and signs in. `fingerprint`
 *  is the server certificate this app trusts, when it knows it. */
export function addCodeText(host: string, code: string, fingerprint: string | undefined): string {
  const query = new URLSearchParams({ v: "1", h: host, c: code });
  if (fingerprint !== undefined) query.set("fp", fingerprint);
  // i18n-exempt: machine-read QR code text
  return `${PREFIX}add?${query}`;
}

/** A scanned sign-in code. `add` signs the scanning phone in; `ok` signs the device that shows it in. */
export interface ScannedCode {
  readonly kind: "add" | "ok";
  readonly host: string;
  readonly code: string;
  /** The certificate the code names (`add` only), 64 hex digits. */
  readonly fingerprint?: string;
  /** The text as scanned. */
  readonly text: string;
}

/** Read a scanned text: a sign-in code, "newer" for one this app is too old for, or null for
 *  anything else. The text is untrusted, so every part is checked. */
export function parseSignInCode(text: string): ScannedCode | "newer" | null {
  const match = /^owncord-signin:([a-z]{1,16})\?(.{1,600})$/.exec(text);
  if (match === null) return null;
  const query = new URLSearchParams(match[2]);
  if (query.get("v") !== "1") return "newer";
  const kind = match[1];
  const host = query.get("h") ?? "";
  const code = query.get("c") ?? "";
  if ((kind !== "add" && kind !== "ok") || !isValidHost(host)) return null;
  if (!/^[\w-]{16,128}$/.test(code)) return null;
  const fingerprint = query.get("fp");
  if (kind === "ok" || fingerprint === null) return { kind, host, code, text };
  return /^[0-9a-f]{64}$/.test(fingerprint) ? { kind, host, code, fingerprint, text } : null;
}

/** Whether only this computer can reach `host`, so a phone never can. */
export function isLocalOnly(host: string): boolean {
  return /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)(:\d+)?$/i.test(host);
}

/** The catalog sentence `sentence` with `address` in its own element, so streamer mode covers only
 *  that. A marker stands in for the address to find its place. */
export function aroundAddress(
  address: string,
  sentence: (marker: string) => string,
): (string | Node)[] {
  const marker = "\uE000";
  const [before = "", after = ""] = sentence(marker).split(marker);
  return [before, markSensitive(createElement("span", {}, address)), after];
}

/** "1:42" */
export function timeLeft(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** A screen's own lifetime, which ends with `owner` at the latest. */
export function lifeWithin(owner: AbortSignal): Disposable {
  const life = new Disposable();
  owner.addEventListener("abort", () => life.destroy(), { once: true, signal: life.signal });
  return life;
}

/** The title bar and the content area of a sign-in dialog. */
export function dialogFrame(
  titleId: string,
  title: string,
): { header: HTMLElement; body: HTMLElement; stage: HTMLElement } {
  const header = createElement("div", { class: "modal-header" });
  header.append(createElement("h3", { id: titleId }, title));
  const body = createElement("div", { class: "modal-body" });
  const stage = createElement("div", { class: "add-phone-stage" });
  body.append(stage);
  return { header, body, stage };
}

/** What a failed poll means: the code is over, the server refused, the request was cancelled, or
 *  nothing about the sign-in (a dropped connection, a busy server), so ask again. */
export function pollFailure(err: unknown): "gone" | "refused" | "cancelled" | "retry" {
  if (err instanceof DOMException && err.name === "AbortError") return "cancelled";
  if (!(err instanceof ApiClientError)) return "retry";
  if (err.status === 404) return "gone";
  return err.status === 400 || err.status === 401 || err.status === 403 ? "refused" : "retry";
}

/** The wait before asking again after a failed poll. */
export function retryDelay(err: unknown): number {
  const asked = err instanceof ApiClientError ? (err.retryAfterMs ?? 0) : 0;
  return Math.min(Math.max(asked, POLL_MS), 30_000);
}

/** Run `step` after `delayMs`, then again after each delay it answers, until it answers null or
 *  `signal` aborts. `step` handles its own errors. */
export function repeat(
  signal: AbortSignal,
  step: () => number | null | Promise<number | null>,
  delayMs: number,
): void {
  const next = (ms: number): void => {
    setOwnedTimeout(
      signal,
      () => {
        void Promise.resolve(step()).then((wait) => {
          if (wait !== null) next(wait);
        });
      },
      ms,
    );
  };
  next(delayMs);
}

export interface SignInWatch {
  poll(): Promise<DeviceCodePoll>;
  /** When the code runs out. Asked after it and still waiting for a device, the sign-in is gone. */
  readonly until?: number;
  /** A device with a session joined; called once. */
  onConfirm?(poll: DeviceCodePoll): void;
  onApproved(username: string, token: string): void;
  /** The sign-in was turned down; `message` says so. */
  onRefused(message: string): void;
  /** The sign-in is over without a session. */
  onOver(why: "gone" | "cancelled"): void;
}

/**
 * Ask how this device's sign-in stands until it ends or `signal` aborts. One question is out at a
 * time and none follows the token: the server replaces the session when it is collected again.
 */
export function watchSignIn(signal: AbortSignal, watch: SignInWatch): void {
  let confirmed = false;
  const act = (poll: DeviceCodePoll, late: boolean): number | null => {
    if (poll.status === "approved" && poll.token !== undefined && poll.user) {
      watch.onApproved(poll.user.username, poll.token);
      return null;
    }
    if (poll.status === "refused" || poll.status === "approved") {
      watch.onRefused(t("common.refused"));
      return null;
    }
    if (poll.status === "confirm" && !confirmed) {
      confirmed = true;
      watch.onConfirm?.(poll);
    }
    // A device that joined gets longer than the code: then the server ends the wait.
    if (poll.status === "waiting" && late && !confirmed) {
      watch.onOver("gone");
      return null;
    }
    return POLL_MS;
  };
  repeat(
    signal,
    async () => {
      try {
        const late = Date.now() >= (watch.until ?? Infinity);
        const poll = await watch.poll();
        return signal.aborted ? null : act(poll, late);
      } catch (err) {
        if (signal.aborted) return null;
        const failure = pollFailure(err);
        if (failure === "retry") return retryDelay(err);
        if (failure === "refused") watch.onRefused(errorText(err, t("common.refused")));
        else watch.onOver(failure);
        return null;
      }
    },
    POLL_MS,
  );
}
