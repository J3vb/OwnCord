/**
 * The server's per-channel composer verdicts (can_attach, can_bypass_slow_mode): stored from
 * ready and channel_create, kept when a frame omits them, and read ahead of the role's bits.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { Permission } from "@lib/types";
import { addChannel, channelsStore, setChannels, setRoles } from "@stores/channels.store";
import { bypassesSlowMode } from "../../src/stores/permissions";
import { signInAs, resetChannelsState } from "../helpers/storeSeeds";
import { CHANNEL_VERDICTS } from "../helpers/channelVerdicts";

const ME = 1;

function setRole(manage: boolean): void {
  setRoles([
    { id: 1, name: "member", color: null, permissions: manage ? Permission.MANAGE_MESSAGES : 0 },
  ]);
  signInAs(
    { id: ME, username: "me", avatar: null, role: "member", role_ids: [] },
    { token: "t", serverName: null },
  );
}

const base = {
  ...CHANNEL_VERDICTS,
  id: 1,
  name: "help",
  type: "text",
  category: "Text",
  position: 0,
} as const;

describe("composer affordances", () => {
  beforeEach(() => {
    resetChannelsState();
  });

  it("ready stores both verdicts", () => {
    setChannels([{ ...base, can_attach: false, can_bypass_slow_mode: true }]);
    const ch = channelsStore.getState().channels.get(1)!;
    expect([ch.canAttach, ch.canBypassSlowMode]).toEqual([false, true]);
  });

  it("channel_create keeps the verdicts when it omits them and replaces them when it has them", () => {
    setChannels([{ ...base, can_attach: false, can_bypass_slow_mode: true }]);
    addChannel({ ...base });
    let ch = channelsStore.getState().channels.get(1)!;
    expect([ch.canAttach, ch.canBypassSlowMode]).toEqual([false, true]);
    addChannel({ ...base, can_attach: true, can_bypass_slow_mode: false });
    ch = channelsStore.getState().channels.get(1)!;
    expect([ch.canAttach, ch.canBypassSlowMode]).toEqual([true, false]);
  });

  it("an older server's channel stays unknown", () => {
    setChannels([{ ...base }]);
    const ch = channelsStore.getState().channels.get(1)!;
    expect([ch.canAttach, ch.canBypassSlowMode]).toEqual([undefined, undefined]);
  });

  describe("bypassesSlowMode", () => {
    it("follows the channel verdict over the role in both directions", () => {
      setRole(false);
      setChannels([{ ...base, can_bypass_slow_mode: true }]);
      expect(bypassesSlowMode(1)).toBe(true);
      setRole(true);
      setChannels([{ ...base, can_bypass_slow_mode: false }]);
      expect(bypassesSlowMode(1)).toBe(false);
    });

    it("falls back to the role's Manage Messages when the server never said", () => {
      setChannels([{ ...base }]);
      setRole(true);
      expect(bypassesSlowMode(1)).toBe(true);
      setRole(false);
      expect(bypassesSlowMode(1)).toBe(false);
    });
  });
});
