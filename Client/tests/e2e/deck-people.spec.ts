/**
 * People under Command Deck on a desktop: the roster with its filters and
 * counts, "/" to the search, and Join in the voice column sending the same
 * voice_join a click on the room does. Rin and Marco sit in Lounge (Rin
 * muted); testuser, the viewer, is in no room and is not listed.
 *
 * Screenshot for the hand check: people-roster.png (the roster on Online).
 */
import type { Locator, Page, TestInfo } from "@playwright/test";
import { test, expect } from "./fixtures";
import { emitWsMessage, openPeople } from "./helpers";
import { undersizedTargets } from "./support/a11yHarness";
import {
  findUnnamedControls,
  focusIndicator,
  keyboardReachable,
  Q1,
  textContrast,
} from "./support/accessibility";
import { startDeckScene } from "./support/deckTreeScene";
import { sentFrames } from "./support/invokeLog";

const ROSTER = [
  { id: 1, username: "testuser", avatar: "", status: "online", role: "admin" },
  { id: 2, username: "Rin", avatar: "", status: "online", role: "moderator" },
  { id: 3, username: "Marco", avatar: "", status: "online", role: "member" },
  { id: 4, username: "Juno", avatar: "", status: "idle", role: "member" },
  {
    id: 5,
    username: "Noor",
    avatar: "",
    status: "dnd",
    role: "member",
    custom_status: "Working until 17:00",
  },
  { id: 6, username: "Odo", avatar: "", status: "offline", role: "member" },
];

const view = (page: Page): Locator => page.getByTestId("people-home");
const row = (page: Page, id: number): Locator => page.getByTestId(`people-row-${id}`);

async function bootPeople(page: Page): Promise<Locator> {
  await startDeckScene(page, { theme: "gunmetal", members: ROSTER });
  // A game for Rin (40 minutes in) and for Marco, as presence carries it.
  for (const [userId, game, minutes] of [
    [2, "Deep Rock Galactic", 40],
    [3, "Valheim", 95],
  ] as const) {
    await emitWsMessage(page, {
      type: "presence",
      payload: {
        user_id: userId,
        status: "online",
        activity: { name: game, started_at: Date.now() - minutes * 60_000 },
      },
    });
  }
  await openPeople(page);
  await expect(view(page)).toHaveClass(/people-deck/);
  await expect(row(page, 2)).toContainText("Deep Rock Galactic");
  return view(page);
}

async function voiceJoins(page: Page): Promise<Array<Record<string, unknown>>> {
  return (await sentFrames(page))
    .filter((frame) => frame.type === "voice_join")
    .map((frame) => (frame.payload ?? {}) as Record<string, unknown>);
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

test.describe("Command Deck People roster", () => {
  test("filters with counts; Join in the voice column sends one voice_join", async ({
    page,
  }, testInfo) => {
    const people = await bootPeople(page);
    const count = (tab: string): Locator =>
      people.getByTestId(`people-tab-${tab}`).locator(".pr-filter-count");
    await expect(count("online")).toHaveText("4");
    await expect(count("all")).toHaveText("5");
    await expect(count("voice")).toHaveText("2");
    await expect(count("playing")).toHaveText("2");
    await expect(row(page, 1)).toHaveCount(0);
    await expect(row(page, 2)).toContainText("Playing Deep Rock Galactic · for 40 min");
    await expect(row(page, 2).locator(".pr-room")).toHaveText("Loungemuted");
    await shot(page, testInfo, "people-roster.png");

    await people.getByTestId("people-tab-voice").click();
    await expect(people.locator(".pr-row")).toHaveCount(2);
    await people.getByTestId("people-tab-all").click();
    await expect(row(page, 6)).toBeVisible();

    expect(await voiceJoins(page)).toEqual([]);
    const join = people.getByTestId("people-join-2");
    await expect(join).toHaveAccessibleName("Join Lounge");
    await join.click();
    await expect.poll(async () => (await voiceJoins(page)).length).toBe(1);
    expect(await voiceJoins(page)).toEqual([
      expect.objectContaining({ channel_id: 6, user_initiated: true }),
    ]);
    // Now in Lounge with them: Join goes from their rows.
    await expect(join).toBeHidden();
  });

  test('"/" focuses the search, which then filters the roster', async ({ page }) => {
    const people = await bootPeople(page);
    await page.getByTestId("feature-view").locator(".feature-view-title").focus();
    await page.keyboard.press("/");
    const search = people.getByTestId("people-search");
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
    await page.keyboard.type("noo");
    await people.getByTestId("people-tab-all").click();
    await expect(people.locator(".pr-row")).toHaveCount(1);
    await expect(row(page, 5)).toContainText("Working until 17:00");
  });

  test("targets", async ({ page }) => {
    const people = await bootPeople(page);
    expect(
      await undersizedTargets(people.locator("button, [role=button]"), { skipHidden: true }),
    ).toEqual([]);
  });

  test("shared accessibility checks: names, keyboard, focus rings, text contrast", async ({
    page,
  }) => {
    const people = await bootPeople(page);
    expect(await findUnnamedControls(people)).toEqual([]);

    const targets = [
      people.getByTestId("people-tab-online"),
      people.getByTestId("people-search"),
      people.getByTestId("people-join-2"),
      people.getByTestId("people-message-2"),
      people.getByTestId("people-call-2"),
    ];
    for (const target of targets) {
      expect(await keyboardReachable(page, target)).toBe(true);
      expect((await focusIndicator(page)).problems).toEqual([]);
    }

    const texts = [
      people.locator(".pr-filter[aria-pressed='true']"),
      people.locator(".pr-group-title").first(),
      row(page, 2).locator(".pr-role"),
      row(page, 2).locator(".pr-status-text"),
      row(page, 2).locator(".pr-activity-text"),
      row(page, 2).locator(".pr-room-name"),
      people.getByTestId("people-join-2"),
      people.locator(".people-active-title"),
    ];
    for (const text of texts) {
      await expect(text).toBeVisible();
      const { ratio, fg, bg } = await textContrast(text);
      expect(
        ratio,
        `${await text.evaluate((el) => el.className)} ${fg} on ${bg}`,
      ).toBeGreaterThanOrEqual(Q1.text);
    }
  });
});
