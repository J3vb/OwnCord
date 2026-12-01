/**
 * Command Deck target sizes (WCAG 2.5.8, 24 x 24 px) for the areas a Deck PR
 * adds or resizes, in Deck on a desktop at 1280 x 720. Runs in the parity job;
 * Deck is set here. Each area adds its own case.
 */
import { test, expect } from "./fixtures";
import type { Locator, Page } from "@playwright/test";
import {
  buildTauriMockScript,
  navigateToMainPage,
  openSettings,
  ROUTE_HEALTH,
  ROUTE_LOGIN,
  ROUTE_MESSAGES,
  ROUTE_PINS,
  startFullSession,
  switchSettingsTab,
} from "./helpers";
import { undersizedTargets } from "./support/a11yHarness";
import { openDeckCallView } from "./support/deckDirectScene";
import {
  expectKeyboardTargets,
  expectTextsMeetQ1,
  findUnnamedControls,
} from "./support/accessibility";

test.use({ screenLayout: "deck", viewport: { width: 1280, height: 720 } });

/** Three hits in two channels, so the dropdown draws two groups. */
const SEARCH_HITS = [
  [1, "general", "testuser"],
  [2, "random", "otheruser"],
  [1, "general", "otheruser"],
].map(([channel, name, user], i) => ({
  message_id: 300 + i,
  channel_id: channel,
  channel_name: name,
  user: { id: i + 1, username: user, avatar: "" },
  content: `hello from the search fixture, hit ${i + 1}`,
  timestamp: `2026-03-1${i + 1}T10:00:00Z`,
}));

test.describe("Command Deck targets", () => {
  test("the Settings window", async ({ page }) => {
    await startFullSession(page);
    await openSettings(page);
    const panel = page.locator(".deck-settings .settings-panel");
    await expect(panel).toBeVisible();
    for (const tab of ["Account", "Appearance"]) {
      await switchSettingsTab(page, tab);
      expect(
        await undersizedTargets(panel.locator("button, [role=button]"), { skipHidden: true }),
        tab,
      ).toEqual([]);
    }
  });

  test("the Settings window: names, keyboard, focus rings, text contrast", async ({ page }) => {
    await startFullSession(page);
    await openSettings(page);
    const panel = page.locator(".deck-settings .settings-panel");
    await switchSettingsTab(page, "Appearance");
    expect(await findUnnamedControls(panel)).toEqual([]);

    // The search field in the bar, the active tab and a segment are reached
    // with Tab, each with a focus ring that meets Q1.
    const targets = [
      panel.getByTestId("settings-search"),
      panel.locator(".settings-nav-item.active"),
      panel.locator(".segmented [role=radio][tabindex='0']").first(),
      panel.locator(".settings-close-btn"),
    ];
    await expectKeyboardTargets(page, targets);

    const texts = [
      panel.locator(".settings-deck-bar .deck-eyebrow"),
      panel.locator(".settings-deck-group"),
      panel.locator(".settings-deck-page"),
      panel.locator(".settings-cat").first(),
      panel.locator(".settings-nav-item.active"),
      panel.locator(".settings-section-label").first(),
      panel.locator(".setting-label").first(),
      panel.locator(".settings-esc-label"),
      panel.locator(".segmented .level-opt.active").first(),
    ];
    await expectTextsMeetQ1(texts);
  });

  test("Appearance: theme strips and accent swatches", async ({ page }) => {
    await startFullSession(page);
    await openSettings(page);
    const panel = page.locator(".deck-settings .settings-panel");
    await switchSettingsTab(page, "Appearance");
    const tiles = panel.locator(".theme-tiles [role=radio]");
    await expect(panel.locator(".theme-tiles .theme-strip")).toHaveCount(6);
    const strip = await tiles.first().locator(".theme-strip").boundingBox();
    expect(strip?.height).toBe(22);

    const controls = panel.locator(
      ".theme-tiles [role=radio], .accent-swatches [role=radio], .settings-content button",
    );
    expect(await undersizedTargets(controls, { skipHidden: true })).toEqual([]);
    expect(await findUnnamedControls(panel.locator(".settings-content"))).toEqual([]);

    // The checked strip, the accent swatch and the font size slider are reached
    // with Tab, each with a focus ring that meets Q1.
    const targets = [
      panel.locator(".theme-tiles [role=radio][aria-checked=true]"),
      panel.locator(".accent-swatches [role=radio][tabindex='0']"),
      panel.locator(".settings-slider").first(),
    ];
    await expectKeyboardTargets(page, targets);

    const texts = [
      tiles.locator(".radio-card-label").first(),
      panel.locator(".theme-tiles [aria-checked=true] .radio-card-label"),
      panel.locator(".accent-hex-prefix"),
      panel.locator("#accent-contrast-note"),
      panel.locator(".slider-val").first(),
    ];
    await expectTextsMeetQ1(texts);

    // A strip is today's tile: a click picks its theme.
    await panel.getByTestId("theme-midnight").click();
    await expect(panel.getByTestId("theme-midnight")).toHaveAttribute("aria-checked", "true");
    expect(await page.evaluate(() => localStorage.getItem("owncord:theme:active"))).toBe(
      "midnight",
    );
  });

  test("the search dropdown: targets, names, keyboard, focus rings, text contrast", async ({
    page,
  }) => {
    await page.addInitScript(
      buildTauriMockScript({
        httpRoutes: [
          ROUTE_HEALTH,
          ROUTE_LOGIN,
          ROUTE_MESSAGES,
          ROUTE_PINS,
          { pattern: "/search", status: 200, body: { results: SEARCH_HITS } },
        ],
        simulateWsFlow: true,
      }),
    );
    await page.goto("/");
    await navigateToMainPage(page);
    await page.getByTestId("deck-search").click();
    const box = page.locator(".search-deck-drop .search-overlay-box");
    await page.getByTestId("search-overlay-input").fill("hello");
    await expect(box.locator(".search-group")).toHaveCount(2);

    expect(
      await undersizedTargets(box.locator("button, [role=button]"), { skipHidden: true }),
    ).toEqual([]);
    expect(await findUnnamedControls(box)).toEqual([]);

    // The chips and the sort are reached with Tab, each with a ring that meets Q1.
    await expectKeyboardTargets(page, [
      box.locator(".search-deck-chip").first(),
      box.locator(".search-deck-sort [aria-checked='true']"),
    ]);

    await expectTextsMeetQ1([
      box.locator(".deck-eyebrow").first(),
      box.locator(".search-deck-chip").first(),
      box.locator(".search-deck-sort [aria-checked='true']"),
      box.locator(".search-group-head").first(),
      box.locator(".search-result-time").nth(1),
      box.locator(".search-result-author").nth(1),
      box.locator(".search-result-content").nth(1),
    ]);
  });

  test("the profile card from a member row", async ({ page }) => {
    await startFullSession(page);
    const row = page.locator("#member-column").getByTestId("member-2");
    await row.click();
    const card = page.locator(".deck-profile");
    await expect(card).toBeVisible();
    // Beside the row, with its arrow pointing back at it.
    await expect(card).toHaveAttribute("data-arrow", "left");
    const [cardBox, rowBox] = [await card.boundingBox(), await row.boundingBox()];
    expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(rowBox!.x);
    expect(
      await undersizedTargets(card.locator("button, [role=button]"), { skipHidden: true }),
    ).toEqual([]);
    expect(await findUnnamedControls(card)).toEqual([]);
    await expectKeyboardTargets(page, [
      card.getByTestId("upp-message-btn"),
      card.getByTestId("upp-mention-btn"),
      card.getByTestId("upp-block-btn"),
    ]);
    await expectTextsMeetQ1([
      card.locator(".upp-deck-rows dt").first(),
      card.locator(".upp-username-handle"),
      card.getByTestId("upp-deck-pill"),
      card.getByTestId("upp-deck-voice"),
    ]);
  });

  test("the Create channel dialog", async ({ page }) => {
    const dialog = await openCreateChannel(page);
    expect(
      await undersizedTargets(dialog.locator("button, [role=radio], input, select"), {
        skipHidden: true,
      }),
    ).toEqual([]);
  });

  test("the Create channel dialog: names, keyboard, focus rings, text contrast", async ({
    page,
  }) => {
    const dialog = await openCreateChannel(page);
    await dialog.getByTestId("channel-name-input").fill("lan-party");
    // A voice channel with no category lands in the Voice group, so the tree has a header.
    await dialog.getByTestId("channel-type-select-voice").click();
    await expect(dialog.locator(".ccd-new .ccd-name")).toHaveText("lan-party");
    expect(await findUnnamedControls(dialog)).toEqual([]);

    await expectKeyboardTargets(page, [
      dialog.getByTestId("channel-type-select-voice"),
      dialog.getByTestId("channel-name-input"),
      dialog.getByTestId("channel-category-select"),
      dialog.getByTestId("channel-create-submit"),
    ]);

    await expectTextsMeetQ1([
      dialog.locator(".modal-header .deck-eyebrow"),
      dialog.locator(".modal-header h3"),
      dialog.locator(".ccd-where"),
      dialog.locator(".form-label").first(),
      dialog.locator(".radio-card-desc").first(),
      dialog.locator(".ccd-side .deck-eyebrow"),
      dialog.locator(".ccd-group").first(),
      dialog.locator(".ccd-row:not(.ccd-new) .ccd-name").first(),
      dialog.locator(".ccd-new .ccd-name"),
      dialog.locator(".ccd-tag"),
      dialog.locator(".ccd-hint").first(),
      dialog.locator(".ccd-slow"),
    ]);
  });

  test("the call view: the status strip and the dock", async ({ page }) => {
    const grid = await openDeckCallView(page, { width: 1280, height: 720 });
    for (const area of [".video-grid__strip", ".video-grid__controls"]) {
      const box = grid.locator(area);
      expect(
        await undersizedTargets(box.locator("button, [role=button], [role=radio]"), {
          skipHidden: true,
        }),
        area,
      ).toEqual([]);
      expect(await findUnnamedControls(box), area).toEqual([]);
    }
  });
});

/** Signs in and opens Create channel from the server menu. */
async function openCreateChannel(page: Page): Promise<Locator> {
  await startFullSession(page);
  await page.getByTestId("server-menu-btn").click();
  await page.getByTestId("server-menu-create-channel").click();
  const dialog = page.locator(".modal.deck-create-channel");
  await expect(dialog).toBeVisible();
  return dialog;
}
