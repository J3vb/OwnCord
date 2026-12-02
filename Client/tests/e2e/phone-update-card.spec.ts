/**
 * The phone's update notice and the banners above the chat, on a phone that
 * draws under a 48 px status bar and a 24 px gesture bar (CDP safe-area
 * override, as the Android app's edge-to-edge WebView does).
 *
 * The update notice is a card docked in the toast stack just above the
 * composer, with 44 px Later and Update buttons. Later leaves a dot on the
 * menu button and an "Update to X" row at the top of the drawer, which opens
 * Settings > About. The reconnecting banner sits below the status bar, and
 * the chat header follows it with no second gap.
 */
import { devices, type CDPSession, type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { emitWsEvent, mockTauriFullSession, navigateToMainPageReady } from "./helpers";

const { defaultBrowserType: _pixelBrowser, ...pixel7 } = devices["Pixel 7"];

const INSET_TOP = 48;
const INSET_BOTTOM = 24;

test.use(pixel7);

async function insetPhone(page: Page): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", {
    insets: { top: INSET_TOP, left: 0, right: 0, bottom: INSET_BOTTOM },
  });
  return cdp;
}

/** The base session, with the server offering client 9.9.9. */
async function offerUpdate(page: Page): Promise<void> {
  await mockTauriFullSession(page);
  await page.addInitScript(() => {
    const t = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__;
    const orig = t.invoke.bind(t);
    t.invoke = async (cmd: string, args?: unknown) =>
      cmd === "check_client_update"
        ? { available: true, version: "9.9.9", body: "release notes" }
        : orig(cmd, args);
  });
}

const card = (page: Page) => page.locator("[data-testid='toast-dock'] .update-banner--docked");

test.describe("phone update card", () => {
  test("docks above the composer with 44 px buttons, clear of the gesture bar", async ({
    page,
  }) => {
    const cdp = await insetPhone(page);
    await offerUpdate(page);
    await page.goto("/");
    await navigateToMainPageReady(page);
    await expect(card(page).locator(".update-banner-text")).toHaveText(
      "OwnCord 9.9.9 is ready to install",
      { timeout: 10_000 },
    );
    // No banner at the top of the page.
    await expect(page.locator(".update-banner")).toHaveCount(1);

    const box = (await card(page).boundingBox())!;
    const composer = (await page.locator(".input-slot").boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(composer.y);
    expect(box.y).toBeGreaterThan(INSET_TOP);
    for (const name of [".update-banner-later", ".update-banner-install"]) {
      const button = (await card(page).locator(name).boundingBox())!;
      expect(button.height).toBeGreaterThanOrEqual(44);
    }
    const link = (await card(page).locator(".update-banner-link").boundingBox())!;
    expect(link.height).toBeGreaterThanOrEqual(44);
    await cdp.detach();
  });

  test("Later leaves a dot on the menu and an Update row in the drawer that opens About", async ({
    page,
  }) => {
    const cdp = await insetPhone(page);
    await offerUpdate(page);
    await page.goto("/");
    await navigateToMainPageReady(page);
    const toggle = page.locator("[data-testid='sidebar-toggle']");
    const dot = () =>
      toggle.evaluate((el) => getComputedStyle(el, "::after").getPropertyValue("content"));
    await expect(card(page)).toBeVisible({ timeout: 10_000 });
    expect(await dot()).toBe("none");

    await card(page).locator(".update-banner-later").tap();
    await expect(page.locator(".update-banner")).toHaveCount(0);
    expect(await dot()).toBe('""');

    await toggle.tap();
    const row = page.locator("[data-testid='update-drawer-row']");
    await expect(row).toBeVisible();
    await expect(row).toHaveText("Update to 9.9.9");
    const rowBox = (await row.boundingBox())!;
    expect(rowBox.height).toBeGreaterThanOrEqual(44);
    await row.tap();
    const overlay = page.locator("[data-testid='settings-overlay']");
    await expect(overlay).toHaveClass(/open/);
    await expect(overlay.locator(".settings-content h1")).toHaveText("About");
    await cdp.detach();
  });
});

test.describe("phone banners above the chat", () => {
  test("the reconnecting banner clears the status bar and the header follows it", async ({
    page,
  }) => {
    const cdp = await insetPhone(page);
    await mockTauriFullSession(page);
    await page.goto("/");
    await navigateToMainPageReady(page);
    const header = page.locator("[data-testid='chat-header']");
    const before = (await header.boundingBox())!;
    expect(Math.round(before.y)).toBe(INSET_TOP);

    await emitWsEvent(page, "ws-state", "closed");
    const banner = page.locator(".reconnecting-banner.visible");
    await expect(banner).toBeVisible({ timeout: 5_000 });
    const box = (await banner.boundingBox())!;
    expect(Math.round(box.y)).toBe(INSET_TOP);
    const after = (await header.boundingBox())!;
    expect(Math.round(after.y)).toBe(Math.round(box.y + box.height));
    await cdp.detach();
  });
});
