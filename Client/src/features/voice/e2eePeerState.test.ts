import { describe, it, expect, vi, beforeEach } from "vitest";

const members = vi.hoisted(
  () => new Map<number, { identityPublicKey?: string; username?: string }>(),
);
vi.mock("../../stores/members.store", () => ({
  membersStore: { getState: () => ({ members }) },
  memberDisplayName: (m: { username: string }) => m.username,
}));
const peerVerifications = vi.hoisted(() => new Map<number, { userId: number; status: string }>());
vi.mock("../../stores/voice.store", () => ({
  setPeerVerification: vi.fn((v: { userId: number; status: string }) => {
    peerVerifications.set(v.userId, v);
  }),
  voiceStore: { getState: () => ({ peerVerifications }) },
}));
vi.mock("../../lib/ui/toast", () => ({ showToast: vi.fn() }));
vi.mock("../connection/identity", () => ({
  acknowledgeIdentityPin: vi.fn(),
  forgetIdentityPin: vi.fn(),
  getIdentityPin: vi.fn(),
  storeIdentityPin: vi.fn(),
}));
vi.mock("../../lib/net/e2eeCrypto", () => ({
  importIdentityPublicKey: vi.fn(async (b64: string) => `idkey:${b64}`),
  verifyEphemeralKeySignature: vi.fn(),
  computeKeyFingerprint: vi.fn(async () => "safety-number"),
  computeRawKeyFingerprint: vi.fn(async () => "session-fp"),
}));
const log = vi.hoisted(() => ({
  create: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../../lib/logger", () => ({
  createLogger: (name: string) => {
    log.create(name);
    return { debug: log.debug, info: log.info, warn: log.warn, error: log.error };
  },
}));

import { setPeerVerification } from "../../stores/voice.store";
import { showToast } from "../../lib/ui/toast";
import { getIdentityPin, storeIdentityPin } from "../connection/identity";
import { verifyEphemeralKeySignature } from "../../lib/net/e2eeCrypto";
import { E2EEPeerState } from "./e2eePeerState";

const PEER = 42;
const EPHEMERAL = btoa("\x04\x05");
const current = () => true;

function setup(host: string | null = "chat.example") {
  let generation = 0;
  const peers = new E2EEPeerState({
    getServerHost: () => host,
    getSessionGeneration: () => generation,
  });
  return { peers, bumpSession: () => generation++ };
}

/** A peer announcing identity key k2, which its pin shows as changed. */
async function changedPeerOnK2(): Promise<E2EEPeerState> {
  const { peers } = setup();
  members.set(PEER, { identityPublicKey: "k2", username: "alice" });
  await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
  expect(lastVerification()).toMatchObject({ status: "changed" });
  return peers;
}

function lastVerification() {
  return vi.mocked(setPeerVerification).mock.lastCall?.[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  members.clear();
  peerVerifications.clear();
  vi.mocked(getIdentityPin).mockResolvedValue({ status: "unpinned" });
  vi.mocked(storeIdentityPin).mockResolvedValue("stored");
  vi.mocked(verifyEphemeralKeySignature).mockResolvedValue(true);
});

describe("E2EEPeerState ownership", () => {
  it("peerAttemptIsCurrent goes false when the session is torn down", () => {
    const { peers, bumpSession } = setup();
    const isCurrent = peers.peerAttemptIsCurrent(PEER);
    expect(isCurrent()).toBe(true);
    bumpSession();
    expect(isCurrent()).toBe(false);
  });

  it("peerAttemptIsCurrent goes false when that peer's membership moves on", () => {
    const { peers } = setup();
    const isCurrent = peers.peerAttemptIsCurrent(PEER);
    const other = peers.peerAttemptIsCurrent(7);
    peers.peerGenerations.set(PEER, 1);
    expect(isCurrent()).toBe(false);
    expect(other()).toBe(true);
    // A frame arriving after the move is owned by the new membership.
    expect(peers.peerAttemptIsCurrent(PEER)()).toBe(true);
  });

  it("retires keys per peer and recognises them afterwards", () => {
    const { peers } = setup();
    expect(peers.isRetiredPeerKey(PEER, "a")).toBe(false);
    peers.retirePeerKey(PEER, "a");
    peers.retirePeerKey(PEER, "b");
    expect(peers.isRetiredPeerKey(PEER, "a")).toBe(true);
    expect(peers.isRetiredPeerKey(PEER, "b")).toBe(true);
    expect(peers.isRetiredPeerKey(7, "a")).toBe(false);
    expect(peers.retiredPeerKeys.get(PEER)).toEqual(new Set(["a", "b"]));
  });

  it("lets the manager replace the pending-announce queue", () => {
    const { peers } = setup();
    peers.pendingAnnounces.push({ userId: PEER, publicKeyBase64: "k" });
    peers.pendingAnnounces = [];
    expect(peers.pendingAnnounces).toEqual([]);
    expect(peers.peerPublicKeys.size).toBe(0);
    expect(peers.blockedAnnounces.size).toBe(0);
  });
});

describe("verifyPeerAnnounce (F3 TOFU)", () => {
  it("fails closed with status unknown when the pin store is unreadable", async () => {
    vi.mocked(getIdentityPin).mockResolvedValueOnce({ status: "unavailable" });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(false);
    expect(lastVerification()).toMatchObject({ userId: PEER, status: "unknown" });
  });

  it("accepts a changed identity key that signed the announce, re-pins it and notifies once", async () => {
    vi.mocked(getIdentityPin).mockResolvedValue({ status: "pinned", pin: "old-id" });
    members.set(PEER, { identityPublicKey: "new-id", username: "alice" });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(true);
    expect(verifyEphemeralKeySignature).toHaveBeenCalledWith(
      "idkey:new-id",
      PEER,
      new Uint8Array([4, 5]),
      "sig",
    );
    expect(storeIdentityPin).toHaveBeenCalledWith("chat.example", String(PEER), "new-id", {
      unacknowledged: true,
    });
    expect(lastVerification()).toEqual({
      userId: PEER,
      status: "changed",
      safetyNumber: "safety-number",
      sessionFingerprint: "session-fp",
    });
    expect(peers.blockedAnnounces.size).toBe(0);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(vi.mocked(showToast).mock.lastCall?.[0]).toContain("alice");
    expect(vi.mocked(showToast).mock.lastCall?.slice(1)).toEqual(["warning", Infinity]);

    // A later announce verifies cleanly against the new pin: the badge keeps
    // showing the change for the session, and the notice is not repeated.
    vi.mocked(getIdentityPin).mockResolvedValue({ status: "pinned", pin: "new-id" });
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(true);
    expect(storeIdentityPin).toHaveBeenCalledTimes(1);
    expect(lastVerification()).toMatchObject({ status: "changed" });
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it("notifies again when an already-changed peer's key changes a second time", async () => {
    vi.mocked(getIdentityPin).mockResolvedValue({ status: "pinned", pin: "old-id" });
    members.set(PEER, { identityPublicKey: "new-id", username: "alice" });
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
    expect(showToast).toHaveBeenCalledTimes(1);

    vi.mocked(getIdentityPin).mockResolvedValue({ status: "pinned", pin: "new-id" });
    members.set(PEER, { identityPublicKey: "third-id", username: "alice" });
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(true);
    expect(storeIdentityPin).toHaveBeenLastCalledWith("chat.example", String(PEER), "third-id", {
      unacknowledged: true,
    });
    expect(showToast).toHaveBeenCalledTimes(2);
    expect(lastVerification()).toMatchObject({ status: "changed" });
  });

  it("still notifies when the peer's membership moves on while the changed key is re-pinned", async () => {
    vi.mocked(getIdentityPin).mockResolvedValue({ status: "pinned", pin: "old-id" });
    members.set(PEER, { identityPublicKey: "new-id", username: "alice" });
    const { peers } = setup();
    const isCurrent = peers.peerAttemptIsCurrent(PEER);
    vi.mocked(storeIdentityPin).mockImplementationOnce(async () => {
      peers.peerGenerations.set(PEER, 1);
      return "stored";
    });
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", isCurrent);
    expect(storeIdentityPin).toHaveBeenCalledWith("chat.example", String(PEER), "new-id", {
      unacknowledged: true,
    });
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(setPeerVerification).not.toHaveBeenCalled();
  });

  it("notifies but records nothing for the next call when the session ends during the re-pin", async () => {
    vi.mocked(getIdentityPin).mockResolvedValue({ status: "pinned", pin: "old-id" });
    members.set(PEER, { identityPublicKey: "new-id", username: "alice" });
    const { peers, bumpSession } = setup();
    const isCurrent = peers.peerAttemptIsCurrent(PEER);
    vi.mocked(storeIdentityPin).mockImplementationOnce(async () => {
      bumpSession();
      peers.keyChangedPeers.clear();
      return "stored";
    });
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", isCurrent);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(peers.keyChangedPeers.size).toBe(0);

    // Next call: the announce matches the new pin, so the peer is plainly verified.
    vi.mocked(getIdentityPin).mockResolvedValue({ status: "pinned", pin: "new-id" });
    await expect(
      peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", peers.peerAttemptIsCurrent(PEER)),
    ).resolves.toBe(true);
    expect(lastVerification()).toMatchObject({ status: "verified" });
  });

  it("does not buffer a bad-signature announce whose check outlived the session", async () => {
    members.set(PEER, { identityPublicKey: "id" });
    const { peers, bumpSession } = setup();
    const isCurrent = peers.peerAttemptIsCurrent(PEER);
    vi.mocked(verifyEphemeralKeySignature).mockImplementationOnce(async () => {
      bumpSession();
      return false;
    });
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", isCurrent)).resolves.toBe(false);
    expect(peers.blockedAnnounces.size).toBe(0);
    expect(setPeerVerification).not.toHaveBeenCalled();
  });

  it("rejects a changed identity key whose announce does not verify, keeping the old pin", async () => {
    vi.mocked(getIdentityPin).mockResolvedValueOnce({ status: "pinned", pin: "old-id" });
    vi.mocked(verifyEphemeralKeySignature).mockResolvedValueOnce(false);
    members.set(PEER, { identityPublicKey: "new-id" });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(false);
    expect(lastVerification()).toMatchObject({ status: "mismatch", sessionFingerprint: null });
    expect(peers.blockedAnnounces.get(PEER)).toEqual({
      publicKeyBase64: EPHEMERAL,
      signatureBase64: "sig",
    });
    expect(storeIdentityPin).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it("blocks and buffers a pinned peer whose identity key the server stripped", async () => {
    vi.mocked(getIdentityPin).mockResolvedValueOnce({ status: "pinned", pin: "old-id" });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(false);
    expect(lastVerification()).toMatchObject({ status: "mismatch" });
    expect(peers.blockedAnnounces.get(PEER)).toEqual({
      publicKeyBase64: EPHEMERAL,
      signatureBase64: "sig",
    });
    expect(storeIdentityPin).not.toHaveBeenCalled();
  });

  it("accepts a never-pinned legacy peer as unverified, never verified", async () => {
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, undefined, current)).resolves.toBe(true);
    expect(lastVerification()).toEqual({
      userId: PEER,
      status: "unverified",
      safetyNumber: null,
      sessionFingerprint: "session-fp",
    });
  });

  it("rejects a missing signature from a peer that has an identity key", async () => {
    members.set(PEER, { identityPublicKey: "id" });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, undefined, current)).resolves.toBe(
      false,
    );
    expect(verifyEphemeralKeySignature).not.toHaveBeenCalled();
    expect(lastVerification()).toMatchObject({ status: "mismatch" });
  });

  it("rejects an invalid signature", async () => {
    vi.mocked(verifyEphemeralKeySignature).mockResolvedValueOnce(false);
    members.set(PEER, { identityPublicKey: "id" });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(false);
    expect(lastVerification()).toMatchObject({ status: "mismatch" });
    expect(storeIdentityPin).not.toHaveBeenCalled();
  });

  it("pins on first sight and reports verified with the safety number", async () => {
    members.set(PEER, { identityPublicKey: "id" });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(true);
    expect(verifyEphemeralKeySignature).toHaveBeenCalledWith(
      "idkey:id",
      PEER,
      new Uint8Array([4, 5]),
      "sig",
    );
    expect(storeIdentityPin).toHaveBeenCalledWith("chat.example", String(PEER), "id");
    expect(lastVerification()).toEqual({
      userId: PEER,
      status: "verified",
      safetyNumber: "safety-number",
      sessionFingerprint: "session-fp",
    });
  });

  it("verifies against the stored pin without re-pinning", async () => {
    vi.mocked(getIdentityPin).mockResolvedValueOnce({ status: "pinned", pin: "id" });
    members.set(PEER, { identityPublicKey: "id" });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(true);
    expect(storeIdentityPin).not.toHaveBeenCalled();
    expect(lastVerification()).toMatchObject({ status: "verified" });
  });

  it("reports unverified, not verified, when the first-sight pin write fails", async () => {
    vi.mocked(storeIdentityPin).mockResolvedValueOnce("failed");
    members.set(PEER, { identityPublicKey: "id" });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(true);
    expect(lastVerification()).toMatchObject({ status: "unverified", safetyNumber: null });
  });

  it("without a host, verifies unpinned and stores nothing", async () => {
    members.set(PEER, { identityPublicKey: "id" });
    const { peers } = setup(null);
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(true);
    expect(getIdentityPin).not.toHaveBeenCalled();
    expect(storeIdentityPin).not.toHaveBeenCalled();
  });

  it("abandons a verification superseded during the pin lookup", async () => {
    members.set(PEER, { identityPublicKey: "id" });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", () => false)).resolves.toBe(
      false,
    );
    expect(setPeerVerification).not.toHaveBeenCalled();
    expect(storeIdentityPin).not.toHaveBeenCalled();
  });

  it("neither pins nor reports when superseded during signature verification", async () => {
    members.set(PEER, { identityPublicKey: "id" });
    let live = true;
    vi.mocked(verifyEphemeralKeySignature).mockImplementationOnce(async () => {
      live = false;
      return true;
    });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", () => live)).resolves.toBe(false);
    expect(storeIdentityPin).not.toHaveBeenCalled();
    expect(setPeerVerification).not.toHaveBeenCalled();
  });
});

/** A pin store that behaves like features/connection/identity: keys are added, never replaced. */
function statefulPins(initial: string[] = []) {
  const keys = [...initial];
  vi.mocked(getIdentityPin).mockImplementation(async () => {
    const [only] = keys;
    const newest = keys[keys.length - 1];
    if (newest === undefined || only === undefined) return { status: "unpinned" };
    return keys.length === 1
      ? { status: "pinned", pin: only }
      : { status: "pinned", pin: newest, pins: [...keys] };
  });
  vi.mocked(storeIdentityPin).mockImplementation(async (_host, _user, key) => {
    if (!keys.includes(key)) keys.push(key);
    return "stored";
  });
  return keys;
}

describe("verifyPeerAnnounce with a key per device", () => {
  it("verifies against the announce's own key, not the published one", async () => {
    members.set(PEER, { identityPublicKey: "published-id", username: "alice" });
    const { peers } = setup();
    await expect(
      peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current, "device-id"),
    ).resolves.toBe(true);
    expect(verifyEphemeralKeySignature).toHaveBeenCalledTimes(1);
    expect(verifyEphemeralKeySignature).toHaveBeenCalledWith(
      "idkey:device-id",
      PEER,
      new Uint8Array([4, 5]),
      "sig",
    );
    expect(storeIdentityPin).toHaveBeenCalledWith("chat.example", String(PEER), "device-id");
    expect(peers.announcedIdentityKey(PEER)).toBe("device-id");
  });

  it("falls back to the published key when the announce carries none (older server)", async () => {
    members.set(PEER, { identityPublicKey: "published-id", username: "alice" });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(true);
    expect(verifyEphemeralKeySignature).toHaveBeenCalledWith(
      "idkey:published-id",
      PEER,
      new Uint8Array([4, 5]),
      "sig",
    );
    expect(peers.announcedIdentityKey(PEER)).toBe("published-id");
  });

  it("drops the previous announce's key when the latest announce carries none", async () => {
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current, "device-id");
    expect(peers.announcedIdentityKey(PEER)).toBe("device-id");
    // Next announce: no key of its own and no published key to fall back to.
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
    expect(peers.announcedIdentityKey(PEER)).toBeNull();
  });

  it("rejects a signature made by a different device than the announce names", async () => {
    members.set(PEER, { identityPublicKey: "published-id", username: "alice" });
    vi.mocked(verifyEphemeralKeySignature).mockImplementation(
      async (key) => key === ("idkey:published-id" as unknown),
    );
    const { peers } = setup();
    await expect(
      peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current, "device-id"),
    ).resolves.toBe(false);
    expect(lastVerification()).toMatchObject({ status: "mismatch" });
    expect(peers.blockedAnnounces.get(PEER)).toMatchObject({ identityKeyBase64: "device-id" });
  });

  it("trusts both devices of a user and shows the new-device notice once", async () => {
    statefulPins();
    members.set(PEER, { identityPublicKey: "published-id", username: "alice" });
    const { peers } = setup();

    // Device A: first sight of the user, nothing to warn about.
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current, "key-a");
    expect(lastVerification()).toMatchObject({ status: "verified" });
    expect(showToast).not.toHaveBeenCalled();

    // Device B: first sight of a second key for a pinned user -> one notice.
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current, "key-b");
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(vi.mocked(showToast).mock.lastCall?.[0]).toContain("alice");
    expect(vi.mocked(showToast).mock.lastCall?.[0]).toContain("a key you haven't seen before");
    expect(lastVerification()).toMatchObject({ status: "changed", safetyNumber: "safety-number" });

    // Back to A and to B again: both are pinned, so nothing more is shown.
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current, "key-a");
    expect(lastVerification()).toMatchObject({ status: "verified" });
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current, "key-b");
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current, "key-a");
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(storeIdentityPin).toHaveBeenCalledTimes(2);
    expect(peers.announcedIdentityKey(PEER)).toBe("key-a");
  });

  it("stays silent when a user with two pinned devices switches the call between them", async () => {
    statefulPins(["key-a", "key-b"]);
    members.set(PEER, { identityPublicKey: "key-b", username: "alice" });
    const { peers } = setup();
    for (const key of ["key-b", "key-a", "key-b"]) {
      // oxlint-disable-next-line no-await-in-loop -- announces arrive in order
      await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current, key)).resolves.toBe(
        true,
      );
      expect(lastVerification()).toMatchObject({ status: "verified" });
    }
    expect(showToast).not.toHaveBeenCalled();
    expect(storeIdentityPin).not.toHaveBeenCalled();
  });

  it("mixed old and new clients: an old peer without a key keeps verifying against its published key", async () => {
    // The user's new device announces with its own key; their old device
    // announces nothing extra, so the published key (the same as the pin) is used.
    statefulPins(["published-id"]);
    members.set(PEER, { identityPublicKey: "published-id", username: "alice" });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(true);
    expect(lastVerification()).toMatchObject({ status: "verified" });
    expect(showToast).not.toHaveBeenCalled();
    await expect(
      peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current, "new-device-id"),
    ).resolves.toBe(true);
    expect(showToast).toHaveBeenCalledTimes(1);
  });
});

const announce = (userId: number, key = "k") => ({ userId, publicKeyBase64: key });

describe("announces held for a queued join", () => {
  it("holds nothing until a join is queued, so the live session processes the announce", () => {
    const { peers } = setup();
    expect(peers.stageAnnounce(announce(1))).toBe(false);
    expect(peers.takeStagedAnnounces(5)).toEqual([]);
  });

  it("holds announces for the queued channel and hands them over once", () => {
    const { peers } = setup();
    peers.holdAnnouncesFor(5);
    expect(peers.stageAnnounce(announce(1))).toBe(true);
    expect(peers.stageAnnounce(announce(2))).toBe(true);
    expect(peers.takeStagedAnnounces(5)).toEqual([announce(1), announce(2)]);
    // Handing them over stops the hold.
    expect(peers.stageAnnounce(announce(3))).toBe(false);
    expect(peers.takeStagedAnnounces(5)).toEqual([]);
  });

  it("keeps one entry per peer, the latest, after the others", () => {
    const { peers } = setup();
    peers.holdAnnouncesFor(5);
    peers.stageAnnounce(announce(1, "first"));
    peers.stageAnnounce(announce(2));
    peers.stageAnnounce(announce(1, "second"));
    expect(peers.takeStagedAnnounces(5)).toEqual([announce(2), announce(1, "second")]);
  });

  it("drops one peer's held announce when they leave", () => {
    const { peers } = setup();
    peers.holdAnnouncesFor(5);
    peers.stageAnnounce(announce(1));
    peers.stageAnnounce(announce(2));
    peers.dropStagedAnnounce(1);
    peers.dropStagedAnnounce(99);
    expect(peers.takeStagedAnnounces(5)).toEqual([announce(2)]);
  });

  it("keeps what is held when the same channel is held again", () => {
    const { peers } = setup();
    peers.holdAnnouncesFor(5);
    peers.stageAnnounce(announce(1));
    peers.holdAnnouncesFor(5);
    expect(peers.takeStagedAnnounces(5)).toEqual([announce(1)]);
  });

  it("drops what was held for the previous channel when the hold moves on", () => {
    const { peers } = setup();
    peers.holdAnnouncesFor(5);
    peers.stageAnnounce(announce(1));
    peers.holdAnnouncesFor(6);
    peers.stageAnnounce(announce(2));
    expect(peers.takeStagedAnnounces(6)).toEqual([announce(2)]);
  });

  it("never hands another channel's announces to an earlier join, and leaves them held", () => {
    const { peers } = setup();
    peers.holdAnnouncesFor(6);
    peers.stageAnnounce(announce(2));
    expect(peers.takeStagedAnnounces(5)).toEqual([]);
    expect(peers.stageAnnounce(announce(3))).toBe(true);
    expect(peers.takeStagedAnnounces(6)).toEqual([announce(2), announce(3)]);
  });

  it("discarding stops the hold and forgets what was held", () => {
    const { peers } = setup();
    peers.holdAnnouncesFor(5);
    peers.stageAnnounce(announce(1));
    peers.discardStagedAnnounces();
    expect(peers.stageAnnounce(announce(2))).toBe(false);
    peers.holdAnnouncesFor(5);
    expect(peers.takeStagedAnnounces(5)).toEqual([]);
  });

  it("holds for channel 0 like any other channel", () => {
    const { peers } = setup();
    peers.holdAnnouncesFor(0);
    expect(peers.stageAnnounce(announce(1))).toBe(true);
    expect(peers.takeStagedAnnounces(0)).toEqual([announce(1)]);
  });
});

describe("announced identity keys", () => {
  it("has none for a peer that has not announced", () => {
    const { peers } = setup();
    expect(peers.announcedIdentityKey(PEER)).toBeNull();
    expect(peers.announcedIdentityKeys.size).toBe(0);
    expect(peers.keyChangedPeers.size).toBe(0);
  });

  it("records the key an announce was verified against, per peer", async () => {
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current, "device-key");
    expect(peers.announcedIdentityKey(PEER)).toBe("device-key");
    expect(peers.announcedIdentityKey(7)).toBeNull();
    expect(peers.announcedIdentityKeys.get(PEER)).toBe("device-key");
  });

  it("does not record the key of an announce that was superseded", async () => {
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", () => false, "device-key");
    expect(peers.announcedIdentityKey(PEER)).toBeNull();
  });
});

describe("what verification logs", () => {
  it("logs an unreadable pin store as an error for that peer", async () => {
    vi.mocked(getIdentityPin).mockResolvedValueOnce({ status: "unavailable" });
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
    expect(log.error).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("identity pin store unreadable"),
      { userId: PEER },
    );
  });

  it("logs a stripped identity key on a pinned peer as an error", async () => {
    vi.mocked(getIdentityPin).mockResolvedValueOnce({ status: "pinned", pin: "old-id" });
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
    expect(log.error).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("pinned peer identity key missing"),
      { userId: PEER },
    );
  });

  it("logs a legacy peer without an identity key as a warning", async () => {
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, undefined, current);
    expect(log.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("no identity key"), {
      userId: PEER,
    });
  });

  it("logs an invalid signature as an error", async () => {
    vi.mocked(verifyEphemeralKeySignature).mockResolvedValueOnce(false);
    members.set(PEER, { identityPublicKey: "id" });
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
    expect(log.error).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("signature invalid"),
      { userId: PEER },
    );
  });

  it("logs the first-sight pin as info and nothing louder", async () => {
    members.set(PEER, { identityPublicKey: "id" });
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
    expect(log.info).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("pinned peer identity key on first sight"),
      { userId: PEER },
    );
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  it("logs a new device key as a warning, not as a first-sight pin", async () => {
    vi.mocked(getIdentityPin).mockResolvedValueOnce({ status: "pinned", pin: "old-id" });
    members.set(PEER, { identityPublicKey: "new-id", username: "alice" });
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
    expect(log.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("new device key"), {
      userId: PEER,
    });
    expect(log.info).not.toHaveBeenCalled();
  });

  it("logs a failed pin write as an error and reports no pin message", async () => {
    vi.mocked(storeIdentityPin).mockResolvedValueOnce("failed");
    members.set(PEER, { identityPublicKey: "id" });
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
    expect(log.error).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("failed to persist identity pin"),
      { userId: PEER },
    );
    expect(log.info).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("logs a failed pin write for a new device key as the write failure only", async () => {
    vi.mocked(getIdentityPin).mockResolvedValueOnce({ status: "pinned", pin: "old-id" });
    vi.mocked(storeIdentityPin).mockResolvedValueOnce("failed");
    members.set(PEER, { identityPublicKey: "new-id", username: "alice" });
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(log.warn).not.toHaveBeenCalled();
  });
});

describe("a verification overtaken by a newer attempt", () => {
  it("buffers nothing and verifies nothing when it is overtaken during the pin lookup", async () => {
    let live = true;
    vi.mocked(getIdentityPin).mockImplementationOnce(async () => {
      live = false;
      return { status: "pinned", pin: "old-id" };
    });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", () => live)).resolves.toBe(false);
    expect(peers.blockedAnnounces.size).toBe(0);
    expect(setPeerVerification).not.toHaveBeenCalled();
  });

  it("does not check the signature once it is already overtaken", async () => {
    members.set(PEER, { identityPublicKey: "id" });
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", () => false);
    expect(verifyEphemeralKeySignature).not.toHaveBeenCalled();
  });

  it("raises the new-device notice once per key however often the same key is announced", async () => {
    // The pin store keeps answering with the old pin, so every announce sees a changed key.
    vi.mocked(getIdentityPin).mockResolvedValue({ status: "pinned", pin: "old-id" });
    members.set(PEER, { identityPublicKey: "new-id", username: "alice" });
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
    expect(storeIdentityPin).toHaveBeenCalledTimes(2);
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it("shows the new-device notice when the pin write failed but the attempt is still current", async () => {
    vi.mocked(getIdentityPin).mockResolvedValue({ status: "pinned", pin: "old-id" });
    vi.mocked(storeIdentityPin).mockResolvedValueOnce("failed");
    members.set(PEER, { identityPublicKey: "new-id", username: "alice" });
    const { peers } = setup();
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", peers.peerAttemptIsCurrent(PEER));
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(lastVerification()).toMatchObject({ status: "unverified" });
  });

  it("stays quiet about a new device whose pin write failed once the attempt was overtaken", async () => {
    vi.mocked(getIdentityPin).mockResolvedValue({ status: "pinned", pin: "old-id" });
    members.set(PEER, { identityPublicKey: "new-id", username: "alice" });
    const { peers } = setup();
    const isCurrent = peers.peerAttemptIsCurrent(PEER);
    vi.mocked(storeIdentityPin).mockImplementationOnce(async () => {
      peers.peerGenerations.set(PEER, 1);
      return "failed";
    });
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", isCurrent);
    expect(showToast).not.toHaveBeenCalled();
    expect(setPeerVerification).not.toHaveBeenCalled();
  });
});

describe("verifyPeerAnnounce outcome per input", () => {
  type Pin = { status: "unpinned" } | { status: "pinned"; pin: string } | { status: "unavailable" };
  const cases: Array<{
    label: string;
    pin: Pin;
    published: string | undefined;
    signature: string | undefined;
    sigValid: boolean;
    accepted: boolean;
    status: string | undefined;
    pinWrites: number;
    buffered: boolean;
  }> = [
    {
      label: "unpinned, no key: legacy accept as unverified",
      pin: { status: "unpinned" },
      published: undefined,
      signature: "sig",
      sigValid: true,
      accepted: true,
      status: "unverified",
      pinWrites: 0,
      buffered: false,
    },
    {
      label: "unpinned, key, valid signature: pin and verify",
      pin: { status: "unpinned" },
      published: "id",
      signature: "sig",
      sigValid: true,
      accepted: true,
      status: "verified",
      pinWrites: 1,
      buffered: false,
    },
    {
      label: "unpinned, key, invalid signature: block",
      pin: { status: "unpinned" },
      published: "id",
      signature: "sig",
      sigValid: false,
      accepted: false,
      status: "mismatch",
      pinWrites: 0,
      buffered: true,
    },
    {
      label: "unpinned, key, no signature: block",
      pin: { status: "unpinned" },
      published: "id",
      signature: undefined,
      sigValid: true,
      accepted: false,
      status: "mismatch",
      pinWrites: 0,
      buffered: true,
    },
    {
      label: "pinned match, valid signature: verified without re-pin",
      pin: { status: "pinned", pin: "id" },
      published: "id",
      signature: "sig",
      sigValid: true,
      accepted: true,
      status: "verified",
      pinWrites: 0,
      buffered: false,
    },
    {
      label: "pinned match, invalid signature: block",
      pin: { status: "pinned", pin: "id" },
      published: "id",
      signature: "sig",
      sigValid: false,
      accepted: false,
      status: "mismatch",
      pinWrites: 0,
      buffered: true,
    },
    {
      label: "pinned, key stripped: block",
      pin: { status: "pinned", pin: "id" },
      published: undefined,
      signature: "sig",
      sigValid: true,
      accepted: false,
      status: "mismatch",
      pinWrites: 0,
      buffered: true,
    },
    {
      label: "pinned, new key, valid signature: changed and re-pinned",
      pin: { status: "pinned", pin: "old" },
      published: "new",
      signature: "sig",
      sigValid: true,
      accepted: true,
      status: "changed",
      pinWrites: 1,
      buffered: false,
    },
    {
      label: "pinned, new key, invalid signature: block, no re-pin",
      pin: { status: "pinned", pin: "old" },
      published: "new",
      signature: "sig",
      sigValid: false,
      accepted: false,
      status: "mismatch",
      pinWrites: 0,
      buffered: true,
    },
    {
      label: "pin store unreadable: fail closed",
      pin: { status: "unavailable" },
      published: "id",
      signature: "sig",
      sigValid: true,
      accepted: false,
      status: "unknown",
      pinWrites: 0,
      buffered: false,
    },
  ];

  it.each(cases)("$label", async (c) => {
    vi.mocked(getIdentityPin).mockResolvedValue(c.pin);
    vi.mocked(verifyEphemeralKeySignature).mockResolvedValue(c.sigValid);
    if (c.published) members.set(PEER, { identityPublicKey: c.published });
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, c.signature, current)).resolves.toBe(
      c.accepted,
    );
    expect(lastVerification()?.status).toBe(c.status);
    expect(storeIdentityPin).toHaveBeenCalledTimes(c.pinWrites);
    expect(peers.blockedAnnounces.has(PEER)).toBe(c.buffered);
    if (c.status !== "verified" && c.status !== "changed") {
      expect(lastVerification()?.safetyNumber).toBeNull();
    }
  });
});

describe("verifyPeerAnnounce superseded after each await", () => {
  it("reports nothing for a legacy peer superseded during the fingerprint", async () => {
    const { peers } = setup();
    let live = true;
    const { computeRawKeyFingerprint } = await import("../../lib/net/e2eeCrypto");
    vi.mocked(computeRawKeyFingerprint).mockImplementationOnce(async () => {
      live = false;
      return "session-fp";
    });
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", () => live)).resolves.toBe(true);
    expect(setPeerVerification).not.toHaveBeenCalled();
  });

  it("still accepts but reports nothing when superseded during the pin write", async () => {
    members.set(PEER, { identityPublicKey: "id" });
    const { peers } = setup();
    let live = true;
    vi.mocked(storeIdentityPin).mockImplementationOnce(async () => {
      live = false;
      return "stored";
    });
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", () => live)).resolves.toBe(true);
    expect(setPeerVerification).not.toHaveBeenCalled();
  });

  it("reports nothing when superseded during the safety number", async () => {
    members.set(PEER, { identityPublicKey: "id" });
    const { peers } = setup();
    let live = true;
    const { computeKeyFingerprint } = await import("../../lib/net/e2eeCrypto");
    vi.mocked(computeKeyFingerprint).mockImplementationOnce(async () => {
      live = false;
      return "safety-number";
    });
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", () => live)).resolves.toBe(true);
    expect(setPeerVerification).not.toHaveBeenCalled();
  });

  it("keeps the blocked announce out of the buffer when superseded during an unreadable-store lookup", async () => {
    vi.mocked(getIdentityPin).mockResolvedValue({ status: "unavailable" });
    const { peers } = setup();
    let live = true;
    vi.mocked(getIdentityPin).mockImplementationOnce(async () => {
      live = false;
      return { status: "unavailable" };
    });
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", () => live)).resolves.toBe(false);
    expect(setPeerVerification).not.toHaveBeenCalled();
    expect(peers.blockedAnnounces.size).toBe(0);
  });

  it("does not buffer a stripped-key block whose lookup was overtaken", async () => {
    vi.mocked(getIdentityPin).mockImplementationOnce(async () => ({
      status: "pinned",
      pin: "id",
    }));
    const { peers } = setup();
    await expect(peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", () => false)).resolves.toBe(
      false,
    );
    expect(peers.blockedAnnounces.size).toBe(0);
  });
});

describe("persistent unacknowledged keys and key-limit saturation", () => {
  it("keeps an unacknowledged secondary device amber across calls and returns green for an already trusted key", async () => {
    members.set(PEER, { identityPublicKey: "k2", username: "alice" });
    vi.mocked(getIdentityPin).mockResolvedValue({ status: "pinned", pin: "k1" });
    const call1 = setup();
    await expect(call1.peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(
      true,
    );
    expect(storeIdentityPin).toHaveBeenCalledWith("chat.example", "42", "k2", {
      unacknowledged: true,
    });
    expect(lastVerification()).toMatchObject({ status: "changed" });
    expect(showToast).toHaveBeenCalledTimes(1);

    // Leave Call 1 (fresh peer state simulating new call) and rejoin with unreviewed k2 persisted.
    vi.mocked(showToast).mockClear();
    vi.mocked(storeIdentityPin).mockClear();
    vi.mocked(getIdentityPin).mockResolvedValue({
      status: "pinned",
      pin: "k2",
      pins: ["k1", "k2"],
      unacknowledged: new Set(["k2"]),
    });
    const call2 = setup();
    await expect(call2.peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(
      true,
    );
    expect(lastVerification()).toMatchObject({ status: "changed" });
    expect(showToast).not.toHaveBeenCalled();
    expect(storeIdentityPin).not.toHaveBeenCalled();

    // Switching back to original device k1 renders green verified.
    members.set(PEER, { identityPublicKey: "k1", username: "alice" });
    await expect(call2.peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current)).resolves.toBe(
      true,
    );
    expect(lastVerification()).toMatchObject({ status: "verified" });
  });

  it("blocks a 6th unseen key as mismatch without writing or evicting earlier keys", async () => {
    members.set(PEER, { identityPublicKey: "k6", username: "alice" });
    vi.mocked(getIdentityPin).mockResolvedValue({
      status: "pinned",
      pin: "k5",
      pins: ["k1", "k2", "k3", "k4", "k5"],
    });
    const { peers } = setup();
    const caps = { videoDecode: ["vp9"], keySlots: true, boundOffers: true };
    await expect(
      peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current, "k6", caps),
    ).resolves.toBe(false);
    expect(storeIdentityPin).not.toHaveBeenCalled();
    expect(lastVerification()).toMatchObject({ status: "mismatch", safetyNumber: null });
    expect(peers.blockedAnnounces.get(PEER)).toEqual({
      publicKeyBase64: EPHEMERAL,
      signatureBase64: "sig",
      identityKeyBase64: "k6",
      capabilities: caps,
    });
  });

  it("promotes an active changed peer badge to verified when acknowledgeKey clears the flag", async () => {
    const { acknowledgeIdentityPin } = await import("../connection/identity");
    vi.mocked(acknowledgeIdentityPin).mockResolvedValueOnce("stored");
    vi.mocked(getIdentityPin).mockResolvedValue({
      status: "pinned",
      pin: "k2",
      pins: ["k1", "k2"],
      unacknowledged: new Set(["k2"]),
    });
    const peers = await changedPeerOnK2();

    await expect(peers.acknowledgeKey(PEER, "k2")).resolves.toBe("stored");
    expect(acknowledgeIdentityPin).toHaveBeenCalledWith("chat.example", "42", "k2");
    expect(lastVerification()).toMatchObject({ status: "verified", safetyNumber: "safety-number" });
  });

  it("keeps a key that replaced the acknowledged one during the write amber", async () => {
    const { acknowledgeIdentityPin } = await import("../connection/identity");
    const { computeKeyFingerprint } = await import("../../lib/net/e2eeCrypto");
    const ackGate = {} as { release: (r: "stored") => void };
    vi.mocked(acknowledgeIdentityPin).mockReturnValueOnce(
      new Promise((resolve) => {
        ackGate.release = resolve;
      }),
    );
    vi.mocked(getIdentityPin).mockResolvedValue({
      status: "pinned",
      pin: "k3",
      pins: ["k1", "k2", "k3"],
      unacknowledged: new Set(["k2", "k3"]),
    });
    const peers = await changedPeerOnK2();

    const ack = peers.acknowledgeKey(PEER, "k2");
    members.set(PEER, { identityPublicKey: "k3", username: "alice" });
    vi.mocked(computeKeyFingerprint).mockResolvedValueOnce("k3-safety");
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
    expect(lastVerification()).toMatchObject({ status: "changed", safetyNumber: "k3-safety" });

    ackGate.release("stored");
    await expect(ack).resolves.toBe("stored");
    expect(lastVerification()).toMatchObject({ status: "changed", safetyNumber: "k3-safety" });
  });
});

describe("trusted key management", () => {
  it("trustedKeys is null without a server host and does not read the pin store", async () => {
    const { peers } = setup(null);
    await expect(peers.trustedKeys(PEER)).resolves.toBeNull();
    expect(getIdentityPin).not.toHaveBeenCalled();
  });

  it("trustedKeys is null when the pin store is unreadable", async () => {
    vi.mocked(getIdentityPin).mockResolvedValueOnce({ status: "unavailable" });
    const { peers } = setup();
    await expect(peers.trustedKeys(PEER)).resolves.toBeNull();
    expect(getIdentityPin).toHaveBeenCalledWith("chat.example", "42");
  });

  it("trustedKeys is empty for a peer with no pin", async () => {
    const { peers } = setup();
    await expect(peers.trustedKeys(PEER)).resolves.toEqual([]);
  });

  it("trustedKeys lists every pinned key, or the single pin of an older slot", async () => {
    const { peers } = setup();
    vi.mocked(getIdentityPin).mockResolvedValueOnce({
      status: "pinned",
      pin: "k2",
      pins: ["k1", "k2"],
    });
    await expect(peers.trustedKeys(PEER)).resolves.toEqual(["k1", "k2"]);
    vi.mocked(getIdentityPin).mockResolvedValueOnce({ status: "pinned", pin: "only" });
    await expect(peers.trustedKeys(PEER)).resolves.toEqual(["only"]);
  });

  it("forgetKey keeps the identity key the peer announced in this call", async () => {
    const { forgetIdentityPin } = await import("../connection/identity");
    vi.mocked(forgetIdentityPin).mockResolvedValueOnce("forgotten");
    const { peers } = setup();
    members.set(PEER, { identityPublicKey: "live", username: "alice" });
    members.set(7, { identityPublicKey: "other-live", username: "bob" });
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
    await peers.verifyPeerAnnounce(7, EPHEMERAL, "sig", current);

    await expect(peers.forgetKey(PEER, "old")).resolves.toBe("forgotten");

    expect(forgetIdentityPin).toHaveBeenCalledExactlyOnceWith("chat.example", "42", "old", "live");
    expect(log.info).toHaveBeenCalledWith("E2EE: forgot a trusted peer identity key", {
      userId: PEER,
    });
  });

  it("forgetKey reports the live key as kept", async () => {
    const { forgetIdentityPin } = await import("../connection/identity");
    vi.mocked(forgetIdentityPin).mockResolvedValueOnce("kept");
    const { peers } = setup();
    members.set(PEER, { identityPublicKey: "live", username: "alice" });
    await peers.verifyPeerAnnounce(PEER, EPHEMERAL, "sig", current);
    log.info.mockClear();

    await expect(peers.forgetKey(PEER, "live")).resolves.toBe("kept");

    expect(forgetIdentityPin).toHaveBeenCalledWith("chat.example", "42", "live", "live");
    expect(log.info).not.toHaveBeenCalled();
  });

  it("forgetKey keeps nothing for a peer that announced no identity key", async () => {
    const { forgetIdentityPin } = await import("../connection/identity");
    vi.mocked(forgetIdentityPin).mockResolvedValueOnce("forgotten");
    const { peers } = setup();

    await expect(peers.forgetKey(PEER, "old")).resolves.toBe("forgotten");

    expect(forgetIdentityPin).toHaveBeenCalledWith("chat.example", "42", "old", null);
  });

  it("forgetKey fails without a server host and leaves the pin store alone", async () => {
    const { forgetIdentityPin } = await import("../connection/identity");
    const { peers } = setup(null);
    await expect(peers.forgetKey(PEER, "old")).resolves.toBe("failed");
    expect(forgetIdentityPin).not.toHaveBeenCalled();
  });
});
