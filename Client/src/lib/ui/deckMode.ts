/**
 * Whether this load runs the Command Deck on a desktop. The phone layout keeps
 * its own rows under Deck, so Deck-only controls, placement and menus check
 * this, not the layout class alone.
 */
import { isPhoneLayout } from "./phoneLayout";

/** Deck is the running layout and the window is not in the phone layout. */
export function isDeckDesktop(): boolean {
  return document.documentElement.classList.contains("layout-deck") && !isPhoneLayout();
}
