// CONTRACT TEST. The artifact under test is owned by Server/admin; the runner
// lives here because the Go module carries no JavaScript engine (see
// docs/contributing.md#testing).
//
// Admin panel dialogs and requests: a second click while a request is pending
// sends nothing, every way of closing a dialog that changed the page behind it
// refreshes that page, a session that ends closes the open dialog, a backup
// that finishes leaves another page alone, and a proxy's HTML error page reads
// as a plain message.
import { describe, it, expect, afterEach } from "vitest";
import { JSDOM } from "jsdom";
import {
  adminHtmlWithBridge,
  loadPanelWithFetch,
  scriptedPanelFetch,
  settlePanel,
  type PanelReply,
} from "../helpers/adminPanelFetch";

const BRIDGE = `<script>
window.__test = {
  get state(){return state},
  openCreateTokenModal, createToken, openEraseUser, confirmEraseUser,
  openBanUser, handleSessionExpired, createBackup, api, dismissModal
};
</script>`;
const ADMIN_HTML = adminHtmlWithBridge(BRIDGE);

interface Bridge {
  state: any;
  openCreateTokenModal: () => void;
  createToken: () => Promise<void>;
  openEraseUser: (uid: number, name: string) => void;
  confirmEraseUser: (uid: number, name: string) => Promise<void>;
  openBanUser: (uid: number, name: string) => void;
  handleSessionExpired: () => void;
  createBackup: () => Promise<void>;
  api: (method: string, path: string) => Promise<unknown>;
  dismissModal: () => boolean;
}

let dom: JSDOM | undefined;
afterEach(() => {
  dom?.window?.close();
  dom = undefined;
});

/** Requests that stay open until the test releases them. */
function held() {
  const waiting: Array<(reply: PanelReply) => void> = [];
  return {
    wait: () => new Promise<PanelReply>((resolve) => waiting.push(resolve)),
    release: (reply: PanelReply) => waiting.splice(0).forEach((r) => r(reply)),
  };
}

async function boot(answer: (path: string, method: string) => PanelReply | Promise<PanelReply>) {
  const calls: string[] = [];
  dom = loadPanelWithFetch(
    ADMIN_HTML,
    scriptedPanelFetch(
      ({ method, path }) => calls.push(`${method} ${path}`),
      (path, method) =>
        path === "/setup/status" ? { json: { needs_setup: false } } : answer(path, method),
    ),
  );
  const bridge = await settlePanel<Bridge>(dom);
  const doc = dom.window.document;
  doc.getElementById("adminShell")!.classList.remove("hidden");
  bridge.state.me = { id: 1, permissions: 0x40000000, is_owner: true };
  calls.length = 0;
  const settle = (ms = 0) => new Promise((resolve) => dom!.window.setTimeout(resolve, ms));
  const modalOpen = () => doc.getElementById("modal")!.classList.contains("visible");
  return { bridge, doc, calls, settle, modalOpen };
}

describe("Server/admin/static — request guards", () => {
  it("sends one token request when Create is pressed twice", async () => {
    const gate = held();
    const env = await boot((p, m) =>
      m === "POST" && p === "/tokens" ? gate.wait() : { json: { tokens: [] } },
    );
    env.bridge.openCreateTokenModal();
    (env.doc.getElementById("tokLabel") as HTMLInputElement).value = "ci";
    const first = env.bridge.createToken();
    const second = env.bridge.createToken();
    await second;
    gate.release({ json: { id: 1, user: "owner", token: "raw-token" } });
    await first;
    expect(env.calls.filter((c) => c === "POST /tokens")).toHaveLength(1);
    expect(env.doc.getElementById("modalInner")!.textContent).toContain("raw-token");
  });

  it("sends one erase request, so the success toast is not replaced by a failure", async () => {
    const gate = held();
    const env = await boot((p, m) =>
      m === "DELETE" && p === "/users/7" ? gate.wait() : { json: {} },
    );
    env.bridge.openEraseUser(7, "bob");
    (env.doc.getElementById("eraseConfirm") as HTMLInputElement).value = "bob";
    const first = env.bridge.confirmEraseUser(7, "bob");
    const second = env.bridge.confirmEraseUser(7, "bob");
    await second;
    gate.release({ status: 204 });
    await first;
    expect(env.calls.filter((c) => c === "DELETE /users/7")).toHaveLength(1);
    expect(env.doc.getElementById("toast")!.textContent).toContain("erased permanently");
  });

  it("allows the request again once the first has finished", async () => {
    const env = await boot((p, m) =>
      m === "POST" && p === "/tokens"
        ? { status: 400, json: { error: "BAD", message: "no" } }
        : { json: {} },
    );
    env.bridge.openCreateTokenModal();
    (env.doc.getElementById("tokLabel") as HTMLInputElement).value = "ci";
    await env.bridge.createToken();
    await env.bridge.createToken();
    expect(env.calls.filter((c) => c === "POST /tokens")).toHaveLength(2);
  });
});

describe("Server/admin/static — dialogs and the page behind them", () => {
  it("refreshes the token list when the created-token dialog is closed with Escape", async () => {
    const env = await boot((p, m) =>
      m === "POST" && p === "/tokens"
        ? { json: { id: 1, user: "owner", token: "raw-token" } }
        : { json: [] },
    );
    env.bridge.state.section = "tokens";
    env.bridge.openCreateTokenModal();
    (env.doc.getElementById("tokLabel") as HTMLInputElement).value = "ci";
    await env.bridge.createToken();
    env.calls.length = 0;
    env.doc.dispatchEvent(
      new dom!.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await env.settle(20);
    expect(env.modalOpen()).toBe(false);
    expect(env.calls).toContain("GET /tokens");
  });

  it("does not refresh when a dialog that changed nothing is dismissed", async () => {
    const env = await boot(() => ({ json: [] }));
    env.bridge.state.section = "tokens";
    env.bridge.openCreateTokenModal();
    env.calls.length = 0;
    env.bridge.dismissModal();
    await env.settle(20);
    expect(env.calls).toEqual([]);
  });

  it("closes an open dialog when the session ends, so the sign-in form shows", async () => {
    const env = await boot((p) =>
      p === "/users/7" ? { status: 401, json: { message: "expired" } } : { json: {} },
    );
    env.bridge.openBanUser(7, "bob");
    (env.doc.getElementById("banReason") as HTMLTextAreaElement).value = "spam";
    env.bridge.state.modalDirty = true;
    expect(env.modalOpen()).toBe(true);
    env.bridge.handleSessionExpired();
    expect(env.modalOpen()).toBe(false);
    expect(env.doc.getElementById("loginOverlay")!.classList.contains("hidden")).toBe(false);
  });
});

/** The Backups page with its POST /backup held open. */
async function backupsPage() {
  const gate = held();
  const env = await boot((p, m) => (m === "POST" && p === "/backup" ? gate.wait() : { json: [] }));
  env.bridge.state.section = "backups";
  return { env, gate };
}

describe("Server/admin/static — backups and proxy errors", () => {
  it("leaves the page alone when the backup finishes after the admin moved on", async () => {
    const { env, gate } = await backupsPage();
    const running = env.bridge.createBackup();
    const content = env.doc.getElementById("content")!;
    env.bridge.state.section = "settings";
    content.innerHTML = '<input id="typed" value="unsaved">';
    gate.release({ json: {} });
    await running;
    await env.settle(20);
    expect(env.doc.getElementById("typed")).not.toBeNull();
    expect(env.bridge.state.backupRunning).toBe(false);
  });

  it("starts one backup when Create is pressed twice", async () => {
    const { env, gate } = await backupsPage();
    const first = env.bridge.createBackup();
    await env.bridge.createBackup();
    gate.release({ json: {} });
    await first;
    expect(env.calls.filter((c) => c === "POST /backup")).toHaveLength(1);
  });

  it("turns a proxy's HTML error page into a plain message", async () => {
    const env = await boot(() => ({ status: 504, json: undefined }));
    // The scripted fetch returns {} for a missing body, so make json() throw instead.
    dom!.window.fetch = (async () =>
      ({
        ok: false,
        status: 504,
        statusText: "Gateway Timeout",
        headers: new Headers(),
        json: async () => {
          throw new SyntaxError("Unexpected token '<'");
        },
      }) as unknown as Response) as typeof fetch;
    const err = await env.bridge.api("POST", "/backup").catch((e: Error) => e);
    expect((err as Error).message).toContain("did not answer in time (504)");
    expect((err as Error).message).not.toContain("Unexpected token");
  });
});
