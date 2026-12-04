import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock, logMock, showToastMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  logMock: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  showToastMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@lib/logger", () => ({ createLogger: () => logMock }));
vi.mock("@lib/ui/toast", () => ({ showToast: showToastMock }));

import {
  ensureIdentityKeyPublished,
  getOrCreateIdentityKeyPair,
  resetIdentityKeyPairCache,
} from "../../../../src/features/connection/identity";
import { exportPublicKey } from "@lib/net/e2eeCrypto";
import { voiceText } from "../../../../src/i18n/voice";
import { authStore } from "@stores/auth.store";

describe("Android Keystore permanent key-loss recovery (A8)", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    logMock.error.mockReset();
    logMock.warn.mockReset();
    showToastMock.mockReset();
    resetIdentityKeyPairCache();
    authStore.setState((prev) => ({
      ...prev,
      user: { id: 7, username: "alice", avatar: null, role: "member" },
    }));
  });

  afterEach(() => {
    authStore.setState((prev) => ({ ...prev, user: null }));
  });

  it.each([
    "load_identity_key failed: Android Keystore key lost: secret key missing",
    "load_identity_key failed: Android Keystore key lost: secret key mismatch",
  ])(
    "clears the unreadable entry, mints a new pair, saves, publishes, and toasts on %s",
    async (errMsg) => {
      const store = new Map<string, string>();
      let firstScopedRead = true;
      invokeMock.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
        const h = args?.host as string;
        if (cmd === "load_identity_key") {
          if (firstScopedRead && h === "7@chat.example") {
            firstScopedRead = false;
            return Promise.reject(new Error(errMsg));
          }
          return Promise.resolve(store.get(h) ?? null);
        }
        if (cmd === "save_identity_key") {
          store.set(h, args!.key as string);
          return Promise.resolve(undefined);
        }
        if (cmd === "delete_identity_key") {
          store.delete(h);
          return Promise.resolve(undefined);
        }
        return Promise.resolve(undefined);
      });

      const updateProfile = vi.fn().mockResolvedValue({});
      const published = await ensureIdentityKeyPublished(
        "chat.example",
        "alice",
        "old-server-key",
        updateProfile,
      );

      expect(published).toBe(true);
      expect(invokeMock).toHaveBeenCalledWith("delete_identity_key", { host: "7@chat.example" });
      expect(invokeMock).toHaveBeenCalledWith("delete_identity_key", { host: "chat.example" });
      expect(store.has("7@chat.example")).toBe(true);
      expect(showToastMock).toHaveBeenCalledWith(voiceText("identity.keystoreReset"), "warning");
      expect(updateProfile).toHaveBeenCalledWith({
        username: "alice",
        identity_public_key: expect.any(String),
      });

      // Subsequent loads read the newly saved key cleanly without regenerating.
      resetIdentityKeyPairCache();
      const reloaded = await getOrCreateIdentityKeyPair("chat.example", 7);
      const publishedKey = (updateProfile.mock.calls[0]![0] as { identity_public_key: string })
        .identity_public_key;
      expect(await exportPublicKey(reloaded.publicKey)).toBe(publishedKey);
    },
  );

  it("recovers when permanent Android key loss hits during legacy host-only migration", async () => {
    const store = new Map<string, string>();
    invokeMock.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      const h = args?.host as string;
      if (cmd === "load_identity_key") {
        if (h === "chat.example") {
          return Promise.reject(
            new Error("load_identity_key failed: Android Keystore key lost: secret key mismatch"),
          );
        }
        return Promise.resolve(store.get(h) ?? null);
      }
      if (cmd === "save_identity_key") {
        store.set(h, args!.key as string);
        return Promise.resolve(undefined);
      }
      return Promise.resolve(undefined);
    });

    const kp = await getOrCreateIdentityKeyPair("chat.example", 7);
    expect(kp.publicKey).toBeDefined();
    expect(store.has("7@chat.example")).toBe(true);
    expect(showToastMock).toHaveBeenCalledWith(voiceText("identity.keystoreReset"), "warning");
  });

  it.each([
    "keychain locked",
    "load_identity_key failed: Android Keystore secretGet failed: secret did not open",
  ])(
    "rethrows transient or desktop errors (%s) without deleting or regenerating",
    async (errMsg) => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === "load_identity_key") return Promise.reject(new Error(errMsg));
        return Promise.resolve(undefined);
      });

      await expect(getOrCreateIdentityKeyPair("chat.example", 7)).rejects.toThrow(errMsg);
      expect(invokeMock.mock.calls.some((c) => c[0] === "delete_identity_key")).toBe(false);
      expect(invokeMock.mock.calls.some((c) => c[0] === "save_identity_key")).toBe(false);
      expect(showToastMock).not.toHaveBeenCalled();
    },
  );
});
