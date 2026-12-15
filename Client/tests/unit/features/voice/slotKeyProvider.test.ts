import { describe, it, expect } from "vitest";
import { KeyProviderEvent, createKeyMaterialFromString, type KeyInfo } from "livekit-client";

import { SlotKeyProvider } from "../../../../src/features/voice/slotKeyProvider";

// Key material is a non-extractable PBKDF2 key, so it is told apart by the
// bits it derives under a fixed salt.
const SALT = new TextEncoder().encode("slot-key-provider-test");

async function fingerprint(material: CryptoKey): Promise<string> {
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: SALT, iterations: 1, hash: "SHA-256" },
    material,
    128,
  );
  return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function fingerprintOf(text: string): Promise<string> {
  return fingerprint(await createKeyMaterialFromString(text));
}

interface SetKeyCall {
  readonly info: KeyInfo;
  readonly current: boolean;
}

function record(provider: SlotKeyProvider): SetKeyCall[] {
  const calls: SetKeyCall[] = [];
  provider.on(KeyProviderEvent.SetKey, (info: KeyInfo, current: boolean) => {
    calls.push({ info, current });
  });
  return calls;
}

async function slotFingerprints(provider: SlotKeyProvider): Promise<Map<number, string>> {
  const keys = provider.getKeys();
  const prints = await Promise.all(keys.map((info) => fingerprint(info.key)));
  return new Map(keys.map((info, i) => [info.keyIndex ?? Number.NaN, prints[i]!]));
}

describe("SlotKeyProvider", () => {
  it("starts sending on slot 0 with no keys", () => {
    const provider = new SlotKeyProvider();
    expect(provider.currentSlot).toBe(0);
    expect(provider.getLatestManuallySetKeyIndex()).toBe(0);
    expect(provider.getKeys()).toEqual([]);
  });

  it("setKey puts the key in slot 0 and sends with it at once", async () => {
    const provider = new SlotKeyProvider();
    const calls = record(provider);

    await provider.setKey("room-key-a");

    expect(calls).toHaveLength(1);
    expect(calls[0]?.current).toBe(true);
    expect(calls[0]?.info.keyIndex).toBe(0);
    expect(await fingerprint(calls[0]!.info.key)).toBe(await fingerprintOf("room-key-a"));
    expect(provider.currentSlot).toBe(0);
    expect(provider.getLatestManuallySetKeyIndex()).toBe(0);
  });

  it("setKey derives the same key material as livekit's text derivation", async () => {
    const provider = new SlotKeyProvider();
    await provider.setKey("same-derivation");
    const [info] = provider.getKeys();
    expect(await fingerprint(info!.key)).toBe(await fingerprintOf("same-derivation"));
    expect(await fingerprint(info!.key)).not.toBe(await fingerprintOf("other-text"));
  });

  it("setKey refuses a binary key", async () => {
    const provider = new SlotKeyProvider();
    const calls = record(provider);
    await expect(provider.setKey(new ArrayBuffer(16))).rejects.toBeInstanceOf(TypeError);
    expect(calls).toEqual([]);
    expect(provider.getKeys()).toEqual([]);
  });

  it("useKey replaces the slot's key and moves sending to that slot", async () => {
    const provider = new SlotKeyProvider();
    await provider.setKey("k0");
    const calls = record(provider);

    await provider.useKey("k1", 1);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.current).toBe(true);
    expect(calls[0]?.info.keyIndex).toBe(1);
    expect(provider.currentSlot).toBe(1);
    expect(provider.getLatestManuallySetKeyIndex()).toBe(1);
    const slots = await slotFingerprints(provider);
    expect(slots.get(0)).toBe(await fingerprintOf("k0"));
    expect(slots.get(1)).toBe(await fingerprintOf("k1"));
  });

  it("stageKey into the other slot adds a receive-only key and keeps sending on the old one", async () => {
    const provider = new SlotKeyProvider();
    await provider.setKey("old");
    const calls = record(provider);

    await provider.stageKey("new", 1);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.current).toBe(false);
    expect(calls[0]?.info.keyIndex).toBe(1);
    expect(await fingerprint(calls[0]!.info.key)).toBe(await fingerprintOf("new"));
    expect(provider.currentSlot).toBe(0);
    expect(provider.getLatestManuallySetKeyIndex()).toBe(0);
    const slots = await slotFingerprints(provider);
    expect(slots.size).toBe(2);
    expect(slots.get(0)).toBe(await fingerprintOf("old"));
    expect(slots.get(1)).toBe(await fingerprintOf("new"));
  });

  it("stageKey into the slot being sent on is a useKey", async () => {
    const provider = new SlotKeyProvider();
    await provider.setKey("old");
    const calls = record(provider);

    await provider.stageKey("replacement", 0);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.current).toBe(true);
    expect(calls[0]?.info.keyIndex).toBe(0);
    expect(provider.currentSlot).toBe(0);
    const slots = await slotFingerprints(provider);
    expect(slots.size).toBe(1);
    expect(slots.get(0)).toBe(await fingerprintOf("replacement"));
  });

  it("staging then useSlot switches sending to the staged key without re-deriving it", async () => {
    const provider = new SlotKeyProvider();
    await provider.setKey("old");
    const calls = record(provider);
    await provider.stageKey("new", 1);
    const staged = calls[0]!.info;

    expect(provider.useSlot(1)).toBe(true);

    expect(calls).toHaveLength(2);
    expect(calls[1]?.current).toBe(true);
    expect(calls[1]?.info).toBe(staged);
    expect(provider.currentSlot).toBe(1);
    expect(provider.getLatestManuallySetKeyIndex()).toBe(1);
    // The old key stays for receiving frames a peer still sends with it.
    const slots = await slotFingerprints(provider);
    expect(slots.get(0)).toBe(await fingerprintOf("old"));
    expect(slots.get(1)).toBe(await fingerprintOf("new"));
  });

  it("a later rotation stages into the slot no longer sent on", async () => {
    const provider = new SlotKeyProvider();
    await provider.setKey("first");
    await provider.stageKey("second", 1);
    provider.useSlot(1);
    const calls = record(provider);

    await provider.stageKey("third", 0);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.current).toBe(false);
    expect(calls[0]?.info.keyIndex).toBe(0);
    expect(provider.currentSlot).toBe(1);
    const slots = await slotFingerprints(provider);
    expect(slots.get(0)).toBe(await fingerprintOf("third"));
    expect(slots.get(1)).toBe(await fingerprintOf("second"));
  });

  it("useSlot on an empty slot returns false and changes nothing", async () => {
    const provider = new SlotKeyProvider();
    await provider.setKey("only");
    const calls = record(provider);

    expect(provider.useSlot(1)).toBe(false);

    expect(calls).toEqual([]);
    expect(provider.currentSlot).toBe(0);
    expect(provider.getLatestManuallySetKeyIndex()).toBe(0);
    expect(provider.getKeys()).toHaveLength(1);
  });

  it("useSlot before any key returns false", () => {
    const provider = new SlotKeyProvider();
    const calls = record(provider);
    expect(provider.useSlot(0)).toBe(false);
    expect(calls).toEqual([]);
  });

  it("getKeys holds one entry per slot however often a slot is rewritten", async () => {
    const provider = new SlotKeyProvider();
    await provider.setKey("a");
    await provider.setKey("b");
    await provider.stageKey("c", 1);
    await provider.stageKey("d", 1);
    const slots = await slotFingerprints(provider);
    expect(provider.getKeys()).toHaveLength(2);
    expect(slots.get(0)).toBe(await fingerprintOf("b"));
    expect(slots.get(1)).toBe(await fingerprintOf("d"));
  });
});
