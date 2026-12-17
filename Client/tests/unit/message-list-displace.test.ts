/**
 * One mounted message list per channel (listSurfaces): a list that can be
 * displaced (the popup's) is torn down by the next list mounted for its
 * channel, before that list reads the channel's per-channel state. Without it
 * the late destroy would mark the live tail "in view" over the new list's own
 * flag, and live arrivals would count as seen while the reader sits above.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const order = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("../../src/features/messaging/message-list/readingPositions", async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import("../../src/features/messaging/message-list/readingPositions")
    >();
  return {
    ...real,
    takeReadingPosition: (channelId: number) => {
      order.calls.push(`take:${channelId}`);
      return real.takeReadingPosition(channelId);
    },
  };
});

import { createMessageList } from "../../src/features/messaging/MessageList";
import { isListSurfaceHeld } from "../../src/features/messaging/listSurfaces";
import { isChannelAway } from "../../src/stores/readState";
import {
  makeListOptions,
  makeMessage,
  resetStoresAndChannels,
  setMessagesFlushed,
  stubScrollHeight,
} from "../helpers/messageListHarness";
import "../helpers/resizeObserverStub";

const CHANNEL_ID = 1;
const HEIGHT = 100_000;

type List = ReturnType<typeof createMessageList>;

describe("MessageList: one list per channel", () => {
  let popupBox: HTMLDivElement;
  let mainBox: HTMLDivElement;
  let popup: List | null;
  let main: List | null;
  let restoreHeight: () => void;

  beforeEach(() => {
    resetStoresAndChannels();
    order.calls.length = 0;
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    restoreHeight = stubScrollHeight(HEIGHT);
    popupBox = document.createElement("div");
    mainBox = document.createElement("div");
    document.body.append(popupBox, mainBox);
    popup = null;
    main = null;
    setMessagesFlushed(
      CHANNEL_ID,
      Array.from({ length: 5 }, (_, i) => makeMessage({ id: i + 1 })),
    );
  });

  afterEach(() => {
    popup?.destroy?.();
    main?.destroy?.();
    popupBox.remove();
    mainBox.remove();
    restoreHeight();
    vi.restoreAllMocks();
  });

  function mountPopup(): void {
    popup = createMessageList(
      makeListOptions({
        channelId: CHANNEL_ID,
        onDisplaced: () => {
          order.calls.push("displaced");
          popup?.destroy?.();
          popup = null;
        },
      }),
    );
    popup.mount(popupBox);
  }

  function scrollMain(top: number): void {
    const root = mainBox.querySelector<HTMLDivElement>(".messages-container")!;
    root.scrollTop = top;
    root.dispatchEvent(new Event("scroll"));
  }

  it("destroys the popup's list before the main list takes the reading position", () => {
    mountPopup();
    order.calls.length = 0;

    main = createMessageList(makeListOptions({ channelId: CHANNEL_ID }));
    main.mount(mainBox);

    expect(order.calls).toEqual(["displaced", `take:${CHANNEL_ID}`]);
    expect(popup).toBeNull();
    expect(popupBox.querySelector(".messages-container")).toBeNull();
    expect(isListSurfaceHeld(CHANNEL_ID)).toBe(true);
  });

  it("leaves the main list's away flag following its own scroll", () => {
    mountPopup();
    main = createMessageList(makeListOptions({ channelId: CHANNEL_ID }));
    main.mount(mainBox);

    scrollMain(0); // far above the tail
    expect(isChannelAway(CHANNEL_ID)).toBe(true);
    scrollMain(HEIGHT);
    expect(isChannelAway(CHANNEL_ID)).toBe(false);
    scrollMain(0);
    expect(isChannelAway(CHANNEL_ID)).toBe(true);
    // The displaced popup list is already torn down: a late destroy writes nothing.
    popup?.destroy?.();
    popup = null;
    expect(isChannelAway(CHANNEL_ID)).toBe(true);
  });

  it("releases the channel when the main list is destroyed", () => {
    main = createMessageList(makeListOptions({ channelId: CHANNEL_ID }));
    main.mount(mainBox);
    expect(isListSurfaceHeld(CHANNEL_ID)).toBe(true);
    main.destroy?.();
    main = null;
    expect(isListSurfaceHeld(CHANNEL_ID)).toBe(false);
  });
});
