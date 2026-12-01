/**
 * Command Deck at 200 % zoom (WCAG 1.4.4, 1.4.10): the Deck areas at the
 * effective 640x400 viewport (`support/zoom-reflow.ts` has the model), each
 * at the default 16 px text and at the largest, 20 px. Runs in the parity job;
 * Deck is set here. Later Deck areas add their cases inside the loop, so each
 * one runs at both text sizes.
 */
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  buildTauriMockScript,
  MOCK_MESSAGES,
  submitLogin,
  waitForWsReady,
  navigateToMainPage,
  ROUTE_HEALTH,
  ROUTE_LOGIN,
} from "./helpers";
import {
  ZOOM_VIEWPORT,
  expectScreenReflows,
  expectSettingsTabReflows,
  openConnectSettings,
  settingsTabs,
} from "./support/zoom-reflow";
import { openDeckCallView } from "./support/deckDirectScene";

test.use({ screenLayout: "deck", viewport: ZOOM_VIEWPORT, deviceScaleFactor: 1 });

type Route = { pattern: string; status: number; body: unknown };

async function boot(page: Page, routes: Route[]): Promise<void> {
  await page.addInitScript(
    buildTauriMockScript({
      httpRoutes: [ROUTE_HEALTH, ROUTE_LOGIN, ...routes],
      simulateWsFlow: true,
    }),
  );
  await page.goto("/");
  await submitLogin(page);
  await waitForWsReady(page);
}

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

    test("the connect form fits and stays usable", async ({ page }, testInfo) => {
      await page.addInitScript(
        buildTauriMockScript({ httpRoutes: [ROUTE_HEALTH], simulateWsFlow: false }),
      );
      await page.goto("/");
      await expect(page.locator(".connect-page.deck-login")).toBeAttached();
      await expectScreenReflows(
        page,
        {
          name: `deck-zoom-connect-640x400-${fontSize}px.png`,
          root: page.locator(".connect-page"),
          actions: [
            page.locator(".connect-form button[type='submit']"),
            page.locator(".btn-add-server"),
            page.locator(".form-switch > *"),
          ],
        },
        testInfo,
      );
    });

    test("the search dropdown fits in the window", async ({ page }, testInfo) => {
      const hit = MOCK_MESSAGES.messages[0]!;
      await page.addInitScript(
        buildTauriMockScript({
          httpRoutes: [
            ROUTE_HEALTH,
            ROUTE_LOGIN,
            { pattern: "/messages", status: 200, body: MOCK_MESSAGES },
            {
              pattern: "/search",
              status: 200,
              body: { results: [{ ...hit, message_id: hit.id, channel_name: "general" }] },
            },
          ],
          simulateWsFlow: true,
        }),
      );
      await page.goto("/");
      await navigateToMainPage(page);
      await page.keyboard.press("Control+f");
      await page.getByTestId("search-overlay-input").fill("message");
      await expect(page.locator(".search-deck .search-group")).toHaveCount(1);
      await expectScreenReflows(
        page,
        {
          name: `deck-zoom-search-${fontSize}px.png`,
          root: page.locator(".search-deck .search-overlay-box"),
          actions: [
            page.getByTestId("search-overlay-input"),
            page.locator(".search-deck-sort [aria-checked='true']"),
            page.getByTestId("search-result-0"),
          ],
        },
        testInfo,
      );
    });

    for (const [label, viewport] of [
      ["200 % zoom", ZOOM_VIEWPORT],
      ["the 940 x 500 window", { width: 940, height: 500 }],
    ] as const) {
      test(`the call view fits at ${label}`, async ({ page }, testInfo) => {
        const grid = await openDeckCallView(page, viewport);
        const strip = grid.locator(".video-grid__strip");
        const dock = grid.locator(".video-grid__controls");
        await expectScreenReflows(
          page,
          {
            name: `deck-call-${viewport.width}x${viewport.height}-${fontSize}px.png`,
            root: grid,
            actions: [
              strip.getByRole("radio", { name: "Grid", exact: true }),
              strip.getByRole("button", { name: "View options" }),
              dock.getByRole("button", { name: "Mute" }),
              dock.getByRole("button", { name: "Leave call" }),
            ],
          },
          testInfo,
        );
      });
    }

    test.describe("the Log message surface", () => {
      test.use({ chatDensity: "log" });

      test("the message list in full Log and its composer fit at 200 % zoom", async ({
        page,
      }, testInfo) => {
        await boot(page, [{ pattern: "/messages", status: 200, body: MOCK_MESSAGES }]);
        const root = page.getByTestId("chat-area");
        await expect(page.locator("html")).toHaveClass(/chat-log/);
        // The sidebar folds at this width: the main chat is about 620 px, full Log.
        await expect(root.locator(".messages-container")).toHaveClass(/log-fit/);
        await expect(root.locator(".message .msg-compact-time").first()).toBeVisible();
        await expectScreenReflows(
          page,
          {
            name: `zoom-deck-log-${fontSize}px-640x400.png`,
            root,
            actions: [
              page.getByTestId("msg-textarea"),
              root.locator(".message .msg-author[role=button]").first(),
            ],
          },
          testInfo,
        );
      });
    });
  });
}
