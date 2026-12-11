/**
 * The new-member wait: a new account's first minutes, in which the server
 * refuses what a timeout refuses (NEW_MEMBER_WAIT). `ready` says when it ends
 * (`new_member_wait_until`) while it runs and leaves the field out after.
 *
 * The store holds the end and the whole seconds left on the server's clock,
 * ticking once a second only while a wait runs, so a composer can show a
 * countdown. It clears itself when the time passes; the server re-sends the
 * channel frames (can_send) at the same moment.
 */

import { createStore } from "@lib/store";
import { channelsStore } from "@stores/channels.store";
import { serverNow } from "@lib/net/serverClock";
import { registerSessionReset } from "@lib/net/sessionRegistry";
import { formatDate } from "../../i18n/format";
import { safetyText } from "../../i18n/safety";
import { showToast } from "@lib/ui/toast";
import { safetyStore } from "./store";
import { formatUntil } from "./timeText";

export interface NewMemberWait {
  /** The end, in Unix ms on the server's clock. */
  readonly endsAt: number;
  readonly secondsLeft: number;
}

export const newMemberWaitStore = createStore<NewMemberWait | null>(null);

let ticker: ReturnType<typeof setInterval> | null = null;

function stopTicker(): void {
  if (ticker !== null) {
    clearInterval(ticker);
    ticker = null;
  }
}

function tick(endsAt: number): void {
  const secondsLeft = Math.ceil((endsAt - serverNow()) / 1000);
  if (secondsLeft <= 0) {
    stopTicker();
    newMemberWaitStore.setState(() => null);
    return;
  }
  if (newMemberWaitStore.getState()?.secondsLeft === secondsLeft) return;
  newMemberWaitStore.setState(() => ({ endsAt, secondsLeft }));
}

/** Every ready: the wait's end (RFC 3339) while one runs, else nothing. */
export function setNewMemberWait(until: string | undefined): void {
  stopTicker();
  const endsAt = until === undefined ? Number.NaN : Date.parse(until);
  if (!Number.isFinite(endsAt) || endsAt <= serverNow()) {
    newMemberWaitStore.setState(() => null);
    return;
  }
  tick(endsAt);
  ticker = setInterval(() => tick(endsAt), 1000);
}

/** True while the viewer is in the new-member wait. */
export function inNewMemberWait(): boolean {
  return newMemberWaitStore.getState() !== null;
}

/** Seconds as a countdown: "3:12", or "1:02:03" past an hour. */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/**
 * The composer's notice while the wait runs, or null. `canSend` is the
 * channel's own flag: the server folds the wait into it, so a channel it says
 * is open (the wait ended on the server's clock first) shows no notice. A DM
 * has no such flag (undefined).
 */
export function newMemberWaitComposerText(canSend: boolean | undefined): string | null {
  const wait = newMemberWaitStore.getState();
  if (wait === null || canSend === true) return null;
  return safetyText("newMemberWait.composer", { time: formatCountdown(wait.secondsLeft) });
}

/**
 * Why the viewer's own restriction keeps a composer shut: a timeout, then the
 * new-member wait (see newMemberWaitComposerText) in `channelId`; null when neither does.
 */
export function restrictionComposerText(channelId: number): string | null {
  const timeout = safetyStore.getState().timeout;
  if (timeout !== null) {
    return safetyText("timeout.composer", { time: formatUntil(timeout.expiresAt) });
  }
  return newMemberWaitComposerText(channelsStore.getState().channels.get(channelId)?.canSend);
}

/** Why Join or a reaction does nothing during a wait that ends at `endsAt` (server clock). */
export function newMemberWaitEndText(action: "voice" | "react", endsAt: number): string {
  // The end on this device's clock, which is the one the user reads.
  const time = formatDate(endsAt + (Date.now() - serverNow()), { timeStyle: "short" });
  return safetyText(action === "voice" ? "newMemberWait.voice" : "newMemberWait.react", { time });
}

/** Why Join or a reaction does nothing during the wait, or null. */
export function newMemberWaitActionText(action: "voice" | "react"): string | null {
  const wait = newMemberWaitStore.getState();
  return wait === null ? null : newMemberWaitEndText(action, wait.endsAt);
}

/**
 * The server re-sends the channel frames with can_send true when the wait
 * ends or is turned off early (a role granted, the setting set to 0); during
 * the wait every channel's is false. So a channel frame that opens posting
 * ends the wait here too, before the end time ready gave.
 */
export function noteChannelCanSend(canSend: boolean): void {
  if (canSend && newMemberWaitStore.getState() !== null) resetNewMemberWait();
}

/**
 * A voice join the wait refuses: say why (the row is disabled too, but a tap
 * must never be a silent no-op). True when it was refused.
 */
export function refuseJoinDuringWait(): boolean {
  const text = newMemberWaitActionText("voice");
  if (text === null) return false;
  showToast(text, "info");
  return true;
}

export function resetNewMemberWait(): void {
  stopTicker();
  newMemberWaitStore.setState(() => null);
}

// App-lifetime: one account's wait never carries into the next.
void registerSessionReset("safety:newMemberWait", resetNewMemberWait);
