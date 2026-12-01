/**
 * Whether the call view wears the Command Deck chrome. A module of its own so
 * tests can mock the switch.
 */
import { isDeckDesktop } from "@lib/ui/deckMode";

/** Deck on a desktop. */
export function deckCallOn(): boolean {
  return isDeckDesktop();
}
