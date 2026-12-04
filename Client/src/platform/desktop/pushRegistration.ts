// Push through UnifiedPush (`src-tauri/src/push.rs`, `PushPlugin.kt`). Only the
// Android app has it; desktop hosts keep their socket while open and have no
// push to wake them. The host side (`./pushRegistrationHost.ts`) loads on
// first use, so none of it lands in the startup chunk.
import { isAndroidHost } from "@lib/hostPlatform";
import { createLogger } from "@lib/logger";
import type { PushRegistration } from "../contracts/pushRegistration";

const log = createLogger("push");

type Host = typeof import("./pushRegistrationHost");

function host(): Promise<Host> {
  return import("./pushRegistrationHost");
}

/** Runs `use` on the host side; `fallback` when it cannot load, so no call rejects. */
async function withHost<T>(use: (h: Host) => Promise<T>, fallback: T): Promise<T> {
  let h: Host;
  try {
    h = await host();
  } catch (err) {
    log.warn("Push host side unavailable", err);
    return fallback;
  }
  return use(h);
}

function runVoid(fn: (h: Host) => Promise<void>): Promise<void> {
  return isAndroidHost() ? withHost(fn, undefined) : Promise.resolve();
}

function listenHost(fn: (h: Host) => void): void {
  if (!isAndroidHost()) return;
  host().then(fn, (err: unknown) => log.warn("Push host side unavailable", err));
}

export const pushRegistration: PushRegistration = {
  get supported() {
    return isAndroidHost();
  },
  async status() {
    return isAndroidHost() ? withHost((h) => h.status(), null) : null;
  },
  async choose(distributor) {
    return isAndroidHost() ? withHost((h) => h.choose(distributor), false) : false;
  },
  async register(request) {
    return isAndroidHost()
      ? withHost((h) => h.register(request), { ok: false, reason: "failed" })
      : { ok: false, reason: "failed" };
  },
  unregister(instance) {
    return runVoid((h) => h.unregister(instance));
  },
  unregisterHost(hostName) {
    return runVoid((h) => h.unregisterHost(hostName));
  },
  clear(instance) {
    return runVoid((h) => h.clear(instance));
  },
  follow(signal, onEvent) {
    listenHost((h) => h.follow(signal, onEvent));
  },
  onOpen(signal, handler) {
    listenHost((h) => h.onOpen(signal, handler));
  },
};
