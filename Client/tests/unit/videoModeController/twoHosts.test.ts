/**
 * Two DM call panels can host the one video grid: the main chat's and the Deck
 * popup's strip. The grid goes to the one whose DM is the call's, the main
 * chat's when both are; a host that stops owning it is told it is off, and
 * with no owner the grid's slot is back in the chat column.
 */
import { describe, it, expect, vi } from "vitest";
import * as mocks from "../../helpers/videoModeControllerMocks";
import {
  makeSlots,
  makeVideoGrid,
  makeVoiceState,
  makeController,
  vUser,
  useVideoModeControllerHarness,
} from "../../helpers/videoModeControllerHarness";

vi.mock("@stores/voice.store", () => mocks.voiceStoreMock());
vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());

const { mockVoiceStoreGetState } = mocks;

const DM = 50;
const OTHER_DM = 60;

/** A host that owns whichever channel `state.owns` names, with its own element. */
function fakeHost(owns: number | null) {
  const state = { owns };
  const element = document.createElement("div");
  const host = {
    ownsCall: vi.fn((channelId: number) => state.owns === channelId),
    element: vi.fn(() => element),
    setActive: vi.fn(),
  };
  return { host, state, element };
}

/** The slots mounted in a chat column, so "home" is a place that can be checked. */
function rig() {
  const slots = makeSlots();
  const chatArea = document.createElement("div");
  chatArea.append(slots.messagesSlot, slots.typingSlot, slots.inputSlot, slots.videoGridSlot);
  const main = fakeHost(null);
  const popup = fakeHost(null);
  const videoGrid = makeVideoGrid();
  const ctrl = makeController({
    slots,
    videoGrid,
    chatColumn: chatArea,
    panelHosts: () => [main.host, popup.host],
  });
  return { slots, chatArea, main, popup, ctrl, videoGrid };
}

/** The user is in `channelId` with a remote camera on. */
function inCallWithCamera(channelId: number | null = DM): void {
  mockVoiceStoreGetState.mockReturnValue(
    makeVoiceState({
      currentChannelId: channelId,
      voiceUsers:
        channelId === null
          ? new Map()
          : new Map([
              [
                channelId,
                new Map([
                  [1, vUser(1, "me")],
                  [2, vUser(2, "otto", { camera: true })],
                ]),
              ],
            ]),
    }),
  );
}

describe("VideoModeController with two panel hosts", () => {
  useVideoModeControllerHarness();

  it("the grid goes to the panel that owns the call, whichever list position it has", () => {
    const { slots, chatArea, main, popup, ctrl } = rig();
    popup.state.owns = DM;
    inCallWithCamera();
    ctrl.checkVideoMode();

    expect(popup.element.contains(slots.videoGridSlot)).toBe(true);
    expect(popup.host.setActive).toHaveBeenLastCalledWith(true);
    expect(main.host.setActive).not.toHaveBeenCalledWith(true);
    expect(chatArea.contains(slots.videoGridSlot)).toBe(false);
    // The chat stays: the popup's video never takes the main chat's column.
    expect(slots.messagesSlot.style.display).not.toBe("none");
    expect(ctrl.isVideoMode()).toBe(false);
  });

  it("the main chat's panel wins a tie, and the popup is told it is off", () => {
    const { slots, main, popup, ctrl } = rig();
    popup.state.owns = DM;
    inCallWithCamera();
    ctrl.checkVideoMode();
    expect(popup.element.contains(slots.videoGridSlot)).toBe(true);

    // The main chat takes the popup's DM: for this tick both own the call.
    main.state.owns = DM;
    ctrl.checkVideoMode();

    expect(main.element.contains(slots.videoGridSlot)).toBe(true);
    expect(popup.element.contains(slots.videoGridSlot)).toBe(false);
    expect(main.host.setActive).toHaveBeenLastCalledWith(true);
    expect(popup.host.setActive).toHaveBeenLastCalledWith(false);
  });

  it("a host that stops owning the call gets setActive(false) when the other takes it", () => {
    const { slots, main, popup, ctrl } = rig();
    popup.state.owns = DM;
    inCallWithCamera();
    ctrl.checkVideoMode();
    popup.host.setActive.mockClear();

    popup.state.owns = null;
    main.state.owns = DM;
    ctrl.checkVideoMode();

    expect(popup.host.setActive).toHaveBeenCalledExactlyOnceWith(false);
    expect(main.element.contains(slots.videoGridSlot)).toBe(true);
  });

  it("with no owner the slot is back in the chat column, hidden, and both hosts are off", () => {
    const { slots, chatArea, main, popup, ctrl } = rig();
    popup.state.owns = DM;
    inCallWithCamera();
    ctrl.checkVideoMode();
    expect(chatArea.contains(slots.videoGridSlot)).toBe(false);

    // The popup minimises: it no longer shows the DM.
    popup.state.owns = null;
    ctrl.checkVideoMode();

    expect(chatArea.contains(slots.videoGridSlot)).toBe(true);
    expect(chatArea.lastElementChild).toBe(slots.videoGridSlot);
    expect(slots.videoGridSlot.style.display).toBe("none");
    expect(popup.host.setActive).toHaveBeenLastCalledWith(false);
    expect(main.host.setActive).not.toHaveBeenCalledWith(true);
  });

  it("a call that ends while the popup hosts the grid returns it and turns the popup off", () => {
    const { slots, chatArea, popup, ctrl } = rig();
    popup.state.owns = DM;
    inCallWithCamera();
    ctrl.checkVideoMode();

    inCallWithCamera(null);
    ctrl.checkVideoMode();

    expect(chatArea.contains(slots.videoGridSlot)).toBe(true);
    expect(popup.host.setActive).toHaveBeenLastCalledWith(false);
  });

  it("another call taking over clears the old call's streams and the popup stops owning it", () => {
    const { slots, chatArea, popup, ctrl, videoGrid } = rig();
    popup.state.owns = DM;
    inCallWithCamera();
    ctrl.checkVideoMode();

    // Joined elsewhere: the voice channel moves straight from DM to OTHER_DM.
    inCallWithCamera(OTHER_DM);
    ctrl.checkVideoMode();

    expect(videoGrid.clearStreams).toHaveBeenCalledTimes(1);
    expect(popup.host.ownsCall).toHaveBeenCalledWith(OTHER_DM);
    expect(chatArea.contains(slots.videoGridSlot)).toBe(true);
    expect(popup.host.setActive).toHaveBeenLastCalledWith(false);
  });

  it("a reconnect's roster blip hands the grid home, and the roster's return takes it back", () => {
    const { slots, chatArea, popup, ctrl } = rig();
    popup.state.owns = DM;
    inCallWithCamera();
    ctrl.checkVideoMode();

    // The resync drops the channel from the roster for a moment; currentChannelId survives.
    mockVoiceStoreGetState.mockReturnValue(
      makeVoiceState({ currentChannelId: DM, voiceUsers: new Map() }),
    );
    ctrl.checkVideoMode();
    expect(chatArea.contains(slots.videoGridSlot)).toBe(true);
    expect(popup.host.setActive).toHaveBeenLastCalledWith(false);

    inCallWithCamera();
    ctrl.checkVideoMode();
    expect(popup.element.contains(slots.videoGridSlot)).toBe(true);
    expect(popup.host.setActive).toHaveBeenLastCalledWith(true);
  });

  it("teardown returns the grid and turns the hosting popup off", () => {
    const { slots, chatArea, popup, ctrl } = rig();
    popup.state.owns = DM;
    inCallWithCamera();
    ctrl.checkVideoMode();

    ctrl.destroy();

    expect(chatArea.contains(slots.videoGridSlot)).toBe(true);
    expect(popup.host.setActive).toHaveBeenLastCalledWith(false);
  });

  it("opening the call view leaves the people to the panel that owns the call, whichever it is", () => {
    const { popup, ctrl, videoGrid } = rig();
    popup.state.owns = DM;
    inCallWithCamera();
    ctrl.checkVideoMode();
    ctrl.showVideoGrid();
    expect(videoGrid.setPeople).not.toHaveBeenCalled();
  });

  it("a Watch for a stream in a call a panel owns leaves the chat column alone, whichever panel owns it", () => {
    for (const owner of ["main", "popup"] as const) {
      const { slots, main, popup, ctrl } = rig();
      (owner === "main" ? main : popup).state.owns = DM;
      inCallWithCamera();
      ctrl.checkVideoMode();
      const host = owner === "main" ? main : popup;
      expect(host.element.contains(slots.videoGridSlot)).toBe(true);

      // The sidebar's Watch: check, open the grid, focus the tile.
      ctrl.showVideoGrid();

      expect(ctrl.isVideoMode()).toBe(false);
      expect(slots.messagesSlot.style.display).not.toBe("none");
      expect(host.element.contains(slots.videoGridSlot)).toBe(true);
      expect(slots.videoGridSlot.style.display).toBe("block");
    }
  });

  it("hosts that have not loaded (null) leave the slot home, and none at all is the old no-panel behaviour", () => {
    const slots = makeSlots();
    const chatArea = document.createElement("div");
    chatArea.append(slots.videoGridSlot);
    const ctrl = makeController({ slots, chatColumn: chatArea, panelHosts: () => [null, null] });
    inCallWithCamera();
    ctrl.checkVideoMode();
    expect(chatArea.contains(slots.videoGridSlot)).toBe(true);
    expect(slots.videoGridSlot.style.display).toBe("none");

    const bare = makeSlots();
    const bareArea = document.createElement("div");
    bareArea.append(bare.videoGridSlot);
    makeController({ slots: bare, chatColumn: bareArea }).checkVideoMode();
    expect(bareArea.contains(bare.videoGridSlot)).toBe(true);
    expect(bare.videoGridSlot.style.display).toBe("none");
  });

  it("the old host is turned off before the new one is turned on", () => {
    const { main, popup, ctrl } = rig();
    popup.state.owns = DM;
    inCallWithCamera();
    ctrl.checkVideoMode();
    main.state.owns = DM;
    ctrl.checkVideoMode();
    const off = popup.host.setActive.mock.invocationCallOrder.at(-1)!;
    const on = main.host.setActive.mock.invocationCallOrder.at(-1)!;
    expect(popup.host.setActive).toHaveBeenLastCalledWith(false);
    expect(main.host.setActive).toHaveBeenLastCalledWith(true);
    expect(off).toBeLessThan(on);
  });
});
