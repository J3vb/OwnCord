/**
 * Phone touch fixes, measured in the real page:
 *
 * - The keyboard. In the Android WebView it shrinks only the visual viewport;
 *   touch input writes that height as --app-height. The page root, the
 *   composer at its bottom and a dialog's buttons must follow it. Chromium
 *   cannot shrink the visual viewport here, so a stand-in `visualViewport`
 *   (installed before the app) reports the keyboard's height. A desktop
 *   window keeps today's full-height root and dialog overlay.
 * - Swipes that start in the system Back strip at either side are left alone.
 * - Menu sheets scroll on a phone turned sideways, so the last action is
 *   reachable; a tap on an author's name opens the profile and raises no
 *   action bar; the Deck composer's channel tag stays hidden on a phone.
 * - Touch targets: the Deck's New DM "+", the search scope chips and Settings'
 *   Edit profile card.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { BASE_SESSION_ROUTES, buildTauriMockScript, navigateToMainPageReady } from "./helpers";
import { PIXEL_7, SMALL_PHONE, startPhoneDeck, swipeOn } from "./support/phone";

/** A stand-in visualViewport whose height a test sets, as the keyboard would. */
function fakeVisualViewport(): void {
  let height = window.innerHeight;
  const fake = new EventTarget();
  Object.defineProperties(fake, {
    height: { get: () => height },
    width: { get: () => window.innerWidth },
    scale: { value: 1 },
    offsetTop: { value: 0 },
    offsetLeft: { value: 0 },
    pageTop: { get: () => window.scrollY },
    pageLeft: { get: () => window.scrollX },
  });
  Object.defineProperty(window, "visualViewport", { value: fake, configurable: true });
  (window as unknown as { __keyboard(h: number): void }).__keyboard = (h: number) => {
    height = h;
    fake.dispatchEvent(new Event("resize"));
  };
}

/** Leave `room` px of the screen above the keyboard. */
async function openKeyboard(page: Page, room: number): Promise<void> {
  await page.evaluate(
    (h) => (window as unknown as { __keyboard(h: number): void }).__keyboard(h),
    room,
  );
}

/** A dialog in the shared modal shell, with a field and a footer button. */
async function mountDialog(page: Page): Promise<void> {
  await page.evaluate(() => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay visible";
    overlay.dataset["testid"] = "kb-overlay";
    overlay.innerHTML = `<div class="modal">
      <div class="modal-header"><h3>Rename</h3></div>
      <div class="modal-body"><p style="height: 160px">Name</p><input data-testid="kb-field"></div>
      <div class="modal-footer"><button data-testid="kb-ok">Save</button></div></div>`;
    document.body.append(overlay);
  });
}

async function bottomOf(page: Page, selector: string): Promise<number> {
  const box = await page.locator(selector).first().boundingBox();
  if (box === null) throw new Error(`${selector} has no box`);
  return box.y + box.height;
}

test.describe("the keyboard on a phone", () => {
  test.use(PIXEL_7.use);

  for (const layout of ["classic", "deck"] as const) {
    test(`${layout}: the page and its composer sit above the keyboard`, async ({ page }) => {
      await page.addInitScript(fakeVisualViewport);
      await startPhoneDeck(page, { layout });
      await page.locator(".msg-textarea").first().focus();
      await openKeyboard(page, 509);
      await expect
        .poll(() => page.locator(".main-page-root").evaluate((el) => el.clientHeight))
        .toBe(509);
      expect(await bottomOf(page, ".message-input-wrap")).toBeLessThanOrEqual(509);
      // The page was lined back up: the composer is in view, so no pan is kept.
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    });
  }

  test("a dialog's buttons sit above the keyboard", async ({ page }) => {
    await page.addInitScript(fakeVisualViewport);
    await startPhoneDeck(page, {});
    await mountDialog(page);
    await page.getByTestId("kb-field").focus();
    await openKeyboard(page, 400);
    await expect
      .poll(() => page.getByTestId("kb-overlay").evaluate((el) => el.clientHeight))
      .toBe(400);
    expect(await bottomOf(page, "[data-testid='kb-ok']")).toBeLessThanOrEqual(400);
  });
});

test.describe("a desktop window", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(
      buildTauriMockScript({ httpRoutes: [...BASE_SESSION_ROUTES], simulateWsFlow: true }),
    );
    await page.goto("/");
    await navigateToMainPageReady(page);
  });

  test("keeps a full-height page root and dialog overlay", async ({ page }) => {
    const height = page.viewportSize()?.height ?? 0;
    expect(await page.locator(".main-page-root").evaluate((el) => el.clientHeight)).toBe(height);
    await mountDialog(page);
    const overlay = page.getByTestId("kb-overlay");
    expect(await overlay.evaluate((el) => el.clientHeight)).toBe(height);
    expect(await overlay.locator(".modal").evaluate((el) => getComputedStyle(el).maxHeight)).toBe(
      `${height * 0.8}px`,
    );
  });
});

test.describe("swipes from the screen's edges", () => {
  test.use(PIXEL_7.use);

  test("a swipe that starts in the system Back strip opens nothing", async ({ page }) => {
    await startPhoneDeck(page, { layout: "classic" });
    const width = page.viewportSize()?.width ?? 0;
    const header = await page.locator(".chat-header").boundingBox();
    const y = (header?.y ?? 0) + (header?.height ?? 0) / 2;
    const drawer = page.locator("[data-testid='unified-sidebar']");
    const members = page.locator("#member-column");

    await swipeOn(page, ".chat-header", -120, 4, { x: width - 10, y });
    await swipeOn(page, ".chat-header", 120, 4, { x: 10, y });
    await page.waitForTimeout(300);
    await expect(members).toBeHidden();
    await expect(drawer).not.toHaveClass(/drawer-open/);

    // Just inside the strip, the same swipe opens the member list.
    await swipeOn(page, ".chat-header", -120, 4, { x: width - 40, y });
    await expect(members).toBeVisible();
  });
});

test.describe("phone sheets and taps", () => {
  test.use(PIXEL_7.use);

  test("a message's sheet scrolls to its last action on a phone turned sideways", async ({
    page,
  }) => {
    await startPhoneDeck(page, {});
    await page.setViewportSize({ width: 915, height: 412 });
    await page.locator(".message").first().dispatchEvent("contextmenu");
    const last = page.getByTestId("msg-menu-copy-id");
    await expect(last).toBeAttached();
    const sheet = page.locator(".msg-sheet");
    expect(await sheet.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    // The card around it was not squeezed: the action is its full height.
    expect((await last.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  });

  for (const layout of ["classic", "deck"] as const) {
    test(`${layout}: a tap on an author's name opens the profile, not the action bar`, async ({
      page,
    }) => {
      await startPhoneDeck(page, { layout });
      await page.setViewportSize({ width: 360, height: 780 });
      const message = page.locator(".message").first();
      await message.locator(".msg-author").first().tap();
      await expect(page.getByTestId("profile-sheet")).toBeVisible();
      await expect(message.locator(".msg-actions-bar")).toHaveCSS("opacity", "0");
      await expect(message.locator(".msg-actions-bar")).toHaveCSS("pointer-events", "none");
    });
  }

  test('the Deck\'s New DM "+" shows and is 44 px', async ({ page }) => {
    await startPhoneDeck(page, {});
    await page.locator(".ch-sidebar-toggle").first().tap();
    const plus = page.getByTestId("dm-folder-new");
    await expect(plus).toHaveCSS("opacity", "1");
    const box = await plus.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  });

  test("Edit profile covers the whole profile card in Settings", async ({ page }) => {
    await startPhoneDeck(page, {});
    await page.locator(".deck-status-bar button[aria-label*='ettings']").first().tap();
    const card = page.locator(".settings-sidebar-profile");
    await expect(card).toBeVisible();
    const hit = await card.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + 24, r.top + r.height / 2);
      return at?.closest(".settings-sidebar-edit") !== null;
    });
    expect(hit).toBe(true);
  });
});

test.describe("a small phone", () => {
  test.use(SMALL_PHONE.use);

  test("its chips are 44 px tall", async ({ page }) => {
    await startPhoneDeck(page, { layout: "classic" });
    await page.locator("[data-testid='search-btn']").tap();
    const chips = page.locator(".search-scope-option");
    await expect(chips.first()).toBeVisible();
    for (const chip of await chips.all()) {
      expect((await chip.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  });

  test("the Deck composer's channel tag is hidden", async ({ page }) => {
    await startPhoneDeck(page, {});
    await expect(page.locator(".composer-tag")).toBeAttached();
    await expect(page.locator(".composer-tag")).toBeHidden();
    expect((await page.locator(".msg-textarea").first().boundingBox())?.width ?? 0).toBeGreaterThan(
      120,
    );
  });
});
