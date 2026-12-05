// The host side of `callService`, loaded in the Android app only
// (`src-tauri/src/call_service.rs`, `CallServicePlugin.kt`).
import { addPluginListener, type PluginListener } from "@tauri-apps/api/core";
import { createLogger } from "@lib/logger";
import { callNotificationText } from "../../i18n/callNotification";
import { invokeOrThrow, tryInvoke, type NativeResult } from "./nativeInvoke";
import type { CallAction, CallMic, CallServiceState, PhoneLock } from "../contracts/callService";

const log = createLogger("callService");
/** Settles when the last state sent was answered; the next goes out then. */
let answered: Promise<unknown> = Promise.resolve();

/** What the service's notification says for each microphone state, and the
 *  button it offers. A moderator's mute is not the member's to lift, so it
 *  gets none. */
const FACES = {
  live: { text: "inCall", micLabel: "mute" },
  muted: { text: "inCallMuted", micLabel: "unmute" },
  locked: { text: "inCallLocked", micLabel: null },
} as const satisfies Record<CallMic, unknown>;

/** The notification's words, as `set_call_service` takes them. */
function face(mic: CallMic): {
  mic: CallMic;
  text: string;
  micLabel: string | null;
  leaveLabel: string;
} {
  const { text, micLabel } = FACES[mic];
  return {
    mic,
    text: callNotificationText(text),
    micLabel: micLabel === null ? null : callNotificationText(micLabel),
    leaveLabel: callNotificationText("leave"),
  };
}

/** One state at a time: the host runs each command as a task of its own, and
 *  two on their way at once (a camera going on as its picture appears) could
 *  reach the plugin either way round. `tryInvoke` never rejects, so a refused
 *  state does not hold up the next. */
export function update(state: CallServiceState): void {
  answered = answered
    .then(() =>
      tryInvoke<void>("set_call_service", {
        active: state.active,
        camera: state.camera,
        videoOnScreen: state.videoOnScreen,
        face: face(state.mic),
      }),
    )
    .then((result) => {
      if (result.ok) return;
      log.warn("Call service refused; the call may stop in the background", result.error.message);
    });
}

/** Bumped by each `onAction`: the newest listener owns the buttons. */
let generation = 0;

/** The plugin's event as an action, or null for anything else. */
function readAction(raw: unknown): CallAction | null {
  if (typeof raw !== "object" || raw === null) return null;
  const kind: unknown = "kind" in raw ? raw.kind : undefined;
  const channelId: unknown = "channelId" in raw ? raw.channelId : undefined;
  const instance: unknown = "instance" in raw ? raw.instance : undefined;
  switch (kind) {
    case "mute":
    case "unmute":
    case "leave":
      return { kind };
    case "accept":
    case "decline":
    case "open":
      if (typeof channelId !== "number") return null;
      return typeof instance === "string" ? { kind, channelId, instance } : { kind, channelId };
    default:
      return null;
  }
}

function stop(listener: PluginListener): void {
  void listener.unregister().catch((err: unknown) => log.debug("Unlisten failed", err));
}

export function onAction(signal: AbortSignal, handler: (action: CallAction) => void): void {
  // An owner that is gone already takes nothing over.
  if (signal.aborted) return;
  const mine = ++generation;
  void addPluginListener<unknown>("owncord-call-service", "action", (raw) => {
    if (signal.aborted || mine !== generation) return;
    const action = readAction(raw);
    if (action === null) log.warn("Unknown call notification button");
    else handler(action);
  }).then(
    (listener) => {
      if (signal.aborted) stop(listener);
      else signal.addEventListener("abort", () => stop(listener), { once: true });
    },
    (err: unknown) => log.warn("Call notification buttons unavailable", err),
  );
}

/** Bumped by each `onLock`: the newest listener hears the lock. */
let lockGeneration = 0;
/** The number of the newest lock report handed on. */
let lastLockSeq = 0;
let deliverLock: ((state: PhoneLock) => void) | null = null;

/** The plugin's lock report and its number, or null for anything else. A
 *  report that does not say whether the app is over the lock screen counts
 *  as over it. */
function readLock(raw: unknown): { seq: number; state: PhoneLock } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const locked: unknown = "locked" in raw ? raw.locked : undefined;
  const overLock: unknown = "overLock" in raw ? raw.overLock : undefined;
  const seq: unknown = "seq" in raw ? raw.seq : undefined;
  if (typeof locked !== "boolean" || typeof seq !== "number") return null;
  return { seq, state: { locked, overLock: overLock !== false } };
}

/** Hand a report on, unless its listener is gone or a newer one already went:
 *  the event and a command's answer can arrive either way round. */
function takeLock(raw: unknown, mine: number): void {
  if (mine !== lockGeneration || deliverLock === null) return;
  const report = readLock(raw);
  if (report === null) {
    log.warn("Unknown lock report");
    return;
  }
  if (report.seq <= lastLockSeq) return;
  lastLockSeq = report.seq;
  deliverLock(report.state);
}

function askLock(ask: () => Promise<NativeResult<unknown>>, mine: number): void {
  void ask().then((result) => {
    if (result.ok) takeLock(result.value, mine);
    else log.warn(`${result.error.command} failed`, result.error.message);
  });
}

export function onLock(signal: AbortSignal, handler: (state: PhoneLock) => void): void {
  const mine = ++lockGeneration;
  lastLockSeq = 0;
  deliverLock = null;
  if (signal.aborted) return;
  // From here on reports are handed on: with the listener in, the state asked
  // for now and every change after it arrive, none in between lost.
  const start = (): void => {
    signal.addEventListener(
      "abort",
      () => {
        if (mine === lockGeneration) deliverLock = null;
      },
      { once: true },
    );
    deliverLock = handler;
    askLock(() => tryInvoke<unknown>("call_lock_state"), mine);
  };
  void addPluginListener<unknown>("owncord-call-service", "lock", (raw) =>
    takeLock(raw, mine),
  ).then(
    (listener) => {
      if (signal.aborted || mine !== lockGeneration) {
        stop(listener);
        return;
      }
      signal.addEventListener("abort", () => stop(listener), { once: true });
      start();
    },
    (err: unknown) => {
      // Without its events the state is still read now and after each unlock.
      log.warn("Lock events unavailable", err);
      if (!signal.aborted && mine === lockGeneration) start();
    },
  );
}

export function unlock(): void {
  askLock(() => tryInvoke<unknown>("call_unlock"), lockGeneration);
}

/** An incoming call's notification, in the app's words. */
export interface CallRing {
  readonly channelId: number;
  readonly title: string;
  readonly text: string;
  /** Shown without the phone's ringtone: the ring sound is off in the app. */
  readonly quiet: boolean;
  /** Android takes it down by itself after this long. */
  readonly timeoutMs: number;
  /** Refused while the screen is off (a ring handed over as the user left). */
  readonly screenOnOnly?: boolean;
}

/** Settles when the last ring command was answered; the next goes out then,
 *  so a ring never comes down before it went up. */
let ringAnswered: Promise<unknown> = Promise.resolve();

function ringCommand(send: () => Promise<void>): Promise<void> {
  const sent = ringAnswered.then(send);
  ringAnswered = sent.catch(() => undefined);
  return sent;
}

/** Show the incoming call's notification, or show it again so its time
 *  starts over. Rejects when Android would not show it (notifications are
 *  off): the app then rings by itself. */
export function showRing(ring: CallRing): Promise<void> {
  return ringCommand(() =>
    invokeOrThrow<void>("show_call_ring", {
      ring: {
        channelId: ring.channelId,
        title: ring.title,
        text: ring.text,
        acceptLabel: callNotificationText("accept"),
        declineLabel: callNotificationText("decline"),
        channelName: callNotificationText(ring.quiet ? "quietRingChannel" : "ringChannel"),
        channelDescription: callNotificationText(
          ring.quiet ? "quietRingChannelDesc" : "ringChannelDesc",
        ),
        quiet: ring.quiet,
        timeoutMs: ring.timeoutMs,
        ...(ring.screenOnOnly === true ? { screenOnOnly: true } : {}),
      },
    }),
  );
}

/** Take the incoming call's notification down, if the one up is this
 *  conversation's. `inApp`: the user answered it in the app, so the app
 *  stays over the lock screen for the call. */
export function clearRing(channelId: number, inApp = false): Promise<void> {
  return ringCommand(() =>
    invokeOrThrow<void>("clear_call_ring", inApp ? { channelId, answered: true } : { channelId }),
  );
}
