// jsdom applies no stylesheets, so the Deck call view's rules are pinned from
// the Lightning CSS parse of deck-stage.css (tests/helpers/deck-css.ts). The
// shared fragment policy is in deck-fragment-policy.test.ts.
import { describe, expect, it } from "vitest";
import { sheetRules } from "../../helpers/deckSheet";
import { sheetValues } from "../../helpers/sheetValues";
import { PHONE_LAYOUT_QUERY } from "../../../src/lib/ui/phoneLayout";
import { DECK_DOCK_SPACE, DECK_STRIP_SPACE } from "../../../src/features/voice/videoGrid/deckSpace";

const rules = () => sheetRules("app/deck-stage.css");
const { valueOf, parsed, declarations } = sheetValues(rules);

const ROOT = "html.layout-deck .video-grid--deck";
const STRIP = `${ROOT} > .video-grid__strip`;
const NARROW = "@container (max-width: 560px)";

describe("deck-stage.css: the call view's room", () => {
  it("pads the root by the room the strip and (with the call bar) the dock take, so an audio-only call's cards clear both", () => {
    expect(valueOf(ROOT, "padding-top")).toBe(parsed("padding-top", `${DECK_STRIP_SPACE}px`));
    expect(declarations(ROOT, "padding-bottom")).toEqual([]);
    expect(valueOf(`${ROOT}.video-grid--call`, "padding-bottom")).toBe(
      parsed("padding-bottom", `${DECK_DOCK_SPACE}px`),
    );
  });
});

describe("deck-stage.css: the status strip", () => {
  it("runs along the top of the call, 30 px tall, in place of the corner View bar", () => {
    expect(valueOf(STRIP, "top")).toBe(parsed("top", "8px"));
    expect(valueOf(STRIP, "bottom")).toBe(parsed("bottom", "auto"));
    expect(valueOf(STRIP, "left")).toBe(parsed("left", "12px"));
    expect(valueOf(STRIP, "right")).toBe(parsed("right", "12px"));
    expect(valueOf(STRIP, "height")).toBe(parsed("height", "30px"));
  });

  it("cuts the LIVE text short with an ellipsis, and shows the line only while it is not hidden", () => {
    const text = `${ROOT} .video-grid__live-text`;
    expect(valueOf(text, "text-overflow")).toBe(parsed("text-overflow", "ellipsis"));
    expect(valueOf(text, "white-space")).toBe(parsed("white-space", "nowrap"));
    expect(valueOf(`${ROOT} .video-grid__live:not([hidden])`, "display")).toBe(
      parsed("display", "flex"),
    );
  });

  it("marks the checked layout with an inset accent edge and a fill: two cues", () => {
    const checked = `${ROOT} .video-grid__layout [role="radio"][aria-checked="true"]`;
    expect(valueOf(checked, "box-shadow")).toBe(
      parsed("box-shadow", "inset 0 -2px 0 var(--accent)"),
    );
    expect(valueOf(checked, "background")).toBe(parsed("background", "var(--bg-active)"));
  });

  it("keeps a hidden Chat hidden: the strip buttons' display skips [hidden]", () => {
    const shown = `${ROOT} .video-grid__strip-btn:not([hidden])`;
    expect(valueOf(shown, "display")).toBe(parsed("display", "inline-flex"));
    expect(declarations(`${ROOT} .video-grid__strip-btn`, "display")).toEqual([]);
  });

  it("drops Pop out call's label under 560 px, keeping its icon", () => {
    expect(valueOf(`${ROOT} .video-grid__strip-label`, "display", NARROW)).toBe(
      parsed("display", "none"),
    );
  });

  it("in the phone query, shows the strip again and hides the dock's own View and Chat", () => {
    expect(valueOf(STRIP, "display", PHONE_LAYOUT_QUERY)).toBe(parsed("display", "flex"));
    for (const btn of ["chat", "views"]) {
      expect(
        valueOf(
          `${ROOT} .video-grid__controls .video-fs-btn--${btn}`,
          "display",
          PHONE_LAYOUT_QUERY,
        ),
      ).toBe(parsed("display", "none"));
    }
  });

  it("puts every coarse-pointer rule in the phone query", () => {
    const coarse = rules().filter((r) => (r.media ?? "").includes("pointer: coarse"));
    expect(coarse.length).toBeGreaterThan(0);
    for (const r of coarse) expect(r.media).toBe(PHONE_LAYOUT_QUERY);
  });
});

describe("deck-stage.css: the dock", () => {
  const DOCK = `${ROOT} .deck-dock`;
  const BUTTON = `${DOCK} > button`;
  const LEAVE = `${DOCK} > .video-fs-btn--leave`;
  const DOCK_NARROW = "@container (max-width: 640px)";

  it("spans the call 60 px tall, 8 px off the bottom, inside the 68 px the tiles leave", () => {
    expect(valueOf(DOCK, "left")).toBe(parsed("left", "12px"));
    expect(valueOf(DOCK, "right")).toBe(parsed("right", "12px"));
    expect(valueOf(DOCK, "bottom")).toBe(parsed("bottom", "8px"));
    expect(valueOf(DOCK, "height")).toBe(parsed("height", "60px"));
    expect(8 + 60).toBe(DECK_DOCK_SPACE);
    expect(valueOf(DOCK, "transform")).toBe(parsed("transform", "none"));
  });

  it("draws squared 62 x 46 buttons with the icon above the label, and Leave 74 wide", () => {
    expect(valueOf(BUTTON, "width")).toBe(parsed("width", "62px"));
    expect(valueOf(BUTTON, "height")).toBe(parsed("height", "46px"));
    expect(valueOf(BUTTON, "border-radius")).toBe(parsed("border-radius", "var(--radius-sm)"));
    expect(valueOf(`${BUTTON} > svg`, "order")).toBe(parsed("order", "-1"));
    expect(valueOf(LEAVE, "width")).toBe(parsed("width", "74px"));
    expect(valueOf(LEAVE, "background")).toBe(parsed("background", "var(--danger-fill)"));
  });

  it("marks a pressed control with an inset accent edge and a fill", () => {
    const pressed = `${BUTTON}[aria-pressed="true"]`;
    expect(valueOf(pressed, "box-shadow")).toBe(
      parsed("box-shadow", "inset 0 -2px 0 var(--accent)"),
    );
    expect(valueOf(pressed, "background")).toBe(parsed("background", "var(--bg-active)"));
  });

  it("keeps the camera arrow 24 px wide and the Android extras 46 px square, unlabelled", () => {
    expect(valueOf(`${DOCK} > .video-fs-btn--device`, "width")).toBe(parsed("width", "24px"));
    for (const extra of [".talk-btn--call", ".route-btn"]) {
      expect(valueOf(`${DOCK} > ${extra}`, "width")).toBe(parsed("width", "46px"));
    }
  });

  it("under 640 px drops the labels and the room line, with 40 x 40 buttons", () => {
    for (const part of [".deck-btn-label", ".deck-dock-line"]) {
      expect(valueOf(`${ROOT} ${part}`, "display", DOCK_NARROW)).toBe(parsed("display", "none"));
    }
    expect(valueOf(BUTTON, "width", DOCK_NARROW)).toBe(parsed("width", "40px"));
    expect(valueOf(BUTTON, "height", DOCK_NARROW)).toBe(parsed("height", "40px"));
    expect(valueOf(LEAVE, "width", DOCK_NARROW)).toBe(parsed("width", "40px"));
  });
});
