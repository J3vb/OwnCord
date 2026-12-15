/**
 * The Command Deck call view's Stage: a real grid with a screen share and two
 * cameras, the share on the stage over a row of the cameras, between the
 * status strip and the dock.
 */
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { mockTauriFullSessionWithVoice, navigateToMainPageReady } from "./helpers";
import { undersizedTargets } from "./support/a11yHarness";
import { CALL_GRID_HOST, mountCallGrid } from "./support/callGrid";
import { requireDevGraph } from "./support/devGraph";

const VIEWPORT = { width: 1333, height: 934 };
const SHARE = 7;
const CAMERAS = [3, 4];

test.use({ screenLayout: "deck", viewport: VIEWPORT });

const grid = (page: Page) => page.locator(`${CALL_GRID_HOST} [data-testid='video-grid']`);
const tile = (page: Page, id: number) => grid(page).locator(`.video-cell[data-user-id='${id}']`);
const layout = (page: Page, name: "Stage" | "Grid") =>
  grid(page).locator(".video-grid__strip").getByRole("radio", { name, exact: true });

async function rect(el: Locator) {
  const b = await el.boundingBox();
  expect(b).not.toBeNull();
  return b!;
}

async function openStage(page: Page): Promise<void> {
  await mockTauriFullSessionWithVoice(page);
  await page.goto("/");
  await navigateToMainPageReady(page);
  const mounted = await mountCallGrid(page, [
    { id: SHARE, name: "Otto", screenshare: true },
    ...CAMERAS.map((id) => ({ id, name: `Cam ${id}` })),
  ]);
  await requireDevGraph(page, mounted);
  await expect(tile(page, CAMERAS[1]!).locator("video")).toBeVisible();
  await layout(page, "Stage").click();
  await expect(grid(page)).toHaveClass(/video-grid--stage/);
}

test.describe("Command Deck call view Stage", { tag: "@dev-graph" }, () => {
  test("the stage sits under the status strip, over one row of equal tiles, clear of the dock", async ({
    page,
  }) => {
    await openStage(page);
    const strip = await rect(grid(page).locator(".video-grid__strip"));
    const dock = await rect(grid(page).locator(".video-grid__controls"));
    const stage = await rect(tile(page, SHARE));
    const row = await Promise.all(CAMERAS.map((id) => rect(tile(page, id))));

    expect(stage.y).toBeGreaterThanOrEqual(strip.y + strip.height);
    for (const r of row) {
      expect(r.y).toBeGreaterThanOrEqual(stage.y + stage.height);
      expect([r.y, r.width, r.height]).toEqual([row[0]!.y, row[0]!.width, row[0]!.height]);
      expect(r.y + r.height).toBeLessThanOrEqual(dock.y);
    }
    expect(stage.y + stage.height).toBeLessThanOrEqual(dock.y);
    expect(row[0]!.x).toBeLessThan(row[1]!.x);
  });

  test("Grid packs, and Stage puts the share back", async ({ page }) => {
    await openStage(page);
    await layout(page, "Grid").click();
    await expect(grid(page)).not.toHaveClass(/video-grid--stage/);
    await expect(layout(page, "Grid")).toHaveAttribute("aria-checked", "true");

    await layout(page, "Stage").click();
    await expect(grid(page)).toHaveClass(/video-grid--stage/);
    const stage = await rect(tile(page, SHARE));
    const row = await Promise.all(CAMERAS.map((id) => rect(tile(page, id))));
    for (const r of row) expect(stage.width).toBeGreaterThan(r.width);
  });

  test("targets", async ({ page }) => {
    await openStage(page);
    const targets = grid(page).locator("button, [role=button], [role=radio]");
    expect(await undersizedTargets(targets, { skipHidden: true })).toEqual([]);
  });

  test("the stage plate names the share and holds its chip", async ({ page }) => {
    await openStage(page);
    const share = tile(page, SHARE);
    const plate = await rect(share.locator(".video-label"));
    const stage = await rect(share);
    await expect(share.locator(".video-username")).toHaveText("Otto");
    expect(plate.y + plate.height).toBeCloseTo(stage.y + stage.height, 0);
    expect(plate.width).toBeCloseTo(stage.width, 0);
    const chip = share.locator(".video-quality");
    await expect(chip).toBeVisible();
    const box = await rect(chip);
    expect(box.y).toBeGreaterThanOrEqual(plate.y);
    expect(box.y + box.height).toBeLessThanOrEqual(plate.y + plate.height);
  });

  test("the toolbar's Pop out opens the stream's window, and the cover shows", async ({ page }) => {
    await openStage(page);
    const share = tile(page, SHARE);
    await share.hover();
    const popOut = share.locator("[data-tile-control='pip']");
    await expect(popOut).toHaveText("Pop out");
    const [popup] = await Promise.all([page.waitForEvent("popup"), popOut.click()]);
    await expect(share.locator(".video-popped")).toBeVisible();
    await popup.close();
  });

  test("'...' on a row tile, by mouse and by keyboard", async ({ page }) => {
    await openStage(page);
    const cam = tile(page, CAMERAS[0]!);
    const more = cam.locator("[data-tile-control='menu']");
    const menu = page.locator(".video-tile-menu");
    await cam.hover();
    await more.click();
    await expect(menu).toBeVisible();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(more).toBeFocused();
    await expect(more).toHaveAttribute("aria-expanded", "false");

    await page.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    await expect(menu.locator("[data-action='focus']")).toHaveText("Put on stage");
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
  });

  test("Put on stage moves the row tile onto the stage", async ({ page }) => {
    await openStage(page);
    const cam = tile(page, CAMERAS[0]!);
    await cam.hover();
    await cam.locator("[data-tile-control='menu']").click();
    await page.locator(".video-tile-menu [data-action='focus']").click();
    await expect(cam).toHaveClass(/focused/);
    await expect(grid(page)).toHaveClass(/video-grid--stage/);
    const stage = await rect(cam);
    const share = await rect(tile(page, SHARE));
    expect(stage.width).toBeGreaterThan(share.width);
  });

  test("targets on the row", async ({ page }) => {
    await openStage(page);
    const undersized = async (id: number) => {
      const row = tile(page, id);
      await row.hover();
      return undersizedTargets(row.locator("button, [role=button]"), { skipHidden: true });
    };
    expect(await undersized(CAMERAS[0]!)).toEqual([]);
    expect(await undersized(CAMERAS[1]!)).toEqual([]);
  });
});

test.describe("Command Deck call view Grid", { tag: "@dev-graph" }, () => {
  const PEOPLE = [21, 22, 23];

  async function openGrid(page: Page): Promise<void> {
    await mockTauriFullSessionWithVoice(page);
    await page.goto("/");
    await navigateToMainPageReady(page);
    const mounted = await mountCallGrid(page, [
      ...CAMERAS.map((id) => ({ id, name: `Cam ${id}` })),
      ...PEOPLE.map((id) => ({ id, name: `Person ${id}`, person: true })),
    ]);
    await requireDevGraph(page, mounted);
    await expect(tile(page, CAMERAS[1]!).locator("video")).toBeVisible();
    await expect(layout(page, "Grid")).toHaveAttribute("aria-checked", "true");
  }

  test("packed tiles are squared with a name plate, beside a strip of bordered avatar tiles", async ({
    page,
  }) => {
    await openGrid(page);
    const cam = tile(page, CAMERAS[0]!);
    const box = await rect(cam);
    const plate = await rect(cam.locator(".video-label"));
    expect(plate.x).toBeCloseTo(box.x + 6, 0);
    expect(plate.width).toBeCloseTo(box.width - 12, 0);
    expect(plate.y + plate.height).toBeCloseTo(box.y + box.height - 6, 0);
    const radius = (el: Locator) => el.evaluate((e) => getComputedStyle(e).borderTopLeftRadius);
    const strip = grid(page).locator(".video-people-strip");
    await expect(strip.locator(".video-cell--avatar")).toHaveCount(PEOPLE.length);
    const person = strip.locator(".video-cell--avatar").first();
    const sm = await cam.evaluate((e) =>
      getComputedStyle(e).getPropertyValue("--radius-sm").trim(),
    );
    expect(await radius(cam)).toBe(sm);
    expect(await radius(person)).toBe(sm);
    expect(await person.evaluate((e) => getComputedStyle(e).borderTopWidth)).toBe("1px");
  });

  test("at a wide, short viewport, the side people strip starts below the status strip and ends above the dock", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1333, height: 500 });
    await openGrid(page);
    const people = grid(page).locator(".video-people-strip");
    await expect(people).toHaveClass(/video-people-strip--side/);
    const side = await rect(people);
    const strip = await rect(grid(page).locator(".video-grid__strip"));
    const dock = await rect(grid(page).locator(".video-grid__controls"));
    expect(side.y).toBeGreaterThanOrEqual(strip.y + strip.height);
    expect(side.y + side.height).toBeLessThanOrEqual(dock.y);
  });

  test("targets in Grid", async ({ page }) => {
    await openGrid(page);
    const cam = tile(page, CAMERAS[0]!);
    await cam.hover();
    const targets = grid(page).locator("button, [role=button], [role=radio]");
    expect(await undersizedTargets(targets, { skipHidden: true })).toEqual([]);
  });
});
