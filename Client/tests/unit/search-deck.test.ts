// The search dropdown in Command Deck on a desktop (searchDeckHead.ts and
// searchGroups.ts through SearchOverlay): what each layout creates, where the
// dropdown hangs, the sort and chips in the head, and the grouped results.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  expectActiveRow,
  loadMoreButton,
  makeOptions,
  makeResult,
  mountOverlay as mountOne,
  pressKey,
  searchInput,
  typeQuery,
  useSearchOverlayEnv,
} from "../helpers/searchOverlayHarness";
import { useClassic, useDeckDesktop } from "../helpers/layoutMatrix";
import { usePhone } from "../helpers/phoneMedia";
import { groupResults } from "../../src/features/navigation/searchGroups";
import type { SearchOverlayOptions } from "../../src/features/navigation/SearchOverlay";
import type { SearchResultItem } from "../../src/lib/types";

/** Give `el` a box, as the browser would lay it out. */
function layOut(el: HTMLElement, left: number, top: number, width: number, height = 28): void {
  el.getBoundingClientRect = () => new DOMRect(left, top, width, height);
}

/** The top-bar button and the chat header box, laid out unless told otherwise. */
function searchBoxes(laidOut = true): { top: HTMLButtonElement; header: HTMLInputElement } {
  const top = document.createElement("button");
  top.className = "deck-search";
  const header = document.createElement("input");
  header.className = "search-input";
  header.dataset["testid"] = "search-input";
  document.body.append(top, header);
  if (laidOut) {
    layOut(top, 300, 4, 400);
    layOut(header, 700, 60, 200);
  }
  return { top, header };
}

/** Every overlay a case mounts, destroyed after it. */
const mounted: Array<ReturnType<typeof mountOne>> = [];
function mountOverlay(...args: Parameters<typeof mountOne>): ReturnType<typeof mountOne> {
  const overlay = mountOne(...args);
  mounted.push(overlay);
  return overlay;
}

const boxOf = (c: HTMLElement): HTMLElement => c.querySelector(".search-overlay-box")!;
const rootOf = (c: HTMLElement): HTMLElement => c.querySelector(".search-overlay")!;
const rowIds = (c: HTMLElement): string[] =>
  [...c.querySelectorAll(".search-result-item")].map((r) => r.getAttribute("data-testid")!);
const sortOptions = (c: HTMLElement): HTMLButtonElement[] => [
  ...c.querySelectorAll<HTMLButtonElement>(".search-deck-sort [role=radio]"),
];

/** Mount with `onSearch` answering `pages` in turn, then search for "game". */
async function searchPages(
  container: HTMLElement,
  pages: Array<{ results: SearchResultItem[]; next_before?: number | null }>,
  extra: Partial<SearchOverlayOptions> = {},
  rest: SearchResultItem[] = [],
): Promise<{ overlay: ReturnType<typeof mountOverlay>; onSearch: ReturnType<typeof vi.fn> }> {
  const onSearch = vi.fn();
  for (const page of pages) onSearch.mockResolvedValueOnce(page);
  onSearch.mockResolvedValue({ results: rest });
  const overlay = mountOverlay(container, makeOptions({ onSearch, ...extra }));
  await typeQuery(searchInput(container), "game");
  return { overlay, onSearch };
}

const general = (id: number): SearchResultItem =>
  makeResult({ message_id: id, channel_id: 1, channel_name: "general" });
const night = (id: number): SearchResultItem =>
  makeResult({ message_id: id, channel_id: 2, channel_name: "game-night" });

describe("the Deck search dropdown", () => {
  let container: HTMLDivElement;
  useSearchOverlayEnv((c) => (container = c));

  afterEach(() => {
    for (const overlay of mounted.splice(0)) overlay.destroy?.();
    useClassic();
    vi.unstubAllGlobals();
    for (const el of document.querySelectorAll(".deck-search, [data-testid='search-input']")) {
      el.remove();
    }
  });

  function expectNothingNew(): void {
    expect(rootOf(container).classList.contains("search-deck")).toBe(false);
    expect(container.querySelector(".search-deck-head")).toBeNull();
    expect(boxOf(container).style.top).toBe("");
  }

  it("Classic creates nothing new", async () => {
    useClassic();
    searchBoxes();
    await searchPages(container, [{ results: [general(1), night(2), general(3)] }]);
    expectNothingNew();
    expect(container.querySelector(".search-group")).toBeNull();
    expect(rowIds(container)).toEqual(["search-result-0", "search-result-1", "search-result-2"]);
  });

  it("Deck phone shows nothing new", () => {
    useDeckDesktop();
    usePhone();
    searchBoxes();
    mountOverlay(container);
    expectNothingNew();
  });

  it("Deck passes sort; Classic calls onSearch with four arguments", async () => {
    useClassic();
    const classic = await searchPages(container, []);
    expect(classic.onSearch.mock.calls[0]).toHaveLength(4);
    classic.overlay.destroy?.();

    useDeckDesktop();
    const deck = await searchPages(container, []);
    expect(deck.onSearch).toHaveBeenCalledWith(
      "game",
      undefined,
      expect.any(AbortSignal),
      undefined,
      "recent",
    );
  });

  it("groups results by channel, in the order each channel first appears", async () => {
    useDeckDesktop();
    await searchPages(container, [{ results: [general(1), night(2), general(3), night(4)] }]);
    const groups = [...container.querySelectorAll(".search-group")];
    expect(groups.map((g) => g.getAttribute("role"))).toEqual(["group", "group"]);
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual([
      "#general, 2 of these results",
      "#game-night, 2 of these results",
    ]);
    expect(groups[0]!.querySelector(".search-group-head")!.getAttribute("aria-hidden")).toBe(
      "true",
    );
    // Painted order: 1, 3 under #general, then 2, 4; ids follow it.
    const ids = [...container.querySelectorAll(".search-result-item")].map(
      (r) => r.querySelector(".search-result-channel")!.textContent,
    );
    expect(ids).toEqual(["#general", "#general", "#game-night", "#game-night"]);
    expect(rowIds(container)).toEqual([0, 1, 2, 3].map((i) => `search-result-${i}`));
    expect(groupResults([general(1), night(2), general(3)]).map((r) => r.message_id)).toEqual([
      1, 3, 2,
    ]);
  });

  it("merge keeps groups; arrow keys follow painted order", async () => {
    useDeckDesktop();
    const onSelectResult = vi.fn();
    await searchPages(
      container,
      [
        { results: [general(10), night(9)], next_before: 9 },
        { results: [night(8), general(7)], next_before: null },
      ],
      { onSelectResult },
    );
    const input = searchInput(container);
    pressKey(input, "ArrowDown");
    expectActiveRow(container, 1); // #game-night 9
    loadMoreButton(container).click();
    await vi.advanceTimersByTimeAsync(0);

    // 7 joins #general and 8 joins #game-night; 9 is still the highlighted row.
    const groups = [...container.querySelectorAll(".search-group")];
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.querySelectorAll(".search-result-item").length)).toEqual([2, 2]);
    expectActiveRow(container, 2);
    pressKey(input, "ArrowDown");
    pressKey(input, "Enter");
    expect(onSelectResult).toHaveBeenLastCalledWith(expect.objectContaining({ message_id: 8 }));
    pressKey(input, "ArrowUp");
    pressKey(input, "ArrowUp");
    pressKey(input, "Enter");
    expect(onSelectResult).toHaveBeenLastCalledWith(expect.objectContaining({ message_id: 7 }));
  });

  it("a relevance reply with no cursor shows no Load more", async () => {
    useDeckDesktop();
    const { onSearch } = await searchPages(container, [
      { results: [general(1)], next_before: 1 },
      { results: [general(1)] },
    ]);
    expect(loadMoreButton(container).style.display).toBe("block");

    sortOptions(container)[1]!.click();
    await vi.advanceTimersByTimeAsync(500);
    expect(onSearch).toHaveBeenLastCalledWith(
      "game",
      undefined,
      expect.any(AbortSignal),
      undefined,
      "relevance",
    );
    expect(loadMoreButton(container).style.display).toBe("none");
  });

  it("a full page of best matches says it stops there", async () => {
    useDeckDesktop();
    const full = Array.from({ length: 50 }, (_, i) => general(i + 1));
    await searchPages(container, [{ results: [general(1)], next_before: 1 }, { results: full }]);
    const status = (): string =>
      container.querySelector<HTMLElement>(".search-overlay-status")?.textContent ?? "";
    expect(status()).toBe("");

    sortOptions(container)[1]!.click();
    await vi.advanceTimersByTimeAsync(500);
    expect(status()).toBe("Showing the best 50 matches. Add words or a filter to narrow it down.");
  });

  it("opens under the chat header box when opened from it", () => {
    useDeckDesktop();
    const { header } = searchBoxes();
    header.focus();
    mountOverlay(container);
    expect(rootOf(container).classList.contains("search-deck-drop")).toBe(true);
    // 640 wide (the minimum) under the 200 px box at 700-900, pushed in from
    // the right edge of the 1024 px window; the top is under the box.
    expect(boxOf(container).style).toMatchObject({ left: "376px", top: "98px", width: "640px" });
  });

  it("opens under the top-bar button when opened from it", () => {
    useDeckDesktop();
    const { top } = searchBoxes();
    top.focus();
    mountOverlay(container);
    expect(boxOf(container).style).toMatchObject({ left: "180px", top: "42px" });
  });

  it("Ctrl+F with focus in the list anchors to the chat header box", () => {
    useDeckDesktop();
    searchBoxes();
    const row = document.createElement("div");
    row.tabIndex = 0;
    container.append(row);
    row.focus();
    mountOverlay(container);
    expect(boxOf(container).style.top).toBe("98px");
  });

  it("no laid-out anchor opens centred", () => {
    useDeckDesktop();
    searchBoxes(false);
    mountOverlay(container);
    expect(rootOf(container).classList.contains("search-deck-drop")).toBe(false);
    expect(boxOf(container).style.top).toBe("");
    expect(container.querySelector(".search-deck-head")).not.toBeNull();
  });

  it("close returns focus to the top-bar button", () => {
    useDeckDesktop();
    const { top } = searchBoxes();
    top.focus();
    const overlay = mountOverlay(container);
    searchInput(container).focus();
    overlay.destroy?.();
    expect(document.activeElement).toBe(top);
  });

  it("close returns focus to the chat header box, if it is still in the page", () => {
    useDeckDesktop();
    const { header } = searchBoxes();
    header.focus();
    const overlay = mountOverlay(container);
    searchInput(container).focus();
    overlay.destroy?.();
    expect(document.activeElement).toBe(header);

    header.focus();
    const again = mountOverlay(container);
    searchInput(container).focus();
    header.remove();
    again.destroy?.();
    expect(document.activeElement).not.toBe(header);
  });

  it("the sort control is a radiogroup: all four arrows move the choice; Up and Down in the field still move the list", async () => {
    useDeckDesktop();
    await searchPages(container, [], {}, [general(1), general(2)]);
    const group = container.querySelector(".search-deck-sort")!;
    expect(group.getAttribute("role")).toBe("radiogroup");
    const [newest, best] = sortOptions(container);
    expect([newest!.tabIndex, best!.tabIndex]).toEqual([0, -1]);
    newest!.focus();
    for (const [key, on] of [
      ["ArrowRight", best],
      ["ArrowDown", newest],
      ["ArrowLeft", best],
      ["ArrowUp", newest],
    ] as const) {
      pressKey(document.activeElement!, key);
      expect(on!.getAttribute("aria-checked"), key).toBe("true");
      expect(document.activeElement).toBe(on);
    }
    const input = searchInput(container);
    input.focus();
    await vi.advanceTimersByTimeAsync(500);
    pressKey(input, "ArrowDown");
    expectActiveRow(container, 1);
    expect(newest!.getAttribute("aria-checked")).toBe("true");
  });

  it("each chip is a named button in Tab order and adds its word to the query", () => {
    useDeckDesktop();
    mountOverlay(container, makeOptions({ currentChannelId: 1 }));
    const chips = [...container.querySelectorAll<HTMLButtonElement>(".search-deck-chip")];
    expect(chips.map((c) => c.getAttribute("aria-label"))).toEqual([
      "Add from: filter",
      "Add in: filter",
      "Add has: filter",
      "Add before: filter",
    ]);
    for (const chip of chips) {
      expect(chip.tagName).toBe("BUTTON");
      expect(chip.tabIndex).toBe(0);
    }
    // The scope control moved into the head, before the chips.
    const head = container.querySelector(".search-deck-head")!;
    expect(head.querySelector("[data-testid='search-scope']")).not.toBeNull();
    const input = searchInput(container);
    input.value = "game";
    chips[0]!.click();
    chips[2]!.click();
    expect(input.value).toBe("game from: has:");
    expect(document.activeElement).toBe(input);
  });

  it("a chip searches the new query at once, so the old rows do not stay", async () => {
    useDeckDesktop();
    const { onSearch } = await searchPages(container, [{ results: [general(1)] }]);
    expect(rowIds(container)).toEqual(["search-result-0"]);
    container.querySelectorAll<HTMLButtonElement>(".search-deck-chip")[2]!.click();
    await vi.advanceTimersByTimeAsync(500);
    expect(onSearch).toHaveBeenLastCalledWith(
      "game has:",
      undefined,
      expect.any(AbortSignal),
      undefined,
      "recent",
    );
    expect(rowIds(container)).toEqual([]);
  });

  it("leaving Deck while open closes the dropdown", async () => {
    useDeckDesktop();
    const { top } = searchBoxes();
    top.focus();
    const onClose = vi.fn();
    mountOverlay(container, makeOptions({ onClose }));
    useClassic();
    await vi.advanceTimersByTimeAsync(0);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("a resize with no laid-out anchor leaves the dropdown where it was", () => {
    useDeckDesktop();
    const { top } = searchBoxes();
    top.focus();
    mountOverlay(container);
    expect(boxOf(container).style.top).toBe("42px");
    layOut(top, 0, 0, 0, 0);
    window.dispatchEvent(new Event("resize"));
    expect(boxOf(container).style).toMatchObject({ left: "180px", top: "42px" });
  });

  it("a phone flip closes the dropdown", () => {
    useDeckDesktop();
    const onClose = vi.fn();
    mountOverlay(container, makeOptions({ onClose }));
    usePhone();
    window.dispatchEvent(new Event("resize"));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
