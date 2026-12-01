/**
 * The incoming call in Command Deck on a desktop: a card under the top bar at
 * the right, clear of search, with the banner (still the alert) and the Deck
 * extras beside it. Ctrl+Enter accepts, Decline leaves nothing of the card,
 * a channel switch does not restart the countdown bar.
 */
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  BASE_SESSION_ROUTES,
  buildTauriMockScript,
  emitWsMessage,
  navigateToMainPage,
  parkLiveKitSocket,
  thirdDmChannel,
  voiceJoinWithTokenHandlers,
  waitForWsReady,
} from "./helpers";
import {
  findUnnamedControls,
  focusIndicator,
  keyboardReachable,
  Q1,
  textContrast,
} from "./support/accessibility";
import { undersizedTargets } from "./support/a11yHarness";
import { sentTo } from "./support/invokeLog";

test.use({ screenLayout: "deck", viewport: { width: 1333, height: 934 } });

const DM = 101;
const CALLER = 3;

async function ring(page: Page): Promise<Locator> {
  await page.addInitScript(
    buildTauriMockScript({
      httpRoutes: BASE_SESSION_ROUTES,
      simulateWsFlow: true,
      wsHandlers: voiceJoinWithTokenHandlers(),
      readyOverrides: {
        members: [
          { id: 1, username: "testuser", avatar: "", status: "online", role: "admin" },
          { id: CALLER, username: "thirduser", avatar: "", status: "idle", role: "member" },
        ],
        dm_channels: [thirdDmChannel(DM)],
      },
    }),
  );
  await parkLiveKitSocket(page);
  await page.goto("/");
  await navigateToMainPage(page);
  await waitForWsReady(page);
  await expect(page.getByTestId("incoming-call-banner")).toBeAttached();
  await emitWsMessage(page, {
    type: "call_incoming",
    payload: { channel_id: DM, from_user: CALLER, username: "thirduser" },
  });
  const card = page.locator(".incoming-call-card.deck-on");
  await expect(card.getByTestId("incoming-call-extras")).toBeVisible();
  return card;
}

const fillDelay = (card: Locator): Promise<number> =>
  card.locator(".incoming-call-bar-fill").evaluate((el) => parseFloat(el.style.animationDelay));

test.describe("Command Deck incoming call card", () => {
  test("sits under the top bar clear of search, keeps the alert, and Ctrl+Enter accepts", async ({
    page,
  }) => {
    const card = await ring(page);
    const banner = card.getByTestId("incoming-call-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute("role", "alert");
    await expect(card.getByTestId("incoming-call-status")).toHaveText("Idle");
    await expect(card.getByTestId("incoming-call-last")).toHaveText("Last message: See you later");

    const box = (await card.boundingBox())!;
    const bar = (await page.getByTestId("deck-top-bar").boundingBox())!;
    const search = (await page.getByTestId("deck-search").boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    expect(box.x + box.width).toBeLessThanOrEqual(1333);
    const overlaps =
      box.x < search.x + search.width &&
      search.x < box.x + box.width &&
      box.y < search.y + search.height &&
      search.y < box.y + box.height;
    expect(overlaps).toBe(false);

    // The shared accessibility checks on the card.
    expect(await findUnnamedControls(card)).toEqual([]);
    for (const part of [
      card.locator(".incoming-call-head .deck-eyebrow"),
      card.getByTestId("incoming-call-status"),
      card.getByTestId("incoming-call-last"),
      card.locator(".incoming-call-key-word").first(),
      card.locator(".incoming-call-keys .kbd").first(),
      card.getByTestId("incoming-call-accept"),
      card.getByTestId("incoming-call-decline"),
    ]) {
      expect((await textContrast(part)).ratio).toBeGreaterThanOrEqual(Q1.text);
    }
    const accept = card.getByTestId("incoming-call-accept");
    expect(await keyboardReachable(page, accept)).toBe(true);
    expect((await focusIndicator(page)).problems).toEqual([]);

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Control+Enter");
    await sentTo(page, "voice_join", DM);
    await expect(page.locator(".incoming-call-card")).toBeHidden();
  });

  test("switch channel, bar not restarted", async ({ page }) => {
    const card = await ring(page);
    await page.waitForTimeout(600);
    await page.locator(".channel-item[data-channel-id='2']").click();
    await expect(page.locator(".chat-header .ch-name")).toHaveText("random");
    await expect(card.getByTestId("incoming-call-extras")).toBeVisible();
    expect(await fillDelay(card)).toBeLessThanOrEqual(-500);
  });

  test("after decline nothing of the card is visible", async ({ page }) => {
    const card = await ring(page);
    await card.getByTestId("incoming-call-decline").click();
    await sentTo(page, "call_decline", DM);
    await expect(page.locator(".incoming-call-card")).toBeHidden();
    await expect(page.getByTestId("incoming-call-extras")).toBeHidden();
    await expect(page.getByTestId("incoming-call-banner")).toBeHidden();
  });

  test("targets", async ({ page }) => {
    const card = await ring(page);
    expect(
      await undersizedTargets(card.locator("button, [role=button]"), { skipHidden: true }),
    ).toEqual([]);
  });
});
