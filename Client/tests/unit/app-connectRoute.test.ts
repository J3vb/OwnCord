/**
 * Tests for src/app/connectRoute.ts (WP 7.4h): the connect route moved out of
 * main.ts. renderConnect() gets a fake API, an in-memory profile manager and a
 * stand-in connect page whose callbacks are captured, so each callback is
 * driven directly. The collaborators the route wires together (auto-login,
 * profiles, health checks, session start) are stand-ins that record calls.
 *
 * The two edge cases the move must keep: a rejected TOTP code keeps the
 * partial token for the retry while a success clears it; and an epoch refusal
 * on an already mounted connect page still offers the update, but only when
 * the server is newer than the client.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loggerMock } from "../helpers/loggerMock";
import type { ApiClient } from "@lib/api";
import type { ProfileManager } from "@lib/presence/profiles";
import type { RenderRecovery } from "@lib/text/safeRender";

const hoisted = vi.hoisted(() => ({
  callbacks: null as Record<string, (...args: never[]) => unknown> | null,
  page: {} as Record<string, ReturnType<typeof vi.fn>>,
  notifiers: [] as Array<{ mount: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }>,
  startSession: vi.fn(),
  inFlight: false,
  runHealthChecks: vi.fn(),
  ensureProfileExists: vi.fn(),
  persistProfiles: vi.fn(),
  startAutoLogin: vi.fn(),
  resumeAfterCertAccept: vi.fn(),
  logError: vi.fn(),
  profilesLoaded: undefined as (() => void) | undefined,
  liveHost: undefined as string | undefined,
  unregisterPush: vi.fn(),
  switchTo: vi.fn(),
  abandonInFlight: vi.fn(),
  leaveDiscover: vi.fn(),
}));
vi.mock("../../src/app/discoverTab", () => ({
  mountDiscover: () => ({ leave: hoisted.leaveDiscover, browse: () => null }),
}));
vi.mock("../../src/features/push/pushInstance", () => ({
  unregisterPushForHost: hoisted.unregisterPush,
}));

vi.mock("@lib/logger", () => loggerMock({ error: hoisted.logError }));
vi.mock("@lib/text/safeRender", () => ({ safeMount: vi.fn() }));
vi.mock("../../src/features/connection/credentials", () => ({
  deleteCredential: vi.fn(),
  loadCredential: vi.fn(),
  loginWithSavedPassword: vi.fn(),
  readRelayedLogin: vi.fn(),
}));
vi.mock("../../src/features/messaging/pendingMessages", () => ({
  deactivatePendingMessages: vi.fn(),
}));
vi.mock("@pages/ConnectPage", () => ({
  createConnectPage: (callbacks: Record<string, (...args: never[]) => unknown>) => {
    hoisted.callbacks = callbacks;
    return hoisted.page;
  },
}));
vi.mock("../../src/features/updates/UpdateNotifier", () => ({
  createUpdateNotifier: () => {
    const entry = { mount: vi.fn(), destroy: vi.fn() };
    hoisted.notifiers.push(entry);
    return entry;
  },
}));
vi.mock("@lib/ui/toast", () => ({ showToastWhenReady: vi.fn() }));
vi.mock("../../src/app/autoLogin", () => ({
  createAutoLogin: (...args: unknown[]) => {
    hoisted.profilesLoaded = args[6] as (() => void) | undefined;
    return [
      hoisted.startAutoLogin,
      vi.fn(),
      vi.fn(),
      hoisted.resumeAfterCertAccept,
      hoisted.switchTo,
    ];
  },
}));
vi.mock("../../src/app/connectProfiles", () => ({
  createConnectProfiles: () => [
    () => [{ id: "listed" }],
    hoisted.persistProfiles,
    vi.fn(),
    hoisted.ensureProfileExists,
  ],
}));
vi.mock("../../src/app/serverHealth", () => ({
  checkHealth: vi.fn(),
  probeServerInfo: vi.fn(),
  runHealthChecks: hoisted.runHealthChecks,
  serverInfoFor: vi.fn(),
  serverInfoProbing: vi.fn(),
}));
vi.mock("../../src/app/session", () => ({
  abandonInFlight: hoisted.abandonInFlight,
  sessionTarget: () => (hoisted.liveHost === undefined ? null : { host: hoisted.liveHost }),
  signInPending: () => hoisted.inFlight,
  startSession: hoisted.startSession,
}));

import { setUpdateRequiredHost, uiStore } from "@stores/ui.store";
import {
  deleteCredential,
  loadCredential,
  loginWithSavedPassword,
  readRelayedLogin,
} from "../../src/features/connection/credentials";
import { serverInfoFor } from "../../src/app/serverHealth";
import type { QrSignInSource } from "../../src/features/device-sign-in/signInCodePanel";
import { connectText } from "../../src/i18n/connect";
import { renderConnect } from "../../src/app/connectRoute";
import { resetPushOpenRouteForTest, routePushOpen } from "../../src/features/push/pushOpenRoute";
import { showToastWhenReady } from "@lib/ui/toast";

const PAGE_METHODS = [
  "showTotp",
  "showNotice",
  "showIncompatible",
  "refreshProfiles",
  "applyInviteLink",
  "getRememberPassword",
  "getAutoConnect",
  "getPassword",
  "resubmitAfterCertAccept",
  "destroy",
];

const api = {
  endSession: vi.fn(),
  setConfig: vi.fn(),
  getSession: vi.fn(),
  login: vi.fn(),
  verifyTotp: vi.fn(),
  openDeviceCode: vi.fn(),
  pollDeviceCode: vi.fn(),
};
const profileManager = {
  addProfile: vi.fn(),
  getAll: vi.fn(
    (): Array<{
      id: string;
      host: string;
      autoConnect?: boolean;
      rememberPassword?: boolean;
    }> => [],
  ),
  removeProfile: vi.fn(),
};
const appEl = document.createElement("div");
const recovery = {} as RenderRecovery;

type Callback = (...args: unknown[]) => unknown;
function cb(name: string): Callback {
  const fn = hoisted.callbacks?.[name];
  if (!fn) throw new Error(`no ${name} callback`);
  return fn as Callback;
}

// Every mounted route is destroyed after its test: its health interval and its
// ui-store subscription would otherwise outlive it and answer the next test.
// The ui store notifies its subscribers on a microtask.
const flushStore = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

const mounted: Array<{ destroy(): void }> = [];

function mount(takePendingInvite: () => { code: string; host?: string } | null = () => null) {
  const route = renderConnect(
    api as unknown as ApiClient,
    profileManager as unknown as ProfileManager,
    appEl,
    recovery,
    takePendingInvite,
  );
  mounted.push(route[0]);
  return route;
}

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.notifiers.length = 0;
  hoisted.callbacks = null;
  for (const name of PAGE_METHODS) hoisted.page[name] = vi.fn();
  hoisted.page["getRememberPassword"]!.mockReturnValue(false);
  hoisted.page["getAutoConnect"]!.mockReturnValue(false);
  api.getSession.mockReturnValue({ assertCurrent: vi.fn() });
  hoisted.inFlight = false;
  hoisted.profilesLoaded = undefined;
  hoisted.liveHost = undefined;
  setUpdateRequiredHost(null);
});

/** Run what the route hands auto-login for "the saved profiles are loaded",
 *  and let the credential removals it starts settle. */
async function profilesLoaded(): Promise<void> {
  if (!hoisted.profilesLoaded) throw new Error("no profiles-loaded hook");
  hoisted.profilesLoaded();
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

afterEach(() => {
  for (const page of mounted.splice(0)) page.destroy();
  vi.useRealTimers();
  setUpdateRequiredHost(null);
});

describe("renderConnect", () => {
  it("onAddProfile adds, persists, refreshes and re-checks health for the new profile", () => {
    mount();
    cb("onAddProfile")("Home", "home.example");
    expect(profileManager.addProfile).toHaveBeenCalledWith({
      name: "Home",
      host: "home.example",
      username: "",
      autoConnect: false,
      rememberPassword: false,
      color: "#5865F2",
    });
    expect(hoisted.persistProfiles).toHaveBeenCalledTimes(1);
    expect(hoisted.page["refreshProfiles"]).toHaveBeenCalledWith([{ id: "listed" }]);
    expect(hoisted.runHealthChecks).toHaveBeenCalledWith(
      hoisted.page,
      [{ id: "listed" }],
      expect.anything(),
    );
  });

  describe("QR code sign-in", () => {
    const source = () => hoisted.callbacks?.["qrSignIn"] as unknown as QrSignInSource;

    it("knows from server-info whether the server can do it", () => {
      mount();
      expect(source().supported("h")).toBeUndefined();
      const info = { name: "Home", protocol_epoch: 1 };
      vi.mocked(serverInfoFor).mockReturnValueOnce(info);
      expect(source().supported("h")).toBe(false);
      vi.mocked(serverInfoFor).mockReturnValueOnce({ ...info, qr_sign_in: true });
      expect(source().supported("h")).toBe(true);
    });

    it("never sends the secret once another sign-in took over the connection", async () => {
      mount();
      const attempt = { assertCurrent: vi.fn() };
      api.getSession.mockReturnValue(attempt);
      await source().open("h");
      expect(api.setConfig).toHaveBeenCalledWith({ host: "h" });
      await source().poll("s");
      expect(api.pollDeviceCode).toHaveBeenCalledExactlyOnceWith("s");
      attempt.assertCurrent.mockImplementation(() => {
        throw new DOMException("ended", "AbortError");
      });
      await expect(source().poll("s")).rejects.toThrow("ended");
      expect(api.pollDeviceCode).toHaveBeenCalledTimes(1);
    });

    it("starts the session with no password", async () => {
      mount();
      hoisted.page["getRememberPassword"]!.mockReturnValue(true);
      await source().finish("h", "anna", "tok");
      expect(hoisted.ensureProfileExists).toHaveBeenCalledWith("h", "anna", true, false);
      expect(hoisted.startSession).toHaveBeenCalledExactlyOnceWith(
        "h",
        "tok",
        "anna",
        undefined,
        true,
        true,
        undefined,
        false,
      );
    });

    it("starts no session after the page was left", async () => {
      const [page] = mount();
      const finished = source().finish("h", "anna", "tok");
      page.destroy();
      await expect(finished).rejects.toThrow();
      expect(hoisted.startSession).not.toHaveBeenCalled();
    });
  });

  describe("delete profile", () => {
    const profile = { id: "gone", host: "gone.example" };

    function deleteWithStore(removed: boolean): void {
      vi.mocked(deleteCredential).mockResolvedValue(removed);
      const remaining: Array<{ id: string; host: string }> = [profile];
      profileManager.getAll.mockImplementation(() => remaining);
      profileManager.removeProfile.mockImplementation(() => remaining.splice(0));
      mount();
      cb("onDeleteProfile")(profile.id);
    }

    afterEach(() => {
      profileManager.getAll.mockReset().mockReturnValue([]);
      profileManager.removeProfile.mockReset();
      uiStore.setState((prev) => ({ ...prev, transientError: null }));
    });

    it("removes the saved sign-in and push registrations of the last profile on that host", async () => {
      deleteWithStore(true);
      await flushStore();
      expect(deleteCredential).toHaveBeenCalledWith("gone.example");
      expect(hoisted.unregisterPush).toHaveBeenCalledWith("gone.example");
      expect(uiStore.getState().transientError).toBeNull();
    });

    it("says so when the credential store keeps the saved sign-in, and retries on the next mount", async () => {
      deleteWithStore(false);
      await flushStore();
      expect(uiStore.getState().transientError).toBe(connectText("session.passwordRemoveFailed"));

      vi.mocked(deleteCredential).mockClear().mockResolvedValue(true);
      mount();
      await profilesLoaded();
      await flushStore();
      expect(deleteCredential).toHaveBeenCalledWith("gone.example");
    });
  });

  describe("a tap on a saved server's push notification", () => {
    afterEach(() => resetPushOpenRouteForTest());

    it("ends what is in flight and switches to that server, also for a tap held from before", () => {
      routePushOpen("held.example", "Held");
      mount();
      expect(hoisted.switchTo).toHaveBeenCalledWith("held.example");
      expect(hoisted.startAutoLogin.mock.invocationCallOrder[0]).toBeLessThan(
        hoisted.switchTo.mock.invocationCallOrder[0] ?? 0,
      );
      routePushOpen("beta.example", "Beta");
      expect(hoisted.abandonInFlight).toHaveBeenCalledTimes(2);
      expect(hoisted.switchTo).toHaveBeenLastCalledWith("beta.example");
    });

    it("closes Discover, which would cover the sign-in", async () => {
      const [, , applyInvite] = mount();
      await vi.dynamicImportSettled();
      routePushOpen("beta.example", "Beta");
      expect(hoisted.leaveDiscover).toHaveBeenCalledTimes(1);
      applyInvite("xyz", undefined);
      expect(hoisted.leaveDiscover).toHaveBeenCalledTimes(2);
    });
  });

  describe("saved sign-in cleanup once the profiles are loaded", () => {
    afterEach(() => {
      profileManager.getAll.mockReset().mockReturnValue([]);
      uiStore.setState((prev) => ({ ...prev, transientError: null }));
    });

    beforeEach(() => {
      vi.mocked(loadCredential).mockResolvedValue({ username: "alex", hasPassword: false });
    });

    it("removes the sign-in of servers that keep neither the password nor auto-connect", async () => {
      vi.mocked(deleteCredential).mockResolvedValue(true);
      profileManager.getAll.mockReturnValue([
        { id: "a", host: "forgotten.example", rememberPassword: false },
        { id: "b", host: "remembered.example", rememberPassword: true },
        { id: "c", host: "auto.example", autoConnect: true, rememberPassword: false },
        // A second profile on a host that another profile remembers keeps it,
        // however the host is spelled.
        { id: "d", host: "Remembered.example", rememberPassword: false },
        { id: "e", host: "live.example", rememberPassword: false },
        // Saved before the password flag existed: it keeps its sign-in.
        { id: "f", host: "old.example" },
      ]);
      hoisted.liveHost = "LIVE.example";
      mount();
      expect(deleteCredential).not.toHaveBeenCalled();

      await profilesLoaded();
      await flushStore();
      expect(vi.mocked(deleteCredential).mock.calls).toEqual([["forgotten.example"]]);
      expect(uiStore.getState().transientError).toBeNull();
    });

    it("says nothing when the credential store keeps one nobody asked to remove", async () => {
      vi.mocked(deleteCredential).mockResolvedValue(false);
      profileManager.getAll.mockReturnValue([
        { id: "a", host: "stuck.example", rememberPassword: false },
      ]);
      mount();
      await profilesLoaded();
      await flushStore();
      expect(deleteCredential).toHaveBeenCalledWith("stuck.example");
      expect(uiStore.getState().transientError).toBeNull();

      // The next load tries again, still quietly.
      vi.mocked(deleteCredential).mockClear().mockRejectedValue(new Error("no secret service"));
      await profilesLoaded();
      await flushStore();
      expect(deleteCredential).toHaveBeenCalledWith("stuck.example");
      expect(uiStore.getState().transientError).toBeNull();
    });

    it("does not touch a host with nothing stored", async () => {
      vi.mocked(loadCredential).mockResolvedValue(null);
      profileManager.getAll.mockReturnValue([
        { id: "a", host: "empty.example", rememberPassword: false },
      ]);
      mount();
      await profilesLoaded();
      await flushStore();
      expect(loadCredential).toHaveBeenCalledWith("empty.example");
      expect(deleteCredential).not.toHaveBeenCalled();
    });
  });

  describe("TOTP", () => {
    async function challenge(): Promise<void> {
      api.login.mockResolvedValue({ requires_2fa: true, partial_token: "partial-1" });
      await cb("onLogin")("host.example", "ann", "pw");
    }

    it("a success clears the partial token, so a later submit logs an error and does not verify", async () => {
      mount();
      await challenge();
      api.verifyTotp.mockResolvedValue({ token: "session-token" });
      await cb("onTotpSubmit")("123456");
      expect(api.verifyTotp).toHaveBeenCalledWith("123456", "partial-1");
      expect(hoisted.startSession).toHaveBeenCalledTimes(1);

      await cb("onTotpSubmit")("654321");
      expect(api.verifyTotp).toHaveBeenCalledTimes(1);
      expect(hoisted.logError).toHaveBeenCalledWith("TOTP submit without pending partial token");
      expect(hoisted.startSession).toHaveBeenCalledTimes(1);
    });

    it.each([
      [4, connectText("totp.recoveryLeft", { count: "4" })],
      [0, connectText("totp.recoveryLast")],
    ])("a recovery code with %i left says so once the app is up", async (left, text) => {
      mount();
      await challenge();
      api.verifyTotp.mockResolvedValue({ token: "session-token", recovery_codes_remaining: left });
      await cb("onTotpSubmit")("ABCDE-FGHIJ");
      expect(showToastWhenReady).toHaveBeenCalledWith(
        text,
        "warning",
        expect.any(Function),
        12_000,
      );
    });

    it("an authenticator code says nothing about recovery codes", async () => {
      mount();
      await challenge();
      api.verifyTotp.mockResolvedValue({ token: "session-token" });
      await cb("onTotpSubmit")("123456");
      expect(showToastWhenReady).not.toHaveBeenCalled();
    });

    it("a submit with no pending challenge logs an error and does not verify", async () => {
      mount();
      await cb("onTotpSubmit")("123456");
      expect(hoisted.logError).toHaveBeenCalledWith("TOTP submit without pending partial token");
      expect(api.verifyTotp).not.toHaveBeenCalled();
    });

    it("a rejected code keeps the partial token for the retry", async () => {
      mount();
      await challenge();
      api.verifyTotp.mockRejectedValueOnce(new Error("bad code"));
      await expect(cb("onTotpSubmit")("000000")).rejects.toThrow("bad code");
      api.verifyTotp.mockResolvedValueOnce({ token: "session-token" });
      await cb("onTotpSubmit")("123456");
      expect(api.verifyTotp).toHaveBeenLastCalledWith("123456", "partial-1");
      expect(hoisted.startSession).toHaveBeenCalledTimes(1);
    });

    it("a code verified after the page was left starts no session", async () => {
      const [page] = mount();
      await challenge();
      let resolveVerify: (value: { token: string }) => void = () => {};
      api.verifyTotp.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveVerify = resolve;
        }),
      );
      const submitted = cb("onTotpSubmit")("123456");
      page.destroy();
      resolveVerify({ token: "session-token" });
      await expect(submitted).rejects.toThrow();
      expect(hoisted.startSession).not.toHaveBeenCalled();
    });

    it("a response without a token starts no session and keeps the challenge", async () => {
      mount();
      await challenge();
      api.verifyTotp.mockResolvedValueOnce({});
      await cb("onTotpSubmit")("111111");
      expect(hoisted.startSession).not.toHaveBeenCalled();
      api.verifyTotp.mockResolvedValueOnce({ token: "t" });
      await expect(cb("onTotpSubmit")("222222")).resolves.toBeUndefined();
      expect(hoisted.startSession).toHaveBeenCalledTimes(1);
    });

    it("awaits ensureProfileExists before starting the session on auto-connect server switch", async () => {
      mount();
      let resolveEnsure: () => void = () => {};
      hoisted.ensureProfileExists.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          resolveEnsure = resolve;
        }),
      );
      api.login.mockResolvedValueOnce({ token: "session-b", requires_2fa: false });
      hoisted.page["getAutoConnect"]!.mockReturnValue(true);

      const pending = cb("onLogin")("server-b.example", "ann", "pw");
      await flushStore();
      expect(hoisted.ensureProfileExists).toHaveBeenCalledWith(
        "server-b.example",
        "ann",
        false,
        true,
      );
      expect(hoisted.startSession).not.toHaveBeenCalled();

      resolveEnsure();
      await pending;
      expect(hoisted.startSession).toHaveBeenCalledWith(
        "server-b.example",
        "session-b",
        "ann",
        undefined,
        false,
        true,
        undefined,
        true,
      );
    });
  });

  describe("saved-password login", () => {
    let ended = false;
    beforeEach(() => {
      ended = false;
      api.getSession.mockReturnValue({
        run: <T>(work: Promise<T>): Promise<T> => work,
        assertCurrent: () => {
          if (ended) throw new DOMException("superseded", "AbortError");
        },
      });
      vi.mocked(loginWithSavedPassword).mockResolvedValue({ status: 200, body: "{}" });
    });

    it("signs in with a reply that passes the check", async () => {
      mount();
      vi.mocked(readRelayedLogin).mockResolvedValue({ token: "t", requires_2fa: false });
      await cb("onLoginWithSavedPassword")("host.example", "ann");
      expect(hoisted.startSession).toHaveBeenCalledTimes(1);
    });

    it("hands a reply that fails the check to the form and starts no session", async () => {
      mount();
      vi.mocked(readRelayedLogin).mockRejectedValue(new Error("unreadable reply"));
      await expect(cb("onLoginWithSavedPassword")("host.example", "ann")).rejects.toThrow(
        "unreadable reply",
      );
      expect(hoisted.startSession).not.toHaveBeenCalled();
    });

    it("starts no session when a newer attempt replaced it during the check", async () => {
      mount();
      let finishCheck: (auth: { token: string; requires_2fa: boolean }) => void = () => {};
      vi.mocked(readRelayedLogin).mockReturnValue(
        new Promise((resolve) => {
          finishCheck = resolve;
        }),
      );
      const login = cb("onLoginWithSavedPassword")("host.example", "ann");
      await flushStore();
      ended = true;
      finishCheck({ token: "t", requires_2fa: false });
      await expect(login).rejects.toMatchObject({ name: "AbortError" });
      expect(hoisted.startSession).not.toHaveBeenCalled();
    });
  });

  describe("health interval", () => {
    it("skips its ticks while a sign-in is in flight", () => {
      vi.useFakeTimers();
      mount();
      hoisted.inFlight = true;
      vi.advanceTimersByTime(30_000);
      expect(hoisted.runHealthChecks).not.toHaveBeenCalled();
      hoisted.inFlight = false;
      vi.advanceTimersByTime(15_000);
      expect(hoisted.runHealthChecks).toHaveBeenCalledTimes(1);
    });

    it("re-checks every 15 s and stops once the route is destroyed", () => {
      vi.useFakeTimers();
      const [page] = mount();
      vi.advanceTimersByTime(15_000);
      expect(hoisted.runHealthChecks).toHaveBeenCalledTimes(1);
      page.destroy();
      vi.advanceTimersByTime(60_000);
      expect(hoisted.runHealthChecks).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(hoisted.page["destroy"]).toHaveBeenCalledTimes(1);
    });

    it("rerunHealth checks the listed profiles on demand", () => {
      const [, rerunHealth] = mount();
      rerunHealth();
      expect(hoisted.runHealthChecks).toHaveBeenCalledWith(
        hoisted.page,
        [{ id: "listed" }],
        expect.anything(),
      );
      expect(hoisted.page["resubmitAfterCertAccept"]).not.toHaveBeenCalled();
      expect(hoisted.resumeAfterCertAccept).not.toHaveBeenCalled();
    });

    it("rerunHealth with a trusted host also carries on with the sign-in or resume it held up", () => {
      const [, rerunHealth] = mount();
      rerunHealth("chat.example:8443");
      expect(hoisted.runHealthChecks).toHaveBeenCalledTimes(1);
      expect(hoisted.page["resubmitAfterCertAccept"]).toHaveBeenCalledWith("chat.example:8443");
      expect(hoisted.resumeAfterCertAccept).toHaveBeenCalledWith("chat.example:8443");
    });
  });

  describe("invite", () => {
    it("applies a link taken from before the mount, once, before auto-login starts", () => {
      const take = vi
        .fn<() => { code: string; host?: string } | null>()
        .mockReturnValueOnce({ code: "abc", host: "h.example" })
        .mockReturnValue(null);
      mount(take);
      expect(take).toHaveBeenCalledTimes(1);
      expect(hoisted.page["applyInviteLink"]).toHaveBeenCalledWith("abc", "h.example");
      expect(hoisted.startAutoLogin).toHaveBeenCalledTimes(1);
      expect(hoisted.page["applyInviteLink"]!.mock.invocationCallOrder[0]).toBeLessThan(
        hoisted.startAutoLogin.mock.invocationCallOrder[0]!,
      );
    });

    it("applies nothing when no link is pending, and applyInvite reaches the page", () => {
      const [, , applyInvite] = mount();
      expect(hoisted.page["applyInviteLink"]).not.toHaveBeenCalled();
      applyInvite("xyz", undefined);
      expect(hoisted.page["applyInviteLink"]).toHaveBeenCalledWith("xyz", undefined);
    });
  });

  describe("update required", () => {
    it("offers the update for a newer server, also when the refusal arrives after mount", async () => {
      mount();
      expect(hoisted.notifiers).toHaveLength(0);
      setUpdateRequiredHost({ host: "s.example", serverEpoch: 5, clientEpoch: 3 });
      await flushStore();
      await vi.dynamicImportSettled();
      expect(hoisted.page["showIncompatible"]).toHaveBeenCalledWith("s.example", 5, 3);
      expect(hoisted.notifiers).toHaveLength(1);
      expect(uiStore.getState().updateRequiredHost).toBeNull();
    });

    it("destroys the update notifier along with the route", async () => {
      const [page] = mount();
      setUpdateRequiredHost({ host: "s.example", serverEpoch: 5, clientEpoch: 3 });
      await flushStore();
      await vi.dynamicImportSettled();
      expect(hoisted.notifiers).toHaveLength(1);
      expect(hoisted.notifiers[0]!.destroy).not.toHaveBeenCalled();
      page.destroy();
      expect(hoisted.notifiers[0]!.destroy).toHaveBeenCalledTimes(1);
    });

    it("lays the page out under the banner while it is mounted, and not after", async () => {
      const [page] = mount();
      expect(appEl.classList.contains("app--banner-above")).toBe(false);
      setUpdateRequiredHost({ host: "s.example", serverEpoch: 5, clientEpoch: 3 });
      await flushStore();
      await vi.dynamicImportSettled();
      expect(hoisted.notifiers[0]!.mount).toHaveBeenCalledWith(appEl);
      expect(appEl.classList.contains("app--banner-above")).toBe(true);
      page.destroy();
      expect(appEl.classList.contains("app--banner-above")).toBe(false);
    });

    it("never mounts a banner whose chunk arrives after the route is gone", async () => {
      const [page] = mount();
      setUpdateRequiredHost({ host: "s.example", serverEpoch: 5, clientEpoch: 3 });
      await flushStore();
      page.destroy();
      await vi.dynamicImportSettled();
      expect(hoisted.notifiers).toHaveLength(0);
    });

    it("a later refusal replaces the banner", async () => {
      mount();
      setUpdateRequiredHost({ host: "s.example", serverEpoch: 5, clientEpoch: 3 });
      await flushStore();
      await vi.dynamicImportSettled();
      setUpdateRequiredHost({ host: "t.example", serverEpoch: 6, clientEpoch: 3 });
      await flushStore();
      await vi.dynamicImportSettled();
      expect(hoisted.notifiers).toHaveLength(2);
      expect(hoisted.notifiers[0]!.destroy).toHaveBeenCalledTimes(1);
      expect(hoisted.notifiers[1]!.destroy).not.toHaveBeenCalled();
      expect(hoisted.notifiers[1]!.mount).toHaveBeenCalledTimes(1);
    });

    it("offers a refusal that was recorded before mount", async () => {
      setUpdateRequiredHost({ host: "s.example", serverEpoch: 5, clientEpoch: 3 });
      mount();
      await vi.dynamicImportSettled();
      expect(hoisted.notifiers).toHaveLength(1);
      expect(uiStore.getState().updateRequiredHost).toBeNull();
    });

    it("states the refusal without an update offer for an older server", async () => {
      mount();
      setUpdateRequiredHost({ host: "s.example", serverEpoch: 2, clientEpoch: 3 });
      await flushStore();
      expect(hoisted.page["showIncompatible"]).toHaveBeenCalledWith("s.example", 2, 3);
      expect(hoisted.notifiers).toHaveLength(0);
    });
  });
});
