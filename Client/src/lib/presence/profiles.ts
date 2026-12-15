/**
 * Server profiles management module.
 *
 * Manages saved server connection profiles for the OwnCord login page.
 * Uses the createStore reactive pattern for state and Tauri invoke
 * commands for persistence (mockable via dependency injection).
 */

import { createStore, type Store } from "../store";
import {
  isValidProfileShape,
  isValidStoredData,
  isValidStoredEnvelope,
} from "./profilesValidation";
import { desktop } from "../../platform/desktop";
import type { SettingsStore, SettingsSnapshot } from "../../platform/contracts/settings";

export { isValidProfileShape };

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const CURRENT_SCHEMA_VERSION = 1;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ServerProfile {
  readonly id: string;
  readonly name: string;
  readonly host: string;
  readonly username: string;
  readonly autoConnect: boolean;
  readonly rememberPassword: boolean;
  readonly color: string;
  readonly lastConnected: string | null;
}

export interface HealthStatus {
  readonly status: "online" | "slow" | "offline" | "checking";
  readonly latencyMs: number | null;
  readonly version: string | null;
  readonly onlineUsers: number | null;
}

/**
 * Compatibility of this client with a server, derived from the server's
 * `protocol_epoch` versus this build's `PROTOCOL_EPOCH`.
 *
 * `client-older` and `server-older` both mean "cannot connect", but only one
 * names the side that must update, so they are kept distinct. `unreachable`
 * is a failed probe, not a mismatch.
 */
export type Compatibility = "compatible" | "client-older" | "server-older" | "unreachable";

/** Derive compatibility from a server epoch; `null` means the probe failed. */
export function deriveCompatibility(
  serverEpoch: number | null,
  clientEpoch: number,
): Compatibility {
  if (serverEpoch === null) return "unreachable";
  if (serverEpoch === clientEpoch) return "compatible";
  return serverEpoch > clientEpoch ? "client-older" : "server-older";
}

export interface ProfilesState {
  readonly profiles: readonly ServerProfile[];
}

export type CreateProfileData = Omit<ServerProfile, "id" | "lastConnected">;

export type UpdateProfileData = Partial<Omit<ServerProfile, "id">>;

/** Schema-versioned persistence envelope. */
export interface StoredData {
  readonly schemaVersion: number;
  readonly profiles: readonly ServerProfile[];
}

// ---------------------------------------------------------------------------
// Default persistence backend
// ---------------------------------------------------------------------------

// The persistence-backend shape is the `SettingsStore` contract
// (`src/platform/contracts/settings.ts`), re-exported under the name this
// module's callers already import.

/**
 * The settings backend. Its native half is `platform/desktop/settings.ts`
 * — the same `get_settings` / `save_settings` pair — and the validation
 * of what comes back stays here, with the profile shape it is about and with
 * the file-import path that applies the same rule. Kept as a factory because
 * both call sites construct it that way.
 */
export function createTauriBackend(): SettingsStore {
  const store = desktop.settings;
  return {
    async load(): Promise<SettingsSnapshot | null> {
      const raw = await store.load();
      if (raw === null) return null;
      if (!isValidStoredEnvelope(raw)) return null;
      // The envelope itself is well-formed; salvage whichever individual
      // profiles are valid rather than discarding the entire stored list
      // because one entry is malformed. Mirrors the per-item
      // tolerance importProfiles() already has.
      return {
        schemaVersion: raw.schemaVersion,
        profiles: raw.profiles.filter(isValidProfileShape),
      };
    },
    save: (data: SettingsSnapshot): Promise<void> => store.save(data),
  };
}

// ---------------------------------------------------------------------------
// Profile Manager
// ---------------------------------------------------------------------------

export interface ProfileManager {
  /** Reactive store — subscribe for state changes. */
  readonly store: Store<ProfilesState>;

  /** Load profiles from persistence backend into store. */
  loadProfiles(): Promise<void>;

  /** Save current profiles to persistence backend. */
  saveProfiles(): Promise<void>;

  /** Get all profiles (snapshot). */
  getAll(): readonly ServerProfile[];

  /** Get a profile by id. */
  getById(id: string): ServerProfile | null;

  /** Add a new profile. Returns the created profile. */
  addProfile(data: CreateProfileData): ServerProfile;

  /** Update an existing profile. Returns updated profile or null if not found. */
  updateProfile(id: string, data: UpdateProfileData): ServerProfile | null;

  /** Remove a profile by id. Returns true if removed. */
  removeProfile(id: string): boolean;

  /** Returns the first profile with autoConnect=true, or null. */
  getAutoConnectProfile(): ServerProfile | null;

  /**
   * Set the auto-login profile. Only one profile can be auto-login at a time.
   * Passing null clears auto-login on all profiles.
   * rememberPassword is left as is: auto-login keeps the session token on its
   * own, and the password is saved only when rememberPassword is set.
   */
  setAutoLogin(id: string | null): void;

  /** Set lastConnected to current ISO timestamp. */
  setLastConnected(id: string): void;

  /** Export all profiles as a JSON string. */
  exportProfiles(): string;

  /** Import profiles from JSON string. Merges by host (skips duplicates). */
  importProfiles(json: string): { imported: number; skipped: number };
}

export function createProfileManager(backend: SettingsStore): ProfileManager {
  const initialState: ProfilesState = {
    profiles: [],
  };

  const store = createStore<ProfilesState>(initialState);

  // ── Helpers ────────────────────────────────────────────────

  function currentProfiles(): readonly ServerProfile[] {
    return store.getState().profiles;
  }

  function setProfiles(profiles: readonly ServerProfile[]): void {
    store.setState((prev) => ({
      ...prev,
      profiles,
    }));
  }

  function toStoredData(): StoredData {
    return {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      profiles: [...currentProfiles()],
    };
  }

  // ── Public API ─────────────────────────────────────────────

  const manager: ProfileManager = {
    store,

    async loadProfiles(): Promise<void> {
      const data = await backend.load();
      if (data !== null) {
        setProfiles(data.profiles);
      }
    },

    async saveProfiles(): Promise<void> {
      await backend.save(toStoredData());
    },

    getAll(): readonly ServerProfile[] {
      return [...currentProfiles()];
    },

    getById(id: string): ServerProfile | null {
      return currentProfiles().find((p) => p.id === id) ?? null;
    },

    addProfile(data: CreateProfileData): ServerProfile {
      // One profile per host: credentials are keyed by the host string, and
      // host names are case-insensitive.
      const host = data.host.toLowerCase();
      const existing = currentProfiles().find((p) => p.host.toLowerCase() === host);
      if (existing) return existing;
      const profile: ServerProfile = {
        ...data,
        id: crypto.randomUUID(),
        lastConnected: null,
      };
      setProfiles([...currentProfiles(), profile]);
      return profile;
    },

    updateProfile(id: string, data: UpdateProfileData): ServerProfile | null {
      const profiles = currentProfiles();
      const index = profiles.findIndex((p) => p.id === id);
      if (index === -1) return null;

      const existing = profiles[index]!;
      const updated: ServerProfile = { ...existing, ...data };
      setProfiles(profiles.map((p) => (p.id === id ? updated : p)));
      return updated;
    },

    removeProfile(id: string): boolean {
      const profiles = currentProfiles();
      const filtered = profiles.filter((p) => p.id !== id);
      if (filtered.length === profiles.length) return false;
      setProfiles(filtered);
      return true;
    },

    getAutoConnectProfile(): ServerProfile | null {
      return currentProfiles().find((p) => p.autoConnect) ?? null;
    },

    setAutoLogin(id: string | null): void {
      const profiles = currentProfiles();
      const updated = profiles.map((p) => {
        if (id === null) {
          // Clear auto-login on all profiles
          return p.autoConnect ? { ...p, autoConnect: false } : p;
        }
        if (p.id === id) {
          return { ...p, autoConnect: true };
        }
        // Clear auto-login on all other profiles
        return p.autoConnect ? { ...p, autoConnect: false } : p;
      });
      setProfiles(updated);
    },

    setLastConnected(id: string): void {
      const profiles = currentProfiles();
      const index = profiles.findIndex((p) => p.id === id);
      if (index === -1) return;

      const existing = profiles[index]!;
      const updated: ServerProfile = {
        ...existing,
        lastConnected: new Date().toISOString(),
      };
      setProfiles(profiles.map((p) => (p.id === id ? updated : p)));
    },

    exportProfiles(): string {
      return JSON.stringify(toStoredData());
    },

    importProfiles(json: string): { imported: number; skipped: number } {
      let parsed: unknown;
      try {
        parsed = JSON.parse(json);
      } catch {
        return { imported: 0, skipped: 0 };
      }

      // Accept either StoredData envelope or a bare array
      let incoming: unknown[];
      if (isValidStoredData(parsed)) {
        incoming = [...parsed.profiles];
      } else if (Array.isArray(parsed)) {
        incoming = parsed;
      } else {
        return { imported: 0, skipped: 0 };
      }

      const existingHosts = new Set(currentProfiles().map((p) => p.host));
      let imported = 0;
      let skipped = 0;
      const newProfiles: ServerProfile[] = [];

      for (const raw of incoming) {
        if (!isValidProfileShape(raw)) {
          skipped++;
          continue;
        }
        if (existingHosts.has(raw.host)) {
          skipped++;
        } else {
          const profile: ServerProfile = {
            id: crypto.randomUUID(),
            name: raw.name,
            host: raw.host,
            username: raw.username,
            color: raw.color,
            autoConnect: raw.autoConnect,
            rememberPassword: raw.rememberPassword ?? false,
            lastConnected: null,
          };
          newProfiles.push(profile);
          existingHosts.add(profile.host);
          imported++;
        }
      }

      if (imported > 0) {
        setProfiles([...currentProfiles(), ...newProfiles]);
      }

      return { imported, skipped };
    },
  };

  return manager;
}
