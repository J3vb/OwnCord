/**
 * Command Deck target sizes (WCAG 2.5.8, 24 x 24 px) for the areas a Deck PR
 * adds or resizes, in Deck on a desktop at 1280 x 720. Runs in the parity job;
 * Deck is set here. Each area adds its own case.
 */
import { test, expect } from "./fixtures";
import { openSettings, startFullSession, switchSettingsTab } from "./helpers";
import { undersizedTargets } from "./support/a11yHarness";
import {
  findUnnamedControls,
  focusIndicator,
  keyboardReachable,
  Q1,
  textContrast,
} from "./support/accessibility";

test.use({ screenLayout: "deck", viewport: { width: 1280, height: 720 } });

test.describe("Command Deck targets", () => {
  test("the Settings window", async ({ page }) => {
    await startFullSession(page);
    await openSettings(page);
    const panel = page.locator(".deck-settings .settings-panel");
    await expect(panel).toBeVisible();
    for (const tab of ["Account", "Appearance"]) {
      await switchSettingsTab(page, tab);
      expect(
        await undersizedTargets(panel.locator("button, [role=button]"), { skipHidden: true }),
        tab,
      ).toEqual([]);
    }
  });

  test("the Settings window: names, keyboard, focus rings, text contrast", async ({ page }) => {
    await startFullSession(page);
    await openSettings(page);
    const panel = page.locator(".deck-settings .settings-panel");
    await switchSettingsTab(page, "Appearance");
    expect(await findUnnamedControls(panel)).toEqual([]);

    // The search field in the bar, the active tab and a segment are reached
    // with Tab, each with a focus ring that meets Q1.
    const targets = [
      panel.getByTestId("settings-search"),
      panel.locator(".settings-nav-item.active"),
      panel.locator(".segmented [role=radio][tabindex='0']").first(),
      panel.locator(".settings-close-btn"),
    ];
    for (const target of targets) {
      expect(await keyboardReachable(page, target)).toBe(true);
      expect((await focusIndicator(page)).problems).toEqual([]);
    }

    const texts = [
      panel.locator(".settings-deck-bar .deck-eyebrow"),
      panel.locator(".settings-deck-group"),
      panel.locator(".settings-deck-page"),
      panel.locator(".settings-cat").first(),
      panel.locator(".settings-nav-item.active"),
      panel.locator(".settings-section-label").first(),
      panel.locator(".setting-label").first(),
      panel.locator(".settings-esc-label"),
      panel.locator(".segmented .level-opt.active").first(),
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
