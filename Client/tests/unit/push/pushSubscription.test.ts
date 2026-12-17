import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PushHostEvent,
  PushRegisterRequest,
  PushRegisterResult,
} from "../../../src/platform/contracts/pushRegistration";

const host = vi.hoisted(() => ({
  supported: true,
  register: vi.fn<(r: PushRegisterRequest) => Promise<PushRegisterResult>>(),
  status: vi.fn(async () => ({
    distributors: [
      { id: "io.heckel.ntfy", name: "ntfy" },
      { id: "org.example.up", name: "Other" },
    ],
    current: null,
  })),
  choose: vi.fn(async () => true),
  unregister: vi.fn(async () => undefined),
  setLive: vi.fn<(instance: string | null) => Promise<void>>(async () => undefined),
  follow: vi.fn<(signal: AbortSignal, onEvent: (e: PushHostEvent) => void) => void>(),
}));

vi.mock("../../../src/platform/desktop", () => ({ desktop: { pushRegistration: host } }));

import { ApiClientError } from "../../../src/lib/api";
import { SessionScope } from "../../../src/lib/net/sessionScope";
import { runSessionResets } from "../../../src/lib/net/sessionRegistry";
import { authStore } from "../../../src/stores/auth.store";
import {
  chooseDistributor,
  onReady,
  pushRetryDelayMs,
  startPushLive,
  type PushApi,
} from "../../../src/features/push/pushSubscription";
import { pushStore } from "../../../src/features/push/store";
import { savePref } from "../../../src/lib/prefs/preferences";
import { expectConsole } from "../../helpers/console";

const KEYS = { endpoint: "https://ntfy.example/up1", p256dh: "P", auth: "A" };

/** Every session a test made; disposed after it, like a sign-out would. */
const scopes: SessionScope[] = [];

function makeApi(scope = new SessionScope({ host: "chat.example:8443", generation: 1 })) {
  scopes.push(scope);
  const api = {
    getSession: vi.fn(() => scope),
    getPushVapid: vi.fn(async () => ({ public_key: "VAPID", key_id: "k1" })),
    subscribePush: vi.fn(async () => ({ id: 42 })),
  };
  return { api: api as unknown as PushApi & typeof api, scope };
}

/** Signs in with the push app's answer to the first registration held back. */
async function startWithRegisterHeld() {
  const { api, scope } = makeApi();
  let answer!: (r: PushRegisterResult) => void;
  host.register.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  onReady(api);
  await settle();
  return { api, scope, answer };
}

/** Let the attempt's awaits run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function lastEventHandler(): (e: PushHostEvent) => void {
  const call = host.follow.mock.calls.at(-1);
  if (call === undefined) throw new Error("not following");
  return call[1];
}

describe("push subscription", () => {
  afterEach(() => {
    for (const scope of scopes.splice(0)) scope.dispose();
  });

  beforeEach(async () => {
    runSessionResets("user");
    // The host hears of the reset in order, a few awaits on.
    await settle();
    savePref("desktopNotifications", true);
    vi.clearAllMocks();
    host.register.mockResolvedValue({ ok: true, keys: KEYS });
    authStore.setState((s) => ({ ...s, user: { id: 7 } as never, serverName: "Home" }));
  });

  it("registers after ready and sends the endpoint and keys to the server", async () => {
    const { api } = makeApi();
    onReady(api);
    await settle();

    expect(host.register).toHaveBeenCalledWith(
      expect.objectContaining({
        instance: "chat.example:8443#7",
        vapid: "VAPID",
        serverName: "Home",
      }),
    );
    expect(api.subscribePush).toHaveBeenCalledWith(
      {
        endpoint: KEYS.endpoint,
        keys: { p256dh: "P", auth: "A" },
        device_name: expect.stringMatching(/^android:/),
      },
      expect.any(AbortSignal),
    );
    expect(pushStore.getState().setting).toBe("on");
  });

  it("registers once per session: a reconnect's ready sends nothing, a new sign-in sends again", async () => {
    const first = makeApi();
    onReady(first.api);
    onReady(first.api);
    await settle();
    expect(first.api.subscribePush).toHaveBeenCalledTimes(1);

    runSessionResets("user");
    const second = makeApi(new SessionScope({ host: "chat.example:8443", generation: 2 }));
    onReady(second.api);
    await settle();
    expect(second.api.subscribePush).toHaveBeenCalledTimes(1);
  });

  it("a server with push off is shown once and not asked again when the app comes back", async () => {
    const { api } = makeApi();
    api.getPushVapid.mockRejectedValue(new ApiClientError(503, "PUSH_DISABLED", "off"));
    onReady(api);
    await settle();
    expect(pushStore.getState().setting).toBe("server-off");

    lastEventHandler()({ kind: "resume" });
    await settle();
    expect(api.getPushVapid).toHaveBeenCalledTimes(1);
    expect(host.register).not.toHaveBeenCalled();
  });

  it("a push server on a private network is shown with its host, and tried again when the app comes back", async () => {
    const { api } = makeApi();
    host.register.mockResolvedValue({
      ok: true,
      keys: { ...KEYS, endpoint: "https://192.168.1.20:8443/up1" },
    });
    api.subscribePush.mockRejectedValueOnce(
      new ApiClientError(400, "PUSH_SERVER_NOT_PUBLIC", "not public"),
    );
    onReady(api);
    await settle();
    expect(pushStore.getState().setting).toBe("refused");
    expect(pushStore.getState().host).toBe("192.168.1.20:8443");

    // The push app was pointed at a public server meanwhile.
    host.register.mockResolvedValue({ ok: true, keys: KEYS });
    lastEventHandler()({ kind: "resume" });
    await settle();
    expect(pushStore.getState().setting).toBe("on");
    expect(pushStore.getState().host).toBe("");
  });

  it("a push server on a non-standard port is shown with its host and port", async () => {
    const { api } = makeApi();
    host.register.mockResolvedValue({
      ok: true,
      keys: { ...KEYS, endpoint: "https://ntfy.example:8443/up1" },
    });
    api.subscribePush.mockRejectedValueOnce(
      new ApiClientError(400, "PUSH_SERVER_PORT_NOT_SUPPORTED", "port"),
    );
    onReady(api);
    await settle();
    expect(pushStore.getState()).toMatchObject({
      setting: "port-refused",
      host: "ntfy.example",
      port: "8443",
    });
  });

  it("a refusal that arrives after the session ended changes nothing", async () => {
    const { api } = makeApi();
    const refusal: { reject?: (e: Error) => void } = {};
    api.subscribePush.mockImplementationOnce(
      () =>
        new Promise<never>((_, rej) => {
          refusal.reject = rej;
        }),
    );
    onReady(api);
    await settle();
    runSessionResets("user");
    refusal.reject?.(new ApiClientError(400, "PUSH_SERVER_NOT_PUBLIC", "not public"));
    await settle();
    expect(pushStore.getState().setting).toBe("off");
  });

  it("with no push app it asks for one, and registers by itself once the app is back", async () => {
    const { api } = makeApi();
    host.register.mockResolvedValueOnce({ ok: false, reason: "no-distributor" });
    onReady(api);
    await settle();
    expect(pushStore.getState().setting).toBe("install");
    expect(api.subscribePush).not.toHaveBeenCalled();

    lastEventHandler()({ kind: "resume" });
    await settle();
    expect(api.subscribePush).toHaveBeenCalledTimes(1);
    expect(pushStore.getState().setting).toBe("on");
  });

  it("with several push apps it lists them, and a pick registers", async () => {
    const { api } = makeApi();
    host.register.mockResolvedValueOnce({ ok: false, reason: "choose" });
    onReady(api);
    await settle();
    expect(pushStore.getState()).toEqual({
      setting: "choose",
      distributors: [
        { id: "io.heckel.ntfy", name: "ntfy" },
        { id: "org.example.up", name: "Other" },
      ],
      host: "",
      port: "",
    });

    await chooseDistributor("io.heckel.ntfy");
    expect(host.choose).toHaveBeenCalledWith("io.heckel.ntfy");
    expect(api.subscribePush).toHaveBeenCalledTimes(1);
  });

  it("an attempt superseded by a sign-out mid-way posts nothing and writes nothing", async () => {
    const { api, scope, answer } = await startWithRegisterHeld();

    runSessionResets("user");
    scope.dispose();
    answer({ ok: true, keys: KEYS });
    await settle();

    expect(api.subscribePush).not.toHaveBeenCalled();
    expect(pushStore.getState().setting).toBe("off");
  });

  it("an endpoint the push app moved is sent without asking the push app again; another account's is not", async () => {
    const { api } = makeApi();
    onReady(api);
    await settle();
    const moved = { ...KEYS, endpoint: "https://ntfy.example/up2" };

    lastEventHandler()({ kind: "endpoint", instance: "other.example#1", keys: moved });
    await settle();
    expect(api.subscribePush).toHaveBeenCalledTimes(1);

    lastEventHandler()({ kind: "endpoint", instance: "chat.example:8443#7", keys: moved });
    await settle();
    expect(api.subscribePush).toHaveBeenCalledTimes(2);
    expect(api.subscribePush).toHaveBeenLastCalledWith(
      expect.objectContaining({ endpoint: "https://ntfy.example/up2" }),
      expect.any(AbortSignal),
    );
    expect(host.register).toHaveBeenCalledTimes(1);
  });

  it("a push app that answers every registration twice registers and posts once", async () => {
    const { api } = makeApi();
    host.register.mockImplementation(async (req) => {
      // The second answer reaches the page as an event, as PushHub sends it.
      queueMicrotask(() =>
        lastEventHandler()({ kind: "endpoint", instance: req.instance, keys: KEYS }),
      );
      return { ok: true, keys: KEYS };
    });
    onReady(api);
    for (let i = 0; i < 5; i++) await settle();

    expect(host.register).toHaveBeenCalledTimes(1);
    expect(api.getPushVapid).toHaveBeenCalledTimes(1);
    expect(api.subscribePush).toHaveBeenCalledTimes(1);
    expect(pushStore.getState().setting).toBe("on");
  });

  it("a push app that drops every registration it is given is asked again only a few times", async () => {
    const { api } = makeApi();
    host.register.mockImplementation(async (req) => {
      queueMicrotask(() => lastEventHandler()({ kind: "unregistered", instance: req.instance }));
      return { ok: true, keys: KEYS };
    });
    onReady(api);
    for (let i = 0; i < 30; i++) await settle();

    // The sign-in's registration and at most five the push app's events start.
    expect(host.register).toHaveBeenCalledTimes(6);
    expectConsole("warn", /keeps changing this registration/);
    expect(api.subscribePush).toHaveBeenCalledTimes(1);
  });

  it("triggers during a running registration run once after it, never alongside", async () => {
    const { api, answer } = await startWithRegisterHeld();

    lastEventHandler()({ kind: "unregistered", instance: "chat.example:8443#7" });
    lastEventHandler()({ kind: "unregistered", instance: "chat.example:8443#7" });
    savePref("desktopNotifications", true);
    await settle();
    expect(host.register).toHaveBeenCalledTimes(1);

    answer({ ok: true, keys: KEYS });
    await settle();
    await settle();
    expect(host.register).toHaveBeenCalledTimes(2);
    // The second registration got the same keys: the server already has them.
    expect(api.subscribePush).toHaveBeenCalledTimes(1);
  });

  it("a run a sign-out left behind does not take the next session's queued work", async () => {
    const first = makeApi();
    let answer!: (r: PushRegisterResult) => void;
    host.register.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    onReady(first.api);
    await settle();

    runSessionResets("server_switch");
    const second = makeApi(new SessionScope({ host: "other.example", generation: 2 }));
    let posted!: () => void;
    second.api.subscribePush.mockReturnValueOnce(
      new Promise((resolve) => (posted = () => resolve({ id: 1 }))),
    );
    onReady(second.api);
    await settle();
    const moved = { ...KEYS, endpoint: "https://ntfy.example/up2" };
    lastEventHandler()({ kind: "endpoint", instance: "other.example#7", keys: moved });

    answer({ ok: true, keys: KEYS });
    await settle();
    posted();
    await settle();
    await settle();

    expect(first.api.subscribePush).not.toHaveBeenCalled();
    expect(second.api.subscribePush).toHaveBeenCalledTimes(2);
    expect(second.api.subscribePush).toHaveBeenLastCalledWith(
      expect.objectContaining({ endpoint: "https://ntfy.example/up2" }),
      expect.any(AbortSignal),
    );
  });

  it("a full registration queued behind a moved endpoint wins over sending it", async () => {
    const { api, answer } = await startWithRegisterHeld();

    const moved = { ...KEYS, endpoint: "https://ntfy.example/up2" };
    lastEventHandler()({ kind: "endpoint", instance: "chat.example:8443#7", keys: moved });
    lastEventHandler()({ kind: "unregistered", instance: "chat.example:8443#7" });
    lastEventHandler()({ kind: "endpoint", instance: "chat.example:8443#7", keys: moved });
    answer({ ok: true, keys: KEYS });
    await settle();
    await settle();

    // The queued full registration ran; the later keys did not replace it.
    expect(host.register).toHaveBeenCalledTimes(2);
    expect(api.subscribePush).toHaveBeenCalledTimes(1);
  });

  it("the same keys are sent again after the server's VAPID key changed", async () => {
    savePref("callSounds", true);
    const { api } = makeApi();
    onReady(api);
    await settle();
    expect(api.subscribePush).toHaveBeenCalledTimes(1);

    api.getPushVapid.mockResolvedValue({ public_key: "VAPID2", key_id: "k2" });
    savePref("callSounds", false);
    await settle();
    expect(host.register).toHaveBeenCalledTimes(2);
    expect(api.subscribePush).toHaveBeenCalledTimes(2);
    savePref("callSounds", true);
  });

  describe("when the server is busy or rate limits", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("waits as long as Retry-After asks before trying again", async () => {
      const { api } = makeApi();
      api.subscribePush.mockRejectedValueOnce(
        new ApiClientError(429, "RATE_LIMITED", "slow down", 3_000),
      );
      onReady(api);
      await settle();
      expect(api.subscribePush).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(2_999);
      expect(api.subscribePush).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await settle();
      expect(api.subscribePush).toHaveBeenCalledTimes(2);
      expect(pushStore.getState().setting).toBe("on");
      expect(host.register).toHaveBeenCalledTimes(1);
    });

    it("backs off on 5xx and gives up after four tries", async () => {
      const { api } = makeApi();
      api.subscribePush.mockRejectedValue(new ApiClientError(502, "BAD_GATEWAY", "down"));
      onReady(api);
      await settle();
      await vi.advanceTimersByTimeAsync(2_000 + 4_000 + 8_000);
      await settle();

      expect(api.subscribePush).toHaveBeenCalledTimes(4);
      expect(pushStore.getState().setting).toBe("failed");
      expectConsole("warn", /Push registration failed/);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(api.subscribePush).toHaveBeenCalledTimes(4);
    });

    it("gives up at once when Retry-After is longer than automatic work waits", async () => {
      const { api } = makeApi();
      api.subscribePush.mockRejectedValue(
        new ApiClientError(429, "RATE_LIMITED", "slow down", 3_600_000),
      );
      onReady(api);
      await settle();
      await vi.advanceTimersByTimeAsync(10 * 60_000);

      expect(api.subscribePush).toHaveBeenCalledTimes(1);
      expect(pushStore.getState().setting).toBe("failed");
      expectConsole("warn", /Push registration failed/);
    });

    it("a sign-out during the wait ends it, and nothing more is sent", async () => {
      const { api } = makeApi();
      api.subscribePush.mockRejectedValueOnce(new ApiClientError(503, "UNAVAILABLE", "busy"));
      onReady(api);
      await settle();
      runSessionResets("user");
      await vi.advanceTimersByTimeAsync(60_000);

      expect(api.subscribePush).toHaveBeenCalledTimes(1);
      expect(pushStore.getState().setting).toBe("off");
    });
  });

  it("every sign-out drops the push app's registration; a quick switch keeps it", async () => {
    const first = makeApi();
    onReady(first.api);
    await settle();
    runSessionResets("server_switch");
    expect(host.unregister).not.toHaveBeenCalled();

    const second = makeApi(new SessionScope({ host: "chat.example:8443", generation: 2 }));
    onReady(second.api);
    await settle();
    runSessionResets("user");
    expect(host.unregister).toHaveBeenCalledExactlyOnceWith("chat.example:8443#7");

    runSessionResets("user");
    expect(host.unregister).toHaveBeenCalledTimes(1);
  });

  it("tells the host which server the page is on, and that it is on none after a switch or sign-out", async () => {
    const first = makeApi();
    onReady(first.api);
    await settle();
    expect(host.setLive).toHaveBeenLastCalledWith("chat.example:8443#7");

    runSessionResets("server_switch");
    await settle();
    expect(host.setLive).toHaveBeenLastCalledWith(null);

    const second = makeApi(new SessionScope({ host: "chat.example:8443", generation: 2 }));
    onReady(second.api);
    await settle();
    expect(host.setLive).toHaveBeenLastCalledWith("chat.example:8443#7");
    // A reconnect's ready changes nothing.
    const calls = host.setLive.mock.calls.length;
    onReady(second.api);
    expect(host.setLive).toHaveBeenCalledTimes(calls);

    runSessionResets("user");
    await settle();
    expect(host.setLive).toHaveBeenLastCalledWith(null);
  });

  it("a switch's none reaches the host before the next server's name, however slow", async () => {
    onReady(makeApi().api);
    await settle();
    let answered!: () => void;
    host.setLive.mockReturnValueOnce(new Promise<void>((resolve) => (answered = resolve)));
    runSessionResets("server_switch");
    onReady(makeApi(new SessionScope({ host: "other.example", generation: 2 })).api);
    await settle();
    expect(host.setLive).toHaveBeenLastCalledWith(null);

    answered();
    await settle();
    expect(host.setLive).toHaveBeenLastCalledWith("other.example#7");
  });

  it("the page starts on no server, whatever the host kept from before a reload", async () => {
    startPushLive();
    await settle();
    expect(host.setLive).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("a pick that lands after a sign-out writes nothing", async () => {
    const { api } = makeApi();
    host.register.mockResolvedValueOnce({ ok: false, reason: "choose" });
    onReady(api);
    await settle();
    let picked!: (ok: boolean) => void;
    host.choose.mockReturnValueOnce(new Promise((resolve) => (picked = resolve)));

    const choosing = chooseDistributor("io.heckel.ntfy");
    runSessionResets("user");
    picked(false);
    await choosing;

    expect(pushStore.getState().setting).toBe("off");
    expect(api.subscribePush).not.toHaveBeenCalled();
  });

  it("message notifications off means no push: the registration goes, and comes back with them", async () => {
    const { api } = makeApi();
    savePref("desktopNotifications", false);
    onReady(api);
    await settle();
    expect(host.unregister).toHaveBeenCalledWith("chat.example:8443#7");
    expect(host.register).not.toHaveBeenCalled();
    expect(pushStore.getState().setting).toBe("muted");

    savePref("desktopNotifications", true);
    await settle();
    expect(api.subscribePush).toHaveBeenCalledTimes(1);
    expect(pushStore.getState().setting).toBe("on");

    savePref("desktopNotifications", false);
    await settle();
    expect(host.unregister).toHaveBeenCalledTimes(2);
    expect(pushStore.getState().setting).toBe("muted");
  });

  it("gives the ring sound to the registration, and registers again only when it is switched", async () => {
    savePref("callSounds", true);
    const { api } = makeApi();
    onReady(api);
    await settle();
    expect(host.register).toHaveBeenLastCalledWith(expect.objectContaining({ ringQuiet: false }));

    savePref("flashTaskbar", false);
    await settle();
    expect(host.register).toHaveBeenCalledTimes(1);

    savePref("callSounds", false);
    await settle();
    expect(host.register).toHaveBeenCalledTimes(2);
    expect(host.register).toHaveBeenLastCalledWith(expect.objectContaining({ ringQuiet: true }));
    savePref("callSounds", true);
  });

  it("follows the host for as long as the session lasts", async () => {
    const { api, scope } = makeApi();
    onReady(api);
    await settle();
    expect(host.follow).toHaveBeenCalledWith(scope.signal, expect.any(Function));
  });
});

describe("push retry delay", () => {
  it.each([
    [
      "a 429 with Retry-After waits that long",
      new ApiClientError(429, "RATE_LIMITED", "", 7_000),
      1,
      7_000,
    ],
    ["a 429 without it backs off", new ApiClientError(429, "RATE_LIMITED", ""), 2, 4_000],
    [
      "a 429 past five minutes gives up",
      new ApiClientError(429, "RATE_LIMITED", "", 301_000),
      1,
      null,
    ],
    ["a 5xx backs off", new ApiClientError(500, "INTERNAL", ""), 3, 8_000],
    ["push off is not retried", new ApiClientError(503, "PUSH_DISABLED", ""), 1, null],
    ["a refusal is not retried", new ApiClientError(400, "INVALID_INPUT", ""), 1, null],
    ["an unreachable server backs off", new TypeError("network"), 1, 2_000],
    ["the fourth try is the last", new ApiClientError(500, "INTERNAL", ""), 4, null],
  ])("%s", (_name, err, tried, expected) => {
    expect(pushRetryDelayMs(err, tried)).toBe(expected);
  });
});
