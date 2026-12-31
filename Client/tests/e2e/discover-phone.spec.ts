/**
 * Discover in the Android app: a page over the sign-in page, with the picked server's details and
 * the filters each one Back away. Only the picked server is contacted, and every control is large
 * enough for a finger, also on the narrowest phone.
 */
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { expectNoPageScroll, horizontalOverflow } from "./support/a11yHarness";
import { findUnnamedControls, Q1, textContrast } from "./support/accessibility";
import { LISTED, openSignIn, tunnels } from "./support/discover";
import { PIXEL_7, SMALL_PHONE } from "./support/phone";

const TOUCH = 44;

/** Controls lower or narrower than a finger needs. */
async function tooSmall(root: Locator): Promise<string[]> {
  const small: string[] = [];
  for (const el of await root.locator("button, input, select, .discover-link").all()) {
    const box = await el.boundingBox();
    if (box !== null && (box.width < TOUCH || box.height < TOUCH)) {
      small.push(`${await el.textContent()}: ${box.width}x${box.height}`);
    }
  }
  return small;
}

const discover = (page: Page) => page.getByTestId("discover-page");
const card = (page: Page, name: string) => page.locator(".discover-card", { hasText: name });
const join = (page: Page) => page.getByTestId("discover-join");

for (const phone of [PIXEL_7, SMALL_PHONE]) {
  test.describe(`Discover on a phone, ${phone.name}`, () => {
    test.use(phone.use);

    test("goes from the first launch to a filled sign-up form", async ({ page }) => {
      await openSignIn(page);
      await expect(page.getByRole("tab", { name: "Discover" })).toHaveCount(0);
      await page.getByTestId("discover-browse").tap();
      await expect(page.locator(".discover-card")).toHaveCount(2);
      expect(await tunnels(page)).not.toContain(LISTED);
      expect(await tooSmall(discover(page))).toEqual([]);
      expect(await findUnnamedControls(discover(page))).toEqual([]);
      expect(await horizontalOverflow(discover(page))).toBe(0);
      expect((await textContrast(page.locator(".discover-foot"))).ratio).toBeGreaterThanOrEqual(
        Q1.text,
      );

      await card(page, "Game Night").tap();
      await expect(page.locator(".discover-status")).toContainText("Reachable");
      await expect(card(page, "Game Night")).toBeHidden();
      await expect(join(page)).toBeInViewport({ ratio: 1 });
      expect(await tooSmall(discover(page))).toEqual([]);
      expect(await tunnels(page)).not.toContain("music.example:8443");

      await join(page).tap();
      await expect(discover(page)).toHaveCount(0);
      await expect(page.locator("#host")).toHaveValue(LISTED);
      await expect(page.locator("#username")).toBeInViewport();
      await expectNoPageScroll(page);
    });

    test("Back closes the filters, then the details, then the page", async ({ page }) => {
      await openSignIn(page);
      await page.getByTestId("discover-browse").tap();
      await page.getByTestId("discover-filters").tap();
      const sheet = page.getByTestId("discover-filter-sheet");
      await sheet.getByTestId("discover-tag").selectOption("music");
      expect(await tooSmall(sheet)).toEqual([]);
      await page.goBack();
      await expect(sheet).toHaveCount(0);
      await expect(page.getByTestId("discover-filters")).toHaveText("Filters (1)");
      await expect(page.locator(".discover-card")).toHaveCount(1);

      await card(page, "Studio Corner").tap();
      await expect(join(page)).toBeVisible();
      await page.goBack();
      await expect(card(page, "Studio Corner")).toBeVisible();
      await page.goBack();
      await expect(discover(page)).toHaveCount(0);
    });
  });
}

test.describe("Discover on a phone, later", () => {
  test.use(PIXEL_7.use);

  test("the Add Server dialog leads to the page", async ({ page }) => {
    await openSignIn(page);
    await expect(page.getByTestId("discover-browse")).toBeVisible();
    await page.locator(".server-panel-toggle").tap();
    await page.locator(".btn-add-server").tap();
    const browse = page.getByTestId("browse-servers");
    expect((await browse.boundingBox())!.height).toBeGreaterThanOrEqual(TOUCH);
    await browse.tap();
    await expect(page.locator(".modal-overlay")).toHaveCount(0);
    await expect(page.locator(".discover-card")).toHaveCount(2);
  });
});
