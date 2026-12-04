/**
 * A tap on an Android push notification opens the app on that notification's
 * server: the host side reports which registration it was for, and only a
 * server that is still saved here is switched to. Loaded in the Android app
 * only, from startup.
 */
import { createLogger } from "@lib/logger";
import { normalizeHostForCertCompare } from "@lib/net/hostNormalize";
import { desktop } from "../../platform/desktop";
import { loadSavedServers } from "../server-rail/switchServer";
import { hostOfPushInstance } from "./pushInstance";
import { routePushOpen } from "./pushOpenRoute";

const log = createLogger("push-open");

let latest = 0;

/** Route the tap on `instance`'s notification, if its server is saved here. */
export async function handlePushOpen(instance: string): Promise<void> {
  const tapped = hostOfPushInstance(instance);
  if (tapped === null) return;
  const key = normalizeHostForCertCompare(tapped);
  const mine = ++latest;
  let host: string;
  let name: string;
  try {
    const profile = (await loadSavedServers()).find(
      (p) => normalizeHostForCertCompare(p.host) === key,
    );
    if (profile === undefined) return;
    host = profile.host;
    name = profile.name !== "" ? profile.name : profile.host;
  } catch (err) {
    log.warn("Saved servers unreadable for a push tap", err);
    return;
  }
  // A later tap wins over one still looking its server up.
  if (mine !== latest) return;
  routePushOpen(host, name);
}

/** Listen for taps on push notifications until `signal` aborts. */
export function startPushOpens(signal: AbortSignal): void {
  desktop.pushRegistration.onOpen(signal, (instance) => void handlePushOpen(instance));
}
