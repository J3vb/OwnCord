import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as mocks from "../../helpers/videoGridMocks";
import { usePhone } from "../../helpers/phoneMedia";
import { useClassic, useDeckDesktop } from "../../helpers/layoutMatrix";
import { expectNothingNew, useDeckCallPreview } from "../../helpers/deckGate";
import { clearHost, hostAndroidApp } from "../../helpers/androidHost";
import type {
  TileConfig,
  VideoGridComponent,
  CallState,
} from "../../../src/features/voice/videoGrid/VideoGrid";
import {
  SCREEN_TILE,
  fakeStream,
  flipPhone,
  phoneMedia,
  makeTileConfig,
  screenTileConfig,
  stubPopupOpen,
  tileLookups,
  useVideoGridHarness,
  viewButton,
  viewMenuRow,
} from "../../helpers/videoGridHarness";

vi.mock("@lib/ui/toast", () => mocks.uiToastMock());
vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());

const NEW_SELECTORS = [
  ".video-grid__strip",
  ".video-grid__layout",
  ".video-grid__live",
  ".video-grid--stage",
];

const CAMERA = 3;
const SELF_CAMERA = 1;
const SELF_SCREEN = 1 + 1_000_000;
const OTHER_SCREEN = 4 + 1_000_000;

const camera = (): TileConfig => makeTileConfig({ audioUserId: CAMERA, name: "kai" });
const jonasScreen = (): TileConfig => ({ ...screenTileConfig(), name: "jonas" });
const otherScreen = (): TileConfig => ({
  isSelf: false,
  audioUserId: 4,
  isScreenshare: true,
  name: "sam",
});
const selfCamera = (): TileConfig => ({
  isSelf: true,
  audioUserId: 1,
  isScreenshare: false,
});
const selfScreen = (): TileConfig => ({ isSelf: true, audioUserId: 1, isScreenshare: true });

const controls = () => ({
  onMuteToggle: vi.fn(),
  onDeafenToggle: vi.fn(),
  onLeave: vi.fn(),
});

const CALM: CallState = { muted: false, deafened: false, listenOnly: false };

describe("the Deck call view's status strip", () => {
  let container: HTMLDivElement;
  let grid: VideoGridComponent;
  const { cell, control } = tileLookups(() => container);

  useVideoGridHarness((c, g) => {
    container = c;
    grid = g;
  });

  /** The grid root, wherever it is: a popped-out call takes it to its window. */
  let poppedRoot: HTMLElement | null = null;
  const root = () =>
    poppedRoot ??
    container.querySelector<HTMLElement>("[data-testid='video-grid']") ??
    document.querySelector<HTMLElement>("[data-testid='video-grid']")!;
  const strip = () => root().querySelector<HTMLElement>(":scope > .video-grid__strip")!;
  const radio = (value: "stage" | "grid") =>
    strip().querySelector<HTMLButtonElement>(`[role='radio'][value='${value}']`)!;
  const stripButton = (name: string) =>
    strip().querySelector<HTMLButtonElement>(`[data-grid-control='${name}']`)!;
  const live = () => strip().querySelector<HTMLElement>(".video-grid__live")!;
  const liveText = () => (live().hidden ? null : live().textContent?.replace(/^LIVE/, ""));
  const focusedTiles = () =>
    [...root().querySelectorAll<HTMLElement>(".video-cell.focused")].map((el) =>
      Number(el.dataset["userId"]),
    );
  const stageDisabled = () => radio("stage").getAttribute("aria-disabled") === "true";
  const key = (k: string) =>
    radio("grid")
      .closest("[role='radiogroup']")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));

  function startCall(onExitGrid: (() => void) | null = vi.fn()) {
    grid.setCallbacks({ callControls: controls(), ...(onExitGrid ? { onExitGrid } : {}) });
    grid.setExitVisible(true);
  }

  function startDeckCall(onExitGrid: (() => void) | null = vi.fn()) {
    useDeckDesktop();
    useDeckCallPreview();
    startCall(onExitGrid);
  }

  beforeEach(() => {
    localStorage.clear();
    document.body.appendChild(container);
  });

  afterEach(() => {
    poppedRoot = null;
    container.remove();
    useClassic();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("Classic creates nothing new", () => {
    useClassic();
    useDeckCallPreview();
    startCall();
    grid.addStream(SCREEN_TILE, "jonas", fakeStream(), jonasScreen());
    expectNothingNew(root(), NEW_SELECTORS);
  });

  it("Deck phone shows nothing new", () => {
    useDeckDesktop();
    usePhone();
    useDeckCallPreview();
    startCall();
    grid.addStream(SCREEN_TILE, "jonas", fakeStream(), jonasScreen());
    expectNothingNew(root(), NEW_SELECTORS);
  });

  it("is the call view's one view bar: a named group with the layout, Chat, View and Pop out call", () => {
    startDeckCall();
    expect(root().querySelectorAll(":scope > .video-grid__views")).toHaveLength(1);
    expect(strip().getAttribute("role")).toBe("group");
    expect(strip().getAttribute("aria-label")).toBe("Call");
    const group = strip().querySelector("[role='radiogroup']")!;
    expect(group.getAttribute("aria-label")).toBe("Call layout");
    expect(stripButton("chat").getAttribute("aria-label")).toBe("Show chat");
    expect(stripButton("chat").textContent).toBe("Chat");
    expect(viewButton(root()).querySelector("svg")!.getAttribute("data-icon")).toBe("chevron-down");
    expect(stripButton("popout").getAttribute("aria-label")).toBe("Pop out call");
    expect(stripButton("popout").textContent).toBe("Pop out call");
  });

  it("has no Pop out call in the Android app", () => {
    hostAndroidApp();
    try {
      startDeckCall();
      expect(strip().querySelector("[data-grid-control='popout']")).toBeNull();
    } finally {
      clearHost();
    }
  });

  describe("the LIVE line", () => {
    it.each<[string, [number, string, boolean, TileConfig][], string | null]>([
      ["nobody shares", [[CAMERA, "kai", true, camera()]], null],
      [
        "one remote sharer",
        [[SCREEN_TILE, "jonas (Screen)", true, jonasScreen()]],
        "jonas is sharing their screen",
      ],
      [
        "only you",
        [[SELF_SCREEN, "Your Screen", true, selfScreen()]],
        "You are sharing your screen",
      ],
      [
        "two remote sharers",
        [
          [SCREEN_TILE, "jonas (Screen)", true, jonasScreen()],
          [OTHER_SCREEN, "sam (Screen)", true, otherScreen()],
        ],
        "jonas and 1 more are sharing",
      ],
      [
        "you and two remote sharers",
        [
          [SELF_SCREEN, "Your Screen", true, selfScreen()],
          [SCREEN_TILE, "jonas (Screen)", true, jonasScreen()],
          [OTHER_SCREEN, "sam (Screen)", true, otherScreen()],
        ],
        "jonas and 2 more are sharing",
      ],
      [
        "one remote share offered and not watched",
        [[SCREEN_TILE, "jonas (Screen)", false, jonasScreen()]],
        "jonas is sharing their screen",
      ],
    ])("%s", (_name, tiles, expected) => {
      startDeckCall();
      for (const [id, label, watched, config] of tiles) {
        grid.addStream(id, label, watched ? fakeStream() : null, config);
      }
      expect(liveText()).toBe(expected);
    });
  });

  describe("Stage's tile", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      stubPopupOpen();
    });

    it("is the watched share over a camera", () => {
      startDeckCall();
      grid.addStream(CAMERA, "kai", fakeStream(), camera());
      grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
      radio("stage").click();
      expect(focusedTiles()).toEqual([SCREEN_TILE]);
      expect(radio("stage").getAttribute("aria-checked")).toBe("true");
    });

    it("is the camera when the share is stopped", () => {
      startDeckCall();
      grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
      grid.addStream(CAMERA, "kai", fakeStream(), camera());
      control(SCREEN_TILE, "stop").click();
      radio("stage").click();
      expect(focusedTiles()).toEqual([CAMERA]);
    });

    it("is your camera when the only share is popped out", () => {
      startDeckCall();
      grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
      grid.addStream(SELF_CAMERA, "You", fakeStream(), selfCamera());
      control(SCREEN_TILE, "pip").click();
      radio("stage").click();
      expect(focusedTiles()).toEqual([SELF_CAMERA]);
    });

    it("is none when Show my camera hides your camera", () => {
      startDeckCall();
      grid.addStream(SELF_CAMERA, "You", fakeStream(), selfCamera());
      expect(stageDisabled()).toBe(false);
      viewMenuRow(root(), "selfCamera")!.click();
      expect(cell(SELF_CAMERA).hidden).toBe(true);
      expect(stageDisabled()).toBe(true);
    });

    it("is none for your own share alone, and with no tile at all", () => {
      startDeckCall();
      expect(stageDisabled()).toBe(true);
      grid.addStream(SELF_SCREEN, "Your Screen", fakeStream(), selfScreen());
      expect(stageDisabled()).toBe(true);
      radio("stage").click();
      expect(focusedTiles()).toEqual([]);
    });
  });

  it("a tile focused before it arrives: Grid is checked until it arrives", () => {
    startDeckCall();
    grid.setFocusedTile(SCREEN_TILE);
    expect(radio("grid").getAttribute("aria-checked")).toBe("true");
    grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
    expect(radio("stage").getAttribute("aria-checked")).toBe("true");
    expect(radio("stage").tabIndex).toBe(0);
    expect(radio("grid").tabIndex).toBe(-1);
  });

  it("Grid cancels a tile focus still waiting for its tile", () => {
    startDeckCall();
    grid.setFocusedTile(SCREEN_TILE);
    radio("grid").click();
    expect(grid.getFocusedTileId()).toBeNull();
    grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
    expect(focusedTiles()).toEqual([]);
    expect(radio("grid").getAttribute("aria-checked")).toBe("true");
  });

  it("a watched share that ends clears the LIVE line and Stage at once, under its ended cover", () => {
    vi.useFakeTimers();
    startDeckCall();
    grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
    expect(liveText()).toBe("jonas is sharing their screen");
    expect(stageDisabled()).toBe(false);
    grid.removeStream(SCREEN_TILE);
    expect(cell(SCREEN_TILE).querySelector(".video-ended")).not.toBeNull();
    expect(liveText()).toBeNull();
    expect(stageDisabled()).toBe(true);
  });

  it("Stage unavailable: aria-disabled, skipped by the arrows, aria-describedby on the hint", () => {
    startDeckCall();
    const stage = radio("stage");
    expect(stage.getAttribute("aria-disabled")).toBe("true");
    const hint = root().querySelector(`#${stage.getAttribute("aria-describedby")}`)!;
    expect(hint.textContent).toBe("Watch a stream or show your camera to use Stage");
    expect(stage.title).toBe(hint.textContent);
    radio("grid").focus();
    for (const k of ["ArrowRight", "ArrowLeft", "Home", "End"]) {
      key(k);
      expect(document.activeElement).toBe(radio("grid"));
      expect(radio("grid").getAttribute("aria-checked")).toBe("true");
    }
    grid.addStream(CAMERA, "kai", fakeStream(), camera());
    expect(stage.hasAttribute("aria-disabled")).toBe(false);
    expect(stage.hasAttribute("aria-describedby")).toBe(false);
    expect(stage.hasAttribute("title")).toBe(false);
  });

  it("watch, stop watching, tile pop-out, bring back and a stream arriving each flip Stage's aria-disabled", () => {
    vi.useFakeTimers();
    stubPopupOpen();
    startDeckCall();
    grid.addStream(SCREEN_TILE, "jonas (Screen)", null, jonasScreen());
    expect(stageDisabled()).toBe(true);
    grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
    expect(stageDisabled()).toBe(false);
    control(SCREEN_TILE, "stop").click();
    expect(stageDisabled()).toBe(true);
    control(SCREEN_TILE, "watch").click();
    expect(stageDisabled()).toBe(false);
    control(SCREEN_TILE, "pip").click();
    expect(stageDisabled()).toBe(true);
    control(SCREEN_TILE, "pop-in").click();
    expect(stageDisabled()).toBe(false);
  });

  it("clicking a tile that is not a candidate focuses it: Stage is checked and not aria-disabled", () => {
    startDeckCall();
    grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
    grid.addStream(CAMERA, "kai", fakeStream(), camera());
    control(CAMERA, "select").click();
    expect(focusedTiles()).toEqual([CAMERA]);
    expect(radio("stage").getAttribute("aria-checked")).toBe("true");
    expect(stageDisabled()).toBe(false);
  });

  it("Space on a checked Stage does nothing", () => {
    startDeckCall();
    grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
    grid.addStream(CAMERA, "kai", fakeStream(), camera());
    control(CAMERA, "select").click();
    const stage = radio("stage");
    stage.focus();
    const observer = new MutationObserver(() => {});
    observer.observe(root(), { attributes: true, subtree: true, childList: true });
    stage.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    // A button's Space and Enter arrive as a click.
    stage.click();
    expect(observer.takeRecords()).toEqual([]);
    observer.disconnect();
    expect(focusedTiles()).toEqual([CAMERA]);
  });

  it("the last share ends into cards: no LIVE line and no video-grid--stage", () => {
    vi.useFakeTimers();
    startDeckCall();
    grid.setPeople([{ userId: 9, label: "Ada", content: document.createElement("div") }]);
    grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
    radio("stage").click();
    expect(liveText()).toBe("jonas is sharing their screen");
    grid.removeStream(SCREEN_TILE);
    vi.runAllTimers();
    expect(root().classList.contains("video-grid--cards")).toBe(true);
    expect(liveText()).toBeNull();
    expect(root().classList.contains("video-grid--stage")).toBe(false);
    expect(radio("grid").getAttribute("aria-checked")).toBe("true");
  });

  it("is never a stage yet: video-grid--stage stays off in every layout pass", () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      const size = this.matches("[data-testid='video-grid']")
        ? { width: 1333, height: 934 }
        : { width: 0, height: 0 };
      return { ...size, top: 0, left: 0, right: size.width, bottom: size.height } as DOMRect;
    });
    startDeckCall();
    grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
    radio("stage").click();
    expect(root().classList.contains("video-grid--packed")).toBe(true);
    expect(root().classList.contains("video-grid--stage")).toBe(false);
  });

  it("arrows choose and move keyboard focus, wrapping; Home and End", () => {
    startDeckCall();
    grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
    radio("grid").focus();
    const steps: [string, "stage" | "grid"][] = [
      ["ArrowRight", "stage"],
      ["ArrowDown", "grid"],
      ["ArrowUp", "stage"],
      ["ArrowLeft", "grid"],
      ["Home", "stage"],
      ["End", "grid"],
    ];
    for (const [k, layout] of steps) {
      key(k);
      expect(document.activeElement, k).toBe(radio(layout));
      expect(radio(layout).getAttribute("aria-checked"), k).toBe("true");
      expect(focusedTiles(), k).toEqual(layout === "stage" ? [SCREEN_TILE] : []);
    }
  });

  it("Grid clears tile focus", () => {
    startDeckCall();
    grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
    radio("stage").click();
    expect(focusedTiles()).toEqual([SCREEN_TILE]);
    radio("grid").click();
    expect(focusedTiles()).toEqual([]);
    expect(grid.getFocusedTileId()).toBeNull();
    expect(radio("grid").getAttribute("aria-checked")).toBe("true");
  });

  describe("Chat", () => {
    it("clears tile focus, then runs onExitGrid", () => {
      const seen: (number | null)[] = [];
      const onExitGrid = vi.fn(() => seen.push(grid.getFocusedTileId()));
      startDeckCall(onExitGrid);
      grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
      radio("stage").click();
      stripButton("chat").click();
      expect(onExitGrid).toHaveBeenCalledTimes(1);
      expect(seen).toEqual([null]);
    });

    it("is hidden when the host gives no onExitGrid", () => {
      useDeckDesktop();
      useDeckCallPreview();
      startCall(null);
      expect(stripButton("chat").hidden).toBe(true);
    });
  });

  it("the View menu opens below its button with today's rows", () => {
    startDeckCall();
    const view = viewButton(root());
    vi.spyOn(view, "getBoundingClientRect").mockReturnValue({
      top: 10,
      bottom: 40,
      left: 100,
      right: 160,
      width: 60,
      height: 30,
    } as DOMRect);
    view.click();
    const menu = document.querySelector<HTMLElement>(".context-menu")!;
    expect(menu.style.top).toBe("40px");
    expect(view.getAttribute("aria-expanded")).toBe("true");
    const rows = [...menu.querySelectorAll("[data-testid^='view-menu-']")].map((r) =>
      r.getAttribute("data-testid"),
    );
    expect(rows).toEqual([
      "view-menu-nonVideo",
      "view-menu-selfCamera",
      "view-menu-strip",
      "view-menu-popout",
      "view-menu-chat",
    ]);
  });

  it("20 relayouts, 20 setCallState calls with the same state and 20 setSpeaking toggles write nothing to the strip", () => {
    startDeckCall();
    grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
    grid.addStream(CAMERA, "kai", fakeStream(), camera());
    radio("stage").click();
    grid.setCallState(CALM);
    const person = { userId: 9, label: "Ada", content: document.createElement("div") };
    grid.setPeople([person]);
    const observer = new MutationObserver(() => {});
    observer.observe(strip(), {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
    });
    for (let i = 0; i < 20; i++) {
      grid.setPeople([person]);
      grid.setCallState(CALM);
      grid.setSpeaking(new Set(i % 2 === 0 ? [CAMERA] : []));
    }
    expect(observer.takeRecords()).toEqual([]);
    observer.disconnect();
  });

  describe("edge cases", () => {
    it("a rebuild with keyboard focus on the Stage radio keeps one working strip", () => {
      useDeckDesktop();
      phoneMedia(false);
      useDeckCallPreview();
      startCall();
      grid.addStream(SCREEN_TILE, "jonas (Screen)", fakeStream(), jonasScreen());
      radio("stage").click();
      radio("stage").focus();

      grid.setCallbacks({ callControls: controls(), onExitGrid: vi.fn() });
      expect(root().querySelectorAll(".video-grid__strip")).toHaveLength(1);
      expect(document.activeElement).toBe(radio("stage"));
      radio("grid").click();
      expect(focusedTiles()).toEqual([]);

      radio("stage").focus();
      flipPhone(true);
      expect(root().querySelectorAll(".video-grid__strip")).toHaveLength(0);
      flipPhone(false);
      expect(root().querySelectorAll(".video-grid__strip")).toHaveLength(1);
      // A phone has no strip: keyboard focus went to the grid root, and stays there.
      expect(document.activeElement).toBe(root());
      radio("stage").click();
      expect(focusedTiles()).toEqual([SCREEN_TILE]);
      expect(radio("stage").getAttribute("aria-checked")).toBe("true");
    });

    it("Pop out call, then Bring the call back: Chat hides in the window and focus returns to View", () => {
      vi.useFakeTimers();
      const popup = stubPopupOpen();
      useDeckDesktop();
      phoneMedia(false);
      useDeckCallPreview();
      startCall();
      grid.addStream(CAMERA, "kai", fakeStream(), camera());
      const popped = root();

      stripButton("popout").click();
      expect(popup.doc.body.contains(popped)).toBe(true);
      poppedRoot = popped;
      expect(stripButton("popout").getAttribute("aria-label")).toBe("Bring the call back");
      expect(stripButton("popout").textContent).toBe("Bring the call back");
      expect(stripButton("chat").hidden).toBe(true);

      stripButton("popout").click();
      expect(popup.win.close).toHaveBeenCalledTimes(1);
      expect(container.contains(popped)).toBe(true);
      poppedRoot = null;
      expect(stripButton("chat").hidden).toBe(false);
      expect(stripButton("popout").getAttribute("aria-label")).toBe("Pop out call");
      expect(document.activeElement).toBe(viewButton(root()));
    });
  });
});
