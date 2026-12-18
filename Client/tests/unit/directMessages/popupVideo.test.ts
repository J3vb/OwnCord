/**
 * The call's video in the Deck popup chat, wired as the page wires it
 * (`mountCallPanels`, the real controller, the real popup): one grid, in the
 * one surface that owns the call, so no track is ever on two video elements and
 * none is left detached when the popup goes away.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as mocks from "../../helpers/dmCallPanelMocks";
import {
  mountCallPanels,
  callPanelBase,
} from "../../../src/features/direct-messages/callPanelWiring";
import {
  createDmCallPanel,
  type DmCallPanelComponent,
} from "../../../src/features/direct-messages/DmCallPanel";
import type { DmPopup } from "../../../src/features/direct-messages/dmTabs/dmPopup";
import {
  closeTab,
  openTab,
  resetOpenTabs,
} from "../../../src/features/direct-messages/dmTabs/openTabs";
import { resetCallClock } from "../../../src/features/direct-messages/callClock";
import { takeDraft } from "../../../src/features/messaging/draftStash";
import {
  createVideoModeController,
  type VideoModeController,
} from "../../../src/features/voice/VideoModeController";
import type { GridPerson } from "../../../src/features/voice/videoGrid/VideoGrid";
import { Disposable } from "../../../src/lib/disposable";
import { setChannelMutesHost } from "../../../src/lib/prefs/channelMutes";
import { channelsStore, setActiveChannel } from "../../../src/stores/channels.store";
import { dmStore } from "../../../src/stores/dm.store";
import { resetMessagesStore } from "../../../src/stores/messages.store";
import { setConnectionStatus } from "../../../src/stores/ui.store";
import { voiceStore } from "../../../src/stores/voice.store";
import { dmRecipient, makeDm } from "../../helpers/dmHarness";
import { makePopup, mountPopupPage, popupDeps } from "../../helpers/dmPopupHarness";
import { ME, signInAs } from "../../helpers/message-actions-fixtures";
import { resetChannelsState } from "../../helpers/storeSeeds";
import { makeSlots, makeVideoGrid } from "../../helpers/videoModeControllerHarness";
import { addVoiceUser } from "../../helpers/voiceUsers";
import "../../helpers/resizeObserverStub";

vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());

const OTTO_DM = 50;
const OTTO = 11;
const TESS_DM = 60;
const otto = makeDm({ channelId: OTTO_DM, recipient: dmRecipient(OTTO, "Otto") });
const tess = makeDm({ channelId: TESS_DM, recipient: dmRecipient(12, "Tess") });

interface Rig {
  readonly page: HTMLElement;
  readonly chatArea: HTMLElement;
  readonly slot: HTMLElement;
  readonly mainSlot: HTMLElement;
  readonly ctrl: VideoModeController;
  readonly popup: DmPopup;
  readonly main: DmCallPanelComponent;
  /** The people the grid shows right now: the last thing handed to `setPeople`. */
  readonly tiles: () => readonly GridPerson[];
  /** Every strip the page's kit made for a popup chat. */
  readonly strips: readonly DmCallPanelComponent[];
  readonly owner: Disposable;
}

let rig: Rig;

/** Wire the page the way `mountShell` and `mountCalls` do. */
async function wirePage(): Promise<Rig> {
  const where = mountPopupPage();
  const owner = new Disposable();
  const slots = makeSlots();
  where.chatArea.append(slots.messagesSlot, slots.typingSlot, slots.inputSlot, slots.videoGridSlot);
  const videoGrid = makeVideoGrid();
  let tiles: readonly GridPerson[] = [];
  (videoGrid as { setPeople: (p: readonly GridPerson[]) => void }).setPeople = vi.fn((p) => {
    tiles = p;
  });
  const st = {
    videoModeCtrl: null as VideoModeController | null,
    callPanel: null,
    callPanelHost: null,
    popupCallPanel: null,
    popupCallHost: null,
    outgoingCall: null,
    children: [] as { destroy?: () => void }[],
  };
  const pg = { syncRingSurfaces: vi.fn() };
  st.videoModeCtrl = createVideoModeController({
    slots,
    chatColumn: where.chatArea,
    videoGrid,
    getCurrentUserId: () => ME,
    panelHosts: () => [st.callPanelHost, st.popupCallHost],
  });
  const noop = (): void => {};
  const mainSlot = document.createElement("div");
  where.chatArea.appendChild(mainSlot);
  const kit = mountCallPanels(
    st as never,
    pg as never,
    { videoGrid, callPanelSlot: mainSlot },
    callPanelBase(st as never, pg as never, {
      onMuteToggle: noop,
      onDeafenToggle: noop,
      onCameraToggle: noop,
      onScreenshareToggle: noop,
      onDisconnect: noop,
    }),
    createDmCallPanel,
  );
  const strips: DmCallPanelComponent[] = [];
  const makeStrip = kit.create;
  (kit as { create: typeof makeStrip }).create = () => {
    const strip = makeStrip();
    strips.push(strip);
    return strip;
  };
  const deps = popupDeps();
  (deps as { calls: () => Promise<typeof kit> }).calls = async () => kit;
  const popup = makePopup(where, owner, vi.fn(), deps);
  return {
    page: where.page,
    chatArea: where.chatArea,
    slot: slots.videoGridSlot,
    mainSlot,
    ctrl: st.videoModeCtrl,
    popup,
    main: st.callPanel as unknown as DmCallPanelComponent,
    tiles: () => tiles,
    strips,
    owner,
  };
}

/** The user is in OTTO_DM's call and Otto's camera is on. */
function startVideoCall(): void {
  addVoiceUser(OTTO_DM, ME, "me");
  addVoiceUser(OTTO_DM, OTTO, "Otto", { camera: true });
  voiceStore.setState((prev) => ({
    ...prev,
    currentChannelId: OTTO_DM,
    joinedAt: Date.now(),
    voiceStatus: "connected",
  }));
  voiceStore.flush();
  rig.ctrl.checkVideoMode();
}

const popupVideo = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-testid=deck-dm-popup-callstrip] .dcp-video");
const mainVideo = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-testid=dm-call-panel] .dcp-video");

/** The popup opens OTTO's DM with the page's kit mounted in it. */
async function openPopupOnOtto(): Promise<void> {
  openTab(OTTO_DM);
  rig.popup.open(otto);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=deck-dm-popup-callstrip]")).not.toBeNull(),
  );
}

beforeEach(async () => {
  localStorage.clear();
  resetCallClock();
  resetChannelsState();
  resetMessagesStore();
  signInAs("member");
  setChannelMutesHost("popup.example");
  resetOpenTabs();
  setConnectionStatus("connected");
  dmStore.setState(() => ({ channels: [otto, tess] }));
  voiceStore.setState((prev) => ({
    ...prev,
    currentChannelId: null,
    voiceUsers: new Map(),
    localCamera: false,
    localScreenshare: false,
    joinedAt: null,
    voiceStatus: "idle",
  }));
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  setActiveChannel(TESS_DM);
  channelsStore.flush();
  rig = await wirePage();
});

afterEach(() => {
  rig.ctrl.destroy();
  rig.owner.destroy();
  rig.main.destroy?.();
  rig.page.remove();
  takeDraft(OTTO_DM);
  takeDraft(TESS_DM);
  resetOpenTabs();
  setChannelMutesHost(null);
  vi.restoreAllMocks();
});

describe("video in the popup chat", () => {
  it("a camera in the popup's DM puts the grid above the strip, with the chat column left alone", async () => {
    await openPopupOnOtto();
    startVideoCall();

    expect(popupVideo()?.contains(rig.slot)).toBe(true);
    expect(rig.slot.style.display).toBe("block");
    expect(rig.chatArea.contains(rig.slot)).toBe(false);
    expect(rig.ctrl.isVideoMode()).toBe(false);
    // Avatar tiles for the people without a camera go with it.
    expect(rig.tiles().map((p) => p.userId)).toEqual([ME, OTTO]);
  });

  it("a voice-only call keeps just the strip: the grid never leaves its place", async () => {
    await openPopupOnOtto();
    addVoiceUser(OTTO_DM, ME, "me");
    addVoiceUser(OTTO_DM, OTTO, "Otto");
    voiceStore.setState((prev) => ({ ...prev, currentChannelId: OTTO_DM, joinedAt: Date.now() }));
    voiceStore.flush();
    rig.ctrl.checkVideoMode();

    expect(popupVideo()).toBeNull();
    expect(rig.chatArea.contains(rig.slot)).toBe(true);
    expect(rig.tiles()).toEqual([]);
  });

  it("minimising hands the grid back to the chat column the same tick, and expanding takes it again", async () => {
    await openPopupOnOtto();
    startVideoCall();
    expect(popupVideo()?.contains(rig.slot)).toBe(true);

    rig.popup.minimise();
    expect(rig.chatArea.contains(rig.slot)).toBe(true);
    expect(rig.slot.style.display).toBe("none");
    expect(rig.slot.isConnected).toBe(true);

    rig.popup.open(otto);
    expect(popupVideo()?.contains(rig.slot)).toBe(true);
  });

  it("the call ending while the popup shows video returns the grid and clears the tiles", async () => {
    await openPopupOnOtto();
    startVideoCall();

    voiceStore.setState((prev) => ({
      ...prev,
      currentChannelId: null,
      voiceUsers: new Map(),
      joinedAt: null,
    }));
    voiceStore.flush();
    rig.ctrl.checkVideoMode();

    expect(rig.chatArea.contains(rig.slot)).toBe(true);
    expect(popupVideo()).toBeNull();
    expect(rig.tiles()).toEqual([]);
  });

  it("joining another call while the popup shows video takes the grid away from it", async () => {
    await openPopupOnOtto();
    startVideoCall();

    addVoiceUser(TESS_DM, ME, "me");
    voiceStore.setState((prev) => ({ ...prev, currentChannelId: TESS_DM }));
    voiceStore.flush();
    rig.ctrl.checkVideoMode();

    // The popup shows OTTO's DM, which is no longer the call; the grid is home.
    expect(rig.chatArea.contains(rig.slot)).toBe(true);
    expect(popupVideo()).toBeNull();
  });
});

describe("edge case: the main chat takes the popup's DM while the popup shows video", () => {
  /** What the page shows between the main panel's reaction and the popup's, in the same tick. */
  function snapshotBetween(): { inMain: boolean; tiles: readonly number[] }[] {
    const seen: { inMain: boolean; tiles: readonly number[] }[] = [];
    // Subscribed after the main panel (page mount) and before the popup's own (its first open).
    channelsStore.subscribeSelector(
      (s) => s.activeChannelId,
      () =>
        seen.push({
          inMain: mainVideo()?.contains(rig.slot) === true,
          tiles: rig.tiles().map((p) => p.userId),
        }),
    );
    return seen;
  }

  it("the main panel keeps the grid within the same tick, while the popup still shows the DM", async () => {
    const seen = snapshotBetween();
    await openPopupOnOtto();
    startVideoCall();
    expect(popupVideo()?.contains(rig.slot)).toBe(true);

    // The quick switcher or a notification: the main chat opens the popup's DM.
    setActiveChannel(OTTO_DM);
    channelsStore.flush();

    // The popup had not minimised yet when this ran: both owned the call, and main won.
    expect(seen).toEqual([{ inMain: true, tiles: [ME, OTTO] }]);
    expect(mainVideo()?.contains(rig.slot)).toBe(true);
    expect(rig.tiles().map((p) => p.userId)).toEqual([ME, OTTO]);
    // Then the popup minimised; nothing of the call's video is left in it.
    expect(rig.popup.isExpanded()).toBe(false);
    expect(popupVideo()).toBeNull();
    expect(rig.slot.isConnected).toBe(true);
  });

  it("the popup is turned off before the main panel is turned on, and the tiles end in the main panel", async () => {
    await openPopupOnOtto();
    startVideoCall();
    const calls: string[] = [];
    for (const [name, panel] of [
      ["popup", rig.strips[0]!],
      ["main", rig.main],
    ] as const) {
      const real = panel.setVideoActive.bind(panel);
      vi.spyOn(panel, "setVideoActive").mockImplementation((active) => {
        calls.push(`${name}:${String(active)}`);
        real(active);
      });
    }

    setActiveChannel(OTTO_DM);
    channelsStore.flush();

    // The old host's clear comes first, so the tiles last given are the new host's.
    expect(calls.indexOf("popup:false")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("popup:false")).toBeLessThan(calls.indexOf("main:true"));
    expect(rig.tiles().map((p) => p.userId)).toEqual([ME, OTTO]);
    expect(mainVideo()?.contains(rig.slot)).toBe(true);
  });
});

describe("edge case: the popup goes away while it holds the grid", () => {
  /** The grid slot's home, and whether it was in the document at each step of the close. */
  function watchClose(): string[] {
    const steps: string[] = [];
    const popupRoot = document.querySelector<HTMLElement>("[data-testid=deck-dm-popup]")!;
    const remove = popupRoot.remove.bind(popupRoot);
    popupRoot.remove = () => {
      steps.push(`root.remove:${String(popupRoot.contains(rig.slot))}`);
      remove();
    };
    return steps;
  }

  it("× closes it with the grid already home before its root leaves the page", async () => {
    await openPopupOnOtto();
    startVideoCall();
    expect(popupVideo()?.contains(rig.slot)).toBe(true);
    const steps = watchClose();

    document.querySelector<HTMLButtonElement>("[data-testid=deck-dm-popup-close]")!.click();

    // The slot was not inside the root when the root was removed.
    expect(steps).toEqual(["root.remove:false"]);
    expect(rig.chatArea.contains(rig.slot)).toBe(true);
    expect(rig.slot.isConnected).toBe(true);
    expect(document.querySelector("[data-testid=deck-dm-popup]")).toBeNull();
  });

  it("a tab closed elsewhere and the page's teardown do the same", async () => {
    await openPopupOnOtto();
    startVideoCall();
    closeTab(OTTO_DM);
    await Promise.resolve();
    expect(rig.chatArea.contains(rig.slot)).toBe(true);
    expect(rig.slot.isConnected).toBe(true);

    await openPopupOnOtto();
    expect(popupVideo()?.contains(rig.slot)).toBe(true);
    rig.owner.destroy();
    expect(rig.chatArea.contains(rig.slot)).toBe(true);
    expect(rig.slot.isConnected).toBe(true);
  });

  it("swapping to another DM's chat returns the grid too", async () => {
    await openPopupOnOtto();
    startVideoCall();
    openTab(TESS_DM);
    rig.popup.open(tess);
    expect(rig.chatArea.contains(rig.slot)).toBe(true);
    expect(rig.slot.isConnected).toBe(true);
  });

  it("the main chat takes the grid back from a popup that moves to the main chat", async () => {
    await openPopupOnOtto();
    startVideoCall();
    // "Open in main chat": the popup minimises, then the main chat selects the DM.
    rig.popup.minimise();
    expect(rig.chatArea.contains(rig.slot)).toBe(true);
    setActiveChannel(OTTO_DM);
    channelsStore.flush();
    expect(mainVideo()?.contains(rig.slot)).toBe(true);
    expect(rig.slot.isConnected).toBe(true);
  });
});

describe("a reconnect while the popup shows video", () => {
  it("the roster blip returns the grid and its return takes it back", async () => {
    await openPopupOnOtto();
    startVideoCall();

    // The resync drops the room for a moment; currentChannelId survives.
    voiceStore.setState((prev) => ({ ...prev, voiceUsers: new Map() }));
    voiceStore.flush();
    rig.ctrl.checkVideoMode();
    expect(rig.slot.isConnected).toBe(true);

    addVoiceUser(OTTO_DM, ME, "me");
    addVoiceUser(OTTO_DM, OTTO, "Otto", { camera: true });
    voiceStore.flush();
    rig.ctrl.checkVideoMode();
    expect(popupVideo()?.contains(rig.slot)).toBe(true);
    expect(rig.slot.isConnected).toBe(true);
  });
});
