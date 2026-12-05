// The signed-in Settings overlay's account callbacks: the 2FA status refresh,
// account deletion, revoking every session and the profile and banner edits,
// each against the auth store they write.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { createSettingsOverlay } from "../../../../src/features/settings/SettingsOverlay";

type OverlayDeps = Parameters<typeof createSettingsOverlay>[0];

const captured = vi.hoisted(() => ({ deps: null as OverlayDeps | null }));
const order = vi.hoisted(() => [] as string[]);

vi.mock("../../../../src/features/settings/SettingsOverlay", () => ({
  createSettingsOverlay: (deps: OverlayDeps) => {
    captured.deps = deps;
    return {};
  },
}));
vi.mock("@lib/ui/toast", () => ({
  showToast: vi.fn((message: string) => order.push(`toast:${message}`)),
  showChangeOutcomeToast: vi.fn(),
}));
vi.mock("../../../../src/features/connection/logout", () => ({ logout: vi.fn() }));
vi.mock("../../../../src/features/navigation/destinations", () => ({
  NAVIGATION_DESTINATIONS: {},
}));
vi.mock("../../../../src/features/messaging/content/attachments", () => ({
  pruneAttachmentCacheScope: vi.fn(async (scope: string) => {
    order.push(`prune:${scope}`);
  }),
}));

import { createDeferred } from "../../../helpers/deferred";
import { ApiClientError, type ApiClient } from "@lib/api";
import type { UserWithRole } from "@lib/types";
import { authStore, clearAuth, isAccountDeleting, onAuthCleared } from "@stores/auth.store";
import { showToast } from "@lib/ui/toast";
import { setTransientNotice, uiStore } from "@stores/ui.store";
import { pruneAttachmentCacheScope } from "../../../../src/features/messaging/content/attachments";
import { accountText } from "../../../../src/i18n/account";
import { createAccountSettingsOverlay } from "../../../../src/features/settings/mountSettings";

const ME = {
  id: 7,
  username: "ann",
  display_name: "Ann",
  about: null,
  avatar: null,
  banner_color: "#123456",
  totp_enabled: false,
} as unknown as UserWithRole;

function signIn(user: Partial<UserWithRole> = {}): void {
  authStore.setState((s) => ({
    ...s,
    token: "tok-1",
    isAuthenticated: true,
    user: { ...ME, ...user },
  }));
}

function mount(api: Partial<Record<keyof ApiClient, unknown>>, cacheScope: string | null = null) {
  createAccountSettingsOverlay({
    api: api as unknown as ApiClient,
    cacheScope,
    fallbackFocus: () => null,
    applyPresence: () => undefined,
  });
  return captured.deps as OverlayDeps;
}

const totpEnabled = () => authStore.getState().user?.totp_enabled;

beforeEach(() => {
  setTransientNotice(null);
  vi.clearAllMocks();
  order.length = 0;
  captured.deps = null;
  signIn();
});

describe("refreshing the 2FA status in Settings", () => {
  it("discards an answer that lands after 2FA was confirmed here", async () => {
    const me = createDeferred<{ totp_enabled: boolean }>();
    const deps = mount({ getMe: () => me.promise, confirmTotp: async () => ({}) });

    const refresh = deps.onRefreshTotpStatus();
    await deps.onConfirmTotp("pw", "123456");
    expect(totpEnabled()).toBe(true);

    me.resolve({ totp_enabled: false });
    await refresh;
    expect(totpEnabled()).toBe(true);
  });

  it("discards an answer that lands after 2FA was disabled here", async () => {
    signIn({ totp_enabled: true });
    const me = createDeferred<{ totp_enabled: boolean }>();
    const deps = mount({ getMe: () => me.promise, disableTotp: async () => ({}) });

    const refresh = deps.onRefreshTotpStatus();
    await deps.onDisableTotp("pw");
    expect(totpEnabled()).toBe(false);

    me.resolve({ totp_enabled: true });
    await refresh;
    expect(totpEnabled()).toBe(false);
  });

  it("applies an answer when nothing changed 2FA meanwhile", async () => {
    const deps = mount({ getMe: async () => ({ totp_enabled: true }) });
    await deps.onRefreshTotpStatus();
    expect(totpEnabled()).toBe(true);
  });
});

describe("deleting the account in Settings", () => {
  it("signs out before pruning the cached server images, then confirms", async () => {
    const stopListening = onAuthCleared(() => order.push("clearAuth"));
    try {
      const deps = mount(
        {
          deleteAccount: async () => {
            order.push("deleteAccount");
          },
        },
        "scope-chat.example",
      );
      vi.mocked(pruneAttachmentCacheScope).mockImplementationOnce(async (scope) => {
        order.push(`prune:${scope}`);
        expect(authStore.getState().token).toBeNull();
      });

      await deps.onDeleteAccount("pw");

      expect(order).toEqual(["deleteAccount", "clearAuth", "prune:scope-chat.example"]);
      // The main page's toasts go with the session, so the connect page carries the news.
      expect(uiStore.getState().transientNotice).toBe(accountText("toast.accountDeleted"));
    } finally {
      stopListening();
    }
  });

  it("still confirms when the socket's redial already signed this device out", async () => {
    const answer = createDeferred<void>();
    const deps = mount({ deleteAccount: () => answer.promise }, "scope-chat.example");

    const deleting = deps.onDeleteAccount("pw");
    // The server dropped the socket mid-erasure and the redial's auth_error ended the session.
    expect(isAccountDeleting()).toBe(true);
    clearAuth("user");
    answer.resolve();
    await deleting;

    expect(isAccountDeleting()).toBe(false);
    expect(order).toEqual(["prune:scope-chat.example"]);
    expect(uiStore.getState().transientNotice).toBe(accountText("toast.accountDeleted"));
  });

  it("leaves a newer sign-in alone when the erasure answers after it", async () => {
    const answer = createDeferred<void>();
    const deps = mount({ deleteAccount: () => answer.promise }, "scope-chat.example");

    const deleting = deps.onDeleteAccount("pw");
    clearAuth("user");
    authStore.setState((s) => ({
      ...s,
      token: "tok-2",
      isAuthenticated: true,
      user: { ...ME, id: 8, username: "bob" },
    }));
    answer.resolve();
    await deleting;

    expect(authStore.getState().token).toBe("tok-2");
    expect(authStore.getState().isAuthenticated).toBe(true);
    expect(uiStore.getState().transientNotice).toBeNull();
    expect(pruneAttachmentCacheScope).not.toHaveBeenCalled();
    expect(isAccountDeleting()).toBe(false);
  });

  it("stays signed in and prunes nothing when the server refuses", async () => {
    const deps = mount({ deleteAccount: async () => Promise.reject(new Error("wrong password")) });
    await expect(deps.onDeleteAccount("pw")).rejects.toThrow("wrong password");
    expect(authStore.getState().token).toBe("tok-1");
    expect(pruneAttachmentCacheScope).not.toHaveBeenCalled();
    expect(isAccountDeleting()).toBe(false);
  });
});

describe("revoking every session in Settings", () => {
  it("signs out when the current session was revoked too", async () => {
    const deps = mount({ revokeAllSessions: async () => ({ current_session_revoked: true }) });
    await expect(deps.onRevokeAllSessions()).resolves.toEqual({
      current_session_revoked: true,
    });
    expect(authStore.getState().token).toBeNull();
    expect(authStore.getState().isAuthenticated).toBe(false);
  });

  it("stays signed in when the current session survived", async () => {
    const deps = mount({ revokeAllSessions: async () => ({ current_session_revoked: false }) });
    await deps.onRevokeAllSessions();
    expect(authStore.getState().token).toBe("tok-1");
    expect(authStore.getState().isAuthenticated).toBe(true);
  });
});

describe("editing the profile and banner in Settings", () => {
  it.each([404, 405])(
    "names banner storage being off when the upload route answers %i",
    async (status) => {
      const refusal = new ApiClientError(status, "NOT_FOUND", "not found");
      const deps = mount({ uploadBanner: async () => Promise.reject(refusal) });
      await expect(deps.onUploadBanner!(new File(["x"], "b.png"))).rejects.toBe(refusal);
      expect(showToast).toHaveBeenCalledWith(accountText("profile.bannerStorageOff"), "error");
    },
  );

  it.each([404, 405])(
    "names avatar storage being off when the upload route answers %i",
    async (status) => {
      const refusal = new ApiClientError(status, "UNKNOWN", "Method Not Allowed");
      const deps = mount({ uploadAvatar: async () => Promise.reject(refusal) });
      await expect(deps.onUploadAvatar(new File(["x"], "a.png"))).rejects.toBe(refusal);
      expect(showToast).toHaveBeenCalledWith(accountText("profile.avatarStorageOff"), "error");
    },
  );

  it("fills in the stored username and keeps the banner colour an older server omits", async () => {
    const updateProfile = vi.fn(async (body: { username: string; display_name?: string }) => ({
      username: body.username,
      display_name: body.display_name,
      about: "hi",
    }));
    const deps = mount({ updateProfile });

    await deps.onUpdateProfile({ display_name: "Annie" });

    expect(updateProfile).toHaveBeenCalledWith({ display_name: "Annie", username: "ann" });
    expect(authStore.getState().user).toMatchObject({
      username: "ann",
      display_name: "Annie",
      about: "hi",
      banner_color: "#123456",
    });
    expect(showToast).toHaveBeenCalledWith(accountText("toast.profileUpdated"), "success");
  });
});
