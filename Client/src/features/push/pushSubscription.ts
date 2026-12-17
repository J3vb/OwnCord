/**
 * Registers this phone for push with the connected server, after each
 * sign-in's `ready`: the server's VAPID key, then the push app's endpoint and
 * keys for this account, then POST /push/subscriptions (the server updates the
 * row when the endpoint is the same, so each sign-in keeps it from going
 * stale).
 *
 * Each attempt belongs to the API session it started in: a sign-out, server
 * switch or newer attempt supersedes it, and a superseded attempt writes
 * nothing. A server with push off (503 PUSH_DISABLED) is not asked again until
 * the next sign-in.
 *
 * A push server on a private network (400 PUSH_SERVER_NOT_PUBLIC) or on a port
 * other than 443 (400 PUSH_SERVER_PORT_NOT_SUPPORTED) is shown with its host,
 * since the server will never send to it.
 *
 * Coming back into view tries again when the last attempt found no push app,
 * was refused as above, or failed: installing ntfy, or pointing the push app
 * at another server, needs no second tap.
 *
 * One registration runs at a time, and the server is sent an endpoint and
 * keys only when they differ from what it last took this session. A push app
 * may answer one registration more than once, so an endpoint event with the
 * keys already sent does nothing, a moved endpoint is sent without asking the
 * push app again, and the push app's events start at most a few registrations
 * a session. A server call that is rate limited (429, honouring Retry-After),
 * down (5xx) or unreachable is tried again after a growing wait, four tries in
 * all.
 */

import { ApiClientError, type ApiClient } from "@lib/api";
import { setOwnedTimeout } from "@lib/dom";
import { createLogger } from "@lib/logger";
import { MAX_AUTOMATIC_HOLD_MS } from "@lib/net/gatewayBlock";
import { RestErrorCode } from "@lib/protocolTypes";
import type { SessionScope } from "@lib/net/sessionScope";
import { registerSessionReset } from "@lib/net/sessionRegistry";
import { loadPref, onPrefChange } from "@lib/prefs/preferences";
import { soundSwitchOn } from "@lib/prefs/soundPrefs";
import { authStore } from "@stores/auth.store";
import { connectText } from "../../i18n/connect";
import { desktop } from "../../platform/desktop";
import type {
  PushHostEvent,
  PushKeys,
  PushRegisterFailure,
} from "../../platform/contracts/pushRegistration";
import { deviceLabel, pushInstance } from "./pushInstance";
import { INITIAL_PUSH_STATE, pushStore, setPushSetting, type PushSetting } from "./store";

const log = createLogger("push");

/** Settings → Notifications' message switch: off means no push either. */
const NOTIFICATIONS_PREF = "desktopNotifications";

/** A call's ring from push rings without the phone's ringtone while the ring
 *  sound is off in the app. Do Not Disturb is left out: the server sends no
 *  ring then. */
function ringQuiet(): boolean {
  return !loadPref<boolean>("callSounds", true) || !soundSwitchOn("ring");
}

export type PushApi = Pick<ApiClient, "getPushVapid" | "subscribePush" | "getSession">;

interface Session {
  readonly api: PushApi;
  readonly scope: SessionScope;
  readonly instance: string;
  readonly serverName: string;
}

/** What the host was last asked about the page's server, in order: a
 *  switch's "none" must not land after the next server's name. */
let liveSent: Promise<void> = Promise.resolve();

function sendLive(instance: string | null): void {
  liveSent = liveSent
    .then(() => desktop.pushRegistration.setLive(instance))
    .catch((err: unknown) => log.warn("Push live server not set", err));
}

/** The page starts signed in nowhere. The host side outlives a reload, and
 *  would otherwise keep leaving the last server's pushes to a page that is
 *  not on it. */
export function startPushLive(): void {
  if (desktop.pushRegistration.supported) sendLive(null);
}

/** The ring sound the push app's registration was last given. */
let registeredQuiet: boolean | null = null;

/** The session push is set up for; null after sign-out. */
let session: Session | null = null;
/** Bumped by every session reset: an attempt from before it writes nothing. */
let attempt = 0;
/** The endpoint and keys this session's server last took, under which of its
 *  VAPID keys; null until then. */
let sent: { readonly keys: PushKeys; readonly vapidKeyId: string } | null = null;
/** The server's VAPID key id from this session's last look. */
let vapidKeyId = "";
/** The session whose registration is running, or null: one at a time. */
let busy: Session | null = null;
/** What the triggers during a running registration asked for, run once after
 *  it: a full registration (keys null) or only sending an event's keys. */
let queued: { readonly keys: PushKeys | null } | null = null;
/** Registrations the push app's own events may still start this session, so a
 *  push app that answers every registration with another can never loop. */
let eventRegistrations = 0;
/** Moved endpoints the push app's events may still send this session. */
let eventSends = 0;

/** Tries per server call before a registration gives up as "failed". */
const PUSH_TRIES = 4;
/** The first wait after a failed try; each next one doubles. */
const PUSH_FIRST_BACKOFF_MS = 2_000;
/** Registrations the push app's events may start in one session. */
const EVENT_REGISTRATION_BUDGET = 5;
/** Moved endpoints the push app's events may send in one session. */
const EVENT_SEND_BUDGET = 20;

// App-lifetime reset hook, registered at module load. Every sign-out ("user":
// the button, sign out everywhere, an ended or refused session, a ban) also
// drops the push app's registration, so nothing more shows for that account;
// the server deletes its subscription with the session. A quick switch, an
// epoch refusal or an unreadable reply keep the session, and so the push.
void registerSessionReset(
  "push:session",
  (reason) => {
    if (reason === "user" && session !== null) {
      void desktop.pushRegistration.unregister(session.instance);
    }
    // Signed in nowhere until the next ready: every push shows again.
    if (session !== null) sendLive(null);
    session = null;
    registeredQuiet = null;
    sent = null;
    vapidKeyId = "";
    busy = null;
    queued = null;
    attempt += 1;
    pushStore.setState(() => INITIAL_PUSH_STATE);
  },
  { phase: "session" },
);

const FAILURE_SETTING: Readonly<Record<PushRegisterFailure, PushSetting>> = {
  "no-distributor": "install",
  choose: "choose",
  failed: "failed",
};

/** Settings that a later look should retry; "on" and "server-off" hold for the session. */
const RETRY_ON_RESUME: ReadonlySet<PushSetting> = new Set([
  "install",
  "choose",
  "refused",
  "port-refused",
  "failed",
]);

/** The account push is set up for, or null; for the session-reset check. */
export function pushSessionInstance(): string | null {
  return session?.instance ?? null;
}

/** `ready` arrived. Once per session: a reconnect's `ready` changes nothing. */
export function onReady(api: PushApi): void {
  if (!desktop.pushRegistration.supported) return;
  const scope = api.getSession();
  if (session?.scope === scope) return;
  const user = authStore.getState().user;
  if (user === null) return;
  session = {
    api,
    scope,
    instance: pushInstance(scope.identity.host, user.id),
    serverName: authStore.getState().serverName ?? scope.identity.host,
  };
  eventRegistrations = EVENT_REGISTRATION_BUDGET;
  eventSends = EVENT_SEND_BUDGET;
  const current = session;
  // This server's pushes are the page's to show while it is on screen; the
  // others' still show, since the page hears nothing from those servers.
  sendLive(current.instance);
  desktop.pushRegistration.follow(scope.signal, onHostEvent);
  onPrefChange([NOTIFICATIONS_PREF], () => void requestRegistration(current), scope.signal);
  // The phone keeps the ring's words from the registration: register again
  // when the ring sound is switched, and only then.
  onPrefChange(
    "any",
    () => {
      if (registeredQuiet !== null && registeredQuiet !== ringQuiet()) {
        void requestRegistration(current);
      }
    },
    scope.signal,
  );
  void requestRegistration(current);
}

/** The user picked a push app in Settings. */
export async function chooseDistributor(id: string): Promise<void> {
  const current = session;
  if (current === null) return;
  const chosen = await desktop.pushRegistration.choose(id);
  if (session !== current) return;
  if (chosen) await requestRegistration(current);
  else setPushSetting("failed");
}

function onHostEvent(event: PushHostEvent): void {
  const current = session;
  if (current === null) return;
  if (event.kind === "resume") {
    if (RETRY_ON_RESUME.has(pushStore.getState().setting)) void requestRegistration(current);
    return;
  }
  if (event.instance !== current.instance) return;
  // A repeat of the endpoint the server already has (a push app may answer a
  // registration more than once) changes nothing.
  if (event.kind === "endpoint" && event.keys !== null && alreadySent(event.keys)) return;
  const keys = event.kind === "endpoint" ? event.keys : null;
  if (!spendEventBudget(keys !== null)) return;
  // The push app moved this account's registration: send the new endpoint
  // (this never asks the push app again). It dropped it, or gave no keys:
  // register again.
  void requestRegistration(current, keys);
}

/** False once the session's events have started as many registrations, or
 *  sent as many moved endpoints, as they may; warns once each. */
function spendEventBudget(sendOnly: boolean): boolean {
  const left = sendOnly ? eventSends : eventRegistrations;
  if (left > 0) {
    if (sendOnly) eventSends = left - 1;
    else eventRegistrations = left - 1;
    return true;
  }
  if (left === 0) {
    log.warn("Push app keeps changing this registration; left until the next sign-in");
  }
  if (sendOnly) eventSends = -1;
  else eventRegistrations = -1;
  return false;
}

/** Starts a registration, or queues it behind the one running: one runs at a
 *  time, and the triggers that land meanwhile run once after it, not each. A
 *  full registration queued wins over sending an event's keys. */
function requestRegistration(current: Session, keys: PushKeys | null = null): Promise<void> {
  if (busy === current) {
    queued = queued?.keys === null ? queued : { keys };
    return Promise.resolve();
  }
  return runRegistrations(current, keys);
}

async function runRegistrations(current: Session, keys: PushKeys | null): Promise<void> {
  busy = current;
  try {
    await registerOnce(current, keys);
  } finally {
    if (busy === current) busy = null;
  }
  // A run a session reset left behind must not take the next session's queue.
  if (session !== current || busy !== null) return;
  const next = queued;
  queued = null;
  if (next !== null) await runRegistrations(current, next.keys);
}

function ownership(current: Session): () => boolean {
  const mine = attempt;
  return () => mine === attempt && session === current && current.scope.isCurrent();
}

/** Registers with the push app and sends its endpoint and keys to the server;
 *  with `keys` (an endpoint the push app moved), only sends those. */
async function registerOnce(current: Session, keys: PushKeys | null): Promise<void> {
  const owns = ownership(current);
  if (!owns()) return;
  if (!loadPref<boolean>(NOTIFICATIONS_PREF, true)) {
    mute(current);
    return;
  }
  let endpoint = keys?.endpoint ?? "";
  try {
    const fresh = keys ?? (await registerWithPushApp(current, owns));
    if (fresh === null || !owns()) return;
    endpoint = fresh.endpoint;
    await sendKeys(current, fresh, owns);
  } catch (err) {
    if (!owns()) return;
    if (showRefusal(err, endpoint)) return;
    log.warn("Push registration failed", { error: String(err) });
    setPushSetting("failed");
  }
}

function mute(current: Session): void {
  void desktop.pushRegistration.unregister(current.instance);
  registeredQuiet = null;
  sent = null;
  setPushSetting("muted");
}

/** The push app's endpoint and keys for this account, or null when it gave
 *  none (the setting then says why) or the attempt lost its session. */
async function registerWithPushApp(
  current: Session,
  owns: () => boolean,
): Promise<PushKeys | null> {
  setPushSetting("checking");
  const vapid = await withRetry(current, owns, () =>
    current.api.getPushVapid(current.scope.signal),
  );
  if (!owns()) return null;
  vapidKeyId = vapid.key_id;
  const quiet = ringQuiet();
  const result = await desktop.pushRegistration.register({
    instance: current.instance,
    vapid: vapid.public_key,
    serverName: current.serverName,
    title: connectText("notifications.push.title", { server: current.serverName }),
    body: connectText("notifications.push.body"),
    ringQuiet: quiet,
  });
  if (!owns()) return null;
  if (!result.ok) {
    await showFailure(result.reason, owns);
    return null;
  }
  registeredQuiet = quiet;
  return result.keys;
}

/** Sends the keys unless this session's server already has exactly these. */
async function sendKeys(current: Session, keys: PushKeys, owns: () => boolean): Promise<void> {
  if (!alreadySent(keys)) {
    await withRetry(current, owns, () =>
      current.api.subscribePush(
        {
          endpoint: keys.endpoint,
          keys: { p256dh: keys.p256dh, auth: keys.auth },
          device_name: deviceLabel(navigator.userAgent),
        },
        current.scope.signal,
      ),
    );
    if (!owns()) return;
    sent = { keys, vapidKeyId };
  }
  setPushSetting("on");
}

/** The server took exactly these keys this session, under its current VAPID
 *  key: a rotated key sweeps the row, so it is sent again. */
function alreadySent(keys: PushKeys): boolean {
  if (sent === null || sent.vapidKeyId !== vapidKeyId) return false;
  const had = sent.keys;
  return had.endpoint === keys.endpoint && had.p256dh === keys.p256dh && had.auth === keys.auth;
}

/** Runs `call`, and again after a wait while the server asks for one (429
 *  with Retry-After), is down (5xx) or cannot be reached, up to
 *  PUSH_TRIES in all. Rethrows the last error, or as soon as the attempt
 *  loses its session. */
async function withRetry<T>(
  current: Session,
  owns: () => boolean,
  call: () => Promise<T>,
  tried = 1,
): Promise<T> {
  try {
    return await call();
  } catch (err) {
    const wait = current.scope.signal.aborted ? null : pushRetryDelayMs(err, tried);
    if (wait === null) throw err;
    log.info("Push registration tries again later", { waitMs: wait, tried });
    await pause(current.scope.signal, wait);
    if (!owns()) throw err;
    return withRetry(current, owns, call, tried + 1);
  }
}

/** How long to wait before try `tried + 1`, or null to stop: past the last
 *  try, on a refusal, or when the server asks for a wait longer than any
 *  automatic work holds (the next look at the app tries again). */
export function pushRetryDelayMs(err: unknown, tried: number): number | null {
  if (tried >= PUSH_TRIES) return null;
  const backoff = PUSH_FIRST_BACKOFF_MS * 2 ** (tried - 1);
  if (!(err instanceof ApiClientError)) return backoff;
  if (err.status === 429) {
    const ms = err.retryAfterMs ?? backoff;
    return ms <= MAX_AUTOMATIC_HOLD_MS ? ms : null;
  }
  if (err.status >= 500 && err.code !== RestErrorCode.PUSH_DISABLED) return backoff;
  return null;
}

function pause(signal: AbortSignal, ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const aborted = (): void => {
      cancel();
      resolve();
    };
    const cancel = setOwnedTimeout(
      signal,
      () => {
        signal.removeEventListener("abort", aborted);
        resolve();
      },
      ms,
    );
    signal.addEventListener("abort", aborted, { once: true });
  });
}

/** Shows the setting a server's refusal of the subscription stands for; false for any other error. */
function showRefusal(err: unknown, endpoint: string): boolean {
  if (!(err instanceof ApiClientError)) return false;
  if (err.code === RestErrorCode.PUSH_DISABLED) {
    setPushSetting("server-off");
    return true;
  }
  if (err.code === RestErrorCode.PUSH_SERVER_NOT_PUBLIC) {
    setPushSetting("refused", [], endpointHost(endpoint));
    return true;
  }
  if (err.code === RestErrorCode.PUSH_SERVER_PORT_NOT_SUPPORTED) {
    const parsed = parseEndpoint(endpoint);
    setPushSetting("port-refused", [], parsed.hostname, parsed.port);
    return true;
  }
  return false;
}

function parseEndpoint(endpoint: string): { hostname: string; port: string } {
  try {
    const url = new URL(endpoint);
    return { hostname: url.hostname, port: url.port };
  } catch {
    return { hostname: "", port: "" };
  }
}

/** The host of a push endpoint, for the refusal text; empty when it does not parse. */
function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return "";
  }
}

async function showFailure(reason: PushRegisterFailure, owns: () => boolean): Promise<void> {
  if (reason !== "choose") {
    setPushSetting(FAILURE_SETTING[reason]);
    return;
  }
  const status = await desktop.pushRegistration.status();
  if (!owns()) return;
  setPushSetting("choose", status?.distributors ?? []);
}
