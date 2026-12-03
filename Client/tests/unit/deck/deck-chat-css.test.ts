// The Log density's stylesheet, from its Lightning CSS parse: it draws only
// ordinary message rows (server rows keep Cosy's look, C7), its px numbers are
// the ones the row estimate adds up (logGutter.ts), its time columns cut with
// an ellipsis, and it keeps the reaction chips' 24 px target. The scope,
// colour and motion rules are deck-fragment-policy.test.ts's.
import { describe, expect, it } from "vitest";
import type { DeckDeclaration, DeckRule } from "../../helpers/deck-css";
import { sheetRules } from "../../helpers/deckSheet";
import {
  LOG_FIRST_MARGIN_PX,
  LOG_GAP_PX,
  LOG_GUTTER_PX,
  LOG_LINE_PX,
  LOG_LIST_PAD_X_PX,
  LOG_REPLY_PX,
  LOG_ROW_MIN_PX,
  LOG_ROW_PAD_X_PX,
  LOG_TIGHT_GUTTER_PX,
  LOG_TIGHT_WHO_PX,
  LOG_TIME_PX,
  LOG_WHO_PX,
} from "../../../src/features/messaging/message-list/logGutter";

/** A Log row's top and bottom padding; logGutter.ts folds it into LOG_ROW_MIN_PX. */
const LOG_ROW_PAD_Y_PX = 2;
const RULES = sheetRules("app/deck-chat.css");
const LIST = "html.layout-deck.chat-log .messages-container.log-fit";
const ROW = `${LIST} .message:not(.call-row, .group-row, .pin-row, .welcome-row)`;
const TIGHT_ROW = `${LIST}.log-tight .message:not(.call-row, .group-row, .pin-row, .welcome-row)`;
const SERVER_ROWS = ["call-row", "group-row", "pin-row", "welcome-row"];
/** The day and NEW label parts drawn on a Log list (logLabels.ts), as parsed. */
const LABEL_PARTS = [
  ".msg-day-divider",
  ".msg-new-divider",
  ".msg-day-divider:has(:scope > .log-day) > .date",
  ".msg-new-divider:has(:scope > .log-new) > .line",
  ".msg-new-divider:has(:scope > .log-new)",
  ".msg-day-divider .date + .line",
  ".log-day",
  ".log-day-rel",
  ".msg-new-divider .label",
  ".log-new-count",
  ".msg-new-divider:has(:scope > .log-new) .label",
  ".log-new-count",
  ".log-new",
  ".log-new-rule",
  ".log-new-hint",
  ".log-new-hint .kbd",
];
/** The avatar and the gap after it, inside the name column. */
const AVATAR_PX = 18;
const AVATAR_GAP_PX = 7;

/** The rule whose selector list holds exactly `selector`. */
function rule(selector: string): DeckRule {
  const found = RULES.find((r) => r.selectors.includes(selector));
  if (found === undefined) throw new Error(`no rule for ${selector}`);
  return found;
}

function decl(selector: string, property: string): DeckDeclaration {
  const found = rule(selector).declarations.find((d) => d.property === property);
  if (found === undefined) throw new Error(`${selector} sets no ${property}`);
  return found;
}

/** Every px length in a declaration, in the order the parse holds them. */
function px(selector: string, property: string): number[] {
  const json = JSON.stringify(decl(selector, property).value);
  return [...json.matchAll(/"unit":"px","value":(-?[\d.]+)/g)].map((m) => Number(m[1]));
}

/** A keyword value as the parse holds it (`ellipsis`, `nowrap`, `hidden`). */
const word = (selector: string, property: string): string =>
  JSON.stringify(decl(selector, property).value);

describe("deck-chat.css", () => {
  it("draws message rows only, never the four server-row classes (C7)", () => {
    const onRows = RULES.flatMap((r) => r.selectors).filter((s) => /\.message(?![\w-])/.test(s));
    expect(onRows.length).toBeGreaterThan(10);
    for (const selector of onRows) {
      for (const cls of SERVER_ROWS) expect(selector, selector).toContain(`.${cls}`);
    }
    // Every other selector is the list root itself, or one of the day and NEW
    // label selectors, exactly these and in this order.
    const others = RULES.flatMap((r) => r.selectors).filter((s) => !onRows.includes(s));
    expect(others).toEqual([LIST, ...LABEL_PARTS.map((part) => `${LIST} ${part}`)]);
  });

  it("the CSS numbers equal logGutter.ts", () => {
    expect(LOG_GUTTER_PX).toBe(LOG_TIME_PX + LOG_GAP_PX + LOG_WHO_PX);
    expect(px(LIST, "padding-left")[0]! + px(LIST, "padding-right")[0]!).toBe(LOG_LIST_PAD_X_PX);
    expect(px(ROW, "padding")).toEqual([
      LOG_ROW_PAD_Y_PX,
      LOG_ROW_PAD_X_PX,
      LOG_ROW_PAD_Y_PX,
      LOG_GUTTER_PX,
    ]);
    expect(px(ROW, "min-height")).toEqual([LOG_ROW_MIN_PX]);
    expect(LOG_ROW_MIN_PX).toBe(LOG_LINE_PX + 2 * LOG_ROW_PAD_Y_PX);
    expect(px(ROW, "margin-top")).toEqual([LOG_FIRST_MARGIN_PX]);
    expect(px(`${ROW} .msg-text:not(.msg-text-jumbo)`, "line-height")).toEqual([LOG_LINE_PX]);
    // The gutter: the time, the gap, the avatar and its gap, then the name.
    expect(px(`${ROW} .msg-header`, "width")).toEqual([LOG_GUTTER_PX]);
    const time = `${ROW} :is(.msg-compact-time, .msg-hover-time)`;
    expect(px(time, "width")).toEqual([LOG_TIME_PX]);
    expect(px(`${ROW} .msg-compact-time`, "margin-right")).toEqual([
      LOG_GAP_PX + AVATAR_PX + AVATAR_GAP_PX,
    ]);
    expect(px(`${ROW} .msg-avatar`, "left")).toEqual([LOG_TIME_PX + LOG_GAP_PX]);
    expect(px(`${ROW} .msg-avatar`, "width")).toEqual([AVATAR_PX]);
    // A grouped row's time sits on the first text line.
    expect(px(`${ROW} .msg-hover-time`, "top")).toEqual([LOG_ROW_PAD_Y_PX]);
    expect(px(`${ROW} .msg-hover-time`, "line-height")).toEqual([LOG_LINE_PX]);
    // The reply quote's line and its top margin.
    const reply = `${ROW} .msg-reply-ref`;
    expect(px(reply, "height")[0]! + px(reply, "margin")[0]!).toBe(LOG_REPLY_PX);
  });

  it("the time columns cut with an ellipsis", () => {
    const time = `${ROW} :is(.msg-compact-time, .msg-hover-time)`;
    expect(word(time, "text-overflow")).toContain("ellipsis");
    expect(word(time, "white-space")).toContain("nowrap");
    expect(word(time, "overflow")).toContain("hidden");
  });

  it("reaction chips keep min-height 24px and gain min-width 24px", () => {
    const chips = RULES.filter((r) => r.selectors.some((s) => s.includes(".reaction-chip")));
    const heights = chips.flatMap((r) => r.declarations.filter((d) => d.property === "min-height"));
    expect(heights).toEqual([]);
    expect(px(`${ROW} .reaction-chip`, "min-width")).toEqual([24]);
    // The name is a 24 x 24 target too.
    expect(px(`${ROW} .msg-author`, "min-width")).toEqual([24]);
    expect(px(`${ROW} .msg-author`, "min-height")).toEqual([24]);
  });

  it("the tight numbers equal logGutter.ts", () => {
    expect(LOG_TIGHT_GUTTER_PX).toBe(LOG_TIME_PX + LOG_GAP_PX + LOG_TIGHT_WHO_PX);
    expect(px(TIGHT_ROW, "padding-left")).toEqual([LOG_TIGHT_GUTTER_PX]);
    expect(px(`${TIGHT_ROW} .msg-header`, "width")).toEqual([LOG_TIGHT_GUTTER_PX]);
    // No avatar: the name starts right after the time and the one gap.
    expect(word(`${TIGHT_ROW} .msg-avatar`, "display")).toContain("none");
    expect(px(`${TIGHT_ROW} .msg-compact-time`, "margin-right")).toEqual([LOG_GAP_PX]);
    expect(px(`${TIGHT_ROW} .msg-author`, "max-width")).toEqual([LOG_TIGHT_WHO_PX]);
    // Nothing else changes in the tight step: these five rules, one declaration each.
    const tight = RULES.filter((r) => r.selectors.some((sel) => sel.includes(".log-tight")));
    expect(tight.flatMap((r) => r.declarations.map((d) => d.property))).toEqual([
      "padding-left",
      "width",
      "display",
      "margin-right",
      "max-width",
    ]);
  });
});
