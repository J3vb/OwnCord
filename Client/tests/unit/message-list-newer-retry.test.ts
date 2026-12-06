/**
 * A failed "load newer" page (below a detached window) shows an inline Retry at
 * the bottom of the list, like the older page's at the top. It sends no
 * toast and does not fire again on its own until the reader presses Retry, the
 * window changes, or a gateway block clears.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { loggerMock } from "../helpers/loggerMock";
vi.mock("@lib/logger", () => loggerMock());

import { createMessageList } from "../../src/features/messaging/MessageList";
import type { MessageListOptions } from "../../src/features/messaging/MessageList";
import { createMessageController } from "../../src/features/messaging/MessageController";
import {
  messagesStore,
  setAroundMessages,
  setMessages,
  isWindowDetached,
} from "@stores/messages.store";
import { hasNewerLoadFailed, setNewerLoadFailed } from "@stores/messagePageFailures";
import { configureGatewayProbe, reportGatewayPage } from "@lib/net/gatewayBlock";
import { runSessionResets } from "@lib/net/sessionRegistry";
import type { MessageResponse } from "@lib/types";
import { makeListOptions, resetStoresAndChannels } from "../helpers/messageListHarness";
import { buildResponse as response } from "../helpers/messageFactory";
import "../helpers/resizeObserverStub";

const CHANNEL_ID = 1;
const NEAR_BOTTOM = 100_000 - 50;

const window10to59 = (): MessageResponse[] =>
  Array.from({ length: 50 }, (_, i) => response(10 + i, { channel_id: CHANNEL_ID }));

const window100to149 = (): MessageResponse[] =>
  Array.from({ length: 50 }, (_, i) => response(100 + i, { channel_id: CHANNEL_ID }));

describe("MessageList: a failed newer page", () => {
  let container: HTMLDivElement;
  let msgList: ReturnType<typeof createMessageList> | null = null;
  let onScrollBottom: ReturnType<typeof vi.fn<() => void | Promise<void>>>;
  let root: HTMLDivElement;
  let scrollHeightDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    resetStoresAndChannels();
    container = document.createElement("div");
    document.body.appendChild(container);
    // The controller's part: a failed fetch leaves the mark in the store.
    onScrollBottom = vi.fn<() => void | Promise<void>>(() => {
      setNewerLoadFailed(CHANNEL_ID, true);
      messagesStore.flush();
      return Promise.resolve();
    });
    scrollHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get: () => 100_000,
    });
    setAroundMessages(CHANNEL_ID, window10to59(), true, true);
    const options: MessageListOptions = makeListOptions({ channelId: CHANNEL_ID, onScrollBottom });
    msgList = createMessageList(options);
    msgList.mount(container);
    root = container.querySelector(".messages-container") as HTMLDivElement;
  });

  afterEach(() => {
    msgList?.destroy?.();
    msgList = null;
    container.remove();
    runSessionResets("user");
    configureGatewayProbe(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (scrollHeightDescriptor) {
      Object.defineProperty(HTMLElement.prototype, "scrollHeight", scrollHeightDescriptor);
    } else {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight;
    }
  });

  const scrollTo = (top: number): void => {
    root.scrollTop = top;
    root.dispatchEvent(new Event("scroll"));
  };
  const failedRow = (): HTMLElement =>
    container.querySelector<HTMLElement>('[data-testid="messages-newer-failed"]')!;
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  it("shows Retry at the bottom and does not fire again on its own, even after the old cooldown", async () => {
    expect(failedRow().hidden).toBe(true);
    scrollTo(NEAR_BOTTOM);
    await settle();
    expect(onScrollBottom).toHaveBeenCalledTimes(1);
    expect(failedRow().hidden).toBe(false);

    const later = performance.now() + 60_000;
    vi.spyOn(performance, "now").mockReturnValue(later);
    scrollTo(NEAR_BOTTOM + 10);
    scrollTo(NEAR_BOTTOM + 20);
    expect(onScrollBottom).toHaveBeenCalledTimes(1);
  });

  it("Retry fires at once and hides the row while the page loads", async () => {
    scrollTo(NEAR_BOTTOM);
    await settle();
    let release!: () => void;
    onScrollBottom.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    container.querySelector<HTMLButtonElement>('[data-testid="messages-newer-retry"]')!.click();
    expect(onScrollBottom).toHaveBeenCalledTimes(2);
    expect(failedRow().hidden).toBe(true);
    release();
  });

  it("a replaced window ends the failure and paging resumes", async () => {
    scrollTo(NEAR_BOTTOM);
    await settle();
    expect(hasNewerLoadFailed(CHANNEL_ID)).toBe(true);
    setAroundMessages(CHANNEL_ID, window100to149(), true, true);
    messagesStore.flush();
    expect(hasNewerLoadFailed(CHANNEL_ID)).toBe(false);
    expect(failedRow().hidden).toBe(true);
    expect(isWindowDetached(CHANNEL_ID)).toBe(true);
  });

  it("a cleared gateway block ends the failure and pages again", async () => {
    vi.useFakeTimers();
    configureGatewayProbe(() => Promise.resolve(true));
    scrollTo(NEAR_BOTTOM);
    await settle();
    expect(onScrollBottom).toHaveBeenCalledTimes(1);

    reportGatewayPage();
    scrollTo(NEAR_BOTTOM + 10);
    expect(onScrollBottom).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(15_000);
    // The cleared block forgot the mark and looked at the reader's position again.
    expect(onScrollBottom).toHaveBeenCalledTimes(2);
  });
});

describe("MessageController: a failed newer page", () => {
  beforeEach(() => {
    resetStoresAndChannels();
  });
  afterEach(() => {
    runSessionResets("user");
  });

  it("marks the failure and shows no toast", async () => {
    const getMessages = vi.fn().mockRejectedValue(new Error("offline"));
    const showError = vi.fn();
    const ctrl = createMessageController({
      api: { getMessages } as unknown as Parameters<typeof createMessageController>[0]["api"],
      showError,
    });
    setAroundMessages(CHANNEL_ID, window10to59(), true, true);
    await ctrl.loadNewerMessages(CHANNEL_ID, new AbortController().signal);
    expect(hasNewerLoadFailed(CHANNEL_ID)).toBe(true);
    expect(showError).not.toHaveBeenCalled();
  });

  it("a replaced window drops a failure that belongs to the old one", async () => {
    let fail!: (err: unknown) => void;
    const getMessages = vi.fn(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const ctrl = createMessageController({
      api: { getMessages } as unknown as Parameters<typeof createMessageController>[0]["api"],
      showError: vi.fn(),
    });
    setAroundMessages(CHANNEL_ID, window10to59(), true, true);
    const pending = ctrl.loadNewerMessages(CHANNEL_ID, new AbortController().signal);
    setMessages(CHANNEL_ID, [response(500, { channel_id: CHANNEL_ID })], false);
    fail(new Error("offline"));
    await pending;
    expect(hasNewerLoadFailed(CHANNEL_ID)).toBe(false);
  });
});
