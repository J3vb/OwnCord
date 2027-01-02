import type { BrowserContext } from "@playwright/test";

/** The layout a test profile starts on. `fresh` seeds nothing: the profile is
 *  an empty one, as a new install's is. */
export type ScreenLayoutOption = "classic" | "deck" | "fresh";

/**
 * Stores the screen layout in every page of `context` before the app's first
 * load, only when no layout is stored yet, so a spec that sets or clears its
 * own layout wins in either script order. A context script also reaches
 * pop-out windows. It also writes the marker that the one-time move to Command
 * Deck is settled (`owncord:settings:deckSwitchDone`), so a seeded Classic
 * stays Classic whatever else a spec stores. A spec that tests the move itself
 * must start from `"fresh"` or clear that marker before the app loads. The
 * marker that the new app's notice was seen keeps that dialog out of the way.
 */
export async function seedScreenLayout(
  context: BrowserContext,
  layout: ScreenLayoutOption,
): Promise<void> {
  if (layout === "fresh") return;
  await context.addInitScript((value) => {
    try {
      const key = "owncord:settings:screenLayout";
      if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(value));
      const settled = "owncord:settings:deckSwitchDone";
      if (localStorage.getItem(settled) === null) localStorage.setItem(settled, "true");
      const seen = "owncord:settings:newAppNoticeSeen";
      if (localStorage.getItem(seen) === null) localStorage.setItem(seen, "true");
    } catch {
      // Storage is unavailable on this document (an opaque origin): nothing to seed.
    }
  }, layout);
}
