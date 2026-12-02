import { describe, it, expect, vi, afterEach } from "vitest";
import {
  getAvailableUpdate,
  setAvailableUpdate,
  setAvailableUpdateDismissed,
  subscribeAvailableUpdate,
  subscribeDismissedUpdate,
} from "../../src/features/updates/availableUpdate";

const OFFER = { version: "2.0.0", body: "- Notes", serverUrl: "https://s.example" };

describe("availableUpdate", () => {
  afterEach(() => setAvailableUpdate(null));

  it("replays the current offer on subscribe, then reports changes", () => {
    setAvailableUpdate(OFFER);
    const listener = vi.fn();
    const unsubscribe = subscribeAvailableUpdate(listener);
    expect(listener).toHaveBeenLastCalledWith(OFFER);
    setAvailableUpdate(null);
    expect(listener).toHaveBeenLastCalledWith(null);
    expect(getAvailableUpdate()).toBeNull();
    unsubscribe();
    setAvailableUpdate(OFFER);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("does not notify when the same offer arrives again", () => {
    const listener = vi.fn();
    subscribeAvailableUpdate(listener);
    setAvailableUpdate(OFFER);
    setAvailableUpdate({ ...OFFER });
    expect(listener).toHaveBeenCalledTimes(2);
    setAvailableUpdate({ ...OFFER, body: "- Other notes" });
    expect(listener).toHaveBeenCalledTimes(3);
  });

  describe("an offer put off with Later", () => {
    it("reports the offer once it is put off, and null when it shows again", () => {
      const listener = vi.fn();
      subscribeDismissedUpdate(listener);
      expect(listener).toHaveBeenLastCalledWith(null);
      setAvailableUpdate(OFFER);
      expect(listener).toHaveBeenCalledTimes(1);
      setAvailableUpdateDismissed(true);
      expect(listener).toHaveBeenLastCalledWith(OFFER);
      setAvailableUpdateDismissed(true);
      expect(listener).toHaveBeenCalledTimes(2);
      setAvailableUpdateDismissed(false);
      expect(listener).toHaveBeenLastCalledWith(null);
    });

    it("stays put off for the same version and clears for a newer one or none", () => {
      const listener = vi.fn();
      setAvailableUpdate(OFFER);
      setAvailableUpdateDismissed(true);
      subscribeDismissedUpdate(listener);
      expect(listener).toHaveBeenLastCalledWith(OFFER);
      const renotes = { ...OFFER, body: "- More notes" };
      setAvailableUpdate(renotes);
      expect(listener).toHaveBeenLastCalledWith(renotes);
      setAvailableUpdate({ ...OFFER, version: "2.1.0" });
      expect(listener).toHaveBeenLastCalledWith(null);
      setAvailableUpdateDismissed(true);
      setAvailableUpdate(null);
      expect(listener).toHaveBeenLastCalledWith(null);
      setAvailableUpdate(OFFER);
      expect(listener).toHaveBeenLastCalledWith(null);
    });

    it("has nothing to report while there is no offer", () => {
      const listener = vi.fn();
      subscribeDismissedUpdate(listener);
      setAvailableUpdateDismissed(true);
      expect(listener).toHaveBeenCalledTimes(1);
      setAvailableUpdateDismissed(false);
    });
  });
});
