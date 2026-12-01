/**
 * Whether the call view wears the Command Deck chrome. A module of its own so
 * tests can mock the switch.
 */
import { isDeckDesktop } from "@lib/ui/deckMode";
import { loadPref } from "@lib/prefs/preferences";

/** Deck on a desktop, with the preview key set (the app never writes it). */
export function deckCallOn(): boolean {
  return isDeckDesktop() && loadPref("deckCallPreview", false);
}
