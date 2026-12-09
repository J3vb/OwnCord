import { describe, it, expect } from "vitest";
import { hasDraftContent } from "../../src/features/messaging/channelTeardown";

describe("hasDraftContent", () => {
  const empty = { content: "", replyTo: null, attachments: [] };

  it("is false for an empty draft", () => {
    expect(hasDraftContent(empty)).toBe(false);
  });

  it("counts a picked GIF with no text as content", () => {
    expect(hasDraftContent({ ...empty, gif: { url: "https://x/a.gif", previewUrl: "p" } })).toBe(
      true,
    );
  });
});
