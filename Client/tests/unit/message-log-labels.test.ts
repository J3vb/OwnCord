/**
 * The Log density's labels (logLabels.ts): a day label and a NEW count created
 * beside today's divider text whenever the running layout is Command Deck, and
 * shown by CSS only on a list drawn in Log. Classic creates none of them (nor
 * loads their chunk), and Deck in Cosy, Compact or on a phone shows none.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setRunningScreenLayout } from "@lib/prefs/screenLayout";
import { applyChatDensityClasses } from "@lib/prefs/chatDensity";
import { saveDateFormat } from "@lib/text/timeFormat";
import {
  renderDayDivider,
  renderNewDivider,
} from "../../src/features/messaging/message-list/renderers";
import {
  logLabelsLoad,
  preloadLogLabels,
  relabelDayDivider,
} from "../../src/features/messaging/message-list/logLabelsLoad";
import { sheetRules } from "../helpers/deckSheet";
import { useClassic, useDeckDesktop } from "../helpers/layoutMatrix";
import { usePhone } from "../helpers/phoneMedia";

const html = document.documentElement;
const LABEL = /\.log-(label|day|new)/;
const LOG_LIST = "html.layout-deck.chat-log .messages-container.log-fit ";

/** Noon on Sat 28 Nov 2026, local time. */
const NOW = new Date(2026, 10, 28, 12, 0);
const at = (y: number, m: number, d: number): string => new Date(y, m, d, 9, 30).toISOString();

/** Every rule of the Deck fragments that names a label part. */
const labelRules = () =>
  ["app/deck-shared.css", "app/deck-chat.css"].flatMap((file) =>
    sheetRules(file).filter((r) => r.selectors.some((s) => LABEL.test(s))),
  );
const HIDE = "html.layout-deck .log-label";

/** A day or NEW divider as drawn, once the labels' load (if any) has run:
 *  a divider gets its Log label a microtask after it is created. */
async function day(iso: string): Promise<HTMLDivElement> {
  const divider = renderDayDivider(iso);
  await logLabelsLoad;
  return divider;
}
async function fresh(openedUnread: number): Promise<HTMLDivElement> {
  const divider = renderNewDivider(openedUnread);
  await logLabelsLoad;
  return divider;
}

/** The show rules (every label rule but the hide rule) that match `el`. */
const showing = (el: Element): string[] =>
  labelRules()
    .flatMap((r) => r.selectors)
    .filter((s) => s !== HIDE && el.matches(s));

/** A day and a NEW label part, created now and placed in a list root (with
 *  `log-fit` unless `fit` is false) on the page. */
async function mountedLabels(fit = true): Promise<Element[]> {
  const root = document.createElement("div");
  root.className = fit ? "messages-container log-fit" : "messages-container";
  root.append(await day(at(2026, 10, 28)), await fresh(3));
  document.body.replaceChildren(root);
  return [...root.querySelectorAll(".log-label")];
}

/** Sets the running layout; in Deck the labels' chunk is loaded first, as the
 *  chat area's density watch does. */
async function useLayout(layout: "classic" | "deck"): Promise<void> {
  setRunningScreenLayout(layout);
  if (layout === "deck") {
    useDeckDesktop();
    await preloadLogLabels();
  } else useClassic();
}

afterEach(() => {
  vi.useRealTimers();
  setRunningScreenLayout("classic");
  html.classList.remove("layout-deck", "chat-log", "compact-mode");
  saveDateFormat("auto");
  localStorage.clear();
  document.body.replaceChildren();
});

// First in the file: the loader's module state is fresh here, so this case
// sees the labels before and after their chunk loads.
describe("the labels' chunk", () => {
  it("loads only in Command Deck, once; a divider drawn during the load gets its label", async () => {
    setRunningScreenLayout("classic");
    expect(preloadLogLabels()).toBeNull();
    // Classic draws and relabels its divider with no load at all.
    const classic = renderDayDivider(at(2026, 10, 28));
    classic.querySelector(".date")!.textContent = "";
    relabelDayDivider(classic, at(2026, 10, 28));
    expect(classic.querySelector(".date")!.textContent).not.toBe("");
    expect(logLabelsLoad).toBeNull();
    setRunningScreenLayout("deck");
    // A Deck divider drawn before the load started has no label until a relabel.
    const before = renderDayDivider(at(2026, 10, 28));
    const load = preloadLogLabels();
    expect(load).not.toBeNull();
    expect(preloadLogLabels()).toBe(load);
    // A divider drawn while the load is under way gets its label when it ends.
    const early = renderDayDivider(at(2026, 10, 28));
    expect(early.querySelector(".log-label")).toBeNull();
    expect(await load).not.toBeNull();
    expect(early.querySelectorAll(".log-label")).toHaveLength(1);
    expect(classic.querySelector(".log-label")).toBeNull();
    expect(before.querySelector(".log-label")).toBeNull();
    relabelDayDivider(before, at(2026, 10, 28));
    await load;
    expect(before.querySelectorAll(".log-day")).toHaveLength(1);
    setRunningScreenLayout("classic");
  });
});

describe("Classic", () => {
  beforeEach(() => useLayout("classic"));

  it("Classic rows have no label part", async () => {
    expect((await day(at(2026, 10, 28))).querySelector(".log-label")).toBeNull();
    expect((await fresh(3)).querySelector(".log-label")).toBeNull();
  });

  it("the Classic NEW divider text is unchanged", async () => {
    const divider = await fresh(3);
    expect(divider.textContent).toBe("NEW");
    expect([...divider.children].map((c) => c.className)).toEqual(["line", "label", "line"]);
  });
});

describe("Deck", () => {
  beforeEach(async () => {
    await useLayout("deck");
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  });

  it("keeps the divider's own parts and adds one label part", async () => {
    const dayDivider = await day(at(2026, 10, 28));
    expect([...dayDivider.children].map((c) => c.className)).toEqual([
      "line",
      "date",
      "line",
      "log-label log-day",
    ]);
    const newDivider = await fresh(3);
    expect(newDivider.querySelector(".label")!.textContent).toBe("NEW");
    expect(newDivider.querySelectorAll(".log-label")).toHaveLength(1);
  });

  it("count from openedUnread", async () => {
    expect((await fresh(3)).querySelector(".log-new-count")!.textContent).toBe("· 3");
    expect((await fresh(42)).querySelector(".log-new-count")!.textContent).toBe("· 42");
  });

  it("a capped count uses formatBadgeCount", async () => {
    expect((await fresh(100)).querySelector(".log-new-count")!.textContent).toBe("· 99+");
    expect((await fresh(250)).querySelector(".log-new-count")!.textContent).toBe("· 99+");
  });

  it("the Esc hint is drawn once and read once", async () => {
    const hint = (await fresh(3)).querySelector(".log-new-hint")!;
    const chip = hint.querySelector(".kbd")!;
    expect(chip.textContent).toBe("Esc");
    expect(chip.getAttribute("aria-hidden")).toBe("true");
    const spoken = [...hint.children].filter((c) => c.getAttribute("aria-hidden") !== "true");
    expect(spoken.map((c) => [c.className, c.textContent])).toEqual([
      ["sr-only", "Press Escape to mark them read"],
    ]);
    expect(hint.querySelector("[aria-label]")).toBeNull();
  });

  const DAYS = [
    ["today", at(2026, 10, 28), "Today · Sat 28 Nov", "Today · Sat, Nov 28"],
    ["yesterday", at(2026, 10, 27), "Yesterday · Fri 27 Nov", "Yesterday · Fri, Nov 27"],
    ["this year", at(2026, 10, 20), "Fri 20 Nov", "Fri, Nov 20"],
    ["another year", at(2025, 10, 20), "Thu, 20 Nov 2025", "Thu, Nov 20, 2025"],
    ["the last day of last year", at(2025, 11, 31), "Wed, 31 Dec 2025", "Wed, Dec 31, 2025"],
  ] as const;
  for (const [name, iso, gb, us] of DAYS) {
    it(`today, yesterday, this year and another year: ${name}`, async () => {
      saveDateFormat("dayFirst");
      expect((await day(iso)).querySelector(".log-day")!.textContent).toBe(gb);
      saveDateFormat("us");
      expect((await day(iso)).querySelector(".log-day")!.textContent).toBe(us);
    });
  }

  it("the relative day is its own part, so it can be drawn stronger", async () => {
    saveDateFormat("dayFirst");
    const label = (await day(at(2026, 10, 27))).querySelector(".log-day")!;
    expect(label.querySelector(".log-day-rel")!.textContent).toBe("Yesterday");
    expect((await day(at(2026, 10, 20))).querySelector(".log-day-rel")).toBeNull();
  });

  it("relabel updates both spans", async () => {
    saveDateFormat("dayFirst");
    const divider = await day(at(2026, 10, 28));
    expect(divider.querySelector(".log-day")!.textContent).toBe("Today · Sat 28 Nov");
    const before = divider.querySelector(".date")!.textContent;
    // The next day, with the date format changed: both spans are written again.
    vi.setSystemTime(new Date(2026, 10, 29, 12, 0));
    saveDateFormat("us");
    relabelDayDivider(divider, at(2026, 10, 28));
    await logLabelsLoad;
    expect(divider.querySelector(".log-day")!.textContent).toBe("Yesterday · Sat, Nov 28");
    expect(divider.querySelector(".date")!.textContent).not.toBe(before);
    expect(divider.querySelectorAll(".log-day")).toHaveLength(1);
  });

  it("relabel adds a missing label once, through the row that holds the divider", async () => {
    saveDateFormat("dayFirst");
    const row = document.createElement("div");
    row.append(await day(at(2026, 10, 28)));
    row.querySelector(".log-day")!.remove();
    relabelDayDivider(row, at(2026, 10, 28));
    relabelDayDivider(row, at(2026, 10, 28));
    await logLabelsLoad;
    const labels = row.querySelectorAll(".msg-day-divider > .log-day");
    expect(labels).toHaveLength(1);
    expect(labels[0]!.textContent).toBe("Today · Sat 28 Nov");
    // A row with no day divider is left alone.
    const plain = document.createElement("div");
    relabelDayDivider(plain, at(2026, 10, 28));
    await logLabelsLoad;
    expect(plain.children).toHaveLength(0);
  });

  it("relabel leaves a Classic divider with no label part", async () => {
    await useLayout("classic");
    const divider = await day(at(2026, 10, 28));
    relabelDayDivider(divider, at(2026, 10, 27));
    await logLabelsLoad;
    expect(divider.querySelector(".log-label")).toBeNull();
    expect(divider.querySelector(".date")!.textContent).toContain("27");
  });
});

describe("where the labels show (CSS)", () => {
  it("labels created in Deck show only under log-fit", async () => {
    await useLayout("deck");
    const parts = [
      (await day(at(2026, 10, 28))).querySelector(".log-label")!,
      (await fresh(3)).querySelector(".log-label")!,
    ];
    for (const part of parts) expect(part.matches(".log-label")).toBe(true);
    // In the DOM: on a list drawn in Log a show rule matches each label part;
    // on the same list in Cosy (no chat-log) or without log-fit, none does.
    html.classList.add("chat-log");
    for (const label of await mountedLabels()) expect(showing(label)).not.toEqual([]);
    for (const label of await mountedLabels(false)) expect(showing(label)).toEqual([]);
    html.classList.remove("chat-log");
    for (const label of await mountedLabels()) expect(showing(label)).toEqual([]);
    // One rule hides every label part in Deck; every other rule that names
    // one is on a list drawn in Log, so a change of look needs no redraw.
    const rules = labelRules();
    const hide = rules.filter((r) => r.selectors.includes(HIDE));
    expect(hide).toHaveLength(1);
    expect(hide[0]!.declarations.map((d) => [d.property, JSON.stringify(d.value)])).toEqual([
      ["display", expect.stringContaining("none")],
    ]);
    const shown = rules.filter((r) => r !== hide[0]).flatMap((r) => r.selectors);
    expect(shown.length).toBeGreaterThan(3);
    for (const s of shown) expect(s.startsWith(LOG_LIST), s).toBe(true);
  });

  it("Deck Cosy and Compact show no label part", async () => {
    await useLayout("deck");
    for (const compact of [false, true]) {
      localStorage.setItem("owncord:settings:chatDensity", JSON.stringify("cosy"));
      localStorage.setItem("owncord:settings:compactMode", JSON.stringify(compact));
      applyChatDensityClasses();
      expect(html.classList.contains("chat-log")).toBe(false);
    }
    // Without chat-log only the hide rule matches a label part.
    const matching = labelRules()
      .flatMap((r) => r.selectors)
      .filter((s) => !s.includes(".chat-log"));
    expect(matching).toEqual([HIDE]);
  });

  it("Deck phone shows nothing new", async () => {
    await useLayout("deck");
    usePhone();
    localStorage.setItem("owncord:settings:chatDensity", JSON.stringify("log"));
    applyChatDensityClasses();
    // A phone never draws Log, so no rule that shows a label part matches.
    expect(html.classList.contains("chat-log")).toBe(false);
    for (const label of await mountedLabels()) expect(showing(label)).toEqual([]);
  });
});
