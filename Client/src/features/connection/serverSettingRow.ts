// One server setting as the app follows it. A feature declares its setting
// with serverSetting() beside the code that uses it; serverSettings.ts lists
// the rows and routes auth_ok and the server_settings frame through them.
import type { Payload } from "./dispatchContext";

export interface ServerSettingDef<T> {
  /** The setting's key in the server's settings table and on the wire. */
  readonly key: string;
  /** The value when valid, else undefined (a value this app cannot use). */
  readonly parse: (raw: unknown) => T | undefined;
  /**
   * The value when the server states none or an unusable one. Without one, such
   * an auth_ok leaves the current value alone.
   */
  readonly fallback?: T;
  /** For a server older than server_settings: the value from its own auth_ok field. */
  readonly legacyAuthOk?: (payload: Payload<"auth_ok">) => T | undefined;
  /** Hand the value to the store or holder that owns it. */
  readonly apply: (value: T) => void;
}

export interface ServerSettingRow {
  readonly key: string;
  /** A server_settings frame named this key: apply the value if usable. */
  readonly fromFrame: (raw: unknown) => void;
  /** Every connect and resume: apply the stated value, or the fallback if there is one. */
  readonly fromAuthOk: (payload: Payload<"auth_ok">) => void;
}

export function serverSetting<T>(def: ServerSettingDef<T>): ServerSettingRow {
  return {
    key: def.key,
    fromFrame(raw) {
      const value = def.parse(raw);
      if (value !== undefined) def.apply(value);
    },
    fromAuthOk(payload) {
      const all = payload.server_settings;
      const value =
        all !== undefined && Object.hasOwn(all, def.key)
          ? def.parse(all[def.key])
          : def.legacyAuthOk?.(payload);
      const next = value ?? def.fallback;
      if (next !== undefined) def.apply(next);
    },
  };
}
