/**
 * The sign-in page's server browser in Command Deck on a desktop: the saved
 * servers as table rows with an Info panel for the selected row and a status
 * bar. The rows, their buttons and the login form are today's, so selecting a
 * row and Connect work as they do in Classic. If the browser's chunk fails to
 * load, today's page stays usable.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { buildTauriMockScript, BASE_SESSION_ROUTES, healthReply } from "./helpers";
import { findUnnamedControls, keyboardReachable, Q1, textContrast } from "./support/accessibility";
import { undersizedTargets } from "./support/a11yHarness";

test.use({ screenLayout: "deck", viewport: { width: 1333, height: 934 } });

const ONLINE = "localhost:8443";
const OFFLINE = "lan.example:8443";

const profile = (id: string, name: string, host: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  host,
  username: "testuser",
  autoConnect: false,
  rememberPassword: false,
  color: "#5865f2",
  lastConnected: null,
  ...extra,
});

async function openBrowser(page: Page): Promise<void> {
  await page.addInitScript(
    buildTauriMockScript({
      httpRoutes: [
        ...BASE_SESSION_ROUTES,
        {
          pattern: at(ONLINE, "/api/v1/health"),
          status: 200,
          body: healthReply({ online_users: 6 }),
        },
        {
          pattern: at(OFFLINE, "/api/v1/health"),
          status: 503,
          body: healthReply({ status: "degraded", reason: "database" }),
        },
        {
          pattern: at(ONLINE, "/api/v1/server-info"),
          status: 200,
          body: { name: "Game Night", protocol_epoch: 2, browser_client_enabled: false },
        },
      ],
      simulateWsFlow: true,
      wrappers: [tunnelPerHost],
      storedSettings: {
        "owncord:profiles": {
          schemaVersion: 1,
          profiles: [
            profile("p1", "Game Night", ONLINE, {
              rememberPassword: true,
              lastConnected: "2026-11-27T21:00:00.000Z",
            }),
            profile("p2", "Work LAN", OFFLINE),
          ],
        },
      },
    }),
  );
  await page.goto("/");
  await expect(page.locator(".connect-page.deck-login")).toBeVisible();
}

/** Each host gets its own tunnel token, so a route can answer one host only. */
function tunnelPerHost(): void {
  const w = window as unknown as {
    __TAURI_INTERNALS__: { invoke: (cmd: string, args?: { remoteHost?: string }) => unknown };
  };
  const inner = w.__TAURI_INTERNALS__.invoke;
  w.__TAURI_INTERNALS__.invoke = (cmd, args) =>
    cmd === "start_http_proxy"
      ? Promise.resolve({ port: 45123, token: `t-${(args?.remoteHost ?? "").replace(/\W/g, "-")}` })
      : inner(cmd, args);
}
/** A route that answers `host` only (see tunnelPerHost). */
const at = (host: string, path: string): string => `/t-${host.replace(/\W/g, "-")}${path}`;

const info = (page: Page) => page.getByTestId("deck-server-info");
const row = (page: Page, host: string) => page.locator(`.server-item[data-host='${host}']`);

test.describe("Command Deck sign-in server browser", () => {
  test("two saved servers: the first row's Info shows, selecting a row fills the Info panel", async ({
    page,
  }) => {
    await openBrowser(page);
    await expect(row(page, ONLINE)).toHaveAttribute("data-health", "online");
    await expect(row(page, OFFLINE)).toHaveAttribute("data-health", "offline");
    await expect(info(page).locator("h3")).toHaveText("Info · Game Night");
    await expect(info(page)).toContainText("6 online");
    await expect(info(page)).toContainText("Compatible");
    await expect(page.getByTestId("deck-login-bar")).toContainText("1 of 2 servers reachable");
    await expect(page.getByTestId("deck-login-bar")).toContainText("Last connected: Game Night");

    await row(page, OFFLINE).click();
    await expect(info(page).locator("h3")).toHaveText("Info · Work LAN");
    await expect(info(page)).toContainText("Unreachable");
    await expect(page.locator("#host")).toHaveValue(OFFLINE);

    // Today's row buttons stay visible in every row.
    for (const host of [ONLINE, OFFLINE]) {
      await expect(row(page, host).locator(".srv-btn.auto-login")).toBeVisible();
      await expect(row(page, host).locator(".srv-btn.danger")).toBeVisible();
    }

    // The shared accessibility checks on the browser.
    const panel = page.locator(".server-panel");
    expect(await findUnnamedControls(panel)).toEqual([]);
    for (const part of [
      info(page).locator("dt").first(),
      info(page).locator("dd").first(),
      row(page, ONLINE).locator(".deck-srv-last"),
      page.getByTestId("deck-login-bar"),
    ]) {
      expect((await textContrast(part)).ratio).toBeGreaterThanOrEqual(Q1.text);
    }
    expect(await keyboardReachable(page, row(page, ONLINE))).toBe(true);
    await page.keyboard.press("Enter");
    await expect(info(page).locator("h3")).toHaveText("Info · Game Night");
  });

  test("Connect signs in from the selected row", async ({ page }) => {
    await openBrowser(page);
    await row(page, ONLINE).click();
    await expect(page.locator("#host")).toHaveValue(ONLINE);
    await page.locator("#password").fill("password123");
    await page.locator("button.btn-primary[type='submit']").click();
    await expect(page.locator("[data-testid='app-layout']")).toBeVisible({ timeout: 15_000 });
  });

  test("targets", async ({ page }) => {
    await openBrowser(page);
    expect(
      await undersizedTargets(page.locator(".connect-page").locator("button, [role=button]"), {
        skipHidden: true,
      }),
    ).toEqual([]);
  });

  test("a blocked browser chunk leaves today's page working", async ({ page }) => {
    await page.route("**/deckServerBrowser*", (route) => route.abort());
    await page.addInitScript(
      buildTauriMockScript({ httpRoutes: BASE_SESSION_ROUTES, simulateWsFlow: true }),
    );
    await page.goto("/");
    await expect(page.locator(".server-item").first()).toBeVisible();
    await page.locator(".server-item").first().click();
    await expect(page.locator("#host")).toHaveValue(ONLINE);
    await expect(page.locator(".connect-page")).not.toHaveClass(/deck-login/);
    await expect(page.getByTestId("deck-server-info")).toHaveCount(0);
  });
});
