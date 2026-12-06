/**
 * The network turn every server image and media download takes: wait out a
 * gateway block, then hold one of a few slots while the bytes move. A load the
 * viewer asked for (a click) skips the block wait and goes to the front of the
 * queue, so it never sits behind the thumbnails the page asked for by itself.
 */

import { isGatewayBlocked, untilGatewayClear } from "@lib/net/gatewayBlock";
import { currentGeneration } from "./attachmentObjectUrls";

/** Downloads that may be in flight at once, so a block lifting does not release
 *  every waiting picture and clip in the same instant. Six is the usual per-host
 *  connection count. */
const MAX_NETWORK_FETCHES = 6;
let activeNetworkFetches = 0;
const slotWaiters: Array<() => void> = [];

/** A load's place in line. An automatic load can be promoted while it waits:
 *  the viewer clicked the same picture or clip, so the click's priority
 *  carries over to the one download both are waiting on. */
export interface FetchPriority {
  readonly userInitiated: boolean;
  /** Resolves once the load is promoted (never, for one that is not). */
  readonly promoted: Promise<void>;
  promote(): void;
}

export function fetchPriority(userInitiated: boolean): FetchPriority {
  const wakers: Array<() => void> = [];
  const priority = {
    userInitiated,
    promoted: new Promise<void>((resolve) => {
      if (userInitiated) resolve();
      else wakers.push(resolve);
    }),
    promote(): void {
      priority.userInitiated = true;
      for (const wake of wakers.splice(0)) wake();
    },
  };
  return priority;
}

async function acquireFetchSlot(priority: FetchPriority): Promise<void> {
  if (activeNetworkFetches < MAX_NETWORK_FETCHES) {
    activeNetworkFetches += 1;
    return;
  }
  // The releasing fetch hands its slot straight to the next waiter.
  await new Promise<void>((resolve) => {
    if (priority.userInitiated) {
      slotWaiters.unshift(resolve);
      return;
    }
    slotWaiters.push(resolve);
    void priority.promoted.then(() => moveToFront(resolve));
  });
}

/** A promoted waiter still in line goes to the front of it. */
function moveToFront(waiter: () => void): void {
  const i = slotWaiters.indexOf(waiter);
  if (i <= 0) return;
  slotWaiters.splice(i, 1);
  slotWaiters.unshift(waiter);
}

/** Give the slot `awaitFetchTurn` granted back; call it once the download ended. */
export function releaseFetchSlot(): void {
  const next = slotWaiters.shift();
  if (next === undefined) activeNetworkFetches -= 1;
  else next();
}

/** Wait out a gateway block (unless the viewer asked for this load, or does
 *  while it waits), then take a fetch slot. False when the session the load
 *  belonged to ended while it waited (no slot is held then). */
export async function awaitFetchTurn(
  generation: number,
  priority: FetchPriority,
): Promise<boolean> {
  if (!priority.userInitiated) {
    await Promise.race([untilGatewayClear(), priority.promoted]);
    if (generation !== currentGeneration()) return false;
  }
  await acquireFetchSlot(priority);
  if (generation !== currentGeneration()) {
    releaseFetchSlot();
    return false;
  }
  if (priority.userInitiated || !isGatewayBlocked()) return true;
  releaseFetchSlot();
  return awaitFetchTurn(generation, priority);
}
