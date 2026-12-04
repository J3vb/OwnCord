/**
 * A Log row as deck-chat.css draws it in the main chat at 800 px (full) and
 * 400 px (the tight step, no avatar): the gutter
 * puts the time, the avatar and the name on the first line without overlap,
 * and the row estimate (listDensity.ts) matches what is drawn.
 */
// Same stylesheet order as main.ts: tokens, the border-box reset, then app.
import "../../src/styles/tokens.css";
import "../../src/styles/base.css";
import "../../src/styles/app.css";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { messagesStore, type Message } from "@stores/messages.store";
import { estimateItemHeight } from "../../src/features/messaging/message-list/virtualItems";
import {
  LOG_CHAR_WIDTH,
  densityInputs,
} from "../../src/features/messaging/message-list/listDensity";
import { youtubeHeight } from "../../src/features/messaging/message-list/estimateTerms";
import {
  resetExternalConsent,
  setExternalConsentChoice,
} from "../../src/features/content-consent/external";
import { browserMessage, frames, setRows, useMessageListHost } from "../helpers/browserMessageList";

const html = document.documentElement;
const SENTENCE =
  "The quick brown fox jumps over the lazy dog while the server update runs tonight. ";

const by = (
  id: number,
  userId: number,
  content: string,
  extra: Partial<Message> = {},
): Message => ({
  ...browserMessage(id),
  user: { id: userId, username: userId === 2 ? "Alice" : "Bob", avatar: null },
  content,
  ...extra,
});

const picture = {
  id: "p1",
  filename: "p.png",
  size: 10,
  mime: "image/png",
  url: "/files/p.png",
  width: 1200,
  height: 800,
};

/** A message with every part a row can hold: a reply quote, code, a file and reactions. */
const busy = (id: number, extra: Partial<Message> = {}): Message =>
  by(id, 2, "see this:\n```\nconst x = 1;\n```", {
    replyTo: 1,
    referencedMessage: {
      id: 1,
      user: { id: 3, username: "Bob", avatar: null },
      content: "the lead",
      deleted: false,
      has_attachments: false,
    },
    attachments: [
      { id: "f1", filename: "notes.pdf", size: 2048, mime: "application/pdf", url: "/f/n.pdf" },
    ],
    reactions: [
      { emoji: "👍", count: 2, me: true },
      { emoji: "🎉", count: 1, me: false },
    ],
    ...extra,
  });

/** A drawn row's height the way the list records it: its box and its margins. */
const measured = (el: HTMLElement): number => {
  const style = getComputedStyle(el);
  return (
    el.getBoundingClientRect().height + parseFloat(style.marginTop) + parseFloat(style.marginBottom)
  );
};

const box = (row: HTMLElement, selector: string): DOMRect =>
  row.querySelector<HTMLElement>(selector)!.getBoundingClientRect();

const intersects = (a: DOMRect, b: DOMRect): boolean =>
  a.left < b.right - 0.5 &&
  b.left < a.right - 0.5 &&
  a.top < b.bottom - 0.5 &&
  b.top < a.bottom - 0.5;

describe("a Log row at 800 px", () => {
  const { host, mountList } = useMessageListHost({ width: 800, chatAreaClass: "chat-area" });
  const tall = document.createElement("style");
  tall.textContent = ".chat-area { height: 1600px !important; }";
  let list: ReturnType<typeof mountList> | null = null;

  beforeEach(async () => {
    await document.fonts.ready;
    html.classList.add("layout-deck", "chat-log");
    document.head.appendChild(tall);
    setExternalConsentChoice("auto");
  });

  afterEach(() => {
    list?.destroy?.();
    list = null;
    tall.remove();
    resetExternalConsent();
    html.classList.remove("layout-deck", "chat-log");
    html.style.removeProperty("--font-size");
  });

  async function draw(fontPx: number, rows: readonly Message[]): Promise<HTMLElement> {
    html.style.setProperty("--font-size", `${fontPx}px`);
    list = mountList();
    setRows(rows);
    await messagesStore.flush();
    await frames(6);
    const root = host.querySelector<HTMLElement>(".messages-container")!;
    expect(root.classList.contains("log-fit")).toBe(true);
    return root;
  }

  const row = (root: HTMLElement, id: number): HTMLElement =>
    root.querySelector<HTMLElement>(`[data-testid="message-${id}"]`)!;

  /** Measured against the estimate, by message id. */
  function offBy(root: HTMLElement, rows: readonly Message[], id: number, grouped = false): number {
    const message = rows.find((m) => m.id === id)!;
    const el = row(root, id);
    expect(el.classList.contains("grouped")).toBe(grouped);
    const item = { kind: "message", message, isGrouped: grouped } as const;
    return estimateItemHeight(item, root.clientWidth, "log") - measured(el);
  }

  for (const fontPx of [16, 20]) {
    for (const imported of [false, true]) {
      it(`time, avatar and name share the first line's top within 1 px; no two parts intersect; the name box is at least 24 x 24 (${fontPx} px, ${imported ? "imported" : "ordinary"} author)`, async () => {
        const extra = imported
          ? { importedAuthor: { name: "Someone with a long imported name" } }
          : {};
        const root = await draw(fontPx, [by(1, 3, "the lead"), busy(2, extra)]);
        const el = row(root, 2);
        const time = box(el, ".msg-compact-time");
        const avatar = box(el, ".msg-avatar");
        const name = box(el, ".msg-author");
        const line = box(el, ".msg-header");
        expect(Math.abs(time.top - line.top)).toBeLessThanOrEqual(1);
        expect(Math.abs(name.top - line.top)).toBeLessThanOrEqual(1);
        // The 18 px avatar is centred on the same 24 px line.
        expect(
          Math.abs(avatar.top + avatar.height / 2 - (line.top + line.height / 2)),
        ).toBeLessThanOrEqual(1);
        expect(name.width).toBeGreaterThanOrEqual(24);
        expect(name.height).toBeGreaterThanOrEqual(24);
        // A readable width: the name is not squeezed to its minimum.
        expect(name.width).toBeGreaterThanOrEqual(30);
        const parts = [
          time,
          avatar,
          name,
          box(el, ".msg-reply-ref"),
          box(el, ".msg-text"),
          box(el, ".msg-attachment, .msg-file, [class*='attachment']"),
          box(el, ".msg-reactions"),
        ];
        for (const [i, a] of parts.entries()) {
          expect(a.width * a.height).toBeGreaterThan(0);
          for (const b of parts.slice(i + 1)) expect(intersects(a, b)).toBe(false);
        }
        if (imported) {
          // Visually hidden, still in the accessibility tree.
          const tag = el.querySelector<HTMLElement>(".imported-tag")!;
          expect(tag.getBoundingClientRect().width).toBeLessThanOrEqual(1);
          expect(getComputedStyle(tag).display).not.toBe("none");
          expect(getComputedStyle(el.querySelector(".imported-name")!).fontStyle).toBe("italic");
        }
      });
    }
  }

  it("estimates the rows it draws at 16 px text", async () => {
    const rows = [
      by(1, 2, "the lead"),
      by(2, 3, "a first row"),
      by(3, 3, "grouped"),
      busy(4, { content: "a reply", attachments: [], reactions: [] }),
      by(5, 3, "", { attachments: [picture] }),
      by(6, 2, "https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
      by(7, 3, SENTENCE.repeat(5).slice(0, 380)),
    ];
    const root = await draw(16, rows);
    expect(Math.abs(offBy(root, rows, 2))).toBeLessThanOrEqual(1);
    expect(Math.abs(offBy(root, rows, 3, true))).toBeLessThanOrEqual(1);
    expect(Math.abs(offBy(root, rows, 4))).toBeLessThanOrEqual(1);
    expect(Math.abs(offBy(root, rows, 5))).toBeLessThanOrEqual(1);
    expect(row(root, 6).querySelector(".msg-embed-youtube")).not.toBeNull();
    expect(Math.abs(offBy(root, rows, 6))).toBeLessThanOrEqual(1);
    // The long row wraps to five lines; its estimate is never short and at
    // most one line over.
    expect(row(root, 7).querySelector(".msg-text")!.getBoundingClientRect().height).toBe(5 * 21);
    const over = offBy(root, rows, 7);
    expect(over).toBeGreaterThanOrEqual(0);
    expect(over).toBeLessThanOrEqual(21);
  });

  it("estimates the one-line rows within 1 px at 20 px text", async () => {
    const rows = [by(1, 2, "the lead"), by(2, 3, "a first row"), by(3, 3, "grouped")];
    const root = await draw(20, rows);
    expect(Math.abs(offBy(root, rows, 2))).toBeLessThanOrEqual(1);
    expect(Math.abs(offBy(root, rows, 3, true))).toBeLessThanOrEqual(1);
  });

  it("the text width formula equals a rendered row's content box within 1 px", async () => {
    const root = await draw(16, [by(1, 2, "the lead"), by(2, 3, "a first row")]);
    const text = box(row(root, 2), ".msg-text");
    expect(
      Math.abs(densityInputs("log", root.clientWidth).textWidth - text.width),
    ).toBeLessThanOrEqual(1);
  });

  it("measures LOG_CHAR_WIDTH: the message font's average glyph, rounded up by under half a px", async () => {
    const root = await draw(16, [by(1, 2, "the lead"), by(2, 3, "a first row")]);
    const probe = document.createElement("span");
    probe.style.whiteSpace = "nowrap";
    probe.textContent = SENTENCE.repeat(8);
    row(root, 2).querySelector(".msg-text")!.appendChild(probe);
    const average = probe.getBoundingClientRect().width / probe.textContent.length;
    probe.remove();
    expect(LOG_CHAR_WIDTH).toBeGreaterThanOrEqual(average);
    expect(LOG_CHAR_WIDTH - average).toBeLessThan(0.5);
  });

  /** The clock time column holding `text`, and the name beside it. */
  async function timeColumn(
    fontPx: number,
    text: string,
  ): Promise<{ time: HTMLElement; name: DOMRect }> {
    const root = await draw(fontPx, [by(1, 2, "the lead"), by(2, 3, "a first row")]);
    const time = row(root, 2).querySelector<HTMLElement>(".msg-compact-time")!;
    time.textContent = text;
    return { time, name: box(row(root, 2), ".msg-author") };
  }

  for (const fontPx of [12, 16, 20]) {
    for (const text of ["12:59 PM", "23:59"]) {
      it(`"${text}" fits without an ellipsis at ${fontPx} px text`, async () => {
        const { time } = await timeColumn(fontPx, text);
        expect(time.scrollWidth).toBeLessThanOrEqual(time.clientWidth);
      });
    }
  }

  for (const text of ["12:59 p. m.", "오후 12:59"]) {
    it(`"${text}" never intersects the name at 20 px text`, async () => {
      const { time, name } = await timeColumn(20, text);
      expect(getComputedStyle(time).textOverflow).toBe("ellipsis");
      expect(intersects(time.getBoundingClientRect(), name)).toBe(false);
    });
  }
});

/** A main chat list `width` px wide drawn in Log, for the cases of one
 *  describe block: `draw` mounts it at a text size with the rows given and
 *  checks the Log step (`density`) it is in; `error` is a row's estimate less
 *  its drawn height. */
function useLogList(width: number, density: "log" | "log-tight") {
  const view = useMessageListHost({ width, chatAreaClass: "chat-area" });
  const tallArea = document.createElement("style");
  tallArea.textContent = ".chat-area { height: 1600px !important; }";
  let mounted: { destroy?: () => void } | null = null;

  beforeEach(async () => {
    await document.fonts.ready;
    html.classList.add("layout-deck", "chat-log");
    document.head.appendChild(tallArea);
    setExternalConsentChoice("auto");
  });

  afterEach(() => {
    mounted?.destroy?.();
    mounted = null;
    tallArea.remove();
    resetExternalConsent();
    html.classList.remove("layout-deck", "chat-log");
    html.style.removeProperty("--font-size");
  });

  return async function draw(fontPx: number, rows: readonly Message[]) {
    html.style.setProperty("--font-size", `${fontPx}px`);
    mounted = view.mountList();
    setRows(rows);
    await messagesStore.flush();
    await frames(6);
    const root = view.host.querySelector<HTMLElement>(".messages-container")!;
    expect(root.classList.contains("log-fit")).toBe(true);
    expect(root.classList.contains("log-tight")).toBe(density === "log-tight");
    const at = (id: number) => root.querySelector<HTMLElement>(`[data-testid="message-${id}"]`)!;
    /** The estimate less the drawn height of message `id`. */
    const error = (id: number, isGrouped = false): number => {
      const item = { kind: "message", message: rows.find((m) => m.id === id)!, isGrouped } as const;
      expect(at(id).classList.contains("grouped")).toBe(isGrouped);
      return estimateItemHeight(item, root.clientWidth, density) - measured(at(id));
    };
    return { root, at, error, inputs: densityInputs(density, root.clientWidth) };
  };
}

/** A lead, then a first row and a row grouped under it. */
const oneLiners = (): Message[] =>
  (
    [
      [2, "the lead"],
      [3, "a first row"],
      [3, "grouped"],
    ] as const
  ).map(([user, text], i) => by(i + 1, user, text));

/** An image wider than a narrow column, and a YouTube card, whose note wraps
 *  in one: both are drawn to fit the text column. */
const mediaRows = (): Message[] => [
  by(1, 2, "the lead"),
  by(2, 3, "", { attachments: [picture] }),
  by(3, 2, "https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
  by(4, 3, "after"),
];

/** The media are drawn inside the text column and estimated within 1 px of
 *  what is drawn: the image row whole, and the YouTube card's own term (the
 *  link's text above it is estimated by its characters, which a URL's wide
 *  glyphs can outrun by a line). */
async function expectMediaFits(draw: ReturnType<typeof useLogList>): Promise<void> {
  const { root, at, error, inputs } = await draw(16, mediaRows());
  const card = at(3).querySelector<HTMLElement>(".msg-embed-youtube")!;
  expect(Math.abs(error(2))).toBeLessThanOrEqual(1);
  expect(Math.abs(youtubeHeight(inputs.mediaCap) - measured(card))).toBeLessThanOrEqual(1);
  const column = box(at(4), ".msg-text");
  for (const part of [box(at(2), ".msg-image"), card.getBoundingClientRect()]) {
    expect(part.right).toBeLessThanOrEqual(column.right + 0.5);
  }
  expect(root.scrollWidth).toBe(root.clientWidth);
}

describe("a tight Log row at 400 px", () => {
  const tight = useLogList(400, "log-tight");

  for (const [fontPx, imported] of [
    [16, false],
    [16, true],
    [20, false],
    [20, true],
  ] as const) {
    const who = imported ? "imported" : "ordinary";
    it(`no avatar; time and name on the first line, apart, the name 24 x 24 at least (${fontPx} px, ${who} author)`, async () => {
      const extra = imported
        ? { importedAuthor: { name: "Someone with a long imported name" } }
        : {};
      const { at } = await tight(fontPx, [by(1, 3, "the lead"), busy(2, extra)]);
      const el = at(2);
      expect(getComputedStyle(el.querySelector(".msg-avatar")!).display).toBe("none");
      const header = box(el, ".msg-header");
      const [time, name] = [box(el, ".msg-compact-time"), box(el, ".msg-author")];
      for (const part of [time, name])
        expect(Math.abs(part.top - header.top)).toBeLessThanOrEqual(1);
      // The name starts one gap after the time and stays in its 72 px column.
      expect(Math.abs(name.left - time.right - 8)).toBeLessThanOrEqual(1);
      expect(name.width).toBeLessThanOrEqual(72);
      expect(Math.min(name.width, name.height)).toBeGreaterThanOrEqual(24);
      const content = [".msg-reply-ref", ".msg-text", ".msg-reactions"].map((s) => box(el, s));
      const all = [
        time,
        name,
        box(el, ".msg-attachment, .msg-file, [class*='attachment']"),
        ...content,
      ];
      all.forEach((a, i) => {
        expect(a.width * a.height).toBeGreaterThan(0);
        all.slice(i + 1).forEach((b) => expect(intersects(a, b)).toBe(false));
      });
    });
  }

  it("estimates the rows it draws at 16 px text", async () => {
    const rows = [
      ...oneLiners(),
      busy(4, { content: "a reply", attachments: [], reactions: [] }),
      // An image narrower than the 216 px text column.
      by(5, 3, "", { attachments: [{ ...picture, width: 200, height: 150 }] }),
      by(7, 2, SENTENCE.repeat(2).slice(0, 150)),
    ];
    const { at, error } = await tight(16, rows);
    for (const [id, grouped] of [
      [2, false],
      [3, true],
      [4, false],
      [5, false],
    ] as const) {
      expect(Math.abs(error(id, grouped)), `message ${id}`).toBeLessThanOrEqual(1);
    }
    // The long row wraps to five lines in the narrower column; its estimate
    // is never short and at most one line over.
    expect(box(at(7), ".msg-text").height).toBe(5 * 21);
    expect(error(7)).toBeGreaterThanOrEqual(0);
    expect(error(7)).toBeLessThanOrEqual(21);
  });

  it("a wide image and a YouTube card fit the 216 px column and are estimated within 1 px", async () => {
    await expectMediaFits(tight);
  });

  it("estimates the one-line rows within 1 px at 20 px text", async () => {
    const { error } = await tight(20, oneLiners());
    expect(Math.abs(error(2))).toBeLessThanOrEqual(1);
    expect(Math.abs(error(3, true))).toBeLessThanOrEqual(1);
  });

  it("the tight text width formula equals a rendered row's content box within 1 px", async () => {
    const { root, at } = await tight(16, [by(1, 2, "the lead"), by(2, 3, "a first row")]);
    const drawn = box(at(2), ".msg-text").width;
    expect(
      Math.abs(densityInputs("log-tight", root.clientWidth).textWidth - drawn),
    ).toBeLessThanOrEqual(1);
  });
});

describe("a full Log row at 570 px", () => {
  const full = useLogList(570, "log");

  it("a wide image and a YouTube card fit the 346 px column and are estimated within 1 px", async () => {
    await expectMediaFits(full);
  });
});
