// CONTRACT TEST. The artifact under test is owned by Server/admin; the runner
// lives here because the Go module carries no JavaScript engine. See
// docs/contributing.md#testing for the membership rule.
//
// The Webhooks page: the list (no token ever listed), create with the address
// shown once, input checks that run before any request, the server's own
// error text shown as sent, edits that keep an archived channel, and rotate or
// delete running once per click burst.
import { describe, it, expect, afterEach } from "vitest";
import { JSDOM } from "jsdom";
import {
  adminHtmlWithBridge,
  loadPanelWithFetch,
  scriptedPanelFetch,
  settlePanel,
} from "../helpers/adminPanelFetch";

const BRIDGE = `<script>
window.__test = {
  get state(){return state},
  get nav(){return NAV},
  renderWebhooks, openCreateWebhook, createWebhook, webhookNameProblem,
  webhookPictureProblem, confirmDeleteWebhook, openEditWebhook, saveWebhook,
  rotateWebhook, deleteWebhook
};
</script>`;
const HTML = adminHtmlWithBridge(BRIDGE);

interface Call {
  method: string;
  path: string;
  body: unknown;
}
interface Bridge {
  state: { token: string; me: unknown };
  nav: { id?: string; allowed?: () => boolean }[];
  renderWebhooks: () => Promise<string>;
  openCreateWebhook: () => void;
  createWebhook: () => Promise<void>;
  webhookNameProblem: (n: string) => string;
  webhookPictureProblem: (f: { type: string } | null) => string;
  confirmDeleteWebhook: (id: number, name: string) => void;
  openEditWebhook: (id: number) => void;
  saveWebhook: (id: number) => Promise<void>;
  rotateWebhook: (id: number, name: string) => Promise<void>;
  deleteWebhook: (id: number) => Promise<void>;
}

const LIST = {
  webhooks: [
    {
      id: 1,
      name: "Deploys <b>",
      channel_id: 5,
      channel_name: "ops",
      avatar_id: null,
      allow_everyone: true,
      last_used_at: null,
    },
  ],
  channels: [{ id: 5, name: "ops" }],
};

type Reply = { status?: number; json?: unknown };
const PREFIX = "/admin/api/webhooks";

async function boot(
  calls: Call[],
  reply: (method: string) => Reply = () => ({ json: LIST }),
): Promise<{ dom: JSDOM; bridge: Bridge; doc: Document }> {
  const dom = loadPanelWithFetch(
    HTML,
    scriptedPanelFetch(
      ({ method, url, body }) => {
        if (url.includes("/webhooks")) calls.push({ method, path: url, body });
      },
      (path, method) => {
        if (path === "/setup/status") return { json: { needs_setup: false } };
        if (!path.startsWith("/webhooks")) return { json: {} };
        const r = reply(method);
        return { status: r.status, json: r.json };
      },
    ),
  );
  const bridge = await settlePanel<Bridge>(dom);
  calls.length = 0;
  bridge.state.token = "tok";
  bridge.state.me = { id: 1, permissions: 0x40000000, role_position: 100, is_owner: true };
  return { dom, bridge, doc: dom.window.document };
}

describe("Server/admin/static — Webhooks", () => {
  let dom: JSDOM | undefined;
  afterEach(() => {
    dom?.window?.close();
    dom = undefined;
  });

  it("is a navigation entry gated on MANAGE_SERVER", async () => {
    const booted = await boot([]);
    dom = booted.dom;
    const entry = booted.bridge.nav.find((n) => n.id === "webhooks");
    expect(entry?.allowed?.()).toBe(true);
    booted.bridge.state.me = { id: 2, permissions: 0, role_position: 1 };
    expect(entry?.allowed?.()).toBe(false);
  });

  it("lists webhooks with escaped names and row actions, never a token", async () => {
    const calls: Call[] = [];
    const booted = await boot(calls);
    dom = booted.dom;
    const html = await booted.bridge.renderWebhooks();
    expect(calls[0]).toMatchObject({ method: "GET" });
    expect(html).toContain("Deploys &lt;b&gt;");
    expect(html).not.toContain("Deploys <b>");
    expect(html).toContain("#ops");
    expect(html).toContain("never");
    expect(html).toContain('data-action="confirmRotateWebhook"');
    expect(html).toContain('data-action="confirmDeleteWebhook"');
    expect(html).not.toContain("/api/webhooks/");
  });

  it("shows an empty line when there are none, and the server's message on failure", async () => {
    const empty = await boot([], () => ({ json: { webhooks: [], channels: [] } }));
    dom = empty.dom;
    expect(await empty.bridge.renderWebhooks()).toContain("No webhooks yet");
    dom.window.close();
    const denied = await boot([], () => ({
      status: 403,
      json: { message: "Manage Server required" },
    }));
    dom = denied.dom;
    expect(await denied.bridge.renderWebhooks()).toContain("Manage Server required");
  });

  it("checks the name and picture type before any request", async () => {
    const booted = await boot([]);
    dom = booted.dom;
    const { webhookNameProblem: n, webhookPictureProblem: p } = booted.bridge;
    expect(n("Deploys")).toBe("");
    expect(n("")).not.toBe("");
    expect(n("x".repeat(33))).not.toBe("");
    expect(p(null)).toBe("");
    expect(p({ type: "image/png" })).toBe("");
    expect(p({ type: "application/pdf" })).not.toBe("");
  });

  it("create sends the form and shows the address once with a Copy button", async () => {
    const calls: Call[] = [];
    const booted = await boot(calls, (method) =>
      method === "POST"
        ? {
            status: 201,
            json: { webhook: { id: 9, name: "Deploys" }, url_path: "/api/webhooks/9/SECRET" },
          }
        : { json: LIST },
    );
    dom = booted.dom;
    const { bridge, doc } = booted;
    doc.getElementById("content")!.innerHTML = await bridge.renderWebhooks();
    bridge.openCreateWebhook();
    (doc.getElementById("whName") as HTMLInputElement).value = "Deploys";
    await bridge.createWebhook();
    const post = calls.find((c) => c.method === "POST");
    expect(post?.path).toContain(PREFIX);
    expect(post?.body).toMatchObject({ channel_id: 5, name: "Deploys", allow_everyone: false });
    const modal = doc.body.textContent ?? "";
    expect(modal).toContain("/api/webhooks/9/SECRET");
    expect(modal).toContain("only once");
    expect(doc.querySelector('[data-action="copyWebhookUrl"]')).not.toBeNull();
  });

  it("an invalid create never reaches the network", async () => {
    const calls: Call[] = [];
    const booted = await boot(calls);
    dom = booted.dom;
    const { bridge, doc } = booted;
    doc.getElementById("content")!.innerHTML = await bridge.renderWebhooks();
    bridge.openCreateWebhook();
    calls.length = 0;
    await bridge.createWebhook();
    expect(calls).toEqual([]);
  });
  it("editing a webhook whose channel is archived keeps it there and sends no channel", async () => {
    const archived = {
      webhooks: [{ ...LIST.webhooks[0], channel_id: 7, channel_name: "old-ops" }],
      channels: LIST.channels,
    };
    const calls: Call[] = [];
    const booted = await boot(calls, (method) =>
      method === "PATCH" ? { json: archived.webhooks[0] } : { json: archived },
    );
    dom = booted.dom;
    const { bridge, doc } = booted;
    doc.getElementById("content")!.innerHTML = await bridge.renderWebhooks();
    bridge.openEditWebhook(1);
    const select = doc.getElementById("whChannel") as HTMLSelectElement;
    expect(select.value).toBe("7");
    expect(select.selectedOptions[0]?.textContent).toContain("old-ops");
    (doc.getElementById("whName") as HTMLInputElement).value = "Renamed";
    calls.length = 0;
    await bridge.saveWebhook(1);
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toMatchObject({ name: "Renamed" });
    expect(patch?.body).not.toHaveProperty("channel_id");
  });

  it("a double click on Rotate or Delete sends one request each", async () => {
    const calls: Call[] = [];
    const booted = await boot(calls, (method) =>
      method === "POST" ? { json: { url_path: "/api/webhooks/1/NEW" } } : { json: LIST },
    );
    dom = booted.dom;
    const { bridge, doc } = booted;
    doc.getElementById("content")!.innerHTML = await bridge.renderWebhooks();
    calls.length = 0;
    await Promise.all([bridge.rotateWebhook(1, "Deploys"), bridge.rotateWebhook(1, "Deploys")]);
    await Promise.all([bridge.deleteWebhook(1), bridge.deleteWebhook(1)]);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
  });
});
