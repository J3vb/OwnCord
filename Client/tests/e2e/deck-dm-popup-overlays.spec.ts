/**
 * Command Deck: the popup chat is a size container (so its call video follows
 * its resized box). Size containment must not trap what the composer opens: the
 * emoji picker and the mention autocomplete (position: fixed) must sit where
 * they would without it, and a short popup with video must still show its composer.
 */
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { MOCK_MESSAGES } from "./helpers";
import {
  MIRA,
  dmPopup,
  openPopupFromPanel,
  popupTextarea,
  startDirectScene,
} from "./support/deckDirectScene";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

/** Where `overlay` sits now, and where it sits with the popup's container turned off. */
async function withAndWithoutContainer(page: Page, overlay: Locator): Promise<[Box, Box]> {
  const contained = await boxOf(overlay);
  await page.addStyleTag({
    content: "html.layout-deck .deck-dm-popup { container-type: normal !important; }",
  });
  const plain = await boxOf(overlay);
  return [contained, plain];
}

test.describe("Command Deck popup chat as a size container", () => {
  test.beforeEach(async ({ page }) => {
    await startDirectScene(page, {
      viewport: { width: 1280, height: 800 },
      routes: [{ pattern: `/api/v1/channels/${MIRA}/messages`, status: 200, body: MOCK_MESSAGES }],
    });
    await openPopupFromPanel(page, MIRA);
  });

  test("the emoji picker opened from its composer sits where it does without the container", async ({
    page,
  }) => {
    expect(await dmPopup(page).evaluate((el) => getComputedStyle(el).containerType)).toBe("size");
    await dmPopup(page).locator(".emoji-btn").click();
    const picker = page.locator(".emoji-picker.open");
    await expect(picker).toBeVisible();
    const [contained, plain] = await withAndWithoutContainer(page, picker);
    expect(contained).toEqual(plain);
    // Anchored at the composer, not clipped to the popup's box.
    const popup = await boxOf(dmPopup(page));
    expect(contained.y + contained.height).toBeLessThanOrEqual(popup.y + popup.height + 1);
  });

  test("the mention autocomplete sits where it does without the container", async ({ page }) => {
    await popupTextarea(page).fill("@");
    const list = page.locator(".mention-autocomplete").first();
    await expect(list).toBeVisible();
    const [contained, plain] = await withAndWithoutContainer(page, list);
    expect(contained).toEqual(plain);
  });

  test("the message context menu sits where it does without the container", async ({ page }) => {
    const message = dmPopup(page).getByText("Hello world!");
    await expect(message).toBeVisible();
    await message.click({ button: "right" });
    const menu = page.locator(".context-menu");
    await expect(menu).toBeVisible();
    const [contained, plain] = await withAndWithoutContainer(page, menu);
    expect(contained).toEqual(plain);
  });

  test("a popup at its smallest height with the call's video still shows the composer", async ({
    page,
  }) => {
    // A short window: the popup's height falls to its 240 px floor.
    await page.setViewportSize({ width: 1280, height: 380 });
    await expect.poll(async () => (await boxOf(dmPopup(page))).height).toBeLessThanOrEqual(260);
    // A call with the video element present, as the strip draws it.
    await page.evaluate(() => {
      const slot = document.querySelector(".deck-dm-popup-call-slot")!;
      const video = document.createElement("div");
      video.className = "dcp-video";
      video.dataset.testid = "dcp-video-probe";
      // The strip's own row (about 60 px) under the video.
      const row = document.createElement("div");
      row.style.height = "60px";
      slot.append(video, row);
    });
    const popup = await boxOf(dmPopup(page));
    const composer = await boxOf(popupTextarea(page));
    expect(composer.y + composer.height).toBeLessThanOrEqual(popup.y + popup.height + 1);
    await expect(popupTextarea(page)).toBeVisible();
    // The video gave way instead of squeezing the composer out.
    expect((await boxOf(page.getByTestId("dcp-video-probe"))).height).toBeLessThan(121);
  });
});
