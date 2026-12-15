// Shared setup for the contract tests that drive the admin panel
// (Server/admin/static) in jsdom with a scripted `fetch`. Each test file keeps
// its own bridge script and its own responder; the page loading, the request
// log and the bootstrap wait live here.
import { afterEach, expect } from "vitest";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { adminPanelHtml } from "./admin-panel";
import { repoRoot } from "./repoRoot";

/**
 * GET /admin/api/settings/schema as the server answers it: the fixture
 * `TestSettingsSchemaFixtureIsCurrent` (Server/admin) keeps equal to the
 * route's reply, so the panel runs on the server's real defaults and limits.
 */
export function settingsSchemaReply(): { settings: Array<Record<string, unknown>> } {
  return JSON.parse(
    readFileSync(join(repoRoot, "Server/admin/testdata/settings-schema.json"), "utf8"),
  ) as { settings: Array<Record<string, unknown>> };
}

/** Whether a responder's reply to /settings/schema is its own (a status or a schema), not its catch-all. */
function ownsSchemaReply(reply: PanelReply): boolean {
  if (reply.status !== undefined || reply.text !== undefined) return true;
  return typeof reply.json === "object" && reply.json !== null && "settings" in reply.json;
}

export interface FetchCall {
  method: string;
  path: string;
  body: unknown;
}

export interface PanelReply {
  status?: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
}

export type PanelResponder = (path: string, method: string) => PanelReply | Promise<PanelReply>;

/**
 * index.html with its scripts inlined and `bridgeScript` appended before
 * `</body>`. Classic-script bindings never land on `window`, so the bridge
 * copies the ones a test drives onto `window.__test`.
 */
export function adminHtmlWithBridge(bridgeScript: string): string {
  const source = adminPanelHtml();
  if (!source.includes("</body>")) {
    throw new Error("expected Server/admin/static/index.html to contain </body>");
  }
  return source.replace("</body>", `${bridgeScript}\n</body>`);
}

/**
 * The panel in a scripted jsdom window whose `fetch` logs every call to
 * `calls` and answers through `respond`. `/setup/status` answers "set up"
 * before `respond` is asked. `/settings/schema` answers the server's schema
 * unless `respond` answers it with a status, a text or a `settings` body of
 * its own.
 */
export function loadAdminPanel(
  html: string,
  calls: FetchCall[],
  respond: PanelResponder,
  prepare?: (window: JSDOM["window"]) => void,
): JSDOM {
  return loadPanelWithFetch(
    html,
    scriptedPanelFetch(
      ({ method, path, body }) => calls.push({ method, path, body }),
      async (path, method) => {
        if (path === "/setup/status") return { json: { needs_setup: false } };
        const reply = await respond(path, method);
        if (path === "/settings/schema" && !ownsSchemaReply(reply)) {
          return { json: settingsSchemaReply() };
        }
        return reply;
      },
    ),
    prepare,
  );
}

const loadedPanels: JSDOM[] = [];

// Every panel this helper loads is closed when the test that opened it ends.
afterEach(() => {
  for (const dom of loadedPanels.splice(0)) dom.window.close();
});

/** The panel in a scripted jsdom window whose `fetch` is `fetchImpl`. */
export function loadPanelWithFetch(
  html: string,
  fetchImpl: typeof fetch,
  prepare?: (window: JSDOM["window"]) => void,
): JSDOM {
  const dom = new JSDOM(html, {
    url: "http://localhost:8080/admin",
    runScripts: "dangerously",
    pretendToBeVisual: true,
    beforeParse(window) {
      prepare?.(window);
      window.fetch = fetchImpl;
    },
  });
  loadedPanels.push(dom);
  return dom;
}

/** Lets the panel's own bootstrap settle, then returns its test bridge. */
export async function settlePanel<Bridge>(dom: JSDOM): Promise<Bridge> {
  await new Promise((resolve) => dom.window.setTimeout(resolve, 0));
  const bridge = (dom.window as unknown as { __test: Bridge }).__test;
  expect(bridge).toBeTruthy();
  return bridge;
}

export interface PanelRequest {
  method: string;
  url: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

/** A `fetch` that hands each request to `record` and answers it from `answer`. */
export function scriptedPanelFetch(
  record: (call: PanelRequest) => void,
  answer: PanelResponder,
): typeof fetch {
  return (async (input: string, opts: Record<string, unknown> = {}) => {
    const method = String((opts.method as string) || "GET").toUpperCase();
    const path = String(input).replace(/^\/admin\/api/, "");
    let body: unknown = opts.body;
    if (typeof opts.body === "string") {
      try {
        body = JSON.parse(opts.body);
      } catch {
        body = opts.body;
      }
    }
    record({
      method,
      url: String(input),
      path,
      body,
      headers: (opts.headers as Record<string, string>) ?? {},
    });
    const reply = await answer(path, method);
    const status = reply.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(reply.headers),
      json: async () => reply.json ?? {},
      text: async () => reply.text ?? JSON.stringify(reply.json ?? {}),
    } as Response;
  }) as typeof fetch;
}

/**
 * Loads the panel, lets its own bootstrap (checkAuth, GET /setup/status)
 * settle, drops that traffic from `calls`, and returns the test bridge.
 */
export async function bootAdminPanel<Bridge>(
  html: string,
  calls: FetchCall[],
  respond: PanelResponder,
  prepare?: (window: JSDOM["window"]) => void,
): Promise<{ dom: JSDOM; bridge: Bridge; doc: Document }> {
  const dom = loadAdminPanel(html, calls, respond, prepare);
  const bridge = await settlePanel<Bridge>(dom);
  calls.length = 0;
  return { dom, bridge, doc: dom.window.document };
}

/**
 * A responder for tests that script bare JSON: `/setup/status` answers "set
 * up", an `{ __status, body }` value answers a refusal, and anything else is
 * the 200 body. `respond` may return a promise to hold a request open.
 */
export function jsonResponder(respond: (path: string, method: string) => unknown): PanelResponder {
  return async (path, method) => {
    if (path === "/setup/status") return { json: { needs_setup: false } };
    const out = (await respond(path, method)) ?? {};
    if (typeof out === "object" && "__status" in out) {
      const refusal = out as { __status: number; body?: unknown };
      return { status: Number(refusal.__status), json: refusal.body };
    }
    return { json: out };
  };
}

export interface SentBody {
  call: string;
  body: unknown;
}

/** Records each request as "METHOD path", and its body when it has one. */
export function recordLabelled(calls: string[], sent: SentBody[]): (request: PanelRequest) => void {
  return ({ method, path, body }) => {
    calls.push(`${method} ${path}`);
    if (typeof body !== "undefined") sent.push({ call: `${method} ${path}`, body });
  };
}

/** Replaces window.confirm and records the messages it was asked. */
export function stubConfirm(dom: JSDOM, answer: boolean): string[] {
  const asked: string[] = [];
  dom.window.confirm = (message?: string) => {
    asked.push(String(message ?? ""));
    return answer;
  };
  return asked;
}

/** Renders the Settings page into `#content`. */
export async function mountSettings(
  bridge: { renderSettings: () => Promise<string> },
  doc: Document,
): Promise<void> {
  const content = doc.getElementById("content");
  if (!content) throw new Error("expected #content");
  content.innerHTML = await bridge.renderSettings();
}

/**
 * Boots the panel from `html`, logs each request path to `paths`, answers
 * through `respond` (a `{ __status }` object is a refusal, see
 * `jsonResponder`), then signs in as "tok" on `section` with the bootstrap
 * traffic dropped from `paths`.
 */
export async function bootPanelOnSection<
  Bridge extends { state: { token: string; section: string } },
>(
  html: string,
  section: string,
  paths: string[],
  respond: (path: string) => unknown,
): Promise<{ dom: JSDOM; bridge: Bridge }> {
  const dom = loadPanelWithFetch(
    html,
    scriptedPanelFetch(
      ({ path }) => paths.push(path),
      jsonResponder((p) => respond(p)),
    ),
  );
  const bridge = await settlePanel<Bridge>(dom);
  paths.length = 0;
  bridge.state.token = "tok";
  bridge.state.section = section;
  return { dom, bridge };
}

/** Puts rendered section HTML into the panel's content area and returns its host. */
export function renderIntoContent(dom: JSDOM, html: string): Element {
  const host = dom.window.document.createElement("div");
  host.innerHTML = html;
  dom.window.document.getElementById("content")!.replaceChildren(host);
  return host;
}
