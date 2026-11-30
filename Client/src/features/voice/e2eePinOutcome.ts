// Steps of the voice E2EE peer check that hold no state of their own: reading
// a pin lookup, deciding whether a delivered key is new for a pinned peer or
// needs a pin write, logging the pin write outcome, resolving the identity key
// an announce is checked against (a read of the members store) and showing the
// new-device notice (a toast).
import { getIdentityPin, storeIdentityPin } from "../connection/identity";
import type { ReadableIdentityPinLookup } from "../../lib/net/identityPins";
import { verifyEphemeralKeySignature } from "../../lib/net/e2eeCrypto";
import { createLogger } from "../../lib/logger";
import { memberDisplayName, membersStore } from "../../stores/members.store";
import {
  setPeerBoundOffers,
  setPeerKeySlots,
  setPeerVerification,
  setPeerVideoDecode,
} from "../../stores/voice.store";
import { showToast } from "../../lib/ui/toast";
import { voiceText } from "../../i18n/voice";
import { rawFromBase64 } from "./e2eeIdentity";

// Same logger tag as the peer state, so the E2EE log lines are unchanged.
const log = createLogger("livekitE2EE");

/** Capability flags delivered with a peer's `voice_e2ee_announce`. */
export interface PeerCapabilities {
  readonly videoDecode?: readonly string[];
  readonly keySlots: boolean;
  readonly boundOffers: boolean;
}

/** An announce held back from verification, kept for a re-pin to replay. */
export type BlockedAnnounce = {
  publicKeyBase64: string;
  signatureBase64?: string;
  identityKeyBase64?: string;
  capabilities?: PeerCapabilities;
};

export type PinLookup = ReadableIdentityPinLookup;

export function setVerificationIfCurrent(
  isCurrent: () => boolean,
  verification: Parameters<typeof setPeerVerification>[0],
): void {
  if (!isCurrent()) return;
  setPeerVerification(verification);
}

/** Read a peer's pin slot, failing closed as "unknown" when the store is unreadable. */
export async function lookupReadablePin(
  host: string | null,
  userId: number,
  isCurrent: () => boolean,
): Promise<PinLookup | null> {
  const lookup = host
    ? await getIdentityPin(host, String(userId))
    : ({ status: "unpinned" } as const);
  if (!isCurrent()) return null;
  if (lookup.status === "unavailable") {
    setVerificationIfCurrent(isCurrent, {
      userId,
      status: "unknown",
      safetyNumber: null,
      sessionFingerprint: null,
    });
    log.error("E2EE: identity pin store unreadable — rejecting announce (fail closed)", { userId });
    return null;
  }
  return lookup;
}

/** Verify a peer's ephemeral ECDH key signature against its identity key. */
export async function verifyAnnounceSignature(
  userId: number,
  identityKey: CryptoKey,
  publicKeyBase64: string,
  signatureBase64: string | undefined,
): Promise<boolean> {
  if (!signatureBase64) return false;
  return verifyEphemeralKeySignature(
    identityKey,
    userId,
    rawFromBase64(publicKeyBase64),
    signatureBase64,
  );
}

/** Write a first-sight or secondary-device pin when required. */
export async function persistPinIfNeeded(
  host: string | null,
  userId: number,
  pin: string | null,
  keyChanged: boolean,
  publishedIdentity: string,
): Promise<Awaited<ReturnType<typeof storeIdentityPin>> | null> {
  if ((pin !== null && !keyChanged) || !host) return null;
  return keyChanged
    ? storeIdentityPin(host, String(userId), publishedIdentity, { unacknowledged: true })
    : storeIdentityPin(host, String(userId), publishedIdentity);
}

/** Log the outcome of a pin write and say whether it failed. A null result
 *  means no write was attempted. */
export function logPinWrite(
  pinResult: Awaited<ReturnType<typeof storeIdentityPin>> | null,
  keyChanged: boolean,
  userId: number,
): boolean {
  if (pinResult === null) return false;
  if (pinResult === "failed") {
    log.error("E2EE: failed to persist identity pin — marking unverified, not verified", {
      userId,
    });
    return true;
  }
  if (keyChanged) {
    log.warn("E2EE: peer is using a new device key — accepted and pinned (identity-tofu)", {
      userId,
    });
  } else {
    log.info("E2EE: pinned peer identity key on first sight", { userId });
  }
  return false;
}

/** Commit verified peer capability flags to `voiceStore` after signature and pin checks succeed. */
export function applyPeerCapabilities(
  userId: number,
  capabilities: PeerCapabilities | undefined,
): void {
  if (!capabilities) return;
  setPeerVideoDecode(userId, capabilities.videoDecode);
  setPeerKeySlots(userId, capabilities.keySlots);
  setPeerBoundOffers(userId, capabilities.boundOffers);
}

/** The identity key an announce is checked against: its own, else the
 *  member's published one, else null. */
export function deliveredIdentityKey(userId: number, announcedIdentityKey?: string): string | null {
  return (
    announcedIdentityKey ?? membersStore.getState().members.get(userId)?.identityPublicKey ?? null
  );
}

/** Tell the user once that a peer is using a new device key. */
export function showKeyChangedToast(userId: number): void {
  const member = membersStore.getState().members.get(userId);
  showToast(
    voiceText("identity.keyChanged", {
      name: member ? memberDisplayName(member) : String(userId),
    }),
    "warning",
    Infinity,
  );
}
