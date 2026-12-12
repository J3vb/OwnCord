/**
 * The Command Deck call view's status strip: the Stage | Grid layout, Chat,
 * View and Pop out call over a call of avatar tiles.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { joinVoiceChannelByName } from "./helpers";
import { undersizedTargets } from "./support/a11yHarness";
import { findUnnamedControls } from "./support/accessibility";
import { startDirectScene } from "./support/deckDirectScene";
import { pixel7 } from "./support/phone";

const VIEWPORT = { width: 1333, height: 934 };

test.use({ screenLayout: "deck", viewport: VIEWPORT });

const grid = (page: Page) => page.getByTestId("video-grid");
const strip = (page: Page) => grid(page).locator(".video-grid__strip");
const dock = (page: Page) => grid(page).locator(".video-grid__controls");
const layout = (page: Page, name: "Stage" | "Grid") =>
  strip(page).getByRole("radio", { name, exact: true });

/** Opens the call view of Lounge, joined, with avatar tiles only. */
async function openCall(page: Page, viewport = VIEWPORT): Promise<void> {
  await startDirectScene(page, { viewport });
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
    // The window closes inside the click handler, so the click can lose its page mid-action.
    await Promise.all([
      popup.waitForEvent("close"),
      back.click().catch((error: unknown) => {
        if (!popup.isClosed()) throw error;
      }),
    ]);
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

  test("an audio-only call's cards box scrolls on its own, its foot above the dock, with squared bordered cards", async ({
    page,
  }) => {
    await openCall(page);
    const cards = grid(page).locator(".video-grid__cards");
    const card = cards.locator(".video-cell--avatar").first();
    await expect(card).toBeVisible();
    expect(await cards.evaluate((el) => getComputedStyle(el).overflowY)).toBe("auto");
    const box = await cards.boundingBox();
    const dockBox = await dock(page).boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(dockBox!.y);
    const style = await card.evaluate((el) => {
      const s = getComputedStyle(el);
      return { width: s.borderTopWidth, radius: s.borderTopLeftRadius };
    });
    // A regression guard: video.css already borders the cards; the radius is the Deck rule.
    expect(style.width).toBe("1px");
    expect(style.radius).toBe(
      await card.evaluate((el) => getComputedStyle(el).getPropertyValue("--radius-sm").trim()),
    );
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

/** A large Android tablet on its side: a coarse pointer at 1600 x 1000, which
 *  is the Deck desktop layout (the phone query stops at 899 px) with a call
 *  wider than 640 px beside the chat, and the Pixel 7 profile's Android user
 *  agent with the Tauri mock, which is the Android app. */
test.describe("Command Deck call view dock in the Android app on a tablet", () => {
  const TABLET = { width: 1600, height: 1000 };
  test.use({ ...pixel7, viewport: TABLET });

  const talk = (page: Page) => dock(page).locator("[data-testid='talk-button-call']");
  const route = (page: Page) => dock(page).locator("[data-call-control='route']");

  /** Push to talk, and a phone with a speaker and an earpiece to choose from. */
  async function openTabletCall(page: Page): Promise<void> {
    await page.addInitScript(() =>
      localStorage.setItem("owncord:settings:inputMode", JSON.stringify("ptt")),
    );
    await openCall(page, TABLET);
    await page.evaluate(() =>
      (window as unknown as { __mobileAudioPush(s: unknown): void }).__mobileAudioPush({
        supported: true,
        routes: [
          { kind: "speaker", name: "" },
          { kind: "earpiece", name: "" },
        ],
        active: "speaker",
      }),
    );
    await expect(talk(page)).toBeVisible();
    await expect(route(page)).toBeVisible();
  }

  /** How far apart the dock's visible controls sit vertically: under a pixel on one row. */
  const rowSpread = (page: Page) =>
    dock(page).evaluate((el) => {
      const centres = [...el.querySelectorAll<HTMLElement>(":scope > button")]
        .map((b) => b.getBoundingClientRect())
        .filter((box) => box.width > 0)
        .map((box) => box.top + box.height / 2);
      return Math.max(...centres) - Math.min(...centres);
    });

  /** The computed colour `token` paints as a background in the dock. */
  const tokenColour = (page: Page, token: string) =>
    dock(page).evaluate((el, t) => {
      const probe = document.createElement("span");
      probe.style.background = `var(${t})`;
      el.appendChild(probe);
      const colour = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return colour;
    }, token);
  const background = (el: ReturnType<typeof talk>) =>
    el.evaluate((b) => getComputedStyle(b).backgroundColor);

  test("talk and route sit in the dock's one row, squared and unlabelled, with no overflow", async ({
    page,
  }, testInfo) => {
    await openTabletCall(page);
    await expect(dock(page)).toHaveClass(/deck-dock/);
    await expect(talk(page).locator(".talk-btn__label")).toBeHidden();
    await expect(talk(page)).toHaveAccessibleName("Hold to talk");
    for (const extra of [talk(page), route(page)]) {
      const box = (await extra.boundingBox())!;
      expect(box.width).toBeCloseTo(46, 0);
      expect(box.height).toBeCloseTo(46, 0);
    }
    expect(await rowSpread(page)).toBeLessThan(1);
    const overflow = await dock(page).evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(dock(page).locator(".deck-dock-line")).toBeVisible();
    const order = await dock(page)
      .locator("> :visible")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-call-control") ?? el.className));
    expect(order[0]).toContain("talk-btn--call");
    expect(order.at(-1)).toBe("leave");
    expect(await undersizedTargets(dock(page).locator("button"), { skipHidden: true })).toEqual([]);
    await testInfo.attach("android-tablet-dock", {
      body: await dock(page).screenshot(),
      contentType: "image/png",
    });

    // At 1280 x 800 the call is under 640 px: talk and route go 40 x 40 with the rest.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(async () => (await grid(page).boundingBox())!.width).toBeLessThan(640);
    await expect(dock(page).locator(".deck-dock-line")).toBeHidden();
    for (const extra of [talk(page), route(page)]) {
      const box = (await extra.boundingBox())!;
      expect(box.width).toBeCloseTo(40, 0);
      expect(box.height).toBeCloseTo(40, 0);
    }
    expect(await rowSpread(page)).toBeLessThan(1);
    expect(await dock(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
      0,
    );
    await testInfo.attach("android-tablet-dock-narrow", {
      body: await dock(page).screenshot(),
      contentType: "image/png",
    });
  });

  test("talk goes green while held", async ({ page }) => {
    await openTabletCall(page);
    await talk(page).dispatchEvent("pointerdown", {
      pointerId: 1,
      pointerType: "touch",
      button: 0,
    });
    await expect(talk(page)).toHaveClass(/talking/);
    expect(await background(talk(page))).toBe(await tokenColour(page, "--success-fill"));
    await talk(page).dispatchEvent("pointerup", { pointerId: 1, pointerType: "touch", button: 0 });
    await expect(talk(page)).not.toHaveClass(/talking/);
  });

  test("route is lit while its sheet is open", async ({ page }) => {
    await openTabletCall(page);
    await route(page).tap();
    await expect(route(page)).toHaveAttribute("aria-expanded", "true");
    expect(await background(route(page))).toBe(await tokenColour(page, "--accent"));
  });

  test("a phone call holding the call puts its note in the room line's place, at the dock's full width", async ({
    page,
  }, testInfo) => {
    await openTabletCall(page);
    const full = (await dock(page).boundingBox())!;
    await page.evaluate(() =>
      (window as unknown as { __mobileAudioPush(s: unknown): void }).__mobileAudioPush({
        interrupted: true,
      }),
    );
    const note = dock(page).locator(".video-fs-paused");
    await expect(note).toBeVisible();
    await expect(dock(page).locator(".deck-dock-line")).toBeHidden();
    const held = (await dock(page).boundingBox())!;
    expect(held.x).toBeCloseTo(full.x, 0);
    expect(held.width).toBeCloseTo(full.width, 0);
    expect(held.height).toBeCloseTo(full.height, 0);
    expect(await rowSpread(page)).toBeLessThan(1);
    const noteBox = (await note.boundingBox())!;
    const leave = (await dock(page).locator("[data-call-control='leave']").boundingBox())!;
    expect(noteBox.y).toBeGreaterThanOrEqual(held.y);
    expect(noteBox.y + noteBox.height).toBeLessThanOrEqual(held.y + held.height);
    expect(noteBox.x + noteBox.width).toBeLessThanOrEqual(leave.x);
    await testInfo.attach("android-tablet-dock-held", {
      body: await dock(page).screenshot(),
      contentType: "image/png",
    });
  });
});
