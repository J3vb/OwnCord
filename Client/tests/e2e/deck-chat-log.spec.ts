/**
 * The chat's reading position across a change of look. A reader three screens
 * up the history who switches Compact on in Settings finds the message they
 * were reading where it was: the list re-estimates every row for the new look
 * in one pass and holds the row at the top of the view. Classic shows the
 * Compact toggle; Command Deck on a desktop shows the Chat density row, and
 * Log is its default.
 *
 * The Log density (Deck desktop, seeded as `chatDensity: "log"`): the gutter
 * holds the time, the avatar and the name; a thread opened beside a 1280 px
 * window leaves the main chat too narrow for Log, and closing it brings Log
 * back, each keeping the row being read.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  findUnnamedControls,
  focusIndicator,
  keyboardReachable,
  Q1,
  textContrast,
} from "./support/accessibility";
import { undersizedTargets } from "./support/a11yHarness";
import {
  MOCK_CHANNELS,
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
function history(count = HISTORY, extra: (i: number) => object = () => ({})): unknown[] {
  const users = [
    { id: 1, username: "testuser", avatar: "" },
    { id: 2, username: "otheruser", avatar: "" },
  ];
  const rows = Array.from({ length: count }, (_, i) => ({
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
    ...extra(i),
  }));
  return rows.reverse();
}

async function openLongChannel(
  page: Page,
  messages: unknown[] = history(),
  viewport: { width: number; height: number } = DESKTOP,
  routes: ReadonlyArray<{ pattern: string; status: number; body: unknown }> = [],
  channels: unknown[] = MOCK_CHANNELS,
): Promise<void> {
  await page.setViewportSize(viewport);
  await page.addInitScript(
    buildTauriMockScript({
      httpRoutes: [
        ROUTE_HEALTH,
        ROUTE_LOGIN,
        ROUTE_PINS,
        ...routes,
        { pattern: "/messages", status: 200, body: { messages, has_more: false } },
      ],
      simulateWsFlow: true,
      readyOverrides: { channels },
    }),
  );
  await page.goto("/");
  await navigateToMainPageReady(page);
  await expect(page.locator(`[data-testid='message-${1000 + messages.length - 1}']`)).toBeVisible({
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

/** Opens Settings > Appearance, picks `density` on the Chat density row and
 *  closes Settings. */
async function pickDensity(page: Page, density: "cosy" | "compact" | "log"): Promise<void> {
  await openSettings(page);
  await switchSettingsTab(page, "Appearance");
  await page.getByTestId(`appearance-chat-density-${density}`).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-overlay")).not.toHaveClass(/open/);
  for (let i = 0; i < 3; i++) await settle(page);
}

async function toggleCompact(page: Page, layout: "deck" | "classic"): Promise<void> {
  if (layout === "deck") {
    await pickDensity(page, "compact");
    await expect(page.locator("html")).toHaveClass(/compact-mode/);
    return;
  }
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

      await toggleCompact(page, layout);

      expect(Math.abs((await offsetOf(page, before.id)) - before.offset)).toBeLessThanOrEqual(4);
    });
  });
}

/** A thread on every eighth row, so one starts in any screen of the history. */
const THREAD_ID = 9000;
const threaded = (i: number): object =>
  i % 8 === 0
    ? {
        thread: {
          id: THREAD_ID + i,
          parent_id: 1,
          name: `Thread ${i}`,
          owner_id: 1,
          starter_message_id: 1000 + i,
          archived: false,
          locked: false,
          auto_archive_minutes: 4320,
          message_count: 1,
          last_message_at: "2026-03-15T10:05:00Z",
          created_at: "2026-03-15T10:00:00Z",
        },
      }
    : {};

/** The row the Log check looks at: a reply with code, a file and reactions, by
 *  an imported author. */
const busyLast =
  (count: number) =>
  (i: number): object =>
    i === count - 1
      ? {
          content: "see this:\n```\nconst x = 1;\n```",
          reply_to: 1000 + count - 2,
          imported_author: { name: "Someone imported from another app" },
          attachments: [
            {
              id: "f1",
              filename: "notes.pdf",
              size: 2048,
              mime: "application/pdf",
              url: "/f/n.pdf",
            },
          ],
          reactions: [
            { emoji: "👍", count: 2, me: true },
            { emoji: "🎉", count: 1, me: false },
          ],
        }
      : {};

/** The main chat's list: the thread panel's list sits outside the chat area. */
const list = (page: Page) => page.locator("[data-testid='chat-area'] .messages-container");

/** Where row `id` sits from the top of the main list's view; with no id, the
 *  row the list holds (as `anchor` finds it) and where it sits. */
const mainRow = (page: Page, id?: string): Promise<{ id: string; offset: number }> =>
  list(page).evaluate((root, wanted) => {
    const top = root.getBoundingClientRect().top;
    const padding = parseFloat(getComputedStyle(root).paddingTop);
    const rows = [...root.querySelectorAll<HTMLElement>(".virtual-content > .message")];
    const row = rows.find((r) =>
      wanted === undefined
        ? r.getBoundingClientRect().top - parseFloat(getComputedStyle(r).marginTop) - top >= padding
        : r.dataset["testid"] === wanted,
    );
    return {
      id: row?.dataset["testid"] ?? "",
      offset: (row?.getBoundingClientRect().top ?? NaN) - top,
    };
  }, id);
const logFit = (page: Page): Promise<boolean> =>
  list(page).evaluate((root) => root.classList.contains("log-fit"));
/** The main list's Log step: full, tight, or none (Cosy). */
const logState = (page: Page): Promise<"full" | "tight" | "none"> =>
  list(page).evaluate((root) =>
    root.classList.contains("log-tight")
      ? "tight"
      : root.classList.contains("log-fit")
        ? "full"
        : "none",
  );

/** Opens the threaded history at `viewport` with no stored thread panel
 *  width, scrolls up three screens and opens the thread of a row in view;
 *  returns the row the main list held before the thread opened. */
async function openThreadScrolledUp(
  page: Page,
  viewport: { width: number; height: number },
): Promise<{ id: string; offset: number }> {
  await page.addInitScript(() => localStorage.removeItem("owncord:settings:threadPanelWidth"));
  await openLongChannel(page, history(HISTORY, threaded), viewport, [
    {
      pattern: `/channels/${THREAD_ID}`,
      status: 200,
      body: { messages: [], has_more: false },
    },
  ]);
  expect(await logState(page)).toBe("full");
  await scrollUp(page, 3);
  const chip = list(page)
    .locator(".msg-thread-chip")
    .filter({ has: page.locator(":scope:visible") });
  const inView = await chip.evaluateAll((els) => {
    const root = document.querySelector(".messages-container")!.getBoundingClientRect();
    return els.findIndex((e) => {
      const r = e.getBoundingClientRect();
      return r.top > root.top + 40 && r.bottom < root.bottom - 40;
    });
  });
  expect(inView).toBeGreaterThanOrEqual(0);
  const before = await mainRow(page);
  await chip.nth(inView).click();
  await expect(page.getByTestId("thread-panel")).toBeVisible();
  for (let i = 0; i < 3; i++) await settle(page);
  return before;
}

test.describe("the Log density (Deck desktop)", () => {
  test.use({ screenLayout: "deck", chatDensity: "log" });

  test("a row's gutter: time, avatar and name share the first line; nothing overlaps", async ({
    page,
  }) => {
    await openLongChannel(page, history(HISTORY, busyLast(HISTORY)));
    await expect(page.locator("html")).toHaveClass(/chat-log/);
    expect(await logFit(page)).toBe(true);
    const row = page.locator(`[data-testid='message-${1000 + HISTORY - 1}']`);
    const parts = await row.evaluate((el) => {
      const rect = (sel: string) => {
        const r = el.querySelector(sel)!.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      return {
        line: rect(".msg-header"),
        time: rect(".msg-compact-time"),
        avatar: rect(".msg-avatar"),
        name: rect(".msg-author"),
        others: [".msg-reply-ref", ".msg-text", ".msg-reactions"].map(rect),
      };
    });
    expect(Math.abs(parts.time.top - parts.line.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(parts.name.top - parts.line.top)).toBeLessThanOrEqual(1);
    const mid = (r: { top: number; bottom: number }) => (r.top + r.bottom) / 2;
    expect(Math.abs(mid(parts.avatar) - mid(parts.line))).toBeLessThanOrEqual(1);
    expect(parts.name.right - parts.name.left).toBeGreaterThanOrEqual(24);
    expect(parts.name.bottom - parts.name.top).toBeGreaterThanOrEqual(24);
    const boxes = [parts.time, parts.avatar, parts.name, ...parts.others];
    for (const [i, a] of boxes.entries()) {
      for (const b of boxes.slice(i + 1)) {
        const overlap =
          a.left < b.right - 0.5 &&
          b.left < a.right - 0.5 &&
          a.top < b.bottom - 0.5 &&
          b.top < a.bottom - 0.5;
        expect(overlap).toBe(false);
      }
    }
  });

  test("a grouped row has no name", async ({ page }) => {
    await openLongChannel(page);
    // Rows 0-2 are one author's run: the last two are grouped under the first.
    const grouped = page.locator(".message.grouped").first();
    await expect(grouped).toBeVisible();
    await expect(grouped.locator(".msg-author")).toBeHidden();
    await expect(grouped.locator(".msg-hover-time")).toBeVisible();
  });

  test("2 000 rows scroll from the bottom to the top with no two rows overlapping", async ({
    page,
  }) => {
    await openLongChannel(page, history(2000));
    const root = list(page);
    for (let step = 0; step < 40; step++) {
      const overlaps = await root.evaluate((el) => {
        const rows = [...el.querySelectorAll<HTMLElement>(".virtual-content > *")];
        let bad = 0;
        for (let i = 1; i < rows.length; i++) {
          if (
            rows[i]!.getBoundingClientRect().top <
            rows[i - 1]!.getBoundingClientRect().bottom - 0.5
          )
            bad++;
        }
        el.scrollTop = Math.max(0, el.scrollTop - el.clientHeight * 3);
        return bad;
      });
      expect(overlaps).toBe(0);
      await settle(page);
      if (await root.evaluate((el) => el.scrollTop === 0)) break;
    }
    expect(await logFit(page)).toBe(true);
  });

  test("a thread opened while scrolled up leaves Log and closing it brings Log back, keeping the row", async ({
    page,
  }) => {
    // The owner's window, with no stored thread panel width: the panel opens
    // at its default, and the main chat keeps Log in its tight step.
    const before = await openThreadScrolledUp(page, DESKTOP);
    expect(await logState(page)).toBe("tight");
    expect(Math.abs((await mainRow(page, before.id)).offset - before.offset)).toBeLessThanOrEqual(
      4,
    );

    const open = await mainRow(page);
    await page.getByTestId("thread-close").click();
    await expect(page.getByTestId("thread-panel")).toBeHidden();
    for (let i = 0; i < 3; i++) await settle(page);
    expect(await logState(page)).toBe("full");
    expect(Math.abs((await mainRow(page, open.id)).offset - open.offset)).toBeLessThanOrEqual(4);
  });

  test("a thread panel dragged wider takes the main chat from tight Log to Cosy below 344 px and back at 360 px, keeping the row", async ({
    page,
  }) => {
    await openThreadScrolledUp(page, DESKTOP);
    expect(await logState(page)).toBe("tight");
    const handle = page.getByTestId("thread-panel-resize");
    const box = await handle.boundingBox();
    if (box === null) throw new Error("no handle");
    const y = box.y + box.height / 2;
    let x = box.x + box.width / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    /** Drags the handle 4 px at a time until the main list's width passes
     *  `until`; returns the state, the width and how far the held row moved
     *  in the step that changed the state. */
    const dragUntil = async (dx: number, until: (w: number) => boolean) => {
      let moved = 0;
      for (let step = 0; step < 200; step++) {
        const held = await mainRow(page);
        const was = await logState(page);
        x += dx;
        await page.mouse.move(x, y);
        for (let i = 0; i < 2; i++) await settle(page);
        if ((await logState(page)) !== was) {
          moved = Math.abs((await mainRow(page, held.id)).offset - held.offset);
        }
        const width = await list(page).evaluate((el) => el.clientWidth);
        if (until(width)) return { width, moved, state: await logState(page) };
      }
      throw new Error("the drag never reached the width");
    };
    const narrow = await dragUntil(-4, (w) => w < 344);
    expect(narrow.state).toBe("none");
    expect(narrow.moved).toBeLessThanOrEqual(4);
    const wide = await dragUntil(4, (w) => w >= 360);
    await page.mouse.up();
    expect(wide.state).toBe("tight");
    expect(wide.moved).toBeLessThanOrEqual(4);
  });

  test("at 1280 x 720 with a thread open, the main chat is tight Log, or Cosy under 360 px", async ({
    page,
  }, testInfo) => {
    await openThreadScrolledUp(page, { width: 1280, height: 720 });
    const width = await list(page).evaluate((el) => el.clientWidth);
    const state = await logState(page);
    testInfo.annotations.push({
      type: "main list at 1280 x 720",
      description: `${width} px, ${state}`,
    });
    expect(state).toBe(width >= 360 ? "tight" : "none");
  });

  test("targets in tight Log: the name, the hover toolbar and the reaction chips are 24 x 24 or more", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.removeItem("owncord:settings:threadPanelWidth"));
    await openLongChannel(
      page,
      history(HISTORY, (i) => ({ ...threaded(i), ...busyLast(HISTORY)(i) })),
      DESKTOP,
      [{ pattern: `/channels/${THREAD_ID}`, status: 200, body: { messages: [], has_more: false } }],
    );
    await list(page).locator(".msg-thread-chip").last().click();
    await expect(page.getByTestId("thread-panel")).toBeVisible();
    for (let i = 0; i < 3; i++) await settle(page);
    expect(await logState(page)).toBe("tight");
    const last = list(page).locator(`[data-testid='message-${1000 + HISTORY - 1}']`);
    await last.scrollIntoViewIfNeeded();
    await expect(last.locator(".msg-avatar")).toBeHidden();
    await last.locator(".msg-text").hover();
    // The controls tight Log resizes or keeps: names, the hovered row's
    // toolbar and the reaction chips.
    const targets = list(page).locator(
      ":is(.msg-author[role=button], .msg-actions-bar button, .reaction-chip)",
    );
    expect(await targets.count()).toBeGreaterThan(3);
    expect(await undersizedTargets(targets, { skipHidden: true })).toEqual([]);
    // The shared checks on the same journey.
    expect(await findUnnamedControls(list(page))).toEqual([]);
    for (const part of [".msg-compact-time", ".msg-text"]) {
      expect((await textContrast(last.locator(part))).ratio).toBeGreaterThanOrEqual(Q1.text);
    }
  });

  test("targets: the name, the hover toolbar and the reaction chips are 24 x 24 or more", async ({
    page,
  }) => {
    await openLongChannel(page, history(HISTORY, busyLast(HISTORY)));
    const row = page.locator(`[data-testid='message-${1000 + HISTORY - 2}']`);
    await row.hover();
    const controls = list(page).locator(
      ".msg-author[role=button], .msg-actions-bar button, .reaction-chip",
    );
    expect(await controls.count()).toBeGreaterThan(3);
    expect(await undersizedTargets(controls, { skipHidden: true })).toEqual([]);
  });

  test("the shared accessibility checks hold on a Log row", async ({ page }) => {
    // A short history, so Tab from the top reaches the list's rows.
    await openLongChannel(page, history(6, busyLast(6)));
    const root = list(page);
    expect(await findUnnamedControls(root)).toEqual([]);
    // Rows 3-5 are one author's run; row 3 heads it and shows the name.
    const row = page.locator("[data-testid='message-1003']");
    expect(await keyboardReachable(page, row.locator(".msg-author"))).toBe(true);
    expect((await focusIndicator(page)).problems).toEqual([]);
    for (const part of [".msg-compact-time", ".msg-author", ".msg-text"]) {
      expect((await textContrast(row.locator(part))).ratio).toBeGreaterThanOrEqual(Q1.text);
    }
  });

  test("the day and NEW labels: a NEW count, and the shared accessibility checks", async ({
    page,
  }) => {
    // Six rows yesterday evening, six this morning; the last three unread.
    const day = (back: number, hour: number, minute: number): string => {
      const at = new Date();
      at.setDate(at.getDate() - back);
      at.setHours(hour, minute, 0, 0);
      return at.toISOString();
    };
    const rows = history(12, (i) => ({
      timestamp: i < 6 ? day(1, 21, 10 + i * 9) : day(0, 9, 2 + i * 9),
    }));
    await openLongChannel(
      page,
      rows,
      DESKTOP,
      [],
      [{ ...MOCK_CHANNELS[0], unread_count: 3 }, ...MOCK_CHANNELS.slice(1)],
    );
    const root = list(page);
    const days = root.locator(".msg-day-divider .log-day");
    await expect(days).toHaveText([/^Yesterday · \w/, /^Today · \w/]);
    await expect(days.first()).toBeVisible();
    await expect(root.locator(".msg-day-divider .date").first()).toBeHidden();
    const fresh = root.getByTestId("new-messages-divider");
    await expect(fresh.locator(".log-new-count")).toHaveText("· 3");
    await expect(fresh.locator(".log-new-count")).toBeVisible();
    await expect(fresh.locator(".log-new-hint")).toBeVisible();
    // Each label is exactly the 32 px the row estimate gives it.
    for (const label of [root.locator(".msg-day-divider").last(), fresh]) {
      expect(await label.evaluate((el) => (el as HTMLElement).offsetHeight)).toBe(32);
    }

    expect(await findUnnamedControls(root)).toEqual([]);
    // The labels hold no control: Tab passes them to the first row after NEW.
    const after = page.locator("[data-testid='message-1009'] .msg-author");
    expect(await keyboardReachable(page, after)).toBe(true);
    expect((await focusIndicator(page)).problems).toEqual([]);
    for (const part of [
      root.locator(".log-day-rel").first(),
      days.first(),
      fresh.locator(".label"),
      fresh.locator(".log-new-count"),
      fresh.locator(".log-new-hint"),
    ]) {
      expect((await textContrast(part)).ratio).toBeGreaterThanOrEqual(Q1.text);
    }
  });
});

/** Row 156 heads a run of one author (rows 156-158), so it shows the name. */
const RUN_HEAD = 1156;

/** A run's first row: its time and its name, left to right. */
async function timeAndName(page: Page): Promise<{ time: number; name: number }> {
  return list(page)
    .locator(`[data-testid='message-${RUN_HEAD}']`)
    .evaluate((row) => ({
      time: row.querySelector(".msg-compact-time")!.getBoundingClientRect().right,
      name: row.querySelector(".msg-author")!.getBoundingClientRect().left,
    }));
}

test.describe("Log as the Deck desktop default", () => {
  // No density seeded, even in a forced-Log run: the default decides.
  test.use({ screenLayout: "deck", chatDensity: "" });

  test("fresh load: html.chat-log is set and the time sits left of the name", async ({ page }) => {
    await openLongChannel(page);
    await expect(page.locator("html")).toHaveClass(/chat-log/);
    await expect(page.locator("html")).not.toHaveClass(/compact-mode/);
    expect(await logFit(page)).toBe(true);
    const { time, name } = await timeAndName(page);
    expect(time).toBeGreaterThan(0);
    expect(time).toBeLessThanOrEqual(name);
    expect(await page.evaluate(() => localStorage.getItem("owncord:settings:chatDensity"))).toBe(
      null,
    );
  });

  test("an existing Compact user keeps Compact", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("owncord:settings:compactMode", "true"));
    await openLongChannel(page);
    await expect(page.locator("html")).toHaveClass(/compact-mode/);
    await expect(page.locator("html")).not.toHaveClass(/chat-log/);
  });

  test("Log picked in Settings after Cosy, keeping the row being read", async ({ page }) => {
    await openLongChannel(page);
    await pickDensity(page, "cosy");
    await expect(page.locator("html")).not.toHaveClass(/chat-log/);
    await scrollUp(page, 3);
    const before = await anchor(page);
    await pickDensity(page, "log");
    await expect(page.locator("html")).toHaveClass(/chat-log/);
    expect(Math.abs((await offsetOf(page, before.id)) - before.offset)).toBeLessThanOrEqual(4);
    expect(await page.evaluate(() => localStorage.getItem("owncord:settings:chatDensity"))).toBe(
      JSON.stringify("log"),
    );
  });

  test("the settings search finds the Chat density row for Compact mode; the row passes the shared checks", async ({
    page,
  }) => {
    await openLongChannel(page);
    await openSettings(page);
    await page.getByTestId("settings-search").fill("compact mode");
    await switchSettingsTab(page, "Appearance");
    const group = page.getByTestId("appearance-chat-density");
    const row = page.locator(".setting-row", { has: group });
    await expect(row.locator("mark.settings-search-hit")).toHaveText(/compact mode/i);
    await page.getByTestId("settings-search").fill("");
    await expect(group.locator("[aria-checked='true']")).toHaveText("Log");
    expect(await undersizedTargets(group.locator("[role=radio]"), { skipHidden: true })).toEqual(
      [],
    );
    expect(await findUnnamedControls(row)).toEqual([]);
    expect(await keyboardReachable(page, group.locator("[aria-checked='true']"))).toBe(true);
    expect((await focusIndicator(page)).problems).toEqual([]);
    for (const part of [row.locator(".setting-label"), row.locator(".setting-desc")]) {
      expect((await textContrast(part)).ratio).toBeGreaterThanOrEqual(Q1.text);
    }
  });
});

test.describe("Deck Cosy", () => {
  test.use({ screenLayout: "deck", chatDensity: "cosy" });

  test('with chatDensity: "cosy" seeded, a message shows .msg-time', async ({ page }) => {
    await openLongChannel(page);
    await expect(page.locator("html")).not.toHaveClass(/chat-log/);
    const row = list(page).locator(`[data-testid='message-${RUN_HEAD}']`);
    await expect(row.locator(".msg-time")).toBeVisible();
  });
});

test.describe("a new install", () => {
  test.use({ screenLayout: "fresh" });

  test("starts in Command Deck with the chat in Log", async ({ page }) => {
    await openLongChannel(page);
    await expect(page.locator("html")).toHaveClass(/layout-deck/);
    await expect(page.locator("html")).toHaveClass(/chat-log/);
    expect(await logFit(page)).toBe(true);
  });
});

/** The main chat's composer, its box and the Deck footer. */
const composer = (page: Page) => page.locator("[data-testid='chat-area'] .message-input-wrap");
const DECK_CHUNK = /\/composerDeck(\.ts|-[\w-]+\.js)(\?|$)/;

/** The list's bottom, the box's top and bottom and the composer's bottom, in px. */
const edges = (page: Page) =>
  composer(page).evaluate((wrap) => {
    const box = wrap.querySelector(".message-input-box")!.getBoundingClientRect();
    return {
      list: document.querySelector(".messages-container")!.getBoundingClientRect().bottom,
      boxTop: box.top,
      boxBottom: box.bottom,
      wrap: wrap.getBoundingClientRect().bottom,
    };
  });

test.describe("the message box (Deck desktop)", () => {
  test.use({ screenLayout: "deck", chatDensity: "log" });

  test("the tag and the key footer arrive without moving the list or the box", async ({ page }) => {
    // Hold the Deck parts' chunk until the page is drawn without them.
    let release = (): void => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route(DECK_CHUNK, async (route) => {
      await held;
      await route.continue();
    });
    await openLongChannel(page);
    await expect(composer(page).locator(".composer-tag, .composer-keys")).toHaveCount(0);
    const before = await edges(page);

    release();
    const keys = composer(page).locator(".composer-keys");
    await expect(keys).toBeVisible();
    await expect(composer(page).getByTestId("composer-tag")).toHaveText("#general");
    for (let i = 0; i < 3; i++) await settle(page);
    const after = await edges(page);
    for (const edge of ["list", "boxTop", "boxBottom", "wrap"] as const) {
      expect(Math.abs(after[edge] - before[edge])).toBeLessThan(1);
    }
    // The footer fills the 20 px under the box: the bottom gap is unchanged.
    const footer = await keys.boundingBox();
    expect(footer?.height).toBe(20);
    expect(Math.abs((footer?.y ?? 0) + 20 - after.wrap)).toBeLessThan(1);
    expect(footer!.y).toBeGreaterThanOrEqual(after.boxBottom - 0.5);
    await expect(keys).toContainText("send");
    await expect(composer(page).locator("[data-testid='char-counter']")).toHaveCount(1);
    await expect(
      composer(page).locator(".message-input-box [data-testid='char-counter']"),
    ).toHaveCount(1);
  });

  test("the preload failing adds nothing and shows no toast", async ({ page }) => {
    const failed = page.waitForRequest(DECK_CHUNK);
    await page.route(DECK_CHUNK, (route) => route.abort());
    await openLongChannel(page);
    await failed;
    for (let i = 0; i < 3; i++) await settle(page);
    await expect(composer(page).locator(".composer-tag, .composer-keys")).toHaveCount(0);
    await expect(composer(page).getByTestId("send-btn")).not.toHaveClass(/btn-primary/);
    await expect(page.getByTestId("toast")).toHaveCount(0);
  });

  test("a window under 561 px tall keeps today's box with no footer", async ({ page }) => {
    await openLongChannel(page, history(), { width: 940, height: 500 });
    await expect(composer(page).getByTestId("composer-tag")).toBeVisible();
    await expect(composer(page).locator(".composer-keys")).toBeAttached();
    await expect(composer(page).locator(".composer-keys")).toBeHidden();
    expect(await composer(page).evaluate((el) => getComputedStyle(el).paddingBottom)).toBe("20px");
  });

  test("targets: the composer's controls are 24 x 24 or more; the shared checks hold", async ({
    page,
  }) => {
    await openLongChannel(page);
    const root = composer(page);
    await expect(root.locator(".composer-keys")).toBeVisible();
    const controls = root.locator("button, textarea");
    expect(await controls.count()).toBeGreaterThan(3);
    expect(await undersizedTargets(controls, { skipHidden: true })).toEqual([]);
    expect(await findUnnamedControls(root)).toEqual([]);
    for (const part of [
      root.getByTestId("composer-tag"),
      root.locator(".composer-keys > span").first(),
    ]) {
      expect((await textContrast(part)).ratio).toBeGreaterThanOrEqual(Q1.text);
    }
  });
});
