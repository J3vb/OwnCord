// The running layout for a unit case that checks what each layout creates:
// Classic, Deck on a desktop, or Deck on a phone. It builds on ./phoneMedia.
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

/** Deck on a phone: the `layout-deck` class and a coarse pointer. */
export function useDeckPhone(): void {
  useDeckDesktop();
  usePhone();
}
