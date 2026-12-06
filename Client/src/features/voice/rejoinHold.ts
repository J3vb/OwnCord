// A planned server restart took the user out of their call, and the client
// will put them back once the server is up again (the connection handlers'
// restart rejoin). Until that rejoin happens, is given up, or its window
// ends, the call counts as still going for the Android call service
// (backgroundCall.ts): stopping the service now would mean starting it again
// from the background at the rejoin, which Android 12+ refuses, and the call
// would come back with a silent microphone.
//
// The service's notification stays up meanwhile, so its buttons still work:
// Leave gives the rejoin up (abandonCallRejoin), and Mute sets the mute the
// rejoin takes, as a mute made outside a call does for the next one.

import { registerSessionReset } from "@lib/net/sessionRegistry";

let held = false;
/** The user left the held call: the rejoin must not put them back. */
let abandoned = false;
let expiry: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function setHeld(next: boolean): void {
  if (expiry !== null) clearTimeout(expiry);
  expiry = null;
  if (held === next) return;
  held = next;
  for (const listener of listeners) listener();
}

/** Hold the call until `expiresAt` (a Date.now() time), when the rejoin
 *  window ends. */
export function holdCallForRejoin(expiresAt: number): void {
  abandoned = false;
  const wait = expiresAt - Date.now();
  setHeld(wait > 0);
  if (wait > 0) expiry = setTimeout(releaseCallRejoinHold, wait);
}

/** The rejoin happened, or will not: the call is what the voice store says. */
export function releaseCallRejoinHold(): void {
  abandoned = false;
  setHeld(false);
}

/** The user left the call while it was held: no rejoin, and the hold ends.
 *  Unlike the window running out, this outlasts the hold until the rejoin
 *  asks (rejoinAbandoned) or a new hold starts. */
export function abandonCallRejoin(): void {
  if (!held) return;
  abandoned = true;
  setHeld(false);
}

/** Whether the user left the held call before its rejoin came. */
export function rejoinAbandoned(): boolean {
  return abandoned;
}

export function callHeldForRejoin(): boolean {
  return held;
}

/** Calls `listener` when the hold starts or ends; returns the unsubscribe. */
export function onCallRejoinHoldChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// A sign-out or server switch ends any rejoin with the session it belonged to.
void registerSessionReset("voice:rejoin-hold", releaseCallRejoinHold, { phase: "session" });
