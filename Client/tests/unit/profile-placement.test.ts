// Where the profile card goes (features/profiles/profilePlacement.ts). The
// point placement's behaviour is pinned by user-profile-popup.test.ts, which
// runs it through position(); these cases pin the Command Deck's placeBeside.
import { describe, expect, it } from "vitest";
import { placeBeside, placeNearPoint } from "../../src/features/profiles/profilePlacement";

const VIEW = { width: 1280, height: 720 };
const CARD = { width: 320, height: 400 };

/** A DOMRect-shaped box; jsdom has no DOMRect constructor with fields. */
function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

describe("placeBeside", () => {
  it("prefers the right of the rect, top aligned, arrow at its middle", () => {
    const p = placeBeside(rect(100, 200, 200, 40), CARD, VIEW);
    expect(p).toEqual({ left: 310, top: 200, maxHeight: 704, arrow: 20, side: "right" });
  });

  it("flips to the left when the card does not fit on the right", () => {
    const p = placeBeside(rect(1040, 300, 228, 38), CARD, VIEW);
    expect(p.side).toBe("left");
    expect(p.left).toBe(1040 - 10 - 320);
  });

  it("with no room either side, takes the roomier side pushed inside the window", () => {
    const narrow = { width: 500, height: 720 };
    expect(placeBeside(rect(300, 100, 150, 30), CARD, narrow)).toMatchObject({
      side: "left",
      left: 8,
    });
    expect(placeBeside(rect(20, 100, 150, 30), CARD, narrow)).toMatchObject({
      side: "right",
      left: 172,
    });
  });

  it("clamps the top inside the window and keeps the arrow on the rect", () => {
    const low = placeBeside(rect(100, 650, 200, 40), CARD, VIEW);
    expect(low.top).toBe(720 - 8 - 400);
    expect(low.arrow).toBe(650 + 20 - low.top);
    const high = placeBeside(rect(100, -30, 200, 40), CARD, VIEW);
    expect(high.top).toBe(8);
  });

  it("keeps the arrow off the corners and caps the height at the window", () => {
    expect(placeBeside(rect(100, 200, 200, 4), CARD, VIEW).arrow).toBe(18);
    const tall = placeBeside(rect(100, 700, 200, 20), { width: 320, height: 900 }, VIEW);
    expect(tall).toMatchObject({ top: 8, maxHeight: 704, arrow: 704 - 18 });
  });
});

describe("placeNearPoint", () => {
  it("takes the card's own width", () => {
    expect(placeNearPoint(100, 100, { width: 320, height: 200 }, VIEW)).toEqual({
      left: 108,
      top: 100,
    });
    expect(placeNearPoint(1200, 100, { width: 320, height: 200 }, VIEW).left).toBe(1200 - 328);
  });
});
