/**
 * A boxed key label for a Command Deck hint ("Enter", "Esc"). It is drawn
 * only: the chip is hidden from screen readers, and the control it belongs to
 * names its key in `aria-keyshortcuts` or in visually hidden text beside it.
 */
import { createElement } from "../dom";

export function keyChip(label: string): HTMLSpanElement {
  return createElement("span", { class: "kbd", "aria-hidden": "true" }, label);
}
