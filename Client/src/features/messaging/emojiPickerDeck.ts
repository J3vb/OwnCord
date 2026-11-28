/**
 * The emoji picker's Command Deck parts, created only when the composer opens
 * it in Deck on a desktop: a counter beside the heading of the category
 * scrolled to ("1 / 9" for a catalog group, the emoji count for Recent and
 * Server), and a footer naming the emoji under the pointer or the keyboard
 * focus (`:grinning:`) with the multi-pick hint and the Enter key.
 *
 * It reads the picker's cells and headings only; picking stays in
 * EmojiPicker.ts. Text is set with textContent, never as markup.
 */
import { clearChildren, createElement, setText } from "@lib/dom";
import { keyChip } from "@lib/ui/keyChip";
import { buildCustomEmojiNode } from "./content/customEmoji";
import { buildEmojiImage, showsAsImage } from "./content/emojiImage";
import { emojiCatalog } from "./emojiCatalog";
import { messagingText } from "../../i18n/messaging";

/** The categories that are not a catalog group: they show their size, not their place. */
const OWN_CATEGORIES: ReadonlySet<string> = new Set([
  "emoji.category.recent",
  "emoji.category.server",
]);

/** The name shown for an emoji: a server emoji's own `:token:`, a catalog
 *  emoji's first shortcode, or the character itself when it has none. */
export function emojiName(emoji: string): string {
  if (emoji.length > 2 && emoji.startsWith(":") && emoji.endsWith(":")) return emoji;
  const name = emojiCatalog()?.byChar.get(emoji)?.names[0];
  return name === undefined ? emoji : `:${name}:`;
}

/** The heading of the category `name` in `scrollArea` and its counter text,
 *  or null when that category is not shown. */
export function categoryCounter(
  scrollArea: HTMLElement,
  name: string | undefined,
): { label: HTMLElement; text: string } | null {
  const labels = [...scrollArea.querySelectorAll<HTMLElement>(".ep-category-label")];
  const label = labels.find((l) => l.dataset.category === name);
  if (name === undefined || label === undefined) return null;
  if (OWN_CATEGORIES.has(name)) return { label, text: label.dataset.count ?? "" };
  const groups = labels.filter((l) => !OWN_CATEGORIES.has(l.dataset.category ?? ""));
  return { label, text: `${groups.indexOf(label) + 1} / ${groups.length}` };
}

/** The picture of an emoji for the footer, drawn as its cell would be. */
function emojiPicture(emoji: string): Node {
  const custom = buildCustomEmojiNode(emoji);
  if (custom !== null) return custom;
  return showsAsImage(emoji) ? buildEmojiImage(emoji) : document.createTextNode(emoji);
}

function createFooter(): {
  footer: HTMLElement;
  preview: HTMLElement;
  name: HTMLElement;
} {
  const footer = createElement("div", { class: "ep-deck-footer", "data-testid": "emoji-footer" });
  const preview = createElement("span", { class: "ep-deck-preview", "aria-hidden": "true" });
  const name = createElement("span", { class: "ep-deck-name", "data-testid": "emoji-footer-name" });
  const text = createElement("div", { class: "ep-deck-text" });
  text.append(
    name,
    createElement("span", { class: "ep-deck-hint" }, messagingText("emoji.deck.addSeveral")),
  );
  footer.append(
    preview,
    text,
    keyChip(messagingText("emoji.deck.enterKey")),
    createElement("span", { class: "sr-only" }, messagingText("emoji.deck.enterHint")),
  );
  return { footer, preview, name };
}

/**
 * Add the Deck parts to a picker: `root` gets the `ep-deck` class and the
 * footer, and the footer follows pointer and focus inside `scrollArea`.
 * Returns what the category tracking calls when another category is
 * scrolled to. Every listener ends with `signal`.
 */
export function createEmojiPickerDeck(
  root: HTMLElement,
  scrollArea: HTMLElement,
  signal: AbortSignal,
): (category: string | undefined) => void {
  root.classList.add("ep-deck");
  const { footer, preview, name } = createFooter();
  root.appendChild(footer);
  const counter = createElement("span", { class: "ep-deck-count", "aria-hidden": "true" });
  let shown: string | null = null;

  function show(target: EventTarget | null): void {
    const cell = target instanceof Element ? target.closest<HTMLElement>(".ep-emoji") : null;
    const emoji = cell?.dataset.emoji;
    if (emoji === undefined || emoji === shown) return;
    shown = emoji;
    clearChildren(preview);
    preview.appendChild(emojiPicture(emoji));
    setText(name, emojiName(emoji));
  }

  scrollArea.addEventListener("pointerover", (e) => show(e.target), { signal });
  scrollArea.addEventListener("focusin", (e) => show(e.target), { signal });

  return (category) => {
    const found = categoryCounter(scrollArea, category);
    if (found === null || found.text === "") {
      counter.remove();
      return;
    }
    setText(counter, found.text);
    found.label.appendChild(counter);
  };
}
