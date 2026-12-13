// A share on Windows picks from OwnCord's own list and the app captures the
// pick itself; when it cannot, the web path (Windows' picker) takes over.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as mocks from "../../helpers/screenShareTracksMocks";
import type { LocalTrack } from "livekit-client";
import { expectConsole } from "../../helpers/console";
import {
  enableScreenshare,
  setScreenSourcePicker,
  fakeVideoTrack,
  fakeRoom,
  fakeDeps,
  expectAnnounced,
  useScreenShareTracksHarness,
} from "../../helpers/screenShareTracksHarness";

vi.mock("@lib/voice/shareFps", (importOriginal) => mocks.voiceShareFpsMock(importOriginal));
vi.mock("@lib/voice/h264Profile", () => mocks.voiceH264ProfileMock());
vi.mock("@lib/voice/shareResolutionRecovery", () => mocks.shareResolutionRecoveryMock());
vi.mock("../../../src/features/voice/videoCodec", (importOriginal) =>
  mocks.voiceVideoCodecMock(importOriginal),
);
vi.mock("livekit-client", (importOriginal) => mocks.livekitClientMock(importOriginal));
vi.mock("@lib/prefs/preferences", () => mocks.prefsPreferencesMock());
vi.mock("../../../src/features/voice/native/devices", () => mocks.nativeDevicesMock());

const host = vi.hoisted(() => ({
  wanted: vi.fn(),
  pick: vi.fn(),
  create: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("../../../src/features/voice/hostShare", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/features/voice/hostShare")>()),
  hostShareWanted: host.wanted,
  pickHostShare: host.pick,
  createHostShareTracks: host.create,
}));
vi.mock("@lib/ui/toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lib/ui/toast")>()),
  showToast: host.toast,
}));

const { createLocalScreenTracks } = mocks;

useScreenShareTracksHarness();

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130";

function onWindows(): void {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WINDOWS);
}

const webStep = vi.fn();

beforeEach(() => {
  host.wanted.mockReset().mockResolvedValue(true);
  host.pick.mockReset();
  host.create.mockReset();
  host.toast.mockReset();
  webStep.mockReset().mockResolvedValue({ source: "os", quality: "medium", fps: 30 });
  setScreenSourcePicker(webStep);
});

afterEach(() => {
  setScreenSourcePicker(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function state() {
  return { manualScreenTracks: [] as LocalTrack[] } as Parameters<typeof enableScreenshare>[0];
}

describe("the Windows one-step share", () => {
  it("captures the source picked in OwnCord's list, with no second picker", async () => {
    onWindows();
    host.pick.mockResolvedValue({
      source: "screen:7",
      surface: "monitor",
      quality: "high",
      fps: 60,
      audio: false,
    });
    const video = fakeVideoTrack();
    host.create.mockResolvedValue([video]);
    const rig = fakeRoom();
    const deps = fakeDeps(rig.room);
    const s = state();

    await enableScreenshare(s, deps);

    expect(host.pick).toHaveBeenCalledWith("medium", 30, expect.any(Function));
    expect(webStep).not.toHaveBeenCalled();
    expect(host.create).toHaveBeenCalledWith({
      source: "screen:7",
      surface: "monitor",
      fps: 60,
      maxWidth: 1920,
      maxHeight: 1080,
    });
    expect(createLocalScreenTracks).not.toHaveBeenCalled();
    expect(rig.publishTrack).toHaveBeenCalledWith(video, expect.anything());
    expectAnnounced(deps, "voice_screenshare", true);
    expect(s.quality).toBe("high");
  });

  it("asks Windows instead when the app cannot capture the pick", async () => {
    onWindows();
    host.pick.mockResolvedValue({
      source: "window:5:9",
      surface: "window",
      quality: "medium",
      fps: 30,
      audio: false,
    });
    host.create.mockRejectedValue(new Error("host capture: failed"));
    const web = fakeVideoTrack();
    createLocalScreenTracks.mockResolvedValue([web]);
    const rig = fakeRoom();

    await enableScreenshare(state(), fakeDeps(rig.room));

    expectConsole("warn", /Windows' picker asks instead/);
    expect(host.toast).toHaveBeenCalledWith(
      "OwnCord couldn't capture that directly, so Windows will ask what to share.",
      "info",
    );
    expect(createLocalScreenTracks).toHaveBeenCalledOnce();
    expect(rig.publishTrack).toHaveBeenCalledWith(web, expect.anything());
  });

  it("starts nothing when OwnCord's list is closed", async () => {
    onWindows();
    host.pick.mockResolvedValue(null);
    const rig = fakeRoom();
    const deps = fakeDeps(rig.room);

    await enableScreenshare(state(), deps);

    expect(host.create).not.toHaveBeenCalled();
    expect(createLocalScreenTracks).not.toHaveBeenCalled();
    expect(webStep).not.toHaveBeenCalled();
    expect(deps.onError).not.toHaveBeenCalled();
  });

  it("takes the web path when the list has nothing or the switch is off", async () => {
    onWindows();
    host.pick.mockResolvedValue("unavailable");
    createLocalScreenTracks.mockResolvedValue([fakeVideoTrack()]);
    await enableScreenshare(state(), fakeDeps(fakeRoom().room));
    expect(webStep).toHaveBeenCalledWith(expect.objectContaining({ osPicker: true }));

    host.wanted.mockResolvedValue(false);
    webStep.mockClear();
    await enableScreenshare(state(), fakeDeps(fakeRoom().room));
    expect(host.pick).toHaveBeenCalledOnce();
    expect(webStep).toHaveBeenCalledOnce();
    expect(host.create).not.toHaveBeenCalled();
  });

  it("is not asked off Windows", async () => {
    createLocalScreenTracks.mockResolvedValue([fakeVideoTrack()]);
    await enableScreenshare(state(), fakeDeps(fakeRoom().room));
    expect(host.wanted).not.toHaveBeenCalled();
    expect(webStep).toHaveBeenCalledOnce();
  });
});
