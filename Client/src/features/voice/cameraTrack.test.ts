import { describe, it, expect, vi, beforeEach } from "vitest";
import type { VoiceRoom } from "@lib/voice/voiceRoom";

const links = vi.hoisted(() => ({
  setLocalCamera: vi.fn(),
  nativeCameraSupport: vi.fn(async () => ({ ok: false })),
  channelPeerDecode: vi.fn(),
  h264GpuPublish: vi.fn(() => false),
  resolveCodecChoice: vi.fn(),
}));
vi.mock("./shareHostLinks", () => links);
const capture = vi.hoisted(() => ({
  createCameraTrack: vi.fn(),
  hasCameraTracks: vi.fn(() => false),
}));
vi.mock("../../lib/voice/videoCapture", () => capture);
vi.mock("@lib/logger", () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("@lib/prefs/preferences", () => ({
  loadPref: (_k: string, fallback: unknown) => fallback,
}));

import { enableCamera } from "./cameraTrack";
import type { CameraTrackState, VideoTrackDeps } from "./videoTrackState";

// livekit-client's Track.sourceToProto: camera is 1, microphone 2, screen share 3.
function room(sources: number[] | undefined): VoiceRoom {
  return {
    localParticipant: {
      permissions:
        sources === undefined ? undefined : { canPublish: true, canPublishSources: sources },
    },
  } as unknown as VoiceRoom;
}

function deps(r: VoiceRoom): { deps: VideoTrackDeps; onError: ReturnType<typeof vi.fn> } {
  const onError = vi.fn();
  return {
    onError,
    deps: {
      getRoom: () => r,
      getWs: () => ({ send: vi.fn() }),
      onError,
      reapplyAudioPipeline: vi.fn(),
    } as unknown as VideoTrackDeps,
  };
}

const state = (): CameraTrackState => ({ manualCameraTrack: null });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("enableCamera without the camera grant", () => {
  it("says why and never opens the device or flips the camera on", async () => {
    const r = room([2, 3]);
    const { deps: d, onError } = deps(r);
    await enableCamera(state(), d);
    expect(onError).toHaveBeenCalledWith("You don't have permission to use video here");
    expect(capture.createCameraTrack).not.toHaveBeenCalled();
    expect(links.setLocalCamera).not.toHaveBeenCalled();
  });

  it("goes on to open the device when the grant has the camera", async () => {
    capture.createCameraTrack.mockRejectedValueOnce(new DOMException("no", "NotFoundError"));
    const { deps: d, onError } = deps(room([1, 2]));
    await enableCamera(state(), d);
    expect(links.setLocalCamera).toHaveBeenCalledWith(true);
    expect(capture.createCameraTrack).toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("camera"));
    expect(onError).not.toHaveBeenCalledWith("You don't have permission to use video here");
  });

  it("maps a refused publish to the permission message, not a device failure", async () => {
    const refused = Object.assign(new Error("failed to publish track, insufficient permissions"), {
      name: "PublishTrackError",
      status: 403,
    });
    capture.createCameraTrack.mockRejectedValueOnce(refused);
    const { deps: d, onError } = deps(room(undefined));
    await enableCamera(state(), d);
    expect(onError).toHaveBeenCalledWith("You don't have permission to use video here");
    expect(links.setLocalCamera).toHaveBeenLastCalledWith(false);
  });
});
