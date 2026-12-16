import { describe, it, expect, vi, beforeEach } from "vitest";
import { loggerMock } from "../helpers/loggerMock";

const { mockLoadPref } = vi.hoisted(() => ({
  mockLoadPref: vi.fn((_key: string, defaultVal: unknown) => defaultVal),
}));

vi.mock("@lib/prefs/preferences", () => ({
  loadPref: (key: string, defaultVal: unknown) => mockLoadPref(key, defaultVal),
  savePref: vi.fn(),
}));

vi.mock("@lib/logger", () => loggerMock());

vi.mock("@stores/voice.store", () => ({
  setLocalCamera: vi.fn(),
  setLocalScreenshare: vi.fn(),
  bumpLocalShareRev: vi.fn(),
}));

import {
  getScreenShareFps,
  getEffectiveScreenShareFps,
  getScreenShareMaxBitrate,
  getScreenShareCaptureOptions,
  getCameraQuality,
  getScreenShareQuality,
  getScreenShareMode,
  isScreenShareSimulcast,
  type StreamQuality,
} from "../../src/features/voice/screenShare";
import {
  cameraSimulcastLayers,
  videoLayerOptions,
  screenShareDegradation,
  screenVideoPublishOptions,
  applyScreenShareContentHint,
  SCREENSHARE_PRESETS,
  SCREENSHARE_PUBLISH_BITRATES,
  CAMERA_PRESETS,
  cameraPublishOptions,
} from "../../src/lib/voice/videoPresets";
import {
  screenShareSimulcastLayers,
  SCREENSHARE_SIMULCAST_LAYERS,
  SCREENSHARE_LOWRES_SIMULCAST_LAYERS,
} from "../../src/lib/voice/videoShareModes";
import { captureOptions } from "../../src/features/voice/native/screenTrack";
import { createLocalScreenTracks } from "livekit-client";

const SCREENSHARE_AUDIO_CAPTURE = {
  restrictOwnAudio: true,
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 2,
};

/** Turn the sharer's "Send a backup copy" switch on. */
function withBackupLayer(): void {
  mockLoadPref.mockImplementation((key: string, defaultVal: unknown) =>
    key === "screenShareBackupLayer" ? true : defaultVal,
  );
}

function setPolicy(value: unknown): void {
  mockLoadPref.mockImplementation((key: string, defaultVal: unknown) =>
    key === "shareMotionPolicy" ? value : defaultVal,
  );
}

describe("screen share FPS", () => {
  beforeEach(() => {
    mockLoadPref.mockReset();
    mockLoadPref.mockImplementation((_key: string, defaultVal: unknown) => defaultVal);
  });

  describe("getScreenShareFps", () => {
    it("defaults to 30 in detail mode and 60 in motion mode", () => {
      expect(getScreenShareFps()).toBe(30);
      expect(getScreenShareFps("motion")).toBe(60);
    });

    it("accepts 15 and 60, and reads a saved 120 as 60 while 120 is hidden", () => {
      mockLoadPref.mockReturnValue(15);
      expect(getScreenShareFps()).toBe(15);
      mockLoadPref.mockReturnValue(60);
      expect(getScreenShareFps()).toBe(60);
      mockLoadPref.mockReturnValue(120);
      expect(getScreenShareFps()).toBe(60);
    });

    it("falls back to 30 on garbage values", () => {
      for (const garbage of [45, 0, -1, "60", null, undefined, NaN]) {
        mockLoadPref.mockReturnValue(garbage);
        expect(getScreenShareFps()).toBe(30);
      }
    });
  });

  describe("getEffectiveScreenShareFps", () => {
    it("keeps historical per-quality caps at the default 30", () => {
      expect(getEffectiveScreenShareFps("low", 30)).toBe(5);
      expect(getEffectiveScreenShareFps("medium", 30)).toBe(30);
      expect(getEffectiveScreenShareFps("high", 30)).toBe(30);
      expect(getEffectiveScreenShareFps("source", 30)).toBe(30);
    });

    it("applies explicit 15/60/120 overrides to every quality", () => {
      const qualities: StreamQuality[] = ["low", "medium", "high", "source"];
      for (const q of qualities) {
        expect(getEffectiveScreenShareFps(q, 15)).toBe(15);
        expect(getEffectiveScreenShareFps(q, 60)).toBe(60);
        expect(getEffectiveScreenShareFps(q, 120)).toBe(120);
      }
    });
  });

  describe("screen share quality presets", () => {
    it("captures medium at 720p30 and high at 1080p30", () => {
      expect(getScreenShareCaptureOptions("medium", 30).resolution).toMatchObject({
        width: 1280,
        height: 720,
        frameRate: 30,
      });
      expect(getScreenShareCaptureOptions("high", 30).resolution).toMatchObject({
        width: 1920,
        height: 1080,
        frameRate: 30,
      });
    });

    it("defaults stream mode to detail (Crisp Desktop: 1080p30), and motion to 720p60", () => {
      expect(getScreenShareMode()).toBe("detail");
      expect(getScreenShareQuality()).toBe("high");
      expect(getScreenShareQuality("motion")).toBe("medium");
      expect(mockLoadPref).toHaveBeenCalledWith("screenShareQuality", "high");
    });

    it("keeps the camera on the streamQuality pref, defaulting to medium (720p)", () => {
      expect(getCameraQuality()).toBe("medium");
      expect(mockLoadPref).toHaveBeenCalledWith("streamQuality", "medium");
    });

    it("reads the two prefs independently and rejects garbage", () => {
      mockLoadPref.mockImplementation((key: string) =>
        key === "screenShareQuality" ? "source" : "low",
      );
      expect(getScreenShareQuality()).toBe("source");
      expect(getCameraQuality()).toBe("low");
      mockLoadPref.mockReturnValue("ultra");
      expect(getScreenShareQuality()).toBe("high");
      expect(getCameraQuality()).toBe("medium");
    });

    it("sends one layer at every quality in detail mode, and adds backup on >720p motion shares", () => {
      for (const quality of ["low", "medium", "high", "source"] as const)
        for (const fps of [15, 30, 60, 120])
          expect(isScreenShareSimulcast(quality, fps, "detail")).toBe(false);
      expect(isScreenShareSimulcast("high", 60, "motion")).toBe(true);
      expect(isScreenShareSimulcast("source", 60, "motion")).toBe(true);
      expect(isScreenShareSimulcast("medium", 60, "motion")).toBe(false);
    });

    it("with the backup copy explicitly on, simulcasts medium, high, and source (except 120 fps high/source)", () => {
      withBackupLayer();
      expect(isScreenShareSimulcast("low", 30)).toBe(false);
      expect(isScreenShareSimulcast("medium", 30)).toBe(true);
      expect(isScreenShareSimulcast("high", 30)).toBe(true);
      expect(isScreenShareSimulcast("source", 30)).toBe(true);
      expect(isScreenShareSimulcast("high", 120)).toBe(false);
      expect(isScreenShareSimulcast("source", 120)).toBe(false);
      expect(isScreenShareSimulcast("high", 60)).toBe(true);
      expect(isScreenShareSimulcast("medium", 120)).toBe(true);
    });

    it("adds 720p@15fps backup for >720p shares and 360p@15fps backup for 720p shares", () => {
      expect(SCREENSHARE_SIMULCAST_LAYERS).toHaveLength(1);
      const [layer720] = SCREENSHARE_SIMULCAST_LAYERS;
      expect(layer720).toMatchObject({ width: 1280, height: 720 });
      expect(layer720!.encoding.maxBitrate).toBeLessThanOrEqual(1_200_000);
      expect(layer720!.encoding.maxFramerate).toBe(15);

      expect(screenShareSimulcastLayers("high")).toBe(SCREENSHARE_SIMULCAST_LAYERS);
      expect(screenShareSimulcastLayers("source")).toBe(SCREENSHARE_SIMULCAST_LAYERS);
      expect(screenShareSimulcastLayers("medium")).toBe(SCREENSHARE_LOWRES_SIMULCAST_LAYERS);
      expect(SCREENSHARE_LOWRES_SIMULCAST_LAYERS[0]).toMatchObject({
        width: 640,
        height: 360,
        encoding: { maxBitrate: 450_000, maxFramerate: 15 },
      });
    });
  });

  describe("getScreenShareMaxBitrate", () => {
    it("returns tuned bitrates per mode and frame rate, keeping historical base map", () => {
      expect(SCREENSHARE_PUBLISH_BITRATES.source).toBe(10_000_000);
      expect(getScreenShareMaxBitrate("high", 30, "detail")).toBe(3_000_000);
      expect(getScreenShareMaxBitrate("high", 15, "detail")).toBe(2_250_000);
      expect(getScreenShareMaxBitrate("high", 30, "motion")).toBe(5_000_000);
      expect(getScreenShareMaxBitrate("high", 60, "motion")).toBe(7_500_000);
      expect(getScreenShareMaxBitrate("source", 60, "motion")).toBe(11_000_000);
      expect(getScreenShareMaxBitrate("source", 120, "motion")).toBe(15_000_000);
    });
  });

  describe("screenShareDegradation", () => {
    it("maintains resolution in detail mode and framerate in motion mode", () => {
      expect(screenShareDegradation()).toBe("maintain-resolution");
      expect(screenShareDegradation("detail")).toBe("maintain-resolution");
      expect(screenShareDegradation("motion")).toBe("maintain-framerate");
    });
  });

  describe("applyScreenShareContentHint & camera source parity", () => {
    it("applies contentHint across all codecs without clearing non-VP8 codecs", () => {
      const opts = getScreenShareCaptureOptions("high", 30, "detail");
      for (const codec of ["vp8", "vp9", "h264", "h265"] as const) {
        const track = { contentHint: "" } as MediaStreamTrack;
        applyScreenShareContentHint(track, opts, codec);
        expect(track.contentHint).toBe("detail");
      }
      const motionOpts = getScreenShareCaptureOptions("high", 60, "motion");
      for (const codec of ["vp8", "vp9", "h264", "h265"] as const) {
        const track = { contentHint: "" } as MediaStreamTrack;
        applyScreenShareContentHint(track, motionOpts, codec);
        expect(track.contentHint).toBe("motion");
      }
    });

    it("gives camera presets explicit 4K@30 source parity and frameRate", () => {
      expect(CAMERA_PRESETS.source.resolution).toEqual({
        width: 3840,
        height: 2160,
        frameRate: 30,
      });
      expect(cameraPublishOptions("vp8", "source").videoEncoding).toEqual({
        maxBitrate: 8_000_000,
        maxFramerate: 30,
      });
    });
  });

  describe("getScreenShareCaptureOptions", () => {
    it("injects frameRate into presets that have a resolution", () => {
      const opts = getScreenShareCaptureOptions("high", 60);
      expect(opts.resolution?.frameRate).toBe(60);
      expect(opts.resolution?.width).toBe(SCREENSHARE_PRESETS.high.resolution?.width);
      expect(opts.audio).toEqual(SCREENSHARE_AUDIO_CAPTURE);
    });

    it("keeps the per-quality fps at the default setting", () => {
      expect(getScreenShareCaptureOptions("low", 30).resolution?.frameRate).toBe(5);
      expect(getScreenShareCaptureOptions("medium", 30).resolution?.frameRate).toBe(30);
    });

    it.each([15, 30, 60, 120])("gives source the zero-size sentinel at %i fps", (fps) => {
      const opts = getScreenShareCaptureOptions("source", fps);
      expect(opts).not.toBe(SCREENSHARE_PRESETS.source);
      expect(opts.resolution).toEqual({ width: 0, height: 0, frameRate: fps });
      expect(opts.video).toEqual({ frameRate: fps });
      expect(opts.audio).toEqual(SCREENSHARE_AUDIO_CAPTURE);
    });

    it("sends source at the default frame rate to getDisplayMedia with no size cap", async () => {
      const getDisplayMedia = vi.fn((_constraints: DisplayMediaStreamOptions) =>
        Promise.reject(new Error("picker closed")),
      );
      Object.defineProperty(navigator, "mediaDevices", {
        value: { getDisplayMedia },
        configurable: true,
      });
      try {
        await expect(
          createLocalScreenTracks(getScreenShareCaptureOptions("source", 30)),
        ).rejects.toThrow("picker closed");
      } finally {
        delete (navigator as { mediaDevices?: unknown }).mediaDevices;
      }
      expect(getDisplayMedia.mock.calls[0]?.[0].video).toEqual({ frameRate: 30 });
    });

    it.each([
      ["source", 30, { fps: 30, maxWidth: 0, maxHeight: 0 }],
      ["source", 60, { fps: 60, maxWidth: 0, maxHeight: 0 }],
      ["high", 30, { fps: 30, maxWidth: 1920, maxHeight: 1080 }],
    ] as const)("maps %s at %i fps to the Linux host's capture as %o", (quality, fps, want) => {
      expect(captureOptions(getScreenShareCaptureOptions(quality, fps))).toEqual(want);
    });

    it("captures screen audio unprocessed and stereo, excluding the call itself", () => {
      for (const quality of ["low", "medium", "high", "source"] as const) {
        expect(getScreenShareCaptureOptions(quality, 30).audio).toEqual(SCREENSHARE_AUDIO_CAPTURE);
        expect(SCREENSHARE_PRESETS[quality].audio).toEqual(SCREENSHARE_AUDIO_CAPTURE);
      }
    });

    it("does not mutate the shared presets", () => {
      const before = SCREENSHARE_PRESETS.high.resolution?.frameRate;
      getScreenShareCaptureOptions("high", 120);
      expect(SCREENSHARE_PRESETS.high.resolution?.frameRate).toBe(before);
    });
  });
});

describe("videoLayerOptions", () => {
  beforeEach(() => {
    mockLoadPref.mockImplementation((_key: string, defaultVal: unknown) => defaultVal);
  });

  it("configures spatial SVC for VP9 cameras (L2T3_KEY for medium, L3T3_KEY for high/source, L1T3 for low)", () => {
    expect(videoLayerOptions("camera", "vp9", "low", 15)).toEqual({
      simulcast: false,
      scalabilityMode: "L1T3",
    });
    expect(videoLayerOptions("camera", "vp9", "medium", 30)).toEqual({
      simulcast: true,
      scalabilityMode: "L2T3_KEY",
    });
    expect(videoLayerOptions("camera", "vp9", "high", 30)).toEqual({
      simulcast: true,
      scalabilityMode: "L3T3_KEY",
    });
    expect(videoLayerOptions("camera", "vp9", "source", 30)).toEqual({
      simulcast: true,
      scalabilityMode: "L3T3_KEY",
    });
  });

  it("configures L1T3 for VP9 screen shares with optional backup simulcast layer", () => {
    expect(videoLayerOptions("screen", "vp9", "low", 30, 0, "detail")).toEqual({
      simulcast: false,
      scalabilityMode: "L1T3",
    });
    expect(videoLayerOptions("screen", "vp9", "high", 30, 0, "detail")).toEqual({
      simulcast: false,
      scalabilityMode: "L1T3",
    });
    expect(videoLayerOptions("screen", "vp9", "high", 120, 0, "motion")).toEqual({
      simulcast: false,
      scalabilityMode: "L1T3",
    });
    expect(videoLayerOptions("screen", "vp9", "high", 60, 0, "motion")).toEqual({
      simulcast: true,
      scalabilityMode: "L1T3",
      screenShareSimulcastLayers: [...SCREENSHARE_SIMULCAST_LAYERS],
    });
    expect(videoLayerOptions("screen", "vp9", "source", 60, 0, "motion")).toEqual({
      simulcast: true,
      scalabilityMode: "L1T3",
      screenShareSimulcastLayers: [...SCREENSHARE_SIMULCAST_LAYERS],
    });
  });

  it.each(["vp8", "h264", "h265"] as const)("keeps today's camera options for %s", (codec) => {
    expect(videoLayerOptions("camera", codec, "low", 15)).toEqual({ simulcast: true });
    expect(videoLayerOptions("camera", codec, "medium", 30)).toEqual({ simulcast: true });
    expect(videoLayerOptions("camera", codec, "source", 30)).toEqual({ simulcast: false });
    expect(videoLayerOptions("camera", codec, "high", 30)).toEqual({
      simulcast: true,
      videoSimulcastLayers: cameraSimulcastLayers("high"),
    });
  });

  it.each(["vp8", "h264", "h265"] as const)(
    "sends a detail screen share as one layer by default for %s",
    (codec) => {
      for (const quality of ["low", "medium", "high", "source"] as const)
        expect(videoLayerOptions("screen", codec, quality, 30, 0, "detail")).toEqual({
          simulcast: false,
        });
    },
  );

  it.each(["vp8", "h264", "h265"] as const)(
    "keeps the backup copy's screen share options for %s with 360p/720p backup split",
    (codec) => {
      withBackupLayer();
      expect(videoLayerOptions("screen", codec, "medium", 30)).toEqual({
        simulcast: true,
        screenShareSimulcastLayers: [...SCREENSHARE_LOWRES_SIMULCAST_LAYERS],
      });
      expect(videoLayerOptions("screen", codec, "high", 60)).toEqual({
        simulcast: true,
        screenShareSimulcastLayers: [...SCREENSHARE_SIMULCAST_LAYERS],
      });
      expect(videoLayerOptions("screen", codec, "high", 120)).toEqual({ simulcast: false });
      expect(videoLayerOptions("screen", codec, "low", 30)).toEqual({ simulcast: false });
      expect(videoLayerOptions("screen", codec, "source", 30)).toEqual({
        simulcast: true,
        screenShareSimulcastLayers: [...SCREENSHARE_SIMULCAST_LAYERS],
      });
    },
  );
  describe("shareMotionPolicy test arm", () => {
    const QUALITIES = ["low", "medium", "high", "source"] as const;
    const ARMS = [
      ["detail-resolution", "detail", "maintain-resolution"],
      ["detail-balanced", "detail", "balanced"],
      ["detail-framerate", "detail", "maintain-framerate"],
      ["motion-resolution", "motion", "maintain-resolution"],
      ["motion-balanced", "motion", "balanced"],
      ["motion-framerate", "motion", "maintain-framerate"],
    ] as const;

    it("legacy matches the selected stream mode (detail default: detail hint, maintain-resolution)", () => {
      for (const quality of QUALITIES) {
        const opts = getScreenShareCaptureOptions(quality, 30);
        expect(opts.contentHint).toBe("detail");
        expect(screenVideoPublishOptions("vp8", quality, 30).degradationPreference).toBe(
          "maintain-resolution",
        );
      }
      for (const quality of ["medium", "high", "source"] as const) {
        expect(getScreenShareCaptureOptions(quality, 60, "motion").contentHint).toBe("motion");
      }
      expect(getScreenShareCaptureOptions("low", 30, "motion").contentHint).toBeUndefined();
      expect(
        screenVideoPublishOptions("vp8", "source", 60, 0, "motion").degradationPreference,
      ).toBe("maintain-framerate");
    });

    it.each(ARMS)("%s sets hint %s and degradation %s for every quality", (policy, hint, deg) => {
      setPolicy(policy);
      for (const quality of QUALITIES) {
        expect(getScreenShareCaptureOptions(quality, 30).contentHint).toBe(hint);
        expect(screenVideoPublishOptions("vp8", quality, 30).degradationPreference).toBe(deg);
      }
      expect(getScreenShareCaptureOptions("source", 60).contentHint).toBe(hint);
    });

    it("does not touch the rest of the capture options", () => {
      const before = getScreenShareCaptureOptions("high", 60);
      setPolicy("motion-balanced");
      const after = getScreenShareCaptureOptions("high", 60);
      expect({ ...after, contentHint: before.contentHint }).toEqual(before);
    });

    it("an unknown stored value behaves as legacy", () => {
      setPolicy("sideways");
      expect(getScreenShareCaptureOptions("low", 30, "motion").contentHint).toBeUndefined();
      expect(getScreenShareCaptureOptions("high", 30, "motion").contentHint).toBe("motion");
      expect(screenVideoPublishOptions("vp8", "medium", 30).degradationPreference).toBe(
        "maintain-resolution",
      );
    });
  });
});
