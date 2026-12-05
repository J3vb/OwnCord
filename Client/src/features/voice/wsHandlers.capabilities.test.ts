import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("livekit-client", () => ({
  ExternalE2EEKeyProvider: vi.fn(function () {
    return {
      setKey: vi.fn(),
      stageKey: vi.fn(async () => undefined),
      useKey: vi.fn(async () => undefined),
      useSlot: vi.fn(() => true),
      getKeys: vi.fn(() => []),
    };
  }),
}));

vi.mock("./livekitSession", () => ({
  handleParticipantLeft: vi.fn(async () => {}),
  leaveVoice: vi.fn(async () => {}),
  isAutoReconnecting: vi.fn(() => false),
  handleE2EEAnnounce: vi.fn(async () => {}),
}));

vi.mock("../connection/identity", async () => {
  const crypto = await import("../../lib/net/e2eeCrypto");
  const pair = await crypto.generateIdentityKeyPair();
  const pins = new Map<string, string>();
  return {
    getOrCreateIdentityKeyPair: vi.fn(async () => pair),
    getIdentityPin: vi.fn(async (host: string, uid: string) => {
      const val = pins.get(`${host}:${uid}`);
      return val === undefined
        ? { status: "unpinned" as const }
        : { status: "pinned" as const, pin: val };
    }),
    storeIdentityPin: vi.fn(async (host: string, uid: string, pin: string) => {
      pins.set(`${host}:${uid}`, pin);
      return "stored" as const;
    }),
    forgetIdentityPin: vi.fn(async () => "forgotten" as const),
    acknowledgeIdentityPin: vi.fn(async () => "stored" as const),
  };
});

import { handleVoiceE2eeAnnounce, handleVoiceLeave } from "./wsHandlers";
import { handleE2EEAnnounce } from "./livekitSession";
import {
  joinVoiceChannel,
  resetVoiceStore,
  setPeerBoundOffers,
  setPeerKeySlots,
  setPeerVideoDecode,
  setVoiceStatus,
  voiceStore,
} from "../../stores/voice.store";
import { membersStore } from "../../stores/members.store";
import { authStore } from "../../stores/auth.store";
import { clockStub, resetVoiceHandlerTest } from "../../../tests/helpers/voiceHandlerFixtures";
import { expectConsole } from "../../../tests/helpers/console";
import { E2EEManager } from "./livekitE2EE";
import {
  exportPublicKey,
  generateECDHKeyPair,
  generateIdentityKeyPair,
  signEphemeralKey,
} from "../../lib/net/e2eeCrypto";

describe("voice handler capability gating", () => {
  beforeEach(() => {
    resetVoiceHandlerTest();
    resetVoiceStore();
    membersStore.setState((prev) => ({ ...prev, members: new Map() }));
  });

  it("keeps peer capabilities across a delayed cross-channel voice_leave after switching calls", () => {
    joinVoiceChannel(20);
    setVoiceStatus("connected");
    setPeerVideoDecode(77, ["vp9"]);
    setPeerKeySlots(77, true);
    setPeerBoundOffers(77, true);

    handleVoiceLeave({ channel_id: 10, user_id: 77 }, clockStub());

    expect(voiceStore.getState().peerVideoDecode?.get(77)).toEqual(["vp9"]);
    expect(voiceStore.getState().peerKeySlots?.has(77)).toBe(true);
    expect(voiceStore.getState().peerBoundOffers?.has(77)).toBe(true);
  });

  it("rejects an unsigned downgrade announce and preserves bound_offers on the verified v3 peer", async () => {
    const peerId = 55;
    authStore.setState((prev) => ({
      ...prev,
      user: { role_ids: [], id: 1, username: "me", avatar: null, role: "member" },
    }));
    const peerIdentity = await generateIdentityKeyPair();
    const peerIdentityB64 = await exportPublicKey(peerIdentity.publicKey);
    const peerEcdh = await generateECDHKeyPair();
    const peerEcdhB64 = await exportPublicKey(peerEcdh.publicKey);
    const peerEcdhRaw = new Uint8Array(await crypto.subtle.exportKey("raw", peerEcdh.publicKey));
    const goodSig = await signEphemeralKey(peerIdentity.privateKey, peerId, peerEcdhRaw);

    const ws = { send: vi.fn(), getState: () => "connected" };
    const e2ee = new E2EEManager({
      getWs: () => ws as never,
      getServerHost: () => "localhost:7880",
      getCurrentChannelId: () => 20,
    });
    await e2ee.setupKeyExchange(true, 20);

    await e2ee.handleAnnounce(peerId, peerEcdhB64, goodSig, peerIdentityB64, {
      videoDecode: ["vp9"],
      keySlots: true,
      boundOffers: true,
    });

    expect(voiceStore.getState().peerBoundOffers?.has(peerId)).toBe(true);
    expect(voiceStore.getState().peerKeySlots?.has(peerId)).toBe(true);
    expect(voiceStore.getState().peerVideoDecode?.get(peerId)).toEqual(["vp9"]);

    // Inject an unsigned/forged downgrade announce claiming bound_offers: false.
    const attackerEcdh = await generateECDHKeyPair();
    const attackerEcdhB64 = await exportPublicKey(attackerEcdh.publicKey);
    await e2ee.handleAnnounce(
      peerId,
      attackerEcdhB64,
      "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      peerIdentityB64,
      {
        videoDecode: ["vp8"],
        keySlots: false,
        boundOffers: false,
      },
    );
    expectConsole("error", /peer announce signature invalid/);

    // Existing verified capabilities remain untouched; v3 binding stays intact.
    expect(voiceStore.getState().peerBoundOffers?.has(peerId)).toBe(true);
    expect(voiceStore.getState().peerKeySlots?.has(peerId)).toBe(true);
    expect(voiceStore.getState().peerVideoDecode?.get(peerId)).toEqual(["vp9"]);

    // Next rotation still sends v3 sender/recipient-bound offer (0x03 header byte).
    ws.send.mockClear();
    await e2ee.rotateKeyPeriodically();
    const offers = ws.send.mock.calls
      .map((c) => c[0])
      .filter((m: { type?: string }) => m.type === "voice_e2ee_offer");
    expect(offers).toHaveLength(1);
    const b64 = (offers[0] as { payload: { encrypted_key: string } }).payload.encrypted_key;
    expect(atob(b64).charCodeAt(0)).toBe(0x03);
  });

  it("defers capability map writes in handleVoiceE2eeAnnounce until the E2EE verification gate runs", async () => {
    joinVoiceChannel(20);
    setPeerBoundOffers(88, true);

    handleVoiceE2eeAnnounce({
      user_id: 88,
      public_key: "ZmFrZQ==",
      signature: "ZmFrZXNpZw==",
      identity_public_key: "ZmFrZWlk",
      bound_offers: false,
      key_slots: false,
      video_decode: ["vp8"],
    });

    // Immediately after dispatching (before verification completes), maps are unchanged.
    expect(voiceStore.getState().peerBoundOffers?.has(88)).toBe(true);
    await vi.waitFor(() =>
      expect(handleE2EEAnnounce).toHaveBeenCalledWith(88, "ZmFrZQ==", "ZmFrZXNpZw==", "ZmFrZWlk", {
        videoDecode: ["vp8"],
        keySlots: false,
        boundOffers: false,
      }),
    );
    expect(voiceStore.getState().peerBoundOffers?.has(88)).toBe(true);
  });
});
