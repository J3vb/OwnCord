/**
 * Pin to Top / Unpin in the channel menu and Pin Conversation / Unpin
 * Conversation in the DM menu: the label follows the live pin state, and the
 * entry is absent on a server without the capability.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachChannelContextMenu } from "../../src/features/channels/sidebar/contextMenu";
import {
  openDmContextMenu,
  type DmMenuConvo,
} from "../../src/features/direct-messages/dmContextMenu";
import {
  applyReadySidebarPins,
  resetSidebarPins,
  setSidebarPinSender,
} from "../../src/stores/sidebarPins.store";
import { uiStore } from "../../src/stores/ui.store";
import { seedOwnerAndAdminRoles, signInAs } from "../helpers/storeSeeds";
import { makeChannel } from "../helpers/channelFactory";
import { contextMenuAt4, useChannelMenuHost } from "../helpers/channelMenuHost";

let container: HTMLDivElement;
let ac: AbortController;
useChannelMenuHost((c, a) => {
  container = c;
  ac = a;
});

const item = (testId: string): HTMLElement | null =>
  document.body.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

beforeEach(() => {
  seedOwnerAndAdminRoles();
  signInAs(
    { role_ids: [], id: 1, username: "tester", avatar: null, role: "owner" },
    { token: "t", serverName: "s", motd: "" },
  );
  uiStore.setState((s) => ({ ...s, connectionStatus: "connected" }));
});
afterEach(() => {
  resetSidebarPins();
  setSidebarPinSender(null);
  document.querySelectorAll(".context-menu").forEach((m) => m.remove());
});

function openChannelMenu(type: "text" | "voice"): void {
  const el = document.createElement("div");
  container.appendChild(el);
  attachChannelContextMenu(el, makeChannel({ id: 12, type }), ac.signal, ac.signal);
  contextMenuAt4(el);
}

describe("the channel menu's pin entry", () => {
  it.each(["text", "voice"] as const)("offers Pin to Top on a %s channel and sends it", (type) => {
    const sender = vi.fn();
    setSidebarPinSender(sender);
    applyReadySidebarPins({ channel_ids: [], rev: 1 }, true);
    openChannelMenu(type);
    const pin = item("ctx-pin-channel");
    expect(pin?.textContent).toContain("Pin to Top");
    pin?.click();
    expect(sender).toHaveBeenCalledWith(12, true);
  });

  it("offers Unpin for a pinned channel", () => {
    const sender = vi.fn();
    setSidebarPinSender(sender);
    applyReadySidebarPins({ channel_ids: [12], rev: 1 }, true);
    openChannelMenu("text");
    const pin = item("ctx-pin-channel");
    expect(pin?.textContent).toContain("Unpin");
    pin?.click();
    expect(sender).toHaveBeenCalledWith(12, false);
  });

  it("hides the entry without the server capability", () => {
    applyReadySidebarPins(undefined, false);
    openChannelMenu("text");
    expect(item("ctx-pin-channel")).toBeNull();
  });
});

const convo = (): DmMenuConvo => ({
  channelId: 100,
  userId: 9,
  username: "Bob",
  isGroup: false,
  unread: false,
  muted: false,
  mutedUntil: null,
});

function openDm(): void {
  openDmContextMenu({
    convo: convo(),
    actions: { onCloseDm: vi.fn() },
    confirmLeave: vi.fn(),
    x: 0,
    y: 0,
    signal: ac.signal,
  });
}

describe("the DM menu's pin entry", () => {
  it("shows Pin Conversation, then Unpin Conversation once pinned", () => {
    const sender = vi.fn();
    setSidebarPinSender(sender);
    applyReadySidebarPins({ channel_ids: [], rev: 1 }, true);
    openDm();
    expect(item("dm-pin-100")?.textContent).toContain("Pin Conversation");
    item("dm-pin-100")?.click();
    expect(sender).toHaveBeenCalledWith(100, true);

    document.querySelectorAll(".context-menu").forEach((m) => m.remove());
    applyReadySidebarPins({ channel_ids: [100], rev: 2 }, true);
    openDm();
    expect(item("dm-pin-100")?.textContent).toContain("Unpin Conversation");
  });

  it("hides the entry without the server capability", () => {
    applyReadySidebarPins(undefined, false);
    openDm();
    expect(item("dm-pin-100")).toBeNull();
    expect(item("dm-close-100")).not.toBeNull();
  });
});
