// The message the reader is looking at: the topmost message row of the mounted
// message list. A full-ready resync refetches a detached window around it
// (P2-T4), a reload keeps the rows a reader scrolled up to, and the dispatcher
// holds no handle on the list, so the list registers its lookup here while it
// is mounted.

/** Where the reader is in a mounted list: the topmost message row in view, and
 *  whether the list sits at its bottom. */
export interface ReaderSpot {
  readonly id: number;
  readonly atBottom: boolean;
}

type AnchorLookup = (channelId: number) => ReaderSpot | null;

// Every mounted list registers, so a second list (a thread panel beside the
// channel) never evicts the first. Registration order is kept: the newest wins.
const lookups = new Set<AnchorLookup>();

/** Register the mounted list's lookup. The returned function unregisters only
 *  this registration. */
export function registerReadingAnchor(fn: AnchorLookup): () => void {
  lookups.add(fn);
  return () => {
    lookups.delete(fn);
  };
}

/** A list answers null for a channel that is not its own, so the newest list
 *  that does answer is the one showing `channelId`. */
function readerSpot(channelId: number): ReaderSpot | null {
  let found: ReaderSpot | null = null;
  for (const lookup of lookups) found = lookup(channelId) ?? found;
  return found;
}

/** The id of the topmost visible message in `channelId`'s mounted list, or null. */
export function readingAnchor(channelId: number): number | null {
  return readerSpot(channelId)?.id ?? null;
}

/** The reader's row while they are scrolled up from the bottom of the list, or
 *  null: a reader at the bottom follows the tail, so a reload need not hold
 *  their place. */
export function heldReadingAnchor(channelId: number): number | null {
  const spot = readerSpot(channelId);
  return spot === null || spot.atBottom ? null : spot.id;
}
