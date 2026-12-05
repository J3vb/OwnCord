/**
 * Account tab listings (signed-in devices, API tokens) are rebuilt on every
 * reload. A replaced row's listeners must end with the listing they belong to:
 * a listener left on the section's signal keeps the detached row alive until
 * Settings closes, which the long-session soak reads as detached DOM growth.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lib/ui/toast", () => ({ showToast: vi.fn() }));

import { buildSessionsSection } from "../../src/features/settings/AccountSessions";
import type { OwnApiToken, SessionInfo } from "@lib/api";
import { signInAs } from "../helpers/storeSeeds";
import { makeOverlayOptions } from "../helpers/settingsOverlayOptions";

function session(id: number): SessionInfo {
  return {
    id,
    device: "OwnCord-Client/1.4.0",
    ip: "198.51.100.2",
    created_at: "2026-09-20 10:00:00",
    last_used: "2026-09-21 09:00:00",
    is_current: false,
    unseen: false,
  };
}

function token(id: number): OwnApiToken {
  return {
    id,
    label: `token ${id}`,
    created_at: "2026-09-20 10:00:00",
    last_used: null,
  } as OwnApiToken;
}

/** Every listener's signal, keyed by the node it was added to. */
const signalsOn = new Map<EventTarget, AbortSignal[]>();
const realAdd = EventTarget.prototype.addEventListener;

function signalsUnder(rows: readonly Element[]): AbortSignal[] {
  const out: AbortSignal[] = [];
  for (const [target, signals] of signalsOn) {
    if (target instanceof Node && rows.some((r) => r === target || r.contains(target))) {
      out.push(...signals);
    }
  }
  return out;
}

describe("Account tab listings: a replaced row keeps no live listener", () => {
  let ac: AbortController;
  let sessionsChanged: EventTarget;
  let tokensChanged: EventTarget;
  let section: HTMLElement;
  let listing = 0;
  let tokenListing = 0;

  beforeEach(() => {
    signalsOn.clear();
    vi.spyOn(EventTarget.prototype, "addEventListener").mockImplementation(function (
      this: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (typeof options === "object" && options.signal !== undefined) {
        const list = signalsOn.get(this) ?? [];
        list.push(options.signal);
        signalsOn.set(this, list);
      }
      realAdd.call(this, type, listener, options);
    });
    signInAs(
      { role_ids: [], id: 1, username: "alice", avatar: null, role: "member" },
      { serverName: "s" },
    );
    ac = new AbortController();
    sessionsChanged = new EventTarget();
    tokensChanged = new EventTarget();
    listing = 0;
    tokenListing = 0;
    const options = makeOverlayOptions({
      onListSessions: vi.fn(() => {
        listing += 1;
        return Promise.resolve([session(listing * 10 + 1), session(listing * 10 + 2)]);
      }),
      onListApiTokens: vi.fn(() => {
        tokenListing += 1;
        return Promise.resolve([token(tokenListing * 10 + 1)]);
      }),
      onRevokeApiToken: vi.fn().mockResolvedValue(undefined),
    });
    section = buildSessionsSection(options, ac.signal, tokensChanged, sessionsChanged);
    document.body.appendChild(section);
  });

  afterEach(() => {
    ac.abort();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  const rows = (testId: string): HTMLElement[] => [
    ...section.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`),
  ];

  async function listed(testId: string, ids: readonly number[]): Promise<HTMLElement[]> {
    const attr = testId === "session-row" ? "sessionId" : "tokenId";
    await vi.waitFor(() => {
      expect(rows(testId).map((r) => Number(r.dataset[attr]))).toEqual(ids);
    });
    return rows(testId);
  }

  it("ends the old device rows' listeners when the list reloads, and only theirs", async () => {
    const first = await listed("session-row", [11, 12]);
    const firstSignals = signalsUnder(first);
    expect(firstSignals.length).toBeGreaterThan(0);
    expect(firstSignals.some((s) => s.aborted)).toBe(false);

    sessionsChanged.dispatchEvent(new Event("change"));
    const second = await listed("session-row", [21, 22]);

    expect(firstSignals.every((s) => s.aborted)).toBe(true);
    const secondSignals = signalsUnder(second);
    expect(secondSignals.length).toBeGreaterThan(0);
    expect(secondSignals.some((s) => s.aborted)).toBe(false);
    expect(ac.signal.aborted).toBe(false);
  });

  it("ends the old token rows' listeners when the token list reloads", async () => {
    const first = await listed("api-token-row", [11]);
    const firstSignals = signalsUnder(first);
    expect(firstSignals.length).toBeGreaterThan(0);

    tokensChanged.dispatchEvent(new Event("change"));
    const second = await listed("api-token-row", [21]);

    expect(firstSignals.every((s) => s.aborted)).toBe(true);
    expect(signalsUnder(second).some((s) => s.aborted)).toBe(false);
  });

  it("ends the current rows' listeners when the tab closes", async () => {
    const devices = await listed("session-row", [11, 12]);
    const tokens = await listed("api-token-row", [11]);
    const live = signalsUnder([...devices, ...tokens]);
    expect(live.some((s) => s.aborted)).toBe(false);

    ac.abort();

    expect(live.every((s) => s.aborted)).toBe(true);
  });
});
