/**
 * The DM call panel as the Deck popup chat's call strip (`surface: "popup"`):
 * it shows the call of the DM it is handed, not the open channel's, as one row
 * under the popup's header, and leaves the main chat's panel, the video grid
 * and the Back button alone.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as mocks from "../../helpers/dmCallPanelMocks";
import {
  createDmCallPanel,
  type DmCallPanelComponent,
  type DmCallPanelOptions,
} from "../../../src/features/direct-messages/DmCallPanel";
import { readCallClock } from "../../../src/features/direct-messages/callClock";
import { channelsStore } from "../../../src/stores/channels.store";
import { voiceStore } from "../../../src/stores/voice.store";
import { claimBack } from "../../../src/lib/ui/backHistory";
import { usePhone } from "../../helpers/phoneMedia";
import {
  DM,
  OTTO,
  SELF,
  host,
  options,
  patchVoice,
  q,
  ring,
  setVoice,
  vu,
  type MockedOptions,
} from "../../helpers/dmCallPanelHarness";

vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());
vi.mock("../../../src/features/voice/peerVerification", (importOriginal) =>
  mocks.voicePeerVerificationMock(importOriginal),
);
vi.mock("../../../src/lib/ui/backHistory", () => ({
  claimBack: vi.fn(() => ({ release: vi.fn() })),
}));

const TEST_ID = "deck-dm-popup-callstrip";

let strip: DmCallPanelComponent | null = null;

/** The popup's strip, mounted in the harness host, as the page's kit makes it. */
function mountStrip(opts: MockedOptions = options()): {
  opts: MockedOptions;
  root: HTMLElement;
  strip: DmCallPanelComponent;
} {
  strip = createDmCallPanel({
    ...(opts as unknown as DmCallPanelOptions),
    surface: "popup",
    testId: TEST_ID,
  });
  strip.mount(host);
  return { opts, root: host.querySelector<HTMLElement>(`[data-testid='${TEST_ID}']`)!, strip };
}

afterEach(() => {
  strip?.destroy?.();
  strip = null;
  vi.useRealTimers();
  vi.mocked(claimBack).mockClear();
});

describe("DmCallPanel popup surface", () => {
  it("shows nothing until it is handed a DM, then follows that DM and not the open channel", () => {
    setVoice(DM, [vu(SELF), vu(OTTO)]);
    // The open channel is the call's DM, which would show the main panel's view.
    const { root, strip: s } = mountStrip();
    expect(root.hidden).toBe(true);
    expect(s.ownsCall(DM)).toBe(false);

    s.showDm(DM);
    expect(root.hidden).toBe(false);
    expect(root.dataset.state).toBe("connected");

    // The main chat moves elsewhere: the strip still shows its own DM.
    channelsStore.setState((prev) => ({ ...prev, activeChannelId: 7 }));
    channelsStore.flush();
    expect(root.hidden).toBe(false);

    s.showDm(null);
    expect(root.hidden).toBe(true);
    expect(root.dataset.state).toBe("none");
  });

  it("a voice call is mute, deafen, camera, share and leave on one row, with no collapse or resizer", () => {
    setVoice(DM, [vu(SELF), vu(OTTO)]);
    patchVoice({ voiceStatus: "connected" });
    const { opts, root, strip: s } = mountStrip();
    s.showDm(DM);
    for (const id of ["dcp-mute", "dcp-deafen", "dcp-camera", "dcp-share", "dcp-leave"]) {
      expect(q(root, id), id).not.toBeNull();
    }
    expect(q(root, "dcp-collapse")).toBeNull();
    expect(q(root, "dcp-resize")).toBeNull();
    expect(root.querySelector(".dcp-top")).toBeNull();
    expect(root.classList.contains("dm-call-panel--expanded")).toBe(false);
    expect(root.querySelectorAll(".dcp-timer")).toHaveLength(1);

    q(root, "dcp-mute")!.click();
    q(root, "dcp-leave")!.click();
    expect(opts.onMuteToggle).toHaveBeenCalledTimes(1);
    expect(opts.onLeave).toHaveBeenCalledTimes(1);
  });

  it("calling out shows Calling… with the controls, and an unanswered ring adds Ring again", () => {
    setVoice(DM, [vu(SELF)]);
    const { opts, root, strip: s } = mountStrip();
    s.showDm(DM);
    s.setOutgoing({ channelId: DM, phase: "ringing", pending: [OTTO] });
    expect(root.dataset.state).toBe("outgoing");
    expect(root.querySelector(".dcp-status")!.textContent).toBe("Calling…");
    expect(q(root, "dcp-leave")).not.toBeNull();

    s.setOutgoing({ channelId: DM, phase: "no-answer", pending: [] });
    expect(root.dataset.state).toBe("unanswered");
    expect(root.querySelector(".dcp-status")!.textContent).toBe("No answer");
    q(root, "dcp-ring-again")!.click();
    expect(opts.onRingAgain).toHaveBeenCalledWith(DM);
  });

  it("a ring for its DM is Accept and Decline, and showsRingFor says so only while it shows that DM", () => {
    const { opts, root, strip: s } = mountStrip();
    s.setIncoming(ring);
    // Handed no DM yet: the banner is still the one answer surface.
    expect(s.showsRingFor(DM)).toBe(false);
    expect(q(root, "dcp-accept")).toBeNull();

    s.showDm(DM);
    expect(s.showsRingFor(DM)).toBe(true);
    expect(s.showsRingFor(DM + 1)).toBe(false);
    q(root, "dcp-accept")!.click();
    expect(opts.onAccept).toHaveBeenCalledWith(false);
    q(root, "dcp-decline")!.click();
    expect(opts.onDecline).toHaveBeenCalledTimes(1);

    s.showDm(null);
    expect(s.showsRingFor(DM)).toBe(false);
    expect(q(root, "dcp-accept")).toBeNull();
  });

  it("a call you could join is the Join strip", () => {
    setVoice(null, [vu(OTTO)]);
    const { opts, root, strip: s } = mountStrip();
    s.showDm(DM);
    expect(root.dataset.state).toBe("live");
    q(root, "dcp-join")!.click();
    expect(opts.onJoin).toHaveBeenCalledWith(DM);
  });

  it("has its own root and live-region ids, so the main panel's stay unique", () => {
    setVoice(DM, [vu(SELF), vu(OTTO)]);
    const { root, strip: s } = mountStrip();
    s.showDm(DM);
    expect(host.querySelector("[data-testid='dm-call-panel']")).toBeNull();
    expect(host.querySelector("[data-testid='dm-call-live']")).toBeNull();
    expect(root.querySelector(`[data-testid='${TEST_ID}-live']`)).not.toBeNull();
  });

  it("never hosts the video grid, claims Back, or touches the shared grid's tiles", () => {
    // On a phone the main chat's call view claims Back; the popup's strip has no view to collapse.
    usePhone();
    setVoice(DM, [vu(SELF), vu(OTTO)]);
    patchVoice({ voiceStatus: "connected" });
    const { opts, strip: s } = mountStrip();
    s.showDm(DM);
    s.setVideoActive(true);
    expect(s.videoElement()).toBeNull();
    s.showDm(null);
    s.destroy?.();
    strip = null;
    expect(opts.videoGrid.setPeople).not.toHaveBeenCalled();
    expect(claimBack).not.toHaveBeenCalled();
  });

  it("times the call from the shared clock, not from when the strip was made", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
    setVoice(DM, [vu(SELF), vu(OTTO)]);
    // The page stamped the call when Otto joined, 12 s before this popup opened.
    readCallClock(voiceStore.getState(), SELF);
    vi.advanceTimersByTime(12_000);
    const { root, strip: s } = mountStrip();
    s.showDm(DM);
    expect(root.querySelector(".dcp-timer")!.textContent).toBe("00:12");
    vi.advanceTimersByTime(3_000);
    expect(root.querySelector(".dcp-timer")!.textContent).toBe("00:15");
  });
});
