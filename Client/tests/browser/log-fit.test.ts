/**
 * Which message lists draw Log, with the real list in a real layout: a list in
 * the main chat takes `log-fit` from 560 px and keeps it down to 544 px; the
 * call chat never has it, beside the grid or stacked under it. The class is
 * kept in every density, and a change of it re-estimates the list in one pass
 * that keeps the reader's row in place.
 */
// Same stylesheet order as main.ts: tokens, the border-box reset, then app.
import "../../src/styles/tokens.css";
import "../../src/styles/base.css";
import "../../src/styles/app.css";
import logCss from "../../src/styles/app/deck-chat.css?raw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appliedDensity } from "../../src/features/messaging/message-list/listDensity";
import { messagesStore, type Message } from "@stores/messages.store";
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

/** Counts the times `log-fit` is put on or taken off `root`. */
function countFlips(root: HTMLElement): { readonly flips: () => number; stop(): void } {
  let flips = 0;
  let had = root.classList.contains("log-fit");
  const watcher = new MutationObserver(() => {
    const has = root.classList.contains("log-fit");
    if (has !== had) flips++;
    had = has;
  });
  watcher.observe(root, { attributes: true, attributeFilter: ["class"] });
  return { flips: () => flips, stop: () => watcher.disconnect() };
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

  it("at 400 px: Cosy", async () => {
    html.classList.add("chat-log");
    await view.resize(400);
    const root = await view.mount();
    expect(root.classList.contains("log-fit")).toBe(false);
    expect(appliedDensity(root)).toBe("cosy");
  });

  it("Cosy, widen, pick Log: reads log without a resize", async () => {
    await view.resize(400);
    const root = await view.mount();
    expect(root.classList.contains("log-fit")).toBe(false);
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
      const had = root.classList.contains("log-fit");
      await view.resize(px);
      if (had !== root.classList.contains("log-fit")) {
        expect(root.clientWidth).toBeLessThan(544);
        expect(Math.abs(topOf(root, held.id) - held.top)).toBeLessThanOrEqual(4);
      }
    }
    expect(counter.flips()).toBe(1);
    for (let px = 520; px <= 640; px += 2) {
      held = heldRow(root);
      const had = root.classList.contains("log-fit");
      await view.resize(px);
      if (had !== root.classList.contains("log-fit")) {
        expect(root.clientWidth).toBeGreaterThanOrEqual(560);
        expect(Math.abs(topOf(root, held.id) - held.top)).toBeLessThanOrEqual(4);
      }
    }
    expect(counter.flips()).toBe(2);
    expect(appliedDensity(root)).toBe("log");
    counter.stop();
  });

  it("800 to 350 px in one step: Cosy", async () => {
    html.classList.add("chat-log");
    const root = await view.mount();
    expect(root.classList.contains("log-fit")).toBe(true);
    await view.resize(350);
    expect(root.classList.contains("log-fit")).toBe(false);
    expect(appliedDensity(root)).toBe("cosy");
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
    });
  }
});
