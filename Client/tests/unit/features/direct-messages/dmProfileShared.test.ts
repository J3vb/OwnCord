import { describe, expect, it } from "vitest";
import { dmProfileBlockName } from "../../../../src/features/direct-messages/dmProfileShared";

describe("dmProfileBlockName", () => {
  it("uses the account name when the display name is empty or missing", () => {
    expect(dmProfileBlockName({ displayName: "", username: "bob" }, "x")).toBe("bob");
    expect(dmProfileBlockName({ displayName: null, username: "bob" }, "x")).toBe("bob");
  });

  it("prefers a display name that is set", () => {
    expect(dmProfileBlockName({ displayName: "Robert", username: "bob" }, "x")).toBe("Robert");
  });

  it("falls back when the panel shows nobody", () => {
    expect(dmProfileBlockName(null, "bob")).toBe("bob");
  });
});
