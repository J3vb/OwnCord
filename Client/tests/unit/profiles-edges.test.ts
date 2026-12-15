import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  load: vi.fn<() => Promise<unknown>>(),
  save: vi.fn<(data: unknown) => Promise<void>>(),
}));
vi.mock("../../src/platform/desktop", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/platform/desktop")>();
  return {
    desktop: {
      ...real.desktop,
      settings: { load: host.load, save: host.save },
    },
  };
});

import {
  createProfileManager,
  createTauriBackend,
  isValidProfileShape,
  type CreateProfileData,
  type ServerProfile,
} from "../../src/lib/presence/profiles";
import { type SettingsStore as PersistenceBackend } from "../../src/platform/contracts/settings";

const A: CreateProfileData = {
  name: "Alpha",
  host: "alpha.example:443",
  username: "ann",
  color: "#111111",
  autoConnect: false,
  rememberPassword: false,
};
const B: CreateProfileData = {
  name: "Beta",
  host: "beta.example:443",
  username: "bob",
  color: "#222222",
  autoConnect: false,
  rememberPassword: true,
};

const full: ServerProfile = {
  id: "p1",
  name: "Alpha",
  host: "alpha.example:443",
  username: "ann",
  autoConnect: false,
  rememberPassword: false,
  color: "#111111",
  lastConnected: null,
};

function memoryBackend(): PersistenceBackend {
  return { load: () => Promise.resolve(null), save: () => Promise.resolve() };
}

let uuid = 0;
beforeEach(() => {
  uuid = 0;
  vi.stubGlobal("crypto", { randomUUID: () => `id-${String(++uuid)}` });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  host.load.mockReset();
  host.save.mockReset();
});

describe("isValidProfileShape", () => {
  it("accepts a complete profile, with or without rememberPassword, and any string lastConnected", () => {
    expect(isValidProfileShape(full)).toBe(true);
    const { rememberPassword: _omitted, ...bare } = full;
    expect(isValidProfileShape(bare)).toBe(true);
    expect(isValidProfileShape({ ...full, lastConnected: "2026-01-01T00:00:00Z" })).toBe(true);
    expect(isValidProfileShape({ ...full, rememberPassword: true })).toBe(true);
  });

  it.each([null, undefined, 42, "profile", true])("rejects %s", (value) => {
    expect(isValidProfileShape(value)).toBe(false);
  });

  it.each<[string, Record<string, unknown>]>([
    ["a non-string id", { id: 5 }],
    ["a non-string name", { name: 5 }],
    ["an empty name", { name: "" }],
    ["a non-string host", { host: 5 }],
    ["an empty host", { host: "" }],
    ["a non-string username", { username: 5 }],
    ["a non-string colour", { color: 5 }],
    ["a non-boolean autoConnect", { autoConnect: "yes" }],
    ["a non-boolean rememberPassword", { rememberPassword: "yes" }],
    ["a numeric lastConnected", { lastConnected: 5 }],
    ["a missing lastConnected", { lastConnected: undefined }],
  ])("rejects a profile with %s", (_label, patch) => {
    expect(isValidProfileShape({ ...full, ...patch })).toBe(false);
  });
});

describe("createTauriBackend envelope checks", () => {
  it.each<[string, unknown]>([
    ["a number", 42],
    ["a string", "profiles"],
    ["an array", []],
    ["a missing schema version", { profiles: [] }],
    ["a non-numeric schema version", { schemaVersion: "1", profiles: [] }],
    ["profiles that are not a list", { schemaVersion: 1, profiles: "none" }],
    ["no profiles", { schemaVersion: 1 }],
  ])("loads nothing from %s", async (_label, raw) => {
    host.load.mockResolvedValue(raw);
    await expect(createTauriBackend().load()).resolves.toBeNull();
  });

  it("keeps the valid entries of a valid envelope", async () => {
    host.load.mockResolvedValue({ schemaVersion: 3, profiles: [full, { junk: true }] });
    await expect(createTauriBackend().load()).resolves.toEqual({
      schemaVersion: 3,
      profiles: [full],
    });
  });

  it("passes a save through to the host", async () => {
    host.save.mockResolvedValue(undefined);
    await createTauriBackend().save({ schemaVersion: 1, profiles: [full] });
    expect(host.save).toHaveBeenCalledWith({ schemaVersion: 1, profiles: [full] });
  });
});

function two() {
  const m = createProfileManager(memoryBackend());
  const a = m.addProfile(A);
  const b = m.addProfile(B);
  return { m, a, b };
}

const entry = (hostName: string): ServerProfile => ({ ...full, id: hostName, host: hostName });

describe("profile list edits", () => {
  it("updates only the profile it names", () => {
    const { m, a, b } = two();
    const updated = m.updateProfile(b.id, { name: "Beta 2" });
    expect(updated).toEqual({ ...b, name: "Beta 2" });
    expect(m.getById(a.id)).toEqual(a);
    expect(m.getById(b.id)?.name).toBe("Beta 2");
    expect(m.getAll()).toHaveLength(2);
  });

  it("removes only the profile it names", () => {
    const { m, a, b } = two();
    expect(m.removeProfile(a.id)).toBe(true);
    expect(m.getAll()).toEqual([b]);
  });

  it("stamps only the connected profile, wherever it sits in the list", () => {
    const { m, a, b } = two();
    m.setLastConnected(b.id);
    expect(m.getById(a.id)?.lastConnected).toBeNull();
    expect(m.getById(b.id)?.lastConnected).not.toBeNull();
    expect(m.getById(b.id)?.host).toBe(B.host);
    expect(m.getAll().map((p) => p.id)).toEqual([a.id, b.id]);
  });

  it("leaves the list untouched when asked to stamp a profile it does not have", () => {
    const { m } = two();
    const before = m.store.getState().profiles;
    m.setLastConnected("missing");
    expect(m.store.getState().profiles).toBe(before);
  });
});

describe("importing profiles", () => {
  it("skips a host that appears twice in one file", () => {
    const m = createProfileManager(memoryBackend());
    const result = m.importProfiles(JSON.stringify([entry("x.example"), entry("x.example")]));
    expect(result).toEqual({ imported: 1, skipped: 1 });
    expect(m.getAll()).toHaveLength(1);
  });

  it("does not touch the list when nothing was imported", () => {
    const m = createProfileManager(memoryBackend());
    m.addProfile(A);
    const before = m.store.getState().profiles;
    expect(m.importProfiles(JSON.stringify([entry(A.host)]))).toEqual({ imported: 0, skipped: 1 });
    expect(m.store.getState().profiles).toBe(before);
  });

  it.each(["null", "42", '"text"', "true"])("imports nothing from the JSON %s", (json) => {
    const m = createProfileManager(memoryBackend());
    expect(m.importProfiles(json)).toEqual({ imported: 0, skipped: 0 });
  });

  it("takes an envelope only when every entry in it is a valid profile", () => {
    const m = createProfileManager(memoryBackend());
    const bad = { schemaVersion: 1, profiles: [entry("y.example"), { junk: true }] };
    expect(m.importProfiles(JSON.stringify(bad))).toEqual({ imported: 0, skipped: 0 });
    const good = { schemaVersion: 1, profiles: [entry("y.example")] };
    expect(m.importProfiles(JSON.stringify(good))).toEqual({ imported: 1, skipped: 0 });
  });

  it("does not take an envelope with a missing or non-numeric schema version", () => {
    const m = createProfileManager(memoryBackend());
    expect(m.importProfiles(JSON.stringify({ profiles: [entry("z.example")] }))).toEqual({
      imported: 0,
      skipped: 0,
    });
    expect(
      m.importProfiles(JSON.stringify({ schemaVersion: "1", profiles: [entry("z.example")] })),
    ).toEqual({ imported: 0, skipped: 0 });
  });
});
