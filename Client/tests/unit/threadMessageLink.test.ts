/** A link to a message inside a thread or forum post opens that thread, not "channel unavailable". */
import { beforeEach, describe, expect, it, vi } from "vitest";

const toasts: string[] = [];
vi.mock("@lib/ui/toast", () => ({
  showToast: (msg: string) => {
    toasts.push(msg);
  },
  initToast: vi.fn(),
}));
const requestOpenThread = vi.hoisted(() => vi.fn((): boolean => true));
vi.mock("../../src/features/threads/threadNavigation", () => ({ requestOpenThread }));

import { createMessageJumper } from "../../src/features/messaging/MessageJump";
import { findChannelById } from "../../src/features/navigation/channelNavigation";
import { withThreadsStore } from "@stores/threadsLoader";
import { resetThreadsStore, upsertThread } from "@stores/threads.store";
import { ApiClientError, type ApiClient } from "@lib/api";
import { getThread } from "@stores/threads.store";
import { resetGateStores, setChannel } from "../helpers/message-actions-fixtures";
import { makeThread } from "../helpers/thread-fixtures";

const PARENT = 1;
const THREAD = 91;

beforeEach(async () => {
  resetGateStores();
  resetThreadsStore();
  setChannel({ id: PARENT });
  toasts.length = 0;
  requestOpenThread.mockClear();
  // The store loads on first need, as it does once a thread has been seen.
  await new Promise<void>((done) => withThreadsStore(() => done()));
  upsertThread(makeThread({ id: THREAD, parent_id: PARENT, name: "Release plan" }));
});

describe("a message link into a thread", () => {
  it("resolves the thread as a place a link can point to", () => {
    expect(findChannelById(THREAD)).toEqual({ id: THREAD, name: "Release plan", isDm: false });
    expect(findChannelById(404)).toBeNull();
  });

  it("opens the thread's panel at the message instead of toasting", async () => {
    const jumper = createMessageJumper({
      api: {} as ApiClient,
      getChannelCtrl: () => null,
      nextFrame: async () => {},
    });
    expect(await jumper.jumpTo(THREAD, 555)).toBe(true);
    expect(requestOpenThread).toHaveBeenCalledWith(THREAD, PARENT, 555);
    expect(toasts).toEqual([]);
  });

  it("says so and returns false when the thread's parent is not visible", async () => {
    requestOpenThread.mockReturnValueOnce(false);
    const jumper = createMessageJumper({
      api: {} as ApiClient,
      getChannelCtrl: () => null,
      nextFrame: async () => {},
    });
    expect(await jumper.jumpTo(THREAD, 555)).toBe(false);
    expect(toasts).toEqual(["That channel isn't available"]);
  });

  it("still says the channel is unavailable for an id that is neither", async () => {
    const jumper = createMessageJumper({
      api: {} as ApiClient,
      getChannelCtrl: () => null,
      nextFrame: async () => {},
    });
    expect(await jumper.jumpTo(404, 1)).toBe(false);
    expect(requestOpenThread).not.toHaveBeenCalled();
    expect(toasts).toHaveLength(1);
  });

  describe("a thread no store knows", () => {
    const UNKNOWN = 77;
    const jumperWith = (getThreadCall: () => Promise<unknown>) =>
      createMessageJumper({
        api: { getThread: getThreadCall } as unknown as ApiClient,
        getChannelCtrl: () => null,
        nextFrame: async () => {},
      });

    it("is fetched, recorded and opened at the message", async () => {
      const thread = makeThread({ id: UNKNOWN, parent_id: PARENT, name: "Cold" });
      const jumper = jumperWith(() => Promise.resolve(thread));
      expect(await jumper.jumpTo(UNKNOWN, 5)).toBe(true);
      expect(getThread(UNKNOWN)?.name).toBe("Cold");
      expect(requestOpenThread).toHaveBeenCalledWith(UNKNOWN, PARENT, 5);
      expect(toasts).toEqual([]);
    });

    it("says it no longer exists when the server answers 404", async () => {
      const jumper = jumperWith(() =>
        Promise.reject(new ApiClientError(404, "NOT_FOUND", "thread not found")),
      );
      expect(await jumper.jumpTo(UNKNOWN, 5)).toBe(false);
      expect(requestOpenThread).not.toHaveBeenCalled();
      expect(toasts).toEqual(["That thread no longer exists"]);
    });

    it("ignores an answer that lands after a newer jump", async () => {
      let answer: (t: unknown) => void = () => {};
      const slow = jumperWith(() => new Promise((resolve) => (answer = resolve)));
      const first = slow.jumpTo(UNKNOWN, 5);
      expect(await slow.jumpTo(THREAD, 6)).toBe(true);
      requestOpenThread.mockClear();
      answer(makeThread({ id: UNKNOWN, parent_id: PARENT }));
      expect(await first).toBe(false);
      expect(requestOpenThread).not.toHaveBeenCalled();
      expect(toasts).toEqual([]);
    });
  });
});
