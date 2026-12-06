// A grant drop and a moderator's mute, in either order: the mute stays the moderator's, so its
// release reopens the mic. Split from wsHandlers.test.ts, which holds the other handlers.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { handleVoiceState } from "./wsHandlers";
import { syncSpeak, type SpeakGrantHost } from "./grantSync";
import { voiceStore, joinVoiceChannel, setVoiceStatus } from "../../stores/voice.store";
import {
  resetVoiceHandlerTest,
  socketStub,
  voiceState,
} from "../../../tests/helpers/voiceHandlerFixtures";

vi.mock("./livekitSession", () => ({
  setMuted: vi.fn(),
  setDeafened: vi.fn(),
  leaveVoice: vi.fn(),
  isAutoReconnecting: vi.fn(() => false),
  isVoiceSessionActive: vi.fn(() => false),
  handleParticipantLeft: vi.fn(async () => {}),
  failPendingRejoin: vi.fn(),
  reconcileVideoFlags: vi.fn(),
  resendWatching: vi.fn(),
}));
vi.mock("../../lib/ui/toast", () => ({ showToast: vi.fn() }));
import { setMuted } from "./livekitSession";

beforeEach(resetVoiceHandlerTest);

const deniedRoom = {
  localParticipant: { permissions: { canPublish: false, canPublishSources: [] } },
} as unknown as Parameters<typeof syncSpeak>[0];
const grantHost = (send: ReturnType<typeof vi.fn>): SpeakGrantHost => ({
  getWs: () =>
    ({ getState: () => "connected", send }) as unknown as ReturnType<SpeakGrantHost["getWs"]>,
  getCurrentChannelId: () => 4,
  getPendingMicrophoneRoom: () => null,
  setPendingMicrophoneRoom: () => undefined,
  getOnError: () => null,
});

describe("a grant drop and a moderator mute in either order", () => {
  beforeEach(() => {
    setVoiceStatus("joining");
  });

  it("restores the open mic when the grant dropped before the moderator's mute frame", async () => {
    joinVoiceChannel(4);
    const sent = vi.fn();
    syncSpeak(deniedRoom, grantHost(sent));
    expect(voiceStore.getState().localMuted).toBe(true);
    expect(sent).not.toHaveBeenCalled();

    handleVoiceState(socketStub(), voiceState({ muted: false, server_muted: true }));
    expect(voiceStore.getState().moderatorMuted).toBe(true);

    handleVoiceState(socketStub(), voiceState({ muted: false, server_muted: false }));
    await vi.waitFor(() => expect(setMuted).toHaveBeenCalledWith(false, true));
  });

  it("restores the open mic when the moderator's mute frame came before the grant drop", async () => {
    joinVoiceChannel(4);
    const sent = vi.fn();
    handleVoiceState(socketStub(), voiceState({ muted: false, server_muted: true }));
    expect(voiceStore.getState().moderatorMuted).toBe(true);
    voiceStore.setState((prev) => ({ ...prev, localMuted: true }));
    syncSpeak(deniedRoom, grantHost(sent));
    expect(sent).not.toHaveBeenCalled();
    expect(voiceStore.getState().moderatorMuted).toBe(true);

    handleVoiceState(socketStub(), voiceState({ muted: false, server_muted: false }));
    await vi.waitFor(() => expect(setMuted).toHaveBeenCalledWith(false, true));
  });
});
