/**
 * One mounted message list per channel id. A list keeps per-channel module
 * state (its reading position, whether the live tail is in view), so two
 * lists for one channel would overwrite each other's. A list claims its
 * channel when it mounts and releases it when it is destroyed.
 *
 * A claim on a channel another list holds displaces that holder when it
 * offered `onDisplaced`: the callback runs synchronously, before the new claim
 * returns, so the old list writes its state before the new one reads it. A
 * holder that offered none is never displaced; the new claim is refused.
 */
import { createLogger } from "@lib/logger";
import { registerSessionReset } from "@lib/net/sessionRegistry";

interface Holder {
  readonly onDisplaced: (() => void) | undefined;
}

const log = createLogger("list-surfaces");

const holders = new Map<number, Holder>();

/** Releases the claim it came from; a no-op once that claim was displaced or released. */
export type ReleaseListSurface = () => void;

/**
 * Claim `channelId` for a list. Returns its release, or null when a holder
 * that cannot be displaced keeps the channel (logged).
 */
export function claimListSurface(
  channelId: number,
  onDisplaced?: () => void,
): ReleaseListSurface | null {
  const held = holders.get(channelId);
  if (held !== undefined) {
    if (held.onDisplaced === undefined) {
      log.info("A second message list for a channel was refused its claim", { channelId });
      return null;
    }
    // Out first, so the holder's own release inside the callback is a no-op.
    holders.delete(channelId);
    try {
      held.onDisplaced();
    } catch (err: unknown) {
      // The new list still claims and mounts; a broken holder must not take it down too.
      log.error("A displaced message list failed to tear down", { channelId, err });
    }
  }
  const holder: Holder = { onDisplaced };
  holders.set(channelId, holder);
  return () => {
    if (holders.get(channelId) === holder) holders.delete(channelId);
  };
}

/**
 * True while a list holds `channelId`.
 * @public
 */
export function isListSurfaceHeld(channelId: number): boolean {
  return holders.has(channelId);
}

void registerSessionReset("messaging:listSurfaces", () => holders.clear()); // app-lifetime
