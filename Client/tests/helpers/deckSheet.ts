// What a stylesheet held to a Deck colour policy needs besides the policy
// itself: its parsed rules, and the selectors that break the rule that every
// selector is scoped to Command Deck.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDeckCss, type DeckRule } from "./deck-css";

/** The parsed rules of a stylesheet under src/styles, e.g. "app/server-tabs.css". */
export function sheetRules(file: string): readonly DeckRule[] {
  return parseDeckCss(readFileSync(join(process.cwd(), "src/styles", file), "utf8"));
}

/** The lines of src/styles/app.css, the @import manifest whose order is the cascade. */
export function appCssLines(): string[] {
  return readFileSync(join(process.cwd(), "src/styles/app.css"), "utf8").split("\n");
}

/** The prefixes a Deck-scoped selector may start with: Deck itself, High Contrast, the Log
 *  density and motion that reduced motion turns off. */
const DECK_PREFIXES = [
  "html.layout-deck ",
  "html.layout-deck.high-contrast ",
  "html.layout-deck.chat-log ",
  "html.layout-deck:not(.reduced-motion) ",
];

/** True for `html.layout-deck` itself or a selector under one of the Deck prefixes. */
export function deckScoped(selector: string): boolean {
  return selector === "html.layout-deck" || DECK_PREFIXES.some((p) => selector.startsWith(p));
}

/** Every selector in `rules` that is not Deck-scoped. */
export function unscopedSelectors(rules: readonly DeckRule[]): string[] {
  return rules.flatMap((r) => r.selectors.filter((s) => !deckScoped(s)));
}
