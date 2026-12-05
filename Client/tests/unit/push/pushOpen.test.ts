// A tap on an Android push notification: which server it names, that only a
// saved one is switched to, and that the page up (or the next to mount) takes it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectConsole } from "../../helpers/console";

const host = vi.hoisted(() => ({
  supported: true,
  unregisterHost: vi.fn(async () => undefined),
  onOpen: vi.fn(),
}));
const saved = vi.hoisted(() => ({
  load: vi.fn(async (): Promise<readonly { host: string; name: string }[]> => []),
}));
vi.mock("../../../src/platform/desktop", () => ({ desktop: { pushRegistration: host } }));
vi.mock("../../../src/features/server-rail/switchServer", () => ({
  loadSavedServers: saved.load,
}));

import { hostOfPushInstance, unregisterPushForHost } from "../../../src/features/push/pushInstance";
import {
  resetPushOpenRouteForTest,
  routePushOpen,
  takePushOpens,
} from "../../../src/features/push/pushOpenRoute";
import { handlePushOpen, startPushOpens } from "../../../src/features/push/pushOpenActions";

describe("push instance helpers", () => {
  it("reads the server out of a registration", () => {
    expect(hostOfPushInstance("chat.example#12")).toBe("chat.example");
    expect(hostOfPushInstance("[::1]:8443#3")).toBe("[::1]:8443");
    expect(hostOfPushInstance("chat.example")).toBeNull();
    expect(hostOfPushInstance("#4")).toBeNull();
    expect(hostOfPushInstance("chat.example#x")).toBeNull();
  });

  it("drops a server's registrations only where push exists", () => {
    unregisterPushForHost("chat.example");
    expect(host.unregisterHost).toHaveBeenCalledWith("chat.example");
    host.unregisterHost.mockClear();
    unregisterPushForHost("");
    host.supported = false;
    unregisterPushForHost("chat.example");
    host.supported = true;
    expect(host.unregisterHost).not.toHaveBeenCalled();
  });
});

describe("push notification taps", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPushOpenRouteForTest();
  });
  afterEach(() => resetPushOpenRouteForTest());

  it("hands a tap for a saved server to the page that is up, by its saved name", async () => {
    saved.load.mockResolvedValue([{ host: "Chat.Example", name: "Friends" }]);
    const page = vi.fn();
    takePushOpens(new AbortController().signal, page);
    await handlePushOpen("chat.example#7");
    expect(page).toHaveBeenCalledWith("Chat.Example", "Friends");
  });

  it("ignores a tap for a server that is no longer saved, or a malformed one", async () => {
    saved.load.mockResolvedValue([{ host: "other.example", name: "" }]);
    const page = vi.fn();
    takePushOpens(new AbortController().signal, page);
    await handlePushOpen("chat.example#7");
    await handlePushOpen("not-an-instance");
    expect(page).not.toHaveBeenCalled();
  });

  it("does not switch when the saved servers cannot be read", async () => {
    saved.load.mockRejectedValue(new Error("store locked"));
    const page = vi.fn();
    takePushOpens(new AbortController().signal, page);
    await handlePushOpen("chat.example#7");
    expect(page).not.toHaveBeenCalled();
    expectConsole("warn", "Saved servers unreadable for a push tap");
  });

  it("lets the later of two taps win while the first still looks its server up", async () => {
    let release: (v: readonly { host: string; name: string }[]) => void = () => {};
    saved.load.mockImplementationOnce(() => new Promise((r) => (release = r)));
    saved.load.mockResolvedValueOnce([{ host: "b.example", name: "B" }]);
    const page = vi.fn();
    takePushOpens(new AbortController().signal, page);
    const first = handlePushOpen("a.example#1");
    await handlePushOpen("b.example#1");
    release([{ host: "a.example", name: "A" }]);
    await first;
    expect(page.mock.calls).toEqual([["b.example", "B"]]);
  });

  it("keeps a tap while no page is up for the next one, and stops at unmount", () => {
    routePushOpen("chat.example", "Friends");
    const owner = new AbortController();
    const page = vi.fn();
    takePushOpens(owner.signal, page);
    expect(page).toHaveBeenCalledWith("chat.example", "Friends");
    owner.abort();
    routePushOpen("other.example", "Other");
    expect(page).toHaveBeenCalledTimes(1);
    const next = vi.fn();
    takePushOpens(new AbortController().signal, next);
    expect(next).toHaveBeenCalledWith("other.example", "Other");
  });

  it("listens to the host's taps", () => {
    const signal = new AbortController().signal;
    startPushOpens(signal);
    expect(host.onOpen).toHaveBeenCalledWith(signal, expect.any(Function));
  });
});
