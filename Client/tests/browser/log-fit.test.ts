/**
 * Which message lists draw Log, with the real list in a real layout: a list in
 * the main chat is in full Log (`log-fit`) from 560 px and keeps it down to
 * 544 px; below that it takes the tight step (`log-tight` too) from 360 px,
 * and a list in Log keeps it down to 344 px. The call chat never has either,
 * beside the grid or stacked under it. The classes are kept in every density,
 * and a change of them re-estimates the list in one pass that keeps the
 * reader's row in place.
 */
// Same stylesheet order as main.ts: tokens, the border-box reset, then app.
import "../../src/styles/tokens.css";
import "../../src/styles/base.css";
import "../../src/styles/app.css";
import logCss from "../../src/styles/app/deck-chat.css?raw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appliedDensity } from "../../src/features/messaging/message-list/listDensity";
import { messagesStore, type Message } from "@stores/messages.store";
import {
  resetExternalConsent,
  setExternalConsentChoice,
} from "../../src/features/content-consent/external";
import { browserMessage, frames, setRows, useMessageListHost } from "../helpers/browserMessageList";

const html = document.documentElement;

const threeLines = (id: number): Message => ({
  ...browserMessage(id),
  content: `Message ${id}\nsecond line\nthird line`,
});

beforeEach(() => {
  html.classList.add("layout-deck");
});

afterEach(() => {
  html.classList.remove("layout-deck", "chat-log");
});

const topOf = (root: HTMLElement, id: string): number =>
  root.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect().top -
  root.getBoundingClientRect().top;

/** The row the list holds through a pass: the first message row that starts
 *  in view, counted from the top of its margin, under the list's padding. */
function heldRow(root: HTMLElement): { id: string; top: number } {
  const viewTop = root.getBoundingClientRect().top + parseFloat(getComputedStyle(root).paddingTop);
  const rows = [...root.querySelectorAll<HTMLElement>(".virtual-content > .message")];
  const held = rows.find(
    (r) => r.getBoundingClientRect().top - parseFloat(getComputedStyle(r).marginTop) >= viewTop,
  );
  if (held === undefined) throw new Error("no row starts in view");
  return { id: held.dataset["testid"] ?? "", top: topOf(root, held.dataset["testid"] ?? "") };
}

/** The list's Log step: full, tight, or none (Cosy). */
const step = (root: HTMLElement): "full" | "tight" | "none" =>
  root.classList.contains("log-tight")
    ? "tight"
    : root.classList.contains("log-fit")
      ? "full"
      : "none";

/** Counts the times `root`'s Log step changes. */
function countFlips(root: HTMLElement): { readonly flips: () => number; stop(): void } {
  let flips = 0;
  let had = step(root);
  const watcher = new MutationObserver(() => {
    const has = step(root);
    if (has !== had) flips++;
    had = has;
  });
  watcher.observe(root, { attributes: true, attributeFilter: ["class"] });
  return { flips: () => flips, stop: () => watcher.disconnect() };
}

/** Fills `root` with `rows` and reads four screens up, then resizes the host
 *  from `from` px to `to` and back in `by` px steps. At each change of Log
 *  step it calls `onSwitch` with the step before and how far the held row
 *  moved; it returns how many changes there were. */
async function dragThereAndBack(
  view: { resize(px: number): Promise<void> },
  root: HTMLElement,
  rows: Message[],
  [from, to, by]: readonly [number, number, number],
  onSwitch: (had: ReturnType<typeof step>, moved: number) => void,
): Promise<number> {
  setRows(rows);
  await messagesStore.flush();
  await frames(4);
  root.scrollTo({ top: root.scrollHeight - 4 * root.clientHeight });
  await frames(4);
  const counter = countFlips(root);
  for (const [start, end] of [
    [from, to],
    [to, from],
  ] as const) {
    const delta = end < start ? -by : by;
    for (let px = start; delta < 0 ? px >= end : px <= end; px += delta) {
      const held = heldRow(root);
      const had = step(root);
      await view.resize(px);
      if (had !== step(root)) onSwitch(had, Math.abs(topOf(root, held.id) - held.top));
    }
  }
  counter.stop();
  return counter.flips();
}

function mountedIn(chatAreaClass: string, width: number) {
  const { host, mountList } = useMessageListHost({ width, chatAreaClass });
  beforeEach(() => {
    host.style.width = `${width}px`;
  });
  return {
    host,
    async mount(): Promise<HTMLElement> {
      mountList();
      await frames(4);
      return host.querySelector<HTMLElement>(".messages-container")!;
    },
    async resize(px: number): Promise<void> {
      host.style.width = `${px}px`;
      await frames(3);
    },
  };
}

describe("the main chat", () => {
  const view = mountedIn("chat-area", 800);

  it("in .chat-area at 800 px: full Log", async () => {
    html.classList.add("chat-log");
    const root = await view.mount();
    expect(root.classList.contains("log-fit")).toBe(true);
    expect(appliedDensity(root)).toBe("log");
  });

  it("at 400 px: tight Log", async () => {
    html.classList.add("chat-log");
    await view.resize(400);
    const root = await view.mount();
    expect(step(root)).toBe("tight");
    expect(appliedDensity(root)).toBe("log-tight");
  });

  it("Cosy, widen, pick Log: reads log without a resize", async () => {
    await view.resize(400);
    const root = await view.mount();
    expect(step(root)).toBe("tight");
    await view.resize(800);
    expect(root.classList.contains("log-fit")).toBe(true);
    expect(appliedDensity(root)).toBe("cosy");
    html.classList.add("chat-log");
    expect(appliedDensity(root)).toBe("log");
  });

  it("a drag across 544/560 px switches once each way, anchor within 4 px", async () => {
    html.classList.add("chat-log");
    await view.resize(640);
    const root = await view.mount();
    // The list measures a row to whole px (offsetHeight), and a one-line Cosy
    // row is about 44.4 px: the rendered rows above the held one would move
    // it about 4 px by rounding alone. Three-line rows come much closer to
    // whole px in both looks, so the check is about the switch.
    setRows(Array.from({ length: 150 }, (_, i) => threeLines(i + 1)));
    await messagesStore.flush();
    await frames(4);
    root.scrollTop = root.scrollHeight - root.clientHeight * 4;
    await frames(4);
    const counter = countFlips(root);
    // In 2 px steps: the list's own width crosses each value once.
    let held = heldRow(root);
    for (let px = 640; px >= 520; px -= 2) {
      held = heldRow(root);
      const had = step(root);
      await view.resize(px);
      if (had !== step(root)) {
        expect(step(root)).toBe("tight");
        expect(root.clientWidth).toBeLessThan(544);
        expect(Math.abs(topOf(root, held.id) - held.top)).toBeLessThanOrEqual(4);
      }
    }
    expect(counter.flips()).toBe(1);
    for (let px = 520; px <= 640; px += 2) {
      held = heldRow(root);
      const had = step(root);
      await view.resize(px);
      if (had !== step(root)) {
        expect(step(root)).toBe("full");
        expect(root.clientWidth).toBeGreaterThanOrEqual(560);
        expect(Math.abs(topOf(root, held.id) - held.top)).toBeLessThanOrEqual(4);
      }
    }
    expect(counter.flips()).toBe(2);
    expect(appliedDensity(root)).toBe("log");
    counter.stop();
  });

  it("a drag across 344/360 px switches once each way, anchor within 4 px", async () => {
    html.classList.add("chat-log");
    await view.resize(440);
    const root = await view.mount();
    // Three-line rows (see the 544/560 case).
    const rows = [...Array(150).keys()].map((i) => threeLines(i + 1));
    const flips = await dragThereAndBack(view, root, rows, [440, 320, 2], (had, moved) => {
      expect(step(root)).toBe(had === "tight" ? "none" : "tight");
      if (had === "tight") expect(root.clientWidth).toBeLessThan(344);
      else expect(root.clientWidth).toBeGreaterThanOrEqual(360);
      expect(moved).toBeLessThanOrEqual(4);
    });
    expect(flips).toBe(2);
    expect(appliedDensity(root)).toBe("log-tight");
  });

  it("800 to 350 px in one step: tight Log", async () => {
    html.classList.add("chat-log");
    const root = await view.mount();
    expect(root.classList.contains("log-fit")).toBe(true);
    // 350 px is the list's own width: the host less the list's scrollbar.
    await view.resize(350 + view.host.getBoundingClientRect().width - root.clientWidth);
    expect(root.clientWidth).toBe(350);
    expect(step(root)).toBe("tight");
    expect(appliedDensity(root)).toBe("log-tight");
  });

  it("a class change re-fires the observer once and then settles", async () => {
    html.classList.add("chat-log");
    const root = await view.mount();
    const counter = countFlips(root);
    let passes = 0;
    const sizes = new ResizeObserver(() => passes++);
    sizes.observe(root.querySelector(".virtual-content")!);
    await frames(2);
    passes = 0;
    await view.resize(500);
    await frames(6);
    expect(counter.flips()).toBe(1);
    // The rows changed size once, for the one class change, and nothing more.
    const settled = passes;
    expect(settled).toBeGreaterThan(0);
    await frames(10);
    expect(passes).toBe(settled);
    expect(counter.flips()).toBe(1);
    sizes.disconnect();
    counter.stop();
  });

  it("the Log selector's list part matches a real list root", async () => {
    html.classList.add("chat-log");
    const root = await view.mount();
    const parts = new Set(
      (logCss.match(/html\.layout-deck\.chat-log\s+\.messages-container\.log-fit/g) ?? []).map(
        (s) => s.replace(/\s+/g, " "),
      ),
    );
    expect(parts.size).toBe(1);
    for (const part of parts) expect(root.matches(part)).toBe(true);
  });
});

describe("rows with media", () => {
  const view = mountedIn("chat-area", 640);
  beforeEach(() => setExternalConsentChoice("auto"));
  afterEach(() => resetExternalConsent());

  /** Every seventh row a wide image, every eleventh a YouTube card, spaced
   *  out among three-line rows as in the 544/560 case. */
  const media = (id: number): Message => ({
    ...threeLines(id),
    ...(id % 7 === 0
      ? {
          content: "",
          attachments: [
            {
              id: `p${id}`,
              filename: "p.png",
              size: 10,
              mime: "image/png",
              url: `/files/p${id}.png`,
              width: 1200,
              height: 800,
            },
          ],
        }
      : id % 11 === 0
        ? { content: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }
        : {}),
  });

  it("full, tight and Cosy and back across 560/544 and 360/344 px: anchor within 4 px at each switch", async () => {
    html.classList.add("chat-log");
    const root = await view.mount();
    const rows = [...Array(150).keys()].map((i) => media(i + 1));
    const flips = await dragThereAndBack(view, root, rows, [640, 320, 4], (had, moved) => {
      expect(moved, `${had} to ${step(root)} at ${root.clientWidth} px`).toBeLessThanOrEqual(4);
    });
    expect(flips).toBe(4);
  });
});

describe("the state table", () => {
  const view = mountedIn("chat-area", 800);
  /** The list root's own width for each band's edges. */
  const WIDTHS = [900, 560, 559, 544, 543, 360, 359, 344, 343, 300] as const;
  const TABLE = {
    full: ["full", "full", "full", "full", "tight", "tight", "tight", "tight", "none", "none"],
    tight: ["full", "full", "tight", "tight", "tight", "tight", "tight", "tight", "none", "none"],
    none: ["full", "full", "tight", "tight", "tight", "tight", "none", "none", "none", "none"],
  } as const;
  /** Where each state is entered from: a width that leaves the list in it. */
  const ENTER = { full: [900], tight: [900, 450], none: [300] } as const;

  for (const before of ["full", "tight", "none"] as const) {
    it(`every row of the state table: from ${before}`, async () => {
      html.classList.add("chat-log");
      const root = await view.mount();
      // The host's width less the list's own (its scrollbar, if any).
      const inset = view.host.getBoundingClientRect().width - root.clientWidth;
      for (const [i, width] of WIDTHS.entries()) {
        for (const px of ENTER[before]) await view.resize(px + inset);
        expect(step(root)).toBe(before);
        await view.resize(width + inset);
        expect(root.clientWidth).toBe(width);
        expect(step(root), `${before} at ${width} px`).toBe(TABLE[before][i]);
      }
    });
  }
});

describe("the call chat", () => {
  for (const [where, cls] of [
    ["beside the grid", "chat-area chat-area--call-chat"],
    ["stacked under the grid", "chat-area chat-area--call-chat chat-area--call-chat-stacked"],
  ] as const) {
    describe(where, () => {
      const view = mountedIn(cls, 352);

      it("in .chat-area--call-chat at 352, 360 and 640 px: never log-fit", async () => {
        html.classList.add("chat-log");
        const root = await view.mount();
        for (const px of [352, 360, 640]) {
          await view.resize(px);
          expect(root.classList.contains("log-fit")).toBe(false);
          expect(appliedDensity(root)).toBe("cosy");
        }
      });

      it("in .chat-area--call-chat from 640 down to 344 px: never log-fit or log-tight", async () => {
        html.classList.add("chat-log");
        await view.resize(640);
        const root = await view.mount();
        for (const px of [640, 560, 450, 360, 350, 344]) {
          await view.resize(px);
          expect(step(root), `${px} px`).toBe("none");
        }
      });
    });
  }
});
