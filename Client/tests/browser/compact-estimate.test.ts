/**
 * Compact's row estimate is measured, not guessed: the list's estimate for a
 * first row, a grouped row and each further line matches what
 * `compact-mode.css` draws at 16 px text, as the list measures a row (its
 * box plus its margins).
 */
// Same stylesheet order as main.ts: tokens, the border-box reset, then app.
import "../../src/styles/tokens.css";
import "../../src/styles/base.css";
import "../../src/styles/app.css";
import { afterEach, describe, expect, it } from "vitest";
import { messagesStore, type Message } from "@stores/messages.store";
import { estimateItemHeight } from "../../src/features/messaging/message-list/virtualItems";
import { browserMessage, frames, setRows, useMessageListHost } from "../helpers/browserMessageList";

/** By one author, so every row after the first is grouped under it. */
const byAlice = (id: number, content: string): Message => ({
  ...browserMessage(id),
  user: { id: 2, username: "Alice", avatar: null },
  content,
});

/** A drawn row's height the way the list records it. */
const measured = (el: HTMLElement): number => {
  const style = getComputedStyle(el);
  return el.offsetHeight + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
};

describe("Compact estimates", () => {
  const { host, mountList } = useMessageListHost();

  afterEach(() => {
    document.documentElement.classList.remove("compact-mode");
  });

  it("match the rows compact-mode.css draws", async () => {
    document.documentElement.style.fontSize = "16px";
    document.documentElement.classList.add("compact-mode");
    // Measure in the app's own web font. Left alone it is never requested here,
    // and the rows draw in whatever fallback font the machine has.
    await document.fonts.load('16px "Inter Variable"');
    const list = mountList();
    // Line breaks rather than wrapping, so the line count does not depend on
    // the font's glyph widths.
    const rows = [
      byAlice(1, "one line"),
      byAlice(2, "a grouped line"),
      byAlice(3, "three\ngrouped\nlines"),
    ];
    setRows(rows);
    await messagesStore.flush();
    await frames(4);
    const drawn = [...host.querySelectorAll<HTMLElement>(".virtual-content > .message")];
    expect(drawn.map((el) => el.classList.contains("grouped"))).toEqual([false, true, true]);
    drawn.forEach((el, i) => {
      const item = { kind: "message", message: rows[i]!, isGrouped: i > 0 } as const;
      // offsetHeight rounds each row to a whole pixel.
      expect(Math.abs(measured(el) - estimateItemHeight(item, 900, "compact"))).toBeLessThan(1);
    });
    list.destroy?.();
    document.documentElement.style.fontSize = "";
  });
});

/** The row the list holds and where it sits: the first message row that
 *  starts in view, from the top of its margin, below the list's padding. */
function heldRow(root: HTMLElement): { row: HTMLElement; top: number } {
  const rootTop = root.getBoundingClientRect().top;
  const padding = parseFloat(getComputedStyle(root).paddingTop);
  for (const row of root.querySelectorAll<HTMLElement>(".virtual-content > .message")) {
    const top = row.getBoundingClientRect().top - rootTop;
    if (top - parseFloat(getComputedStyle(row).marginTop) - padding >= 0) return { row, top };
  }
  throw new Error("no row in view");
}

const topOf = (root: HTMLElement, row: HTMLElement): number =>
  row.getBoundingClientRect().top - root.getBoundingClientRect().top;

/** Scroll to `gap` px above the bottom and let the window settle. */
async function scrollAboveBottom(root: HTMLElement, gap: number): Promise<void> {
  root.scrollTop = root.scrollHeight - root.clientHeight - gap;
  await frames(4);
}

describe("a change of look in a real layout", () => {
  const { host, mountList } = useMessageListHost();
  const html = document.documentElement;

  afterEach(() => {
    html.classList.remove("compact-mode");
  });

  const mounted = async (): Promise<HTMLElement> => {
    mountList();
    await frames(4);
    return host.querySelector<HTMLElement>(".messages-container")!;
  };

  it("keeps the reader's row 300 px above the bottom, where the shorter rows clamp the scroll", async () => {
    const root = await mounted();
    await scrollAboveBottom(root, 300);
    const before = heldRow(root);
    // The drawn rows lose more height than the reader is above the bottom:
    // left alone, the browser would clamp the reader to the bottom.
    html.classList.add("compact-mode");
    await frames(4);
    expect(Math.abs(topOf(root, before.row) - before.top)).toBeLessThanOrEqual(4);
    expect(root.scrollHeight - root.clientHeight - root.scrollTop).toBeGreaterThan(100);
  });

  it("stays at the bottom when the look changes there", async () => {
    const root = await mounted();
    await scrollAboveBottom(root, 0);
    html.classList.add("compact-mode");
    await frames(4);
    expect(root.scrollHeight - root.clientHeight - root.scrollTop).toBeLessThan(2);
    html.classList.remove("compact-mode");
    await frames(4);
    expect(root.scrollHeight - root.clientHeight - root.scrollTop).toBeLessThan(2);
  });

  it("keeps the reader's row when the look changes while the chat is hidden", async () => {
    const root = await mounted();
    await scrollAboveBottom(root, 1500);
    const before = heldRow(root);
    // The call grid takes the chat column: display none, nothing laid out.
    host.style.display = "none";
    await frames(2);
    html.classList.add("compact-mode");
    await frames(2);
    host.style.display = "";
    await frames(4);
    // Chromium keeps a scroller's position across display: none, so the
    // pass that runs once it is shown reads the place the reader left.
    expect(Math.abs(topOf(root, before.row) - before.top)).toBeLessThanOrEqual(4);
  });
});
