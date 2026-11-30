import { describe, it, expect } from "vitest";
import { exportPublicKey } from "../../src/lib/net/e2eeCrypto";
import {
  MAX_PINS_PER_USER,
  acknowledgePins,
  canAddPin,
  decodePinSlot,
  decodePinSlotWithMeta,
  encodePinSlot,
  encodePinSlotWithMeta,
  trustedPins,
  withPin,
} from "../../src/lib/net/identityPins";

describe("identity pin slot", () => {
  it("reads a bare legacy pin as a set of one", () => {
    expect(decodePinSlot("AbC+/=")).toEqual(["AbC+/="]);
  });

  it("round-trips: one key stays bare, several are joined with _", () => {
    expect(encodePinSlot(["a"])).toBe("a");
    expect(encodePinSlot(["a", "b"])).toBe("a_b");
    expect(decodePinSlot(encodePinSlot(["a", "b", "c"]))).toEqual(["a", "b", "c"]);
  });

  it("round-trips unacknowledged markers with leading -", () => {
    const encoded = encodePinSlotWithMeta(["keyA", "keyB", "keyC"], new Set(["keyB", "keyC"]));
    expect(encoded).toBe("keyA_-keyB_-keyC");
    const decoded = decodePinSlotWithMeta(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded!.keys).toEqual(["keyA", "keyB", "keyC"]);
    expect([...decoded!.unacknowledged]).toEqual(["keyB", "keyC"]);
    expect(decodePinSlot(encoded)).toEqual(["keyA", "keyB", "keyC"]);
  });

  it("clears specific or all unacknowledged markers", () => {
    const start = new Set(["keyB", "keyC"]);
    expect([...acknowledgePins(start, "keyB")]).toEqual(["keyC"]);
    expect([...acknowledgePins(start)]).toEqual([]);
  });

  it("collapses duplicates on read", () => {
    expect(decodePinSlot("a_b_a")).toEqual(["a", "b"]);
  });

  it.each(["", "_", "a_", "_a", "a__b", "a b", "a-b", "-", "-_a", '["a","b"]', "a$"])(
    "treats %j as unreadable, not as unpinned",
    (slot) => {
      expect(decodePinSlot(slot)).toBeNull();
    },
  );

  it("caps the set at 5 so the encoded slot fits the desktop store", () => {
    expect(MAX_PINS_PER_USER).toBe(5);
  });

  // Mirror of store_identity_pin's pin validation in src-tauri/src/commands.rs:
  // 1-512 characters of [A-Za-z0-9+/=_-]. Keep in sync with that function.
  function rustAcceptsPin(pin: string): boolean {
    return pin.length >= 1 && pin.length <= 512 && /^[A-Za-z0-9+/=_-]+$/.test(pin);
  }

  async function realKey(): Promise<string> {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
      "deriveBits",
    ]);
    return exportPublicKey(pair.publicKey);
  }

  it("encodes 1..5 real-length keys into a slot the desktop store accepts, even when all carry -", async () => {
    const keys: string[] = [];
    for (let i = 0; i < MAX_PINS_PER_USER; i++) keys.push(await realKey());
    expect(keys[0]).toHaveLength(88);
    for (let n = 1; n <= MAX_PINS_PER_USER; n++) {
      const slot = encodePinSlot(keys.slice(0, n));
      expect(rustAcceptsPin(slot)).toBe(true);
      expect(decodePinSlot(slot)).toEqual(keys.slice(0, n));
    }
    const maxUnackSlot = encodePinSlotWithMeta(keys, new Set(keys));
    expect(maxUnackSlot).toHaveLength(449);
    expect(rustAcceptsPin(maxUnackSlot)).toBe(true);
  });

  it("canAddPin returns false once MAX_PINS_PER_USER distinct keys exist", () => {
    const full = Array.from({ length: MAX_PINS_PER_USER }, (_, i) => `k${i}`);
    expect(canAddPin(full, "k2")).toBe(true);
    expect(canAddPin(full, "new")).toBe(false);
    expect(canAddPin(full.slice(0, MAX_PINS_PER_USER - 1), "new")).toBe(true);
  });

  it("keeps every slot withPin can produce within the store limit", async () => {
    let set: readonly string[] = [];
    for (let i = 0; i < MAX_PINS_PER_USER + 3; i++) {
      set = withPin(set, await realKey());
      expect(rustAcceptsPin(encodePinSlot(set))).toBe(true);
    }
    expect(set).toHaveLength(MAX_PINS_PER_USER);
  });

  it("drops the oldest key past the cap and leaves a known key alone", () => {
    const full = Array.from({ length: MAX_PINS_PER_USER }, (_, i) => `k${i}`);
    const next = withPin(full, "new");
    expect(next).toHaveLength(MAX_PINS_PER_USER);
    expect(next[0]).toBe("k1");
    expect(next[MAX_PINS_PER_USER - 1]).toBe("new");
    expect(withPin(full, "k3")).toBe(full);
  });

  it("lists every trusted key of a lookup", () => {
    expect(trustedPins({ pin: "a" })).toEqual(["a"]);
    expect(trustedPins({ pin: "b", pins: ["a", "b"] })).toEqual(["a", "b"]);
  });
});
