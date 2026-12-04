import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./livekitSession", () => cameraSession);

import { startBackgroundCamera } from "./backgroundCamera";
import { type LostMediaRestoreHost, restoreMediaAfterReconnect } from "./localVoiceRestore";
import type { LostMedia } from "./mediaLostNotice";
import type { VoiceRoom } from "@lib/voice/voiceRoom";
import { voiceStore } from "../../stores/voice.store";
import {
  cameraSession,
  resetCameraHost,
  setVisibility,
  settle,
} from "../../../tests/helpers/backgroundCameraHost";

/** A reconnect that has just landed in channel 7 with the camera still off. */
function reconnected(): void {
  voiceStore.setState((s) => ({
    ...s,
    currentChannelId: 7,
    voiceStatus: "connected",
    localCamera: false,
    joinedAt: 1000,
  }));
  voiceStore.flush();
}

function restoreHost(lost: LostMedia): LostMediaRestoreHost & { lost: LostMedia | null } {
  const room = {} as VoiceRoom;
  const host = {
    lost: lost as LostMedia | null,
    sendWatching: vi.fn(),
    getLost: () => host.lost,
    setLost: (next: LostMedia | null) => {
      host.lost = next;
    },
    room: () => room,
    stateType: () => "connected" as const,
    enableCamera: () => cameraSession.enableCamera(),
    enableScreenshare: vi.fn(async () => {}),
  };
  return host;
}

describe("restoring the camera a reconnect dropped", () => {
  let owner: AbortController;

  beforeEach(() => {
    resetCameraHost();
    owner = new AbortController();
  });

  afterEach(() => owner.abort());

  it("turns it on at once when the app is on screen", async () => {
    startBackgroundCamera(owner.signal);
    reconnected();
    restoreMediaAfterReconnect(restoreHost({ camera: true, screenshare: false }));
    await vi.waitFor(() => expect(cameraSession.enableCamera).toHaveBeenCalledTimes(1));
  });

  it("waits for the user to come back when the reconnect lands with the app hidden", async () => {
    startBackgroundCamera(owner.signal);
    setVisibility("hidden");
    reconnected();
    restoreMediaAfterReconnect(restoreHost({ camera: true, screenshare: false }));
    await settle();
    expect(cameraSession.enableCamera).not.toHaveBeenCalled();
    setVisibility("visible");
    await vi.waitFor(() => expect(cameraSession.enableCamera).toHaveBeenCalledTimes(1));
    expect(voiceStore.getState().localCamera).toBe(true);
  });

  it("turns it on while hidden where nothing follows the page (no Android app)", async () => {
    setVisibility("hidden");
    reconnected();
    restoreMediaAfterReconnect(restoreHost({ camera: true, screenshare: false }));
    await vi.waitFor(() => expect(cameraSession.enableCamera).toHaveBeenCalledTimes(1));
  });
});
