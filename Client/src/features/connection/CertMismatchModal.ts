/**
 * The certificate trust prompts: a changed server TLS certificate fingerprint
 * (TOFU mismatch), and the first connection to a server with no pinned
 * certificate. Both use the .modal-overlay / .cert-* CSS from login.css.
 */

import type { MountableComponent } from "@lib/text/safeRender";
import { connectText } from "../../i18n/connect";
import { buildRow, createTrustPrompt } from "./trustPrompt";
import { matchesListedCert } from "@lib/net/listedCert";
import { discoverText } from "../../i18n/discover";
import { markSensitive } from "@lib/prefs/streamerMode";

/** The Host row; its value is hidden in streamer mode. */
function hostRow(host: string): HTMLDivElement {
  const row = buildRow(connectText("cert.host"), host, false);
  const value = row.querySelector(".cert-value");
  if (value !== null) markSensitive(value);
  return row;
}

export interface CertMismatchModalOptions {
  readonly host: string;
  readonly storedFingerprint: string;
  readonly newFingerprint: string;
  readonly onAccept: () => void;
  readonly onReject: () => void;
}

export function createCertMismatchModal(options: CertMismatchModalOptions): MountableComponent {
  return createTrustPrompt({
    titleId: "cert-mismatch-title",
    title: connectText("cert.mismatch.title"),
    closeLabel: connectText("common.close"),
    icon: "triangle-alert",
    heading: connectText("cert.mismatch.heading"),
    lines: [{ className: "cert-desc", text: connectText("cert.mismatch.description") }],
    rows: [
      hostRow(options.host),
      buildRow(connectText("cert.mismatch.previous"), options.storedFingerprint, true),
      buildRow(connectText("cert.mismatch.current"), options.newFingerprint, true),
    ],
    // Reject means Disconnect: the fail-closed default.
    rejectText: connectText("cert.mismatch.reject"),
    acceptText: connectText("cert.mismatch.accept"),
    focusReject: true,
    onAccept: options.onAccept,
    onReject: options.onReject,
  });
}

export interface CertFirstUseModalOptions {
  readonly host: string;
  readonly fingerprint: string;
  readonly onAccept: () => void;
  readonly onReject: () => void;
}

/**
 * createCertFirstUseModal — shown on the FIRST connection to a server, when no
 * certificate is pinned yet (F4/F8). The proxy refuses to send anything until
 * the user confirms this fingerprint, so an on-path attacker at first contact
 * cannot silently capture credentials. Mirrors an SSH known-hosts prompt.
 */
export function createCertFirstUseModal(options: CertFirstUseModalOptions): MountableComponent {
  const lines = [{ className: "cert-desc", text: connectText("cert.firstUse.description") }];
  // The list's word is a hint beside the prompt; the user still decides.
  const listed = matchesListedCert(options.host, options.fingerprint);
  if (listed !== null) {
    lines.push({
      className: `cert-desc ${listed ? "cert-listed" : "cert-not-listed"}`,
      text: discoverText(listed ? "cert.listed" : "cert.notListed"),
    });
  }
  return createTrustPrompt({
    titleId: "cert-first-use-title",
    title: connectText("cert.firstUse.title"),
    closeLabel: connectText("common.close"),
    icon: "triangle-alert",
    heading: connectText("cert.firstUse.heading"),
    lines,
    rows: [
      hostRow(options.host),
      buildRow(connectText("cert.firstUse.fingerprint"), options.fingerprint, true),
    ],
    rejectText: connectText("common.cancel"),
    acceptText: connectText("cert.firstUse.accept"),
    focusReject: true,
    onAccept: options.onAccept,
    onReject: options.onReject,
  });
}
