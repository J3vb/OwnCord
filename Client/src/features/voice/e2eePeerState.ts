// Voice E2EE peer state and verification — extracted from livekitE2EE.ts.
// Owns what this client knows about each peer: the ECDH public keys, the
// per-peer membership generations that invalidate work for a departed peer,
// the retired keys that block announce replay, the announces queued
// before our keypair was ready and the ones blocked on a TOFU mismatch,
// and the TOFU verification that decides whether an announce is
// accepted and which status the voice panel shows. The session generation
// stays owned by E2EEManager; this module reads it through E2EEPeerStateDeps.
import {
  importIdentityPublicKey,
  computeKeyFingerprint,
  computeRawKeyFingerprint,
} from "../../lib/net/e2eeCrypto";
import {
  acknowledgeIdentityPin,
  forgetIdentityPin,
  getIdentityPin,
  type ForgetIdentityPinResult,
  type StoreIdentityPinResult,
} from "../connection/identity";
import type { OfferBinding } from "../../lib/net/e2eeCrypto";
import { authStore } from "../../stores/auth.store";
import {
  isPinCapExceeded,
  isUntrustedNewKey,
  pinnedKeys,
  trustedPins,
} from "../../lib/net/identityPins";
import { setPeerVerification, voiceStore } from "../../stores/voice.store";
import { createLogger } from "../../lib/logger";
import { rawFromBase64 } from "./e2eeIdentity";
import {
  deliveredIdentityKey,
  logPinWrite,
  lookupReadablePin,
  persistPinIfNeeded,
  setVerificationIfCurrent,
  showKeyChangedToast,
  verifyAnnounceSignature,
  type BlockedAnnounce,
  type PeerCapabilities,
} from "./e2eePinOutcome";

// Same logger tag as before the extraction, so the E2EE log lines are unchanged.
const log = createLogger("livekitE2EE");

/** An announce received before our ECDH keypair was ready. */
export interface PendingAnnounce {
  userId: number;
  publicKeyBase64: string;
  signatureBase64?: string;
  /** Identity key of the announcing device, when the server sent one. */
  identityKeyBase64?: string;
  capabilities?: PeerCapabilities;
}

export interface E2EEPeerStateDeps {
  getServerHost: () => string | null;
  /** E2EEManager's session generation, bumped by every clearState(). */
  getSessionGeneration: () => number;
}

export class E2EEPeerState {
  /** Peer ECDH public keys indexed by userId. */
  private _peerPublicKeys: Map<number, CryptoKey> = new Map();
  /** Invalidates work for a departed membership while allowing a fresh rejoin. */
  private _peerGenerations: Map<number, number> = new Map();
  /** Ephemeral keys we've seen superseded for a given peer this session
   *  (base64), indexed by userId. A signed announce carries no channel/epoch/
   *  nonce (F3), so a validly-signed announce replays cleanly — this blocks a
   *  replay of a key we already moved a peer off of from overwriting their
   *  current live key. */
  private _retiredPeerKeys: Map<number, Set<string>> = new Map();
  /** Announces that arrived before our ECDH keypair was ready. Drained after keypair init. */
  private _pendingAnnounces: PendingAnnounce[] = [];
  /** Announces received while a join for `_stagedChannelId` waits behind the
   *  join in flight. They belong to that channel's future session, not the one
   *  still live, so they are held here (one entry per peer, latest wins) and
   *  handed to setupKeyExchange for exactly that channel. Survives the
   *  queued-join clearState() calls; dropped by every other clearState(). */
  private _stagedAnnounces: PendingAnnounce[] = [];
  private _stagedChannelId: number | null = null;
  /** Announce that verifyPeerAnnounce rejected as a TOFU pin mismatch, keyed
   *  by userId — buffered so a subsequent successful rePinPeerIdentity can
   *  replay it instead of leaving the recovery a no-op for the live call. */
  private _blockedAnnounces: Map<number, BlockedAnnounce> = new Map();
  /** The identity key each peer's CURRENT announce was verified (or blocked) against. */
  private _announcedIdentityKeys: Map<number, string> = new Map();
  /** Peers whose identity key changed and was accepted automatically this session. */
  private _keyChangedPeers: Map<number, string> = new Map();

  constructor(private readonly deps: E2EEPeerStateDeps) {}

  get peerPublicKeys(): Map<number, CryptoKey> {
    return this._peerPublicKeys;
  }
  get peerGenerations(): Map<number, number> {
    return this._peerGenerations;
  }
  get retiredPeerKeys(): Map<number, Set<string>> {
    return this._retiredPeerKeys;
  }
  get pendingAnnounces(): PendingAnnounce[] {
    return this._pendingAnnounces;
  }
  set pendingAnnounces(value: PendingAnnounce[]) {
    this._pendingAnnounces = value;
  }
  holdAnnouncesFor(channelId: number): void {
    if (this._stagedChannelId !== channelId) this._stagedAnnounces = [];
    this._stagedChannelId = channelId;
  }
  stageAnnounce(announce: PendingAnnounce): boolean {
    if (this._stagedChannelId === null) return false;
    this._stagedAnnounces = this._stagedAnnounces.filter(
      (entry) => entry.userId !== announce.userId,
    );
    this._stagedAnnounces.push(announce);
    return true;
  }
  dropStagedAnnounce(userId: number): void {
    this._stagedAnnounces = this._stagedAnnounces.filter((entry) => entry.userId !== userId);
  }
  takeStagedAnnounces(channelId: number): PendingAnnounce[] {
    if (this._stagedChannelId !== channelId) return [];
    const mine = this._stagedAnnounces;
    this.discardStagedAnnounces();
    return mine;
  }
  discardStagedAnnounces(): void {
    this._stagedAnnounces = [];
    this._stagedChannelId = null;
  }
  get blockedAnnounces(): Map<number, BlockedAnnounce> {
    return this._blockedAnnounces;
  }
  get announcedIdentityKeys(): Map<number, string> {
    return this._announcedIdentityKeys;
  }
  announcedIdentityKey(userId: number): string | null {
    return this._announcedIdentityKeys.get(userId) ?? null;
  }
  offerBinding(peerId: number): OfferBinding | undefined {
    const myUserId = authStore.getState().user?.id ?? 0;
    if (myUserId === 0 || !(voiceStore.getState().peerBoundOffers?.has(peerId) ?? false)) {
      return undefined;
    }
    return { senderId: myUserId, recipientId: peerId };
  }
  async trustedKeys(userId: number): Promise<readonly string[] | null> {
    const host = this.deps.getServerHost();
    if (!host) return null;
    const lookup = await getIdentityPin(host, String(userId));
    if (lookup.status === "unavailable") return null;
    return lookup.status === "pinned" ? trustedPins(lookup) : [];
  }
  async forgetKey(userId: number, key: string): Promise<ForgetIdentityPinResult> {
    const host = this.deps.getServerHost();
    if (!host) return "failed";
    const keep = this.announcedIdentityKey(userId);
    const result = await forgetIdentityPin(host, String(userId), key, keep);
    if (result === "forgotten") log.info("E2EE: forgot a trusted peer identity key", { userId });
    return result;
  }
  async acknowledgeKey(userId: number, key?: string): Promise<StoreIdentityPinResult> {
    const host = this.deps.getServerHost();
    if (!host) return "no-store";
    const liveKey = this.announcedIdentityKey(userId);
    const target = key ?? liveKey ?? undefined;
    const result = await acknowledgeIdentityPin(host, String(userId), target);
    if (result !== "failed") {
      if (target === undefined || this._keyChangedPeers.get(userId) === target) {
        this._keyChangedPeers.delete(userId);
      }
      const cur = voiceStore.getState().peerVerifications?.get(userId);
      if (cur?.status === "changed" && (target === undefined || liveKey === target)) {
        setPeerVerification({ ...cur, status: "verified" });
      }
    }
    return result;
  }
  get keyChangedPeers(): Map<number, string> {
    return this._keyChangedPeers;
  }
  clearSessionState(): void {
    this._keyChangedPeers.clear();
  }

  private get _sessionGeneration(): number {
    return this.deps.getSessionGeneration();
  }

  peerAttemptIsCurrent(userId: number): () => boolean {
    const generation = this._sessionGeneration;
    const peerGeneration = this._peerGenerations.get(userId) ?? 0;
    return () =>
      this._sessionGeneration === generation &&
      (this._peerGenerations.get(userId) ?? 0) === peerGeneration;
  }

  isRetiredPeerKey(userId: number, publicKeyBase64: string): boolean {
    return this._retiredPeerKeys.get(userId)?.has(publicKeyBase64) ?? false;
  }

  retirePeerKey(userId: number, publicKeyBase64: string): void {
    const retired = this._retiredPeerKeys.get(userId);
    if (retired) retired.add(publicKeyBase64);
    else this._retiredPeerKeys.set(userId, new Set([publicKeyBase64]));
  }

  async verifyPeerAnnounce(
    userId: number,
    publicKeyBase64: string,
    signatureBase64: string | undefined,
    isCurrent: () => boolean,
    announcedIdentityKey?: string,
    capabilities?: PeerCapabilities,
  ): Promise<boolean> {
    const publishedIdentity = deliveredIdentityKey(userId, announcedIdentityKey);
    if (isCurrent()) {
      if (publishedIdentity) this._announcedIdentityKeys.set(userId, publishedIdentity);
      else this._announcedIdentityKeys.delete(userId);
    }
    const host = this.deps.getServerHost();
    const sessionGeneration = this._sessionGeneration;
    const announce: BlockedAnnounce = {
      publicKeyBase64,
      signatureBase64,
      identityKeyBase64: announcedIdentityKey,
      capabilities,
    };

    const lookup = await lookupReadablePin(host, userId, isCurrent);
    if (lookup === null) return false;
    const { trusted, pin, unacknowledged } = pinnedKeys(lookup);
    if (pin !== null && !publishedIdentity) {
      return this.blockMismatch(
        userId,
        announce,
        isCurrent,
        "E2EE: pinned peer identity key missing — blocking (identity-tofu)",
      );
    }
    const keyChanged = isUntrustedNewKey(pin, publishedIdentity, trusted);
    if (isPinCapExceeded(keyChanged, publishedIdentity, trusted)) {
      return this.blockMismatch(
        userId,
        announce,
        isCurrent,
        "E2EE: per-peer identity pin limit reached — blocking new key (identity-tofu)",
      );
    }

    const sessionFingerprint = await computeRawKeyFingerprint(rawFromBase64(publicKeyBase64));
    if (!publishedIdentity) {
      setVerificationIfCurrent(isCurrent, {
        userId,
        status: "unverified",
        safetyNumber: null,
        sessionFingerprint,
      });
      log.warn("E2EE: peer has no identity key — accepting as unverified (legacy)", { userId });
      return true;
    }

    const identityKey = await importIdentityPublicKey(publishedIdentity);
    if (!(await verifyAnnounceSignature(userId, identityKey, publicKeyBase64, signatureBase64))) {
      return this.blockMismatch(
        userId,
        announce,
        isCurrent,
        "E2EE: peer announce signature invalid — rejecting (MITM?)",
        true,
      );
    }
    if (!isCurrent()) return false;

    return this.finalizeVerifiedPin(
      userId,
      host,
      pin,
      keyChanged,
      publishedIdentity,
      identityKey,
      sessionFingerprint,
      unacknowledged,
      sessionGeneration,
      isCurrent,
    );
  }

  private async finalizeVerifiedPin(
    userId: number,
    host: string | null,
    pin: string | null,
    keyChanged: boolean,
    publishedIdentity: string,
    identityKey: CryptoKey,
    sessionFingerprint: string,
    unacknowledged: ReadonlySet<string> | undefined,
    sessionGeneration: number,
    isCurrent: () => boolean,
  ): Promise<boolean> {
    const pinResult = await persistPinIfNeeded(host, userId, pin, keyChanged, publishedIdentity);
    const pinWriteFailed = logPinWrite(pinResult, keyChanged, userId);
    if (
      keyChanged &&
      (!pinWriteFailed || isCurrent()) &&
      this._keyChangedPeers.get(userId) !== publishedIdentity
    ) {
      if (this._sessionGeneration === sessionGeneration) {
        this._keyChangedPeers.set(userId, publishedIdentity);
      }
      showKeyChangedToast(userId);
    }
    if (pinWriteFailed) {
      setVerificationIfCurrent(isCurrent, {
        userId,
        status: "unverified",
        safetyNumber: null,
        sessionFingerprint,
      });
      return true;
    }
    const safetyNumber = await computeKeyFingerprint(identityKey);
    const isUnack =
      (keyChanged && pinResult !== "no-store") || (unacknowledged?.has(publishedIdentity) ?? false);
    setVerificationIfCurrent(isCurrent, {
      userId,
      status:
        isUnack || this._keyChangedPeers.get(userId) === publishedIdentity ? "changed" : "verified",
      safetyNumber,
      sessionFingerprint,
    });
    return true;
  }

  private blockMismatch(
    userId: number,
    announce: BlockedAnnounce,
    isCurrent: () => boolean,
    message: string,
    onlyIfCurrent = false,
  ): false {
    if (!onlyIfCurrent || isCurrent()) this._blockedAnnounces.set(userId, announce);
    setVerificationIfCurrent(isCurrent, {
      userId,
      status: "mismatch",
      safetyNumber: null,
      sessionFingerprint: null,
    });
    log.error(message, { userId });
    return false;
  }
}
