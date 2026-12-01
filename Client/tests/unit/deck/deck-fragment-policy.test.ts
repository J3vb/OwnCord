// One policy for the Deck fragments: the stylesheets imported between
// server-tree.css and deck.css, one per area. jsdom applies no stylesheets, so
// each is checked from its Lightning CSS parse (tests/helpers/deck-css.ts):
// its place in the cascade, the Deck prefix on every selector, the colour
// rules, and no motion or outline. Rules special to one fragment belong in
// that fragment's own test.
import { describe, expect, it } from "vitest";
import {
  COLOUR_PROPERTIES,
  parseDeckCss,
  type DeckDeclaration,
  type DeckRule,
} from "../../helpers/deck-css";
import { appCssLines, sheetRules, unscopedSelectors } from "../../helpers/deckSheet";

/** The fragments in import order. A new fragment is added just before deck.css. */
const FRAGMENTS = [
  "deck-shared.css",
  "deck-pickers.css",
  "deck-menus.css",
  "deck-call.css",
  "deck-people.css",
  "deck-settings.css",
  "deck-chat.css",
  "deck-forums.css",
  "deck-login.css",
  "deck-search.css",
  "deck-composer.css",
  "deck-share.css",
  "deck-profile.css",
  "deck-dialogs.css",
  "deck-stage.css",
] as const;

/** Every selector in this fragment draws the Log density of the main chat's list. */
const LOG_FRAGMENT = "deck-chat.css";
const LOG_LIST = ".messages-container.log-fit";

/** The one animation allowed: the incoming call's countdown bar, only where motion is wanted. */
const COUNTDOWN = {
  file: "deck-call.css",
  media: "prefers-reduced-motion: no-preference",
  prefix: "html.layout-deck:not(.reduced-motion) ",
};

/** Tokens a fragment never uses as a text colour: accent text is --accent-text, and the
 *  faint and micro greys are too weak for text. */
const NOT_TEXT = new Set(["--accent", "--text-faint", "--text-micro"]);

/** A selector that names a control, whose edge is --border-control, never --border. */
const CONTROL =
  /(^|[\s>+~(,])(button|input|select)(?![\w-])|\[role=|\.(segmented|level-opt|kbd)(?![\w-])/;

function motionAllowed(file: string, rule: DeckRule, d: DeckDeclaration): boolean {
  return (
    file === COUNTDOWN.file &&
    d.property.startsWith("animation") &&
    (rule.media ?? "").includes(COUNTDOWN.media) &&
    rule.selectors.every((s) => s.startsWith(COUNTDOWN.prefix))
  );
}

function declarationBreaches(file: string, rule: DeckRule, d: DeckDeclaration): string[] {
  const where = `${file}: ${rule.selectors[0]} { ${d.property} }`;
  const out: string[] = [];
  for (const c of d.literalColours) out.push(`${where}: literal colour ${c}`);
  if (d.property.startsWith("outline") && d.property !== "outline-offset") {
    out.push(`${where}: outline`);
  }
  if (/^(transition|animation)/.test(d.property) && !motionAllowed(file, rule, d)) {
    out.push(`${where}: motion`);
  }
  if (d.property === "color") {
    for (const v of d.vars) if (NOT_TEXT.has(v)) out.push(`${where}: ${v} as text`);
  }
  const onControl = rule.selectors.some((s) => CONTROL.test(s));
  if (onControl && COLOUR_PROPERTIES.has(d.property) && d.vars.includes("--border")) {
    out.push(`${where}: --border on a control`);
  }
  return out;
}

/** Every breach of the fragment policy in `rules`, read as the fragment `file`. */
function fragmentBreaches(file: string, rules: readonly DeckRule[]): string[] {
  const out = unscopedSelectors(rules).map((s) => `${file}: ${s} is not Deck-scoped`);
  for (const rule of rules) {
    if (file === LOG_FRAGMENT) {
      for (const s of rule.selectors) {
        if (!s.includes(LOG_LIST)) out.push(`${file}: ${s} is not on the Log list`);
      }
    }
    for (const d of rule.declarations) out.push(...declarationBreaches(file, rule, d));
  }
  return out;
}

describe("Deck fragments", () => {
  // Read as text, as the other order cases do: the @import order is not a
  // rule any parse shows.
  it("are imported after server-tree.css, in the table's order, with deck.css last", () => {
    const lines = appCssLines();
    const tree = lines.indexOf('@import "./app/server-tree.css";');
    expect(tree).toBeGreaterThan(0);
    const expected = [...FRAGMENTS, "deck.css"].map((f) => `@import "./app/${f}";`);
    expect(lines.slice(tree + 1, tree + 1 + expected.length)).toEqual(expected);
    expect(lines.findLast((l) => l.startsWith("@import"))).toBe(expected.at(-1));
  });

  it.each(FRAGMENTS)("%s is parsed and holds the policy", (file) => {
    const rules = sheetRules(`app/${file}`);
    expect(rules.length).toBeGreaterThan(0);
    expect(fragmentBreaches(file, rules)).toEqual([]);
  });
});

describe("the fragment policy", () => {
  const P = "html.layout-deck";

  it("accepts the Deck, High Contrast, Log and full-motion prefixes", () => {
    const fixture = parseDeckCss(`
      ${P} .a { margin: 0; }
      ${P}.high-contrast .b { margin: 0; }
      ${P}.chat-log .c { margin: 0; }
      ${P}:not(.reduced-motion) .d { margin: 0; }
    `);
    expect(fragmentBreaches("deck-x.css", fixture)).toEqual([]);
    expect(fragmentBreaches("deck-x.css", parseDeckCss(".a { margin: 0; }"))).toEqual([
      "deck-x.css: .a is not Deck-scoped",
    ]);
  });

  it("catches a literal colour, an outline, motion and the text colours it bans", () => {
    const fixture = parseDeckCss(`
      ${P} .a { color: #fff; }
      ${P} .b { outline: none; outline-offset: 2px; }
      ${P} .c { transition: opacity 0.1s; }
      ${P} .d { color: var(--accent); }
      ${P} .e { color: var(--text-faint); background: var(--text-micro); }
    `);
    expect(fragmentBreaches("deck-x.css", fixture)).toEqual([
      "deck-x.css: html.layout-deck .a { color }: literal colour rgb",
      "deck-x.css: html.layout-deck .b { outline }: outline",
      "deck-x.css: html.layout-deck .c { transition }: motion",
      "deck-x.css: html.layout-deck .d { color }: --accent as text",
      "deck-x.css: html.layout-deck .e { color }: --text-faint as text",
    ]);
  });

  it("catches --border on a control and lets --border-control and a panel through", () => {
    const fixture = parseDeckCss(`
      ${P} .x button { border: 1px solid var(--border); }
      ${P} .x [role=radio] { border-color: var(--border); }
      ${P} .x .kbd { border: 1px solid var(--border-control); }
      ${P} .x .buttons-row, ${P} .x .selected { border: 1px solid var(--border); }
    `);
    expect(fragmentBreaches("deck-x.css", fixture)).toHaveLength(2);
  });

  it("allows the countdown animation only in deck-call.css, under no-preference and full motion", () => {
    const css = `@media (prefers-reduced-motion: no-preference) {
      ${COUNTDOWN.prefix}.bar { animation: shrink 30s linear; }
    }`;
    expect(fragmentBreaches(COUNTDOWN.file, parseDeckCss(css))).toEqual([]);
    expect(fragmentBreaches("deck-x.css", parseDeckCss(css))).toHaveLength(1);
    const anyMotion = `${COUNTDOWN.prefix}.bar { animation: shrink 30s linear; }`;
    expect(fragmentBreaches(COUNTDOWN.file, parseDeckCss(anyMotion))).toHaveLength(1);
  });

  it("holds every selector of the Log fragment to the Log list", () => {
    const fixture = parseDeckCss(`
      ${P}.chat-log .messages-container.log-fit .message { margin: 0; }
      ${P}.chat-log .messages-container .message { margin: 0; }
    `);
    expect(fragmentBreaches(LOG_FRAGMENT, fixture)).toEqual([
      `${LOG_FRAGMENT}: html.layout-deck.chat-log .messages-container .message is not on the Log list`,
    ]);
  });
});
