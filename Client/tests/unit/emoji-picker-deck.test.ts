// The composer's expression popup in Command Deck on a desktop: placed above
// the emoji button with an arrow, and the emoji picker's section counter and
// footer. Classic and a Deck phone create none of it.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useMountContainer } from "../helpers/mountContainer";
import { useClassic, useDeckDesktop } from "../helpers/layoutMatrix";
import { usePhone } from "../helpers/phoneMedia";
import { createMessageInput } from "../helpers/messageInputApi";
import { stubGifApi as gifApi } from "../helpers/messageInputHarness";
import { createEmojiPicker } from "../../src/features/messaging/EmojiPicker";
import { loadEmojiCatalog } from "../../src/features/messaging/emojiCatalog";
import { emojiName } from "../../src/features/messaging/emojiPickerDeck";
import { keyChip } from "../../src/lib/ui/keyChip";
import * as deckPopupModule from "../../src/features/messaging/composer/expressionPopupDeck";
import {
  createDeckPopupLoader,
  DECK_LOAD_CAP_MS,
} from "../../src/features/messaging/composer/expressionPopupDeckLoad";

const DECK_PARTS = ".xp-deck, .deck-pop, .ep-deck, .ep-deck-footer, .ep-deck-count";

async function open(btn: HTMLButtonElement): Promise<HTMLElement> {
  btn.click();
  await vi.dynamicImportSettled();
  return document.querySelector<HTMLElement>(".expression-popup")!;
}

const cell = (root: HTMLElement, emoji: string): HTMLElement =>
  [...root.querySelectorAll<HTMLElement>(".ep-emoji")].find((c) => c.dataset.emoji === emoji)!;

describe("the Deck emoji picker", () => {
  let container: HTMLDivElement;
  let comp: ReturnType<typeof createMessageInput> | null = null;
  const pickers: Array<{ destroy(): void }> = [];

  beforeAll(async () => {
    await loadEmojiCatalog();
  });

  useMountContainer(
    (c) => {
      container = c;
    },
    () => {
      comp?.destroy?.();
      comp = null;
      for (const p of pickers.splice(0)) p.destroy();
    },
  );

  afterEach(() => {
    useClassic();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  /** Mount the composer with the emoji button at `top` px, 30 x 28 px, or with no box. */
  function mount(top: number | null = 700): HTMLButtonElement {
    comp = createMessageInput({
      channelId: 1,
      channelName: "general",
      gifApi,
      onSend: vi.fn(),
      onTyping: vi.fn(),
    });
    comp.mount(container);
    const btn = container.querySelector<HTMLButtonElement>(".emoji-btn")!;
    const box = top === null ? new DOMRect(0, 0, 0, 0) : new DOMRect(900, top, 30, 28);
    vi.spyOn(btn, "getBoundingClientRect").mockReturnValue(box);
    return btn;
  }

  function picker(deckFooter?: boolean): HTMLElement {
    const made = createEmojiPicker({
      onSelect: vi.fn(),
      onClose: vi.fn(),
      customEmoji: [{ shortcode: "wave", url: "/w.png" }],
      ...(deckFooter === undefined ? {} : { deckFooter }),
    });
    pickers.push(made);
    container.appendChild(made.element);
    return made.element;
  }

  describe("C1", () => {
    it("Classic creates nothing new", async () => {
      useClassic();
      const popup = await open(mount());
      expect(popup.querySelector(".emoji-picker")).not.toBeNull();
      expect(document.querySelectorAll(DECK_PARTS)).toHaveLength(0);
      expect(popup.style.left).toBe("");
    });

    it("Deck phone shows nothing new", async () => {
      useDeckDesktop();
      usePhone();
      const popup = await open(mount());
      expect(popup.classList.contains("in-sheet")).toBe(true);
      expect(popup.querySelector(".emoji-picker")).not.toBeNull();
      expect(document.querySelectorAll(DECK_PARTS)).toHaveLength(0);
    });

    it("Deck desktop places the popup over the emoji button with the footer", async () => {
      useDeckDesktop();
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(392);
      const popup = await open(mount());
      expect(popup.classList.contains("xp-deck")).toBe(true);
      expect(popup.classList.contains("deck-pop")).toBe(true);
      // Centred on the button (915) where the 1024 px window allows: pushed in to 624.
      expect(popup.style.left).toBe("624px");
      expect(popup.style.bottom).toBe(`${window.innerHeight - 700 + 10}px`);
      expect(popup.style.getPropertyValue("--deck-pop-arrow")).toBe("291px");
      expect(popup.querySelector("[data-testid='emoji-footer']")).not.toBeNull();
    });

    it("an emoji button with no box opens as today, with no arrow", async () => {
      useDeckDesktop();
      const popup = await open(mount(null));
      expect(popup.classList.contains("xp-deck")).toBe(true);
      expect(popup.classList.contains("deck-pop")).toBe(false);
      expect(popup.style.left).toBe("");
      expect(popup.style.getPropertyValue("--deck-pop-arrow")).toBe("");
    });
  });

  it("first open is placed by the Deck code", async () => {
    useDeckDesktop();
    const btn = mount();
    // Pointing at the button loads the placement before the click.
    btn.dispatchEvent(new Event("pointerenter"));
    await vi.dynamicImportSettled();
    btn.click();
    const popup = document.querySelector<HTMLElement>(".expression-popup")!;
    expect(popup.classList.contains("deck-pop")).toBe(true);
    expect(popup.style.left).not.toBe("");
    expect(popup.style.opacity).toBe("");
  });

  it("warms up only in Deck on a desktop, once", () => {
    const load = vi.fn(() => new Promise<typeof deckPopupModule>(() => {}));
    const btn = document.createElement("button");
    const scope = new AbortController();
    createDeckPopupLoader(load).warmOn([btn, null], scope.signal);
    useClassic();
    btn.dispatchEvent(new Event("pointerenter"));
    expect(load).not.toHaveBeenCalled();
    useDeckDesktop();
    btn.dispatchEvent(new Event("pointerenter"));
    btn.dispatchEvent(new Event("focus"));
    expect(load).toHaveBeenCalledOnce();
    scope.abort();
  });

  it("an open before the load stays transparent at most the cap", () => {
    vi.useFakeTimers();
    try {
      const loader = createDeckPopupLoader(() => new Promise(() => {}));
      const popup = document.createElement("div");
      loader.open(popup, document.createElement("button"), new AbortController().signal, vi.fn());
      expect(popup.style.opacity).toBe("0");
      vi.advanceTimersByTime(DECK_LOAD_CAP_MS);
      expect(popup.style.opacity).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed load shows the popup where it sits today and is tried again", async () => {
    const load = vi
      .fn<() => Promise<typeof deckPopupModule>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(deckPopupModule);
    const loader = createDeckPopupLoader(load);
    const popup = document.createElement("div");
    const scope = new AbortController();
    const signal = scope.signal;
    loader.open(popup, document.createElement("button"), signal, vi.fn());
    await vi.waitFor(() => expect(popup.style.opacity).toBe(""));
    expect(popup.className).toBe("");
    loader.open(popup, document.createElement("button"), signal, vi.fn());
    await vi.waitFor(() => expect(popup.classList.contains("xp-deck")).toBe(true));
    expect(load).toHaveBeenCalledTimes(2);
    scope.abort();
  });

  it("a popup closed before its Deck module loads is left alone", () => {
    useDeckDesktop();
    const popup = document.createElement("div");
    const close = vi.fn();
    deckPopupModule.openDeckExpressionPopup(
      popup,
      document.createElement("button"),
      AbortSignal.abort(),
      close,
    );
    expect(popup.className).toBe("");
    usePhone();
    window.dispatchEvent(new Event("resize"));
    expect(close).not.toHaveBeenCalled();
  });

  it("the reaction and profile pickers create no footer", () => {
    useDeckDesktop();
    expect(picker().querySelector(".ep-deck-footer")).toBeNull();
    // Only the composer's popup asks for the footer.
    const src = join(__dirname, "../../src");
    const files = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .filter((f) => readFileSync(join(src, f), "utf8").includes("deckFooter:"))
      .map((f) => relative(src, join(src, f)).replaceAll("\\", "/"));
    expect(files).toEqual(["features/messaging/composer/inputPopups.ts"]);
  });

  it("the footer follows pointer and keyboard focus", () => {
    useDeckDesktop();
    const root = picker(true);
    const name = root.querySelector("[data-testid='emoji-footer-name']")!;
    cell(root, "😀").dispatchEvent(new Event("pointerover", { bubbles: true }));
    expect(name.textContent).toBe(":grinning:");
    expect(root.querySelector(".ep-deck-preview")!.childNodes).toHaveLength(1);
    cell(root, ":wave:").dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(name.textContent).toBe(":wave:");
    const chip = root.querySelector(".ep-deck-footer .kbd")!;
    expect(chip.getAttribute("aria-hidden")).toBe("true");
    expect(chip.textContent).toBe("Enter");
  });

  it("names an emoji by its first shortcode, a toned one too, else by itself", () => {
    expect(emojiName("😀")).toBe(":grinning:");
    expect(emojiName("👍🏽")).toBe(emojiName("👍"));
    expect(emojiName(":wave:")).toBe(":wave:");
    expect(emojiName("x")).toBe("x");
    expect(keyChip("Esc").outerHTML).toBe('<span class="kbd" aria-hidden="true">Esc</span>');
  });

  it("the counter follows the scrolled category", () => {
    useDeckDesktop();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    const scroll = (top: number): void => {
      area.scrollTop = top;
      area.dispatchEvent(new Event("scroll"));
      for (const cb of frames.splice(0)) cb(0);
    };
    // Each heading sits 100 px under the one before it.
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      const labels = [...(this.parentElement?.querySelectorAll(".ep-category-label") ?? [])];
      return labels.indexOf(this) * 100;
    });
    const root = picker(true);
    const area = root.querySelector<HTMLElement>(".ep-scroll")!;
    // jsdom does not lay out, so it cannot scroll: hold the position here.
    Object.defineProperty(area, "scrollTop", { value: 0, writable: true });
    const counted = (): string | undefined =>
      root.querySelector(".ep-deck-count")?.parentElement?.getAttribute("data-category") ??
      undefined;
    scroll(0);
    // Server first: its own size, not a place among the groups.
    expect(counted()).toBe("emoji.category.server");
    expect(root.querySelector(".ep-deck-count")!.textContent).toBe("1");
    scroll(150);
    expect(counted()).toBe("emoji.category.smileys");
    expect(root.querySelector(".ep-deck-count")!.textContent).toBe("1 / 9");
    scroll(350);
    expect(root.querySelector(".ep-deck-count")!.textContent).toBe("3 / 9");
    expect(root.querySelectorAll(".ep-deck-count")).toHaveLength(1);
  });

  describe("edge cases", () => {
    it("phone flip closes the Deck popup", async () => {
      useDeckDesktop();
      await open(mount());
      expect(document.querySelector(".expression-popup.xp-deck")).not.toBeNull();
      usePhone();
      window.dispatchEvent(new Event("resize"));
      expect(document.querySelector(".expression-popup")).toBeNull();
    });

    it("short window: capped, scrolls, arrow kept", async () => {
      useDeckDesktop();
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(392);
      const popup = await open(mount(200));
      // 200 px above the button, less the gap (10) and the window edge (8).
      expect(popup.style.maxHeight).toBe("182px");
      expect(popup.classList.contains("deck-pop")).toBe(true);
      expect(popup.style.getPropertyValue("--deck-pop-arrow")).toBe("291px");
    });
  });
});
