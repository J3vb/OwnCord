/**
 * The Log day and NEW labels as deck-chat.css draws them on a list in Log:
 * each takes exactly the 32 px the row estimate gives an item that is not a
 * message, at the default and the largest text size, and the label sits
 * inside that box.
 */
// Same stylesheet order as main.ts: tokens, the border-box reset, then app.
import "../../src/styles/tokens.css";
import "../../src/styles/base.css";
import "../../src/styles/app.css";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setRunningScreenLayout } from "@lib/prefs/screenLayout";
import {
  renderDayDivider,
  renderNewDivider,
} from "../../src/features/messaging/message-list/renderers";
import { preloadLogLabels } from "../../src/features/messaging/message-list/logLabelsLoad";

/** Lets a new divider take the Log label its load adds a microtask later. */
const labelled = async (): Promise<void> => {
  await preloadLogLabels();
};

const html = document.documentElement;
/** The height estimateItemHeight gives every item that is not a message. */
const ITEM_PX = 32;

/** A drawn item's height the way the list records it: its box and its margins. */
const measured = (el: HTMLElement): number => {
  const style = getComputedStyle(el);
  return el.offsetHeight + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
};

const shown = (el: Element | null): boolean =>
  el !== null && (el as HTMLElement).getBoundingClientRect().width > 0;

describe("the Log labels on an 800 px list", () => {
  let root: HTMLElement;

  beforeEach(async () => {
    await document.fonts.ready;
    setRunningScreenLayout("deck");
    await preloadLogLabels();
    html.classList.add("layout-deck", "chat-log");
    root = document.createElement("div");
    root.className = "messages-container log-fit";
    root.style.width = "800px";
    document.body.appendChild(root);
  });

  afterEach(() => {
    root.remove();
    setRunningScreenLayout("classic");
    html.classList.remove("layout-deck", "chat-log");
    html.style.removeProperty("--font-size");
  });

  for (const fontPx of [16, 20]) {
    it(`the day and NEW labels take exactly 32 px with their margins (${fontPx} px text)`, async () => {
      html.style.setProperty("--font-size", `${fontPx}px`);
      const day = renderDayDivider(new Date().toISOString());
      const fresh = renderNewDivider(3);
      await labelled();
      root.append(day, fresh);
      for (const item of [day, fresh]) {
        expect(measured(item)).toBe(ITEM_PX);
        const box = item.getBoundingClientRect();
        for (const part of item.querySelectorAll<HTMLElement>(".log-label, .label")) {
          const r = part.getBoundingClientRect();
          expect(r.top).toBeGreaterThanOrEqual(box.top);
          expect(r.bottom).toBeLessThanOrEqual(box.bottom);
        }
      }
      // The Log label is shown in place of the Classic date and rules.
      expect(shown(day.querySelector(".log-day"))).toBe(true);
      expect(shown(day.querySelector(".date"))).toBe(false);
      expect(shown(fresh.querySelector(".log-new-count"))).toBe(true);
      expect(shown(fresh.querySelector(":scope > .line"))).toBe(false);
      // "NEW" and "· 3" read as one label: the two halves touch on one line.
      const label = fresh.querySelector(".label")!.getBoundingClientRect();
      const count = fresh.querySelector(".log-new-count")!.getBoundingClientRect();
      expect(Math.abs(count.left - label.right)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(count.top - label.top)).toBeLessThanOrEqual(0.5);
    });
  }

  it("in Log, a divider drawn before the labels loaded keeps its Classic date and rules", async () => {
    const day = renderDayDivider(new Date().toISOString());
    const fresh = renderNewDivider(3);
    await labelled();
    for (const item of [day, fresh]) item.querySelector(".log-label")!.remove();
    root.append(day, fresh);
    expect(shown(day.querySelector(".date"))).toBe(true);
    expect(shown(fresh.querySelector(":scope > .line"))).toBe(true);
    for (const item of [day, fresh]) expect(measured(item)).toBe(ITEM_PX);
  });

  it("a list in Cosy draws the Classic divider parts and no label", async () => {
    html.classList.remove("chat-log");
    const day = renderDayDivider(new Date().toISOString());
    const fresh = renderNewDivider(3);
    await labelled();
    root.append(day, fresh);
    expect(shown(day.querySelector(".log-day"))).toBe(false);
    expect(shown(day.querySelector(".date"))).toBe(true);
    expect(shown(fresh.querySelector(".log-new"))).toBe(false);
    expect(fresh.querySelectorAll(":scope > .line")).toHaveLength(2);
    expect(shown(fresh.querySelector(":scope > .line"))).toBe(true);
  });
});
