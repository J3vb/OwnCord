/**
 * Runs the server's invite page (Server/invitepage/static) in jsdom: the
 * owncord:// link it builds (never with a certificate fingerprint) and the
 * server name it reads from /api/v1/server-info.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { repoRoot } from "../helpers/repoRoot";

const STATIC = resolve(repoRoot, "Server/invitepage/static");
const HTML = readFileSync(resolve(STATIC, "invite.html"), "utf8").replace(
  '<script src="/invite-assets/invite.js"></script>',
  "",
);
const SCRIPT = readFileSync(resolve(STATIC, "invite.js"), "utf8");
const FP = "ab01cd23ef45ab01cd23ef45ab01cd23ef45ab01cd23ef45ab01cd23ef45ab01";

const open: JSDOM[] = [];
afterEach(() => {
  for (const dom of open.splice(0)) dom.window.close();
});

async function load(url: string, info: unknown = null): Promise<Document> {
  const dom = new JSDOM(HTML, {
    url,
    runScripts: "outside-only",
    beforeParse(window) {
      window.fetch = (() =>
        Promise.resolve({
          ok: info !== null,
          json: () => Promise.resolve(info),
        })) as unknown as typeof fetch;
    },
  });
  open.push(dom);
  dom.window.eval(SCRIPT);
  for (let i = 0; i < 5; i++) await new Promise((r) => dom.window.setTimeout(r, 0));
  return dom.window.document;
}

const href = (doc: Document, id: string): string =>
  (doc.getElementById(id) as HTMLAnchorElement).getAttribute("href") ?? "";

describe("invite page", () => {
  it("opens the app with the code and the host the browser used", async () => {
    const doc = await load("https://chat.example.com:8443/invite/c0de1234");
    expect(href(doc, "openApp")).toBe("owncord://invite/c0de1234?host=chat.example.com%3A8443");
    expect(doc.getElementById("code")!.textContent).toBe("c0de1234");
    expect(doc.getElementById("address")!.textContent).toBe("chat.example.com:8443");
  });

  it("never carries a fingerprint into the app link, whatever the URL holds", async () => {
    const doc = await load(`https://h.test:8443/invite/c0de1234?fp=${FP}#fp=${FP}`);
    expect(href(doc, "openApp")).toBe("owncord://invite/c0de1234?host=h.test%3A8443");
    expect(doc.getElementById("fingerprint")).toBeNull();
  });

  it("names the server and offers the browser client when the server hosts one", async () => {
    const doc = await load("https://h.test/invite/c0de1234", {
      name: "Friends",
      browser_client_enabled: true,
    });
    expect(doc.getElementById("title")!.textContent).toBe("Join Friends");
    const browser = doc.getElementById("useBrowser") as HTMLAnchorElement;
    expect(browser.hidden).toBe(false);
    expect(browser.getAttribute("href")).toBe("/?invite=c0de1234");
  });

  it("keeps the browser client hidden when the server does not host it", async () => {
    const doc = await load("https://h.test/invite/c0de1234", {
      name: "Friends",
      browser_client_enabled: false,
    });
    expect((doc.getElementById("useBrowser") as HTMLAnchorElement).hidden).toBe(true);
  });

  it("says a malformed link is broken instead of building one", async () => {
    const doc = await load("https://h.test/invite/a%20b");
    expect(doc.getElementById("title")!.textContent).toBe("This invite link is broken");
    expect(href(doc, "openApp")).toBe("#");
  });
});
