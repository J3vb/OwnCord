/**
 * A channel_focus over the server's rate budget is applied later, so a message
 * posted between the first page's read and the subscription reaches neither.
 * One tail fetch a moment after the mount picks it up.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { loggerMock } from "../helpers/loggerMock";
vi.mock("@lib/logger", () => loggerMock());

import { addMessage, getChannelMessages, setAroundMessages } from "../../src/stores/messages.store";
import { controllerWith as setup } from "../helpers/messageControllerHarness";
import { resetMessagesState } from "../helpers/storeResets";
import { buildResponse as response, buildBroadcast as broadcast } from "../helpers/messageFactory";

const ids = (): number[] => getChannelMessages(1).map((m) => m.id);
const firstPage = { messages: [12, 11, 10].map((id) => response(id)), has_more: false };

describe("loadMessages: tail catch-up after the channel's focus settles", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMessagesState();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("adds a message the first page missed once the catch-up fires", async () => {
    const getMessages = vi
      .fn()
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce({ messages: [response(13)], has_more: false });
    await setup(getMessages).loadMessages(1, new AbortController().signal);
    expect(ids()).toEqual([10, 11, 12]);

    await vi.advanceTimersByTimeAsync(1_500);

    expect(getMessages).toHaveBeenLastCalledWith(1, { after: 12, limit: 50 }, expect.anything());
    expect(ids()).toEqual([10, 11, 12, 13]);
  });

  it("drops the catch-up when the channel is left before it fires", async () => {
    const mount = new AbortController();
    const getMessages = vi.fn().mockResolvedValueOnce(firstPage);
    await setup(getMessages).loadMessages(1, mount.signal);

    mount.abort();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(getMessages).toHaveBeenCalledTimes(1);
  });

  it("keeps one row for a message that arrives live and in the catch-up", async () => {
    const getMessages = vi
      .fn()
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce({ messages: [response(13), response(14)], has_more: false });
    await setup(getMessages).loadMessages(1, new AbortController().signal);

    addMessage(broadcast(13));
    await vi.advanceTimersByTimeAsync(1_500);
    addMessage(broadcast(14));

    expect(ids()).toEqual([10, 11, 12, 13, 14]);
  });

  it("fetches the latest page for a channel that opened empty", async () => {
    const getMessages = vi
      .fn()
      .mockResolvedValueOnce({ messages: [], has_more: false })
      .mockResolvedValueOnce({ messages: [response(1)], has_more: false });
    await setup(getMessages).loadMessages(1, new AbortController().signal);
    expect(ids()).toEqual([]);

    await vi.advanceTimersByTimeAsync(1_500);

    expect(getMessages).toHaveBeenLastCalledWith(1, { limit: 50 }, expect.anything());
    expect(ids()).toEqual([1]);
  });

  it("leaves a jump made while the catch-up is in flight in place", async () => {
    let answer: ((page: { messages: unknown[]; has_more: boolean }) => void) | undefined;
    const getMessages = vi
      .fn()
      .mockResolvedValueOnce(firstPage)
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await setup(getMessages).loadMessages(1, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_500);

    setAroundMessages(1, [response(2), response(3)], true, true);
    answer?.({ messages: [response(13)], has_more: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(getMessages).toHaveBeenCalledTimes(2);
    expect(ids()).toEqual([2, 3]);
  });
});
