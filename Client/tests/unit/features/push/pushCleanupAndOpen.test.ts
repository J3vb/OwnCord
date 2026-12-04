import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionScope } from "@lib/net/sessionScope";
import type { ProfileManager } from "@lib/presence/profiles";
import { authStore, setAuth } from "@stores/auth.store";
import { createDeferred as gate } from "../../../helpers/deferred";
import { expectConsole } from "../../../helpers/console";

const pushMock = vi.hoisted(() => ({
  supported: true,
  register: vi.fn(),
  status: vi.fn(),
  choose: vi.fn(),
  unregister: vi.fn(async () => undefined),
  unregisterHost: vi.fn(async () => undefined),
  clear: vi.fn(async () => undefined),
  follow: vi.fn(),
  onOpen: vi.fn(),
}));

vi.mock("../../../../src/platform/desktop", () => ({
  desktop: {
    pushRegistration: pushMock,
    credentials: {
      save: vi.fn(async () => true),
      load: vi.fn(async () => null),
      resume: vi.fn(async () => null),
      delete: vi.fn(async () => true),
      loginWithSavedPassword: vi.fn(async () => null),
    },
    settings: { load: vi.fn(async () => null), save: vi.fn(async () => undefined) },
  },
}));

const autoLoginMocks = vi.hoisted(() => ({
  resumeSavedSession: vi.fn(),
  startSession: vi.fn(),
  checkHealth: vi.fn(async () => true),
  runHealthChecks: vi.fn(),
}));

vi.mock("../../../../src/features/connection/credentials", () => ({
  resumeSavedSession: autoLoginMocks.resumeSavedSession,
  deleteCredential: vi.fn(async () => true),
  loginWithSavedPassword: vi.fn(async () => null),
  readRelayedLogin: vi.fn(),
}));
vi.mock("../../../../src/app/session", () => ({
  startSession: autoLoginMocks.startSession,
  abandonInFlight: vi.fn(),
  signInPending: vi.fn(() => false),
}));
vi.mock("../../../../src/app/serverHealth", () => ({
  checkHealth: autoLoginMocks.checkHealth,
  runHealthChecks: autoLoginMocks.runHealthChecks,
  probeServerInfo: vi.fn(),
  serverInfoFor: vi.fn(),
  serverInfoProbing: vi.fn(() => false),
}));

import {
  hostOfPushInstance,
  unregisterPushForHost,
} from "../../../../src/features/push/pushInstance";
import {
  handlePushOpen,
  installPushOpenActions,
  onConnectPagePushSwitch,
  QUICK_SWITCH_TARGET_KEY,
  resetPushOpenActionsForTest,
} from "../../../../src/features/push/pushOpenActions";
import { handleAuthError } from "../../../../src/features/connection/wsHandlers";
import { createAutoLogin } from "../../../../src/app/autoLogin";

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe("hostOfPushInstance and unregisterPushForHost", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pushMock.supported = true;
  });

  it("extracts the host before the last #", () => {
    expect(hostOfPushInstance("chat.example:8443#7")).toBe("chat.example:8443");
    expect(hostOfPushInstance("[::1]:8443#42")).toBe("[::1]:8443");
    expect(hostOfPushInstance("bad")).toBeNull();
    expect(hostOfPushInstance("#7")).toBeNull();
    expect(hostOfPushInstance("")).toBeNull();
  });

  it("calls unregisterHost only when push registration is supported and host is non-empty", () => {
    unregisterPushForHost("gone.example");
    expect(pushMock.unregisterHost).toHaveBeenCalledExactlyOnceWith("gone.example");

    pushMock.unregisterHost.mockClear();
    unregisterPushForHost("");
    expect(pushMock.unregisterHost).not.toHaveBeenCalled();

    pushMock.supported = false;
    unregisterPushForHost("gone.example");
    expect(pushMock.unregisterHost).not.toHaveBeenCalled();
  });
});

describe("pushOpenActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pushMock.supported = true;
    sessionStorage.clear();
    resetPushOpenActionsForTest();
    authStore.setState((s) => ({
      ...s,
      token: null,
      user: null,
      isAuthenticated: false,
      logoutReason: null,
    }));
  });

  it("switches servers when signed into another server and a saved profile exists", async () => {
    setAuth("tok", { id: 1, username: "alice", avatar: null, role: "member" }, "A", "");
    await handlePushOpen("b.example:8443#5", {
      getCurrentHost: () => "a.example:8443",
      hasProfileForHost: async (h) => h === "b.example:8443",
    });

    expect(pushMock.clear).toHaveBeenCalledWith("b.example:8443#5");
    expect(sessionStorage.getItem(QUICK_SWITCH_TARGET_KEY)).toBe("b.example:8443");
    expect(authStore.getState().isAuthenticated).toBe(false);
    expect(authStore.getState().logoutReason).toBe("server_switch");
  });

  it("only clears the notification when already viewing the target server", async () => {
    setAuth("tok", { id: 1, username: "alice", avatar: null, role: "member" }, "A", "");
    await handlePushOpen("a.example:8443#1", {
      getCurrentHost: () => "a.example:8443",
      hasProfileForHost: async () => true,
    });

    expect(pushMock.clear).toHaveBeenCalledWith("a.example:8443#1");
    expect(authStore.getState().isAuthenticated).toBe(true);
    expect(sessionStorage.getItem(QUICK_SWITCH_TARGET_KEY)).toBeNull();
  });

  it("ignores unknown/deleted server profiles", async () => {
    setAuth("tok", { id: 1, username: "alice", avatar: null, role: "member" }, "A", "");
    await handlePushOpen("deleted.example#9", {
      getCurrentHost: () => "a.example:8443",
      hasProfileForHost: async () => false,
    });

    expect(pushMock.clear).toHaveBeenCalledWith("deleted.example#9");
    expect(authStore.getState().isAuthenticated).toBe(true);
    expect(sessionStorage.getItem(QUICK_SWITCH_TARGET_KEY)).toBeNull();
  });

  it("invokes the mounted connect switch handler when signed out", async () => {
    const owner = new AbortController();
    const switched: string[] = [];
    onConnectPagePushSwitch(owner.signal, (host) => switched.push(host));

    await handlePushOpen("b.example#2", {
      getCurrentHost: () => undefined,
      hasProfileForHost: async () => true,
    });

    expect(switched).toEqual(["b.example"]);
    owner.abort();
  });

  it("replays a cold-start push tap once the connect switch handler registers", async () => {
    await handlePushOpen("b.example#2", {
      getCurrentHost: () => undefined,
      hasProfileForHost: async () => true,
    });
    expect(sessionStorage.getItem(QUICK_SWITCH_TARGET_KEY)).toBe("b.example");

    const owner = new AbortController();
    const switched: string[] = [];
    onConnectPagePushSwitch(owner.signal, (host) => switched.push(host));
    expect(switched).toEqual(["b.example"]);
    owner.abort();
  });

  it("installPushOpenActions wires desktop.pushRegistration.onOpen and defaultHasProfileForHost", async () => {
    let openHandler: ((instance: string) => void) | undefined;
    pushMock.onOpen.mockImplementationOnce((_sig: AbortSignal, fn: (i: string) => void) => {
      openHandler = fn;
    });
    const { desktop } = await import("../../../../src/platform/desktop");
    vi.mocked(desktop.settings.load).mockResolvedValueOnce({
      schemaVersion: 1,
      profiles: [
        {
          id: "p1",
          name: "Saved",
          host: "saved.example",
          username: "u",
          autoConnect: false,
          rememberPassword: false,
          color: "#5865F2",
          lastConnected: null,
        },
      ],
    } as never);

    const owner = new AbortController();
    const switched: string[] = [];
    setAuth("tok", { id: 1, username: "alice", avatar: null, role: "member" }, "A", "");
    onConnectPagePushSwitch(owner.signal, (host) => switched.push(host));
    installPushOpenActions(() => "other.example", owner.signal);

    expect(openHandler).toBeTypeOf("function");
    openHandler!("saved.example#4");
    await flush();
    expect(switched).toEqual(["saved.example"]);
    owner.abort();
  });
});

describe("pre-ready auth_error and autoLogin push cleanup", () => {
  let owner: SessionScope;

  beforeEach(() => {
    vi.clearAllMocks();
    pushMock.supported = true;
    sessionStorage.clear();
    owner = new SessionScope({ host: "", generation: 0 });
  });

  afterEach(() => {
    owner.dispose();
  });

  it("unregisters push for host on pre-ready auth_error, but keeps it on protocol epoch refusal", () => {
    handleAuthError(
      { listBlocks: vi.fn(), getConfig: () => ({ host: "expired.example:8443" }) },
      { message: "Invalid or expired token" },
    );
    expectConsole("error", /\[dispatcher\] Auth failed/);
    expect(pushMock.unregisterHost).toHaveBeenCalledExactlyOnceWith("expired.example:8443");

    pushMock.unregisterHost.mockClear();
    handleAuthError(
      { listBlocks: vi.fn(), getConfig: () => ({ host: "old.example:8443" }) },
      { message: "Update required", code: "protocol_epoch_unsupported", server_epoch: 99 },
    );
    expectConsole("error", /\[dispatcher\] Auth failed/);
    expect(pushMock.unregisterHost).not.toHaveBeenCalled();
  });

  it("unregisters push for host when auto-login gets sign_in_needed and switches on switchToHost", async () => {
    const loadGate = gate<void>();
    const profiles = [
      {
        id: "a",
        name: "Alpha",
        host: "alpha.example",
        username: "ann",
        autoConnect: true,
        rememberPassword: true,
      },
      {
        id: "b",
        name: "Beta",
        host: "beta.example",
        username: "bob",
        autoConnect: false,
        rememberPassword: true,
      },
    ];
    let session = new SessionScope({ host: "", generation: 0 });
    let gen = 0;
    const api = {
      getSession: () => session,
      setConfig: vi.fn(),
      endSession: () => {
        session.dispose();
        session = new SessionScope({ host: "", generation: ++gen });
      },
    };
    const page = {
      selectServer: vi.fn(),
      refreshProfiles: vi.fn(),
      showAutoConnecting: vi.fn(),
      resetToIdle: vi.fn(),
      showError: vi.fn(),
      showServerWait: vi.fn(),
      hideServerWait: vi.fn(),
    };
    const manager = {
      loadProfiles: () => loadGate.promise,
      getAll: () => profiles,
      getAutoConnectProfile: () => profiles[0]!,
    } as unknown as ProfileManager;

    const [startup, , , , switchToHost] = createAutoLogin(
      api as never,
      manager,
      owner,
      page as never,
      vi.fn() as never,
      () => profiles as never,
    );

    autoLoginMocks.resumeSavedSession.mockResolvedValueOnce({ outcome: "sign_in_needed" });
    startup();
    loadGate.resolve();
    await flush();
    expect(pushMock.unregisterHost).toHaveBeenCalledExactlyOnceWith("alpha.example");

    autoLoginMocks.resumeSavedSession.mockResolvedValueOnce({
      outcome: "resumed",
      username: "bob",
      token: "btok",
    });
    switchToHost("beta.example");
    await flush();
    expect(page.selectServer).toHaveBeenLastCalledWith("beta.example", "bob", false, true);
    expect(autoLoginMocks.startSession).toHaveBeenCalledWith(
      "beta.example",
      "btok",
      "bob",
      undefined,
      true,
      false,
      expect.any(Function),
      false,
    );
  });
});
