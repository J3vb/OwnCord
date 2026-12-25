/**
 * The popup chat's call strip, the main chat's call panel and the incoming
 * call banner, wired as the page wires them (`createPopupCallKit`,
 * `createDmCalls`): one DM's ring is answerable on exactly one of them,
 * whichever chat is open and whenever the popup minimises or the main chat
 * takes its DM.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as mocks from "../../helpers/dmCallPanelMocks";
import {
  callPanelBase,
  createPopupCallKit,
} from "../../../src/features/direct-messages/callPanelWiring";
import { callSurfaces } from "../../../src/features/direct-messages/callSurfaces";
import { createDmCalls } from "../../../src/features/direct-messages/dmCalls";
import {
  createDmCallPanel,
  type DmCallPanelComponent,
} from "../../../src/features/direct-messages/DmCallPanel";
import type { DmPopup } from "../../../src/features/direct-messages/dmTabs/dmPopup";
import { openTab, resetOpenTabs } from "../../../src/features/direct-messages/dmTabs/openTabs";
import { takeDraft } from "../../../src/features/messaging/draftStash";
import { Disposable } from "../../../src/lib/disposable";
import { setChannelMutesHost } from "../../../src/lib/prefs/channelMutes";
import type { RingState } from "../../../src/lib/voice/callRing";
import { channelsStore, setActiveChannel } from "../../../src/stores/channels.store";
import { dmStore } from "../../../src/stores/dm.store";
import { resetMessagesStore } from "../../../src/stores/messages.store";
import { setConnectionStatus } from "../../../src/stores/ui.store";
import { dmRecipient, makeDm } from "../../helpers/dmHarness";
import { makePopup, mountPopupPage, popupDeps } from "../../helpers/dmPopupHarness";
import { signInAs } from "../../helpers/message-actions-fixtures";
import { resetChannelsState } from "../../helpers/storeSeeds";
import "../../helpers/resizeObserverStub";

vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());

const MIRA = 50;
const TESS = 60;
const mira = makeDm({ channelId: MIRA, recipient: dmRecipient(10, "Mira") });
const tess = makeDm({ channelId: TESS, recipient: dmRecipient(11, "Tess") });
const ring: RingState = { channelId: MIRA, fromUserId: 10, fromUsername: "Mira" };

let page: HTMLElement;
let owner: Disposable;
let popup: DmPopup;
let main: DmCallPanelComponent;
let setRing: ReturnType<typeof vi.fn>;
let ringNow: RingState | null;
let calls: ReturnType<typeof createDmCalls>;
let sync: () => void;

/** The Accept buttons a person can press: those not inside something hidden. */
const accepts = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-testid=dcp-accept]")).filter(
    (el) => el.closest("[hidden]") === null,
  );

const strip = (): HTMLElement =>
  document.querySelector<HTMLElement>("[data-testid=deck-dm-popup-callstrip]")!;

/** The ring arrives: the page's ring controller tells the surfaces. */
function ringFor(next: RingState | null): void {
  ringNow = next;
  sync();
}

/** The popup opens `dm` and its strip mounts once the page's kit resolves. */
async function openPopup(dm = mira): Promise<void> {
  openTab(dm.channelId);
  popup.open(dm);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=deck-dm-popup-callstrip]")).not.toBeNull(),
  );
}

beforeEach(() => {
  localStorage.clear();
  resetChannelsState();
  resetMessagesStore();
  signInAs("member");
  setChannelMutesHost("popup.example");
  resetOpenTabs();
  setConnectionStatus("connected");
  dmStore.setState(() => ({ channels: [mira, tess] }));
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const where = mountPopupPage();
  page = where.page;
  owner = new Disposable();
  ringNow = null;
  setRing = vi.fn();

  const st = {
    ringCtrl: { current: () => ringNow },
    callBanner: { setRing },
    popupCallPanel: null,
    popupCallKit: Promise.resolve(null),
    outgoingCall: null,
    cameraOnJoin: null,
    lastRingAt: Number.NEGATIVE_INFINITY,
  } as unknown as Parameters<typeof createDmCalls>[0];
  const pg = { syncRingSurfaces: () => calls.syncRingSurfaces() } as unknown as Parameters<
    typeof createDmCalls
  >[1];
  calls = createDmCalls(st, pg, {
    sidebarVoice: () => ({ onVoiceJoin: vi.fn() }),
    getCurrentUserId: () => 1,
  });
  sync = () => calls.syncRingSurfaces();

  const noop = (): void => {};
  const base = callPanelBase(st, pg, {
    onMuteToggle: noop,
    onDeafenToggle: noop,
    onCameraToggle: noop,
    onScreenshareToggle: noop,
    onDisconnect: noop,
  });
  const mainSlot = document.createElement("div");
  where.chatArea.appendChild(mainSlot);
  main = createDmCallPanel(base);
  main.mount(mainSlot);
  (st as { callPanel: DmCallPanelComponent }).callPanel = main;
  const kit = createPopupCallKit(st, pg, base, createDmCallPanel, { setPeople: vi.fn() });
  (st as unknown as { popupCallKit: Promise<typeof kit> }).popupCallKit = Promise.resolve(kit);

  const deps = popupDeps();
  (deps as { calls: () => Promise<typeof kit> }).calls = async () => kit;
  popup = makePopup(where, owner, vi.fn(), deps);
});

afterEach(() => {
  owner.destroy();
  main.destroy?.();
  page.remove();
  takeDraft(MIRA);
  takeDraft(TESS);
  resetOpenTabs();
  setChannelMutesHost(null);
  callSurfaces.setState((s) => ({ ...s, ringingChannelId: null }));
  vi.restoreAllMocks();
});

describe("one ring, one place to answer it", () => {
  it("with the popup open on the ringing DM its strip answers and the banner stays away", async () => {
    setActiveChannel(TESS);
    channelsStore.flush();
    await openPopup();
    ringFor(ring);
    expect(accepts()).toHaveLength(1);
    expect(strip().contains(accepts()[0]!)).toBe(true);
    expect(setRing).toHaveBeenLastCalledWith(null, true);
  });

  it("minimising the popup mid-ring gives the answer back to the banner", async () => {
    setActiveChannel(TESS);
    channelsStore.flush();
    await openPopup();
    ringFor(ring);
    popup.minimise();
    // Nothing on screen answers it but the banner, which must come back by itself.
    expect(setRing).toHaveBeenLastCalledWith(ring, false);
    expect(accepts()).toHaveLength(0);
    // Open again: the strip takes the ring back and the banner leaves.
    popup.open(mira);
    expect(accepts()).toHaveLength(1);
    expect(setRing).toHaveBeenLastCalledWith(null, true);
  });

  it("the main chat taking the popup's DM mid-ring leaves the main panel the only Accept", async () => {
    setActiveChannel(TESS);
    channelsStore.flush();
    await openPopup();
    ringFor(ring);
    expect(accepts()).toHaveLength(1);

    // Something other than the popup puts the ringing DM in the main chat.
    setActiveChannel(MIRA);
    channelsStore.flush();
    sync();
    expect(popup.isExpanded()).toBe(false);
    expect(strip().dataset.state).toBe("none");
    expect(accepts()).toHaveLength(1);
    expect(main.showsRingFor(MIRA)).toBe(true);
    expect(accepts()[0]!.closest("[data-testid=dm-call-panel]")).not.toBeNull();
    expect(setRing).toHaveBeenLastCalledWith(null, true);
  });

  it("the ring ending clears the strip and the tab's ring", async () => {
    setActiveChannel(TESS);
    channelsStore.flush();
    await openPopup();
    ringFor(ring);
    expect(callSurfaces.getState().ringingChannelId).toBe(MIRA);
    ringFor(null);
    callSurfaces.flush();
    expect(accepts()).toHaveLength(0);
    expect(callSurfaces.getState().ringingChannelId).toBeNull();
    expect(setRing).toHaveBeenLastCalledWith(null, false);
  });

  it("closing the chat lets the page stop telling its strip anything", async () => {
    await openPopup();
    ringFor(ring);
    popup.destroy();
    expect(document.querySelector("[data-testid=deck-dm-popup-callstrip]")).toBeNull();
    // A ring after the strip is gone reaches only the banner.
    ringFor({ ...ring });
    expect(setRing).toHaveBeenLastCalledWith(ring, false);
  });
});
