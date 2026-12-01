/**
 * A peer's E2EE identity verification (F3 TOFU) as the call surfaces show it:
 * the shield's look, and the re-trust prompt a blocked peer's shield opens.
 * Shared by the server-channel roster (ChannelSidebar) and the DM call panel,
 * so both draw the same states and re-pin the same way.
 */

import type { IconName } from "../../lib/icons";
import type { MountableComponent } from "../../lib/text/safeRender";
import type { PeerVerification } from "../../stores/voice.store";
import {
  rePinPeerIdentity,
  peerAnnouncedIdentityKey,
  trustedPeerKeys,
  forgetPeerKey,
  acknowledgePeerKey,
} from "./livekitSession";
import { showToast } from "../../lib/ui/toast";
import { createLogger } from "../../lib/logger";
import { membersStore } from "../../stores/members.store";
import { importIdentityPublicKey, computeKeyFingerprint } from "../../lib/net/e2eeCrypto";
import { shellText } from "../../i18n/shell";

const log = createLogger("peer-verification");

/** Icon, color, and tooltip for a peer's E2EE identity verification badge
 *  (F3 TOFU). The states mirror the voice store's PeerVerification:
 *  a green shield-check when the announce signature verified against the pinned
 *  key, an amber shield-alert when it verified against a key not seen before
 *  for this peer (a new device) that was accepted automatically, a muted shield when the peer published no key
 *  (legacy), a red shield-alert when the peer is blocked (pinned key no longer
 *  delivered, or a bad signature), and an amber shield-question when the local
 *  pin store could not be read. */
export function verifyPresentation(v: PeerVerification): {
  icon: IconName;
  color: string;
  title: string;
} {
  if (v.status === "changed") {
    return {
      icon: "shield-alert",
      color: "var(--yellow, #f0b232)",
      title: shellText("identity.keyChanged", { safetyNumber: v.safetyNumber ?? "" }),
    };
  }
  if (v.status === "verified") {
    return {
      icon: "shield-check",
      color: "var(--green, #23a559)",
      title:
        v.safetyNumber !== null
          ? shellText("identity.verifiedWithNumber", { safetyNumber: v.safetyNumber })
          : shellText("identity.verified"),
    };
  }
  if (v.status === "mismatch") {
    return {
      icon: "shield-alert",
      color: "var(--red, #f23f43)",
      title: shellText("identity.mismatch"),
    };
  }
  if (v.status === "unknown") {
    return {
      icon: "shield-question",
      color: "var(--yellow, #f0b232)",
      title: shellText("identity.unknown"),
    };
  }
  // "unverified" — the remaining status: peer published no identity key (legacy).
  // No identity key means no safety number; the per-call session fingerprint
  // is the only value that can be compared out of band.
  return {
    icon: "shield",
    color: "var(--text-muted, #949ba4)",
    title:
      v.sessionFingerprint !== null
        ? shellText("identity.unverifiedWithFingerprint", { fingerprint: v.sessionFingerprint })
        : shellText("identity.unverified"),
  };
}

/** Tooltip for the local user's own shield: the safety number peers see for
 *  us (F3), then the per-call session fingerprint a peer who sees us as
 *  unverified compares against. Null when there is neither. */
export function ownIdentityTitle(
  safetyNumber: string | null,
  sessionFingerprint: string | null,
): string | null {
  const parts: string[] = [];
  if (safetyNumber !== null) parts.push(shellText("channel.ownSafetyNumber", { safetyNumber }));
  if (sessionFingerprint !== null) {
    parts.push(shellText("channel.ownSessionFingerprint", { fingerprint: sessionFingerprint }));
  }
  return parts.length === 0 ? null : parts.join(" · ");
}

// Identity-mismatch re-pin modal (F3 TOFU). One instance at a time across the
// app, mounted on document.body; torn down on re-open and when the surface
// that opened it (the sidebar or the DM call panel) is destroyed.
let activeIdentityModal: MountableComponent | null = null;

function closeIdentityModal(): void {
  if (activeIdentityModal !== null) {
    activeIdentityModal.destroy?.();
    activeIdentityModal = null;
  }
}

/** Whether a peer's shield opens something: the re-trust prompt when they
 *  are blocked, their trusted keys when they have an identity key. */
export function shieldOpens(v: PeerVerification): "mismatch" | "keys" | null {
  if (v.status === "mismatch") return "mismatch";
  if (v.status === "verified" || v.status === "changed") return "keys";
  return null;
}

/** What a shield click opens for a peer in `status` (see shieldOpens). */
export function openPeerShield(
  status: PeerVerification["status"],
  userId: number,
  username: string,
  lifetimeSignal: AbortSignal,
  focusFallback?: () => HTMLElement | null,
): void {
  if (status === "mismatch") {
    void openIdentityMismatchModal(userId, username, lifetimeSignal, focusFallback);
  } else {
    void openTrustedKeysPanel(
      userId,
      username,
      status === "changed",
      lifetimeSignal,
      focusFallback,
    );
  }
}

/** Open the keys trusted for a peer, with "Forget this key" on the ones not
 *  in the call. `lifetimeSignal` is the opening surface's own lifetime. */
export async function openTrustedKeysPanel(
  userId: number,
  username: string,
  changed: boolean,
  lifetimeSignal: AbortSignal,
  focusFallback?: () => HTMLElement | null,
): Promise<void> {
  closeIdentityModal();
  // Lazy: the panel loads on its first open.
  const { createTrustedKeysPanel } = await import("./trustedKeysPanel");
  if (lifetimeSignal.aborted) return;
  closeIdentityModal();
  const panel = createTrustedKeysPanel({
    userId,
    username,
    changed,
    loadKeys: () => trustedPeerKeys(userId),
    keyInCall: () => peerAnnouncedIdentityKey(userId),
    forget: (key) => forgetPeerKey(userId, key),
    acknowledge: (key) => acknowledgePeerKey(userId, key),
    focusFallback,
    onClose: closeIdentityModal,
  });
  panel.mount(document.body);
  activeIdentityModal = panel;
  lifetimeSignal.addEventListener("abort", closeIdentityModal, { once: true });
}

/** Open the re-pin prompt for a blocked peer. `lifetimeSignal` is the opening
 *  surface's own lifetime, never a per-render signal. */
export async function openIdentityMismatchModal(
  userId: number,
  username: string,
  lifetimeSignal: AbortSignal,
  focusFallback?: () => HTMLElement | null,
): Promise<void> {
  closeIdentityModal();
  // Compute the newly-delivered key's fingerprint so the user can verify it
  // out-of-band before trusting — the whole purpose of the mismatch prompt (the
  // same importIdentityPublicKey→computeKeyFingerprint round-trip verifyPeerAnnounce
  // runs on the verified path). Without it the modal's "verify out-of-band"
  // instruction is unfollowable and "Trust this key as well" is a blind accept.
  let fingerprint: string | null = null;
  // The key of the device actually in the call: the one its current announce
  // was checked against. A peer with several devices has several keys, so the
  // member's single published key may belong to another device. Falls back to
  // the published key when no announce has been seen (older server or peer).
  const publishedKey =
    peerAnnouncedIdentityKey(userId) ??
    membersStore.getState().members.get(userId)?.identityPublicKey ??
    null;
  if (publishedKey !== null) {
    try {
      fingerprint = await computeKeyFingerprint(await importIdentityPublicKey(publishedKey));
    } catch (err) {
      log.warn("E2EE: could not compute changed-key fingerprint for re-pin modal", err);
    }
  }
  // The SIDEBAR (or a newer open) may have superseded us during the async
  // compute — but NOT a mere re-render: `lifetimeSignal` is the sidebar's own
  // factory-lifetime signal (aborted only in destroy()), not the per-render
  // one that renderChannels() replaces on every redraw. Binding this
  // check to the render signal made an unrelated re-render landing mid-compute
  // (a message in another channel, a peer toggling mute) turn the click into a
  // silent no-op.
  if (lifetimeSignal.aborted) return;
  closeIdentityModal();
  // Lazy: a feature must not statically import the UI layer.
  const { createIdentityMismatchModal } = await import("./IdentityMismatchModal");
  if (lifetimeSignal.aborted) return;
  const modal = createIdentityMismatchModal({
    username,
    fingerprint,
    focusFallback,
    onAccept: () => {
      // Pin the EXACT key whose fingerprint we displayed and the user verified
      // out-of-band (captured above), NOT a fresh membersStore re-read — a
      // malicious server could mutate the store (user_update) during the human
      // verification window and get its key pinned instead (TOCTOU).
      //
      // Only pin a key whose fingerprint was actually SHOWN: publishedKey null
      // means the server stripped the key, and fingerprint null means it could
      // not be computed (malformed key). In both cases the user saw nothing to
      // verify, so pinning would be a blind accept — refuse it, and say so
      // rather than closing on a silent no-op.
      if (publishedKey === null || fingerprint === null) {
        closeIdentityModal();
        showToast(shellText("identity.rePinFailed"), "error");
        return;
      }
      // Surface keyring/IO failures instead of dropping them — this re-pins a
      // trust anchor, so a silent failure would leave the user believing they
      // recovered when they did not. rePinPeerIdentity returns false (it does
      // not reject) when the pin could not be persisted, so the boolean must
      // be checked too.
      void rePinPeerIdentity(userId, publishedKey)
        .then((ok: boolean) => {
          if (!ok) {
            showToast(shellText("identity.rePinFailed"), "error");
            return;
          }
          closeIdentityModal();
        })
        .catch((err: unknown) => {
          log.error("E2EE: failed to re-pin peer identity", err);
          showToast(shellText("identity.rePinFailed"), "error");
        });
    },
    onReject: () => {
      closeIdentityModal();
    },
  });
  modal.mount(document.body);
  activeIdentityModal = modal;
  // Close if the owning sidebar is destroyed while the modal is still open —
  // NOT on a re-render, which is why this is `lifetimeSignal` and not the
  // render-scoped signal.
  lifetimeSignal.addEventListener("abort", closeIdentityModal, { once: true });
}
