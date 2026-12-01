// The Command Deck call view's switch in unit cases: seed its preview key, and
// check that a layout the switch is off for creates none of a change's parts.
import { expect } from "vitest";

const PREVIEW_KEY = "owncord:settings:deckCallPreview";

/** Turn on the call view's preview key, as the app reads it (`loadPref`). */
export function useDeckCallPreview(): void {
  localStorage.setItem(PREVIEW_KEY, JSON.stringify(true));
}

/** The grid root has no Deck class, and nothing in it matches `selectors`. */
export function expectNothingNew(root: HTMLElement, selectors: readonly string[]): void {
  expect(root.classList.contains("video-grid--deck")).toBe(false);
  for (const selector of selectors) {
    expect(root.matches(selector), selector).toBe(false);
    expect(root.querySelector(selector), selector).toBeNull();
  }
}
