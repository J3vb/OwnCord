import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as mocks from "../../helpers/videoGridMocks";
import { useClassic, useDeckDesktop, useDeckPhone } from "../../helpers/layoutMatrix";
import { expectNothingNew, useDeckCallPreview } from "../../helpers/deckGate";
import type {
  GridMusic,
  VideoGridComponent,
} from "../../../src/features/voice/videoGrid/VideoGrid";
import {
  callControls,
  fakeStream,
  makeTileConfig,
  sizeRoot,
  stubPopupOpen,
  useCallGrid,
} from "../../helpers/videoGridHarness";
import { Disposable } from "../../../src/lib/disposable";

vi.mock("@lib/ui/toast", () => mocks.uiToastMock());
vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());

const SELF = 1;
const OTTO = 2;
const KAI = 3;
const SCREEN = OTTO + 1_000_000;
const SELF_SCREEN = SELF + 1_000_000;
const NEW_SELECTORS = ["[data-tile-control='menu']", ".deck-tile-cam"];

const camera = (id: number, name: string) =>
  makeTileConfig({ audioUserId: id, name, isSelf: id === SELF });
const music = (userId: number): GridMusic => ({
  userId,
  name: "Mo",
  listening: false,
  listeners: [],
  volume: () => 100,
  onListen: vi.fn(),
  onStop: vi.fn(),
  onVolume: vi.fn(),
});

const menu = () => document.querySelector<HTMLElement>(".video-tile-menu");
const actions = () =>
  [...menu()!.querySelectorAll<HTMLElement>("[data-action]")].map((m) => m.dataset["action"]);

describe("the Deck tile parts and the '...' menu", () => {
  let container: HTMLDivElement;
  let grid: VideoGridComponent;
  const { root, startCall, startDeckCall, ...call } = useCallGrid();
  const tile = (id: number) =>
    root().querySelector<HTMLElement>(`.video-cell[data-user-id='${id}']`)!;
  const more = (id: number) =>
    tile(id).querySelector<HTMLButtonElement>("[data-tile-control='menu']");

  /** A call with Otto's camera and Kai's camera, sized so it lays out. */
  function deckCall(): void {
    sizeRoot(806, 757);
    startDeckCall();
    grid.addStream(OTTO, "Otto", fakeStream(), camera(OTTO, "Otto"));
    grid.addStream(KAI, "Kai", fakeStream(), camera(KAI, "Kai"));
  }

  async function openFromMore(id: number): Promise<HTMLButtonElement> {
    const btn = more(id)!;
    btn.click();
    await vi.dynamicImportSettled();
    return btn;
  }

  async function openFromRightClick(id: number): Promise<void> {
    tile(id).dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 6 }),
    );
    await vi.dynamicImportSettled();
  }

  beforeEach(() => {
    container = call.container();
    grid = call.grid();
    localStorage.clear();
    document.body.appendChild(container);
  });

  afterEach(() => {
    menu()?.remove();
    container.remove();
    useClassic();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("Classic creates nothing new", () => {
    useClassic();
    useDeckCallPreview();
    sizeRoot(806, 757);
    startCall();
    grid.addStream(OTTO, "Otto", fakeStream(), camera(OTTO, "Otto"));
    expectNothingNew(root(), NEW_SELECTORS);
  });

  it("Deck phone shows nothing new", () => {
    useDeckPhone();
    useDeckCallPreview();
    sizeRoot(806, 757);
    startCall();
    grid.addStream(OTTO, "Otto", fakeStream(), camera(OTTO, "Otto"));
    expectNothingNew(root(), NEW_SELECTORS);
  });

  it("DM call panel: no '...' and no CAM", () => {
    useDeckDesktop();
    useDeckCallPreview();
    grid.setCallbacks({ callControls: callControls() });
    grid.addStream(OTTO, "Otto", fakeStream(), camera(OTTO, "Otto"));
    expectNothingNew(root(), NEW_SELECTORS);
  });

  it("'...' opens the same rows as a right-click, at its own bottom-left", async () => {
    deckCall();
    await openFromRightClick(OTTO);
    const rows = actions();
    menu()!.remove();

    const btn = more(OTTO)!;
    vi.spyOn(btn, "getBoundingClientRect").mockReturnValue({
      left: 120,
      bottom: 64,
      top: 40,
      right: 144,
      width: 24,
      height: 24,
    } as DOMRect);
    await openFromMore(OTTO);
    expect(actions()).toEqual(rows);
    expect(btn.getAttribute("aria-haspopup")).toBe("menu");
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect([menu()!.style.left, menu()!.style.top]).toEqual(["120px", "64px"]);
  });

  it("Escape closes it and keyboard focus is on '...'", async () => {
    deckCall();
    const btn = await openFromMore(OTTO);
    menu()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(menu()).toBeNull();
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(btn);
  });

  it("a click outside closes it and aria-expanded is false", async () => {
    deckCall();
    const btn = await openFromMore(OTTO);
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(menu()).toBeNull();
    expect(btn.getAttribute("aria-expanded")).toBe("false");
  });

  it("your camera with nothing in its menu: aria-expanded stays false", async () => {
    // A full-screen self tile outside the call view: no rows, so no menu.
    const { showSelfTileMenu } = await import("../../../src/features/voice/videoGrid/tileMenu");
    const onOpened = vi.fn();
    const onClosed = vi.fn();
    showSelfTileMenu({ x: 0, y: 0, signal: new AbortController().signal, onOpened, onClosed });
    expect(menu()).toBeNull();
    expect(onOpened).not.toHaveBeenCalled();
    expect(onClosed).not.toHaveBeenCalled();
  });

  it("your camera's '...' under the chrome: Hide my camera is always there, so the menu is never empty", async () => {
    // Under the Deck chrome the call view is on, which always offers Hide my
    // camera: the empty case above cannot arise from "...". The click still
    // runs the whole path: expanded while open, collapsed after.
    deckCall();
    grid.addStream(SELF, "Me", fakeStream(), camera(SELF, "Me"));
    const btn = await openFromMore(SELF);
    expect(actions()).toContain("hide-self");
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    menu()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(menu()).toBeNull();
    expect(btn.getAttribute("aria-expanded")).toBe("false");
  });

  it("your share, avatar tiles and music cards: no '...'", () => {
    deckCall();
    grid.addStream(
      SELF_SCREEN,
      "Me (Screen)",
      fakeStream(),
      makeTileConfig({ isSelf: true, isScreenshare: true, audioUserId: SELF }),
    );
    grid.setPeople([{ userId: 9, label: "Ada", content: document.createElement("div") }]);
    grid.setMusic([music(8)]);
    expect(more(SELF_SCREEN)).toBeNull();
    expect(root().querySelector(".video-cell--avatar [data-tile-control='menu']")).toBeNull();
    expect(root().querySelector(".video-music [data-tile-control='menu']")).toBeNull();
    expect(more(OTTO)).not.toBeNull();
  });

  it("the label follows a rename", () => {
    deckCall();
    expect(more(OTTO)!.getAttribute("aria-label")).toBe("More options for Otto");
    grid.setLabel(OTTO, "Otto", "Otto B");
    expect(more(OTTO)!.getAttribute("aria-label")).toBe("More options for Otto B");
  });

  it("Put on stage / Take off stage under the Deck chrome; Focus / Back to grid in Classic", async () => {
    deckCall();
    await openFromMore(OTTO);
    const focusRow = () => menu()!.querySelector("[data-action='focus']")!.textContent;
    expect(focusRow()).toBe("Put on stage");
    menu()!.querySelector<HTMLElement>("[data-action='focus']")!.click();
    expect(root().classList.contains("video-grid--stage")).toBe(true);
    await openFromMore(OTTO);
    expect(focusRow()).toBe("Take off stage");
    menu()!.remove();

    useClassic();
    grid.setExitVisible(false);
    grid.setExitVisible(true);
    await openFromRightClick(OTTO);
    expect(focusRow()).toBe("Back to grid");
  });

  it("CAM only on camera tiles", () => {
    deckCall();
    grid.addStream(SCREEN, "Otto (Screen)", fakeStream(), {
      ...camera(OTTO, "Otto"),
      isScreenshare: true,
    });
    expect(tile(OTTO).querySelector(".deck-tile-cam")?.textContent).toBe("CAM");
    expect(tile(OTTO).querySelector(".deck-tile-cam")?.getAttribute("aria-hidden")).toBe("true");
    expect(tile(SCREEN).querySelector(".deck-tile-cam")).toBeNull();
  });

  it("a part removed and added again fires its listener once", async () => {
    deckCall();
    grid.setExitVisible(false);
    expect(more(OTTO)).toBeNull();
    grid.setExitVisible(true);
    const open = vi.spyOn(
      (await import("../../../src/features/voice/videoGrid/tileMenu")) as {
        showTileMenu: (...args: unknown[]) => void;
      },
      "showTileMenu",
    );
    await openFromMore(OTTO);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("repeated chrome rebuilds add at most one cleanup to a tile's lasting owners", () => {
    deckCall();
    // Cleanups added per owner across rebuilds; the tiles' listeners outlive
    // them, a bar's owner does not.
    const adds = new Map<Disposable, number>();
    const add = Disposable.prototype.addCleanup;
    vi.spyOn(Disposable.prototype, "addCleanup").mockImplementation(function (
      this: Disposable,
      fn: () => void,
    ) {
      adds.set(this, (adds.get(this) ?? 0) + 1);
      return add.call(this, fn);
    });
    const lasting: Disposable[] = [];
    for (let round = 0; round < 3; round++) {
      const before = new Set(adds.keys());
      grid.setExitVisible(false);
      grid.setExitVisible(true);
      if (round > 0) lasting.push(...[...adds.keys()].filter((d) => before.has(d)));
    }
    expect(more(OTTO)).not.toBeNull();
    for (const owner of new Set(lasting)) expect(adds.get(owner)!).toBeLessThanOrEqual(1);
  });

  it("'...' taken off the page by something else: the redraw's new one replaces its owner", async () => {
    deckCall();
    const stale = more(OTTO)!;
    stale.remove();
    grid.setFocusedTile(KAI);
    expect(more(OTTO)).not.toBeNull();
    expect(more(OTTO)).not.toBe(stale);
    tile(OTTO).appendChild(stale);
    stale.click();
    await vi.dynamicImportSettled();
    expect(menu()).toBeNull();
  });

  it("the chrome drops while a menu '...' opened is up: it closes, aria-expanded false, focus on the grid", async () => {
    deckCall();
    const btn = await openFromMore(OTTO);
    expect(document.activeElement === btn || menu()!.contains(document.activeElement)).toBe(true);
    grid.setExitVisible(false);
    expect(more(OTTO)).toBeNull();
    expect(menu()).toBeNull();
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(root());
  });

  it("the right-click and the hover Pop out still work", async () => {
    deckCall();
    await openFromRightClick(KAI);
    expect(menu()).not.toBeNull();
    menu()!.remove();
    const popup = stubPopupOpen();
    tile(KAI).querySelector<HTMLElement>("[data-tile-control='pip']")!.click();
    expect(tile(KAI).querySelector(".video-popped")).not.toBeNull();
    popup.win.close();
  });

  it("the tile goes while its menu is open from '...': closed, aria-expanded false, focus on the grid", async () => {
    deckCall();
    const btn = await openFromMore(OTTO);
    grid.removeStream(OTTO);
    expect(menu()).toBeNull();
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(root());
  });

  it("a popped-out tile: '...' is inert under the cover and opens the menu again after Bring back", async () => {
    vi.useFakeTimers();
    deckCall();
    stubPopupOpen();
    tile(KAI).querySelector<HTMLElement>("[data-tile-control='pip']")!.click();
    expect(more(KAI)!.closest("[inert]")).not.toBeNull();
    tile(KAI).querySelector<HTMLElement>("[data-tile-control='pop-in']")!.click();
    await vi.advanceTimersByTimeAsync(1000);
    expect(more(KAI)!.closest("[inert]")).toBeNull();
    vi.useRealTimers();
    await openFromMore(KAI);
    expect(menu()).not.toBeNull();
  });
});
