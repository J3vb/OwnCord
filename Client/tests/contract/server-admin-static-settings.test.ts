// CONTRACT TEST. The artifact under test is owned by Server/admin; the runner
// lives here because placement follows capability, not ownership — the Go
// module carries no JavaScript engine, so nothing under Server/ can execute
// this SPA. See docs/contributing.md#testing for the membership rule.
//
// Loads the real admin panel (Server/admin/static, the Go admin panel's SPA)
// into a scripted jsdom window and drives its Settings-page save logic
// directly, the same way a browser would.
//
// There is no bundler or module system for the panel — its scripts are
// classic scripts sharing one global scope — so the only faithful way to test
// it is to actually run it, not to re-implement its logic in TypeScript.
import { describe, it, expect, afterEach, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  adminHtmlWithBridge,
  bootAdminPanel,
  type FetchCall,
  type PanelResponder as Responder,
} from "../helpers/adminPanelFetch";

// The page's own <script> is a classic (non-module) script, so its top-level
// `const`/`function` declarations live in the window's shared global script
// scope but are never copied onto the `window` object itself. Append a second
// script that bridges the handful of bindings this test needs onto an
// explicit, test-only global.
const BRIDGE = `<script>
window.__test = {
  state: state,
  PERM: PERM,
  navigateTo: navigateTo,
  closeModal: closeModal,
  renderSettings: renderSettings,
  saveSettings: saveSettings,
  markSettingsChanged: markSettingsChanged,
  renderBackups: renderBackups,
  markBackupPolicyChanged: markBackupPolicyChanged,
  saveBackupPolicy: saveBackupPolicy,
  openRestoreModal: openRestoreModal,
  checkRestoreConfirm: checkRestoreConfirm,
  confirmRestore: confirmRestore,
  renderUpdates: renderUpdates,
  applyUpdate: applyUpdate,
  syncUpdateConfirm: syncUpdateConfirm,
  confirmApplyUpdate: confirmApplyUpdate,
  renderPlugins: renderPlugins
};
</script>`;
const ADMIN_HTML = adminHtmlWithBridge(BRIDGE);

interface Bridge {
  state: any;
  PERM: Record<string, number>;
  navigateTo: (id: string) => void;
  closeModal: () => void;
  renderSettings: () => Promise<string>;
  saveSettings: () => Promise<void>;
  markSettingsChanged: () => void;
  renderBackups: () => Promise<string>;
  markBackupPolicyChanged: () => void;
  saveBackupPolicy: () => Promise<void>;
  openRestoreModal: (name: string, date: string) => void;
  checkRestoreConfirm: (name: string) => void;
  confirmRestore: (name: string) => Promise<void>;
  renderUpdates: () => Promise<string>;
  applyUpdate: () => Promise<void>;
  syncUpdateConfirm: () => void;
  confirmApplyUpdate: () => Promise<void>;
  renderPlugins: () => Promise<string>;
}

function boot(fetchCalls: FetchCall[], respond: Responder) {
  return bootAdminPanel<Bridge>(ADMIN_HTML, fetchCalls, respond);
}

const LOADED_SETTINGS = {
  server_name: "Test Server",
  server_icon: "",
  motd: "Old MOTD",
  max_upload_bytes: "5000000",
  voice_quality: "medium",
  backup_schedule: "off",
  backup_retention: "30",
  registration_mode: "closed",
  require_2fa: "true",
};

describe("Server/admin/static — Settings save", () => {
  let dom: JSDOM | undefined;

  afterEach(() => {
    dom?.window?.close();
    dom = undefined;
  });

  it("does not resend require_2fa (or any other unchanged field) when only one setting was edited", async () => {
    const fetchCalls: FetchCall[] = [];
    const respond: Responder = (p) => {
      if (p === "/setup/status") return { json: { needs_setup: false } };
      if (p === "/settings") return { json: LOADED_SETTINGS };
      return { json: {} };
    };
    const booted = await boot(fetchCalls, respond);
    dom = booted.dom;
    const { window } = dom;

    const html = await booted.bridge.renderSettings();
    const content = window.document.getElementById("content");
    if (!content) throw new Error("expected #content in the static shell");
    content.innerHTML = html;

    // Sanity: the Require 2FA toggle loaded "on" from the server's "true".
    const require2faBtn = window.document.getElementById("s-require_2fa");
    expect(require2faBtn?.classList.contains("on")).toBe(true);

    // The operator edits only the MOTD.
    const motdInput = window.document.getElementById("s-motd") as HTMLInputElement;
    expect(motdInput).toBeTruthy();
    motdInput.value = "New MOTD";

    // Enable the Save button the way markSettingsChanged() would, without
    // going through its renderNav() side effect.
    const saveBtn = window.document.getElementById("saveSettingsBtn") as HTMLButtonElement;
    expect(saveBtn).toBeTruthy();
    saveBtn.disabled = false;

    await booted.bridge.saveSettings();

    const patchCall = fetchCalls.find((c) => c.path === "/settings" && c.method === "PATCH");
    expect(patchCall).toBeTruthy();
    // Only the field that actually changed should be sent. Sending
    // require_2fa:"true" again — unchanged — re-triggers the server's
    // enrollment-gate precondition for a request that never touched it.
    expect(patchCall!.body).toEqual({ motd: "New MOTD" });
  });
});

const CONFIG_FACTS = {
  upload_max_size_mb: 100,
  voice_quality: "medium",
  server_port: 8443,
  min_free_disk_mb: 256,
  max_ws_connections: 1000,
  tls_mode: "acme",
  tls_domain: "chat.example",
  user_quota_mb: 50,
  backup_dir: "/var/backups",
  logging_level: "warn",
  voice_url: "wss://voice.example",
  moderation_report_retention_days: 30,
  moderation_action_retention_days: 90,
  gif_configured: true,
  github_configured: false,
  upload_blocked_extensions: ["bat", "ps1"],
  upload_allowed_extensions: [],
  // A field the card does not know must not be rendered: were the server
  // ever to send a secret, the card still would not show it.
  gif_api_key: "klipy-secret",
  github_token: "ghp_secret",
};
const LOG_LEVEL = { level: "warn", base_level: "warn" };
const BACKUP = "chatserver_20260926_055335.db";

function respondWith(
  overrides: Record<string, { status?: number; json?: unknown }> = {},
): Responder {
  return (p, method) => {
    const hit = overrides[`${method} ${p}`];
    if (hit) return hit;
    if (p === "/setup/status") return { json: { needs_setup: false } };
    if (p === "/settings") return { json: LOADED_SETTINGS };
    if (p === "/config") return { json: CONFIG_FACTS };
    if (p === "/logs/level") return { json: LOG_LEVEL };
    if (p === "/backups")
      return { json: [{ name: BACKUP, size: 1024, date: "2026-09-26T05:53:35Z" }] };
    return { json: {} };
  };
}

async function render(
  bridge: Bridge,
  window: JSDOM["window"],
  fn: () => Promise<string>,
): Promise<HTMLElement> {
  const content = window.document.getElementById("content");
  if (!content) throw new Error("expected #content in the static shell");
  content.innerHTML = await fn();
  return content;
}

/** Clears `calls`, saves the Settings form, and returns the body of the PATCH it sent. */
async function savedSettingsPatch(booted: { bridge: Bridge }, calls: FetchCall[]) {
  calls.length = 0;
  await booted.bridge.saveSettings();
  return calls.find((c) => c.path === "/settings" && c.method === "PATCH")?.body;
}

/** Renders Settings for `perm` over a server whose stored settings carry `stored`. */
async function renderStored(stored: Record<string, string>, perm: string, owner: boolean) {
  const booted = await boot(
    [],
    respondWith({ "GET /settings": { json: { ...LOADED_SETTINGS, ...stored } } }),
  );
  booted.bridge.state.me = { permissions: booted.bridge.PERM[perm], is_owner: owner };
  await render(booted.bridge, booted.dom.window, booted.bridge.renderSettings);
  return booted;
}

interface OpenOptions {
  calls?: FetchCall[];
  overrides?: Record<string, { status?: number; json?: unknown }>;
  as?: { perm: string; owner: boolean };
  section?: string;
}

/** Boots the panel, signs in as `as`, and renders `page` into #content. */
async function open(
  page: "renderSettings" | "renderBackups" | "renderUpdates" | "renderPlugins",
  options: OpenOptions = {},
) {
  const booted = await boot(options.calls ?? [], respondWith(options.overrides));
  const { bridge } = booted;
  if (options.as) {
    bridge.state.me = { permissions: bridge.PERM[options.as.perm], is_owner: options.as.owner };
  }
  if (options.section) bridge.state.section = options.section;
  const { window } = booted.dom;
  const content = await render(bridge, window, bridge[page]);
  return { booted, window, document: window.document, content };
}

describe("Server/admin/static — Settings page", () => {
  let dom: JSDOM | undefined;

  afterEach(() => {
    dom?.window?.close();
    dom = undefined;
  });

  it("groups the editable settings into sections and shows config.yaml values as read-only facts", async () => {
    const { content } = await open("renderSettings");

    const headings = [...content.querySelectorAll("section.section-card h3")].map(
      (h) => h.textContent,
    );
    expect(headings).toEqual([
      "General",
      "Access & registration",
      "New members and raids",
      "Discovery",
      "Security",
      "Voice",
      "Voice channel chat",
      "Member activity (games and music)",
      "Default notifications",
      "Welcome messages",
      "Upload file types",
      "Running configuration",
    ]);
    // Config-file values are facts from GET /config, not inputs that do nothing.
    for (const id of ["s-max_upload_bytes", "s-voice_quality", "s-server_icon"]) {
      expect(content.querySelector(`#${id}`)).toBeNull();
    }
    const facts = content.querySelector(".fact-list")?.textContent ?? "";
    expect(facts).toContain("100 MB");
    expect(facts).toContain("upload.max_size_mb");
    expect(facts).toContain("Medium");
    // The running-config card shows the effective server config (SRE-07).
    expect(facts).toContain("8443");
    expect(facts).toContain("acme");
    expect(facts).toContain("chat.example");
    expect(facts).toContain("/var/backups");
    // Secrets cross the boundary as booleans only.
    expect(facts).toContain("configured");
    expect(facts).not.toContain("klipy-secret");
    expect(facts).not.toContain("ghp_secret");
    // The owner-only backup policy moved to Backups & restore.
    expect(content.querySelector("#s-backup_schedule")).toBeNull();
    expect(content.querySelector("#s-backup_retention")).toBeNull();
    // Every control has an accessible name: a label pointing at it, or (the
    // registration radio cards) a label wrapping it.
    for (const el of content.querySelectorAll("input, select")) {
      const named = el.id ? content.querySelector(`label[for="${el.id}"]`) : el.closest("label");
      expect(named, el.id || (el as HTMLInputElement).value).not.toBeNull();
    }
    expect(content.querySelector("#s-require_2fa")?.getAttribute("aria-labelledby")).toBe(
      "s-require_2fa-name",
    );
  });

  // A MANAGE_SERVER-only caller gets GET /config without the host path and
  // endpoints; the card drops those rows instead of printing "undefined".
  it("leaves out the admin-only rows when GET /config omits them", async () => {
    const managerFacts = Object.fromEntries(
      Object.entries(CONFIG_FACTS).filter(
        ([k]) => !["tls_domain", "voice_url", "backup_dir"].includes(k),
      ),
    );
    const { content } = await open("renderSettings", {
      overrides: { "GET /config": { json: managerFacts } },
    });
    const facts = content.querySelector(".fact-list")?.textContent ?? "";
    expect(facts).toContain("8443");
    expect(facts).toContain("acme");
    for (const hidden of ["tls.domain", "voice.livekit_url", "backup.dir", "undefined"]) {
      expect(facts).not.toContain(hidden);
    }
  });

  // An empty value reads "Not set", and a zero that switches a feature off
  // reads as its meaning, never a blank or a bare "0".
  it("shows what an empty or disabling value means", async () => {
    const booted = await boot(
      [],
      respondWith({
        "GET /config": {
          json: {
            ...CONFIG_FACTS,
            tls_domain: "",
            logging_level: "",
            min_free_disk_mb: 0,
            moderation_report_retention_days: 0,
            moderation_action_retention_days: 0,
          },
        },
      }),
    );
    dom = booted.dom;
    const content = await render(booted.bridge, dom.window, booted.bridge.renderSettings);
    const rows = Object.fromEntries(
      [...content.querySelectorAll(".fact-row")].map((row) => [
        row.querySelector("dt")?.textContent,
        row.querySelector(".fact-value")?.textContent,
      ]),
    );
    expect(rows["TLS domain"]).toBe("Not set");
    expect(rows["Log level"]).toBe("Not set");
    expect(rows["Reserved disk headroom"]).toBe("Off");
    expect(rows["Report retention"]).toBe("Never");
    expect(rows["Action retention"]).toBe("Never");
  });

  // UX clarity: registration is four radio cards with what each means, fed
  // into the same change tracking as every other field.
  it("edits registration through radio cards that drive the save bar", async () => {
    const calls: FetchCall[] = [];
    const { booted, window, document } = await open("renderSettings", { calls });
    const group = document.getElementById("s-registration_mode")!;
    expect(group.tagName).toBe("FIELDSET");
    expect(group.querySelector("legend")?.textContent).toBe("Who can join");
    const radios = [...group.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((r) => r.value)).toEqual(["closed", "invite", "approval", "open"]);
    expect(radios.find((r) => r.checked)?.value).toBe("closed");
    expect(radios[2]!.closest("label")?.textContent).toContain("wait in Members");

    const save = document.getElementById("saveSettingsBtn") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    radios[3]!.checked = true;
    radios[3]!.dispatchEvent(new window.Event("change", { bubbles: true }));
    expect(save.disabled).toBe(false);
    expect(booted.bridge.state.settingsChanged).toBe(true);
    radios[0]!.checked = true;
    radios[0]!.dispatchEvent(new window.Event("change", { bubbles: true }));
    expect(save.disabled).toBe(true);

    radios[3]!.checked = true;
    radios[3]!.dispatchEvent(new window.Event("change", { bubbles: true }));
    expect(await savedSettingsPatch(booted, calls)).toEqual({
      registration_mode: "open",
    });
  });

  it("shows the Members › Pending link only while Approval is the checked mode", async () => {
    const { booted, window, document } = await open("renderSettings");
    const group = document.getElementById("s-registration_mode")!;
    const hint = document.getElementById("s-registration_mode-desc")!;
    const pick = (value: string) => {
      const radio = group.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
      radio.checked = true;
      radio.dispatchEvent(new window.Event("change", { bubbles: true }));
    };
    expect(hint.hidden).toBe(true);
    expect(group.hasAttribute("aria-describedby")).toBe(false);

    pick("approval");
    expect(hint.hidden).toBe(false);
    expect(hint.querySelector("button")?.textContent).toBe("Members › Pending");
    expect(group.getAttribute("aria-describedby")).toBe("s-registration_mode-desc");

    await booted.bridge.saveSettings();
    expect(hint.hidden).toBe(false);

    pick("open");
    expect(hint.hidden).toBe(true);
    expect(group.hasAttribute("aria-describedby")).toBe(false);
  });

  it("keeps the Members tab when leaving for Members › Pending is cancelled", async () => {
    const { booted, window, document } = await open("renderSettings", {
      as: { perm: "ADMINISTRATOR", owner: true },
      section: "settings",
    });
    const approval = document.querySelector<HTMLInputElement>(
      '#s-registration_mode input[value="approval"]',
    )!;
    approval.checked = true;
    approval.dispatchEvent(new window.Event("change", { bubbles: true }));
    window.confirm = () => false;

    document.querySelector<HTMLButtonElement>("#s-registration_mode-desc button")!.click();
    expect(booted.bridge.state.section).toBe("settings");
    expect(booted.bridge.state.membersTab).toBe("all");
  });

  it("drives the save bar from the actual difference, so reverting an edit clears it", async () => {
    const { booted, document } = await open("renderSettings");
    const motd = document.getElementById("s-motd") as HTMLInputElement;
    const save = document.getElementById("saveSettingsBtn") as HTMLButtonElement;
    const discard = document.getElementById("discardSettingsBtn") as HTMLButtonElement;
    const bar = document.getElementById("settingsSaveBar");
    expect(save.disabled).toBe(true);
    expect(bar?.classList.contains("dirty")).toBe(false);

    motd.value = "New MOTD";
    booted.bridge.markSettingsChanged();
    expect(save.disabled).toBe(false);
    expect(discard.disabled).toBe(false);
    expect(bar?.classList.contains("dirty")).toBe(true);
    expect(document.getElementById("settingsSaveState")?.textContent).toBe("Unsaved changes");
    expect(booted.bridge.state.settingsChanged).toBe(true);

    motd.value = LOADED_SETTINGS.motd;
    booted.bridge.markSettingsChanged();
    expect(save.disabled).toBe(true);
    expect(bar?.classList.contains("dirty")).toBe(false);
    expect(document.getElementById("settingsSaveState")?.textContent).toBe("All changes saved");
    expect(booted.bridge.state.settingsChanged).toBe(false);
  });

  it("discards an unsaved edit when the page is rendered again, showing server values and a clean save bar", async () => {
    const { booted, window, document } = await open("renderSettings");
    (document.getElementById("s-motd") as HTMLInputElement).value = "Draft MOTD";
    booted.bridge.markSettingsChanged();
    expect(booted.bridge.state.settingsChanged).toBe(true);

    await render(booted.bridge, window, booted.bridge.renderSettings);
    expect((document.getElementById("s-motd") as HTMLInputElement).value).toBe(
      LOADED_SETTINGS.motd,
    );
    expect((document.getElementById("saveSettingsBtn") as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById("discardSettingsBtn") as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(document.getElementById("settingsSaveBar")?.classList.contains("dirty")).toBe(false);
    expect(document.getElementById("settingsSaveState")?.textContent).toBe("All changes saved");
    expect(booted.bridge.state.settingsChanged).toBe(false);
  });

  it("clears the unsaved state when the operator leaves Settings, so the nav dot does not linger", async () => {
    const { booted, window, document } = await open("renderSettings", {
      as: { perm: "ADMINISTRATOR", owner: true },
      section: "settings",
    });
    (document.getElementById("s-motd") as HTMLInputElement).value = "Draft MOTD";
    booted.bridge.markSettingsChanged();
    expect(booted.bridge.state.settingsChanged).toBe(true);
    const asked: string[] = [];
    window.confirm = (message?: string) => {
      asked.push(String(message ?? ""));
      return true;
    };

    booted.bridge.navigateTo("backups");
    expect(asked).toEqual(["Discard your unsaved changes?"]);
    expect(booted.bridge.state.section).toBe("backups");
    expect(booted.bridge.state.settingsChanged).toBe(false);
  });
});

describe("Server/admin/static — Backups & restore", () => {
  let dom: JSDOM | undefined;

  afterEach(() => {
    dom?.window?.close();
    dom = undefined;
  });

  it("edits the backup schedule on Backups and saves only the backup keys that changed", async () => {
    const fetchCalls: FetchCall[] = [];
    const booted = await boot(fetchCalls, respondWith());
    dom = booted.dom;
    const { document } = dom.window;
    // The schedule is the owner's (a Manage Backups holder does not see it).
    booted.bridge.state.me = { permissions: booted.bridge.PERM.ADMINISTRATOR, is_owner: true };
    await render(booted.bridge, dom.window, booted.bridge.renderBackups);
    const schedule = document.getElementById("s-backup_schedule") as HTMLSelectElement;
    const save = document.getElementById("saveBackupPolicyBtn") as HTMLButtonElement;
    expect(schedule.value).toBe("off");
    expect(save.disabled).toBe(true);

    schedule.value = "weekly";
    booted.bridge.markBackupPolicyChanged();
    expect(save.disabled).toBe(false);
    await booted.bridge.saveBackupPolicy();

    const patch = fetchCalls.find((c) => c.method === "PATCH");
    expect(patch).toMatchObject({ path: "/settings", body: { backup_schedule: "weekly" } });
  });

  // WP 8.4c: a Manage Backups holder gets the page cut down to create, list
  // and download; the owner's view keeps everything.
  it("shows a Manage Backups holder only create, status and Download, and the owner everything", async () => {
    const respond = respondWith({
      "GET /backups": { json: [{ name: BACKUP, size: 1024, date: new Date().toISOString() }] },
      "GET /settings": { json: LOADED_SETTINGS },
    });
    const holderCalls: FetchCall[] = [];
    const holder = await boot(holderCalls, respond);
    dom = holder.dom;
    holder.bridge.state.me = { permissions: holder.bridge.PERM.MANAGE_BACKUPS, is_owner: false };
    const content = await render(holder.bridge, dom.window, holder.bridge.renderBackups);
    expect(content.querySelector('[data-action="createBackup"]')).not.toBeNull();
    expect(content.querySelector("#backupStatus")).not.toBeNull();
    expect(content.querySelector('[data-action="downloadBackup"]')).not.toBeNull();
    for (const action of [
      "downloadArchive",
      "openRestoreModal",
      "openDeleteBackupModal",
      "saveBackupPolicy",
    ]) {
      expect(content.querySelector(`[data-action="${action}"]`), action).toBeNull();
    }
    expect(content.querySelector("#s-backup_schedule")).toBeNull();
    expect(content.textContent).toContain("restoring and deleting backups stay with the owner");
    // The policy is the owner's: it is not even fetched for a holder.
    expect(holderCalls.some((c) => c.path === "/settings")).toBe(false);
    dom.window.close();

    const owner = await boot([], respond);
    dom = owner.dom;
    owner.bridge.state.me = { permissions: owner.bridge.PERM.ADMINISTRATOR, is_owner: true };
    const full = await render(owner.bridge, dom.window, owner.bridge.renderBackups);
    for (const action of [
      "createBackup",
      "downloadArchive",
      "downloadBackup",
      "openRestoreModal",
      "openDeleteBackupModal",
      "saveBackupPolicy",
    ]) {
      expect(full.querySelector(`[data-action="${action}"]`), action).not.toBeNull();
    }
    expect(full.querySelector("#s-backup_schedule")).not.toBeNull();
  });

  async function backupStatus(
    backups: unknown[],
    schedule: string,
    signal: Record<string, unknown>,
  ): Promise<{ title: string; sub: string }> {
    const booted = await boot(
      [],
      respondWith({
        "GET /backups": { json: backups },
        "GET /settings": { json: { ...LOADED_SETTINGS, backup_schedule: schedule } },
        "GET /attention": { json: { signals: [{ id: "backup", ...signal }] } },
      }),
    );
    dom = booted.dom;
    booted.bridge.state.me = { permissions: booted.bridge.PERM.ADMINISTRATOR, is_owner: true };
    const content = await render(booted.bridge, dom.window, booted.bridge.renderBackups);
    return {
      title: content.querySelector("#backupStatus .status-line-title")?.textContent ?? "",
      sub: content.querySelector("#backupStatus .status-line-sub")?.textContent ?? "",
    };
  }

  it("ignores a backup signal observed before the newest backup", async () => {
    const status = await backupStatus(
      [{ name: BACKUP, size: 1024, date: new Date().toISOString() }],
      "off",
      {
        status: "warning",
        detail: "no backup exists and scheduled backups are off",
        observed_at: new Date(Date.now() - 30_000).toISOString(),
      },
    );
    expect(status.title).toBe("Last backup just now (Healthy)");
    expect(status.sub).toBe("1 backup kept · Automatic backups are off");
  });

  it("still warns from a backup signal observed after the newest backup", async () => {
    const taken = new Date(Date.now() - 3 * 86_400_000);
    const status = await backupStatus(
      [{ name: BACKUP, size: 1024, date: taken.toISOString() }],
      "daily",
      {
        status: "critical",
        detail: "72h0m0s old",
        value: taken.toISOString(),
        threshold: "daily schedule: warn after 36h0m0s",
        observed_at: new Date().toISOString(),
      },
    );
    expect(status.title).toBe("Last backup 3 days ago (Critical)");
    expect(status.sub).toBe("1 backup kept · Automatic backups run daily · 72h0m0s old");
  });

  it("does not promise a first automatic backup once the scheduled run has failed", async () => {
    const status = await backupStatus([], "daily", {
      status: "warning",
      detail: "no successful backup yet",
      threshold: "daily schedule: warn after 36h0m0s",
      observed_at: new Date().toISOString(),
    });
    expect(status.title).toBe("No backups yet (Warning)");
    expect(status.sub).toBe("Automatic backups run daily · no successful backup yet");
  });

  it("re-renders the status line from the schedule just saved, dropping a signal evaluated under the old one", async () => {
    let schedule = "off";
    const booted = await boot([], (p, method) => {
      if (p === "/settings") {
        if (method === "PATCH") schedule = "daily";
        return { json: { ...LOADED_SETTINGS, backup_schedule: schedule } };
      }
      if (p === "/backups") return { json: [] };
      if (p === "/attention")
        return {
          json: {
            signals: [
              {
                id: "backup",
                status: "warning",
                detail: "no backup exists and scheduled backups are off",
                observed_at: new Date().toISOString(),
              },
            ],
          },
        };
      return respondWith()(p, method);
    });
    dom = booted.dom;
    const { document } = dom.window;
    booted.bridge.state.me = { permissions: booted.bridge.PERM.ADMINISTRATOR, is_owner: true };
    booted.bridge.state.section = "backups";
    await render(booted.bridge, dom.window, booted.bridge.renderBackups);
    const sub = () => document.querySelector("#backupStatus .status-line-sub")?.textContent;
    expect(sub()).toBe(
      "Automatic backups are off · no backup exists and scheduled backups are off",
    );

    (document.getElementById("s-backup_schedule") as HTMLSelectElement).value = "daily";
    booted.bridge.markBackupPolicyChanged();
    await booted.bridge.saveBackupPolicy();
    await expect.poll(sub).toBe("Automatic backups run daily");
    expect(document.querySelector("#backupStatus .status-line-title")?.textContent).toBe(
      "No backup yet; the first automatic one is still to come (Unknown)",
    );
  });

  it("restores only after the backup's name is typed, then waits for the restart", async () => {
    const fetchCalls: FetchCall[] = [];
    const booted = await boot(fetchCalls, respondWith());
    dom = booted.dom;
    const { document } = dom.window;
    booted.bridge.openRestoreModal(BACKUP, "2026-09-26T05:53:35Z");
    const input = document.getElementById("restoreConfirm") as HTMLInputElement;
    const button = document.getElementById("restoreConfirmBtn") as HTMLButtonElement;
    expect(button.disabled).toBe(true);

    input.value = "chatserver";
    booted.bridge.checkRestoreConfirm(BACKUP);
    expect(button.disabled).toBe(true);
    await booted.bridge.confirmRestore(BACKUP);
    expect(fetchCalls.some((c) => c.path.endsWith("/restore"))).toBe(false);

    input.value = BACKUP;
    booted.bridge.checkRestoreConfirm(BACKUP);
    expect(button.disabled).toBe(false);
    await booted.bridge.confirmRestore(BACKUP);
    expect(fetchCalls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual([
      `/backups/${BACKUP}/restore`,
    ]);
    expect(document.getElementById("restartWait")?.textContent).toContain("Waiting for the server");

    // CLI-02: once the restore is sent the dialog cannot be dismissed, by
    // Escape, the scrim or a close call, until the server is back.
    const modal = document.getElementById("modal") as HTMLElement;
    booted.bridge.closeModal();
    document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape" }));
    modal.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    expect(modal.classList.contains("visible")).toBe(true);
  });

  // A single backup can be large, so like the full archive it is never
  // fetched into a Blob: the panel asks for that file's single-use link with
  // its Bearer auth and opens the link as a plain navigation.
  it("downloads one backup through its single-use link, never a Blob", async () => {
    const fetchCalls: FetchCall[] = [];
    const booted = await boot(
      fetchCalls,
      respondWith({
        [`POST /backups/${BACKUP}/link`]: {
          json: { path: `/admin/api/backups/${BACKUP}/download?token=TOK-B` },
        },
      }),
    );
    dom = booted.dom;
    const { window } = dom;
    booted.bridge.state.me = { permissions: booted.bridge.PERM.ADMINISTRATOR, is_owner: true };
    booted.bridge.state.token = "SESSION";
    booted.bridge.state.section = "backups";
    const content = await render(booted.bridge, window, booted.bridge.renderBackups);
    const clicked: string[] = [];
    window.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      clicked.push(this.href);
    };

    const button = content.querySelector<HTMLButtonElement>('[data-action="downloadBackup"]');
    expect(button?.getAttribute("aria-label")).toBe(`Download ${BACKUP}`);
    fetchCalls.length = 0;
    button!.click();
    await expect
      .poll(() => clicked)
      .toEqual([`http://localhost:8080/admin/api/backups/${BACKUP}/download?token=TOK-B`]);
    expect(fetchCalls.map((c) => `${c.method} ${c.path}`)).toContain(
      `POST /backups/${BACKUP}/link`,
    );
    expect(fetchCalls.some((c) => c.path.includes("/download"))).toBe(false);
  });

  it("lets a failed restore close again", async () => {
    const booted = await boot(
      [],
      respondWith({
        [`POST /backups/${BACKUP}/restore`]: { status: 409, json: { message: "busy" } },
      }),
    );
    dom = booted.dom;
    const { document } = dom.window;
    booted.bridge.openRestoreModal(BACKUP, "2026-09-26T05:53:35Z");
    (document.getElementById("restoreConfirm") as HTMLInputElement).value = BACKUP;
    booted.bridge.checkRestoreConfirm(BACKUP);
    await booted.bridge.confirmRestore(BACKUP);
    expect(document.getElementById("restoreErr")?.textContent).toContain("busy");
    booted.bridge.closeModal();
    expect(document.getElementById("modal")?.classList.contains("visible")).toBe(false);
  });
});

describe("Server/admin/static — Apply update dialog", () => {
  let dom: JSDOM | undefined;
  const UPDATE = {
    current: "1.0.0",
    latest: "v1.1.0",
    update_available: true,
    can_apply: true,
    release_url: "https://github.com/J3vb/OwnCord/releases/tag/v1.1.0",
  };

  afterEach(() => {
    dom?.window?.close();
    dom = undefined;
  });

  async function openDialog(
    fetchCalls: FetchCall[],
    overrides: Record<string, { status?: number; json?: unknown }> = {},
  ): Promise<{ bridge: Bridge; document: Document }> {
    const booted = await boot(
      fetchCalls,
      respondWith({ "GET /updates": { json: UPDATE }, ...overrides }),
    );
    dom = booted.dom;
    await booted.bridge.renderUpdates();
    await booted.bridge.applyUpdate();
    fetchCalls.length = 0;
    return { bridge: booted.bridge, document: dom.window.document };
  }

  it("warns that migrations are forward-only, links the release notes and offers a backup first", async () => {
    const { document } = await openDialog([]);
    const modal = document.getElementById("modalInner");
    expect(modal?.textContent).toContain("Database migrations only run forward");
    const link = modal?.querySelector("a.text-link");
    expect(link?.getAttribute("href")).toBe(UPDATE.release_url);
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect((document.getElementById("updateBackupFirst") as HTMLInputElement).checked).toBe(true);
    expect(document.getElementById("updateLastBackup")?.textContent).toContain(BACKUP);
  });

  it("says the update did not apply when the server comes back on the old version", async () => {
    const { bridge, document } = await openDialog([]);
    const win = dom!.window;
    // Skip the 2 s polls and the 20 s wait: every poll finds the server up, long after the start.
    const realSetTimeout = win.setTimeout.bind(win);
    win.setTimeout = ((fn: () => void) => realSetTimeout(fn, 0)) as typeof win.setTimeout;
    let clock = 0;
    win.Date.now = () => (clock += 25_000);
    (document.getElementById("updateBackupFirst") as HTMLInputElement).checked = false;
    await bridge.confirmApplyUpdate();
    await vi.waitFor(() =>
      expect(document.getElementById("restartWait")?.textContent).toContain(
        "The update did not apply and the server is still on v1.0.0",
      ),
    );
    expect(document.getElementById("restartWait")?.textContent).toContain("Audit log");
    expect(document.querySelector('#restartWait [data-action="reloadPage"]')).not.toBeNull();
  });

  it("takes the backup before applying the update", async () => {
    const fetchCalls: FetchCall[] = [];
    const { bridge, document } = await openDialog(fetchCalls);
    await bridge.confirmApplyUpdate();
    expect(fetchCalls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual([
      "/backup",
      "/updates/apply",
    ]);
    expect(document.getElementById("restartWait")).not.toBeNull();
  });

  it("does not update when the pre-update backup fails", async () => {
    const fetchCalls: FetchCall[] = [];
    const { bridge, document } = await openDialog(fetchCalls, {
      "POST /backup": { status: 500, json: { message: "disk full" } },
    });
    await bridge.confirmApplyUpdate();
    expect(fetchCalls.some((c) => c.path === "/updates/apply")).toBe(false);
    expect(document.getElementById("updateErr")?.textContent).toContain("nothing was updated");
    expect((document.getElementById("updateConfirmBtn") as HTMLButtonElement).disabled).toBe(false);
  });

  it("does not update when the dialog is closed while the backup runs", async () => {
    const fetchCalls: FetchCall[] = [];
    const { bridge, document } = await openDialog(fetchCalls);
    const pending = bridge.confirmApplyUpdate();
    bridge.closeModal();
    await pending;
    expect(fetchCalls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual(["/backup"]);
    expect(bridge.state.updateApplying).toBe(false);
    expect(document.getElementById("restartWait")).toBeNull();
  });

  it("skips the backup only when the operator unticks it", async () => {
    const fetchCalls: FetchCall[] = [];
    const { bridge, document } = await openDialog(fetchCalls);
    (document.getElementById("updateBackupFirst") as HTMLInputElement).checked = false;
    bridge.syncUpdateConfirm();
    expect(document.getElementById("updateConfirmBtn")?.textContent).toBe(
      "Update without a backup",
    );
    await bridge.confirmApplyUpdate();
    expect(fetchCalls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual([
      "/updates/apply",
    ]);
  });

  it("cannot be closed once the update is sent, and its close buttons are disabled", async () => {
    const fetchCalls: FetchCall[] = [];
    let release: (() => void) | undefined;
    const { bridge, document } = await openDialog(fetchCalls);
    (document.getElementById("updateBackupFirst") as HTMLInputElement).checked = false;
    bridge.syncUpdateConfirm();
    const closers = [
      ...document.querySelectorAll<HTMLButtonElement>('#modalInner [data-action="closeModal"]'),
    ];
    expect(closers.length).toBeGreaterThan(0);
    // Hold the apply in flight to look at the dialog mid-request.
    const win = dom!.window as unknown as { fetch: typeof fetch };
    const realFetch = win.fetch;
    win.fetch = (input, init) =>
      String(input).endsWith("/updates/apply")
        ? new Promise<void>((resolve) => (release = resolve)).then(() => realFetch(input, init))
        : realFetch(input, init);
    const pending = bridge.confirmApplyUpdate();
    await new Promise((resolve) => dom!.window.setTimeout(resolve, 0));
    const modal = document.getElementById("modal") as HTMLElement;
    bridge.closeModal();
    document.dispatchEvent(new dom!.window.KeyboardEvent("keydown", { key: "Escape" }));
    expect(modal.classList.contains("visible")).toBe(true);
    expect(closers.every((b) => b.disabled)).toBe(true);
    expect(document.getElementById("modalInner")?.getAttribute("aria-busy")).toBe("true");

    release?.();
    await pending;
    expect(document.getElementById("restartWait")).not.toBeNull();
    bridge.closeModal();
    expect(modal.classList.contains("visible")).toBe(true);
  });

  it("lets a failed update close again", async () => {
    const { bridge, document } = await openDialog([], {
      "POST /updates/apply": { status: 502, json: { message: "download failed" } },
    });
    (document.getElementById("updateBackupFirst") as HTMLInputElement).checked = false;
    bridge.syncUpdateConfirm();
    await bridge.confirmApplyUpdate();
    expect(document.getElementById("updateErr")?.textContent).toContain("download failed");
    bridge.closeModal();
    expect(document.getElementById("modal")?.classList.contains("visible")).toBe(false);
  });

  it("links only an https release page", async () => {
    const { document } = await openDialog([], {
      "GET /updates": { json: { ...UPDATE, release_url: "javascript:alert(1)" } },
    });
    expect(document.getElementById("modalInner")?.querySelector("a")).toBeNull();
  });
});

describe("Server/admin/static — Plugins empty state (A6)", () => {
  let dom: JSDOM | undefined;
  afterEach(() => dom?.window.close());

  async function renderEmptyPlugins(runtime: string): Promise<Document> {
    const booted = await boot([], (p) =>
      p === "/api/v1/admin/plugins/"
        ? { json: [], headers: { "X-Plugin-Runtime": runtime } }
        : { json: {} },
    );
    dom = booted.dom;
    const doc = booted.dom.window.document;
    doc.body.innerHTML = await booted.bridge.renderPlugins();
    return doc;
  }

  it("explains what a plugin is and offers the install when the runtime is on", async () => {
    const doc = await renderEmptyPlugins("enabled");
    expect(doc.querySelector(".empty-state h3")?.textContent).toBe("No plugins installed yet");
    expect(doc.querySelector(".empty-state p")?.textContent).toMatch(/^A plugin is /);
    expect(doc.querySelector(".empty-state #pluginFile")).not.toBeNull();
    expect(doc.querySelector(".empty-state #pluginInstallBtn")).not.toBeNull();
    expect(doc.querySelectorAll("#pluginFile")).toHaveLength(1);
    expect(doc.querySelector(".tbl")).toBeNull();
    expect(doc.querySelector(".empty-line")).toBeNull();
  });

  it("keeps one line and no install when the runtime is off", async () => {
    const doc = await renderEmptyPlugins("disabled");
    expect(doc.querySelector(".empty-line")?.textContent).toBe("No plugins installed.");
    expect(doc.querySelector(".empty-state")).toBeNull();
    expect(doc.querySelector("#pluginFile")).toBeNull();
    expect(doc.querySelector(".tbl")).toBeNull();
  });
});

// The owner's upload file-type policy: config.yaml's lists show until the
// owner saves their own, and only the owner can edit them.
describe("Server/admin/static — upload file types", () => {
  let dom: JSDOM | undefined;

  afterEach(() => {
    dom?.window?.close();
    dom = undefined;
  });

  const field = (document: Document, key: string) =>
    document.getElementById(`s-${key}`) as HTMLInputElement;

  it("shows config.yaml's lists and saves only the list the owner changed, normalized", async () => {
    const calls: FetchCall[] = [];
    const { booted, window, document } = await open("renderSettings", {
      calls,
      as: { perm: "ADMINISTRATOR", owner: true },
    });

    const blocked = field(document, "upload_blocked_extensions");
    const allowed = field(document, "upload_allowed_extensions");
    expect(blocked.value).toBe("bat, ps1");
    expect(allowed.value).toBe("");
    expect(blocked.disabled).toBe(false);
    const save = document.getElementById("saveSettingsBtn") as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    // The same list, spelled differently, is not a change.
    blocked.value = ".BAT ps1";
    blocked.dispatchEvent(new window.Event("input", { bubbles: true }));
    expect(save.disabled).toBe(true);

    allowed.value = ".PNG, jpg jpg";
    allowed.dispatchEvent(new window.Event("input", { bubbles: true }));
    expect(save.disabled).toBe(false);
    expect(await savedSettingsPatch(booted, calls)).toEqual({
      upload_allowed_extensions: "png,jpg",
    });
  });

  it("shows a list the owner saved instead of config.yaml's", async () => {
    dom = (await renderStored({ upload_blocked_extensions: "" }, "ADMINISTRATOR", true)).dom;
    expect(field(dom.window.document, "upload_blocked_extensions").value).toBe("");
  });

  it("keeps config.yaml's lists as the baseline after a save, so a later save sends only its own edit", async () => {
    const calls: FetchCall[] = [];
    const booted = await boot(
      calls,
      respondWith({
        "PATCH /settings": { json: { ...LOADED_SETTINGS, server_name: "Renamed" } },
      }),
    );
    dom = booted.dom;
    const { document } = dom.window;
    booted.bridge.state.me = { permissions: booted.bridge.PERM.ADMINISTRATOR, is_owner: false };
    await render(booted.bridge, dom.window, booted.bridge.renderSettings);
    const input = (key: string, value: string) => {
      field(document, key).value = value;
      field(document, key).dispatchEvent(new dom!.window.Event("input", { bubbles: true }));
    };

    input("server_name", "Renamed");
    await booted.bridge.saveSettings();
    input("motd", "New MOTD");
    expect(await savedSettingsPatch(booted, calls)).toEqual({
      motd: "New MOTD",
    });
  });

  it("is read-only for anyone but the owner", async () => {
    const { document, content } = await open("renderSettings", {
      as: { perm: "ADMINISTRATOR", owner: false },
    });
    for (const key of ["upload_blocked_extensions", "upload_allowed_extensions"]) {
      expect(field(document, key).disabled).toBe(true);
    }
    expect(content.textContent).toContain("Only the server owner can change the file types");
  });
});

// WP 8.4b: the owner-only switch for whether Move Members holders can move the owner.
describe("Server/admin/static — voice_owner_movable switch", () => {
  let dom: JSDOM | undefined;

  afterEach(() => {
    dom?.window?.close();
    dom = undefined;
  });

  const toggle = (document: Document) =>
    document.getElementById("s-voice_owner_movable") as HTMLButtonElement | null;

  it("is on when the setting is unset, and saves only the flip, as a string", async () => {
    const calls: FetchCall[] = [];
    const { booted, document } = await open("renderSettings", {
      calls,
      as: { perm: "ADMINISTRATOR", owner: true },
    });

    const sw = toggle(document)!;
    expect(sw.getAttribute("role")).toBe("switch");
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(document.getElementById("s-voice_owner_movable-name")?.textContent).toBe(
      "Members with Move Members can move the owner",
    );
    const save = document.getElementById("saveSettingsBtn") as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    sw.click();
    expect(save.disabled).toBe(false);
    expect(await savedSettingsPatch(booted, calls)).toEqual({
      voice_owner_movable: "false",
    });
  });

  it("shows a stored false as off", async () => {
    dom = (await renderStored({ voice_owner_movable: "false" }, "ADMINISTRATOR", true)).dom;
    expect(toggle(dom.window.document)!.getAttribute("aria-checked")).toBe("false");
  });

  it("is not shown to anyone but the owner", async () => {
    const { window } = await open("renderSettings", {
      as: { perm: "ADMINISTRATOR", owner: false },
    });
    expect(toggle(window.document)).toBeNull();
  });
});

// The per-server switches that are on unless saved off: game activity and
// downstream video repair. Manage Server's, not the owner's.
for (const { key, name } of [
  { key: "game_activity_enabled", name: "Show what members are playing and listening to" },
  { key: "voice_video_fec_enabled", name: "Repair lost video packets" },
]) {
  describe(`Server/admin/static — ${key} switch`, () => {
    let dom: JSDOM | undefined;

    afterEach(() => {
      dom?.window?.close();
      dom = undefined;
    });

    const toggle = (document: Document) =>
      document.getElementById(`s-${key}`) as HTMLButtonElement | null;

    it("is on when the setting is unset, shown to a non-owner, and saves only the flip", async () => {
      const calls: FetchCall[] = [];
      const { booted, document } = await open("renderSettings", {
        calls,
        as: { perm: "MANAGE_SERVER", owner: false },
      });

      const sw = toggle(document)!;
      expect(sw.getAttribute("role")).toBe("switch");
      expect(sw.getAttribute("aria-checked")).toBe("true");
      expect(document.getElementById(`s-${key}-name`)?.textContent).toBe(name);
      const save = document.getElementById("saveSettingsBtn") as HTMLButtonElement;
      expect(save.disabled).toBe(true);

      sw.click();
      expect(save.disabled).toBe(false);
      expect(await savedSettingsPatch(booted, calls)).toEqual({ [key]: "false" });
    });

    it("shows a stored false as off", async () => {
      dom = (await renderStored({ [key]: "false" }, "MANAGE_SERVER", false)).dom;
      expect(toggle(dom.window.document)!.getAttribute("aria-checked")).toBe("false");
    });
  });
}

// The server default notification level: Manage Server's, two levels plus "No default".
describe("Server/admin/static — default notification level", () => {
  let dom: JSDOM | undefined;

  afterEach(() => {
    dom?.window?.close();
    dom = undefined;
  });

  const select = (document: Document) =>
    document.getElementById("s-default_notification_level") as HTMLSelectElement | null;

  it("offers No default, All messages and Only @mentions, with none chosen when unset", async () => {
    const { document } = await open("renderSettings", {
      as: { perm: "MANAGE_SERVER", owner: false },
    });
    const sel = select(document)!;
    expect([...sel.options].map((o) => [o.value, o.textContent])).toEqual([
      ["", "No default"],
      ["all", "All messages"],
      ["mentions", "Only @mentions"],
    ]);
    expect(sel.value).toBe("");
    expect(sel.getAttribute("aria-describedby")).toBe("s-default_notification_level-desc");
    expect((document.getElementById("saveSettingsBtn") as HTMLButtonElement).disabled).toBe(true);
  });

  it("saves only the change, and clears with No default", async () => {
    const calls: FetchCall[] = [];
    const { booted, document } = await open("renderSettings", {
      calls,
      as: { perm: "MANAGE_SERVER", owner: false },
    });
    const sel = select(document)!;
    sel.value = "mentions";
    sel.dispatchEvent(new booted.dom.window.Event("change", { bubbles: true }));
    expect((document.getElementById("saveSettingsBtn") as HTMLButtonElement).disabled).toBe(false);
    expect(await savedSettingsPatch(booted, calls)).toEqual({
      default_notification_level: "mentions",
    });
  });

  it("shows a stored level, and sends the clear when it is set back to none", async () => {
    const calls: FetchCall[] = [];
    const { booted, document } = await open("renderSettings", {
      calls,
      as: { perm: "MANAGE_SERVER", owner: false },
      overrides: {
        "GET /settings": { json: { ...LOADED_SETTINGS, default_notification_level: "all" } },
      },
    });
    const sel = select(document)!;
    expect(sel.value).toBe("all");
    sel.value = "";
    sel.dispatchEvent(new booted.dom.window.Event("change", { bubbles: true }));
    expect(await savedSettingsPatch(booted, calls)).toEqual({ default_notification_level: "" });
  });
});

describe("Server/admin/static — Updates page when apply is blocked", () => {
  let dom: JSDOM | undefined;
  const BLOCKED = {
    current: "1.0.0",
    latest: "v1.1.0",
    update_available: true,
    can_apply: false,
  };

  afterEach(() => {
    dom?.window?.close();
    dom = undefined;
  });

  async function renderBlocked(applyBlocked?: string): Promise<Document> {
    const booted = await boot(
      [],
      respondWith({ "GET /updates": { json: { ...BLOCKED, apply_blocked: applyBlocked } } }),
    );
    dom = booted.dom;
    const html = await booted.bridge.renderUpdates();
    const doc = new dom.window.DOMParser().parseFromString(html, "text/html");
    return doc;
  }

  it("explains a read-only install folder and offers no Update now button", async () => {
    const doc = await renderBlocked("install_read_only");
    expect(doc.querySelector(".card-note")?.textContent).toContain(
      "cannot replace its own program file",
    );
    expect(doc.querySelector('[data-action="applyUpdate"]')).toBeNull();
    expect(doc.querySelector('[data-action="renderContent"]')?.textContent).toContain(
      "Check again",
    );
  });

  it("keeps the container note for container deployments", async () => {
    const doc = await renderBlocked("container");
    expect(doc.querySelector(".card-note")?.textContent).toContain("container deployments");
    expect(doc.querySelector('[data-action="applyUpdate"]')).toBeNull();
  });

  it("keeps the container note when an older server sends no apply_blocked", async () => {
    const doc = await renderBlocked(undefined);
    expect(doc.querySelector(".card-note")?.textContent).toContain("container deployments");
  });

  // A source build is told so, not offered the release: the server refuses
  // the apply too (409 DEVELOPMENT_BUILD).
  it("says a development build is not updated and offers no Update now button", async () => {
    const doc = await renderBlocked("development_build");
    expect(doc.querySelector(".status-line-title")?.textContent).toBe("Development build");
    expect(doc.querySelector(".status-line-sub")?.textContent).toBe(
      "Running v1.0.0. Updates are not applied automatically. The latest release is v1.1.0.",
    );
    expect(doc.querySelector(".card-note")?.textContent).toContain("built from source");
    expect(doc.querySelector('[data-action="applyUpdate"]')).toBeNull();
  });
});
