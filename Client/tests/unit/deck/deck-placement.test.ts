// The Deck's shared placement (lib/ui/deckPlacement.ts) and layout check
// (lib/ui/deckMode.ts). Their behaviour is pinned through the voice widget's
// popovers in voice-deck-popover.test.ts; this file holds only what the move
// added: the exported constants and the voice widget's re-exports.
import { describe, expect, it } from "vitest";
import { ARROW_INSET, EDGE, GAP, placePopover } from "../../../src/lib/ui/deckPlacement";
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
