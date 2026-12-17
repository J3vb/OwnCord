/**
 * Which of the three alerts (popup, taskbar flash, chime) each notification
 * entry point raises, under every preference and focus combination. Each case
 * waits for the asynchronous popup path to settle before asserting that
 * something did NOT happen.
 */
import { makePayload } from "../helpers/chatPayload";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as mocks from "../helpers/notificationsMocks";
import { makeDm } from "../helpers/dmHarness";
import {
  notifyChannelActivity,
  notifyIncomingMessage,
  notifyMention,
} from "../../src/features/notifications/notifications";
import { channelsStore } from "../../src/stores/channels.store";
import { dmStore } from "../../src/stores/dm.store";
import { messagesStore } from "../../src/stores/messages.store";
import { setBlockedByMe } from "../../src/stores/blocks.store";
import { setPopupSurface } from "../../src/stores/popupSurface";
import { addLogListener, setLogLevel, type LogEntry } from "../../src/lib/logger";
import type { ChannelActivityEntry, ChatMessagePayload } from "../../src/lib/types";
import {
  MENTION_NOTES,
  MESSAGE_NOTES,
  mockOscillator,
  testPrefs,
  shouldTauriNotifThrow,
  sendNotificationMock,
} from "../helpers/notificationsMocks";
import { useNotificationsHarness } from "../helpers/notificationsHarness";

vi.mock("../../src/lib/prefs/preferences", (importOriginal) =>
  mocks.prefsPreferencesMock(importOriginal),
);
vi.mock("../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());
vi.mock("@tauri-apps/plugin-notification", () => mocks.pluginNotificationMock());
vi.mock("@tauri-apps/api/core", () => mocks.apiCoreMock());
vi.mock("@tauri-apps/api/event", () => mocks.apiEventMock());
vi.mock("@tauri-apps/api/window", () => mocks.apiWindowMock());

// The popup body loads the markdown tokenizer lazily; load it once up front so
// the first case is not slower than the rest.
await import("../../src/lib/text/markdown");
const { invoke } = await import("@tauri-apps/api/core");
const { getCurrentWindow } = await import("@tauri-apps/api/window");
const flashSpy = getCurrentWindow().requestUserAttention as ReturnType<typeof vi.fn>;
const popupSpy = invoke as ReturnType<typeof vi.fn>;
const oscillator = mockOscillator;

function activity(flags: Partial<ChannelActivityEntry> = {}): ChannelActivityEntry {
  return {
    channel_id: 1,
    message_id: 42,
    author_id: 2,
    mentions_you: false,
    mentions_everyone: false,
    ...flags,
  };
}

const message = (overrides: Partial<ChatMessagePayload> = {}): ChatMessagePayload =>
  makePayload({ id: 7, ...overrides });

interface Alerts {
  readonly popups: number;
  readonly flashes: number;
  /** Oscillators the chimes started: one per note, so a message chime counts
   *  MESSAGE_NOTES and a mention's MENTION_NOTES. */
  readonly chimes: number;
}

/** Waits for the asynchronous popup path, then counts what was raised. */
async function alerts(): Promise<Alerts> {
  await new Promise((resolve) => setTimeout(resolve, 40));
  return {
    popups: popupSpy.mock.calls.filter((call) => call[0] === "notify_message").length,
    flashes: flashSpy.mock.calls.length,
    chimes: oscillator.start.mock.calls.length,
  };
}

/** One popup, one flash and one chime of `notes` notes. */
const all = (notes: number): Alerts => ({ popups: 1, flashes: 1, chimes: notes });
const NONE: Alerts = { popups: 0, flashes: 0, chimes: 0 };

/** An entry point, and how many notes its chime has. */
type EntryPoint = readonly [string, () => void, number];
const ENTRY_POINTS: readonly EntryPoint[] = [
  ["a mention in an unwatched channel", () => notifyMention(1), MENTION_NOTES],
  ["a channel activity entry", () => notifyChannelActivity(activity()), MESSAGE_NOTES],
];

function dmChannel(channelId: number) {
  const user = { id: 2, username: "bob", avatar: "", status: "online" };
  return makeDm({ channelId, recipient: user, participants: [user] });
}

let hasFocus: ReturnType<typeof vi.spyOn>;

useNotificationsHarness();

beforeEach(() => {
  popupSpy.mockClear();
  flashSpy.mockClear();
  oscillator.start.mockClear();
  shouldTauriNotifThrow.value = false;
  setBlockedByMe([]);
  hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
});

afterEach(() => {
  vi.restoreAllMocks();
  setLogLevel("warn");
});

describe.each(ENTRY_POINTS)("%s", (_name, fire, notes) => {
  it("raises the popup, the flash and the chime when no preference is set", async () => {
    fire();
    expect(await alerts()).toEqual(all(notes));
  });

  it("drops only the popup when desktop notifications are off", async () => {
    testPrefs.set("desktopNotifications", false);
    fire();
    expect(await alerts()).toEqual({ popups: 0, flashes: 1, chimes: notes });
  });

  it("drops only the flash when the taskbar flash is off", async () => {
    testPrefs.set("flashTaskbar", false);
    fire();
    expect(await alerts()).toEqual({ popups: 1, flashes: 0, chimes: notes });
  });

  it("drops only the chime when notification sounds are off", async () => {
    testPrefs.set("notificationSounds", false);
    fire();
    expect(await alerts()).toEqual({ popups: 1, flashes: 1, chimes: 0 });
  });

  it("raises the popup alone when the flash and the sounds are off", async () => {
    testPrefs.set("flashTaskbar", false);
    testPrefs.set("notificationSounds", false);
    fire();
    expect(await alerts()).toEqual({ popups: 1, flashes: 0, chimes: 0 });
  });

  it("raises the flash alone when the popup and the sounds are off", async () => {
    testPrefs.set("desktopNotifications", false);
    testPrefs.set("notificationSounds", false);
    fire();
    expect(await alerts()).toEqual({ popups: 0, flashes: 1, chimes: 0 });
  });

  it("raises nothing when all three are off", async () => {
    testPrefs.set("desktopNotifications", false);
    testPrefs.set("flashTaskbar", false);
    testPrefs.set("notificationSounds", false);
    fire();
    expect(await alerts()).toEqual(NONE);
  });

  it("only chimes while the window is focused on another channel", async () => {
    hasFocus.mockReturnValue(true);
    channelsStore.setState((prev) => ({ ...prev, activeChannelId: 99 }));
    fire();
    expect(await alerts()).toEqual({ popups: 0, flashes: 0, chimes: notes });
  });

  it("raises nothing for the channel the focused window is showing", async () => {
    hasFocus.mockReturnValue(true);
    fire();
    expect(await alerts()).toEqual(NONE);
  });

  it("alerts for the focused channel when a jump left it detached from the live tail", async () => {
    hasFocus.mockReturnValue(true);
    messagesStore.setState((prev) => ({ ...prev, detachedChannels: new Set([1]) }));
    fire();
    expect(await alerts()).toEqual(all(notes));
  });

  it("raises nothing under Do Not Disturb", async () => {
    testPrefs.set("userStatus", "dnd");
    fire();
    expect(await alerts()).toEqual(NONE);
  });

  it("raises nothing for a direct message conversation", async () => {
    dmStore.setState(() => ({ channels: [dmChannel(1)] }));
    fire();
    expect(await alerts()).toEqual(NONE);
  });
});

const threadEntry = (): ChannelActivityEntry => activity({ channel_id: 91 });

describe("a followed thread", () => {
  const thread = { parentId: 1, name: "Release plan", watching: false };

  it("stays quiet while the reader has it open, even if its own id counts as detached", async () => {
    hasFocus.mockReturnValue(true);
    messagesStore.setState((prev) => ({ ...prev, detachedChannels: new Set([91]) }));
    notifyChannelActivity(threadEntry(), { ...thread, watching: true });
    expect(await alerts()).toEqual(NONE);
  });

  it("only chimes while the reader has a different thread open", async () => {
    hasFocus.mockReturnValue(true);
    notifyChannelActivity(threadEntry(), thread);
    expect(await alerts()).toEqual({ popups: 0, flashes: 0, chimes: MESSAGE_NOTES });
  });

  it("alerts fully when nothing is focused", async () => {
    notifyChannelActivity(threadEntry(), thread);
    expect(await alerts()).toEqual(all(MESSAGE_NOTES));
  });
});

describe("notifyChannelActivity filters", () => {
  it("still alerts for a plain message while Suppress @everyone is on", async () => {
    testPrefs.set("suppressEveryone", true);
    notifyChannelActivity(activity());
    expect(await alerts()).toEqual(all(MESSAGE_NOTES));
  });

  it("alerts for an @everyone message when Suppress @everyone is not set", async () => {
    notifyChannelActivity(activity({ mentions_everyone: true }));
    expect(await alerts()).toEqual(all(MENTION_NOTES));
  });

  it("drops an @everyone message when Suppress @everyone is on", async () => {
    testPrefs.set("suppressEveryone", true);
    notifyChannelActivity(activity({ mentions_everyone: true }));
    expect(await alerts()).toEqual(NONE);
  });

  it("folds a second plain message into the first alert but always announces a mention", async () => {
    notifyChannelActivity(activity());
    notifyChannelActivity(activity({ message_id: 43 }));
    expect(await alerts()).toEqual(all(MESSAGE_NOTES));

    notifyChannelActivity(activity({ message_id: 44, mentions_you: true }));
    expect(await alerts()).toEqual({
      popups: 2,
      flashes: 2,
      chimes: MESSAGE_NOTES + MENTION_NOTES,
    });
  });

  it("does not let a muted-out popup that was never shown start a coalescing window", async () => {
    testPrefs.set("desktopNotifications", false);
    testPrefs.set("flashTaskbar", false);
    testPrefs.set("notificationSounds", false);
    notifyChannelActivity(activity());
    expect(await alerts()).toEqual(NONE);

    testPrefs.clear();
    testPrefs.set("notificationLevel", "all");
    notifyChannelActivity(activity({ message_id: 43 }));
    expect(await alerts()).toEqual(all(MESSAGE_NOTES));
  });
});

describe("notification coalescing window", () => {
  it("folds messages inside five seconds and announces again at exactly five", async () => {
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1_000_000);
    notifyChannelActivity(activity());
    expect((await alerts()).popups).toBe(1);

    now.mockReturnValue(1_004_999);
    notifyChannelActivity(activity({ message_id: 43 }));
    expect((await alerts()).popups).toBe(1);

    now.mockReturnValue(1_005_000);
    notifyChannelActivity(activity({ message_id: 44 }));
    expect((await alerts()).popups).toBe(2);
  });

  it("measures the window from the last alert that was shown", async () => {
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(2_000_000);
    notifyIncomingMessage(message({ id: 1 }));
    expect((await alerts()).popups).toBe(1);

    now.mockReturnValue(2_003_000);
    notifyIncomingMessage(message({ id: 2 }));
    expect((await alerts()).popups).toBe(1);

    now.mockReturnValue(2_006_000);
    notifyIncomingMessage(message({ id: 3 }));
    expect((await alerts()).popups).toBe(2);
  });
});

describe("a message in the popup chat's DM", () => {
  const DM = 5;
  beforeEach(() => {
    dmStore.setState(() => ({ channels: [dmChannel(DM)] }));
    channelsStore.setState((prev) => ({ ...prev, activeChannelId: 99 }));
  });
  afterEach(() => setPopupSurface(null));

  it("raises nothing while the popup is expanded in the focused window", async () => {
    hasFocus.mockReturnValue(true);
    setPopupSurface(DM);
    notifyIncomingMessage(message({ channel_id: DM }));
    expect(await alerts()).toEqual(NONE);
  });

  it("alerts fully while the popup is expanded in a window that is not focused", async () => {
    setPopupSurface(DM);
    notifyIncomingMessage(message({ channel_id: DM }));
    expect(await alerts()).toEqual(all(MESSAGE_NOTES));
  });

  it("alerts as for any DM while the popup is minimised", async () => {
    notifyIncomingMessage(message({ channel_id: DM }));
    expect(await alerts()).toEqual(all(MESSAGE_NOTES));
  });

  it("only chimes while the popup is minimised and the window is focused on another channel", async () => {
    hasFocus.mockReturnValue(true);
    notifyIncomingMessage(message({ channel_id: DM }));
    expect(await alerts()).toEqual({ popups: 0, flashes: 0, chimes: MESSAGE_NOTES });
  });
});

describe("notifyIncomingMessage defaults", () => {
  it("flashes the taskbar when the preference was never set", async () => {
    notifyIncomingMessage(message());
    expect(await alerts()).toEqual(all(MESSAGE_NOTES));
  });
});

async function bodyOf(payload: ChatMessagePayload): Promise<string> {
  notifyIncomingMessage(payload);
  await alerts();
  return String(sendNotificationMock.mock.calls.at(-1)?.[0]?.body);
}

describe("popup bodies", () => {
  it("shows the words of a message even when it also carries attachments", async () => {
    const attachments = [{ id: 1 }, { id: 2 }] as unknown as ChatMessagePayload["attachments"];
    expect(await bodyOf(message({ content: "look at these", attachments }))).toBe("look at these");
  });

  it("counts the attachments of a message with no words", async () => {
    const attachments = [{ id: 1 }, { id: 2 }] as unknown as ChatMessagePayload["attachments"];
    expect(await bodyOf(message({ content: "", attachments }))).toBe("sent 2 attachments");
  });

  it("leaves the body empty for a message with neither words nor attachments", async () => {
    expect(await bodyOf(message({ content: "" }))).toBe("");
  });
});

function stubNotification(permission: string, requested: string) {
  const shown: Array<{ title: string; options: unknown; popup: EventTarget }> = [];
  const requestPermission = vi.fn().mockResolvedValue(requested);
  const original = globalThis.Notification;
  class FakeNotification extends EventTarget {
    static permission = permission;
    static requestPermission = requestPermission;
    constructor(title: string, options: unknown) {
      super();
      shown.push({ title, options, popup: this });
    }
  }
  (globalThis as Record<string, unknown>).Notification = FakeNotification;
  return {
    shown,
    requestPermission,
    restore: () => {
      (globalThis as Record<string, unknown>).Notification = original;
    },
  };
}

describe("the web notification fallback", () => {
  afterEach(() => {
    shouldTauriNotifThrow.value = false;
  });

  it("asks for permission when it is undecided and shows the popup once granted", async () => {
    shouldTauriNotifThrow.value = true;
    const web = stubNotification("default", "granted");
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    try {
      notifyIncomingMessage(message({ content: "hi there" }));
      await alerts();

      expect(web.requestPermission).toHaveBeenCalledTimes(1);
      expect(web.shown).toHaveLength(1);
      expect(web.shown[0]!.title).toBe("TestUser in #general");
      expect(web.shown[0]!.options).toEqual({ body: "hi there" });
      web.shown[0]!.popup.dispatchEvent(new Event("click"));
      expect(focus).toHaveBeenCalledOnce();
    } finally {
      web.restore();
    }
  });

  it("shows nothing when the user refuses the permission request", async () => {
    shouldTauriNotifThrow.value = true;
    const web = stubNotification("default", "denied");
    try {
      notifyIncomingMessage(message());
      await alerts();
      expect(web.requestPermission).toHaveBeenCalledTimes(1);
      expect(web.shown).toHaveLength(0);
    } finally {
      web.restore();
    }
  });

  it("logs why it fell back from the native notifier", async () => {
    shouldTauriNotifThrow.value = true;
    const web = stubNotification("granted", "granted");
    setLogLevel("debug");
    const entries: LogEntry[] = [];
    const stop = addLogListener((entry) => entries.push(entry));
    try {
      notifyIncomingMessage(message());
      await alerts();
    } finally {
      stop();
      web.restore();
    }
    const fallback = entries.find((e) => e.message.startsWith("Tauri notification plugin"));
    expect(fallback?.message).toBe(
      "Tauri notification plugin unavailable, falling back to Web API",
    );
    expect(fallback?.component).toBe("notifications");
    expect(fallback?.level).toBe("debug");
  });
});
