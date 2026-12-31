/**
 * The Discover tab on the connect page: it exists only while its setting is on, contacts only the
 * picked server, and Join hands over to the page's own form. The two edge cases: a certificate seen
 * by a look raises no prompt while Join lets it through, and a look that is still running when the
 * tab is left keeps its answer to itself until it ends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiscoverServer } from "../../src/features/discovery/serverList";

const h = vi.hoisted(() => ({ servers: [] as unknown[] | null, checkHealth: vi.fn() }));
vi.mock("../../src/features/discovery/serverList", async (original) => ({
  ...(await original<typeof import("../../src/features/discovery/serverList")>()),
  loadServerList: () => Promise.resolve(h.servers),
}));

import { answeredLook, matchesListedCert } from "@lib/net/listedCert";
import { SessionScope } from "@lib/net/sessionScope";
import { savePref } from "@lib/prefs/preferences";
import { mountDiscoverTab } from "../../src/app/discoverTab";
import { SHOW_DISCOVERY_PREF } from "../../src/features/discovery/discoveryPref";

const FP = Array.from({ length: 32 }, () => "ab").join(":");
const server = (
  host: string,
  name: string,
  over: Partial<DiscoverServer> = {},
): DiscoverServer => ({
  host,
  name,
  description: "About it.",
  tags: ["gaming"],
  languages: ["en"],
  region: "EU",
  needsApproval: false,
  certSha256: FP,
  protocolEpoch: 2,
  ...over,
});
const A = "a.example:8443";
const B = "b.example:8443";

interface Readout {
  updateHealthStatus(host: string, s: { status: string; latencyMs: number | null }): void;
}
let app: HTMLDivElement;
let owner: SessionScope;
let profiles: Record<string, unknown>[];
let finish: (() => void)[];
const page = { pickServer: vi.fn(), applyInviteLink: vi.fn() };
const addServer = vi.fn();
const recheck = vi.fn();

const $ = <T extends HTMLElement>(selector: string): T => app.querySelector<T>(selector)!;
const tab = (name: "mine" | "discover") => $<HTMLButtonElement>(`#server-tab-${name}`);
const cards = () => [...app.querySelectorAll<HTMLButtonElement>(".discover-card")];
const status = () => $(".discover-status").textContent;
const settle = () => new Promise((r) => setTimeout(r, 0));
const mount = () =>
  mountDiscoverTab(app, owner, {
    page,
    addServer,
    recheck,
    checkHealth: h.checkHealth,
    getProfiles: () => profiles as never,
  });
async function open(): Promise<void> {
  tab("discover").click();
  await settle();
}

beforeEach(() => {
  localStorage.clear();
  app = document.createElement("div");
  app.innerHTML = `<div class="connect-page"><div class="server-panel">
    <div class="server-panel-header"><h2></h2></div><div class="server-list" id="server-list"></div>
    </div><div class="form-panel"><input id="username"><input id="password"></div></div>`;
  document.body.append(app);
  owner = new SessionScope({ host: "", generation: 0 });
  profiles = [];
  finish = [];
  h.servers = [server(A, "Alpha"), server(B, "Beta", { needsApproval: true, tags: ["music"] })];
  h.checkHealth
    .mockReset()
    .mockImplementation(() => new Promise<boolean>((resolve) => finish.push(() => resolve(true))));
  vi.clearAllMocks();
});
afterEach(async () => {
  finish.forEach((f) => f());
  owner.dispose();
  await settle();
  app.remove();
});

describe("the tab", () => {
  it("follows its setting while the page is open", async () => {
    savePref(SHOW_DISCOVERY_PREF, false);
    mount();
    expect(tab("discover")).toBeNull();
    savePref(SHOW_DISCOVERY_PREF, true);
    await open();
    expect(cards()).toHaveLength(2);
    savePref(SHOW_DISCOVERY_PREF, false);
    expect($(".connect-page").className).toBe("connect-page");
    expect(app.querySelector("[class*='discover'], [role]")).toBeNull();
  });

  it("goes back to the saved servers when the page asks, and by the arrow keys", async () => {
    const leave = mount();
    await open();
    expect($(".connect-page").classList).toContain("discovering");
    leave();
    expect(tab("mine").getAttribute("aria-selected")).toBe("true");
    tab("mine").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(tab("discover").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tab("discover"));
  });
});

describe("picking a server", () => {
  it("contacts that one only and shows what the check finds", async () => {
    mount();
    await open();
    expect(h.checkHealth).not.toHaveBeenCalled();
    cards()[0]!.click();
    expect(h.checkHealth.mock.calls.map((c) => c[1])).toEqual([A]);
    expect(status()).toBe("Checking...");
    const readout = h.checkHealth.mock.calls[0]![0] as Readout;
    readout.updateHealthStatus(A, { status: "online", latencyMs: 12 });
    expect(status()).toBe("Reachable · 12 ms");
    readout.updateHealthStatus(A, { status: "offline", latencyMs: null });
    expect(status()).toBe("Not reachable right now");
    cards()[1]!.click();
    expect(status()).toBe("Checking...");
    readout.updateHealthStatus(A, { status: "online", latencyMs: 12 });
    expect(status()).toBe("Checking...");
  });

  it("counts a certificate nobody trusts yet as an answer, not as offline", async () => {
    mount();
    await open();
    cards()[0]!.click();
    expect(answeredLook(A)).toBe(true);
    (h.checkHealth.mock.calls[0]![0] as Readout).updateHealthStatus(A, {
      status: "offline",
      latencyMs: null,
    });
    expect(status()).toBe("Reachable");
  });

  it("keeps a running look after the tab is left, and ends it with its check", async () => {
    const leave = mount();
    await open();
    cards()[0]!.click();
    leave();
    expect(answeredLook(A)).toBe(true);
    finish[0]!();
    await settle();
    expect(answeredLook(A)).toBe(false);
  });

  it("warns when the server and this version do not fit", async () => {
    h.servers = [server(A, "Alpha", { protocolEpoch: 99 })];
    mount();
    await open();
    cards()[0]!.click();
    expect($(".discover-warning").textContent).toBe(
      "This server needs a newer version of OwnCord.",
    );
  });
});

describe("Join", () => {
  it("adds the server, turns the form to sign-up and lets the certificate prompt come", async () => {
    mount();
    await open();
    cards()[0]!.click();
    $(".discover-join").click();
    expect(answeredLook(A)).toBe(false);
    expect(matchesListedCert(A, FP.toUpperCase())).toBe(true);
    expect(addServer).toHaveBeenCalledWith("Alpha", A);
    expect(page.pickServer).toHaveBeenCalledWith(A, undefined, false, false);
    expect(page.applyInviteLink).toHaveBeenCalledWith("", A);
    expect($(".connect-page").classList).not.toContain("discovering");
  });

  it("lets a second look at a joined server stay a look while the first check still runs", async () => {
    mount();
    await open();
    cards()[0]!.click();
    $(".discover-join").click();
    expect(answeredLook(A)).toBe(false);
    await open();
    cards()[0]!.click();
    expect(answeredLook(A)).toBe(true);
  });

  it("names the button for a server that was saved since it was picked", async () => {
    mount();
    await open();
    cards()[0]!.click();
    $(".discover-join").click();
    profiles = [{ host: A, username: "", autoConnect: false, rememberPassword: false }];
    await open();
    expect($(".discover-join").textContent).toBe("Sign in to Alpha");
    expect(h.checkHealth).toHaveBeenCalledTimes(1);
  });

  it("uses what a newer copy of the list says about the picked server", async () => {
    mount();
    await open();
    cards()[0]!.click();
    tab("mine").click();
    h.servers = [server(A, "Alpha", { certSha256: FP.replaceAll("ab", "cd") })];
    await open();
    $(".discover-join").click();
    expect(matchesListedCert(A, FP)).toBe(false);
  });

  it("opens the sign-in form of a server that is saved already", async () => {
    profiles = [
      { host: A.toUpperCase(), username: "sam", autoConnect: false, rememberPassword: true },
    ];
    mount();
    await open();
    cards()[0]!.click();
    expect($(".discover-join").textContent).toBe("Sign in to Alpha");
    $(".discover-join").click();
    expect(addServer).not.toHaveBeenCalled();
    expect(page.applyInviteLink).not.toHaveBeenCalled();
    expect(page.pickServer).toHaveBeenCalledWith(A.toUpperCase(), "sam", false, true);
    expect(document.activeElement?.id).toBe("password");
    // The saved servers are checked again only once the look has ended: its prompt may come.
    expect(recheck).toHaveBeenCalledOnce();
    expect(answeredLook(A)).toBe(false);
  });
});

describe("the list", () => {
  it("filters by tag and closes a picked server that no longer matches", async () => {
    mount();
    await open();
    cards()[0]!.click();
    const tags = $<HTMLSelectElement>("[data-testid='discover-tag']");
    expect([...tags.options].map((o) => o.value)).toEqual(["", "gaming", "music"]);
    tags.value = "music";
    tags.dispatchEvent(new Event("input", { bubbles: true }));
    expect(cards()).toHaveLength(1);
    expect($(".discover-details").textContent).toBe("Pick a server to see more about it.");
    expect($(".discover-foot").textContent).toContain("1 server.");
  });

  it("says so when it cannot be loaded, and tries again", async () => {
    h.servers = null;
    mount();
    await open();
    expect($(".discover-message").textContent).toBe("The server list could not be loaded.");
    h.servers = [];
    $(".discover-retry").click();
    await settle();
    expect($(".discover-message").textContent).toBe("No servers are listed yet.");
    expect($(".discover-retry").hidden).toBe(true);
  });
});
