/**
 * Command Deck at 200 % zoom (WCAG 1.4.4, 1.4.10): the Deck areas at the
 * effective 640x400 viewport (`support/zoom-reflow.ts` has the model), each
 * at the default 16 px text and at the largest, 20 px. Runs in the parity job;
 * Deck is set here. Later Deck areas add their cases inside the loop, so each
 * one runs at both text sizes.
 */
import { expect, test } from "./fixtures";
import {
  ZOOM_VIEWPORT,
  expectSettingsTabReflows,
  openConnectSettings,
  settingsTabs,
} from "./support/zoom-reflow";

test.use({ screenLayout: "deck", viewport: ZOOM_VIEWPORT, deviceScaleFactor: 1 });

for (const fontSize of [16, 20]) {
  test.describe(`Command Deck at 200 % zoom, ${fontSize} px text`, () => {
    test.beforeEach(async ({ context }) => {
      await context.addInitScript((size) => {
        localStorage.setItem("owncord:settings:fontSize", JSON.stringify(size));
      }, fontSize);
    });

    test("every Settings tab fits in the window", async ({ page }, testInfo) => {
      const panel = await openConnectSettings(page);
      await expect(page.locator("[data-testid='settings-overlay']")).toHaveClass(/deck-settings/);
      const tabs = await settingsTabs(page).allInnerTexts();
      expect(tabs.length, "settings tabs rendered").toBeGreaterThan(0);
      for (const tab of tabs) await expectSettingsTabReflows(page, panel, tab, testInfo);
    });
  });
}
