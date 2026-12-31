/**
 * The Discover tab of the desktop sign-in page: the public server list with the picked server's
 * details beside it. Only the picked server is contacted, looking at it never raises the
 * certificate prompt, and Join hands over to the normal sign-up form.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { findUnnamedControls, keyboardReachable, Q1, textContrast } from "./support/accessibility";
import { undersizedTargets } from "./support/a11yHarness";
import { FINGERPRINT, LISTED, openSignIn, SERVERS, tunnels } from "./support/discover";

async function openDiscover(page: Page, serverList?: Record<string, unknown>[] | string) {
  await openSignIn(page, serverList);
  await page.getByRole("tab", { name: "Discover" }).click();
}

const card = (page: Page, name: string) => page.locator(".discover-card", { hasText: name });
const details = (page: Page) => page.getByTestId("discover-details");
const firstUse = (page: Page, host: string, fingerprint = FINGERPRINT.toUpperCase()) =>
  page.evaluate(
    (payload) => {
      const w = window as unknown as {
        __tauriEmitEvent: (name: string, payload: unknown) => void;
      };
      w.__tauriEmitEvent("cert-tofu", payload);
    },
    { host, fingerprint, status: "first_use" },
  );

for (const layout of ["classic", "deck"] as const) {
  test.describe(`Discover, ${layout} layout`, () => {
    test.use({ screenLayout: layout, viewport: { width: 1333, height: 860 } });

    test("lists the servers that are up and contacts only the picked one", async ({ page }) => {
      await openDiscover(page);
      await expect(page.locator(".discover-card")).toHaveCount(2);
      await expect(page.locator(".login-form, .form-container").first()).toBeHidden();
      expect(await tunnels(page)).not.toContain(LISTED);

      await card(page, "Game Night").click();
      await expect(details(page).locator("h2")).toHaveText("Game Night");
      await expect(details(page).locator(".discover-status")).toContainText("Reachable");
      const after = await tunnels(page);
      expect(after).toContain(LISTED);
      expect(after).not.toContain("music.example:8443");

      const root = page.locator(".connect-page");
      expect(await findUnnamedControls(root)).toEqual([]);
      for (const part of [
        page.locator(".discover-meta").first(),
        page.locator(".discover-open").first(),
        page.locator(".discover-approval").first(),
        page.locator(".discover-foot"),
        details(page).locator("dt").first(),
        details(page).locator(".discover-warning"),
      ]) {
        expect((await textContrast(part)).ratio).toBeGreaterThanOrEqual(Q1.text);
      }
      expect(
        await undersizedTargets(root.locator("button, [role=button]"), { skipHidden: true }),
      ).toEqual([]);
      expect(await keyboardReachable(page, card(page, "Studio Corner"))).toBe(true);
    });

    test("Join fills the sign-up form and the certificate prompt says what the list knows", async ({
      page,
    }) => {
      await openDiscover(page);
      await card(page, "Game Night").click();
      await firstUse(page, LISTED);
      await expect(details(page).locator(".discover-status")).toContainText("Reachable");
      await expect(page.locator(".cert-desc")).toHaveCount(0);

      await page.getByTestId("discover-join").click();
      await expect(page.getByRole("tab", { name: "My servers" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(page.locator("#host")).toHaveValue(LISTED);
      await expect(page.locator(`.server-item[data-host='${LISTED}']`)).toBeVisible();
      await firstUse(page, LISTED);
      await expect(page.locator(".cert-listed")).toHaveText(
        "This matches the fingerprint in the OwnCord server list.",
      );
    });
  });
}

test("search and filters narrow the list, and an unmatched pick is closed", async ({ page }) => {
  await openDiscover(page);
  await card(page, "Game Night").click();
  await page.getByTestId("discover-tag").selectOption("music");
  await expect(page.locator(".discover-card")).toHaveCount(1);
  await expect(details(page)).toContainText("Pick a server");
  await page.getByRole("searchbox", { name: "Search servers" }).fill("nothing like this");
  await expect(page.locator(".discover-message").first()).toHaveText(
    "No server matches your search.",
  );
});

test("a list that cannot be loaded can be tried again", async ({ page }) => {
  await openDiscover(page, "unavailable");
  await expect(page.locator(".discover-message").first()).toHaveText(
    "The server list could not be loaded.",
  );
  await page.evaluate((rows) => {
    (window as unknown as { __mockServerList: unknown }).__mockServerList = rows;
  }, SERVERS);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".discover-card")).toHaveCount(2);
});

test("the Add Server dialog leads to the tab", async ({ page }) => {
  await openSignIn(page);
  await expect(page.getByRole("tab", { name: "Discover" })).toBeVisible();
  await page.locator(".btn-add-server").click();
  await page.getByTestId("browse-servers").click();
  await expect(page.locator(".modal-overlay")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Discover" })).toBeFocused();
  await expect(page.locator(".discover-card")).toHaveCount(2);
});

test("a narrow window stacks the list and the details", async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 800 });
  await openDiscover(page);
  await card(page, "Game Night").click();
  await expect(page.getByTestId("discover-join")).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
