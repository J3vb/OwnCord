// CONTRACT TEST. The artifact under test is owned by Server/admin; the runner
// lives here because placement follows capability, not ownership — the Go
// module carries no JavaScript engine, so nothing under Server/ can execute
// this SPA. See docs/contributing.md#testing for the membership rule.
// The Plugins page of Server/admin/static/js/operations.js: the installed list,
// installing a package, enabling, uninstalling, and a session that expires on
// the plugin API.
import { describe, it, expect, afterEach } from "vitest";
import { JSDOM } from "jsdom";
import { createDeferred } from "../../helpers/deferred";
import {
  FetchCall,
  Responder,
  bootAsAdmin,
  showShell,
  type Bridge,
} from "../../helpers/serverAdminStaticPanelHarness";

const PLUGINS = "/api/v1/admin/plugins";
const XSS = "<img src=x onerror=alert(1)>";

const ROW = {
  id: 3,
  name: XSS,
  version: "1.0.0",
  enabled: false,
  installed_at: "2026-11-01T10:00:00Z",
  manifest_json: JSON.stringify({ description: XSS, permissions: ["send_messages", XSS] }),
};

type Reply = ReturnType<Responder>;

/** Answers the list with ROW (runtime on) and anything else from `routes`. */
function pluginResponder(
  routes: Record<string, Reply | Promise<Reply>> = {},
): (path: string, method: string) => Reply | Promise<Reply> {
  return (path, method) => {
    const scripted = routes[`${method} ${path}`];
    if (scripted !== undefined) return scripted;
    if (method === "GET" && path === `${PLUGINS}/`)
      return { json: [ROW], headers: { "X-Plugin-Runtime": "enabled" } };
    return { json: {} };
  };
}

const click = (doc: Document, selector: string) =>
  (doc.querySelector(selector) as HTMLElement).click();
const toast = (doc: Document) => doc.querySelector("#toast span")?.textContent;
const requests = (calls: FetchCall[]) => calls.map((c) => `${c.method} ${c.url}`);

describe("Server/admin/static — plugin lifecycle", () => {
  let dom: JSDOM | undefined;

  afterEach(() => {
    dom?.window?.close();
    dom = undefined;
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 6; i++) await new Promise((resolve) => dom!.window.setTimeout(resolve, 0));
  }

  /** Signs in as an administrator and renders the Plugins page into #content. */
  async function openPlugins(
    calls: FetchCall[],
    respond: (path: string, method: string) => Reply | Promise<Reply>,
  ): Promise<{ bridge: Bridge; doc: Document }> {
    const booted = await bootAsAdmin(calls, respond as Responder);
    dom = booted.dom;
    showShell(booted.dom);
    booted.bridge.state.token = "tok";
    booted.bridge.state.section = "plugins";
    await (booted.bridge.actions.renderContent as () => Promise<void>)();
    calls.length = 0;
    return { bridge: booted.bridge, doc: booted.dom.window.document };
  }

  it("lists an installed plugin as text and wires its actions with valid arguments", async () => {
    const { bridge, doc } = await openPlugins([], pluginResponder());
    const content = doc.getElementById("content")!;

    expect(content.querySelector("img")).toBeNull();
    expect(content.querySelector("[onerror]")).toBeNull();
    const row = content.querySelector(".tbl tbody tr")!;
    expect(row.querySelector("strong")?.textContent).toBe(XSS);
    expect(row.textContent).toContain(`${XSS} — permissions: send_messages, ${XSS}`);

    const toggle = row.querySelector('[data-action="setPluginEnabled"]') as HTMLElement;
    expect(toggle.textContent).toBe("Enable");
    expect(JSON.parse(toggle.dataset.args!)).toEqual([3, true]);
    const remove = row.querySelector('[data-action="openUninstallPlugin"]') as HTMLElement;
    expect(JSON.parse(remove.dataset.args!)).toEqual([3, XSS]);
    for (const name of ["setPluginEnabled", "openUninstallPlugin", "installPlugin"])
      expect(typeof bridge.actions[name]).toBe("function");
  });

  it("uploads the package as form data and re-enables Install when it is refused", async () => {
    const calls: FetchCall[] = [];
    const refused = createDeferred<Reply>();
    const { bridge, doc } = await openPlugins(
      calls,
      pluginResponder({ [`POST ${PLUGINS}/install`]: refused.promise }),
    );
    const input = doc.getElementById("pluginFile") as HTMLInputElement;
    const file = new dom!.window.File(["zip"], "bot.zip", { type: "application/zip" });
    Object.defineProperty(input, "files", { value: [file] });
    input.dispatchEvent(new dom!.window.Event("change", { bubbles: true }));
    const button = doc.getElementById("pluginInstallBtn") as HTMLButtonElement;
    expect(button.disabled).toBe(false);

    button.click();
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe("Installing...");
    expect(bridge.state.pluginBusy).toBe(true);

    const upload = calls.find((c) => c.url === `${PLUGINS}/install`)!;
    expect(upload.method).toBe("POST");
    expect(upload.body).toBeInstanceOf(dom!.window.FormData);
    expect((upload.body as FormData).get("plugin")).toBe(file);
    expect(upload.headers).toEqual({ Authorization: "Bearer tok" });

    refused.resolve({
      status: 400,
      json: { error: "invalid_manifest", message: "no plugin.json" },
    });
    await settle();
    expect(bridge.state.pluginBusy).toBe(false);
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe("Install");
    expect(toast(doc)).toBe("no plugin.json");
  });

  it("enables a plugin and refreshes the list", async () => {
    const calls: FetchCall[] = [];
    const { bridge, doc } = await openPlugins(calls, pluginResponder());

    click(doc, '[data-action="setPluginEnabled"]');
    await settle();

    expect(requests(calls)).toEqual([`POST ${PLUGINS}/3/enable`, `GET ${PLUGINS}/`]);
    expect(toast(doc)).toBe("Plugin enabled");
    expect(bridge.state.pluginBusy).toBe(false);
  });

  it("closes the uninstall dialog and refreshes the list once the server removes it", async () => {
    const calls: FetchCall[] = [];
    const { doc } = await openPlugins(
      calls,
      pluginResponder({ [`DELETE ${PLUGINS}/3`]: { status: 204 } }),
    );
    const modal = doc.getElementById("modal")!;

    click(doc, '[data-action="openUninstallPlugin"]');
    expect(modal.classList.contains("visible")).toBe(true);
    expect(modal.querySelector("img")).toBeNull();
    expect(modal.querySelector(".modal-body strong")?.textContent).toBe(XSS);

    click(doc, '#modal [data-action="uninstallPlugin"]');
    await settle();

    expect(requests(calls)).toEqual([`DELETE ${PLUGINS}/3`, `GET ${PLUGINS}/`]);
    expect(modal.classList.contains("visible")).toBe(false);
    expect(toast(doc)).toBe("Plugin uninstalled");
  });

  it("signs the admin out when the plugin API answers 401", async () => {
    const { bridge, doc } = await openPlugins(
      [],
      pluginResponder({ [`POST ${PLUGINS}/3/enable`]: { status: 401, json: {} } }),
    );

    click(doc, '[data-action="setPluginEnabled"]');
    await settle();

    expect(bridge.state.token).toBe("");
    expect(bridge.state.me).toBeNull();
    expect(doc.getElementById("loginOverlay")!.classList.contains("visible")).toBe(true);
    expect(doc.getElementById("loginErr")!.textContent).toBe(
      "Your session expired — sign in again.",
    );
  });
});
