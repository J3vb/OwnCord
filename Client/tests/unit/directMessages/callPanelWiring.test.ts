/** What the page hands the DM call panel, and the kit the popup chat's strip comes from. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  callPanelBase,
  createPopupCallKit,
  POPUP_CALL_TEST_ID,
} from "../../../src/features/direct-messages/callPanelWiring";
import type {
  DmCallPanelComponent,
  DmCallPanelOptions,
} from "../../../src/features/direct-messages/DmCallPanel";
import type { VideoPanelHost } from "../../../src/features/voice/VideoModeController";
import type { PageApi, PageState } from "../../../src/pages/main-page/pageState";
import { setConnectionStatus } from "../../../src/stores/ui.store";

const showToast = vi.hoisted(() => vi.fn());
vi.mock("../../../src/lib/ui/toast", () => ({ showToast }));

const strip = (_options?: DmCallPanelOptions): DmCallPanelComponent =>
  ({
    setOutgoing: vi.fn(),
    ownsCall: vi.fn(() => false),
    videoElement: vi.fn(() => null),
    setVideoActive: vi.fn(),
  }) as unknown as DmCallPanelComponent;

let st: {
  popupCallPanel: DmCallPanelComponent | null;
  popupCallHost: unknown;
  outgoingCall: unknown;
  ringCtrl: unknown;
  videoModeCtrl: { checkVideoMode: ReturnType<typeof vi.fn> };
};
const grid = { setPeople: vi.fn() };
let pg: { syncRingSurfaces: ReturnType<typeof vi.fn>; ringCallees: ReturnType<typeof vi.fn> };

beforeEach(() => {
  showToast.mockClear();
  setConnectionStatus("connected");
  st = {
    popupCallPanel: null,
    popupCallHost: null,
    videoModeCtrl: { checkVideoMode: vi.fn() },
    outgoingCall: { current: () => ({ channelId: 50, phase: "ringing", pending: [10] }) },
    ringCtrl: { decline: vi.fn() },
  };
  pg = { syncRingSurfaces: vi.fn(), ringCallees: vi.fn() };
});

const base = (): ReturnType<typeof callPanelBase> =>
  callPanelBase(st as unknown as PageState, pg as unknown as PageApi, {
    onMuteToggle: vi.fn(),
    onDeafenToggle: vi.fn(),
    onCameraToggle: vi.fn(),
    onScreenshareToggle: vi.fn(),
    onDisconnect: vi.fn(),
  });

const kitOf = (create = vi.fn(strip)) =>
  createPopupCallKit(st as unknown as PageState, pg as unknown as PageApi, base(), create, grid);

describe("the popup call kit", () => {
  it("makes a popup strip with its own test id, the shared grid and the video controller's re-check", () => {
    const create = vi.fn(strip);
    kitOf(create).create();
    const options = create.mock.calls[0]![0]!;
    expect(options.surface).toBe("popup");
    expect(options.testId).toBe(POPUP_CALL_TEST_ID);
    // The grid is the page's own.
    options.videoGrid!.setPeople([]);
    expect(grid.setPeople).toHaveBeenCalledWith([]);
    options.onVideoHostChange!();
    expect(st.videoModeCtrl.checkVideoMode).toHaveBeenCalledTimes(1);
  });

  it("attaching publishes the strip, tells it the call going out, and re-decides the ring's surface", () => {
    const panel = strip();
    kitOf().attach(panel);
    expect(st.popupCallPanel).toBe(panel);
    // The video controller reads the strip as a host, whose calls reach the strip.
    const host = st.popupCallHost as VideoPanelHost;
    expect(host.ownsCall(50)).toBe(false);
    expect(panel.ownsCall).toHaveBeenCalledWith(50);
    host.setActive(true);
    expect(panel.setVideoActive).toHaveBeenCalledWith(true);
    expect(panel.setOutgoing).toHaveBeenCalledWith({
      channelId: 50,
      phase: "ringing",
      pending: [10],
    });
    expect(pg.syncRingSurfaces).toHaveBeenCalledTimes(1);
  });

  it("detaching clears only the strip that is attached, so a late detach never unpublishes a newer one", () => {
    const kit = kitOf();
    const old = strip();
    const next = strip();
    kit.attach(old);
    kit.attach(next);
    kit.detach(old);
    expect(st.popupCallPanel).toBe(next);
    expect(st.popupCallHost).not.toBeNull();
    kit.detach(next);
    expect(st.popupCallPanel).toBeNull();
    expect(st.popupCallHost).toBeNull();
    // Each detach hands the ring back to whoever should answer it.
    expect(pg.syncRingSurfaces).toHaveBeenCalledTimes(4);
  });

  it("syncRing asks the page to re-decide", () => {
    kitOf().syncRing();
    expect(pg.syncRingSurfaces).toHaveBeenCalledTimes(1);
  });
});

describe("the panel callbacks", () => {
  it("Ring again rings the DM, or says the socket is down", () => {
    base().onRingAgain(50);
    expect(pg.ringCallees).toHaveBeenCalledWith(50);
    setConnectionStatus("reconnecting");
    base().onRingAgain(50);
    expect(pg.ringCallees).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledTimes(1);
  });
});
