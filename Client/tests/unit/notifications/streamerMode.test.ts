// In streamer mode an OS notification names neither the sender nor the
// channel and leaves the message out; with it off the popup is unchanged.
import { beforeEach, describe, expect, it, vi } from "vitest";

const notifier = vi.hoisted(() => ({
  permissionGranted: vi.fn(async () => true),
  requestPermission: vi.fn(async () => true),
  showMessage: vi.fn(async () => undefined),
  flashTaskbar: vi.fn(async () => undefined),
}));

vi.mock("../../../src/platform/desktop", () => ({ desktop: { notifier } }));

// Runs while the popup body is being built, to switch streamer mode on mid-way.
const duringBody = vi.hoisted(() => ({ hook: null as (() => void) | null }));
vi.mock("../../../src/lib/text/markdown", () => ({
  markdownToPlainText: (text: string) => {
    duringBody.hook?.();
    return text;
  },
}));

const { fireDesktopNotification } = await import("../../../src/lib/notificationDelivery");
const { savePref } = await import("../../../src/lib/prefs/preferences");
const { STREAMER_MODE_PREF, resetStreamerModeForTest, setStreamerModeAuto } =
  await import("../../../src/lib/prefs/streamerMode");

const target = { channelId: 4, messageId: 9, host: "chat.example" };

describe("notifications in streamer mode", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStreamerModeForTest();
    notifier.showMessage.mockClear();
    duringBody.hook = null;
  });

  it("shows the sender and text with streamer mode off", async () => {
    await fireDesktopNotification("Alice in #general", "see you at 8", 0, target);
    expect(notifier.showMessage).toHaveBeenCalledWith("Alice in #general", "see you at 8", target);
  });

  it("shows only that a message came in when switched on by hand", async () => {
    savePref(STREAMER_MODE_PREF, true);
    await fireDesktopNotification("Alice in #general", "my address is 1 Main St", 0, target);
    expect(notifier.showMessage).toHaveBeenCalledWith("OwnCord", "New message", target);
  });

  it("does the same while an automatic reason holds it on", async () => {
    setStreamerModeAuto(true);
    await fireDesktopNotification("Bob mentioned you in #lan", "the wifi code is x", 2, target);
    expect(notifier.showMessage).toHaveBeenCalledWith("OwnCord", "New message", target);
  });

  it("hides the message when streamer mode comes on while the body is built", async () => {
    duringBody.hook = () => setStreamerModeAuto(true);
    await fireDesktopNotification("Alice in #general", "late secret", 0, target);
    expect(notifier.showMessage).toHaveBeenCalledWith("OwnCord", "New message", target);
  });
});
