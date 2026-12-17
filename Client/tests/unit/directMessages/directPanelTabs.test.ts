// The Direct panel's three tabs: Chats with pictures, People and the message
// requests inbox, plus what happens to a decision when the panel goes away.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DmRequestListItem } from "@lib/types";
import type { DmRequestPayload } from "@lib/wireVoiceDm";
import { authStore } from "@stores/auth.store";
import { dmStore, type DmChannel } from "@stores/dm.store";
import { membersStore, type Member } from "@stores/members.store";
import { setConnectionStatus } from "@stores/ui.store";
import {
  createDirectPanel,
  type DirectPanel,
} from "../../../src/features/direct-messages/directPanel";
import type { DmFolderOptions } from "../../../src/features/direct-messages/dmFolder";
import type { DispatchApi } from "../../../src/features/connection/dispatchContext";
import {
  messageRequestsStore,
  pendingRequestCount,
  resetMessageRequests,
} from "../../../src/features/message-requests/store";
import { loadRequests } from "../../../src/features/message-requests/sync";
import { handleDmRequest } from "../../../src/features/message-requests/wsHandlers";
import { dmWithUser, resetDmAndUiState } from "../../helpers/dmHarness";

const messageUser = vi.fn<(userId: number) => void>();

function options(): DmFolderOptions {
  return {
    onSelectDm: vi.fn(),
    onNewDm: vi.fn(),
    menu: undefined,
    destinations: {
      people: { build: vi.fn() },
      requests: { build: vi.fn(), pending: pendingRequestCount },
    },
    onOpenView: undefined,
    messageUser,
  };
}

function member(id: number, username: string, status: Member["status"]): Member {
  return { id, username, avatar: null, role: "member", status };
}

function item(id: number): DmRequestListItem {
  return {
    id,
    channel_id: 100 + id,
    sender: { id: 10 + id, username: `stranger${id}`, display_name: `Stranger ${id}`, avatar: "" },
    preview: { message_id: 500 + id, content: `hello ${id}`, timestamp: "2026-09-05 12:00:00" },
    created_at: "2026-09-05 12:00:00",
  };
}

const pendingFrame = (id: number): DmRequestPayload => ({
  ...item(id),
  state: "pending",
  decided_at: null,
});

/** A decision call the test settles by hand. */
function deferredApi() {
  const calls: Array<{ resolve: () => void; signal: AbortSignal | undefined }> = [];
  const getDmChannels = vi.fn().mockResolvedValue({ dm_channels: [] });
  const api = {
    listBlocks: vi.fn().mockResolvedValue({ blocked_user_ids: [] }),
    listDmRequests: vi.fn().mockResolvedValue({ requests: [] }),
    getDmChannels,
    decideDmRequest: vi.fn(
      (_id: number, _decision: string, signal?: AbortSignal) =>
        new Promise<void>((resolve) => {
          calls.push({ resolve, signal });
        }),
    ),
  } as unknown as DispatchApi;
  return { api, calls, getDmChannels };
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const q = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;
const tab = (id: string): HTMLButtonElement =>
  q<HTMLButtonElement>(`[data-testid=deck-direct-tab-${id}]`);
const items = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>("[data-testid=request-item]"),
];

let panel: DirectPanel;
let lifetime: AbortController;

function mount(tabId?: "chats" | "people" | "requests"): void {
  panel = createDirectPanel(options(), {
    lifetime: lifetime.signal,
    ...(tabId !== undefined && { tab: tabId }),
  });
  document.body.appendChild(panel.element);
}

beforeEach(() => {
  resetDmAndUiState();
  resetMessageRequests();
  setConnectionStatus("connected");
  document.body.replaceChildren();
  messageUser.mockReset();
  lifetime = new AbortController();
  authStore.setState((prev) => ({
    ...prev,
    user: { role_ids: [], id: 1, username: "me", avatar: null, role: "member" },
  }));
  membersStore.setState((prev) => ({
    ...prev,
    members: new Map([
      [1, member(1, "me", "online")],
      [2, member(2, "amy", "online")],
      [3, member(3, "bob", "offline")],
    ]),
  }));
  membersStore.flush();
});

afterEach(() => {
  panel.destroy();
  lifetime.abort();
});

describe("tabs", () => {
  it("shows Chats, People and Requests as a tablist and moves between them with arrows", () => {
    mount("chats");
    expect(q("[role=tablist]")).not.toBeNull();
    expect([...document.querySelectorAll("[role=tab]")].map((t) => t.textContent)).toEqual([
      "Chats",
      "People",
      "Requests",
    ]);
    expect(tab("chats").getAttribute("aria-selected")).toBe("true");
    expect(tab("people").getAttribute("tabindex")).toBe("-1");
    tab("chats").focus();
    tab("chats").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(document.activeElement).toBe(tab("people"));
    expect(tab("people").getAttribute("aria-selected")).toBe("true");
    expect(q("#deck-direct-pane-people").hidden).toBe(false);
    expect(q("#deck-direct-pane-chats").hidden).toBe(true);
  });

  it("remembers the last chosen tab for the next panel", () => {
    mount("chats");
    tab("people").click();
    panel.destroy();
    mount();
    expect(panel.tab()).toBe("people");
    tab("chats").click();
  });

  it("badges Requests with the pending count and names it", () => {
    handleDmRequest(pendingFrame(1));
    handleDmRequest(pendingFrame(2));
    messageRequestsStore.flush();
    mount("chats");
    const badge = q("[data-testid=deck-direct-tab-requests-badge]");
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe("2");
    expect(tab("requests").getAttribute("aria-label")).toBe("Requests, 2 waiting");
  });
});

describe("Chats", () => {
  it("draws each conversation's picture with the presence dot on it, and no separate dot", () => {
    dmStore.setState(() => ({ channels: [dmWithUser(1), dmWithUser(2)] satisfies DmChannel[] }));
    dmStore.flush();
    mount("chats");
    const rows = [...document.querySelectorAll<HTMLElement>("[data-testid=dm-entry]")];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.querySelector(".dm-avatar")).not.toBeNull();
      expect(row.querySelector(".dm-avatar .dm-status")).not.toBeNull();
      expect(row.querySelector(".dm-section-status")).toBeNull();
    }
  });
});

describe("People", () => {
  it("lists who is online with counts, switches to All and opens the DM from Message", () => {
    mount("people");
    expect(q("[data-testid=direct-people-chip-online]").textContent).toBe("Online1");
    expect(q("[data-testid=direct-people-chip-all]").textContent).toBe("All2");
    expect(
      [...document.querySelectorAll("[data-user-id]")].map((e) => e.getAttribute("data-user-id")),
    ).toEqual(["2"]);
    q("[data-testid=direct-people-chip-all]").click();
    expect(document.querySelectorAll("[data-user-id]")).toHaveLength(2);
    expect(q("[data-testid=direct-person-2] .mi-status")).not.toBeNull();
    q("[data-testid=direct-person-message-3]").click();
    expect(messageUser).toHaveBeenCalledWith(3);
  });
});

describe("People redraws", () => {
  it("skips redraws while hidden and draws once when the tab is shown", async () => {
    mount("chats");
    const rows = (): number => document.querySelectorAll("[data-user-id]").length;
    membersStore.setState((prev) => ({
      ...prev,
      members: new Map([...prev.members, [4, member(4, "cy", "online")]]),
    }));
    membersStore.flush();
    await new Promise((r) => requestAnimationFrame(() => r(0)));
    expect(rows()).toBe(1);
    tab("people").click();
    expect(rows()).toBe(2);
  });
});

describe("Requests", () => {
  it("loads the inbox on first show, with Accept, Decline, Delete and Block", async () => {
    handleDmRequest(pendingFrame(1));
    messageRequestsStore.flush();
    mount("chats");
    expect(items()).toHaveLength(0);
    tab("requests").click();
    await vi.waitFor(() => expect(items()).toHaveLength(1));
    const row = items()[0]!;
    expect(row.querySelector("[data-testid=request-avatar]")!.textContent).toBe("S");
    expect([...row.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Accept",
      "Decline",
      "Delete…",
      "Block…",
    ]);
    expect(document.querySelector(".requests-intro")).toBeNull();
  });

  // Edge case 2: decided elsewhere while the tab is open.
  it("drops a request decided elsewhere, and its badge count, with no error", async () => {
    handleDmRequest(pendingFrame(1));
    handleDmRequest(pendingFrame(2));
    messageRequestsStore.flush();
    mount("requests");
    await vi.waitFor(() => expect(items()).toHaveLength(2));
    handleDmRequest({ ...pendingFrame(1), state: "accepted", preview: null, decided_at: "x" });
    messageRequestsStore.flush();
    expect(items()).toHaveLength(1);
    expect(q("[data-testid=deck-direct-tab-requests-badge]").textContent).toBe("1");
    expect(document.querySelector("[data-testid=request-error]:not([hidden])")).toBeNull();
    expect(q("[data-testid=requests-outcome]").textContent).toBe("");
  });

  // Edge case 1: the panel closes, or the tab changes, with an Accept in flight.
  it("lets an Accept finish after a tab switch, and shows nothing of it", async () => {
    const { api, calls } = deferredApi();
    await loadRequests(api);
    handleDmRequest(pendingFrame(1));
    messageRequestsStore.flush();
    mount("requests");
    await vi.waitFor(() => expect(items()).toHaveLength(1));
    q("[data-testid=request-accept]").click();
    expect(calls).toHaveLength(1);
    tab("chats").click();
    calls[0]!.resolve();
    await settle();
    messageRequestsStore.flush();
    expect(messageRequestsStore.getState().pending).toHaveLength(0);
    expect(items()).toHaveLength(0);
    expect(document.querySelector("[data-testid=request-error]:not([hidden])")).toBeNull();
  });

  /** The inbox open on one request, its button clicked, the decision call still out. */
  async function decideInFlight(button = "accept"): Promise<{
    calls: ReturnType<typeof deferredApi>["calls"];
    getDmChannels: ReturnType<typeof deferredApi>["getDmChannels"];
    onAccepted: () => void;
  }> {
    const { api, calls, getDmChannels } = deferredApi();
    await loadRequests(api);
    handleDmRequest(pendingFrame(1));
    messageRequestsStore.flush();
    const onAccepted = vi.fn();
    panel = createDirectPanel(options(), {
      lifetime: lifetime.signal,
      tab: "requests",
      onAccepted,
    });
    document.body.appendChild(panel.element);
    await vi.waitFor(() => expect(items()).toHaveLength(1));
    q(`[data-testid=request-${button}]`).focus();
    q(`[data-testid=request-${button}]`).click();
    return { calls, getDmChannels, onAccepted };
  }

  it("says Declined, and keeps the focus in the pane when the only request leaves", async () => {
    const { calls } = await decideInFlight("ignore");
    calls[0]!.resolve();
    await vi.waitFor(() => expect(items()).toHaveLength(0));
    messageRequestsStore.flush();
    expect(q("[data-testid=requests-outcome]").textContent).toBe("Declined Stranger 1's request.");
    expect(q("[data-testid=requests-list]").hidden).toBe(true);
    expect(document.activeElement).toBe(q("[data-testid=deck-direct-requests]"));
  });

  it("lets an Accept finish after the panel closes: the store has the answer, nothing throws", async () => {
    const { calls, getDmChannels, onAccepted } = await decideInFlight();
    const fetches = getDmChannels.mock.calls.length;
    panel.destroy();
    // The call was not cancelled with the panel.
    expect(calls[0]!.signal!.aborted).toBe(false);
    calls[0]!.resolve();
    await settle();
    messageRequestsStore.flush();
    expect(messageRequestsStore.getState().pending).toHaveLength(0);
    expect(onAccepted).not.toHaveBeenCalled();
    expect(document.querySelector("[data-testid=request-item]")).toBeNull();
    // Nothing navigates, but the accepted conversation's row still gets its last message.
    expect(getDmChannels.mock.calls.length).toBe(fetches + 1);
  });

  it("closes the panel's host once an Accept lands", async () => {
    const { calls, onAccepted } = await decideInFlight();
    calls[0]!.resolve();
    await settle();
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });
});
