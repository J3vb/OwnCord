/**
 * The client update the connected server offers right now, as the update
 * notifier last heard it. The banner's "See what's new" and the About tab's
 * update card both read it, so the notes shown are the ones the check returned.
 *
 * It also holds whether the user put the offer off (Later): the notifier then
 * shows no banner, and a phone points at the offer from its menu button and
 * drawer instead. A different version, or none, clears that.
 */

export interface AvailableUpdate {
  readonly version: string;
  /** The release notes the update feed sent (Markdown); may be empty. */
  readonly body: string;
  /** The server that offered it, which the install downloads from. */
  readonly serverUrl: string;
}

type Listener = (update: AvailableUpdate | null) => void;

let current: AvailableUpdate | null = null;
let dismissed = false;
const listeners = new Set<Listener>();
const dismissedListeners = new Set<Listener>();

function same(a: AvailableUpdate | null, b: AvailableUpdate | null): boolean {
  if (a === null || b === null) return a === b;
  return a.version === b.version && a.body === b.body && a.serverUrl === b.serverUrl;
}

export function getAvailableUpdate(): AvailableUpdate | null {
  return current;
}

/** The offer while it is put off, else null. */
function putOff(): AvailableUpdate | null {
  return dismissed ? current : null;
}

function notifyDismissed(): void {
  const value = putOff();
  for (const listener of dismissedListeners) listener(value);
}

export function setAvailableUpdate(next: AvailableUpdate | null): void {
  if (same(current, next)) return;
  const wasPutOff = putOff();
  // A newer version (or none) is a new offer the user has not put off.
  if (next === null || current === null || next.version !== current.version) dismissed = false;
  current = next;
  for (const listener of listeners) listener(current);
  if (putOff() !== wasPutOff) notifyDismissed();
}

/** Record that the user put the offer off (Later), or that it shows again. */
export function setAvailableUpdateDismissed(next: boolean): void {
  if (next === dismissed) return;
  const wasPutOff = putOff();
  dismissed = next;
  if (putOff() !== wasPutOff) notifyDismissed();
}

/** Calls `listener` now with the offer the user put off (null while there is
 *  none, or it is not put off), then on every change of that. */
export function subscribeDismissedUpdate(listener: Listener): () => void {
  dismissedListeners.add(listener);
  listener(putOff());
  return () => {
    dismissedListeners.delete(listener);
  };
}

/** Calls `listener` now with the current value, then on every change. */
export function subscribeAvailableUpdate(listener: Listener): () => void {
  listeners.add(listener);
  listener(current);
  return () => {
    listeners.delete(listener);
  };
}
