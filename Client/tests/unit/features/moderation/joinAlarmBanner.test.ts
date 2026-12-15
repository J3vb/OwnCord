import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lib/ui/toast", () => ({ showToast: vi.fn() }));
vi.mock("@lib/adminPanel", () => ({ openAdminPanel: vi.fn(() => Promise.resolve()) }));
const perms = vi.hoisted(() => ({ manageServer: true }));
vi.mock("@stores/permissions", () => ({
  currentUserHasPermission: () => perms.manageServer,
}));

import { openAdminPanel } from "@lib/adminPanel";
import { showToast } from "@lib/ui/toast";
import type { Payload } from "../../../../src/features/connection/dispatchContext";
import {
  BANNER_LOCKDOWN_MINUTES,
  startJoinAlarmBanner,
  type JoinAlarmApi,
} from "../../../../src/features/moderation/joinAlarmBanner";
import { dismissJoinAlarm, joinAlarmStore } from "../../../../src/features/moderation/store";
import { handleJoinAlarm } from "../../../../src/features/moderation/wsHandlers";
import { channelsStore } from "@stores/channels.store";

const alarm = (count: number, minutes: number, lockdown = false): Payload<"join_alarm"> => ({
  count,
  minutes,
  lockdown,
});

/** Store notifications land on a microtask. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function mount(api: Partial<JoinAlarmApi> = {}) {
  const root = document.createElement("div");
  const app = document.createElement("div");
  app.className = "app";
  root.append(app);
  document.body.append(root);
  const full: JoinAlarmApi = {
    startLockdown: vi.fn(() => Promise.resolve()),
    getConfig: () => ({ host: "chat.example" }),
    ...api,
  };
  const stop = startJoinAlarmBanner(root, full);
  const q = <T extends HTMLElement>(id: string): T =>
    root.querySelector<T>(`[data-testid="${id}"]`)!;
  return { root, api: full, stop, q };
}

/** A viewer without Manage Server, with an alarm of 12 joins in 5 minutes shown. */
async function mountAlarmWithoutManage() {
  perms.manageServer = false;
  const mounted = mount();
  handleJoinAlarm(alarm(12, 5));
  await settle();
  expect(mounted.q("join-alarm-lockdown").hidden).toBe(true);
  return mounted;
}

describe("the join alarm banner", () => {
  beforeEach(() => {
    perms.manageServer = true;
  });

  afterEach(() => {
    dismissJoinAlarm();
    document.body.replaceChildren();
    vi.clearAllMocks();
  });

  it("stays hidden until an alarm arrives, above the app row", async () => {
    const { root, q } = mount();
    expect(q("join-alarm").hidden).toBe(true);
    expect(root.firstElementChild).toBe(q("join-alarm"));

    handleJoinAlarm(alarm(12, 5));
    await settle();
    expect(q("join-alarm").hidden).toBe(false);
    expect(q("join-alarm").textContent).toContain("12 new members joined in 5 minutes");
    expect(q("join-alarm-lockdown").hidden).toBe(false);
  });

  it("says when the alarm switched the lockdown on, and offers no Lock down", async () => {
    const { q } = mount();
    handleJoinAlarm(alarm(30, 1, true));
    await settle();
    expect(q("join-alarm").textContent).toContain("30 new members joined in 1 minute");
    expect(q("join-alarm").textContent).toContain(
      "Lockdown is on: sign-ups and invite codes are paused.",
    );
    expect(q("join-alarm-lockdown").hidden).toBe(true);
  });

  it("offers Lock down only to Manage Server holders", async () => {
    const { q } = await mountAlarmWithoutManage();
    expect(q("join-alarm-review").hidden).toBe(false);
  });

  it("shows or hides Lock down when the viewer's roles change", async () => {
    const { q } = await mountAlarmWithoutManage();
    perms.manageServer = true;
    const admin = { id: 9, name: "Admin", color: null, permissions: 0x2000000, position: 9 };
    channelsStore.setState((prev) => ({ ...prev, roles: [...prev.roles, admin] }));
    await settle();
    expect(q("join-alarm-lockdown").hidden).toBe(false);
  });

  it("Lock down asks for one hour, then shows the lockdown as on", async () => {
    const { api, q } = mount();
    handleJoinAlarm(alarm(12, 5));
    await settle();
    q<HTMLButtonElement>("join-alarm-lockdown").click();
    // A second click while the first is in flight sends nothing more.
    q<HTMLButtonElement>("join-alarm-lockdown").click();
    await settle();
    expect(api.startLockdown).toHaveBeenCalledTimes(1);
    expect(api.startLockdown).toHaveBeenCalledWith(BANNER_LOCKDOWN_MINUTES, expect.anything());
    expect(BANNER_LOCKDOWN_MINUTES).toBe(60);
    expect(joinAlarmStore.getState()?.lockdown).toBe(true);
    expect(q("join-alarm-lockdown").hidden).toBe(true);
  });

  it("a refused Lock down says so and leaves the alarm as it was", async () => {
    const { q } = mount({ startLockdown: vi.fn(() => Promise.reject(new Error("403"))) });
    handleJoinAlarm(alarm(12, 5));
    await settle();
    q<HTMLButtonElement>("join-alarm-lockdown").click();
    await settle();
    expect(showToast).toHaveBeenCalledWith("Lockdown wasn't turned on. Try again.", "error");
    expect(joinAlarmStore.getState()?.lockdown).toBe(false);
    expect(q("join-alarm-lockdown").hidden).toBe(false);
  });

  it("Review opens the admin panel's Members page; Dismiss hides the banner", async () => {
    const { q } = mount();
    handleJoinAlarm(alarm(12, 5));
    await settle();
    q<HTMLButtonElement>("join-alarm-review").click();
    expect(openAdminPanel).toHaveBeenCalledWith("chat.example", "users");
    q<HTMLButtonElement>("join-alarm-dismiss").click();
    await settle();
    expect(joinAlarmStore.getState()).toBeNull();
    expect(q("join-alarm").hidden).toBe(true);
  });

  it("a later alarm replaces the one showing and is announced again", async () => {
    const { q } = mount();
    handleJoinAlarm(alarm(12, 5));
    await settle();
    handleJoinAlarm(alarm(12, 5));
    await settle();
    const status = q("join-alarm").querySelector('[role="status"]');
    expect(status?.textContent).toBe("12 new members joined in 5 minutes");
    expect(joinAlarmStore.getState()?.id).toBeGreaterThan(1);
  });

  it("its stopper removes it and stops following the store", async () => {
    const { root, stop } = mount();
    stop();
    handleJoinAlarm(alarm(12, 5));
    await settle();
    expect(root.querySelector('[data-testid="join-alarm"]')).toBeNull();
  });
});
