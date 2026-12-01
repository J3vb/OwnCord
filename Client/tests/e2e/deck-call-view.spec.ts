/**
 * The Command Deck call view's status strip, with the preview key seeded: the
 * Stage | Grid layout, Chat, View and Pop out call over a call of avatar tiles.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { joinVoiceChannelByName } from "./helpers";
import { undersizedTargets } from "./support/a11yHarness";
import { findUnnamedControls } from "./support/accessibility";
import { startDirectScene } from "./support/deckDirectScene";

const VIEWPORT = { width: 1333, height: 934 };

test.use({ screenLayout: "deck", deckCallPreview: true, viewport: VIEWPORT });

const grid = (page: Page) => page.getByTestId("video-grid");
const strip = (page: Page) => grid(page).locator(".video-grid__strip");
const dock = (page: Page) => grid(page).locator(".video-grid__controls");
const layout = (page: Page, name: "Stage" | "Grid") =>
  strip(page).getByRole("radio", { name, exact: true });

/** Opens the call view of Lounge, joined, with avatar tiles only. */
async function openCall(page: Page): Promise<void> {
  await startDirectScene(page, { viewport: VIEWPORT });
  await joinVoiceChannelByName(page, "Lounge");
  await page.evaluate(() =>
    (
      window as unknown as { __owncord: { setVoiceStatus(s: string): void } }
    ).__owncord.setVoiceStatus("connected"),
  );
  await page.locator(".channel-item.voice", { hasText: "Lounge" }).click();
  await expect(grid(page)).toBeVisible();
  await expect(strip(page)).toBeVisible();
}

test.describe("Command Deck call view status strip", () => {
  test("Stage is disabled and Grid is checked", async ({ page }) => {
    await openCall(page);
    await expect(layout(page, "Stage")).toHaveAttribute("aria-disabled", "true");
    await expect(layout(page, "Stage")).toHaveAccessibleDescription(
      "Watch a stream or show your camera to use Stage",
    );
    await expect(layout(page, "Grid")).toHaveAttribute("aria-checked", "true");
    await expect(strip(page).locator(".video-grid__live")).toBeHidden();
  });

  test("Chat returns to the text chat with voice kept", async ({ page }) => {
    await openCall(page);
    await strip(page).getByRole("button", { name: "Show chat" }).click();
    await expect(grid(page)).toBeHidden();
    await expect(page.getByTestId("voice-widget")).toHaveClass(/visible/);
  });

  test("View opens the three toggles", async ({ page }) => {
    await openCall(page);
    const view = strip(page).getByRole("button", { name: "View options" });
    await view.click();
    await expect(view).toHaveAttribute("aria-expanded", "true");
    const menu = page.getByRole("menu", { name: "View options" });
    await Promise.all(
      ["nonVideo", "selfCamera", "strip"].map((key) =>
        expect(menu.getByTestId(`view-menu-${key}`)).toBeVisible(),
      ),
    );
    // It opens below its button.
    const below = await view.boundingBox();
    const top = await menu.boundingBox();
    expect(top!.y).toBeGreaterThanOrEqual(below!.y + below!.height - 1);
    await page.keyboard.press("Escape");
    await expect(view).toBeFocused();
  });

  test("Pop out call opens a window and Bring the call back closes it", async ({ page }) => {
    await openCall(page);
    const [popup] = await Promise.all([
      page.waitForEvent("popup"),
      strip(page).getByRole("button", { name: "Pop out call" }).click(),
    ]);
    const back = popup.locator(".video-grid__strip [data-grid-control='popout']");
    await expect(back).toHaveAccessibleName("Bring the call back");
    await expect(popup.locator(".video-grid__strip [data-grid-control='chat']")).toBeHidden();
    await Promise.all([popup.waitForEvent("close"), back.click()]);
    await expect(strip(page).getByRole("button", { name: "Pop out call" })).toBeVisible();
    await expect(strip(page).getByRole("button", { name: "View options" })).toBeFocused();
  });

  test("the status strip's bottom is at or above every avatar tile's top", async ({ page }) => {
    await openCall(page);
    const tiles = grid(page).locator(".video-cell--avatar");
    await expect(tiles.first()).toBeVisible();
    const stripBox = await strip(page).boundingBox();
    const cards = await grid(page).locator(".video-grid__cards").boundingBox();
    expect(cards!.y).toBeGreaterThanOrEqual(stripBox!.y + stripBox!.height);
    for (const box of await Promise.all((await tiles.all()).map((t) => t.boundingBox()))) {
      expect(box!.y).toBeGreaterThanOrEqual(stripBox!.y + stripBox!.height);
    }
  });

  test("the dock: labelled controls in order, the room line, then Leave", async ({ page }) => {
    await openCall(page);
    await expect(dock(page)).toHaveClass(/deck-dock/);
    const labels = dock(page).locator("> button:visible .deck-btn-label");
    await expect(labels).toHaveText(["Mute", "Deafen", "Camera", "Share", "Music", "Leave"]);
    await expect(dock(page).locator(".deck-dock-line [aria-hidden='true']")).toHaveText(
      /^Lounge · 1\/8 · /,
    );
    const order = await dock(page)
      .locator("> :visible")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-call-control") ?? el.className));
    expect(order.indexOf("deck-dock-sep")).toBe(order.indexOf("deafen") + 1);
    expect(order.at(-2)).toBe("deck-dock-line");
    expect(order.at(-1)).toBe("leave");
  });

  test("Mute toggles aria-pressed", async ({ page }) => {
    await openCall(page);
    const mute = dock(page).getByRole("button", { name: "Mute" });
    await expect(mute).toHaveAttribute("aria-pressed", "false");
    await mute.click();
    await expect(mute).toHaveAttribute("aria-pressed", "true");
    await mute.click();
    await expect(mute).toHaveAttribute("aria-pressed", "false");
  });

  test("Leave leaves the call", async ({ page }) => {
    await openCall(page);
    await dock(page).getByRole("button", { name: "Leave call" }).click();
    await expect(page.getByTestId("voice-widget")).not.toHaveClass(/visible/);
  });

  test("a narrow call drops the dock's labels and room line, with no overflow", async ({
    page,
  }) => {
    await openCall(page);
    await page.setViewportSize({ width: 1100, height: 800 });
    await expect.poll(async () => (await grid(page).boundingBox())!.width).toBeLessThan(640);
    await expect(dock(page).locator(".deck-btn-label").first()).toBeHidden();
    await expect(dock(page).locator(".deck-dock-line")).toBeHidden();
    const overflow = await dock(page).evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const box = await dock(page).boundingBox();
    const gridBox = await grid(page).boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(gridBox!.x + gridBox!.width);
  });

  test("targets", async ({ page }) => {
    await openCall(page);
    const targets = grid(page).locator("button, [role=button], [role=radio]");
    expect(await undersizedTargets(targets, { skipHidden: true })).toEqual([]);
  });

  test("named controls", async ({ page }) => {
    await openCall(page);
    expect(await findUnnamedControls(grid(page))).toEqual([]);
  });
});
