// Bringing back the camera and screen share after a reconnect lands: the
// watched streams go out again, a second drop mid-restore keeps what was
// lost, and on Linux a share restarts without the picker but never over one
// the user started by hand.
import { beforeEach, describe, expect, it, vi } from "vitest";

const hostOs = vi.hoisted(() => ({ linux: false }));
const picker = vi.hoisted(() => ({
  armScreenRestart: vi.fn<() => Promise<boolean>>(),
  disarmScreenRestart: vi.fn(),
}));

vi.mock("@lib/hostOs", () => ({
  isLinuxDesktop: () => hostOs.linux,
  isWindowsDesktop: () => false,
}));
vi.mock("../../../../src/features/voice/native/screenPicker", () => picker);
vi.mock("@lib/ui/toast", () => ({ showActionToast: vi.fn(() => () => undefined) }));

import { createDeferred } from "../../../helpers/deferred";
import { expectConsole } from "../../../helpers/console";
import { voiceStore } from "@stores/voice.store";
import { showActionToast } from "@lib/ui/toast";
import type { VoiceRoom } from "@lib/voice/voiceRoom";
import type { LostMedia } from "../../../../src/features/voice/mediaLostNotice";
import type { SessionState } from "../../../../src/features/voice/sessionState";
import {
  restoreMediaAfterReconnect,
  type LostMediaRestoreHost,
} from "../../../../src/features/voice/localVoiceRestore";

const roomA = { name: "room-a" } as unknown as VoiceRoom;
const roomB = { name: "room-b" } as unknown as VoiceRoom;

interface FakeSession {
  room: VoiceRoom | null;
  state: SessionState["type"];
  lost: LostMedia | null;
  readonly calls: string[];
  readonly host: LostMediaRestoreHost & {
    setLost: ReturnType<typeof vi.fn<(lost: LostMedia | null) => void>>;
    enableCamera: ReturnType<typeof vi.fn<() => Promise<void>>>;
    enableScreenshare: ReturnType<typeof vi.fn<() => Promise<void>>>;
  };
}

function fakeSession(lost: LostMedia): FakeSession {
  const s = {
    room: roomA as VoiceRoom | null,
    state: "connected" as SessionState["type"],
    lost: lost as LostMedia | null,
    calls: [] as string[],
  };
  const host = {
    sendWatching: vi.fn(() => s.calls.push("sendWatching")),
    getLost: () => s.lost,
    setLost: vi.fn((next: LostMedia | null) => {
      s.calls.push(`setLost:${JSON.stringify(next)}`);
      s.lost = next;
    }),
    room: () => s.room,
    stateType: () => s.state,
    enableCamera: vi.fn(async () => {
      s.calls.push("enableCamera");
    }),
    enableScreenshare: vi.fn(async () => {
      s.calls.push("enableScreenshare");
    }),
  };
  return Object.assign(s, { host });
}

beforeEach(() => {
  vi.clearAllMocks();
  hostOs.linux = false;
  voiceStore.setState((prev) => ({ ...prev, localCamera: false, localScreenshare: false }));
});

describe("restoring media after a reconnect", () => {
  it("resends watched streams and keeps both losses when a second drop interrupts the camera", async () => {
    const session = fakeSession({ camera: true, screenshare: false });
    const camera = createDeferred();
    session.host.enableCamera.mockImplementation(() => camera.promise);

    restoreMediaAfterReconnect(session.host);
    expect(session.calls).toEqual(["sendWatching", "setLost:null"]);
    expect(session.host.enableCamera).toHaveBeenCalledTimes(1);

    // The second drop: teardown records the share it stopped and a new room
    // takes over while the camera is still coming back.
    session.room = roomB;
    session.state = "reconnecting";
    session.lost = { camera: false, screenshare: true };
    camera.resolve();

    await vi.waitFor(() => expect(session.host.setLost).toHaveBeenCalledTimes(2));
    expect(session.lost).toEqual({ camera: true, screenshare: true });
    expect(session.host.enableScreenshare).not.toHaveBeenCalled();
    expect(showActionToast).not.toHaveBeenCalled();
  });

  it("records nothing more when the restore is superseded by leaving the call", async () => {
    const session = fakeSession({ camera: true, screenshare: false });
    const camera = createDeferred();
    session.host.enableCamera.mockImplementation(() => camera.promise);

    restoreMediaAfterReconnect(session.host);
    session.room = null;
    session.state = "idle";
    camera.resolve();
    await camera.promise;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(session.host.setLost).toHaveBeenCalledTimes(1);
    expect(session.lost).toBeNull();
  });

  it("disarms the Linux share restart even when the share fails to start", async () => {
    hostOs.linux = true;
    const session = fakeSession({ camera: false, screenshare: true });
    picker.armScreenRestart.mockImplementation(async () => {
      session.calls.push("arm");
      return true;
    });
    picker.disarmScreenRestart.mockImplementation(() => session.calls.push("disarm"));
    session.host.enableScreenshare.mockImplementation(async () => {
      session.calls.push("enableScreenshare");
      throw new Error("capture refused");
    });

    restoreMediaAfterReconnect(session.host);

    await vi.waitFor(() => expectConsole("warn", /Restoring media after reconnect failed/));
    expect(session.calls).toEqual([
      "sendWatching",
      "setLost:null",
      "arm",
      "enableScreenshare",
      "disarm",
    ]);
    expect(showActionToast).not.toHaveBeenCalled();
  });

  it("leaves a share the user started while the restart was being armed", async () => {
    hostOs.linux = true;
    const session = fakeSession({ camera: false, screenshare: true });
    const armed = createDeferred<boolean>();
    picker.armScreenRestart.mockImplementation(() => armed.promise);

    restoreMediaAfterReconnect(session.host);
    await vi.waitFor(() => expect(picker.armScreenRestart).toHaveBeenCalledTimes(1));
    voiceStore.setState((prev) => ({ ...prev, localScreenshare: true }));
    armed.resolve(true);

    await vi.waitFor(() => expect(picker.disarmScreenRestart).toHaveBeenCalledTimes(1));
    expect(session.host.enableScreenshare).not.toHaveBeenCalled();
    expect(showActionToast).not.toHaveBeenCalled();
  });
});
