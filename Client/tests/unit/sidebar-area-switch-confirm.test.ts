import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as mocks from "../helpers/sidebarAreaMocks";
import { lightSidebarAreaOpts } from "../helpers/sidebarAreaOpts";
import { expectConsole } from "../helpers/console";

vi.mock("../../src/features/voice/livekitSession", () => mocks.rePinSessionMock());
vi.mock("@lib/net/e2eeCrypto", () => mocks.e2eeCryptoMock());
vi.mock("@lib/presence/profiles", () => mocks.presenceProfilesMock());
vi.mock("../../src/features/voice/UserBar", () => mocks.userBarMock());
vi.mock("../../src/features/voice/VoiceWidget", () => mocks.voiceWidgetMock());
vi.mock("../../src/features/members/MemberList", () => mocks.memberListMock());
const { createQuickSwitchOverlay, switchToServer, dialogFails } = vi.hoisted(() => ({
  createQuickSwitchOverlay: vi.fn(),
  switchToServer: vi.fn(),
  dialogFails: { now: false },
}));
// The question's chunk failing to load, as a test asks.
vi.mock("../../src/features/server-rail/switchConfirmDialog", async (load) => {
  const real = await load<typeof import("../../src/features/server-rail/switchConfirmDialog")>();
  return {
    ...real,
    openServerSwitchConfirm: (...args: Parameters<typeof real.openServerSwitchConfirm>) => {
      if (dialogFails.now) throw new Error("chunk failed to load");
      return real.openServerSwitchConfirm(...args);
    },
  };
});
vi.mock("../../src/features/navigation/QuickSwitchOverlay", () => ({ createQuickSwitchOverlay }));
vi.mock("../../src/features/server-rail/switchServer", () => ({
  switchToServer,
  addServer: vi.fn(),
}));

import { createSidebarArea, type SidebarAreaOptions } from "../../src/pages/main-page/SidebarArea";
import { signInAs } from "../helpers/storeSeeds";
import { voiceStore } from "@stores/voice.store";
import { resetPushOpenRouteForTest, routePushOpen } from "../../src/features/push/pushOpenRoute";

function opts(): SidebarAreaOptions {
  return lightSidebarAreaOpts("a.example");
}

type OnSwitch = (host: string, name: string) => void;

describe("SidebarArea - quick switcher asks before switching", () => {
  let area: ReturnType<typeof createSidebarArea>;
  let torn = false;
  const dialog = () => document.querySelector('[data-testid="server-switch-dialog"]');
  const click = (testId: string) =>
    document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.click();

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    torn = false;
    createQuickSwitchOverlay.mockReturnValue({ mount: vi.fn(), destroy: vi.fn() });
    signInAs(
      { role_ids: [], id: 2, username: "Member", avatar: null, role: "member" },
      { serverName: "Alpha" },
    );
    area = createSidebarArea(opts());
    document.body.appendChild(area.sidebarWrapper);
  });

  afterEach(() => {
    if (!torn) for (const unsub of area.unsubscribers) unsub();
    area.sidebarWrapper.remove();
    localStorage.clear();
  });

  async function pick(host: string, name: string): Promise<void> {
    area.openQuickSwitch();
    await vi.waitFor(() => expect(createQuickSwitchOverlay).toHaveBeenCalled());
    const { onSwitch } = createQuickSwitchOverlay.mock.calls.at(-1)![0] as { onSwitch: OnSwitch };
    onSwitch(host, name);
  }

  it("asks first and switches on Switch", async () => {
    await pick("b.example", "Beta");
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    expect(dialog()?.textContent).toContain("Switch to Beta?");
    expect(switchToServer).not.toHaveBeenCalled();
    click("server-switch-confirm");
    expect(switchToServer).toHaveBeenCalledExactlyOnceWith("b.example");
  });

  it("names the server by its address when it has no name", async () => {
    await pick("b.example", "");
    await vi.waitFor(() => expect(dialog()?.textContent).toContain("Switch to b.example?"));
    click("server-switch-cancel");
    expect(switchToServer).not.toHaveBeenCalled();
  });

  it("switches straight away when the question is turned off", async () => {
    localStorage.setItem("owncord:settings:confirmServerSwitch", "false");
    await pick("b.example", "Beta");
    expect(switchToServer).toHaveBeenCalledExactlyOnceWith("b.example");
    expect(dialog()).toBeNull();
  });

  it("closes the question without switching when the page goes away", async () => {
    await pick("b.example", "Beta");
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    const confirm = document.querySelector<HTMLElement>('[data-testid="server-switch-confirm"]')!;
    for (const unsub of area.unsubscribers) unsub();
    torn = true;
    expect(dialog()).toBeNull();
    confirm.click();
    expect(switchToServer).not.toHaveBeenCalled();
  });
});

describe("SidebarArea - a tap on another server's push notification", () => {
  let area: ReturnType<typeof createSidebarArea>;
  const dialog = () => document.querySelector('[data-testid="server-switch-dialog"]');

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetPushOpenRouteForTest();
    signInAs(
      { role_ids: [], id: 2, username: "Member", avatar: null, role: "member" },
      { serverName: "Alpha" },
    );
    area = createSidebarArea(opts());
    document.body.appendChild(area.sidebarWrapper);
  });

  afterEach(() => {
    for (const unsub of area.unsubscribers) unsub();
    area.sidebarWrapper.remove();
    voiceStore.setState((prev) => ({ ...prev, currentChannelId: null }));
    localStorage.clear();
    resetPushOpenRouteForTest();
    dialogFails.now = false;
  });

  it("switches like picking the server, and ignores a tap for the server already open", () => {
    localStorage.setItem("owncord:settings:confirmServerSwitch", "false");
    routePushOpen("A.example", "Alpha");
    expect(switchToServer).not.toHaveBeenCalled();
    routePushOpen("b.example", "Beta");
    expect(switchToServer).toHaveBeenCalledExactlyOnceWith("b.example");
  });

  it("asks first during a call even with the question turned off", async () => {
    localStorage.setItem("owncord:settings:confirmServerSwitch", "false");
    voiceStore.setState((prev) => ({ ...prev, currentChannelId: 7 }));
    routePushOpen("b.example", "Beta");
    await vi.waitFor(() => expect(dialog()?.textContent).toContain("Switch to Beta?"));
    expect(switchToServer).not.toHaveBeenCalled();
    document.querySelector<HTMLElement>('[data-testid="server-switch-cancel"]')?.click();
    expect(switchToServer).not.toHaveBeenCalled();
  });

  it("switches without the question when it fails to load, but never out of a call", async () => {
    dialogFails.now = true;
    voiceStore.setState((prev) => ({ ...prev, currentChannelId: 7 }));
    routePushOpen("b.example", "Beta");
    await vi.waitFor(() => expectConsole("warn", /Server switch confirm failed to load/));
    expect(switchToServer).not.toHaveBeenCalled();

    voiceStore.setState((prev) => ({ ...prev, currentChannelId: null }));
    routePushOpen("b.example", "Beta");
    await vi.waitFor(() => expect(switchToServer).toHaveBeenCalledExactlyOnceWith("b.example"));
    expectConsole("warn", /Server switch confirm failed to load/);
  });

  it("stops taking taps once the page goes away", () => {
    localStorage.setItem("owncord:settings:confirmServerSwitch", "false");
    for (const unsub of area.unsubscribers) unsub();
    routePushOpen("b.example", "Beta");
    expect(switchToServer).not.toHaveBeenCalled();
  });
});
