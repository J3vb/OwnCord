// The running layout for a unit case that checks what each layout creates:
// Classic, or Deck on a desktop. A Deck phone is `useDeckDesktop()` followed
// by `usePhone()` from ./phoneMedia, which this builds on.
import { usePhone } from "./phoneMedia";

/** Classic on a desktop: no `layout-deck` class, no coarse pointer. */
export function useClassic(): void {
  document.documentElement.classList.remove("layout-deck");
  usePhone(false);
}

/** Deck on a desktop: the `layout-deck` class, no coarse pointer. */
export function useDeckDesktop(): void {
  document.documentElement.classList.add("layout-deck");
  usePhone(false);
}
