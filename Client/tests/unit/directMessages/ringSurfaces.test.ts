/**
 * Where the incoming ring is answered (`createDmCalls`): the main chat's call
 * panel, the Deck popup chat's call strip, or the banner, and never two at
 * once. And which DM a call starts in: the open channel's, or the one asked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDmCalls } from "../../../src/features/direct-messages/dmCalls";
import { callSurfaces } from "../../../src/features/direct-messages/callSurfaces";
import type { DmCallPanelComponent } from "../../../src/features/direct-messages/DmCallPanel";
import type { PageApi, PageState } from "../../../src/pages/main-page/pageState";
import type { RingState } from "../../../src/lib/voice/callRing";
import { channelsStore, setActiveChannel } from "../../../src/stores/channels.store";
import { dmStore } from "../../../src/stores/dm.store";
import { setConnectionStatus, uiStore } from "../../../src/stores/ui.store";
import { voiceStore } from "../../../src/stores/voice.store";
import { createMockWsClient } from "../../helpers/mock-ws";
import { dmWithUser } from "../../helpers/dmHarness";
import { resetChannelsState } from "../../helpers/storeSeeds";

const MIRA = 50;
const TESS = 60;
const ring: RingState = { channelId: MIRA, fromUserId: 60, fromUsername: "Mira" };

/** A panel that shows the ring for the channels in `shows`. */
function fakePanel(
  shows: Set<number>,
): DmCallPanelComponent & { setIncoming: ReturnType<typeof vi.fn> } {
  return {
    setIncoming: vi.fn(),
    showsRingFor: (id: number) => shows.has(id),
  } as unknown as DmCallPanelComponent & { setIncoming: ReturnType<typeof vi.fn> };
}

let ringNow: RingState | null;
let mainShows: Set<number>;
let popupShows: Set<number>;
let main: ReturnType<typeof fakePanel>;
let popup: ReturnType<typeof fakePanel>;
let setRing: ReturnType<typeof vi.fn>;
let ws: ReturnType<typeof createMockWsClient>;
let st: PageState;
let calls: ReturnType<typeof createDmCalls>;
const onVoiceJoin = vi.fn();

beforeEach(() => {
  resetChannelsState();
  setConnectionStatus("connected");
  dmStore.setState(() => ({ channels: [dmWithUser(MIRA), dmWithUser(TESS)] }));
  ringNow = null;
  mainShows = new Set();
  popupShows = new Set();
  main = fakePanel(mainShows);
  popup = fakePanel(popupShows);
  setRing = vi.fn();
  ws = createMockWsClient();
  st = {
    ws,
    ringCtrl: { current: () => ringNow },
    callPanel: main,
    popupCallPanel: popup,
    callBanner: { setRing },
    outgoingCall: null,
    cameraOnJoin: null,
    lastRingAt: Number.NEGATIVE_INFINITY,
    lastRingId: null,
    ringTimer: null,
    ringJoinWatch: null,
  } as unknown as PageState;
  onVoiceJoin.mockReset();
  calls = createDmCalls(st, {} as PageApi, {
    sidebarVoice: () => ({ onVoiceJoin }),
    getCurrentUserId: () => 1,
  });
});

afterEach(() => {
  calls.cancelPendingRing();
  voiceStore.setState((prev) => ({ ...prev, currentChannelId: null, voiceStatus: "idle" }));
  voiceStore.flush();
  uiStore.setState((prev) => ({ ...prev, settingsOpen: false, activeView: null }));
  uiStore.flush();
  callSurfaces.setState(() => ({ ringingChannelId: null }));
  callSurfaces.flush();
});

describe("where the ring is answered", () => {
  it("the banner answers when no panel shows the ring", () => {
    ringNow = ring;
    calls.syncRingSurfaces();
    expect(setRing).toHaveBeenLastCalledWith(ring, false);
    expect(main.setIncoming).toHaveBeenCalledWith(ring);
    expect(popup.setIncoming).toHaveBeenCalledWith(ring);
  });

  it("the popup's strip showing the ring hides the banner", () => {
    ringNow = ring;
    popupShows.add(MIRA);
    calls.syncRingSurfaces();
    expect(setRing).toHaveBeenLastCalledWith(null, true);
  });

  it("the banner returns when the popup minimises mid-ring", () => {
    ringNow = ring;
    popupShows.add(MIRA);
    calls.syncRingSurfaces();
    popupShows.clear();
    calls.syncRingSurfaces();
    expect(setRing).toHaveBeenLastCalledWith(ring, false);
  });

  it("the main chat's panel still hides it only while the chat column is on screen", () => {
    ringNow = ring;
    mainShows.add(MIRA);
    calls.syncRingSurfaces();
    expect(setRing).toHaveBeenLastCalledWith(null, true);
    uiStore.setState((prev) => ({ ...prev, activeView: "people" as never }));
    uiStore.flush();
    calls.syncRingSurfaces();
    expect(setRing).toHaveBeenLastCalledWith(ring, false);
  });

  it("with Settings open the banner answers, whichever panel shows the ring", () => {
    ringNow = ring;
    popupShows.add(MIRA);
    uiStore.setState((prev) => ({ ...prev, settingsOpen: true }));
    uiStore.flush();
    calls.syncRingSurfaces();
    expect(setRing).toHaveBeenLastCalledWith(ring, false);
  });

  it("tells the tabs which DM rings, and when it stops", () => {
    ringNow = ring;
    calls.syncRingSurfaces();
    expect(callSurfaces.getState().ringingChannelId).toBe(MIRA);
    ringNow = null;
    calls.syncRingSurfaces();
    expect(callSurfaces.getState().ringingChannelId).toBeNull();
  });

  it("takes no popup panel in its stride when there is none", () => {
    (st as { popupCallPanel: null }).popupCallPanel = null;
    ringNow = ring;
    expect(() => calls.syncRingSurfaces()).not.toThrow();
    expect(setRing).toHaveBeenLastCalledWith(ring, false);
  });
});

describe("starting a call", () => {
  /** The join lands: the caller is in the room, connected, so the ring may go out. */
  function joined(channelId: number): void {
    voiceStore.setState((prev) => ({
      ...prev,
      currentChannelId: channelId,
      voiceStatus: "connected",
    }));
    voiceStore.flush();
  }

  const rings = (): number[] =>
    ws
      .getSentMessages()
      .filter((f) => f.type === "call_ring")
      .map((f) => (f.payload as { channel_id: number }).channel_id);

  it("startCallIn joins and rings that channel, whatever the main chat has open", () => {
    setActiveChannel(TESS);
    channelsStore.flush();
    joined(MIRA);
    calls.startCallIn(MIRA);
    expect(onVoiceJoin).toHaveBeenCalledExactlyOnceWith(MIRA);
    expect(rings()).toEqual([MIRA]);
  });

  it("startCall still uses the open DM", () => {
    channelsStore.setState((prev) => ({
      ...prev,
      channels: new Map([
        ...prev.channels,
        [TESS, { id: TESS, name: "Tess", type: "dm" } as never],
      ]),
      activeChannelId: TESS,
    }));
    channelsStore.flush();
    joined(TESS);
    calls.startCall();
    expect(onVoiceJoin).toHaveBeenCalledExactlyOnceWith(TESS);
    expect(rings()).toEqual([TESS]);
  });

  it("startCall does nothing with no DM open, and startCallIn nothing with the socket down", () => {
    calls.startCall();
    expect(onVoiceJoin).not.toHaveBeenCalled();
    setConnectionStatus("reconnecting");
    calls.startCallIn(MIRA);
    expect(onVoiceJoin).not.toHaveBeenCalled();
    expect(rings()).toEqual([]);
  });
});
