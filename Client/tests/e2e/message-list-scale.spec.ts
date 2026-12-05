import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";
import {
  buildTauriMockScript,
  grantExternalConsent,
  emitWsMessage,
  navigateToMainPage,
  waitForWsReady,
  MOCK_PINNED_MESSAGES,
  MOCK_READY_PAYLOAD,
  ROUTE_HEALTH,
  ROUTE_LOGIN,
} from "./helpers";

// Chat scroll-up guard (chat-scroll-perf PRs c, e, f and g). A channel of 600 messages is
// served in 50-row pages, newest first, exactly as the server does; the spec
// scrolls to the top with the mouse wheel and counts what the list did, not how
// long it took: every history page must land without the window being rebuilt,
// so no row is torn down and no image is loaded again. Counters, not
// milliseconds, so a slow CI machine cannot flip it. The long-task figure is a
// soft report (an annotation), never an assertion. Trace and video are off:
// Playwright's DOM snapshotter walks the whole page on every action.
test.use({ trace: "off", video: "off" });

const TOTAL = 600;
/** A direct GIF link in every 12th message (distinct URL per row). */
const GIF_EVERY = 12;
/** The smallest valid GIF (1x1), served for every external image. */
const GIF_BYTES = [
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00,
  0xff, 0xff, 0xff, 0x21, 0xf9, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b,
];

function gifUrl(id: number): string {
  return `https://img.example.com/clip-${id}.gif`;
}

function gifImages(): Record<string, number[]> {
  const images: Record<string, number[]> = {};
  for (let id = GIF_EVERY; id <= TOTAL; id += GIF_EVERY) images[`url:${gifUrl(id)}`] = GIF_BYTES;
  return images;
}

/** Serves `/channels/1/messages` as 50-row pages from a generated history, by
 *  intercepting the three-step plugin:http exchange for that path only. */
function pagedHistory(): void {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const total: number = (window as any).__historyTotal ?? 600;
  const page = 50;
  const gifEvery = 12;
  const internals = (window as any).__TAURI_INTERNALS__;
  const orig = internals.invoke;
  const scale = {
    pages: 0,
    rebuilds: 0,
    rows: 0,
    imageLoads: 0,
    imageLoadShifts: 0,
    phase: "first",
    firstLoads: 0,
    firstMountShifts: 0,
    revisitLoads: 0,
    revisitMountShifts: 0,
    slides: 0,
    overBudgetSlides: 0,
    maxExtraReads: 0,
    reloads: 0,
  };
  (window as any).__scale = scale;
  // `offsetHeight` reads made while the list slides (chat-scroll-perf PR f).
  // The ResizeObserver pass re-measures the whole window, by design, in the
  // observer callback (or, when it may build rows, in a frame it schedules
  // from there), so reads inside either are not counted.
  let heightReads = 0;
  let skipReads = false;
  let inObserver = false;
  const heightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get() {
      if (!skipReads && !inObserver) heightReads++;
      return heightDesc.get!.call(this);
    },
  });
  const ResizeObserverOrig = window.ResizeObserver;
  window.ResizeObserver = class extends ResizeObserverOrig {
    constructor(cb: ResizeObserverCallback) {
      super((entries, observer) => {
        inObserver = true;
        try {
          cb(entries, observer);
        } finally {
          inObserver = false;
        }
      });
    }
  };
  const rafOrig = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb: FrameRequestCallback): number => {
    const fromObserver = inObserver;
    return rafOrig((t) => {
      skipReads = fromObserver;
      try {
        cb(t);
      } finally {
        skipReads = false;
      }
    });
  };
  const mine: Record<number, Uint8Array | { status: number; headers: string[][]; url: string }> =
    {};
  const pendingUrl: Record<number, string> = {};
  let nextRid = 5_000_000;

  const message = (id: number): unknown => ({
    id,
    channel_id: 1,
    user: { id: 1 + (id % 3), username: `user${id % 3}`, avatar: "" },
    content:
      id % gifEvery === 0
        ? `look https://img.example.com/clip-${id}.gif`
        : `message ${id} ${"lorem ipsum ".repeat(1 + (id % 5))}`,
    // Ten minutes apart: a day divider about every 144 rows, no grouping.
    timestamp: new Date(Date.UTC(2026, 2, 1, 0, id * 10)).toISOString(),
    edited_at: null,
    attachments: [],
    reactions: [],
    reply_to: null,
    pinned: false,
    deleted: false,
  });

  /** The server's reply for a history request: a newest-first `before` or
   *  newest page, an oldest-first `after` page, or an around-window. */
  const history = (url: string, params: URLSearchParams): unknown => {
    // Read per request: a test grows it for messages posted while away.
    const total: number = (window as any).__historyTotal;
    const limit = Number(params.get("limit") ?? page);
    const range = (lo: number, hi: number): unknown[] => {
      const rows = [];
      for (let id = lo; id <= hi; id++) rows.push(message(id));
      return rows;
    };
    const around = /\/around\/(\d+)/.exec(url);
    if (around !== null) {
      const centre = Number(around[1]);
      const lo = Math.max(1, centre - Math.floor(limit / 2));
      const hi = Math.min(total, centre + (limit - Math.floor(limit / 2) - 1));
      return { messages: range(lo, hi), has_more_before: lo > 1, has_more_after: hi < total };
    }
    if (params.has("after")) {
      const hi = Math.min(total, Number(params.get("after")) + limit);
      return { messages: range(Number(params.get("after")) + 1, hi), has_more: hi < total };
    }
    const newest = Math.min(Number(params.get("before") ?? total + 1) - 1, total);
    const oldest = Math.max(1, newest - limit + 1);
    return { messages: range(oldest, newest).toReversed(), has_more: oldest > 1 };
  };

  internals.invoke = async (cmd: string, args: any) => {
    if (cmd === "plugin:http|fetch") {
      const url: string = args?.clientConfig?.url ?? args?.url ?? "";
      if (
        /\/channels\/1\/messages(\?|$|\/around\/)/.test(url) &&
        (args?.clientConfig?.method ?? "GET") === "GET"
      ) {
        const rid = nextRid++;
        pendingUrl[rid] = url;
        return rid;
      }
    }
    if (cmd === "plugin:http|fetch_send" && pendingUrl[args?.rid] !== undefined) {
      const url = pendingUrl[args.rid]!;
      delete pendingUrl[args.rid];
      const params = new URL(url, "http://x").searchParams;
      // A reload (the newest page, an `after` page or an around-window) can be
      // held until the test releases it; older pages are never held.
      if (!params.has("before")) {
        await (window as any).__tailGate;
        scale.reloads++;
      }
      const reply = history(url, params);
      if (params.has("before") && Number(params.get("before")) <= total) scale.pages++;
      const body = new TextEncoder().encode(JSON.stringify(reply));
      const responseRid = nextRid++;
      mine[responseRid] = body;
      return {
        status: 200,
        statusText: "OK",
        url,
        headers: [["content-type", "application/json"]],
        rid: responseRid,
      };
    }
    if (cmd === "plugin:http|fetch_read_body" && mine[args?.rid] !== undefined) {
      const body = mine[args.rid] as Uint8Array;
      delete mine[args.rid];
      return [...body, 0];
    }
    return orig(cmd, args);
  };

  // An image's box must already be its final size when the pixels arrive
  // (chat-scroll-perf PR e). Two measures: the wrapper's height just before
  // `load` fires against a frame after it (the sniffed box is in place), and
  // the height when the wrapper was first mounted against a frame after
  // `load`, which a revisit (box cached from the first sighting) must keep.
  // `load` does not bubble, so listen in capture, which runs before the app's
  // own handler for that image.
  const mountedHeight = new WeakMap<Element, number>();
  new MutationObserver((records) => {
    for (const r of records) {
      for (const node of r.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        const wraps = node.classList.contains("msg-image")
          ? [node]
          : [...node.querySelectorAll(".msg-image")];
        for (const wrap of wraps) {
          if (!mountedHeight.has(wrap))
            mountedHeight.set(wrap, wrap.getBoundingClientRect().height);
        }
      }
    }
  }).observe(document, { childList: true, subtree: true });
  document.addEventListener(
    "load",
    (event) => {
      const img = event.target;
      const wrap = img instanceof HTMLImageElement ? img.closest(".msg-image") : null;
      if (wrap === null) return;
      const before = wrap.getBoundingClientRect().height;
      const mounted = mountedHeight.get(wrap) ?? before;
      const revisit = scale.phase === "revisit";
      scale.imageLoads++;
      if (revisit) scale.revisitLoads++;
      else scale.firstLoads++;
      requestAnimationFrame(() => {
        if (!wrap.isConnected) return;
        const after = wrap.getBoundingClientRect().height;
        if (Math.abs(after - before) > 0.5) scale.imageLoadShifts++;
        if (Math.abs(after - mounted) > 0.5) {
          if (revisit) scale.revisitMountShifts++;
          else scale.firstMountShifts++;
        }
      });
    },
    true,
  );

  // A rebuild replaces (nearly) every rendered row at once; a slide only the
  // few that left or entered.
  new MutationObserver((records) => {
    const reads = heightReads;
    heightReads = 0;
    const rows = records.filter(
      (r) =>
        (r.target as HTMLElement).classList !== undefined &&
        (r.target as HTMLElement).classList.contains("virtual-content"),
    );
    if (rows.length === 0) return;
    // One batch is one task: the rows it removed, against the window's size
    // before it. (A rebuild may remove them one by one.)
    const container = rows[0]!.target as HTMLElement;
    let removed = 0;
    let added = 0;
    for (const r of rows) {
      removed += r.removedNodes.length;
      added += r.addedNodes.length;
    }
    const size = container.children.length + removed - added;
    if (removed >= 10 && removed >= size * 0.8) scale.rebuilds++;
    else if (added > 0) {
      // A slide: only the rows that entered or left may be measured (+2 slack).
      scale.slides++;
      scale.maxExtraReads = Math.max(scale.maxExtraReads, reads - added - removed);
      if (reads - added - removed > 2) scale.overBudgetSlides++;
    }
  }).observe(document, { childList: true, subtree: true });
  /* eslint-enable @typescript-eslint/no-explicit-any */
}

async function seedSession(page: Page, total = TOTAL): Promise<void> {
  await grantExternalConsent(page);
  await page.addInitScript((n) => {
    (window as unknown as { __historyTotal: number }).__historyTotal = n;
  }, total);
  await page.addInitScript(
    buildTauriMockScript({
      wrappers: [pagedHistory],
      httpRoutes: [
        ROUTE_HEALTH,
        ROUTE_LOGIN,
        { pattern: "/pins", status: 200, body: MOCK_PINNED_MESSAGES },
      ],
      simulateWsFlow: true,
      externalContent: { image: gifImages() },
    }),
  );
  await page.addInitScript(() => {
    const tasks: LongTask[] = [];
    (window as unknown as { __longTasks: LongTask[] }).__longTasks = tasks;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        tasks.push({ start: entry.startTime, duration: entry.duration });
      }
    }).observe({ type: "longtask", buffered: true });
  });
}

interface LongTask {
  readonly start: number;
  readonly duration: number;
}

/** Long tasks that started after `since` (page time, ms). */
function longTasksSince(page: Page, since: number): Promise<LongTask[]> {
  return page.evaluate(
    (from) =>
      (window as unknown as { __longTasks: LongTask[] }).__longTasks.filter((t) => t.start >= from),
    since,
  );
}

interface Scale {
  readonly pages: number;
  readonly rebuilds: number;
  readonly imageLoads: number;
  readonly imageLoadShifts: number;
  readonly firstLoads: number;
  readonly firstMountShifts: number;
  readonly revisitLoads: number;
  readonly revisitMountShifts: number;
  readonly slides: number;
  readonly overBudgetSlides: number;
  readonly maxExtraReads: number;
  readonly reloads: number;
}

function scale(page: Page): Promise<Scale> {
  return page.evaluate(() => (window as unknown as { __scale: Scale }).__scale);
}

test.describe("Message list scrolling up through 600 messages", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(90_000);
    await seedSession(page);
    await page.goto("/");
    await navigateToMainPage(page);
    await waitForWsReady(page);
    await expect(page.locator("[data-testid='message-600']")).toBeVisible();
  });

  test("history pages land without rebuilding the window or loading an image again", async ({
    page,
  }) => {
    const region = page.locator(".messages-container");
    const box = (await region.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

    // Counted from here: the first paint is allowed to build the window.
    const first = await scale(page);
    const brokerBefore = await page.evaluate(
      () =>
        (window as unknown as { __invokeLog: Array<{ cmd: string }> }).__invokeLog.filter(
          (c) => c.cmd === "external_image",
        ).length,
    );

    // Scroll up until at least 5 history pages have landed (the store keeps
    // 500 rows, so the window slides as they do), or give up.
    let maxRows = 0;
    const sampleRows = async (): Promise<void> => {
      const n = await page.locator(".virtual-content").evaluate((el) => el.children.length);
      maxRows = Math.max(maxRows, n);
    };
    for (let tick = 0; tick < 400; tick++) {
      await page.mouse.wheel(0, -700);
      await page.waitForTimeout(25);
      await sampleRows();
      if ((await scale(page)).pages - first.pages >= 5) break;
    }
    // Let the last page and its slide settle.
    await page.waitForTimeout(500);

    const done = await scale(page);
    const pages = done.pages - first.pages;
    const rebuilds = done.rebuilds - first.rebuilds;
    const brokerCalls = await page.evaluate(() =>
      (
        window as unknown as { __invokeLog: Array<{ cmd: string; args: { url?: string } }> }
      ).__invokeLog
        .filter((c) => c.cmd === "external_image")
        .map((c) => c.args.url),
    );
    const longTasks = (await longTasksSince(page, 0)).map((t) => t.duration);
    test.info().annotations.push({
      type: "message-list-scale",
      description: `pages=${pages} rebuilds=${rebuilds} slides=${done.slides} overBudgetSlides=${done.overBudgetSlides} maxExtraHeightReads=${done.maxExtraReads} brokerImageCalls=${brokerCalls.length - brokerBefore} imageLoads=${done.imageLoads} imageLoadShifts=${done.imageLoadShifts} firstSightingMountShifts=${done.firstMountShifts}/${done.firstLoads} maxRowsInWindow=${maxRows} longTasksOver50ms=${longTasks.filter((d) => d > 50).length} (soft report)`,
    });

    expect(pages, "history pages that landed").toBeGreaterThanOrEqual(5);
    expect(rebuilds, "full window rebuilds while pages landed").toBe(0);
    // Overscan is a viewport of distance each side, not 20 rows (chat-scroll-perf
    // PR g): measured 30 rows in this 1280x720 channel, 51 with the row count.
    expect(maxRows, "most rows ever rendered in the window").toBeLessThanOrEqual(36);
    // A scroll slide measures the rows that entered and nothing else
    // (chat-scroll-perf PR f): offsetHeight reads <= rows entered + rows departed + 2. A
    // history page landing is the one other slide, and it re-records the whole
    // window once (by design), so at most one over-budget slide per page.
    expect(done.slides, "window slides").toBeGreaterThan(done.pages);
    expect(
      done.overBudgetSlides - first.overBudgetSlides,
      "slides that read offsetHeight beyond rows entered + departed + 2, other than page landings",
    ).toBeLessThanOrEqual(pages);

    // Each distinct GIF is fetched through the broker at most once: a rebuilt
    // window would ask for the ones it had already drawn again.
    expect(brokerCalls.length, "broker image calls").toBeLessThanOrEqual(new Set(brokerCalls).size);
    // Every image box is reserved from its header before the pixels arrive, so
    // no load changes its row's height (chat-scroll-perf PR e). A first
    // sighting still moves from the 200px guess to the sniffed box when the
    // broker answers (reported above, not asserted).
    expect(done.imageLoads, "images that loaded").toBeGreaterThan(0);
    expect(done.imageLoadShifts, "image loads that changed their box's height").toBe(0);

    // Back down to the newest rows: every image box is remounted from the
    // cached size, so from mount to after load it must not move at all.
    await page.evaluate(() => {
      (window as unknown as { __scale: { phase: string } }).__scale.phase = "revisit";
    });
    for (let tick = 0; tick < 400; tick++) {
      await page.mouse.wheel(0, 900);
      await page.waitForTimeout(25);
      if ((await scale(page)).revisitLoads >= 3) break;
    }
    await page.waitForTimeout(500);
    const revisited = await scale(page);
    expect(revisited.revisitLoads, "images remounted on the way back").toBeGreaterThan(0);
    expect(
      revisited.revisitMountShifts,
      "remounted images whose box moved between mount and load",
    ).toBe(0);
  });
});

// Phase Q4 scroll budget: from the newest row of a 1,000-message channel to the
// oldest, twenty history pages, with no main-thread task over 50 ms. Only tasks
// that start after the first paint count; startup has its own budget.
const LONG_TOTAL = 1000;
const LONG_TASK_BAR_MS = 50;

test.describe("Message list scrolling up through 1,000 messages", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(120_000);
    await seedSession(page, LONG_TOTAL);
    await page.goto("/");
    await navigateToMainPage(page);
    await waitForWsReady(page);
    await expect(page.locator(`[data-testid='message-${LONG_TOTAL}']`)).toBeVisible();
  });

  test("reaching the oldest row runs no task over 50 ms", async ({ page }) => {
    const region = page.locator(".messages-container");
    const box = (await region.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const since = await page.evaluate(() => performance.now());
    const oldest = page.locator("[data-testid='message-1']");
    for (let tick = 0; tick < 800 && !(await oldest.isVisible()); tick++) {
      await page.mouse.wheel(0, -700);
      await page.waitForTimeout(25);
    }
    await expect(oldest).toBeVisible();
    await page.waitForTimeout(500);

    const tasks = await longTasksSince(page, since);
    const { pages } = await scale(page);
    const over = tasks
      .filter((t) => t.duration > LONG_TASK_BAR_MS)
      .map((t) => Math.round(t.duration));
    test.info().annotations.push({
      type: "message-list-scroll",
      description: `pages=${pages} longTasks=${tasks.length} longest=${Math.round(Math.max(0, ...tasks.map((t) => t.duration)))}ms over${LONG_TASK_BAR_MS}ms=[${over.join(",")}]`,
    });
    expect(pages, "history pages that landed").toBeGreaterThanOrEqual(LONG_TOTAL / 50 - 1);
    expect(over, `tasks over ${LONG_TASK_BAR_MS} ms while scrolling`).toEqual([]);
  });
});

// A channel reloading under a reader far back in its history: a reconnect's
// full resync refetches the window, and the reader may keep scrolling up while
// that refetch is in flight. Neither may move the row they are reading.
interface ReaderPosition {
  readonly id: number;
  readonly offset: number;
}

/** The topmost message row in view and its top edge against the list's. */
function readerPosition(page: Page): Promise<ReaderPosition | null> {
  return page.evaluate(() => {
    const root = document.querySelector(".messages-container");
    if (root === null) return null;
    const top = root.getBoundingClientRect().top;
    for (const row of root.querySelectorAll<HTMLElement>("[data-testid^='message-']")) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > top + 1) {
        return { id: Number(row.dataset["testid"]!.slice(8)), offset: Math.round(rect.top - top) };
      }
    }
    return null;
  });
}

/** Wheel up until a row at or below `id` is the topmost in view. */
async function scrollUpTo(page: Page, id: number): Promise<void> {
  for (let tick = 0; tick < 800; tick++) {
    const at = await readerPosition(page);
    if (at !== null && at.id <= id) return;
    await page.mouse.wheel(0, -700);
    await page.waitForTimeout(25);
  }
  throw new Error(`never scrolled up to message ${id}`);
}

/** Wait until the reader's position holds still for a while. */
async function settledPosition(page: Page): Promise<ReaderPosition> {
  let last = await readerPosition(page);
  let still = 0;
  for (let tick = 0; tick < 100 && still < 8; tick++) {
    await page.waitForTimeout(50);
    const now = await readerPosition(page);
    still =
      now !== null && last !== null && now.id === last.id && now.offset === last.offset
        ? still + 1
        : 0;
    last = now;
  }
  return last!;
}

function holdReloads(page: Page): Promise<void> {
  return page.evaluate(() => {
    const w = window as unknown as { __tailGate: Promise<void>; __releaseTail: () => void };
    w.__tailGate = new Promise((resolve) => {
      w.__releaseTail = resolve;
    });
  });
}

function releaseReloads(page: Page): Promise<void> {
  return page.evaluate(() => {
    (window as unknown as { __releaseTail: () => void }).__releaseTail();
  });
}

/** Messages posted while the socket was down, served once it is back. */
function growHistory(page: Page, by: number): Promise<void> {
  return page.evaluate((n) => {
    (window as unknown as { __historyTotal: number }).__historyTotal += n;
  }, by);
}

interface ReloadCase {
  readonly name: string;
  /** The row the reader scrolls up to before the reconnect. */
  readonly from: number;
  /** Where they scroll on to while the reload is held, if anywhere. */
  readonly during: number | null;
  /** Messages posted while the socket was down (or the channel was left). */
  readonly posted: number;
  /** Reloaded by leaving the channel and coming back, not by a reconnect. */
  readonly revisit?: boolean;
  /** The reload cannot reach the reader's rows: Jump to Present gets the rest. */
  readonly gap?: boolean;
}

const RELOAD_CASES: readonly ReloadCase[] = [
  { name: "inside the loaded window", from: 700, during: null, posted: 0 },
  { name: "past the row cap", from: 300, during: null, posted: 0 },
  { name: "with messages posted while away", from: 700, during: null, posted: 120 },
  { name: "past the cap with messages posted while away", from: 300, during: null, posted: 120 },
  { name: "scrolling up while it loads", from: 800, during: 600, posted: 0 },
  { name: "scrolling past the cap while it loads", from: 800, during: 300, posted: 120 },
  { name: "scrolling further back while it loads", from: 300, during: 150, posted: 120 },
  {
    name: "more posted while away than one reload reads",
    from: 700,
    during: null,
    posted: 600,
    gap: true,
  },
  { name: "after a revisit", from: 600, during: null, posted: 0, revisit: true },
  {
    name: "after a revisit with messages posted while away",
    from: 600,
    during: null,
    posted: 300,
    revisit: true,
  },
];

test.describe("Message list reloading while the reader is far back", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(120_000);
    await seedSession(page, LONG_TOTAL);
    await page.goto("/");
    await navigateToMainPage(page);
    await waitForWsReady(page);
    await expect(page.locator(`[data-testid='message-${LONG_TOTAL}']`)).toBeVisible();
    const box = (await page.locator(".messages-container").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  });

  for (const c of RELOAD_CASES) {
    test(`a reload keeps the reader's row: ${c.name}`, async ({ page }) => {
      await scrollUpTo(page, c.from);
      await settledPosition(page);
      const reloadsBefore = (await scale(page)).reloads;
      await holdReloads(page);
      await growHistory(page, c.posted);
      if (c.revisit === true) {
        await page.locator(".channel-item").filter({ hasText: "random" }).click();
        await page.locator(".channel-item").filter({ hasText: "general" }).click();
      } else {
        await emitWsMessage(page, MOCK_READY_PAYLOAD);
      }
      if (c.during !== null) await scrollUpTo(page, c.during);
      const before = await settledPosition(page);
      await releaseReloads(page);
      await expect.poll(async () => (await scale(page)).reloads).toBeGreaterThan(reloadsBefore);
      await page.waitForTimeout(300);
      const after = await settledPosition(page);
      expect(after.id, "row at the top of the list").toBe(before.id);
      expect(Math.abs(after.offset - before.offset), "its move in px").toBeLessThanOrEqual(2);
      if (c.gap === true) {
        await page.getByTestId("jump-to-present").click();
        await expect(
          page.locator(`[data-testid='message-${LONG_TOTAL + c.posted}']`),
        ).toBeVisible();
      }
    });
  }
});
