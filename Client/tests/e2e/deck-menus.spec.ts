/**
 * The right-click menus in Command Deck on a desktop: the message menu names
 * its message in a header, frames the row without moving the list, and runs
 * Reply on R; the member menu names its member.
 */
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { mockTauriFullSessionWithMessages, navigateToMainPage, openContextMenuOn } from "./helpers";
import { undersizedTargets } from "./support/a11yHarness";
import {
  findUnnamedControls,
  focusIndicator,
  keyboardReachable,
  Q1,
  textContrast,
} from "./support/accessibility";

test.use({ screenLayout: "deck", viewport: { width: 1333, height: 934 } });

/** Message 102 is user 2's (moderator1 in the member list), in #general. */
const theirs = (page: Page): Locator => page.getByTestId("message-102");

async function boot(page: Page): Promise<void> {
  await mockTauriFullSessionWithMessages(page);
  await page.goto("/");
  await navigateToMainPage(page);
  await expect(page.locator("html")).toHaveClass(/layout-deck/);
}

async function openMessageMenu(page: Page): Promise<Locator> {
  await theirs(page).locator(".msg-text").click({ button: "right" });
  const menu = page.locator(".message-context-menu.deck-menu");
  await expect(menu).toBeVisible();
  return menu;
}

test.describe("Command Deck right-click menus", () => {
  test("the message menu names its message, frames the row in place, and R replies", async ({
    page,
  }) => {
    await boot(page);
    const row = theirs(page);
    const before = await row.evaluate((el) => (el as HTMLElement).offsetHeight);
    const menu = await openMessageMenu(page);

    await expect(menu.locator(".deck-menu-head")).toContainText("moderator1");
    await expect(menu.locator(".deck-menu-head")).toContainText("#general");
    await expect(menu).toHaveAttribute("aria-label", /^Message by moderator1, .+, #general$/);
    await expect(menu.getByTestId("msg-menu-reply")).toHaveAttribute("aria-keyshortcuts", "R");
    await expect(row).toHaveClass(/menu-target/);
    expect(await row.evaluate((el) => (el as HTMLElement).offsetHeight)).toBe(before);

    await page.keyboard.press("r");
    await expect(menu).toHaveCount(0);
    await expect(page.locator(".reply-bar.visible")).toBeVisible();
    await expect(row).not.toHaveClass(/menu-target/);
  });

  test("the member menu names its member", async ({ page }) => {
    await boot(page);
    const row = page.locator("#member-column").getByTestId("member-2");
    const menu = await openContextMenuOn(page, row);
    await expect(menu).toHaveAttribute("aria-label", "Member moderator1");
    await expect(menu.locator(".deck-menu-head")).toContainText("moderator1");
  });

  test("targets", async ({ page }) => {
    await boot(page);
    const menu = await openMessageMenu(page);
    expect(
      await undersizedTargets(menu.locator("button, [role=button]"), { skipHidden: true }),
    ).toEqual([]);
  });

  test("the open menu is named, reachable by keyboard, shows focus and meets contrast", async ({
    page,
  }) => {
    await boot(page);
    const menu = await openMessageMenu(page);
    expect(await findUnnamedControls(menu)).toEqual([]);

    // Focus lands on the first quick reaction; Right moves along the row.
    const reactions = menu.locator(".context-menu-group > [role='menuitemcheckbox']");
    await expect(reactions.first()).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(reactions.nth(1)).toBeFocused();
    expect((await focusIndicator(page)).problems).toEqual([]);

    // Down walks the menu to Reply, the first row with a key.
    const reply = menu.getByTestId("msg-menu-reply");
    for (
      let step = 0;
      step < 6 && !(await reply.evaluate((el) => el === document.activeElement));
      step++
    ) {
      await page.keyboard.press("ArrowDown");
    }
    await expect(reply).toBeFocused();
    expect((await focusIndicator(page)).problems).toEqual([]);
    expect(await keyboardReachable(page, reply)).toBe(true);

    for (const part of [
      menu.locator(".deck-menu-head .deck-eyebrow"),
      menu.locator(".deck-menu-target"),
      menu.locator(".deck-menu-heading"),
      reply.locator(".kbd"),
    ]) {
      await expect(part).toBeVisible();
      expect((await textContrast(part)).ratio).toBeGreaterThanOrEqual(Q1.text);
    }
  });
});
