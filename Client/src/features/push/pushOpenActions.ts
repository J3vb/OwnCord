/**
 * Handles tapping an Android push notification (`PushAlerts.ACTION_OPEN`):
 * clears that instance's notification and switches to that server when
 * another server is active (or selects/resumes it on the connect screen),
 * provided a saved profile still exists for its host.
 */
import { createLogger } from "@lib/logger";
import { createProfileManager, createTauriBackend } from "@lib/presence/profiles";
import { authStore, clearAuth } from "@stores/auth.store";
import { desktop } from "../../platform/desktop";
import { hostOfPushInstance } from "./pushInstance";

const log = createLogger("push-open");

export const QUICK_SWITCH_TARGET_KEY = "owncord:quick-switch-target";

type ConnectSwitchHandler = (host: string) => void;

let connectSwitchHandler: ConnectSwitchHandler | null = null;
let pendingConnectHost: string | null = null;
let openSeq = 0;

export interface PushOpenDeps {
  readonly getCurrentHost: () => string | undefined;
  readonly hasProfileForHost: (host: string) => Promise<boolean>;
}

async function defaultHasProfileForHost(host: string): Promise<boolean> {
  try {
    const manager = createProfileManager(createTauriBackend());
    await manager.loadProfiles();
    return manager.getAll().some((p) => p.host === host);
  } catch (err) {
    log.warn("Failed to load profiles for push open", err);
    return false;
  }
}

/** Register the mounted connect route's switch handler until `signal` aborts. */
export function onConnectPagePushSwitch(signal: AbortSignal, handler: ConnectSwitchHandler): void {
  if (signal.aborted) return;
  connectSwitchHandler = handler;
  let wasAuthenticated = authStore.getState().isAuthenticated;
  const unsub = authStore.subscribeSelector(
    (s) => s.isAuthenticated,
    (authed) => {
      const dropped = wasAuthenticated && !authed;
      wasAuthenticated = authed;
      if (!dropped || signal.aborted) return;
      try {
        const target = sessionStorage.getItem(QUICK_SWITCH_TARGET_KEY);
        if (target === null) return;
        sessionStorage.removeItem(QUICK_SWITCH_TARGET_KEY);
        pendingConnectHost = null;
        handler(target);
      } catch (err) {
        log.warn("Could not read push switch target", err);
      }
    },
  );
  signal.addEventListener(
    "abort",
    () => {
      unsub();
      if (connectSwitchHandler === handler) connectSwitchHandler = null;
    },
    { once: true },
  );
  if (pendingConnectHost !== null && !wasAuthenticated) {
    const host = pendingConnectHost;
    pendingConnectHost = null;
    handler(host);
  }
}

/** Handle one push notification tap for `instance`. */
export async function handlePushOpen(instance: string, deps: PushOpenDeps): Promise<void> {
  void desktop.pushRegistration.clear(instance);
  const targetHost = hostOfPushInstance(instance);
  if (targetHost === null) return;
  const mine = ++openSeq;
  if (!(await deps.hasProfileForHost(targetHost))) return;
  if (mine !== openSeq) return;

  if (authStore.getState().isAuthenticated) {
    if (deps.getCurrentHost() === targetHost) return;
    try {
      sessionStorage.setItem(QUICK_SWITCH_TARGET_KEY, targetHost);
    } catch (err) {
      log.warn("Could not store push switch target", err);
    }
    pendingConnectHost = null;
    clearAuth("server_switch");
    return;
  }

  if (connectSwitchHandler !== null) {
    pendingConnectHost = null;
    connectSwitchHandler(targetHost);
    return;
  }

  try {
    sessionStorage.setItem(QUICK_SWITCH_TARGET_KEY, targetHost);
  } catch (err) {
    log.warn("Could not store pending push switch target", err);
  }
  pendingConnectHost = targetHost;
}

/** Subscribe for the lifetime of the Android app to push notification taps. */
export function installPushOpenActions(
  getCurrentHost: () => string | undefined,
  signal: AbortSignal,
): void {
  if (!desktop.pushRegistration.supported) return;
  const deps: PushOpenDeps = {
    getCurrentHost,
    hasProfileForHost: defaultHasProfileForHost,
  };
  desktop.pushRegistration.onOpen(signal, (instance) => {
    void handlePushOpen(instance, deps);
  });
}

/** Test-only: clear module-level handler/pending state between unit tests. */
export function resetPushOpenActionsForTest(): void {
  connectSwitchHandler = null;
  pendingConnectHost = null;
  openSeq = 0;
}
