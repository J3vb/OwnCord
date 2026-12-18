/**
 * The popup chat's call strip handle, on its own: `end()` lets go of a strip
 * that is still showing a DM (a page teardown that does not minimise first),
 * in the order shown nothing, detached, destroyed.
 */
import { describe, expect, it } from "vitest";
import { createPopupCall } from "../../../src/features/direct-messages/dmTabs/dmPopupCall";
import { fakeCallKit } from "../../helpers/dmPopupHarness";

describe("createPopupCall", () => {
  it("end() on a strip still showing its DM shows nothing, detaches, then destroys, in the document", async () => {
    const fake = fakeCallKit();
    const slot = document.createElement("div");
    document.body.appendChild(slot);
    const call = createPopupCall(
      async () => fake.kit,
      slot,
      new AbortController().signal,
      () => 50,
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(fake.log).toContain("showDm:50");
    fake.log.length = 0;

    call.end();

    expect(fake.log.filter((step) => step !== "syncRing")).toEqual([
      "showDm:null",
      "detach",
      "destroy",
    ]);
    expect(fake.connected.get("destroy")).toBe(true);
    // A second end() is a no-op.
    call.end();
    expect(fake.log.filter((step) => step === "destroy")).toHaveLength(1);
    slot.remove();
  });
});
