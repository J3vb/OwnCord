import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as dispatcherMocks from "../../helpers/dispatcherMocks";
import { setChannelMutesHost } from "../../../src/lib/prefs/channelMutes";
import {
  getChannelNotificationDefault,
  getServerNotificationDefault,
} from "../../../src/lib/prefs/notificationDefaults";
import {
  channelLevelResolver,
  channelNotificationLevel,
  setChannelNotificationLevel,
  setGlobalNotificationLevel,
} from "../../../src/lib/prefs/notificationLevel";
import { runSessionResets } from "../../../src/lib/net/sessionRegistry";
import {
  useDispatcherHarness,
  readyEvent,
  readyChannel,
  mock,
} from "../../helpers/dispatcherHarness";

vi.mock("/src/features/notifications/notifications", () => dispatcherMocks.notificationsMock());
vi.mock("../../../src/features/voice/livekitSession", () => dispatcherMocks.livekitSessionMock());
vi.mock("../../../src/features/voice/screenShare", () => dispatcherMocks.screenShareMock());
vi.mock("@lib/ui/toast", () => dispatcherMocks.toastMock());
vi.mock("../../../src/features/connection/identity", () => dispatcherMocks.identityMock());
vi.mock("../../../src/features/connection/dispatchContext", async (importOriginal) =>
  dispatcherMocks.dispatchContextMock(await importOriginal<object>()),
);

const user = { id: 1, username: "alex", avatar: null, role: "admin" };

function authOk(extra: Record<string, unknown> = {}, replaySource = "none"): void {
  mock.dispatch("auth_ok", {
    user,
    server_name: "S",
    motd: "",
    replay_source: replaySource,
    ...extra,
  });
}

describe("admin default notification levels through the dispatcher", () => {
  useDispatcherHarness();

  beforeEach(() => {
    localStorage.clear();
    setChannelMutesHost("dispatch.example");
    // All, so a default of Only @mentions (which can lower it) shows through.
    setGlobalNotificationLevel("all");
  });

  afterEach(() => {
    runSessionResets("user");
    setChannelMutesHost(null);
    localStorage.clear();
  });

  it("an admin changing the default while members are online reaches the resolver without a reconnect", () => {
    authOk({ notification_default: { level: "all" } });
    mock.dispatch("ready", readyEvent({ channels: [readyChannel({ id: 1 })] }));
    expect(channelNotificationLevel(1)).toBe("all");

    mock.dispatch("notification_default", { level: "mentions" });
    expect(getServerNotificationDefault()).toBe("mentions");
    expect(channelNotificationLevel(1)).toBe("mentions");
    expect(channelLevelResolver()(1)).toBe("mentions");

    mock.dispatch("notification_default", { level: "" });
    expect(getServerNotificationDefault()).toBeNull();
    // Nothing set by the admin: the device's global level decides again.
    setGlobalNotificationLevel("nothing");
    expect(channelNotificationLevel(1)).toBe("nothing");
  });

  it("a channel update sets and clears that channel's default live", () => {
    mock.dispatch("ready", readyEvent({ channels: [readyChannel({ id: 1 })] }));
    expect(channelNotificationLevel(1)).toBe("all");

    mock.dispatch("channel_update", { id: 1, default_notification_level: "mentions" });
    expect(getChannelNotificationDefault(1)).toBe("mentions");
    expect(channelNotificationLevel(1)).toBe("mentions");

    // The server leaves the field out when the channel follows the server again.
    mock.dispatch("channel_update", { id: 1, name: "general" });
    expect(getChannelNotificationDefault(1)).toBeNull();
    expect(channelNotificationLevel(1)).toBe("all");
  });

  it("a created channel carries its default, and a deleted one forgets it", () => {
    mock.dispatch("ready", readyEvent({ channels: [readyChannel({ id: 1 })] }));
    mock.dispatch("channel_create", {
      id: 2,
      name: "news",
      type: "text",
      category: null,
      category_id: 0,
      position: 1,
      can_send: true,
      can_delete_others: false,
      can_pin: false,
      default_notification_level: "all",
    });
    expect(getChannelNotificationDefault(2)).toBe("all");
    mock.dispatch("channel_delete", { id: 2 });
    expect(getChannelNotificationDefault(2)).toBeNull();
  });

  it("ready replaces every channel default, and the member's own choices still win", () => {
    mock.dispatch(
      "ready",
      readyEvent({
        channels: [
          readyChannel({ id: 1, default_notification_level: "all" }),
          readyChannel({ id: 2, name: "two", default_notification_level: "mentions" }),
        ],
      }),
    );
    expect(getChannelNotificationDefault(1)).toBe("all");
    expect(getChannelNotificationDefault(2)).toBe("mentions");

    setChannelNotificationLevel(1, "nothing");
    expect(channelNotificationLevel(1)).toBe("nothing");

    mock.dispatch("ready", readyEvent({ channels: [readyChannel({ id: 2, name: "two" })] }));
    expect(getChannelNotificationDefault(1)).toBeNull();
    expect(getChannelNotificationDefault(2)).toBeNull();
  });

  it("auth_ok restates the server default on a resume, which gets no ready", () => {
    authOk({ notification_default: { level: "all" } }, "buffer");
    expect(getServerNotificationDefault()).toBe("all");
    authOk({ notification_default: { level: "" } }, "db");
    expect(getServerNotificationDefault()).toBeNull();
  });

  it("an older server states nothing, so levels resolve exactly as before", () => {
    setGlobalNotificationLevel("all");
    authOk();
    mock.dispatch("ready", readyEvent({ channels: [readyChannel({ id: 1 })] }));
    mock.dispatch("channel_update", { id: 1, name: "renamed" });
    expect(getServerNotificationDefault()).toBeNull();
    expect(getChannelNotificationDefault(1)).toBeNull();
    expect(channelNotificationLevel(1)).toBe("all");
    expect(channelLevelResolver()(1)).toBe("all");
  });

  it("a session reset drops every admin default", () => {
    authOk({ notification_default: { level: "all" } });
    mock.dispatch(
      "ready",
      readyEvent({ channels: [readyChannel({ id: 1, default_notification_level: "mentions" })] }),
    );
    runSessionResets("server_switch");
    expect(getServerNotificationDefault()).toBeNull();
    expect(getChannelNotificationDefault(1)).toBeNull();
  });

  it("follows server_settings in auth_ok and the frame, over the old field", () => {
    authOk({
      server_settings: { default_notification_level: "mentions" },
      notification_default: { level: "all" },
    });
    expect(getServerNotificationDefault()).toBe("mentions");
    mock.dispatch("server_settings", { settings: { default_notification_level: "all" } });
    expect(getServerNotificationDefault()).toBe("all");
    // A server_settings without the key (a server older than this setting) means none.
    authOk({ server_settings: {} });
    expect(getServerNotificationDefault()).toBeNull();
  });
});
