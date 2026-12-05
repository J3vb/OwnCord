import { describe, it, expect, vi, beforeEach } from "vitest";

const { parse } = vi.hoisted(() => ({ parse: vi.fn() }));
vi.mock("../../lib/text/markdown", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../lib/text/markdown")>();
  parse.mockImplementation(real.markdownToPlainText);
  return { ...real, markdownToPlainText: parse };
});

import { dmPreviewPlainText, rememberedDmPreviews } from "./dmPreviewPlainText";
import { runSessionResets } from "../../lib/net/sessionRegistry";
import { registerUserMentionName } from "../../lib/text/mentionNames";

describe("dmPreviewPlainText", () => {
  beforeEach(() => {
    runSessionResets("user");
    parse.mockClear();
    registerUserMentionName(() => undefined);
  });

  it("parses an unchanged text once across redraws", () => {
    for (let i = 0; i < 5; i++) {
      expect(dmPreviewPlainText("**hi** there ||secret||", "[spoiler]")).toBe("hi there [spoiler]");
    }
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("keys on the spoiler label, so a language change is not served the old label", () => {
    expect(dmPreviewPlainText("a ||b||", "[spoiler]")).toBe("a [spoiler]");
    expect(dmPreviewPlainText("a ||b||", "[Spoiler]")).toBe("a [Spoiler]");
    expect(parse).toHaveBeenCalledTimes(2);
  });

  it("parses a text with a mention every time, so a renamed member shows the new name", () => {
    registerUserMentionName((id) => (id === 7 ? "alex" : undefined));
    expect(dmPreviewPlainText("hey <@7>", "[spoiler]")).toBe("hey @alex");
    registerUserMentionName((id) => (id === 7 ? "sam" : undefined));
    expect(dmPreviewPlainText("hey <@7>", "[spoiler]")).toBe("hey @sam");
    expect(rememberedDmPreviews()).toBe(0);
  });

  it("holds at most 256 texts, dropping the least recently used", () => {
    dmPreviewPlainText("first", "[spoiler]");
    for (let i = 0; i < 255; i++) dmPreviewPlainText(`message ${i}`, "[spoiler]");
    // A read makes "first" the most recent, so "message 0" is the one to go.
    dmPreviewPlainText("first", "[spoiler]");
    dmPreviewPlainText("one more", "[spoiler]");
    expect(rememberedDmPreviews()).toBe(256);
    parse.mockClear();
    dmPreviewPlainText("first", "[spoiler]");
    expect(parse).not.toHaveBeenCalled();
    dmPreviewPlainText("message 0", "[spoiler]");
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("forgets every text when the session ends", () => {
    dmPreviewPlainText("hello", "[spoiler]");
    expect(rememberedDmPreviews()).toBe(1);
    runSessionResets("user");
    expect(rememberedDmPreviews()).toBe(0);
  });
});
