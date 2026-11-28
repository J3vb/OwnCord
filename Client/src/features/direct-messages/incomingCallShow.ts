/**
 * The incoming call's one show switch, and the preload of its Command Deck card.
 *
 * Every show or hide of the ring banner goes through `setShown`. Outside Deck
 * on a desktop (checked once, when the banner is created) it only writes the
 * banner's display, as before. In Deck on a desktop it also preloads the lazy
 * `incomingCallDeck.ts`, which puts the banner in a card under the top bar
 * beside the extras: the banner keeps `role="alert"` and its own text. Until
 * the module loads, or if it never does (no toast), the banner draws as today.
 * The extras show only while the ring is shown and the window is not in the
 * phone layout; this file decides that, and the card only draws it.
 */
import { setOwnedTimeout } from "@lib/dom";
import { isDeckDesktop } from "@lib/ui/deckMode";
import { isPhoneLayout, onPhoneLayoutChange } from "@lib/ui/bottomSheet";
import type { RingState } from "@lib/voice/callRing";

/** Shows the card (`on`), with its extras for `ring` or without them (null);
 *  `delayMs` is the countdown bar's animation-delay. */
export type CallCard = (on: boolean, ring: RingState | null, delayMs: number) => void;

/** Puts `root` in the Deck card; the card goes with `signal`. */
export type CallCardFactory = (root: HTMLElement, signal: AbortSignal) => CallCard;

export interface CallShow {
  readonly setRing: (ring: RingState | null) => void;
  readonly setShown: (on: boolean) => void;
}

/**
 * The bar's animation-delay for each draw of a ring. A ring keeps one
 * RingState object while it rings (a channel or view change hands the same one
 * back), and a new ring or a redial makes a new one, stamped with its
 * `startedAt`. The bar counts from that stamp, so a ring the DM call panel
 * answered first shows only what is left of its window; a ring with no stamp
 * counts from when it is first seen here. Returns the delay: 0 or negative.
 */
export function createRingTracker(): (ring: RingState, now: number) => number {
  let last: RingState | null = null;
  let since = 0;
  return (ring, now) => {
    if (ring !== last) {
      last = ring;
      since = ring.startedAt ?? now;
    }
    return since - now;
  };
}

const loadCard = async (): Promise<CallCardFactory> =>
  (await import("./incomingCallDeck")).createCallCard;

export function createShowSwitch(
  root: HTMLElement,
  signal: AbortSignal,
  load: () => Promise<CallCardFactory> = loadCard,
): CallShow {
  const track = createRingTracker();
  let card: CallCard | null = null;
  let ring: RingState | null = null;
  let shown = false;

  function setShown(on: boolean): void {
    shown = on;
    root.style.display = on ? "" : "none";
    const extrasFor = on && !isPhoneLayout() ? ring : null;
    card?.(on, extrasFor, extrasFor === null ? 0 : track(extrasFor, Date.now()));
  }

  setShown(false);
  if (isDeckDesktop()) {
    // The preload: a failure is ignored and leaves today's banner.
    setOwnedTimeout(
      signal,
      () => {
        load().then(
          (create) => {
            if (signal.aborted) return;
            card = create(root, signal);
            setShown(shown);
          },
          () => undefined,
        );
      },
      0,
    );
    onPhoneLayoutChange(() => setShown(shown), signal);
  }
  return {
    // Seen from the ring's first call, so a late load does not lengthen the bar.
    setRing: (next) => {
      ring = next;
      if (next !== null) track(next, Date.now());
    },
    setShown,
  };
}
