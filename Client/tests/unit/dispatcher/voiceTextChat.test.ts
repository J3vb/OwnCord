import { describe, it, expect, vi, afterEach } from "vitest";
import * as dispatcherMocks from "../../helpers/dispatcherMocks";
import { mockShowToast } from "../../helpers/dispatcherMocks";
import { runSessionResets } from "../../../src/lib/net/sessionRegistry";
import {
  channelsStore,
  isTextChatOpen,
  setActiveChannel,
} from "../../../src/stores/channels.store";
import { navigateToChannel } from "../../../src/features/navigation/channelNavigation";
import { rememberLastChannel } from "../../../src/lib/prefs/lastChannel";
import {
  useDispatcherHarness,
  readyEvent,
  readyChannel,
  authOkEvent,
  mock,
} from "../../helpers/dispatcherHarness";

vi.mock("/src/features/notifications/notifications", () => dispatcherMocks.notificationsMock());
vi.mock("../../../src/features/voice/livekitSession", () => dispatcherMocks.livekitSessionMock());
vi.mock("../../../src/features/voice/screenShare", () => dispatcherMocks.screenShareMock());
vi.mock("@lib/ui/toast", () => dispatcherMocks.toastMock());
vi.mock("../../../src/features/connection/identity", () => dispatcherMocks.identityMock());
vi.mock("../../../src/features/connection/dispatchContext", async (importOriginal) =>
  dispatcherMocks.dispatchContextMock(await importOriginal<object>()),
);

const TEXT = 1;
const LOUNGE = 2;
const STAGE = 3;

function readyWithVoice(): void {
  mock.dispatch(
    "ready",
    readyEvent({
      channels: [
        readyChannel({ id: TEXT }),
        readyChannel({ id: LOUNGE, name: "lounge", type: "voice" }),
        readyChannel({ id: STAGE, name: "stage", type: "voice", text_chat: "on" }),
      ],
    }),
  );
}

describe("voice channel text chat switch through the dispatcher", () => {
  useDispatcherHarness();

  afterEach(() => {
    runSessionResets("user");
  });

  it("the server switch closes following voice chats live and leaves an open one", () => {
    mock.dispatch("auth_ok", authOkEvent({ voice_text_chat: { enabled: true } }));
    readyWithVoice();
    navigateToChannel(LOUNGE);
    expect(channelsStore.getState().activeChannelId).toBe(LOUNGE);

    mock.dispatch("voice_text_chat", { enabled: false });
    expect(isTextChatOpen(LOUNGE)).toBe(false);
    // A channel set "on" keeps its chat; a text channel is never affected.
    expect(isTextChatOpen(STAGE)).toBe(true);
    expect(isTextChatOpen(TEXT)).toBe(true);
    expect(channelsStore.getState().activeChannelId).toBe(TEXT);
    expect(mockShowToast).toHaveBeenCalled();

    navigateToChannel(LOUNGE);
    expect(channelsStore.getState().activeChannelId).toBe(TEXT);

    mock.dispatch("voice_text_chat", { enabled: true });
    navigateToChannel(LOUNGE);
    expect(channelsStore.getState().activeChannelId).toBe(LOUNGE);
  });

  it("a client away during the switch follows auth_ok on reconnect", () => {
    readyWithVoice();
    setActiveChannel(LOUNGE);
    mock.dispatch("auth_ok", authOkEvent({ voice_text_chat: { enabled: false } }));
    expect(isTextChatOpen(LOUNGE)).toBe(false);
    expect(channelsStore.getState().activeChannelId).toBe(TEXT);
  });

  it("a cold start does not restore a remembered voice chat that is now off", () => {
    localStorage.clear();
    rememberLastChannel(LOUNGE);
    mock.dispatch("auth_ok", authOkEvent({ voice_text_chat: { enabled: false } }));
    readyWithVoice();
    expect(channelsStore.getState().activeChannelId).toBe(TEXT);
  });

  it("a reconnect leaves a voice chat whose own choice went off while away", () => {
    mock.dispatch("auth_ok", authOkEvent({ voice_text_chat: { enabled: true } }));
    readyWithVoice();
    setActiveChannel(LOUNGE);
    mock.dispatch("auth_ok", authOkEvent({ voice_text_chat: { enabled: true } }));
    mock.dispatch(
      "ready",
      readyEvent({
        channels: [
          readyChannel({ id: TEXT }),
          readyChannel({ id: LOUNGE, name: "lounge", type: "voice", text_chat: "off" }),
        ],
      }),
    );
    expect(channelsStore.getState().activeChannelId).toBe(TEXT);
  });

  it("an older server that states no switch keeps every voice chat open", () => {
    mock.dispatch("auth_ok", authOkEvent());
    readyWithVoice();
    expect(isTextChatOpen(LOUNGE)).toBe(true);
  });

  it("a channel update sets and clears the channel's own choice", () => {
    mock.dispatch("auth_ok", authOkEvent({ voice_text_chat: { enabled: true } }));
    readyWithVoice();
    mock.dispatch("channel_update", { id: LOUNGE, type: "voice", text_chat: "off" });
    expect(isTextChatOpen(LOUNGE)).toBe(false);
    // The update is the whole channel: no choice means it follows the server again.
    mock.dispatch("channel_update", { id: LOUNGE, type: "voice" });
    expect(isTextChatOpen(LOUNGE)).toBe(true);
    // A channel_update without the field on a channel set "on" follows the server too.
    mock.dispatch("voice_text_chat", { enabled: false });
    mock.dispatch("channel_update", { id: STAGE, type: "voice" });
    expect(isTextChatOpen(STAGE)).toBe(false);
  });

  it("follows the server_settings frame and auth_ok's server_settings over the old field", () => {
    mock.dispatch("auth_ok", authOkEvent({ server_settings: { voice_text_chat_enabled: true } }));
    readyWithVoice();
    navigateToChannel(LOUNGE);
    mock.dispatch("server_settings", {
      settings: { voice_text_chat_enabled: false, later_key: 1 },
    });
    expect(isTextChatOpen(LOUNGE)).toBe(false);
    expect(channelsStore.getState().activeChannelId).toBe(TEXT);
    // A value this app cannot use leaves the switch as it is.
    mock.dispatch("server_settings", { settings: { voice_text_chat_enabled: "yes" } });
    expect(isTextChatOpen(LOUNGE)).toBe(false);
    // server_settings wins over the old field on reconnect.
    mock.dispatch(
      "auth_ok",
      authOkEvent({
        server_settings: { voice_text_chat_enabled: true },
        voice_text_chat: { enabled: false },
      }),
    );
    expect(isTextChatOpen(LOUNGE)).toBe(true);
  });
});
