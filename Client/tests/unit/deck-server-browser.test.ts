/**
 * The Command Deck server browser on the connect page: a view over today's
 * server rows that reads only their data attributes. Each case builds a real
 * ServerPanel inside a connect page root and drives it through its API, as the
 * health checks do. The C1 cases go through the connect route's own gate.
 *
 * The two edge cases: health results that arrive before the module loads show
 * in the Info panel at once; and an update for a row that is not selected (or
 * for the other profile on a shared host) does not redraw the Info panel.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loggerMock } from "../helpers/loggerMock";
import { useClassic, useDeckDesktop } from "../helpers/layoutMatrix";
import { usePhone } from "../helpers/phoneMedia";
import type { HealthStatus } from "@lib/presence/profiles";

vi.mock("@lib/logger", () => loggerMock());
vi.mock("../../src/features/connection/credentials", () => ({
  loadCredential: vi.fn().mockResolvedValue(null),
  deleteCredential: vi.fn(),
  loginWithSavedPassword: vi.fn(),
  readRelayedLogin: vi.fn(),
}));

// The connect route's collaborators: the page is a stand-in whose mount puts a
// real server panel under the app element, so the route's gate decides alone.
const route = vi.hoisted(() => ({ profiles: [] as unknown[] }));
vi.mock("@lib/text/safeRender", async () => {
  const { createServerPanel } = await import("../../src/features/connection/ServerPanel");
  return {
    safeMount: (_page: unknown, appEl: HTMLElement) => {
      const root = document.createElement("div");
      root.className = "connect-page";
      const signal = new AbortController().signal;
      const opts = { signal, onServerClick: () => {}, onCredentialLoaded: () => {} };
      root.append(createServerPanel(opts, route.profiles as never).element);
      appEl.append(root);
    },
  };
});
vi.mock("@pages/ConnectPage", () => ({ createConnectPage: () => ({ destroy: () => {} }) }));
vi.mock("../../src/app/autoLogin", () => ({ createAutoLogin: () => Array(4).fill(() => {}) }));
vi.mock("../../src/app/connectProfiles", () => ({
  createConnectProfiles: () => [() => route.profiles, ...Array(3).fill(() => {})],
}));
vi.mock("../../src/app/healthSchedule", () => ({ scheduleHealthChecks: () => {} }));
vi.mock("../../src/app/serverHealth", () => ({
  checkHealth: vi.fn(),
  runHealthChecks: () => {},
}));

import { createServerPanel, type SimpleProfile } from "../../src/features/connection/ServerPanel";
import {
  compatLabel,
  healthLabel,
  mountDeckServerBrowser,
  stampRows,
} from "../../src/features/connection/deckServerBrowser";
import { renderConnect } from "../../src/app/connectRoute";
import type { ApiClient } from "@lib/api";
import type { ProfileManager } from "@lib/presence/profiles";
import type { RenderRecovery } from "@lib/text/safeRender";

const saved = (id: string, name: string, host: string, extra: object = {}): SimpleProfile =>
  ({
    id,
    name,
    host,
    username: `user-${id}`,
    autoConnect: false,
    rememberPassword: false,
    color: "#5865F2",
    lastConnected: null,
    ...extra,
  }) as unknown as SimpleProfile;

const health = (status: HealthStatus["status"], latencyMs: number | null = null, online = 3) => ({
  status,
  latencyMs,
  version: null,
  onlineUsers: status === "offline" ? null : online,
});

const A = "a.example:8443";
const B = "b.example:8443";
const C = "c.example:8443";

const owners: AbortController[] = [];
let root: HTMLDivElement;

function page(profiles: readonly SimpleProfile[]) {
  const owner = new AbortController();
  owners.push(owner);
  const onToggleAutoLogin = vi.fn();
  const onServerClick = vi.fn();
  const panel = createServerPanel(
    {
      signal: owner.signal,
      onServerClick,
      onCredentialLoaded: vi.fn(),
      onDeleteProfile: vi.fn(),
      onToggleAutoLogin,
    },
    profiles,
  );
  root.append(panel.element);
  let current = profiles;
  const mount = (): void => mountDeckServerBrowser(document.body, owner.signal, () => current);
  // A refresh renders the list the route's getter then returns, as the page does.
  const render = (next: readonly SimpleProfile[]): void => {
    current = next;
    panel.renderProfiles(next);
  };
  return { panel, mount, render, onToggleAutoLogin, onServerClick };
}

const rowEl = (host: string, n = 0) =>
  root.querySelectorAll<HTMLElement>(`.server-item[data-host='${host}']`)[n]!;
const infoTitle = () => root.querySelector(".deck-srv-info h3")?.textContent;
const infoText = () => root.querySelector(".deck-srv-pairs")?.textContent ?? "";
const pairs = () =>
  [...root.querySelectorAll(".deck-srv-pairs dt")].map((dt) => [
    dt.textContent,
    dt.nextElementSibling?.textContent,
  ]);
/** The browser hears the panel's reports through a MutationObserver, on a microtask. */
const settle = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};
const barText = () => root.querySelector(".deck-login-bar")?.textContent ?? "";

beforeEach(() => {
  root = document.createElement("div");
  root.className = "connect-page";
  document.body.append(root);
  route.profiles = [saved("p1", "Alpha", A)];
});

afterEach(() => {
  for (const owner of owners.splice(0)) owner.abort();
  root.remove();
  document.body.replaceChildren();
  useClassic();
  vi.unstubAllGlobals();
});

describe("mountDeckServerBrowser", () => {
  it("results that arrive before the module loads show in the Info panel", async () => {
    const p = page([saved("p1", "Alpha", A), saved("p2", "Beta", B)]);
    p.panel.updateHealthStatus(A, health("online", 30, 6));
    p.panel.updateCompatibility(A, "compatible");
    p.panel.updateHealthStatus(B, health("offline"));
    await settle();
    p.mount();
    expect(root.classList.contains("deck-login")).toBe(true);
    expect(infoTitle()).toBe("Info · Alpha");
    expect(infoText()).toContain("Reachable · 30 ms");
    expect(infoText()).toContain("6 online");
    expect(infoText()).toContain("Compatible");
    expect(barText()).toContain("1 of 2 servers reachable");
    expect(rowEl(A).querySelector(".deck-srv-ping")?.textContent).toBe("30 ms");
    expect(rowEl(B).querySelector(".deck-srv-ping")?.textContent).toBe("Unreachable");
  });

  it("the first row shows before any click, and a click moves the Info panel", () => {
    const p = page([saved("p1", "Alpha", A), saved("p2", "Beta", B)]);
    p.mount();
    expect(infoTitle()).toBe("Info · Alpha");
    rowEl(B).click();
    expect(infoTitle()).toBe("Info · Beta");
    rowEl(A).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(infoTitle()).toBe("Info · Alpha");
  });

  it("an update for another row does not redraw", async () => {
    const p = page([saved("p1", "Alpha", A), saved("p2", "Beta", B)]);
    p.mount();
    const firstDd = root.querySelector(".deck-srv-pairs dd");
    p.panel.updateHealthStatus(B, health("online", 12));
    await settle();
    expect(root.querySelector(".deck-srv-pairs dd")).toBe(firstDd);
    expect(barText()).toContain("1 of 1 servers reachable");
    p.panel.updateHealthStatus(A, health("slow", 900));
    await settle();
    expect(root.querySelector(".deck-srv-pairs dd")).not.toBe(firstDd);
    expect(infoText()).toContain("Reachable, slow · 900 ms");
  });

  it("two profiles on one host keep their own Info", async () => {
    const p = page([
      saved("p1", "Main", A, { rememberPassword: true }),
      saved("p2", "Alt", A, { autoConnect: true }),
    ]);
    p.mount();
    rowEl(A, 1).click();
    expect(infoTitle()).toBe("Info · Alt");
    p.panel.updateHealthStatus(A, health("online", 20));
    await settle();
    expect(infoTitle()).toBe("Info · Alt");
    expect(pairs()).toContainEqual(["Remember password", "Off"]);
    expect(pairs()).toContainEqual(["Auto connect", "On"]);
    rowEl(A, 0).click();
    expect(pairs()).toContainEqual(["Remember password", "On"]);
    expect(pairs()).toContainEqual(["Auto connect", "Off"]);
  });

  it("each of the four health states has its label", async () => {
    expect(["online", "slow", "offline", "checking"].map(healthLabel)).toEqual([
      "Reachable",
      "Reachable, slow",
      "Unreachable",
      "Checking...",
    ]);
    expect(healthLabel(undefined)).toBe("Checking...");
    const p = page([saved("p1", "Alpha", A)]);
    p.mount();
    for (const status of ["online", "slow", "offline", "checking"] as const) {
      p.panel.updateHealthStatus(A, health(status, status === "slow" ? 700 : null));
      await settle();
      expect(pairs()[0]![1]).toContain(healthLabel(status));
      expect(root.querySelector(".deck-srv-pairs dd .srv-status-dot")?.classList).toContain(status);
    }
  });

  it("checking rows are left out of M", async () => {
    const p = page([saved("p1", "Alpha", A), saved("p2", "Beta", B), saved("p3", "Gamma", C)]);
    p.mount();
    expect(barText()).toContain("0 of 0 servers reachable");
    p.panel.updateHealthStatus(A, health("checking"));
    p.panel.updateHealthStatus(B, health("online", 10));
    p.panel.updateHealthStatus(C, health("offline"));
    await settle();
    expect(barText()).toContain("1 of 2 servers reachable");
  });

  it("four Compatibility labels, and no version row", async () => {
    expect(
      (["compatible", "client-older", "server-older", "unreachable"] as const).map(compatLabel),
    ).toEqual(["Compatible", "Needs app update", "Needs server update", "Unknown"]);
    const p = page([saved("p1", "Alpha", A)]);
    p.mount();
    p.panel.updateHealthStatus(A, health("online", 10));
    p.panel.updateCompatibility(A, "client-older");
    await settle();
    expect(pairs()).toContainEqual(["Compatibility", "Needs app update"]);
    expect(infoText().toLowerCase()).not.toContain("version");
  });

  it("a synthetic row has no sign-in lines; the bar names the newest connection", () => {
    const p = page([
      { name: "Local", host: A, synthetic: true },
      saved("p2", "Beta", B, { lastConnected: "2026-11-27T12:00:00.000Z" }),
      saved("p3", "Gamma", C, { lastConnected: "2026-11-20T12:00:00.000Z" }),
    ]);
    p.mount();
    expect(infoTitle()).toBe("Info · Local");
    expect(pairs().map(([label]) => label)).toEqual(["Status", "Compatibility"]);
    expect(barText()).toContain("Last connected: Beta, Nov 27");
    expect(rowEl(A).querySelector(".deck-srv-last")?.textContent).toBe("Never");
  });

  it("a page torn down before the module loads is left as it is", () => {
    const p = page([saved("p1", "Alpha", A)]);
    owners[0]!.abort();
    p.mount();
    expect(root.classList.contains("deck-login")).toBe(false);
  });

  it("row buttons stay visible and work", async () => {
    const p = page([saved("p1", "Alpha", A), saved("p2", "Beta", B)]);
    p.mount();
    const toggle = rowEl(B).querySelector<HTMLButtonElement>(".srv-btn.auto-login")!;
    expect(rowEl(B).querySelector(".srv-btn.danger")).not.toBeNull();
    toggle.click();
    expect(p.onToggleAutoLogin).toHaveBeenCalledWith("p2", true);
    rowEl(B).click();
    expect(p.onServerClick).toHaveBeenCalledWith(B, "user-p2", false, false);
    // A re-render (the toggle's refresh) rebuilds the rows; the browser follows.
    p.render([saved("p1", "Alpha", A), saved("p2", "Beta", B, { autoConnect: true })]);
    await settle();
    expect(rowEl(B).querySelector(".deck-srv-last")).not.toBeNull();
    expect(rowEl(B).dataset.auto).toBe("true");
    expect(root.querySelectorAll(".deck-srv-head")).toHaveLength(1);
  });

  it("a same-host reorder stamps by id; the placeholder row by its place and host", () => {
    const p = page([
      saved("p1", "Main", A, { rememberPassword: true }),
      saved("p2", "Alt", A, { autoConnect: true }),
    ]);
    p.mount();
    const [main, alt] = [rowEl(A, 0), rowEl(A, 1)];
    // The list the getter returns has the two profiles the other way round.
    stampRows(
      [main, alt],
      [
        saved("p2", "Alt", A, { autoConnect: true }),
        saved("p1", "Main", A, { rememberPassword: true }),
      ],
    );
    expect(main.dataset).toMatchObject({ profileId: "p1", remember: "true", auto: "false" });
    expect(alt.dataset).toMatchObject({ profileId: "p2", remember: "false", auto: "true" });

    const placeholder = document.createElement("div");
    placeholder.dataset.host = B;
    stampRows([placeholder], [saved("p9", "Other", C, { lastConnected: "2026-11-27T12:00:00Z" })]);
    expect(placeholder.dataset.last).toBeUndefined();
    stampRows([placeholder], [{ name: "Local", host: B, synthetic: true }]);
    expect({ ...placeholder.dataset }).toEqual({ host: B });
  });

  it("toggling auto-login on another row keeps Info on the server in the form", async () => {
    const p = page([saved("p1", "Alpha", A), saved("p2", "Beta", B)]);
    const host = document.createElement("input");
    host.id = "host";
    root.append(host);
    p.mount();
    rowEl(B).click();
    host.value = B;
    expect(infoTitle()).toBe("Info · Beta");
    rowEl(A).querySelector<HTMLButtonElement>(".srv-btn.auto-login")!.click();
    // The page's refresh after the toggle rebuilds the rows with no selection.
    p.render([saved("p1", "Alpha", A, { autoConnect: true }), saved("p2", "Beta", B)]);
    await settle();
    expect(root.querySelector(".server-item.active")).toBeNull();
    expect(infoTitle()).toBe("Info · Beta");
    expect(pairs()).toContainEqual(["Auto connect", "Off"]);
  });

  it("with no form host, a rebuild keeps the row last shown", async () => {
    const p = page([saved("p1", "Alpha", A), saved("p2", "Beta", B)]);
    p.mount();
    rowEl(B).click();
    p.render([saved("p1", "Alpha", A), saved("p2", "Beta", B)]);
    await settle();
    expect(infoTitle()).toBe("Info · Beta");
  });

  it("the ping and last connected cells are hidden from assistive tech", () => {
    page([saved("p1", "Alpha", A)]).mount();
    for (const cls of [".deck-srv-ping", ".deck-srv-last"]) {
      expect(rowEl(A).querySelector(cls)?.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("no rows (portal): nothing mounts", () => {
    const form = document.createElement("form");
    root.append(form);
    mountDeckServerBrowser(document.body, new AbortController().signal, () => []);
    expect(root.classList.contains("deck-login")).toBe(false);
    expect(root.children).toHaveLength(1);
  });
});

describe("the connect route's gate", () => {
  const appEl = document.createElement("div");
  const routes: Array<{ destroy(): void }> = [];
  const open = async (): Promise<void> => {
    document.body.append(appEl);
    const [handle] = renderConnect(
      {} as ApiClient,
      { getAll: () => [] } as unknown as ProfileManager,
      appEl,
      {} as RenderRecovery,
      () => null,
    );
    routes.push(handle);
    await vi.dynamicImportSettled();
  };

  afterEach(() => {
    for (const r of routes.splice(0)) r.destroy();
    appEl.replaceChildren();
  });

  it("Deck desktop mounts the browser", async () => {
    useDeckDesktop();
    await open();
    expect(appEl.querySelector(".connect-page.deck-login .deck-srv-info")).not.toBeNull();
  });

  it("Classic creates nothing new", async () => {
    useClassic();
    await open();
    expect(appEl.querySelector(".deck-login, .deck-srv-head, .deck-srv-info")).toBeNull();
    expect(appEl.querySelector(".server-item")).not.toBeNull();
  });

  it("Deck phone shows nothing new", async () => {
    useDeckDesktop();
    usePhone();
    await open();
    expect(appEl.querySelector(".deck-login, .deck-srv-head, .deck-srv-info")).toBeNull();
    expect(appEl.querySelector(".server-item")).not.toBeNull();
  });
});
