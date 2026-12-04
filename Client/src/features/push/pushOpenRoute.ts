/**
 * Where a tap on a push notification goes once it is known to be for a saved
 * server: to the page that is up. The main page asks before it leaves its
 * server (`requestServerSwitch`), the connect page signs in to the tapped one.
 * A tap while neither is up waits for the next to mount. Kept free of other
 * imports: both pages take from here at mount.
 */

export type PushOpenHandler = (host: string, name: string) => void;

let handler: PushOpenHandler | null = null;
let held: { readonly host: string; readonly name: string } | null = null;

/** Take taps until `signal` aborts; one held from before goes to `open` now. */
export function takePushOpens(signal: AbortSignal, open: PushOpenHandler): void {
  if (signal.aborted) return;
  handler = open;
  signal.addEventListener(
    "abort",
    () => {
      if (handler === open) handler = null;
    },
    { once: true },
  );
  const waiting = held;
  held = null;
  if (waiting !== null) open(waiting.host, waiting.name);
}

/** Hand a tap for the saved server at `host` (named `name`) to the page that is up. */
export function routePushOpen(host: string, name: string): void {
  if (handler !== null) handler(host, name);
  else held = { host, name };
}

/** @internal Tests only. */
export function resetPushOpenRouteForTest(): void {
  handler = null;
  held = null;
}
