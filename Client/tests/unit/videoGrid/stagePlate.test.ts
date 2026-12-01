import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as mocks from "../../helpers/videoGridMocks";
import { useClassic, useDeckPhone } from "../../helpers/layoutMatrix";
import { expectNothingNew, useDeckCallPreview } from "../../helpers/deckGate";
import { makeMember, setTestMembers } from "../../helpers/memberListHarness";
import { resetMembersState } from "../../helpers/storeResets";
import type { VideoGridComponent } from "../../../src/features/voice/videoGrid/VideoGrid";
import { createDeckCallGate } from "../../../src/features/voice/videoGrid/deckCallGate";
import type { GridApi, GridState } from "../../../src/features/voice/videoGrid/gridState";
import { Disposable } from "../../../src/lib/disposable";
import { membersStore } from "../../../src/stores/members.store";
import {
  SCREEN_TILE,
  callControls,
  fakeStream,
  makeTileConfig,
  screenTileConfig,
  sizeRoot,
  useCallGrid,
} from "../../helpers/videoGridHarness";

vi.mock("@lib/ui/toast", () => mocks.uiToastMock());
vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());

const SHARER = 2;
const CAMERA = 3;
const NEW_SELECTORS = [".deck-plate-game", ".deck-btn-label"];

/** Who plays what: user id to game name, or null for no game. */
function playing(games: Record<number, string | null>): void {
  setTestMembers(
    Object.entries(games).map(([id, name]) =>
      makeMember({
        id: Number(id),
        username: `user ${id}`,
        activity: name === null ? null : { name, startedAt: 0 },
      }),
    ),
  );
  membersStore.flush();
}

describe("the Deck stage plate and toolbar", () => {
  let container: HTMLDivElement;
  let grid: VideoGridComponent;
  const { root, startCall, startDeckCall, ...call } = useCallGrid();
  const tile = (id: number) =>
    root().querySelector<HTMLElement>(`.video-cell[data-user-id='${id}']`)!;
  const game = (id: number) => tile(id).querySelector(".deck-plate-game");
  const popOutLabel = (id: number) =>
    tile(id).querySelector("[data-tile-control='pip'] > .deck-btn-label");
  const chip = () => tile(SCREEN_TILE).querySelector<HTMLButtonElement>(".video-quality")!;
  const badge = () => tile(SCREEN_TILE).querySelector<HTMLElement>(".video-viewers")!;

  /** A share and a camera in a call of `width` x `height`, the share on stage. */
  function shareOnStage(start: () => void, width = 806, height = 757): void {
    sizeRoot(width, height);
    start();
    grid.addStream(SCREEN_TILE, "Otto (Screen)", fakeStream(), screenTileConfig());
    grid.addStream(CAMERA, "Cam", fakeStream(), makeTileConfig({ audioUserId: CAMERA }));
    grid.setFocusedTile(SCREEN_TILE);
  }

  beforeEach(() => {
    container = call.container();
    grid = call.grid();
    localStorage.clear();
    document.body.appendChild(container);
    playing({ [SHARER]: "Deep Rock Galactic", [CAMERA]: "Factorio" });
  });

  afterEach(() => {
    container.remove();
    useClassic();
    resetMembersState();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("Classic creates nothing new", () => {
    useClassic();
    useDeckCallPreview();
    shareOnStage(startCall);
    expectNothingNew(root(), NEW_SELECTORS);
  });

  it("Deck phone shows nothing new", () => {
    useDeckPhone();
    useDeckCallPreview();
    shareOnStage(startCall);
    expectNothingNew(root(), NEW_SELECTORS);
  });

  it("the game is set as text and follows the members store", () => {
    playing({ [SHARER]: "<b>Deep</b> Rock" });
    shareOnStage(startDeckCall);
    expect(game(SCREEN_TILE)?.textContent).toBe("<b>Deep</b> Rock");
    expect(game(SCREEN_TILE)?.children).toHaveLength(0);
    expect(game(SCREEN_TILE)?.parentElement?.classList.contains("video-label")).toBe(true);

    playing({ [SHARER]: "Factorio" });
    expect(game(SCREEN_TILE)?.textContent).toBe("Factorio");
    playing({ [SHARER]: null });
    expect(game(SCREEN_TILE)).toBeNull();
  });

  it("no activity: no game span", () => {
    playing({ [SHARER]: null });
    shareOnStage(startDeckCall);
    expect(root().classList.contains("video-grid--stage")).toBe(true);
    expect(root().querySelector(".deck-plate-game")).toBeNull();
  });

  it("names Pop out on the stage tile's toolbar only", () => {
    shareOnStage(startDeckCall);
    expect(popOutLabel(SCREEN_TILE)?.textContent).toBe("Pop out");
    expect(popOutLabel(CAMERA)).toBeNull();
    const pip = tile(SCREEN_TILE).querySelector("[data-tile-control='pip']")!;
    expect(pip.getAttribute("aria-label")).toBe("Pop out");
  });

  it("the chip on the stage tile still opens Stream info", async () => {
    vi.useFakeTimers();
    const getStreamStats = vi.fn(async () => ({
      frameWidth: 1920,
      frameHeight: 1080,
      framesDecoded: 0,
      timestamp: 0,
      bitrate: 5_800_000,
      codec: "video/VP8",
      packetsLost: 0,
      packetsReceived: 100,
    }));
    shareOnStage(startDeckCall);
    grid.setCallbacks({ callControls: callControls(), onExitGrid: vi.fn(), getStreamStats });
    await vi.advanceTimersByTimeAsync(2000);
    expect(root().classList.contains("video-grid--stage")).toBe(true);
    expect(chip().parentElement?.classList.contains("video-label")).toBe(true);
    chip().click();
    expect(tile(SCREEN_TILE).querySelector(".video-stats")?.getAttribute("role")).toBe("dialog");
    expect(chip().getAttribute("aria-expanded")).toBe("true");
  });

  it("the badge keeps its title", () => {
    shareOnStage(startDeckCall);
    grid.setStreamViewers(new Map([[SHARER, ["Ann"]]]));
    expect(badge().hidden).toBe(false);
    expect(badge().title).toBe("Watching: You, Ann");
    expect(badge().parentElement).toBe(tile(SCREEN_TILE));
  });

  it("a camera on stage: no chip, as today", () => {
    shareOnStage(startDeckCall);
    grid.setFocusedTile(CAMERA);
    expect(tile(CAMERA).querySelector(".video-quality")).toBeNull();
    expect(game(CAMERA)?.textContent).toBe("Factorio");
  });

  it("the chrome drops: the plate's game and the Pop out label go", () => {
    shareOnStage(startDeckCall);
    grid.setExitVisible(false);
    expect(root().querySelector(".deck-plate-game, .video-cell .deck-btn-label")).toBeNull();
  });

  it("the fallback: no game, no Pop out label, and the chip and badge at today's place", () => {
    // 194 px of height leaves no stage area of 180: the packer draws.
    shareOnStage(startDeckCall, 806, 300);
    expect(tile(SCREEN_TILE).classList.contains("focused")).toBe(true);
    expect(root().classList.contains("video-grid--stage")).toBe(false);
    expect(root().querySelector(".deck-plate-game, .video-cell .deck-btn-label")).toBeNull();
    expect(chip().parentElement?.classList.contains("video-label")).toBe(true);
    expect(badge().parentElement).toBe(tile(SCREEN_TILE));
  });

  it("the stage moves: the game and the Pop out label leave the old tile for the new one in one redraw", () => {
    shareOnStage(startDeckCall);
    expect(game(SCREEN_TILE)).not.toBeNull();
    grid.setFocusedTile(CAMERA);
    expect(game(SCREEN_TILE)).toBeNull();
    expect(popOutLabel(SCREEN_TILE)).toBeNull();
    expect(game(CAMERA)?.textContent).toBe("Factorio");
    expect(popOutLabel(CAMERA)?.textContent).toBe("Pop out");
  });

  describe("the members subscription lives as long as the Deck chrome", () => {
    /** Live membersStore listeners, counted through subscribe and its unsubscribe. */
    function countListeners(): () => number {
      let live = 0;
      const subscribe = membersStore.subscribe.bind(membersStore);
      vi.spyOn(membersStore, "subscribe").mockImplementation((listener) => {
        live += 1;
        const unsubscribe = subscribe(listener);
        let done = false;
        return () => {
          if (!done) live -= 1;
          done = true;
          unsubscribe();
        };
      });
      return () => live;
    }

    it("building the chrome adds one; dropping it returns to the baseline", () => {
      const live = countListeners();
      const baseline = live();
      shareOnStage(startDeckCall);
      expect(live()).toBe(baseline + 1);
      grid.setExitVisible(false);
      expect(live()).toBe(baseline);
    });

    it("a drop and a rebuild, and a second start, never leave more than one", () => {
      const live = countListeners();
      const baseline = live();
      shareOnStage(startDeckCall);
      grid.setExitVisible(false);
      grid.setExitVisible(true);
      expect(live()).toBe(baseline + 1);
      startDeckCall();
      expect(live()).toBe(baseline + 1);
      grid.setCallbacks({ callControls: callControls(), onExitGrid: vi.fn() });
      expect(live()).toBe(baseline + 1);
    });

    it("after a drop, a members change leaves a game span put back by hand alone", () => {
      shareOnStage(startDeckCall);
      // A change while staged, so the watch last saw a game.
      playing({ [SHARER]: "Doom" });
      expect(game(SCREEN_TILE)?.textContent).toBe("Doom");
      grid.setExitVisible(false);
      const span = document.createElement("span");
      span.className = "deck-plate-game";
      span.textContent = "kept";
      tile(SCREEN_TILE).querySelector(".video-label")!.appendChild(span);
      playing({ [SHARER]: "Factorio" });
      expect(game(SCREEN_TILE)).toBe(span);
      expect(span.textContent).toBe("kept");
    });
  });

  it("redrawDeckChrome before the View bar exists draws the plate and the Pop out label, and no strip", () => {
    const gridRoot = document.createElement("div");
    gridRoot.className = "video-grid video-grid--deck video-grid--stage";
    const el = document.createElement("div");
    el.className = "video-cell focused";
    const label = document.createElement("div");
    label.className = "video-label";
    const pip = document.createElement("button");
    pip.dataset["tileControl"] = "pip";
    el.append(label, pip);
    gridRoot.appendChild(el);
    const owner = new Disposable();
    const st = {
      root: gridRoot,
      cells: new Map([[SCREEN_TILE, { el, config: { audioUserId: SHARER } }]]),
      focusedTileId: SCREEN_TILE,
      deckChrome: owner,
      viewBar: null,
    } as unknown as GridState;
    const { redrawDeckChrome } = createDeckCallGate(st, {} as GridApi);
    expect(() => redrawDeckChrome()).not.toThrow();
    expect(el.querySelector(".deck-plate-game")?.textContent).toBe("Deep Rock Galactic");
    expect(pip.querySelector(".deck-btn-label")?.textContent).toBe("Pop out");
    expect(gridRoot.querySelector(".video-grid__strip")).toBeNull();
    owner.destroy();
  });
});
