import { describe, expect, it } from "vitest";
import {
  claimFocusRefusal,
  noteConnectFocus,
} from "../../../../src/features/channels/focusRefusal";
import type { Payload } from "../../../../src/features/connection/dispatchContext";

const refusal = (code: string): Payload<"error"> =>
  ({ code, message: "access denied" }) as Payload<"error">;

describe("claimFocusRefusal", () => {
  it("claims a FORBIDDEN answering the connect-time focus, once", () => {
    noteConnectFocus("f-1");
    expect(claimFocusRefusal(refusal("FORBIDDEN"), "f-1")).toBe(true);
    expect(claimFocusRefusal(refusal("FORBIDDEN"), "f-1")).toBe(false);
  });

  it("leaves every other frame to the generic path", () => {
    noteConnectFocus("f-2");
    expect(claimFocusRefusal(refusal("FORBIDDEN"), "other")).toBe(false);
    expect(claimFocusRefusal(refusal("FORBIDDEN"), undefined)).toBe(false);
    expect(claimFocusRefusal(refusal("RATE_LIMITED"), "f-2")).toBe(false);
  });

  it("follows the newest connect: an older attempt's frame is not claimed", () => {
    noteConnectFocus("f-3");
    noteConnectFocus("f-4");
    expect(claimFocusRefusal(refusal("FORBIDDEN"), "f-3")).toBe(false);
    expect(claimFocusRefusal(refusal("FORBIDDEN"), "f-4")).toBe(true);
  });
});
