/** Dragging a chat tab along the Command Deck's row (dmTabDrag.ts), through the dock that draws it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDirectDock,
  type DirectDock,
} from "../../../src/features/direct-messages/directDock";
import {
  closeTab,
  movedTo,
  moveTab,
  openTab,
  openTabIds,
  resetOpenTabs,
} from "../../../src/features/direct-messages/dmTabs/openTabs";
import { Disposable } from "../../../src/lib/disposable";
import { setChannelMutesHost } from "../../../src/lib/prefs/channelMutes";
import { addDmToChannelsStore, dmStore, type DmChannel } from "../../../src/stores/dm.store";
import { membersStore, setTyping } from "../../../src/stores/members.store";
import { dmWithUser as dm, resetDmAndUiState } from "../../helpers/dmHarness";
import { resetChannelsState } from "../../helpers/storeSeeds";

const STEP = 204;
const onSelectDm = vi.fn<(dm: DmChannel) => void>();
let owner: Disposable;
let dock: DirectDock;
/** The row's width, given to the ResizeObserver callbacks. */
let resize: ((width: number) => void)[] = [];

const tabEls = (): HTMLElement[] =>
  Array.from(dock.element.querySelectorAll<HTMLElement>(".deck-dm-tab"));
const drawn = (): number[] => tabEls().map((t) => Number(t.dataset.channelId));
const tabEl = (id: number): HTMLElement =>
  tabEls().find((t) => t.dataset.channelId === String(id))!;
const more = (): string | null =>
  dock.element.querySelector(".deck-dm-more:not([hidden]) .deck-dm-more-count")?.textContent ??
  null;

async function settle(): Promise<void> {
  dmStore.flush();
  membersStore.flush();
  await Promise.resolve();
  dmStore.flush();
}

function pointer(type: string, target: EventTarget, x: number, init: PointerEventInit = {}): void {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x,
      clientY: 20,
      ...init,
    }),
  );
}

/** Press the tab 10 px from its left edge. */
function press(id: number): void {
  const at = drawn().indexOf(id) * STEP + 10;
  pointer("pointerdown", tabEl(id).querySelector("[data-testid=deck-dm-tab]")!, at);
}
/** Move the held tab's left edge to `left`. */
const drag = (left: number): void => pointer("pointermove", document, left + 10);
/** Let go over the tab `id`: the browser's click comes before any timer runs. */
function release(id = 1): void {
  pointer("pointerup", document, 0);
  tabEls()
    .find((t) => t.dataset.channelId === String(id))
    ?.querySelector<HTMLElement>("[data-testid=deck-dm-tab]")
    ?.click();
  vi.runAllTimers();
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  localStorage.clear();
  resetDmAndUiState();
  resetChannelsState();
  setChannelMutesHost("a.example");
  resetOpenTabs();
  onSelectDm.mockClear();
  resize = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resize.push((width) =>
          callback(
            [{ contentRect: { width } } as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          ),
        );
      }
      observe(): void {}
      disconnect(): void {}
    },
  );
  // The row starts at x = 0, each tab in its slot.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const slot = this.matches(".deck-dm-tab") ? tabEls().indexOf(this) : 0;
    return new DOMRect(slot * STEP, 0, 200, 40);
  });
  owner = new Disposable();
  dock = createDirectDock({
    options: () => ({
      onSelectDm,
      onNewDm: vi.fn(),
      menu: undefined,
      destinations: undefined,
      onOpenView: vi.fn(),
    }),
    base: () => null,
    owner,
  });
  document.body.appendChild(dock.element);
  dock.setDocked(true);
  const channels = [dm(1), dm(2), dm(3), dm(4)];
  dmStore.setState(() => ({ channels }));
  channels.forEach(addDmToChannelsStore);
  for (const id of [4, 3, 2, 1]) openTab(id);
  await settle();
});

afterEach(() => {
  owner.destroy();
  dock.element.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setChannelMutesHost(null);
  resetOpenTabs();
});

describe("moveTab", () => {
  it("puts a tab in another's place either way, and ignores a tab that is not open", () => {
    expect(movedTo([1, 2, 3, 4], 1, 3)).toEqual([2, 3, 1, 4]);
    expect(movedTo([1, 2, 3, 4], 4, 2)).toEqual([1, 4, 2, 3]);
    for (const [id, target] of [
      [2, 2],
      [9, 1],
      [1, 9],
    ] as const) {
      moveTab(id, target);
      expect(openTabIds()).toEqual([1, 2, 3, 4]);
    }
    moveTab(1, 4);
    // The order is the saved one.
    resetOpenTabs();
    expect(openTabIds()).toEqual([2, 3, 4, 1]);
  });
});

describe("dragging a chat tab", () => {
  it("the others make room while it follows the pointer, and the release keeps the order without opening the chat", async () => {
    press(1);
    drag(250);
    expect(drawn()).toEqual([2, 1, 3, 4]);
    expect(tabEl(1).classList).toContain("dragging");
    expect(tabEl(1).style.transform).toBe(`translateX(${250 - STEP}px)`);
    expect(openTabIds()).toEqual([1, 2, 3, 4]);
    // Past the end it stays in the last place.
    drag(5000);
    expect(drawn()).toEqual([2, 3, 4, 1]);
    expect(tabEl(1).style.transform).toBe("translateX(0px)");

    release();
    expect(onSelectDm).not.toHaveBeenCalled();
    expect(openTabIds()).toEqual([2, 3, 4, 1]);
    await settle();
    expect(drawn()).toEqual([2, 3, 4, 1]);
    expect(dock.element.querySelector(".dragging")).toBeNull();
    expect(tabEl(1).style.transform).toBe("");

    press(1);
    drag(-80);
    release();
    expect(openTabIds()).toEqual([1, 2, 3, 4]);
  });

  it("a small wobble stays a click, and the x is no handle", () => {
    press(1);
    drag(3);
    release();
    expect(onSelectDm).toHaveBeenCalledTimes(1);

    pointer("pointerdown", tabEl(1).querySelector(".deck-dm-tab-close")!, 190);
    drag(400);
    expect(drawn()).toEqual([1, 2, 3, 4]);
    // The next click after a drag is a click again.
    press(1);
    drag(STEP);
    release();
    press(1);
    release();
    expect(onSelectDm).toHaveBeenCalledTimes(2);
  });

  it("goes on when a message or typing rebuilds the held tab, and when a new tab comes in", async () => {
    press(1);
    drag(2 * STEP);
    const before = tabEl(1);
    setTyping(1, 1);
    await settle();
    expect(tabEl(1)).not.toBe(before);
    expect(tabEl(1).classList).toContain("dragging");
    expect(drawn()).toEqual([2, 3, 1, 4]);

    dmStore.setState((s) => ({ channels: [...s.channels, dm(5)] }));
    openTab(5);
    await settle();
    expect(drawn()).toEqual([5, 2, 1, 3, 4]);
    release();
    expect(openTabIds()).toEqual([5, 2, 1, 3, 4]);
  });

  it("ends when the held tab closes, and the rest keeps its order", async () => {
    press(1);
    drag(2 * STEP);
    closeTab(1);
    await settle();
    expect(drawn()).toEqual([2, 3, 4]);
    drag(0);
    release();
    expect(openTabIds()).toEqual([2, 3, 4]);
    expect(dock.element.querySelector(".dragging")).toBeNull();
  });

  it("moves only among the shown tabs: those behind +N stay there", async () => {
    // Two tabs fit beside the +N button.
    for (const fire of resize) fire(2 * STEP + 60);
    await settle();
    expect([drawn(), more()]).toEqual([[1, 2], "+2"]);
    press(1);
    drag(5000);
    expect([drawn(), more()]).toEqual([[2, 1], "+2"]);
    release();
    expect(openTabIds()).toEqual([2, 1, 3, 4]);
  });

  it("Escape puts the tabs back, its release is no click, and the popup's own Escape does not hear it", () => {
    const heard = vi.fn();
    document.body.addEventListener("keydown", heard, { signal: owner.signal });
    press(1);
    drag(2 * STEP);
    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.body.dispatchEvent(esc);
    expect([esc.defaultPrevented, heard.mock.calls.length]).toEqual([true, 0]);
    expect(drawn()).toEqual([1, 2, 3, 4]);
    drag(3 * STEP);
    release();
    expect(onSelectDm).not.toHaveBeenCalled();
    expect([drawn(), openTabIds()]).toEqual([
      [1, 2, 3, 4],
      [1, 2, 3, 4],
    ]);
  });

  it.each([
    ["a pointer cancel", () => pointer("pointercancel", document, 0)],
    ["a move without the button", () => pointer("pointermove", document, 0, { buttons: 0 })],
    ["the window losing the focus", () => window.dispatchEvent(new Event("blur"))],
  ])("%s puts the tabs back", (_name, lose) => {
    press(1);
    drag(2 * STEP);
    lose();
    expect(drawn()).toEqual([1, 2, 3, 4]);
    drag(3 * STEP);
    release();
    expect(openTabIds()).toEqual([1, 2, 3, 4]);
  });

  it("a drag begun on one server is not kept on another", () => {
    setChannelMutesHost("b.example");
    for (const id of [4, 3, 2, 1]) openTab(id);
    setChannelMutesHost("a.example");
    press(1);
    drag(2 * STEP);
    setChannelMutesHost("b.example");
    release();
    expect(openTabIds()).toEqual([1, 2, 3, 4]);
    setChannelMutesHost("a.example");
    expect(openTabIds()).toEqual([1, 2, 3, 4]);
  });
});
