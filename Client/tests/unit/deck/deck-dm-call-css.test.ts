// The Deck's call marks in the chat tabs and the popup's call strip slot,
// pinned from the deck.css parse (tests/helpers/deck-css.ts). The colour rule
// itself is enforced for every rule in deck-css.test.ts.
import { describe, expect, it } from "vitest";
import { declarationOf, rulesFor } from "../../helpers/deck-css";

const TAB = "html.layout-deck .deck-dm-tab";

describe("a Deck chat tab in a call", () => {
  it("draws a green fill bar on its top edge when in a call or calling, and a yellow one while it rings", () => {
    for (const state of ["in-call", "calling"]) {
      const bar = `${TAB}.${state}::before`;
      expect(rulesFor(bar), bar).toHaveLength(1);
    }
    const shared = rulesFor(`${TAB}.in-call::before`)[0]!;
    expect(shared.selectors).toEqual([
      `${TAB}.in-call::before`,
      `${TAB}.calling::before`,
      `${TAB}.ringing::before`,
    ]);
    // Green and yellow are fills only: the bar is one.
    expect(declarationOf(`${TAB}.in-call::before`, "background")?.vars).toEqual(["--green"]);
    // The ringing rule comes after the shared one, so it wins the cascade.
    const ringing = rulesFor(`${TAB}.ringing::before`);
    expect(ringing).toHaveLength(2);
    expect(ringing[1]!.declarations.find((d) => d.property === "background")?.vars).toEqual([
      "--yellow",
    ]);
    expect(declarationOf(`${TAB}.in-call::before`, "position")).toBeDefined();
  });

  it("keeps the call line in the normal text colour", () => {
    expect(declarationOf(`${TAB}.in-call .deck-dm-tab-line`, "color")?.vars).toEqual([
      "--text-normal",
    ]);
  });
});

describe("the popup's call strip slot", () => {
  it("takes its own height and never shrinks, between the header and the messages", () => {
    const slot = "html.layout-deck .deck-dm-popup-call-slot";
    expect(rulesFor(slot)).toHaveLength(1);
    expect(declarationOf(slot, "flex")).toBeDefined();
    expect(rulesFor(`${slot} .dcp-row-text`)).toHaveLength(1);
    expect(rulesFor(`${slot} .dcp-controls--compact`)).toHaveLength(1);
  });
});

describe("the popup's call video follows its resized box with CSS only", () => {
  const POPUP = "html.layout-deck .deck-dm-popup";
  const VIDEO = "html.layout-deck .deck-dm-popup-call-slot .dcp-video";

  it("the popup is a size container, so cqh units read its drawn height", () => {
    const rules = rulesFor(POPUP).filter((r) => r.media === null);
    const container = rules
      .flatMap((r) => r.declarations)
      .find((d) => d.property === "container-type");
    expect(JSON.stringify(container?.value)).toContain("size");
    // Its size is still inline (the resize draws width and height), not a rule of this one.
    expect(JSON.stringify(container?.value)).not.toContain("inline-size");
  });

  it("the video's height is a share of the popup's, never given a floor, so the composer keeps room", () => {
    const height = declarationOf(VIDEO, "height");
    const text = JSON.stringify(height?.value);
    expect(text).toContain("cqh");
    expect(text).toContain("min");
    expect(text).toContain("max");
    // No floor: a clamp's minimum would beat its maximum in a 240 px popup and clip the composer.
    expect(text).not.toContain("clamp");
    // Layout only: no colour, no spacing token.
    expect(height?.vars).toEqual([]);
    expect(declarationOf(VIDEO, "flex")).toBeDefined();
  });
});
