import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { showActionToast, closeToast } = vi.hoisted(() => {
  const close = vi.fn();
  return { closeToast: close, showActionToast: vi.fn(() => close) };
});
vi.mock("@lib/ui/toast", () => ({ showActionToast }));
vi.mock("../../platform/desktop", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../platform/desktop")>();
  return {
    desktop: {
      ...real.desktop,
      pushRegistration: { ...real.desktop.pushRegistration, supported: true },
    },
  };
});

import { startPushSetupNotice } from "./pushSetupNotice";
import { INITIAL_PUSH_STATE, pushStore, setPushSetting } from "./store";

describe("startPushSetupNotice", () => {
  let stop: (() => void) | null = null;

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    pushStore.setState(() => INITIAL_PUSH_STATE);
    pushStore.flush();
  });
  afterEach(() => {
    stop?.();
    stop = null;
  });

  it("points at Settings > Notifications once no push app is set up", () => {
    const openNotifications = vi.fn();
    stop = startPushSetupNotice(openNotifications);
    setPushSetting("checking");
    pushStore.flush();
    expect(showActionToast).not.toHaveBeenCalled();

    setPushSetting("install");
    pushStore.flush();
    expect(showActionToast).toHaveBeenCalledTimes(1);
    const [message, , action] = showActionToast.mock.calls[0] as unknown as [
      string,
      string,
      { label: string; run: () => void },
    ];
    expect(message).toContain("ntfy");
    action.run();
    expect(openNotifications).toHaveBeenCalledTimes(1);
  });

  it("is shown once per device, across pages and states", () => {
    stop = startPushSetupNotice(vi.fn());
    setPushSetting("choose");
    pushStore.flush();
    setPushSetting("install");
    pushStore.flush();
    stop();
    stop = null;
    expect(closeToast).toHaveBeenCalledTimes(1);

    // The next page (a restart, another server) does not show it again.
    stop = startPushSetupNotice(vi.fn());
    expect(showActionToast).toHaveBeenCalledTimes(1);
  });

  it("says nothing while push works or is off", () => {
    stop = startPushSetupNotice(vi.fn());
    for (const setting of ["on", "server-off", "muted", "failed"] as const) {
      setPushSetting(setting);
      pushStore.flush();
    }
    expect(showActionToast).not.toHaveBeenCalled();
  });
});
