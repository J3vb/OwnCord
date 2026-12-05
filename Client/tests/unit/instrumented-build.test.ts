import { describe, expect, it } from "vitest";
import { isInstrumentedBuild } from "../helpers/instrumented";

describe("isInstrumentedBuild", () => {
  it("spots the mutation sandbox's state object in minified output", () => {
    expect(isInstrumentedBuild("var e=t.__stryker__||(t.__stryker__={});")).toBe(true);
  });

  it("passes a real build and look-alike names", () => {
    expect(isInstrumentedBuild('const n="/assets/public-0123456789ab/";')).toBe(false);
    expect(isInstrumentedBuild("var __stryker__x=1,y__stryker__=2;")).toBe(false);
  });
});
