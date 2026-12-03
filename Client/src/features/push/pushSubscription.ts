/**
 * Registers this phone for push with the connected server, after each
 * sign-in's `ready`: the server's VAPID key, then the push app's endpoint and
 * keys for this account, then POST /push/subscriptions (the server updates the
 * row when the endpoint is the same, which keeps it from going stale).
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
 */

import { ApiClientError, type ApiClient } from "@lib/api";
import { createLogger } from "@lib/logger";
import { RestErrorCode } from "@lib/protocolTypes";
import type { SessionScope } from "@lib/net/sessionScope";
import { registerSessionReset } from "@lib/net/sessionRegistry";
import { loadPref, onPrefChange } from "@lib/prefs/preferences";
import { soundSwitchOn } from "@lib/prefs/soundPrefs";
import { authStore } from "@stores/auth.store";
import { connectText } from "../../i18n/connect";
import { desktop } from "../../platform/desktop";
import type { PushHostEvent, PushRegisterFailure } from "../../platform/contracts/pushRegistration";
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
/** Bumped by every attempt: only the newest may write. */
let attempt = 0;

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
  const current = session;
  // This server's pushes are the page's to show while it is on screen; the
  // others' still show, since the page hears nothing from those servers.
  sendLive(current.instance);
  desktop.pushRegistration.follow(scope.signal, onHostEvent);
  onPrefChange([NOTIFICATIONS_PREF], () => void registerPush(current), scope.signal);
  // The phone keeps the ring's words from the registration: register again
  // when the ring sound is switched, and only then.
  onPrefChange(
    "any",
    () => {
      if (registeredQuiet !== null && registeredQuiet !== ringQuiet()) void registerPush(current);
    },
    scope.signal,
  );
  void registerPush(current);
}

/** The user picked a push app in Settings. */
export async function chooseDistributor(id: string): Promise<void> {
  const current = session;
  if (current === null) return;
  const chosen = await desktop.pushRegistration.choose(id);
  if (session !== current) return;
  if (chosen) await registerPush(current);
  else setPushSetting("failed");
}

function onHostEvent(event: PushHostEvent): void {
  const current = session;
  if (current === null) return;
  if (event.kind === "resume") {
    if (RETRY_ON_RESUME.has(pushStore.getState().setting)) void registerPush(current);
    return;
  }
  // The push app moved or dropped this account's registration: register again.
  if (event.instance === current.instance) void registerPush(current);
}

async function registerPush(current: Session): Promise<void> {
  const mine = ++attempt;
  const owns = (): boolean => mine === attempt && session === current && current.scope.isCurrent();
  if (!owns()) return;
  if (!loadPref<boolean>(NOTIFICATIONS_PREF, true)) {
    void desktop.pushRegistration.unregister(current.instance);
    registeredQuiet = null;
    setPushSetting("muted");
    return;
  }
  setPushSetting("checking");
  let endpoint = "";
  try {
    const vapid = await current.api.getPushVapid(current.scope.signal);
    if (!owns()) return;
    const quiet = ringQuiet();
    const result = await desktop.pushRegistration.register({
      instance: current.instance,
      vapid: vapid.public_key,
      serverName: current.serverName,
      title: connectText("notifications.push.title", { server: current.serverName }),
      body: connectText("notifications.push.body"),
      ringQuiet: quiet,
    });
    if (!owns()) return;
    if (result.ok) registeredQuiet = quiet;
    if (!result.ok) {
      await showFailure(result.reason, owns);
      return;
    }
    const { p256dh, auth } = result.keys;
    endpoint = result.keys.endpoint;
    await current.api.subscribePush(
      { endpoint, keys: { p256dh, auth }, device_name: deviceLabel(navigator.userAgent) },
      current.scope.signal,
    );
    if (!owns()) return;
    setPushSetting("on");
  } catch (err) {
    if (!owns()) return;
    if (showRefusal(err, endpoint)) return;
    log.warn("Push registration failed", { error: String(err) });
    setPushSetting("failed");
  }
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
