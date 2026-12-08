import { describe, it, expect, vi, beforeEach } from "vitest";
import { sendUserJoin } from "../../src/features/voice/joinClick";
import { setChannels } from "../../src/stores/channels.store";
import { voiceStore } from "../../src/stores/voice.store";
import { signInAs } from "../helpers/storeSeeds";
import { readyChannel } from "../helpers/channelVerdicts";

describe("a click on a Join to create channel", () => {
  beforeEach(() => {
    signInAs({ role_ids: [], id: 2, username: "Ann", avatar: null, role: "member" });
    setChannels([
      { ...readyChannel(5, "Join to talk", 0, "voice"), join_to_create: true },
      { ...readyChannel(6, "Ann's room", 1, "voice"), temp_room: true, temp_owner_id: 2 },
      { ...readyChannel(7, "Bob's room", 2, "voice"), temp_room: true, temp_owner_id: 3 },
    ]);
  });

  const inCall = (channelId: number): void =>
    voiceStore.setState((prev) => ({
      ...prev,
      currentChannelId: channelId,
      voiceStatus: "connected",
    }));

  it("sends nothing while the user already sits in their own room", () => {
    inCall(6);
    const ws = { send: vi.fn(() => "id-1") };
    sendUserJoin(ws, 5);
    expect(ws.send).not.toHaveBeenCalled();
  });

  it("is an ordinary join from anywhere else, including someone else's room", () => {
    inCall(7);
    const ws = { send: vi.fn(() => "id-2") };
    sendUserJoin(ws, 5);
    expect(ws.send).toHaveBeenCalledWith({
      type: "voice_join",
      payload: { channel_id: 5, user_initiated: true },
    });
  });
});
