/**
 * Mocked E2E: a picked GIF waits in the composer as a preview chip and goes out
 * with the next message. Covers pick, swap, remove and send.
 */
import { Buffer } from "node:buffer";
import { test, expect } from "./fixtures";
import {
  buildTauriMockScript,
  grantExternalConsent,
  navigateToMainPage,
  waitForWsReady,
  ROUTE_HEALTH,
  ROUTE_LOGIN,
} from "./helpers";
import { sentFrames } from "./support/invokeLog";

test.beforeEach(({ page }) => grantExternalConsent(page));

const PNG_1X1 = Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  ),
);

function gifResult(id: string, title: string) {
  return {
    id,
    title,
    media_formats: {
      tinygif: { url: `https://cdn.klipy.com/tiny/${id}.gif` },
      gif: { url: `https://cdn.klipy.com/full/${id}.gif` },
    },
  };
}

async function boot(page: import("@playwright/test").Page): Promise<void> {
  await page.addInitScript(
    buildTauriMockScript({
      httpRoutes: [
        ROUTE_HEALTH,
        ROUTE_LOGIN,
        { pattern: "/messages", status: 200, body: { messages: [], has_more: false } },
        {
          pattern: "/api/v1/gif/trending",
          status: 200,
          body: { results: [gifResult("1", "Funny cat"), gifResult("2", "Happy dog")] },
        },
      ],
      simulateWsFlow: true,
      externalContent: {
        image: {
          "url:https://cdn.klipy.com/tiny/1.gif": PNG_1X1,
          "url:https://cdn.klipy.com/tiny/2.gif": PNG_1X1,
        },
      },
    }),
  );
  await page.goto("/");
  await navigateToMainPage(page);
  await waitForWsReady(page);
}

test.describe("GIF in the composer", () => {
  test("pick, swap, remove, then send with text as one message", async ({ page }) => {
    await boot(page);
    const textarea = page.locator("[data-testid='msg-textarea']");
    const chip = page.locator("[data-testid='gif-chip']");

    await page.locator(".gif-btn").click();
    await page.locator(".gp-item").first().click();
    await expect(chip).toHaveCount(1);
    await expect(page.locator(".gif-picker")).toHaveCount(0);
    await expect(textarea).toBeFocused();
    expect(
      (await sentFrames(page)).some((f) => f.type === "chat_send"),
      "a pick must not send",
    ).toBe(false);

    // Swap: the picture reopens the picker, and the new pick replaces the chip.
    await page.locator("[data-testid='gif-chip-open']").click();
    await expect(page.locator(".gif-picker")).toBeVisible();
    await page.locator(".gp-item").nth(1).click();
    await expect(chip).toHaveCount(1);

    // Remove, then pick again.
    await page.locator("[data-testid='gif-chip-remove']").click();
    await expect(chip).toHaveCount(0);
    await expect(textarea).toBeFocused();
    await page.locator(".gif-btn").click();
    await page.locator(".gp-item").nth(1).click();
    await expect(chip).toHaveCount(1);

    await textarea.fill("so true");
    await textarea.press("Enter");
    await expect
      .poll(async () =>
        (await sentFrames(page)).some(
          (f) =>
            f.type === "chat_send" &&
            f.payload?.content === "so true\nhttps://cdn.klipy.com/full/2.gif",
        ),
      )
      .toBe(true);
    await expect(chip).toHaveCount(0);
  });
});
