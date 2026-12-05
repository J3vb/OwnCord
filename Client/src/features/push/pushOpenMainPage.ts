/**
 * The main page's side of a push notification tap: a tap for another saved
 * server is the same switch as picking that server, and is asked first during
 * a call, which the switch would end. A tap for the server already open does
 * nothing.
 */
import { normalizeHostForCertCompare } from "@lib/net/hostNormalize";
import { voiceStore } from "@stores/voice.store";
import { takePushOpens } from "./pushOpenRoute";

interface MainPageConnection {
  getConfig(): { readonly host?: string | null };
}

/** `alwaysAsk`: ask even with the switch question turned off. */
type RequestServerSwitch = (host: string, name: string, alwaysAsk?: boolean) => void;

/** Take taps until `signal` aborts, switching through `requestSwitch`. */
export function takeMainPagePushOpens(
  signal: AbortSignal,
  api: MainPageConnection,
  requestSwitch: RequestServerSwitch,
): void {
  takePushOpens(signal, (host, name) => {
    const here = api.getConfig().host ?? "";
    if (normalizeHostForCertCompare(here) === normalizeHostForCertCompare(host)) return;
    requestSwitch(host, name, voiceStore.getState().currentChannelId !== null);
  });
}
