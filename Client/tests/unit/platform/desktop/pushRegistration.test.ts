// The Android app's side of `pushRegistration` (`PushPlugin.kt` through
// `src-tauri/src/push.rs`): the plugin's refusals become a reason Settings can
// show, and its events reach only the newest follower until it stops.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PushHostEvent } from "../../../../src/platform/contracts/pushRegistration";
import { expectConsole } from "../../../helpers/console";

const native = vi.hoisted(() => ({
  android: true,
  invoke: vi.fn(),
  listen: vi.fn(),
  unregister: vi.fn(async () => undefined),
}));
vi.mock("@lib/hostPlatform", () => ({ isAndroidHost: () => native.android }));
vi.mock("@tauri-apps/api/core", () => ({
  addPluginListener: native.listen,
  invoke: native.invoke,
}));

import { pushRegistration } from "../../../../src/platform/desktop/pushRegistration";

const REQUEST = {
  instance: "h#1",
  vapid: "V",
  serverName: "Home",
  title: "T",
  body: "B",
  ringQuiet: false,
};

async function settle(): Promise<void> {
  await vi.dynamicImportSettled();
  await new Promise((r) => setTimeout(r, 0));
}

describe("push registration on the Android host", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    native.android = true;
    native.listen.mockImplementation(async (_plugin: string, event: string, cb: unknown) => ({
      event,
      cb,
      unregister: native.unregister,
    }));
  });

  it("hands back the endpoint and keys the push app gave", async () => {
    native.invoke.mockResolvedValue({ endpoint: "https://up/1", p256dh: "P", auth: "A" });
    await expect(pushRegistration.register(REQUEST)).resolves.toEqual({
      ok: true,
      keys: { endpoint: "https://up/1", p256dh: "P", auth: "A" },
    });
    expect(native.invoke).toHaveBeenCalledWith("push_register", {
      instance: "h#1",
      vapid: "V",
      serverName: "Home",
      title: "T",
      body: "B",
      ring: {
        title: "Incoming call on Home",
        text: "Voice call",
        acceptLabel: "Accept",
        declineLabel: "Decline",
        channelName: "Incoming calls",
        channelDescription: "A direct message call ringing",
        quiet: false,
      },
    });
  });

  it("gives a quiet ring the silent channel", async () => {
    native.invoke.mockResolvedValue({ endpoint: "https://up/1", p256dh: "P", auth: "A" });
    await pushRegistration.register({ ...REQUEST, ringQuiet: true });
    expect(native.invoke).toHaveBeenCalledWith(
      "push_register",
      expect.objectContaining({
        ring: expect.objectContaining({ channelName: "Incoming calls, silent", quiet: true }),
      }),
    );
  });

  it.each([
    ["push register: NO_DISTRIBUTOR", "no-distributor"],
    ["push register: CHOOSE_DISTRIBUTOR", "choose"],
    ["push register: TIMEOUT", "failed"],
  ])("turns the plugin's %s into %s", async (message, reason) => {
    native.invoke.mockRejectedValue(message);
    await expect(pushRegistration.register(REQUEST)).resolves.toEqual({ ok: false, reason });
  });

  it("an answer without keys is a failure, not a subscription", async () => {
    native.invoke.mockResolvedValue({ endpoint: "https://up/1" });
    await expect(pushRegistration.register(REQUEST)).resolves.toEqual({
      ok: false,
      reason: "failed",
    });
  });

  it("reports only the newest follower's events, and stops listening when it stops", async () => {
    const older = new AbortController();
    const newer = new AbortController();
    const seenOld: PushHostEvent[] = [];
    const seenNew: PushHostEvent[] = [];
    pushRegistration.follow(older.signal, (e) => seenOld.push(e));
    await settle();
    pushRegistration.follow(newer.signal, (e) => seenNew.push(e));
    await settle();

    const endpointCb = native.listen.mock.calls
      .filter(([, event]) => event === "endpoint")
      .map(([, , cb]) => cb as (p: unknown) => void);
    for (const cb of endpointCb) cb({ instance: "h#1" });
    for (const cb of endpointCb)
      cb({ instance: "h#1", endpoint: "https://up/2", p256dh: "P", auth: "A" });
    expect(seenOld).toEqual([]);
    expect(seenNew).toEqual([
      { kind: "endpoint", instance: "h#1", keys: null },
      {
        kind: "endpoint",
        instance: "h#1",
        keys: { endpoint: "https://up/2", p256dh: "P", auth: "A" },
      },
    ]);

    newer.abort();
    expect(native.unregister).toHaveBeenCalledTimes(3);
  });

  it("names the server the page is on, or none, and a refusal never reaches the page", async () => {
    native.invoke.mockResolvedValue(null);
    await pushRegistration.setLive("h#1");
    expect(native.invoke).toHaveBeenLastCalledWith("push_set_live", { instance: "h#1" });
    await pushRegistration.setLive(null);
    expect(native.invoke).toHaveBeenLastCalledWith("push_set_live", { instance: null });
    native.invoke.mockRejectedValue("push setLive: Plugin owncord-push not initialized");
    await expect(pushRegistration.setLive("h#1")).resolves.toBeUndefined();
    expectConsole("warn", "Push live server not set");
  });

  it("drops every registration on a server, and a refusal never reaches the page", async () => {
    native.invoke.mockResolvedValue(null);
    await pushRegistration.unregisterHost("chat.example");
    expect(native.invoke).toHaveBeenLastCalledWith("push_unregister_host", {
      host: "chat.example",
    });
    native.invoke.mockRejectedValue("push unregisterHost: Plugin owncord-push not initialized");
    await expect(pushRegistration.unregisterHost("chat.example")).resolves.toBeUndefined();
    expectConsole("warn", "Push unregister for a server failed");
  });

  it("reports taps on a push notification until stopped, and ignores a malformed one", async () => {
    const owner = new AbortController();
    const tapped: string[] = [];
    pushRegistration.onOpen(owner.signal, (instance) => tapped.push(instance));
    await settle();
    const open = native.listen.mock.calls.find(([, event]) => event === "open");
    const cb = open?.[2] as (p: unknown) => void;
    cb({ instance: "h#1" });
    cb({ instance: "" });
    cb({ nope: 1 });
    expect(tapped).toEqual(["h#1"]);
    owner.abort();
    expect(native.unregister).toHaveBeenCalledTimes(1);
    cb({ instance: "h#2" });
    expect(tapped).toEqual(["h#1"]);
  });

  it("does nothing outside the Android app", async () => {
    native.android = false;
    expect(pushRegistration.supported).toBe(false);
    await expect(pushRegistration.register(REQUEST)).resolves.toEqual({
      ok: false,
      reason: "failed",
    });
    await expect(pushRegistration.status()).resolves.toBeNull();
    await pushRegistration.setLive("h#1");
    await pushRegistration.unregisterHost("h");
    pushRegistration.onOpen(new AbortController().signal, () => {});
    await settle();
    expect(native.invoke).not.toHaveBeenCalled();
    expect(native.listen).not.toHaveBeenCalled();
  });
});
