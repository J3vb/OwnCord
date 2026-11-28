/**
 * The composer's emoji, GIF and sticker popup in Command Deck on a desktop:
 * it opens above the emoji button with its arrow over it, and the emoji
 * picker names the emoji under the pointer in its footer.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { startFullSession } from "./helpers";
import { undersizedTargets } from "./support/a11yHarness";
import {
  findUnnamedControls,
  focusIndicator,
  keyboardReachable,
  Q1,
  textContrast,
} from "./support/accessibility";

test.use({ screenLayout: "deck", viewport: { width: 1333, height: 934 } });

async function openPicker(page: Page) {
  await startFullSession(page);
  await expect(page.locator("html")).toHaveClass(/layout-deck/);
  await page.locator(".emoji-btn").click();
  const popup = page.locator(".expression-popup.deck-pop");
  await expect(popup.locator(".emoji-picker .ep-category-label").first()).toBeVisible();
  await expect(popup.locator(".ep-loading")).toHaveCount(0);
  return popup;
}

test.describe("Command Deck emoji picker", () => {
  test("opens above the emoji button, names the emoji pointed at, Escape returns focus", async ({
    page,
  }) => {
    const popup = await openPicker(page);
    const button = (await page.locator(".emoji-btn").boundingBox())!;
    const box = (await popup.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(button.y);
    // The arrow's centre, from the panel's left edge, over the button's centre.
    const arrow = await popup.evaluate((el) => {
      const after = getComputedStyle(el, "::after");
      return { left: parseFloat(after.left) + parseFloat(after.width) / 2, shown: after.content };
    });
    expect(arrow.shown).not.toBe("none");
    expect(Math.abs(box.x + arrow.left - (button.x + button.width / 2))).toBeLessThanOrEqual(2);

    await popup.locator('.ep-emoji[data-emoji="😀"]').hover();
    await expect(popup.getByTestId("emoji-footer-name")).toHaveText(":grinning:");

    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
    await expect(page.locator(".emoji-btn")).toBeFocused();
  });

  test("targets", async ({ page }) => {
    const popup = await openPicker(page);
    expect(
      await undersizedTargets(popup.locator("button, [role=button]"), { skipHidden: true }),
    ).toEqual([]);
  });

  test("shared accessibility checks: names, keyboard, focus rings, text contrast", async ({
    page,
  }) => {
    const popup = await openPicker(page);
    expect(await findUnnamedControls(popup)).toEqual([]);

    // The tabs, the category rail and the grid are each reached with Tab,
    // and each shows a focus ring that meets Q1.
    const tab = popup.locator(".xp-tab.active");
    const rail = popup.locator(".ep-category-btn[tabindex='0']");
    const emoji = popup.locator(".ep-emoji[tabindex='0']");
    for (const target of [tab, rail, emoji]) {
      expect(await keyboardReachable(page, target)).toBe(true);
      expect((await focusIndicator(page)).problems).toEqual([]);
    }
    // Keyboard focus on a cell names it in the footer.
    await expect(popup.getByTestId("emoji-footer-name")).toHaveText(/^:.+:$/);

    const texts = [
      popup.locator(".ep-category-label").first(),
      popup.locator(".ep-deck-count"),
      popup.getByTestId("emoji-footer-name"),
      popup.locator(".ep-deck-hint"),
      popup.locator(".ep-deck-footer .kbd"),
    ];
    for (const text of texts) {
      await expect(text).toBeVisible();
      const { ratio, fg, bg } = await textContrast(text);
      expect(
        ratio,
        `${await text.evaluate((el) => el.className)} ${fg} on ${bg}`,
      ).toBeGreaterThanOrEqual(Q1.text);
    }
  });
});
