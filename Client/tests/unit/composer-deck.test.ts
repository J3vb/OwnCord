/**
 * The Command Deck message box (composerDeck.ts, loaded by composerDeckLoad.ts):
 * a tag naming the chat before the text box and a footer with the send keys,
 * created in every Deck composer and shown by deck-composer.css only in the
 * main chat of a desktop window taller than 560 px. Classic creates nothing;
 * a Deck phone, the thread panel and the call chat show nothing new.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { useMountContainer } from "../helpers/mountContainer";
import { useClassic, useDeckDesktop } from "../helpers/layoutMatrix";
import { usePhone } from "../helpers/phoneMedia";
import { sheetRules } from "../helpers/deckSheet";
import type { DeckRule } from "../helpers/deck-css";
import { makeDm } from "../helpers/dmHarness";
import { createMessageInput } from "../helpers/messageInputApi";
import {
  channelsStore,
  setChannels,
  updateChannel,
  resetChannelsStore,
} from "@stores/channels.store";
import { dmStore, setDmChannels } from "@stores/dm.store";
import { loadComposerDeck } from "../../src/features/messaging/composer/composerDeckLoad";
import { CHANNEL_VERDICTS } from "../helpers/channelVerdicts";

const PARTS = ".composer-tag, .composer-keys, .send-btn.btn-primary";
const PHONE = "(pointer: coarse) and (max-width: 899px), (pointer: coarse) and (max-height: 499px)";
const TALL = "(min-height: 561px)";

/** The load's timeout, then the import it starts. */
async function settle(): Promise<void> {
  await new Promise((done) => setTimeout(done, 0));
  await vi.dynamicImportSettled();
}

const text = (id: number, name: string) => ({
  id,
  name,
  type: "text" as const,
  category: null,
  position: id,
  ...CHANNEL_VERDICTS,
  unread_count: 0,
  mention_count: 0,
});

describe("the Deck message box", () => {
  let container: HTMLDivElement;
  let comp: ReturnType<typeof createMessageInput> | null = null;

  useMountContainer(
    (c) => {
      container = c;
    },
    () => {
      comp?.destroy?.();
      comp = null;
    },
  );

  afterEach(() => {
    useClassic();
    resetChannelsStore();
    setDmChannels([]);
    vi.unstubAllGlobals();
  });

  async function mount(channelId = 1): Promise<HTMLElement> {
    comp?.destroy?.();
    comp = createMessageInput({
      channelId,
      channelName: "general",
      onSend: vi.fn(),
      onTyping: vi.fn(),
    });
    comp.mount(container);
    await settle();
    return container.querySelector<HTMLElement>(".message-input-wrap")!;
  }

  it("Classic has no tag or footer", async () => {
    setChannels([text(1, "general")]);
    const load = vi.fn(() => import("../../src/features/messaging/composer/composerDeck"));
    const wrap = await mount();
    expect(wrap.querySelectorAll(PARTS)).toHaveLength(0);
    loadComposerDeck(wrap, wrap.querySelector("textarea")!, 1, new AbortController().signal, load);
    await settle();
    expect(load).not.toHaveBeenCalled();
  });

  it("Deck adds the tag before the text box, the footer and the primary Send", async () => {
    useDeckDesktop();
    setChannels([text(1, "general")]);
    const wrap = await mount();
    const tag = wrap.querySelector<HTMLElement>(".composer-tag")!;
    expect(tag.textContent).toBe("#general");
    expect(tag.nextElementSibling).toBe(wrap.querySelector("textarea"));
    expect(wrap.lastElementChild?.className).toBe("composer-keys");
    expect(wrap.querySelector(".send-btn")!.classList.contains("btn-primary")).toBe(true);
    // The keys are read once, as a sentence; the chips and words are hidden.
    const keys = wrap.querySelector(".composer-keys")!;
    expect(keys.querySelector(".sr-only")?.textContent).toBe(
      "Enter sends, Shift+Enter starts a new line",
    );
    expect(keys.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    expect(keys.querySelectorAll(".kbd")).toHaveLength(2);
  });

  it("the counter stays in the box", async () => {
    useDeckDesktop();
    const wrap = await mount();
    const counter = wrap.querySelector("[data-testid='char-counter']")!;
    expect(counter.parentElement?.classList.contains("message-input-box")).toBe(true);
    expect(wrap.querySelector(".composer-keys [data-testid='char-counter']")).toBeNull();
  });

  it("the tag follows a channel switch and a rename", async () => {
    useDeckDesktop();
    setChannels([text(1, "general"), text(2, "random")]);
    await mount(1);
    await mount(2);
    const tag = (): string | null => container.querySelector(".composer-tag")?.textContent ?? null;
    expect(container.querySelectorAll(".composer-tag")).toHaveLength(1);
    expect(tag()).toBe("#random");
    updateChannel({ id: 2, name: "lounge" });
    channelsStore.flush();
    expect(tag()).toBe("#lounge");
  });

  it("DM shows @name; a group shows its name; an unknown chat hides the tag", async () => {
    useDeckDesktop();
    setDmChannels([
      makeDm({ channelId: 100 }),
      makeDm({ channelId: 101, isGroup: true, name: "Crew" }),
    ]);
    const tagOf = async (id: number) =>
      (await mount(id)).querySelector<HTMLElement>(".composer-tag")!;
    expect((await tagOf(100)).textContent).toBe("@Alice");
    expect((await tagOf(101)).textContent).toBe("Crew");
    const unknown = await tagOf(7);
    expect(unknown.hidden).toBe(true);
    // A DM the store learns of later fills the tag in.
    setDmChannels([makeDm({ channelId: 7 })]);
    dmStore.flush();
    expect(unknown.hidden).toBe(false);
    expect(unknown.textContent).toBe("@Alice");
  });

  it("before load or on failure, no parts and no error", async () => {
    useDeckDesktop();
    const wrap = await mount();
    for (const el of wrap.querySelectorAll(".composer-tag, .composer-keys")) el.remove();
    wrap.querySelector(".send-btn")!.classList.remove("btn-primary");
    const owner = new AbortController();
    const load = vi.fn(() => Promise.reject(new Error("offline")));
    loadComposerDeck(wrap, wrap.querySelector("textarea")!, 1, owner.signal, load);
    // Before the load runs, the box is today's.
    expect(wrap.querySelectorAll(PARTS)).toHaveLength(0);
    await settle();
    expect(load).toHaveBeenCalledOnce();
    expect(wrap.querySelectorAll(PARTS)).toHaveLength(0);
    expect(document.querySelector(".toast")).toBeNull();
  });

  it("a composer destroyed before its load adds nothing", async () => {
    useDeckDesktop();
    const wrap = await mount();
    const owner = new AbortController();
    const load = vi.fn(() => import("../../src/features/messaging/composer/composerDeck"));
    const box = document.createElement("div");
    const area = document.createElement("textarea");
    box.append(area);
    loadComposerDeck(box, area, 1, owner.signal, load);
    owner.abort();
    await settle();
    expect(load).not.toHaveBeenCalled();
    expect(box.children).toHaveLength(1);
    expect(wrap.isConnected).toBe(true);
  });
});

// jsdom applies no stylesheets: which rules of deck-composer.css reach a part
// is read from the parse, with each rule's media checked against a window.
type Screen = "tall" | "short" | "phone";

function applies(rule: DeckRule, screen: Screen): boolean {
  if (rule.media === null) return true;
  if (rule.media === TALL) return screen !== "short";
  return rule.media === PHONE && screen === "phone";
}

type Specificity = readonly [number, number, number];

/** The text inside the parenthesis that opens at `open`. */
function parenBody(sel: string, open: number): string {
  let depth = 0;
  for (let i = open; i < sel.length; i++) {
    if (sel[i] === "(") depth++;
    else if (sel[i] === ")" && --depth === 0) return sel.slice(open + 1, i);
  }
  return sel.slice(open + 1);
}

/** Selectors Level 4 specificity: `:is()`, `:not()` and `:has()` count their
 *  most specific argument, `:where()` nothing. */
function specificity(sel: string): Specificity {
  let [a, b, c] = [0, 0, 0];
  let rest = sel;
  for (
    let m = /:(is|not|has|where)\(/.exec(rest);
    m !== null;
    m = /:(is|not|has|where)\(/.exec(rest)
  ) {
    const body = parenBody(rest, m.index + m[0].length - 1);
    if (m[1] !== "where") {
      const best = body
        .split(",")
        .map((arg) => specificity(arg.trim()))
        .reduce((x, y) => (compare(x, y) >= 0 ? x : y));
      [a, b, c] = [a + best[0], b + best[1], c + best[2]];
    }
    rest = rest.slice(0, m.index) + " " + rest.slice(m.index + m[0].length + body.length + 1);
  }
  a += (rest.match(/#[\w-]+/g) ?? []).length;
  b += (rest.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):[\w-]+/g) ?? []).length;
  c += (rest.match(/(?:^|[\s>+~])[a-z][\w-]*|::[\w-]+/g) ?? []).length;
  return [a, b, c];
}

function compare(x: Specificity, y: Specificity): number {
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The `property` value that wins the cascade of deck-composer.css for `el` on
 *  `screen`: the most specific matching selector, the later rule on a tie; as
 *  parse JSON, null if none. */
function computed(el: Element, property: string, screen: Screen): string | null {
  let value: string | null = null;
  let best: Specificity = [-1, -1, -1];
  for (const rule of sheetRules("app/deck-composer.css")) {
    if (!applies(rule, screen)) continue;
    const hits = rule.selectors.filter((s) => !/:hover|::/.test(s) && el.matches(s));
    if (hits.length === 0) continue;
    const weight = hits.map(specificity).reduce((x, y) => (compare(x, y) >= 0 ? x : y));
    const declared = rule.declarations.filter((d) => d.property === property);
    if (declared.length === 0 || compare(weight, best) < 0) continue;
    best = weight;
    value = JSON.stringify(declared[declared.length - 1]!.value);
  }
  return value;
}

describe("the specificity the cascade model uses", () => {
  it.each([
    ["html.layout-deck .a", [0, 2, 1]],
    [".a:not(.b):not([hidden])", [0, 3, 0]],
    [".w :is(.x:not([hidden]), .y)", [0, 3, 0]],
    [".w :where(.x, #y) p", [0, 1, 1]],
  ] as const)("%s is %j", (sel, want) => {
    expect(specificity(sel)).toEqual(want);
  });
});
const shown = (el: Element, screen: Screen): boolean =>
  !(computed(el, "display", screen) ?? "").includes('"none"');

/** A Deck composer's parts placed in a chat area with `classes`, or in the thread panel. */
function partsIn(where: "main" | "call" | "feature" | "thread"): Element[] {
  document.documentElement.classList.add("layout-deck");
  const host = document.createElement("div");
  host.className =
    where === "thread"
      ? "thread-panel-slot"
      : `chat-area${where === "call" ? " chat-area--call-chat" : ""}${where === "feature" ? " feature-view" : ""}`;
  host.innerHTML = `<div class="message-input-wrap"><div class="message-input-box">
    <span class="composer-tag"></span><textarea></textarea>
    <button class="input-btn send-btn btn-primary"></button></div>
    <div class="composer-keys"></div></div>`;
  document.body.append(host);
  return [".composer-tag", ".composer-keys"].map((s) => host.querySelector(s)!);
}

describe("deck-composer.css", () => {
  afterEach(() => {
    for (const el of document.querySelectorAll(".chat-area, .thread-panel-slot")) el.remove();
    useClassic();
  });

  it("shows the tag and footer in the main chat of a tall desktop window", () => {
    const [tag, keys] = partsIn("main");
    expect(shown(tag!, "tall")).toBe(true);
    expect(shown(keys!, "tall")).toBe(true);
    const send = document.querySelector(".send-btn")!;
    expect(computed(send, "background", "tall")).toContain("--accent");
  });

  it("thread composer parts are hidden, as are the call chat's and a feature view's", () => {
    for (const where of ["thread", "call", "feature"] as const) {
      for (const part of partsIn(where)) expect(shown(part, "tall")).toBe(false);
      expect(computed(document.querySelector(".send-btn")!, "background", "tall")).not.toContain(
        "--accent",
      );
      for (const el of document.querySelectorAll(".chat-area, .thread-panel-slot")) el.remove();
    }
  });

  it("Deck phone shows nothing new: composer parts hidden under the phone query", () => {
    useDeckDesktop();
    usePhone();
    const [tag, keys] = partsIn("main");
    expect(shown(tag!, "phone")).toBe(false);
    expect(shown(keys!, "phone")).toBe(false);
    expect(computed(document.querySelector(".send-btn")!, "background", "phone")).not.toContain(
      "--accent",
    );
  });

  it("a short window keeps the tag and drops the footer", () => {
    const [tag, keys] = partsIn("main");
    expect(shown(tag!, "short")).toBe(true);
    expect(shown(keys!, "short")).toBe(false);
  });

  it("no Deck rule changes the wrap's padding; the footer is 20 px tall only in the tall block", () => {
    const rules = sheetRules("app/deck-composer.css");
    const onWrap = rules.filter((r) => r.selectors.some((s) => s.endsWith(".message-input-wrap")));
    expect(onWrap).toEqual([]);
    expect(
      rules.flatMap((r) => r.declarations).some((d) => d.property.startsWith("padding-b")),
    ).toBe(false);
    const heights = rules.filter(
      (r) =>
        r.selectors.some((s) => s.endsWith(".composer-keys")) &&
        r.declarations.some((d) => d.property === "height"),
    );
    expect(heights.map((r) => r.media)).toEqual([TALL]);
    const height = heights[0]!.declarations.find((d) => d.property === "height")!;
    expect(JSON.stringify(height.value)).toContain('"value":20');
  });
});
