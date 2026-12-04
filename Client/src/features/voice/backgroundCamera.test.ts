import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./livekitSession", () => cameraSession);

import { holdCameraUntilShown, startBackgroundCamera } from "./backgroundCamera";
import { voiceStore, type VoiceStatus } from "../../stores/voice.store";
import {
  cameraSession,
  resetCameraHost,
  setVisibility,
  settle,
} from "../../../tests/helpers/backgroundCameraHost";

function setCall(channel: number | null, camera: boolean, joinedAt: number | null = 1000): void {
  voiceStore.setState((s) => ({
    ...s,
    currentChannelId: channel,
    voiceStatus: channel === null ? "idle" : "connected",
    localCamera: camera,
    joinedAt: channel === null ? null : joinedAt,
  }));
  voiceStore.flush();
}

function setStatus(status: VoiceStatus): void {
  voiceStore.setState((s) => ({ ...s, voiceStatus: status }));
  voiceStore.flush();
}

/** The camera stays off while the call reconnects, and comes on once it is connected. */
async function turnsOnOnlyOnceConnected(): Promise<void> {
  await settle();
  expect(cameraSession.enableCamera).not.toHaveBeenCalled();
  setStatus("connected");
  await vi.waitFor(() => expect(cameraSession.enableCamera).toHaveBeenCalledTimes(1));
}

describe("background camera", () => {
  let owner: AbortController;

  beforeEach(() => {
    resetCameraHost();
    owner = new AbortController();
  });

  afterEach(() => owner.abort());

  it("pauses the camera in the background and resumes it on return", async () => {
    setCall(7, true);
    startBackgroundCamera(owner.signal);
    setVisibility("hidden");
    await vi.waitFor(() => expect(cameraSession.disableCamera).toHaveBeenCalledTimes(1));
    expect(cameraSession.enableCamera).not.toHaveBeenCalled();
    setVisibility("visible");
    await vi.waitFor(() => expect(cameraSession.enableCamera).toHaveBeenCalledTimes(1));
    expect(cameraSession.disableCamera).toHaveBeenCalledTimes(1);
  });

  it("leaves a camera that was off alone on return", async () => {
    setCall(7, false);
    startBackgroundCamera(owner.signal);
    setVisibility("hidden");
    await settle();
    setVisibility("visible");
    await settle();
    expect(cameraSession.disableCamera).not.toHaveBeenCalled();
    expect(cameraSession.enableCamera).not.toHaveBeenCalled();
  });

  it("does not turn the camera on after leaving the call while hidden", async () => {
    setCall(7, true);
    startBackgroundCamera(owner.signal);
    setVisibility("hidden");
    await vi.waitFor(() => expect(cameraSession.disableCamera).toHaveBeenCalledTimes(1));
    setCall(null, false);
    setVisibility("visible");
    await settle();
    expect(cameraSession.enableCamera).not.toHaveBeenCalled();
  });

  it("does not turn the camera on in another channel joined while hidden", async () => {
    setCall(7, true);
    startBackgroundCamera(owner.signal);
    setVisibility("hidden");
    await vi.waitFor(() => expect(cameraSession.disableCamera).toHaveBeenCalledTimes(1));
    setCall(9, false, 2000);
    setVisibility("visible");
    await settle();
    expect(cameraSession.enableCamera).not.toHaveBeenCalled();
  });

  it("does not start the camera twice or leave it on through quick flips", async () => {
    setCall(7, true);
    startBackgroundCamera(owner.signal);
    setVisibility("hidden");
    setVisibility("visible");
    setVisibility("hidden");
    setVisibility("visible");
    await vi.waitFor(() => expect(voiceStore.getState().localCamera).toBe(true));
    await settle();
    expect(cameraSession.disableCamera.mock.calls.length).toBeLessThanOrEqual(2);
    expect(cameraSession.enableCamera.mock.calls.length).toBe(
      cameraSession.disableCamera.mock.calls.length,
    );
    expect(voiceStore.getState().localCamera).toBe(true);
    const order = [
      ...cameraSession.disableCamera.mock.invocationCallOrder.map((n) => [n, "off"] as const),
      ...cameraSession.enableCamera.mock.invocationCallOrder.map((n) => [n, "on"] as const),
    ]
      .toSorted((a, b) => a[0] - b[0])
      .map((e) => e[1]);
    order.forEach((e, i) => expect(e).toBe(i % 2 === 0 ? "off" : "on"));
  });

  it("keeps the camera off if the app is hidden again before it resumes", async () => {
    setCall(7, true);
    startBackgroundCamera(owner.signal);
    setVisibility("hidden");
    setVisibility("visible");
    setVisibility("hidden");
    await vi.waitFor(() => expect(voiceStore.getState().localCamera).toBe(false));
    await settle();
    expect(cameraSession.enableCamera).not.toHaveBeenCalled();
    setVisibility("visible");
    await vi.waitFor(() => expect(voiceStore.getState().localCamera).toBe(true));
  });

  it("stops listening when its owner aborts", async () => {
    setCall(7, true);
    startBackgroundCamera(owner.signal);
    owner.abort();
    setVisibility("hidden");
    await settle();
    expect(cameraSession.disableCamera).not.toHaveBeenCalled();
  });
  it("resumes after a reconnect that was running when the app came back", async () => {
    setCall(7, true);
    startBackgroundCamera(owner.signal);
    setVisibility("hidden");
    await vi.waitFor(() => expect(cameraSession.disableCamera).toHaveBeenCalledTimes(1));
    setStatus("reconnecting");
    setVisibility("visible");
    await turnsOnOnlyOnceConnected();
  });

  it("pauses once a reconnect that was running when the app was hidden ends", async () => {
    setCall(7, true);
    startBackgroundCamera(owner.signal);
    setStatus("reconnecting");
    setVisibility("hidden");
    await settle();
    expect(cameraSession.disableCamera).not.toHaveBeenCalled();
    setStatus("connected");
    await vi.waitFor(() => expect(cameraSession.disableCamera).toHaveBeenCalledTimes(1));
    setVisibility("visible");
    await vi.waitFor(() => expect(cameraSession.enableCamera).toHaveBeenCalledTimes(1));
  });

  it("holds a camera a reconnect would bring back while hidden, and turns it on on return", async () => {
    // The drop already stopped the camera; the reconnect lands while hidden.
    setCall(7, false);
    startBackgroundCamera(owner.signal);
    setVisibility("hidden");
    expect(holdCameraUntilShown()).toBe(true);
    await settle();
    expect(cameraSession.enableCamera).not.toHaveBeenCalled();
    setVisibility("visible");
    await vi.waitFor(() => expect(cameraSession.enableCamera).toHaveBeenCalledTimes(1));
  });

  it("drops a held camera when the call changes before the user returns", async () => {
    setCall(7, false);
    startBackgroundCamera(owner.signal);
    setVisibility("hidden");
    expect(holdCameraUntilShown()).toBe(true);
    setCall(9, false, 2000);
    setVisibility("visible");
    await settle();
    expect(cameraSession.enableCamera).not.toHaveBeenCalled();
  });

  it("holds a camera for a call still reconnecting, and turns it on once connected and shown", async () => {
    setCall(7, false);
    startBackgroundCamera(owner.signal);
    setVisibility("hidden");
    setStatus("reconnecting");
    expect(holdCameraUntilShown()).toBe(true);
    setVisibility("visible");
    await turnsOnOnlyOnceConnected();
  });

  it("holds nothing while shown, outside a call, or once its owner stopped", () => {
    setCall(7, false);
    startBackgroundCamera(owner.signal);
    expect(holdCameraUntilShown()).toBe(false);
    setVisibility("hidden");
    setStatus("joining");
    expect(holdCameraUntilShown()).toBe(false);
    setStatus("connected");
    owner.abort();
    expect(holdCameraUntilShown()).toBe(false);
  });
});
