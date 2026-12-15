// CONTRACT TEST. The artifact under test is owned by Server/admin; the runner
// lives here because placement follows capability, not ownership — the Go
// module carries no JavaScript engine, so nothing under Server/ can execute
// this SPA. See docs/contributing.md#testing for the membership rule.
//
// The Settings page's "New members and raids" card: the lockdown switch (its
// own endpoint, applied at once) and the join alarm, new-member wait and
// mention budget settings on the save bar, checked against the server's ranges.
import { describe, it, expect } from "vitest";
import {
  adminHtmlWithBridge,
  bootAdminPanel,
  mountSettings,
  settingsSchemaReply,
  type FetchCall,
  type PanelReply as Reply,
} from "../helpers/adminPanelFetch";

const BRIDGE = `<script>
window.__test = {
  renderSettings: renderSettings,
  saveSettings: saveSettings,
  startLockdown: startLockdown,
  stopLockdown: stopLockdown,
};
</script>`;
const ADMIN_HTML = adminHtmlWithBridge(BRIDGE);

interface Bridge {
  renderSettings: () => Promise<string>;
  saveSettings: () => Promise<void>;
  startLockdown: () => Promise<void>;
  stopLockdown: () => Promise<void>;
}

const LOCKDOWN = "/api/v1/server/lockdown";

function responder(opts: {
  settings?: Record<string, string>;
  lockdown?: unknown;
  schema?: Reply;
}) {
  let lockdown: unknown = opts.lockdown ?? { active: false };
  return (path: string, method: string): Reply => {
    if (path === "/settings/schema" && opts.schema) return opts.schema;
    if (path === "/settings" && method === "GET") {
      return { json: { server_name: "T", registration_mode: "open", ...opts.settings } };
    }
    if (path === "/settings" && method === "PATCH") return { json: {} };
    if (path === LOCKDOWN && method === "PUT") {
      lockdown = { active: true, reason: "Raid" };
      return { json: lockdown };
    }
    if (path === LOCKDOWN && method === "DELETE") {
      lockdown = { active: false };
      return { json: lockdown };
    }
    if (path === LOCKDOWN) return { json: lockdown };
    return { json: {} };
  };
}

async function boot(calls: FetchCall[], respond: ReturnType<typeof responder>) {
  const b = await bootAdminPanel<Bridge>(ADMIN_HTML, calls, respond);
  await mountSettings(b.bridge, b.doc);
  return b;
}

function input(doc: Document, id: string): HTMLInputElement {
  return doc.getElementById(id) as HTMLInputElement;
}

async function save(b: { bridge: Bridge; doc: Document }): Promise<void> {
  (b.doc.getElementById("saveSettingsBtn") as HTMLButtonElement).disabled = false;
  await b.bridge.saveSettings();
}

const patches = (calls: FetchCall[]) =>
  calls.filter((c) => c.path === "/settings" && c.method === "PATCH");

describe("Server/admin/static — New members and raids card", () => {
  it("shows the lockdown state the server reports", async () => {
    const calls: FetchCall[] = [];
    const b = await boot(
      calls,
      responder({ lockdown: { active: true, reason: "Raid in progress" } }),
    );
    const state = b.doc.getElementById("lockdownState")?.textContent ?? "";
    expect(state).toContain("On until turned off");
    expect(state).toContain("Raid in progress");
    expect(b.doc.getElementById("lockdownOffBtn")?.hidden).toBe(false);
  });

  it("turns lockdown on with the chosen length and reason, then off", async () => {
    const calls: FetchCall[] = [];
    const b = await boot(calls, responder({}));
    expect(b.doc.getElementById("lockdownOffBtn")?.hidden).toBe(true);
    (b.doc.getElementById("lockdownMinutes") as HTMLSelectElement).value = "360";
    input(b.doc, "lockdownReason").value = "  Raid  ";
    await b.bridge.startLockdown();
    expect(calls.find((c) => c.path === LOCKDOWN && c.method === "PUT")?.body).toEqual({
      minutes: 360,
      reason: "Raid",
    });
    expect(b.doc.getElementById("lockdownOffBtn")?.hidden).toBe(false);

    await b.bridge.stopLockdown();
    expect(calls.some((c) => c.path === LOCKDOWN && c.method === "DELETE")).toBe(true);
    expect(b.doc.getElementById("lockdownState")?.textContent).toContain("Off.");
  });

  it("sends no reason when none is typed, and 0 for until turned off", async () => {
    const calls: FetchCall[] = [];
    const b = await boot(calls, responder({}));
    (b.doc.getElementById("lockdownMinutes") as HTMLSelectElement).value = "0";
    await b.bridge.startLockdown();
    expect(calls.find((c) => c.path === LOCKDOWN && c.method === "PUT")?.body).toEqual({
      minutes: 0,
    });
  });

  it("shows the defaults and saves nothing while nothing changed", async () => {
    const calls: FetchCall[] = [];
    const b = await boot(calls, responder({}));
    expect(input(b.doc, "s-join_alarm_count").value).toBe("10");
    expect(input(b.doc, "s-mention_spam_limit").value).toBe("30");
    expect(input(b.doc, "s-new_member_wait_minutes").placeholder).toBe("Automatic");
    expect(b.doc.getElementById("s-join_alarm_auto_lockdown")?.getAttribute("aria-checked")).toBe(
      "false",
    );
    await save(b);
    expect(patches(calls)).toEqual([]);
  });

  it("saves values inside the server's ranges, blank wait as automatic", async () => {
    const calls: FetchCall[] = [];
    const b = await boot(calls, responder({ settings: { new_member_wait_minutes: "15" } }));
    input(b.doc, "s-join_alarm_count").value = "0";
    input(b.doc, "s-join_alarm_minutes").value = "60";
    input(b.doc, "s-new_member_wait_minutes").value = "";
    input(b.doc, "s-mention_spam_limit").value = "1000";
    b.doc.getElementById("s-join_alarm_auto_lockdown")?.classList.add("on");
    await save(b);
    expect(patches(calls)[0]?.body).toEqual({
      join_alarm_count: "0",
      join_alarm_minutes: "60",
      join_alarm_auto_lockdown: "true",
      new_member_wait_minutes: "",
      mention_spam_limit: "1000",
    });
  });

  it.each(["s-join_alarm_count", "s-join_alarm_minutes", "s-mention_spam_limit"])(
    "refuses a cleared %s with a message instead of saving the default",
    async (id) => {
      const calls: FetchCall[] = [];
      const b = await boot(calls, responder({ settings: { join_alarm_count: "25" } }));
      input(b.doc, id).value = "";
      await save(b);
      expect(patches(calls)).toEqual([]);
      const msg = b.doc.getElementById("raidSettingsError");
      expect(msg?.hidden).toBe(false);
      expect(msg?.textContent).toMatch(/: use /);
      expect(input(b.doc, id).getAttribute("aria-invalid")).toBe("true");
    },
  );

  it.each([
    ["s-join_alarm_count", "1"],
    ["s-join_alarm_count", "1001"],
    ["s-join_alarm_minutes", "61"],
    ["s-new_member_wait_minutes", "1441"],
    ["s-mention_spam_limit", "5000"],
  ])("refuses %s = %s before it reaches the server", async (id, value) => {
    const calls: FetchCall[] = [];
    const b = await boot(calls, responder({}));
    input(b.doc, id).value = value;
    await save(b);
    expect(patches(calls)).toEqual([]);
    expect(input(b.doc, id).getAttribute("aria-invalid")).toBe("true");
  });

  it("takes its defaults and ranges from the server's schema, not a copy of them", async () => {
    const schema = settingsSchemaReply();
    for (const row of schema.settings) {
      if (row.key === "join_alarm_count") Object.assign(row, { default: "12", max: 500 });
    }
    const calls: FetchCall[] = [];
    const b = await boot(calls, responder({ schema: { json: schema } }));
    expect(input(b.doc, "s-join_alarm_count").value).toBe("12");
    expect(input(b.doc, "s-join_alarm_count").max).toBe("500");
    expect(b.doc.getElementById("s-join_alarm_count-desc")?.textContent).toContain(
      "otherwise 2 to 500",
    );
    input(b.doc, "s-join_alarm_count").value = "600";
    await save(b);
    expect(patches(calls)).toEqual([]);
    expect(b.doc.getElementById("raidSettingsError")?.textContent).toBe(
      "New accounts that raise the alarm: use 0 (off) or 2 to 500.",
    );
  });

  it.each([
    ["fails", { status: 500, json: { message: "boom" } }],
    ["describes too little", { json: { settings: [] } }],
  ])("shows an error and offers nothing to save when the schema %s", async (_name, reply) => {
    const calls: FetchCall[] = [];
    const b = await bootAdminPanel<Bridge>(ADMIN_HTML, calls, responder({ schema: reply }));
    await mountSettings(b.bridge, b.doc);
    expect(b.doc.getElementById("settingsSchemaError")?.textContent).toContain(
      "nothing can be saved here until they load",
    );
    expect(b.doc.getElementById("s-join_alarm_count")).toBeNull();
    expect(b.doc.getElementById("saveSettingsBtn")).toBeNull();
    await b.bridge.saveSettings();
    expect(patches(calls)).toEqual([]);
  });
});
