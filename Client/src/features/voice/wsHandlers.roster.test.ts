import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./livekitSession", () => ({
  handleParticipantLeft: vi.fn(async () => {}),
  leaveVoice: vi.fn(async () => {}),
  isAutoReconnecting: vi.fn(() => false),
  handleE2EEAnnounce: vi.fn(async () => {}),
}));

import { handleVoiceRoster } from "./wsHandlers";
import { handleE2EEAnnounce } from "./livekitSession";
import { joinVoiceChannel, voiceStore } from "../../stores/voice.store";
import {
  resetVoiceHandlerTest,
  socketStub,
  voiceState,
} from "../../../tests/helpers/voiceHandlerFixtures";
import type { DispatchWs, Payload } from "../connection/dispatchContext";

const ws = (): DispatchWs => socketStub();

const roster = (overrides: Partial<Payload<"voice_roster">>): Payload<"voice_roster"> => ({
  channel_id: 4,
  states: [],
  keys: [],
  watching: [],
  ...overrides,
});

describe("voice_roster", () => {
  beforeEach(() => {
    resetVoiceHandlerTest();
  });

  it("applies every member's state, key and watch set like the single frames", async () => {
    joinVoiceChannel(4);
    const states = Array.from({ length: 300 }, (_, i) =>
      voiceState({ channel_id: 4, user_id: 100 + i, username: `u${i}` }),
    );
    handleVoiceRoster(
      ws(),
      roster({
        states,
        keys: [
          { user_id: 100, public_key: "k100", signature: "s100" },
          { user_id: 101, public_key: "k101", signature: "s101", key_slots: true },
        ],
        watching: [{ user_id: 101, user_ids: [100] }],
      }),
    );
    voiceStore.flush();

    const users = voiceStore.getState().voiceUsers.get(4);
    expect(users?.size).toBe(300);
    expect(voiceStore.getState().peerWatching?.get(101)).toEqual([100]);
    await vi.waitFor(() => expect(handleE2EEAnnounce).toHaveBeenCalledTimes(2));
    expect(handleE2EEAnnounce).toHaveBeenCalledWith(100, "k100", "s100", undefined, {
      videoDecode: undefined,
      keySlots: false,
      boundOffers: false,
    });
  });

  it("reads a list that is not an array as empty", () => {
    joinVoiceChannel(4);
    handleVoiceRoster(ws(), {
      channel_id: 4,
      states: null,
      keys: "x",
      watching: undefined,
    } as unknown as Payload<"voice_roster">);
    voiceStore.flush();

    expect(voiceStore.getState().voiceUsers.get(4)?.size ?? 0).toBe(0);
    expect(handleE2EEAnnounce).not.toHaveBeenCalled();
  });
});
