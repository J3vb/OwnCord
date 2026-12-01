/**
 * Tests for src/app/connectProfiles.ts (WP 7.4f): the connect page's
 * saved-server helpers, moved out of main.ts. createConnectProfiles() gets an
 * in-memory profile manager and a real SessionScope as the page owner.
 *
 * The two edge cases the move must keep: a credential delete that fails after
 * the connect page left shows no notice (the owner guard), and the host of a
 * login in flight is never touched by mutateAutoLogin (its own save/delete
 * already decides that credential).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionScope } from "@lib/net/sessionScope";
import type { ProfileManager } from "@lib/presence/profiles";

const hoisted = vi.hoisted(() => ({
  deleteCredential: vi.fn(),
  loadCredential: vi.fn(),
  setTransientError: vi.fn(),
  warn: vi.fn(),
}));
vi.mock("../../src/features/connection/credentials", () => ({
  deleteCredential: hoisted.deleteCredential,
  loadCredential: hoisted.loadCredential,
}));
vi.mock("@stores/ui.store", () => ({ setTransientError: hoisted.setTransientError }));
vi.mock("@lib/logger", () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: hoisted.warn,
    error: vi.fn(),
  }),
}));

import { connectText } from "../../src/i18n/connect";
import { createConnectProfiles } from "../../src/app/connectProfiles";
import { removeUnwantedSignIns, retryRefusedRemovals } from "../../src/app/credentialCleanup";

interface P {
  id: string;
  name: string;
  host: string;
  username?: string;
  autoConnect?: boolean;
  rememberPassword?: boolean;
}

let profiles: P[];
let manager: ProfileManager;
let saveProfiles: ReturnType<typeof vi.fn>;
let owner: SessionScope;

beforeEach(() => {
  hoisted.deleteCredential.mockReset().mockResolvedValue(true);
  hoisted.loadCredential.mockReset().mockResolvedValue(null);
  hoisted.setTransientError.mockReset();
  hoisted.warn.mockReset();
  profiles = [];
  saveProfiles = vi.fn().mockResolvedValue(undefined);
  let next = 0;
  manager = {
    getAll: () => profiles,
    saveProfiles,
    addProfile: (data: Omit<P, "id">) => {
      const created = { id: `p${++next}`, ...data };
      profiles.push(created);
      return created;
    },
    updateProfile: (id: string, patch: Partial<P>) => {
      const p = profiles.find((x) => x.id === id);
      if (p) Object.assign(p, patch);
      return p ?? null;
    },
    setLastConnected: vi.fn(),
    setAutoLogin: (id: string | null) => {
      for (const p of profiles) p.autoConnect = p.id === id;
    },
  } as unknown as ProfileManager;
  owner = new SessionScope({ host: "", generation: 0 });
});

const make = () => createConnectProfiles(manager, owner);
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("getProfileList", () => {
  it("returns the saved profiles", () => {
    profiles.push({ id: "a", name: "A", host: "a.example:8443" });
    expect(make()[0]()).toBe(profiles);
  });

  it("falls back to one synthetic local entry when nothing is saved", () => {
    expect(make()[0]()).toEqual([
      { name: connectText("profiles.defaultName"), host: "localhost:8443", synthetic: true },
    ]);
  });
});

describe("persistProfiles", () => {
  it("saves quietly when the write succeeds", async () => {
    make()[1]();
    await flush();
    expect(saveProfiles).toHaveBeenCalledTimes(1);
    expect(hoisted.setTransientError).not.toHaveBeenCalled();
  });

  it("surfaces a failed write", async () => {
    saveProfiles.mockRejectedValue(new Error("disk full"));
    make()[1]();
    await flush();
    expect(hoisted.setTransientError).toHaveBeenCalledWith(connectText("profiles.saveFailed"));
  });
});

describe("mutateAutoLogin", () => {
  beforeEach(() => {
    profiles.push({ id: "a", name: "A", host: "a.example:8443", autoConnect: true });
  });

  it("deletes the credential of a host that loses its only sign-in reason", async () => {
    make()[2](() => manager.setAutoLogin(null));
    await flush();
    expect(hoisted.deleteCredential).toHaveBeenCalledWith("a.example:8443");
    expect(hoisted.setTransientError).not.toHaveBeenCalled();
  });

  it("keeps the credential while the host still remembers its password", async () => {
    profiles[0]!.rememberPassword = true;
    make()[2](() => manager.setAutoLogin(null));
    await flush();
    expect(hoisted.deleteCredential).not.toHaveBeenCalled();
  });

  it("keeps the credential while auto-login stays on that host", async () => {
    make()[2](() => undefined);
    await flush();
    expect(hoisted.deleteCredential).not.toHaveBeenCalled();
  });

  it("skips the host of a login in flight", async () => {
    make()[2](() => manager.setAutoLogin(null), "a.example:8443");
    await flush();
    expect(hoisted.deleteCredential).not.toHaveBeenCalled();
  });

  it("warns and tells the user when the delete fails on a live page", async () => {
    hoisted.deleteCredential.mockResolvedValue(false);
    make()[2](() => manager.setAutoLogin(null));
    await flush();
    expect(hoisted.warn).toHaveBeenCalledWith(
      "Credential delete failed — the saved sign-in is still stored",
      { host: "a.example:8443" },
    );
    expect(hoisted.setTransientError).toHaveBeenCalledWith(
      connectText("session.passwordRemoveFailed"),
    );
  });

  it("stays silent when the delete fails after the connect page left", async () => {
    hoisted.deleteCredential.mockResolvedValue(false);
    make()[2](() => manager.setAutoLogin(null));
    owner.dispose();
    await flush();
    expect(hoisted.deleteCredential).toHaveBeenCalledTimes(1);
    expect(hoisted.warn).not.toHaveBeenCalled();
    expect(hoisted.setTransientError).not.toHaveBeenCalled();
  });
});

describe("ensureProfileExists", () => {
  it("creates a profile for a new host and persists", async () => {
    await make()[3]("new.example:8443", "alex", true, false);
    expect(profiles).toHaveLength(1);
    expect(profiles[0]).toMatchObject({
      name: "new.example",
      host: "new.example:8443",
      username: "alex",
      autoConnect: false,
      rememberPassword: true,
      color: "#5865F2",
    });
    expect(manager.setLastConnected).toHaveBeenCalledWith("p1");
    await flush();
    expect(saveProfiles).toHaveBeenCalledTimes(1);
  });

  it("updates the username and remember flag of an existing profile", async () => {
    profiles.push({ id: "a", name: "A", host: "a.example:8443", username: "old" });
    await make()[3]("a.example:8443", "alex", true, false);
    expect(profiles).toHaveLength(1);
    expect(profiles[0]).toMatchObject({ username: "alex", rememberPassword: true });
    expect(manager.setLastConnected).toHaveBeenCalledWith("a");
  });

  it("makes the profile the auto-login holder when asked", async () => {
    profiles.push({ id: "a", name: "A", host: "a.example:8443" });
    profiles.push({ id: "b", name: "B", host: "b.example:8443", autoConnect: true });
    await make()[3]("a.example:8443", "alex", false, true);
    expect(profiles.map((p) => p.autoConnect)).toEqual([true, false]);
  });

  it("resolves without waiting on the cross-host deleteCredential when switching auto-login", async () => {
    profiles.push({ id: "a", name: "A", host: "server-a.example", autoConnect: true });
    profiles.push({ id: "b", name: "B", host: "server-b.example" });
    let resolveDelete: (ok: boolean) => void = () => {};
    hoisted.deleteCredential.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveDelete = resolve;
      }),
    );

    // A slow OS keyring must not hold the session start.
    await make()[3]("server-b.example", "alex", true, true);
    expect(hoisted.deleteCredential).toHaveBeenCalledWith("server-a.example");
    expect(profiles.map((p) => p.autoConnect)).toEqual([false, true]);

    resolveDelete(true);
    await flush();
    expect(hoisted.setTransientError).not.toHaveBeenCalled();
  });

  it("retries a cross-host delete the store refused once the connect page mounts again", async () => {
    profiles.push({ id: "a", name: "A", host: "server-a.example", autoConnect: true });
    profiles.push({ id: "b", name: "B", host: "server-b.example" });
    hoisted.deleteCredential.mockResolvedValueOnce(false);

    await make()[3]("server-b.example", "alex", true, true);
    await flush();
    expect(hoisted.deleteCredential).toHaveBeenCalledTimes(1);

    hoisted.deleteCredential.mockResolvedValueOnce(true);
    const stillStored = await retryRefusedRemovals((host) => host === "server-a.example");
    expect(stillStored).toEqual([]);
    expect(hoisted.deleteCredential).toHaveBeenLastCalledWith("server-a.example");
    expect(hoisted.deleteCredential).toHaveBeenCalledTimes(2);
  });

  it("drops a refused removal for a host signed in to again, without deleting", async () => {
    profiles.push({ id: "a", name: "A", host: "server-a.example", autoConnect: true });
    profiles.push({ id: "b", name: "B", host: "server-b.example" });
    hoisted.deleteCredential.mockResolvedValueOnce(false);
    await make()[3]("server-b.example", "alex", true, true);
    await flush();

    // server-a got a sign-in it keeps again: its new credential must survive.
    expect(await retryRefusedRemovals(() => false)).toEqual([]);
    expect(hoisted.deleteCredential).toHaveBeenCalledTimes(1);
    expect(await retryRefusedRemovals(() => true)).toEqual([]);
    expect(hoisted.deleteCredential).toHaveBeenCalledTimes(1);
  });

  describe("removeUnwantedSignIns", () => {
    const stored = { username: "alex", hasPassword: false };

    it("removes a stored sign-in only for hosts that still want none", async () => {
      hoisted.loadCredential.mockImplementation(async (host: string) =>
        host === "empty.example" ? null : stored,
      );
      await removeUnwantedSignIns(
        (host) => host !== "kept.example",
        ["gone.example", "kept.example", "empty.example", "gone.example"],
      );
      // A host listed twice is removed once; a wanted one is never read or
      // deleted, and one with nothing stored is left alone.
      expect(hoisted.loadCredential.mock.calls).toEqual([["gone.example"], ["empty.example"]]);
      expect(hoisted.deleteCredential.mock.calls).toEqual([["gone.example"]]);
    });

    it("checks the host again after reading the store", async () => {
      let wanted = false;
      hoisted.loadCredential.mockImplementation(async () => {
        wanted = true;
        return stored;
      });
      await removeUnwantedSignIns(() => !wanted, ["late.example"]);
      expect(hoisted.deleteCredential).not.toHaveBeenCalled();
    });

    it("is quiet when the store fails, and does not retry what nobody asked for", async () => {
      hoisted.loadCredential.mockResolvedValue(stored);
      hoisted.deleteCredential
        .mockResolvedValueOnce(false)
        .mockRejectedValueOnce(new Error("no secret service"));
      await expect(
        removeUnwantedSignIns(() => true, ["refused.example", "broken.example"]),
      ).resolves.toBeUndefined();
      hoisted.loadCredential.mockRejectedValueOnce(new Error("unreadable"));
      await expect(
        removeUnwantedSignIns(() => true, ["unreadable.example"]),
      ).resolves.toBeUndefined();
      expect(hoisted.deleteCredential).toHaveBeenCalledTimes(2);

      expect(await retryRefusedRemovals(() => true)).toEqual([]);
      expect(hoisted.deleteCredential).toHaveBeenCalledTimes(2);
      expect(hoisted.setTransientError).not.toHaveBeenCalled();
    });

    it("leaves a host with a refused removal to the retry", async () => {
      profiles.push({ id: "a", name: "A", host: "server-a.example", autoConnect: true });
      profiles.push({ id: "b", name: "B", host: "server-b.example" });
      hoisted.deleteCredential.mockResolvedValueOnce(false);
      await make()[3]("server-b.example", "alex", true, true);
      await flush();
      hoisted.loadCredential.mockResolvedValue(stored);

      await removeUnwantedSignIns(() => true, ["server-a.example"]);
      expect(hoisted.loadCredential).not.toHaveBeenCalled();
      expect(hoisted.deleteCredential).toHaveBeenCalledTimes(1);
      // Drain the refused entry so it does not reach the next test.
      expect(await retryRefusedRemovals(() => false)).toEqual([]);
    });
  });

  it("clears auto-login only when the profile was the holder", async () => {
    profiles.push({ id: "a", name: "A", host: "a.example:8443", autoConnect: true });
    await make()[3]("a.example:8443", "alex", false, false);
    expect(profiles[0]!.autoConnect).toBe(false);

    profiles.push({ id: "b", name: "B", host: "b.example:8443", autoConnect: true });
    await make()[3]("a.example:8443", "alex", false, false);
    expect(profiles[1]!.autoConnect).toBe(true);
  });

  it("never deletes the credential of the host it is signing in", async () => {
    profiles.push({ id: "a", name: "A", host: "a.example:8443", autoConnect: true });
    await make()[3]("a.example:8443", "alex", false, false);
    await flush();
    expect(hoisted.deleteCredential).not.toHaveBeenCalled();
  });
});
