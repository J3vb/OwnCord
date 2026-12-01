// The Deck's shared placement (lib/ui/deckPlacement.ts) and layout check
// (lib/ui/deckMode.ts). Their behaviour is pinned through the voice widget's
// popovers in voice-deck-popover.test.ts; this file holds only what the move
// added: the exported constants and the voice widget's re-exports.
import { describe, expect, it } from "vitest";
import {
  ARROW_INSET,
  EDGE,
  GAP,
  placeBelow,
  placePopover,
} from "../../../src/lib/ui/deckPlacement";
import { isDeckDesktop } from "../../../src/lib/ui/deckMode";
import * as voicePopover from "../../../src/features/voice/widget/deckPopover";

describe("deckPlacement", () => {
  it("exports the window edge, the arrow gap and the arrow inset", () => {
    expect({ EDGE, GAP, ARROW_INSET }).toEqual({ EDGE: 8, GAP: 10, ARROW_INSET: 18 });
  });

  it("is what the voice widget re-exports, under its old names", () => {
    expect(voicePopover.placePopover).toBe(placePopover);
    expect(voicePopover.isDeckPopoverMode).toBe(isDeckDesktop);
  });
});

/** A 30 px tall search box at y 40. */
const box = (left: number, width: number): DOMRect => new DOMRect(left, 40, width, 30);

describe("placeBelow", () => {
  const viewport = { width: 1000, height: 700 };

  it("hangs the panel under the box, centred on it, as tall as the window leaves", () => {
    expect(placeBelow(box(400, 200), 300, viewport)).toEqual({
      left: 350,
      top: 70 + GAP,
      maxHeight: 700 - 70 - GAP - EDGE,
      arrow: 150,
    });
  });

  it("is pushed in from each edge, with the arrow kept over the box", () => {
    expect(placeBelow(box(20, 40), 300, viewport)).toMatchObject({ left: EDGE, arrow: 40 - EDGE });
    expect(placeBelow(box(940, 40), 300, viewport)).toMatchObject({
      left: 1000 - 300 - EDGE,
      arrow: 960 - 692,
    });
  });

  it("clamps the arrow clear of the corners and the height at zero", () => {
    expect(placeBelow(box(-30, 20), 300, viewport).arrow).toBe(ARROW_INSET);
    expect(placeBelow(box(1010, 20), 300, viewport).arrow).toBe(300 - ARROW_INSET);
    expect(placeBelow(new DOMRect(0, 690, 40, 30), 300, viewport).maxHeight).toBe(0);
  });
});
