/**
 * Discover in the Android app: a page over the connect page. Back leaves one step at a time (the
 * filters, a server's details, the page), and Join closes all of it. The two edge cases: switching
 * the setting off, and the connect page ending, while the page is open.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guarded, pressBack, settle } from "../helpers/backNav";
import {
  directory,
  HOST_A,
  HOST_B,
  listedServer,
  serverListMock,
} from "../helpers/discoverServers";

vi.mock("../../src/features/discovery/serverList", (original) => serverListMock(original));

import { SessionScope } from "@lib/net/sessionScope";
import { savePref } from "@lib/prefs/preferences";
import { mountDiscover } from "../../src/app/discoverPage";
import { SHOW_DISCOVERY_PREF } from "../../src/features/discovery/discoveryPref";
import type { DiscoverServer } from "../../src/features/discovery/serverList";

let app: HTMLDivElement;
let owner: SessionScope;
const signIn = { pickServer: vi.fn(), applyInviteLink: vi.fn() };
const checkHealth = vi.fn(() => Promise.resolve(true));

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const page = () => $(".discover-page");
const cards = () => [...document.querySelectorAll<HTMLElement>(".discover-card")];
const lookingAt = () => page()!.classList.contains("discover-picked");
const sheet = () => $("[data-testid='discover-filter-sheet']");

const mount = () =>
  mountDiscover(app, owner, {
    page: signIn,
    addServer: vi.fn(),
    recheck: vi.fn(),
    checkHealth,
    getProfiles: () => [],
  });

async function open(): Promise<void> {
  $("[data-testid='discover-browse']")!.click();
  await settle();
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  app = document.createElement("div");
  app.innerHTML = `<div class="connect-page"><div class="server-panel">
    <div class="server-list"></div></div><div class="form-panel"><input id="username"></div></div>`;
  document.body.append(app);
  owner = new SessionScope({ host: "", generation: 0 });
  directory.servers = [
    listedServer(HOST_A, "Alpha"),
    listedServer(HOST_B, "Beta", { tags: ["music"] }),
  ];
});
afterEach(async () => {
  owner.dispose();
  await settle();
  document.body.replaceChildren();
});

describe("the page", () => {
  it("downloads nothing until it is opened, and steps back out one layer at a time", async () => {
    mount();
    expect(page()).toBeNull();
    await open();
    expect(page()!.getAttribute("role")).toBe("dialog");
    expect(checkHealth).not.toHaveBeenCalled();

    cards()[0]!.click();
    expect(lookingAt()).toBe(true);
    expect(document.activeElement?.className).toContain("discover-details");
    await pressBack();
    expect(lookingAt()).toBe(false);
    expect(document.activeElement).toBe(cards()[0]);

    cards()[1]!.click();
    $(".discover-page-back")!.click();
    expect(lookingAt()).toBe(false);
    page()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await settle();
    expect(page()).toBeNull();
    expect(guarded()).toBe(false);
  });

  it("goes away with the setting, also while a server is being looked at", async () => {
    const { browse } = mount();
    await open();
    cards()[0]!.click();
    savePref(SHOW_DISCOVERY_PREF, false);
    await settle();
    expect(page()).toBeNull();
    expect($(".discover-browse")).toBeNull();
    expect(browse()).toBeNull();
    expect(guarded()).toBe(false);
  });

  it("closes on Join and fills the sign-up form", async () => {
    mount();
    await open();
    cards()[0]!.click();
    $(".discover-join")!.click();
    await settle();
    expect(page()).toBeNull();
    expect(signIn.pickServer).toHaveBeenCalledWith(HOST_A, undefined, false, false);
    expect(signIn.applyInviteLink).toHaveBeenCalledWith("", HOST_A);
    expect(guarded()).toBe(false);
  });

  it("gives Back up when the connect page ends under it", async () => {
    mount();
    await open();
    cards()[0]!.click();
    owner.dispose();
    await settle();
    expect(page()).toBeNull();
    expect(guarded()).toBe(false);
  });

  it("closes for an invite link", async () => {
    const { leave } = mount();
    await open();
    leave();
    expect(page()).toBeNull();
  });
});

describe("the filters", () => {
  it("open in a sheet and say on their button how many are chosen", async () => {
    mount();
    await open();
    const button = $("[data-testid='discover-filters']")!;
    button.click();
    const tag = sheet()!.querySelector<HTMLSelectElement>("[data-testid='discover-tag']")!;
    tag.value = "music";
    tag.dispatchEvent(new Event("input", { bubbles: true }));
    expect(cards()).toHaveLength(1);
    expect(button.textContent).toBe("Filters (1)");
    await pressBack();
    expect(sheet()).toBeNull();
    expect(page()).not.toBeNull();
  });

  it("closes the details of a server that a new copy of the list no longer has", async () => {
    const { browse } = mount();
    await open();
    $(".discover-page-back")!.click();
    let arrive: (servers: DiscoverServer[]) => void = () => {};
    directory.servers = new Promise((resolve) => (arrive = resolve));
    browse()!();
    cards()[0]!.click();
    expect(lookingAt()).toBe(true);
    arrive([listedServer(HOST_B, "Beta")]);
    await settle();
    expect(cards()).toHaveLength(1);
    expect(lookingAt()).toBe(false);
    expect(document.activeElement).toBe($(".discover-page-back"));
  });
});
