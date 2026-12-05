import { describe, it, expect, afterEach, vi } from "vitest";
import { heldReadingAnchor, readingAnchor, registerReadingAnchor } from "./readingAnchor";

const unregisters: Array<() => void> = [];

/** A lookup for a reader scrolled up from the bottom of their list. */
function register(fn: (channelId: number) => number | null): () => void {
  const off = registerReadingAnchor((channelId) => {
    const id = fn(channelId);
    return id === null ? null : { id, atBottom: false };
  });
  unregisters.push(off);
  return off;
}

afterEach(() => {
  for (const off of unregisters.splice(0)) off();
});

describe("readingAnchor", () => {
  it("is null while no list is mounted", () => {
    expect(readingAnchor(1)).toBeNull();
  });

  it("asks the registered lookup about the given channel", () => {
    const lookup = vi.fn((channelId: number) => channelId * 10);
    register(lookup);
    expect(readingAnchor(7)).toBe(70);
    expect(lookup).toHaveBeenCalledExactlyOnceWith(7);
  });

  it("is null when the lookup finds no visible message", () => {
    register(() => null);
    expect(readingAnchor(1)).toBeNull();
  });

  it("keeps an anchor of 0 rather than treating it as absent", () => {
    register(() => 0);
    expect(readingAnchor(1)).toBe(0);
  });

  it("is null again once the list unregisters", () => {
    const off = register(() => 5);
    off();
    expect(readingAnchor(1)).toBeNull();
  });

  it("keeps a newer list's lookup when the older list unregisters late", () => {
    const offOld = register(() => 1);
    register(() => 2);
    offOld();
    expect(readingAnchor(1)).toBe(2);
  });

  it("answers from the newest list while two are registered", () => {
    register(() => 1);
    register(() => 2);
    expect(readingAnchor(1)).toBe(2);
  });

  it("keeps a channel's anchor while a list for another channel is mounted and gone again", () => {
    register((channelId) => (channelId === 1 ? 11 : null));
    const offThread = register((channelId) => (channelId === 91 ? 99 : null));
    expect(readingAnchor(1)).toBe(11);
    expect(readingAnchor(91)).toBe(99);
    offThread();
    expect(readingAnchor(1)).toBe(11);
    expect(readingAnchor(91)).toBeNull();
  });

  it("falls back to an older list when the newest has no answer for the channel", () => {
    register(() => 3);
    register(() => null);
    expect(readingAnchor(1)).toBe(3);
  });
});

describe("heldReadingAnchor", () => {
  it("is the reader's row while they are scrolled up from the bottom", () => {
    register(() => 12);
    expect(heldReadingAnchor(1)).toBe(12);
  });

  it("is null for a reader at the bottom, who follows the tail", () => {
    unregisters.push(registerReadingAnchor(() => ({ id: 12, atBottom: true })));
    expect(heldReadingAnchor(1)).toBeNull();
    expect(readingAnchor(1)).toBe(12);
  });

  it("is null while no list is mounted", () => {
    expect(heldReadingAnchor(1)).toBeNull();
  });
});
