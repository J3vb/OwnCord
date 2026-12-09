/**
 * U1(b): the Notifications tab gains a "Notification level" control
 * (All / Mentions only / Nothing), global, defaulting to Mentions only.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { mockNotifier } = vi.hoisted(() => ({
  mockNotifier: {
    readsOsPermission: true,
    permissionGranted: vi.fn().mockResolvedValue(true),
    requestPermission: vi.fn(),
  },
}));

vi.mock("../../src/platform/desktop", () => ({
  desktop: { notifier: mockNotifier },
}));

import { useNotificationsTabHost } from "../helpers/notificationsTabHost";
import { setChannelMutesHost } from "../../src/lib/prefs/channelMutes";
import {
  getGlobalNotificationLevel,
  setGlobalNotificationLevel,
} from "@lib/prefs/notificationLevel";
import {
  resetServerNotificationDefaults,
  setServerNotificationDefault,
} from "@lib/prefs/notificationDefaults";

const { build } = useNotificationsTabHost();

beforeEach(() => {
  localStorage.clear();
  setChannelMutesHost(null);
});

describe("NotificationsTab — notification level", () => {
  it("offers All, Mentions only and Nothing, with Mentions only selected by default", () => {
    const tab = build();
    const group = tab.querySelector<HTMLElement>("[data-testid='notification-level']")!;
    expect(group).not.toBeNull();
    const options = [...group.querySelectorAll<HTMLElement>("[role='radio']")];
    expect(options.map((o) => o.textContent)).toEqual([
      "All messages",
      "Only @mentions",
      "Nothing",
    ]);
    expect(options.map((o) => o.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
  });

  it("saves the chosen level", () => {
    const tab = build();
    const nothing = tab.querySelector<HTMLElement>("[data-testid='notification-level-nothing']")!;
    nothing.click();
    expect(getGlobalNotificationLevel()).toBe("nothing");
    expect(nothing.getAttribute("aria-checked")).toBe("true");
  });

  it("reflects a stored level on open", () => {
    setGlobalNotificationLevel("all");
    const tab = build();
    const all = tab.querySelector<HTMLElement>("[data-testid='notification-level-all']")!;
    expect(all.getAttribute("aria-checked")).toBe("true");
  });
});

// D2(b): the ringtone has its own switch, on by default, so turning message
// sounds off does not silence a ringing phone.
describe("NotificationsTab — incoming call sound", () => {
  it("is on by default and saves its own preference, apart from message sounds", () => {
    const tab = build();
    const toggle = tab.querySelector<HTMLElement>(
      "[role='switch'][aria-label='Incoming call sound']",
    )!;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    toggle.click();

    expect(localStorage.getItem("owncord:settings:callSounds")).toBe("false");
    expect(localStorage.getItem("owncord:settings:notificationSounds")).toBeNull();
  });
});

describe("NotificationsTab - the server row follows the admin's default", () => {
  const followOption = (tab: HTMLElement): HTMLOptionElement =>
    tab.querySelector<HTMLSelectElement>("[data-testid='server-notification-level']")!.options[0]!;

  beforeEach(() => {
    setChannelMutesHost("admin-default.example");
  });

  afterEach(() => {
    resetServerNotificationDefaults();
    setChannelMutesHost(null);
  });

  it("says follow global while the admin set no default", () => {
    expect(followOption(build()).textContent).toBe("Follow global setting");
  });

  it("names the admin's default, and relabels at once when it changes while open", () => {
    setGlobalNotificationLevel("all");
    setServerNotificationDefault("mentions");
    const tab = build();
    expect(followOption(tab).textContent).toBe("Use server default (Only @mentions)");

    setServerNotificationDefault("all");
    expect(followOption(tab).textContent).toBe("Use server default (All messages)");

    setServerNotificationDefault("");
    expect(followOption(tab).textContent).toBe("Follow global setting");
  });

  it("says follow global while the admin's default is louder than the global level", () => {
    setGlobalNotificationLevel("nothing");
    setServerNotificationDefault("all");
    expect(followOption(build()).textContent).toBe("Follow global setting");
  });

  it("relabels at once when the global level changes while open", () => {
    setGlobalNotificationLevel("all");
    setServerNotificationDefault("all");
    const tab = build();
    expect(followOption(tab).textContent).toBe("Use server default (All messages)");

    tab.querySelector<HTMLElement>("[data-testid='notification-level-mentions']")!.click();
    expect(getGlobalNotificationLevel()).toBe("mentions");
    expect(followOption(tab).textContent).toBe("Follow global setting");
  });
});
