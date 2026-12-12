import { describe, it, expect } from "vitest";
import { textChatOpen } from "../../src/stores/channelModel";

describe("textChatOpen", () => {
  it("leaves every channel but a voice channel open", () => {
    expect(textChatOpen({ type: "text" }, false)).toBe(true);
    expect(textChatOpen({ type: "text", textChat: "off" }, true)).toBe(true);
  });

  it("lets a voice channel's own choice win over the server switch", () => {
    expect(textChatOpen({ type: "voice", textChat: "on" }, false)).toBe(true);
    expect(textChatOpen({ type: "voice", textChat: "off" }, true)).toBe(false);
  });

  it("makes a voice channel with no choice follow the server switch", () => {
    expect(textChatOpen({ type: "voice" }, true)).toBe(true);
    expect(textChatOpen({ type: "voice" }, false)).toBe(false);
  });
});
