/**
 * The admin layers of the notification level resolution. Order, first one
 * set wins: the member's channel level, the member's server level, the
 * admin's channel default, the admin's server default, the member's global
 * level.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { setChannelMutesHost } from "@lib/prefs/channelMutes";
import {
  getChannelNotificationDefault,
  getServerNotificationDefault,
  onServerNotificationDefaultsChange,
  replaceChannelNotificationDefaults,
  resetServerNotificationDefaults,
  setChannelNotificationDefault,
  setServerNotificationDefault,
} from "@lib/prefs/notificationDefaults";
import {
  channelLevelResolver,
  channelNotificationLevel,
  defaultNotificationLevelForChannel,
  setChannelNotificationLevel,
  setGlobalNotificationLevel,
  setServerNotificationLevel,
} from "@lib/prefs/notificationLevel";
import { runSessionResets } from "@lib/net/sessionRegistry";

const CH = 7;

/** Both resolvers must agree, so every case asserts the single and the batch one. */
function level(channelId: number = CH): string {
  const single = channelNotificationLevel(channelId);
  expect(channelLevelResolver()(channelId)).toBe(single);
  return single;
}

beforeEach(() => {
  localStorage.clear();
  setChannelMutesHost("defaults.example");
  resetServerNotificationDefaults();
});

afterEach(() => {
  resetServerNotificationDefaults();
  setChannelMutesHost(null);
  localStorage.clear();
});

describe("level resolution with admin defaults", () => {
  it("walks all five layers, first one set wins", () => {
    setGlobalNotificationLevel("nothing");
    expect(level()).toBe("nothing"); // 5: the member's global level

    setServerNotificationDefault("mentions");
    expect(level()).toBe("mentions"); // 4: the admin's server default

    setChannelNotificationDefault(CH, "all");
    expect(level()).toBe("all"); // 3: the admin's channel default

    setServerNotificationLevel("nothing");
    expect(level()).toBe("nothing"); // 2: the member's server level

    setChannelNotificationLevel(CH, "mentions");
    expect(level()).toBe("mentions"); // 1: the member's channel level
  });

  it("the member's server level beats the admin's channel default", () => {
    setChannelNotificationDefault(CH, "all");
    setServerNotificationLevel("mentions");
    expect(level()).toBe("mentions");
  });

  it("a channel without an admin default falls through to the server default", () => {
    setServerNotificationDefault("all");
    setChannelNotificationDefault(CH, "mentions");
    expect(level(CH)).toBe("mentions");
    expect(level(CH + 1)).toBe("all");
  });

  it("what a channel follows when the member chose nothing excludes the member's channel level", () => {
    setChannelNotificationDefault(CH, "all");
    setChannelNotificationLevel(CH, "nothing");
    expect(defaultNotificationLevelForChannel(CH)).toBe("all");
    expect(level()).toBe("nothing");
  });

  it("with no admin default anywhere it is exactly the old order", () => {
    setGlobalNotificationLevel("all");
    expect(level()).toBe("all");
    setServerNotificationLevel("nothing");
    expect(level()).toBe("nothing");
    setChannelNotificationLevel(CH, "mentions");
    expect(level()).toBe("mentions");
  });
});

describe("admin default holder", () => {
  it("accepts only all and mentions; anything else means none", () => {
    expect(setServerNotificationDefault("all")).toBe(true);
    expect(getServerNotificationDefault()).toBe("all");
    for (const bad of ["", "nothing", "ALL", 3, null, undefined]) {
      setServerNotificationDefault("all");
      setServerNotificationDefault(bad);
      expect(getServerNotificationDefault()).toBeNull();
    }
    expect(setChannelNotificationDefault(CH, "nothing")).toBe(false);
    expect(getChannelNotificationDefault(CH)).toBeNull();
  });

  it("replaces the channels wholesale", () => {
    replaceChannelNotificationDefaults([
      [1, "all"],
      [2, "mentions"],
      [3, "bogus"],
    ]);
    expect(getChannelNotificationDefault(1)).toBe("all");
    expect(getChannelNotificationDefault(3)).toBeNull();
    replaceChannelNotificationDefaults([[2, "all"]]);
    expect(getChannelNotificationDefault(1)).toBeNull();
    expect(getChannelNotificationDefault(2)).toBe("all");
  });

  it("tells listeners about a change, once, and nothing about a repeat", () => {
    const seen = vi.fn();
    const off = onServerNotificationDefaultsChange(seen);
    setServerNotificationDefault("all");
    setServerNotificationDefault("all");
    expect(seen).toHaveBeenCalledTimes(1);
    setChannelNotificationDefault(CH, "mentions");
    expect(replaceChannelNotificationDefaults([[CH, "mentions"]])).toBe(false);
    expect(seen).toHaveBeenCalledTimes(2);
    off();
    setServerNotificationDefault("mentions");
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it("is emptied by a session reset, which tells listeners", () => {
    setServerNotificationDefault("all");
    setChannelNotificationDefault(CH, "mentions");
    const seen = vi.fn();
    const off = onServerNotificationDefaultsChange(seen);
    runSessionResets("user");
    expect(getServerNotificationDefault()).toBeNull();
    expect(getChannelNotificationDefault(CH)).toBeNull();
    expect(seen).toHaveBeenCalledTimes(1);
    // Already empty: a second reset says nothing.
    runSessionResets("user");
    expect(seen).toHaveBeenCalledTimes(1);
    off();
  });
});
