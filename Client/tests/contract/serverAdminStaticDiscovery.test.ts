// CONTRACT TEST. The artifact under test is owned by Server/admin; the runner
// lives here because placement follows capability, not ownership — the Go
// module carries no JavaScript engine, so nothing under Server/ can execute
// this SPA. See docs/contributing.md#testing for the membership rule.
//
// The Settings page's "Discovery" card: the five listing settings on the save
// bar, the preview, and the Apply link that hands the saved address and code to
// the public list's form.
import { describe, it, expect } from "vitest";
import {
  adminHtmlWithBridge,
  bootAdminPanel,
  mountSettings,
  type FetchCall,
  type PanelReply as Reply,
} from "../helpers/adminPanelFetch";

const BRIDGE = `<script>
window.__test = { state: state, renderSettings: renderSettings, saveSettings: saveSettings };
</script>`;
const ADMIN_HTML = adminHtmlWithBridge(BRIDGE);

interface Bridge {
  state: { me: unknown };
  renderSettings: () => Promise<string>;
  saveSettings: () => Promise<void>;
}

const LISTED = {
  discovery_enabled: "true",
  discovery_description: "Board games on Fridays",
  discovery_tags: "gaming,friends",
  discovery_languages: "en,nl",
  discovery_region: "EU",
  discovery_apply_token: "code-1",
};

interface Setup {
  settings?: Record<string, string>;
  config?: Record<string, unknown>;
  owner?: boolean;
  /** What the server answers a save with. */
  patched?: Record<string, string>;
}

async function boot(calls: FetchCall[], setup: Setup = {}) {
  const respond = (path: string, method: string): Reply => {
    if (path === "/settings" && method === "PATCH") return { json: setup.patched ?? {} };
    if (path === "/settings") {
      return { json: { server_name: "Club", registration_mode: "open", ...setup.settings } };
    }
    if (path === "/config") {
      return { json: setup.config ?? { tls_domain: "chat.example.org", server_port: 8443 } };
    }
    return { json: {} };
  };
  const b = await bootAdminPanel<Bridge>(ADMIN_HTML, calls, respond);
  b.bridge.state.me = { permissions: 0x40000000, is_owner: setup.owner ?? true };
  await mountSettings(b.bridge, b.doc);
  const byId = <T extends HTMLElement>(id: string) => b.doc.getElementById(id) as T;
  const fire = (el: Element, type: "input" | "change") =>
    el.dispatchEvent(new b.dom.window.Event(type, { bubbles: true }));
  return {
    ...b,
    byId,
    type(id: string, value: string) {
      const el = byId<HTMLInputElement>(id);
      el.value = value;
      fire(el, el.tagName === "SELECT" ? "change" : "input");
    },
    tick(tag: string) {
      const box = tagBox(b.doc, tag);
      box.checked = !box.checked;
      fire(box, "change");
    },
    applyLink: () => b.doc.querySelector<HTMLAnchorElement>("#discoveryApply a"),
    why: () => b.doc.getElementById("discoveryApplyWhy")?.textContent ?? "",
  };
}

function tagBox(doc: Document, tag: string): HTMLInputElement {
  return doc.querySelector(`input[name="discovery_tag"][value="${tag}"]`) as HTMLInputElement;
}

const patches = (calls: FetchCall[]) =>
  calls.filter((c) => c.path === "/settings" && c.method === "PATCH").map((c) => c.body);

describe("Server/admin/static — Discovery card", () => {
  it("is off and unchanged on a server that never used it", async () => {
    const b = await boot([]);
    expect(b.byId("s-discovery_enabled").getAttribute("aria-checked")).toBe("false");
    expect(b.byId<HTMLButtonElement>("saveSettingsBtn").disabled).toBe(true);
    expect(b.applyLink()).toBeNull();
    expect(b.why()).toBe("Turn on Discovery and save first.");
  });

  it("saves only the listing fields that changed, lists in the server's order", async () => {
    const calls: FetchCall[] = [];
    const b = await boot(calls);
    b.byId("s-discovery_enabled").click();
    b.type("s-discovery_description", "  Board games\non Fridays ");
    b.tick("friends");
    b.tick("gaming");
    b.type("discoveryLang0", "nl");
    b.type("discoveryLang1", "nl");
    b.type("discoveryLang2", "en");
    b.type("s-discovery_region", "EU");
    await b.bridge.saveSettings();
    expect(patches(calls)).toEqual([
      {
        discovery_enabled: "true",
        discovery_description: "Board games on Fridays",
        discovery_tags: "gaming,friends",
        discovery_languages: "nl,en",
        discovery_region: "EU",
      },
    ]);
  });

  it("offers the filled-in form once the switch is saved, and not before", async () => {
    const b = await boot([], { patched: { server_name: "Club", ...LISTED } });
    b.byId("s-discovery_enabled").click();
    b.type("s-discovery_description", LISTED.discovery_description);
    expect(b.applyLink()).toBeNull();
    expect(b.why()).toBe("Save your changes first.");
    await b.bridge.saveSettings();

    const link = b.applyLink();
    const url = new URL(link?.href ?? "");
    expect(url.origin + url.pathname).toBe("https://github.com/J3vb/OwnCord-Directory/issues/new");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      template: "apply.yml",
      host: "chat.example.org:8443",
      token: "code-1",
    });
    expect(link?.rel).toBe("noopener noreferrer");
  });

  it("withdraws the link while an edit is unsaved", async () => {
    const b = await boot([], { settings: LISTED });
    expect(b.applyLink()).not.toBeNull();
    b.type("s-discovery_description", "Something else");
    expect(b.applyLink()).toBeNull();
    b.type("s-discovery_description", LISTED.discovery_description);
    expect(b.applyLink()).not.toBeNull();
  });

  it.each([
    ["https://chat.example.org/", "chat.example.org"],
    ["Chat.Example.org:8443", "chat.example.org:8443"],
    ["[2001:db8::1]:8443", "[2001:db8::1]:8443"],
    ["wss://bücher.example:443", "xn--bcher-kva.example"],
  ])("uses the address in %s", async (typed, host) => {
    const b = await boot([], { settings: LISTED, config: {} });
    expect(b.why()).toContain("Fill in the address");
    b.type("discoveryAddress", typed);
    expect(new URL(b.applyLink()?.href ?? "").searchParams.get("host")).toBe(host);
  });

  it("starts from the configured domain when that is an address people can use", async () => {
    const config = (tls_domain: string) => ({ tls_domain, server_port: 8443 });
    const b = await boot([], { settings: LISTED, config: config("Chat.Example.org") });
    expect(new URL(b.applyLink()?.href ?? "").searchParams.get("host")).toBe(
      "chat.example.org:8443",
    );
    const local = await boot([], { settings: LISTED, config: config("localhost") });
    expect(local.applyLink()).toBeNull();
    expect(local.byId<HTMLInputElement>("discoveryAddress").value).toBe("");
  });

  it.each([
    ["localhost", "Fill in the address"],
    ["chat.example.org:99999", "Fill in the address"],
    ["chat.example.org&token=x", "Fill in the address"],
    ["192.168.1.20:8443", "only works inside your own network"],
    ["10.0.0.5", "only works inside your own network"],
    ["100.100.1.2:8443", "only works inside your own network"],
    ["server.local:8443", "only works inside your own network"],
    ["[::1]:8443", "only works inside your own network"],
  ])("does not apply with %s", async (typed, reason) => {
    const b = await boot([], { settings: LISTED });
    b.type("discoveryAddress", typed);
    expect(b.applyLink()).toBeNull();
    expect(b.why()).toContain(reason);
  });

  it.each([
    [{ registration_mode: "invite" }, "cannot join without an invite"],
    [{ discovery_description: "" }, "Write a description first."],
    [{ discovery_apply_token: "" }, "The code for the form is missing."],
  ])("says why it cannot apply with %o", async (settings, reason) => {
    const b = await boot([], { settings: { ...LISTED, ...settings } });
    expect(b.applyLink()).toBeNull();
    expect(b.why()).toContain(reason);
  });

  it("takes five tags and no more", async () => {
    const b = await boot([], { settings: { discovery_tags: "gaming,friends,music,art" } });
    expect(tagBox(b.doc, "books").disabled).toBe(false);
    b.tick("books");
    expect(tagBox(b.doc, "sports").disabled).toBe(true);
    expect(tagBox(b.doc, "books").disabled).toBe(false);
    b.tick("music");
    expect(tagBox(b.doc, "sports").disabled).toBe(false);
  });

  it("previews the text as plain text", async () => {
    const hostile = '<img src="x"> hello';
    const b = await boot([], { settings: { ...LISTED, discovery_description: hostile } });
    const preview = b.byId("discoveryPreview");
    const showsItAsText = (): void => {
      expect(preview.querySelector("img")).toBeNull();
      expect(preview.textContent).toContain(`Club${hostile}`);
    };
    showsItAsText();
    b.type("s-discovery_description", `${hostile} again`);
    showsItAsText();
    expect(preview.textContent).toContain("Gaming");
    expect(preview.textContent).toContain("Dutch");
    expect(preview.textContent).toContain("Europe");
  });

  it("shows an administrator who is not the owner the fields, but no way to change or apply", async () => {
    const { discovery_apply_token: _code, ...settings } = LISTED;
    const b = await boot([], { settings, owner: false });
    expect(b.byId<HTMLButtonElement>("s-discovery_enabled").disabled).toBe(true);
    expect(b.byId<HTMLTextAreaElement>("s-discovery_description").disabled).toBe(true);
    expect(tagBox(b.doc, "gaming").disabled).toBe(true);
    expect(b.byId<HTMLSelectElement>("discoveryLang0").disabled).toBe(true);
    expect(b.byId<HTMLSelectElement>("s-discovery_region").disabled).toBe(true);
    expect(b.doc.getElementById("discoveryApply")).toBeNull();
    expect(b.doc.body.textContent).toContain("Only the server owner can change this.");
  });
});
