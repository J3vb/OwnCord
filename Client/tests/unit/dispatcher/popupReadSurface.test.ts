/**
 * The popup chat as a read surface, through the dispatcher: while it is
 * expanded its DM counts no unread for a message the reader sees, a
 * read_state keeps it clear and a full `ready` marks it read; minimised, or
 * with the window blurred, the DM counts as any other.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as dispatcherMocks from "../../helpers/dispatcherMocks";
import {
  dmRow,
  mock,
  readyDm,
  readyEvent,
  setActiveChannel,
  setMeUser,
  useDispatcherHarness,
} from "../../helpers/dispatcherHarness";
import { makePayload } from "../../helpers/chatPayload";
import { dmStore } from "../../../src/stores/dm.store";
import { messagesStore, setMessages } from "../../../src/stores/messages.store";
import { setPopupSurface } from "../../../src/stores/popupSurface";
import { isReadSurface } from "../../../src/stores/threads.store";
import { noteMessageSeen, setMarkReadSender } from "../../../src/stores/readState";
import { notifyIncomingMessage } from "../../../src/features/notifications/notifications";

// The notifier is asserted on; voice is not under test here.
vi.mock("../../../src/features/voice/livekitSession", () => dispatcherMocks.livekitSessionMock());
vi.mock("/src/features/notifications/notifications", () => dispatcherMocks.notificationsMock());

const DM = 50;
const unread = (): number | undefined =>
  dmStore.getState().channels.find((c) => c.channelId === DM)?.unreadCount;

describe("the popup chat's DM as a read surface", () => {
  useDispatcherHarness();
  let hasFocus: ReturnType<typeof vi.spyOn>;
  let reads: Array<[number, number | undefined]>;

  beforeEach(() => {
    hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    reads = [];
    setMarkReadSender((c, m) => reads.push([c, m]));
    setMeUser();
    // The main chat shows a server channel; the popup shows the DM.
    setActiveChannel(1);
    dmStore.setState(() => ({ channels: [dmRow({ unreadCount: 0, lastMessageId: 30 })] }));
  });

  afterEach(() => {
    setPopupSurface(null);
    setMarkReadSender(null);
    hasFocus.mockRestore();
  });

  function message(id: number): void {
    mock.dispatch(
      "chat_message",
      makePayload({ id, channel_id: DM, user: { id: 10, username: "bob", avatar: null } }),
    );
  }

  it("expanded: a message counts no unread", () => {
    setPopupSurface(DM);
    message(31);
    expect(unread()).toBe(0);
    expect(dmStore.getState().channels[0]?.lastMessageId).toBe(31);
  });

  it("minimised: a message counts unread", () => {
    message(31);
    expect(unread()).toBe(1);
  });

  it("expanded in a blurred window: a message counts unread", () => {
    setPopupSurface(DM);
    hasFocus.mockReturnValue(false);
    message(31);
    expect(unread()).toBe(1);
  });

  it("expanded: a read_state for the DM keeps its badge clear, and minimised it applies", () => {
    mock.dispatch("ready", readyEvent({ dm_channels: [readyDm({ last_message_id: 30 })] }));
    setPopupSurface(DM);
    mock.dispatch("read_state", {
      channel_id: DM,
      last_read_message_id: 28,
      unread_count: 2,
      mention_count: 0,
    });
    expect(unread()).toBe(0);
    setPopupSurface(null);
    mock.dispatch("read_state", {
      channel_id: DM,
      last_read_message_id: 29,
      unread_count: 1,
      mention_count: 0,
    });
    expect(unread()).toBe(1);
  });

  it("makes the DM a read surface for its list's read marking only while expanded", () => {
    expect(isReadSurface(DM, 1)).toBe(false);
    setPopupSurface(DM);
    expect(isReadSurface(DM, 1)).toBe(true);
    expect(isReadSurface(51, 1)).toBe(false);
  });

  it("hands every message to the notifier, which decides with the popup's surface", () => {
    setPopupSurface(DM);
    message(31);
    expect(notifyIncomingMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 31 }));
  });

  describe("a full ready", () => {
    const restated = () =>
      readyEvent({
        dm_channels: [readyDm({ last_message_id: 31, last_read_message_id: 20, unread_count: 2 })],
      });

    it("marks the expanded popup's DM read up to what it saw", () => {
      setPopupSurface(DM);
      noteMessageSeen(DM, 31);
      mock.dispatch("ready", restated());
      expect(reads).toEqual([[DM, 31]]);
      expect(unread()).toBe(0);
    });

    it("leaves it unread while the reader is away", () => {
      setPopupSurface(DM);
      noteMessageSeen(DM, 31);
      hasFocus.mockReturnValue(false);
      mock.dispatch("ready", restated());
      expect(reads).toEqual([]);
      expect(unread()).toBe(2);
    });

    it("leaves a minimised popup's DM unread", () => {
      mock.dispatch("ready", restated());
      expect(reads).toEqual([]);
      expect(unread()).toBe(2);
    });

    it("with a view over the main chat, a later ready drops the windows so the expanded popup reloads its DM", () => {
      const loaded = (): boolean => messagesStore.getState().loadedChannels.has(DM);
      mock.dispatch("ready", restated());
      setActiveChannel(null);
      setMessages(DM, [], false);
      mock.dispatch("ready", restated());
      // Minimised, nothing would reload it, so the window stays.
      expect(loaded()).toBe(true);
      setPopupSurface(DM);
      mock.dispatch("ready", restated());
      expect(loaded()).toBe(false);
    });
  });
});
