// The full Tauri capability grant, written out. Any permission, scope, window
// or capability file that is added or removed changes this file in the same
// diff. The targeted reasons for individual grants live in
// capabilities-scope.test.ts.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const tauriRoot = path.join(__dirname, "../../src-tauri");
const capabilityDir = path.join(tauriRoot, "capabilities");

interface ScopeEntry {
  readonly url?: string;
  readonly path?: string;
}
type Permission =
  | string
  | {
      readonly identifier: string;
      readonly allow?: readonly ScopeEntry[];
      readonly deny?: readonly ScopeEntry[];
    };
interface Capability {
  readonly identifier: string;
  readonly windows?: readonly string[];
  readonly webviews?: readonly string[];
  readonly platforms?: readonly string[];
  readonly remote?: unknown;
  readonly local?: boolean;
  readonly permissions: readonly Permission[];
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"));
}

function scopeText(entries: readonly ScopeEntry[] | undefined): string[] | undefined {
  return entries?.map((e) => (e.url !== undefined ? `url ${e.url}` : `path ${e.path ?? ""}`));
}

// Everything but the description: the parts Tauri's ACL acts on.
function grant(file: string) {
  const {
    description: _description,
    permissions,
    ...rest
  } = readJson(file) as Capability & {
    description?: string;
  };
  return {
    ...rest,
    permissions: permissions.map((p) =>
      typeof p === "string"
        ? p
        : { identifier: p.identifier, allow: scopeText(p.allow), deny: scopeText(p.deny) },
    ),
  };
}

const APPLOG_TREE = { allow: ["path $APPLOG/**"], deny: undefined };

describe("Tauri capability allowlist", () => {
  it("has exactly these capability files", () => {
    expect(readdirSync(capabilityDir).toSorted()).toEqual([
      "android.json",
      "default.json",
      "desktop.json",
    ]);
  });

  it("defines no capability inline in the app config", () => {
    for (const config of ["tauri.conf.json", "tauri.android.conf.json"]) {
      const app = (readJson(path.join(tauriRoot, config)) as { app?: { security?: object } }).app;
      expect(app?.security ?? {}, config).not.toHaveProperty("capabilities");
    }
  });

  it("default.json grants exactly this to the main window", () => {
    expect(grant(path.join(capabilityDir, "default.json"))).toEqual({
      identifier: "default",
      windows: ["main"],
      permissions: [
        "core:default",
        "core:window:allow-show",
        "core:window:allow-hide",
        "core:window:allow-set-focus",
        "core:window:allow-set-position",
        "core:window:allow-set-size",
        "core:window:allow-maximize",
        "core:window:allow-center",
        "core:window:allow-request-user-attention",
        "core:window:allow-set-fullscreen",
        "core:window:allow-start-dragging",
        "core:window:allow-minimize",
        "core:window:allow-toggle-maximize",
        "core:window:allow-close",
        "core:webview:allow-set-webview-zoom",
        "notification:default",
        "deep-link:default",
        {
          identifier: "http:allow-fetch",
          allow: ["url http://127.0.0.1:*"],
          deny: [
            "url https://localhost",
            "url https://localhost:*",
            "url https://127.0.0.1",
            "url https://127.0.0.1:*",
          ],
        },
        "http:allow-fetch-send",
        "http:allow-fetch-read-body",
        "http:allow-fetch-cancel",
        "http:allow-fetch-cancel-body",
        "dialog:allow-save",
        "process:allow-restart",
        { identifier: "fs:allow-write-file", ...APPLOG_TREE },
        { identifier: "fs:allow-write-text-file", ...APPLOG_TREE },
        { identifier: "fs:allow-mkdir", ...APPLOG_TREE },
        { identifier: "fs:allow-exists", ...APPLOG_TREE },
        {
          identifier: "fs:allow-read-dir",
          allow: ["path $APPLOG", "path $APPLOG/**"],
          deny: undefined,
        },
        { identifier: "fs:allow-remove", ...APPLOG_TREE },
        { identifier: "fs:allow-read-text-file", ...APPLOG_TREE },
      ],
    });
  });

  it("desktop.json grants exactly this on the desktop platforms", () => {
    expect(grant(path.join(capabilityDir, "desktop.json"))).toEqual({
      identifier: "desktop",
      windows: ["main"],
      platforms: ["linux", "macOS", "windows"],
      permissions: [
        "window-state:default",
        "autostart:allow-enable",
        "autostart:allow-disable",
        "autostart:allow-is-enabled",
        "deep-link:allow-register",
      ],
    });
  });

  it("android.json grants exactly this on Android", () => {
    expect(grant(path.join(capabilityDir, "android.json"))).toEqual({
      identifier: "android",
      windows: ["main"],
      platforms: ["android"],
      permissions: [
        "owncord-metered-network:allow-register-listener",
        "owncord-metered-network:allow-remove-listener",
        "owncord-mobile-audio:allow-register-listener",
        "owncord-mobile-audio:allow-remove-listener",
        "owncord-idle:allow-register-listener",
        "owncord-idle:allow-remove-listener",
        "owncord-call-service:allow-register-listener",
        "owncord-call-service:allow-remove-listener",
        "owncord-push:allow-register-listener",
        "owncord-push:allow-remove-listener",
      ],
    });
  });
});
