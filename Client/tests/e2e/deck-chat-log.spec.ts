/**
 * The chat's reading position across a change of look. A reader three screens
 * up the history who switches Compact on in Settings finds the message they
 * were reading where it was: the list re-estimates every row for the new look
 * in one pass and holds the row at the top of the view. Deck and Classic both
 * show the Compact toggle.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  ROUTE_HEALTH,
  ROUTE_LOGIN,
  ROUTE_PINS,
  buildTauriMockScript,
  navigateToMainPageReady,
  openSettings,
  switchSettingsTab,
} from "./helpers";

const DESKTOP = { width: 1333, height: 934 } as const;
const HISTORY = 160;

/** A history of mixed lengths, newest first as the server sends it: runs by
 *  one author (grouped rows), and rows of one, two and several lines. */
function history(): unknown[] {
  const users = [
    { id: 1, username: "testuser", avatar: "" },
    { id: 2, username: "otheruser", avatar: "" },
  ];
  const rows = Array.from({ length: HISTORY }, (_, i) => ({
    id: 1000 + i,
    channel_id: 1,
    user: users[Math.floor(i / 3) % 2],
    content:
      i % 5 === 0
        ? `Row ${i}: ${"a longer line that wraps across the column ".repeat(6)}`
        : i % 7 === 0
          ? `Row ${i}\nsecond line\nthird line`
          : `Row ${i}`,
    timestamp: new Date(Date.UTC(2026, 2, 15, 9, i)).toISOString(),
    edited_at: null,
    attachments: [],
    reactions: [],
    reply_to: null,
    pinned: false,
    deleted: false,
  }));
  return rows.reverse();
}

async function openLongChannel(page: Page): Promise<void> {
  await page.setViewportSize(DESKTOP);
  await page.addInitScript(
    buildTauriMockScript({
      httpRoutes: [
        ROUTE_HEALTH,
        ROUTE_LOGIN,
        ROUTE_PINS,
        { pattern: "/messages", status: 200, body: { messages: history(), has_more: false } },
      ],
      simulateWsFlow: true,
    }),
  );
  await page.goto("/");
  await navigateToMainPageReady(page);
  await expect(page.locator(`[data-testid='message-${1000 + HISTORY - 1}']`)).toBeVisible({
    timeout: 10_000,
  });
}

/** Two animation frames: a resize pass and the frame it may schedule. */
const settle = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0))),
      ),
  );

/** Scroll the chat `screens` viewports up from the bottom. */
async function scrollUp(page: Page, screens: number): Promise<void> {
  await page.locator(".messages-container").evaluate((el, n) => {
    el.scrollTop = el.scrollHeight - el.clientHeight * (n + 1);
  }, screens);
  for (let i = 0; i < 3; i++) await settle(page);
}

/** The row the list holds, and its distance from the top of the view: the
 *  first message row that starts in view the way the list's heights count a
 *  row, from the top of its margin, below the list's own top padding. */
async function anchor(page: Page): Promise<{ id: string; offset: number }> {
  return page.locator(".messages-container").evaluate((root) => {
    const top = root.getBoundingClientRect().top;
    const padding = parseFloat(getComputedStyle(root).paddingTop);
    for (const row of root.querySelectorAll<HTMLElement>(".virtual-content > .message")) {
      const offset = row.getBoundingClientRect().top - top;
      const margin = parseFloat(getComputedStyle(row).marginTop);
      if (offset - margin - padding >= 0) return { id: row.dataset["testid"] ?? "", offset };
    }
    return { id: "", offset: Number.NaN };
  });
}

/** Where the row `id` now sits from the top of the view. */
const offsetOf = (page: Page, id: string): Promise<number> =>
  page.locator(".messages-container").evaluate((root, testId) => {
    const row = root.querySelector(`[data-testid='${testId}']`);
    return row === null
      ? Number.NaN
      : row.getBoundingClientRect().top - root.getBoundingClientRect().top;
  }, id);

async function toggleCompact(page: Page): Promise<void> {
  await openSettings(page);
  await switchSettingsTab(page, "Appearance");
  await page.locator(".setting-row", { hasText: "Compact mode" }).locator(".toggle").click();
  await expect(page.locator("html")).toHaveClass(/compact-mode/);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-overlay")).not.toHaveClass(/open/);
  for (let i = 0; i < 3; i++) await settle(page);
}

for (const layout of ["deck", "classic"] as const) {
  test.describe(`chat look change (${layout})`, () => {
    test.use({ screenLayout: layout });

    test("Compact toggled in Settings keeps the row being read in place", async ({ page }) => {
      await openLongChannel(page);
      if (layout === "deck") await expect(page.locator("html")).toHaveClass(/layout-deck/);
      await expect(page.locator("html")).not.toHaveClass(/compact-mode/);
      await scrollUp(page, 3);
      const before = await anchor(page);
      expect(before.id).toMatch(/^message-/);

      await toggleCompact(page);

      expect(Math.abs((await offsetOf(page, before.id)) - before.offset)).toBeLessThanOrEqual(4);
    });
  });
}
