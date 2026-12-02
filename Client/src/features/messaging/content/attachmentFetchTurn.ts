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

async function acquireFetchSlot(userInitiated: boolean): Promise<void> {
  if (activeNetworkFetches < MAX_NETWORK_FETCHES) {
    activeNetworkFetches += 1;
    return;
  }
  // The releasing fetch hands its slot straight to the next waiter.
  await new Promise<void>((resolve) => {
    if (userInitiated) slotWaiters.unshift(resolve);
    else slotWaiters.push(resolve);
  });
}

/** Give the slot `awaitFetchTurn` granted back; call it once the download ended. */
export function releaseFetchSlot(): void {
  const next = slotWaiters.shift();
  if (next === undefined) activeNetworkFetches -= 1;
  else next();
}

/** Wait out a gateway block (unless the viewer asked for this load), then take a
 *  fetch slot. False when the session the load belonged to ended while it
 *  waited (no slot is held then). */
export async function awaitFetchTurn(generation: number, userInitiated = false): Promise<boolean> {
  if (!userInitiated) {
    await untilGatewayClear();
    if (generation !== currentGeneration()) return false;
  }
  await acquireFetchSlot(userInitiated);
  if (generation !== currentGeneration()) {
    releaseFetchSlot();
    return false;
  }
  if (userInitiated || !isGatewayBlocked()) return true;
  releaseFetchSlot();
  return awaitFetchTurn(generation, false);
}
