import { afterEach, describe, expect, it, vi } from "vitest";
import { claimListSurface, isListSurfaceHeld } from "../../src/features/messaging/listSurfaces";
import { runSessionResets } from "../../src/lib/net/sessionRegistry";

describe("listSurfaces", () => {
  const releases: (() => void)[] = [];
  const claim = (id: number, onDisplaced?: () => void): (() => void) | null => {
    const release = claimListSurface(id, onDisplaced);
    if (release !== null) releases.push(release);
    return release;
  };

  afterEach(() => {
    for (const release of releases.splice(0)) release();
  });

  it("calls the holder's onDisplaced before the new claim returns", () => {
    const seen: string[] = [];
    claim(5, () => seen.push(`displaced, held=${String(isListSurfaceHeld(5))}`));
    const release = claim(5);
    seen.push("claimed");
    expect(seen).toEqual(["displaced, held=false", "claimed"]);
    expect(release).not.toBeNull();
    expect(isListSurfaceHeld(5)).toBe(true);
  });

  it("never displaces a holder with no onDisplaced: the claimer is refused", () => {
    claim(6);
    const late = vi.fn();
    expect(claim(6, late)).toBeNull();
    expect(late).not.toHaveBeenCalled();
    expect(isListSurfaceHeld(6)).toBe(true);
  });

  it("release clears only its own claim", () => {
    const first = claim(7, () => {})!;
    const second = claim(7)!;
    first(); // displaced already: must not drop the second claim
    expect(isListSurfaceHeld(7)).toBe(true);
    second();
    expect(isListSurfaceHeld(7)).toBe(false);
    second(); // twice is harmless
    expect(claim(7)).not.toBeNull();
  });

  it("a release inside onDisplaced does not drop the new claim", () => {
    let releaseOld: (() => void) | null = null;
    releaseOld = claim(8, () => releaseOld?.());
    claim(8);
    expect(isListSurfaceHeld(8)).toBe(true);
  });

  it("a session reset drops every claim", () => {
    claim(9);
    runSessionResets("user");
    expect(isListSurfaceHeld(9)).toBe(false);
  });
});
