// The certificate trust-on-first-use prompts: the first-use confirmation and
// the fingerprint-mismatch prompt, plus the guard that keeps them from
// stacking. Moved out of main.ts verbatim; the only edits are that the free
// variables (ws, the router's two operations, the connect page's health
// refresh) arrive through installCertPrompts() and the session's host and
// token come from the controller's sessionTarget() accessor. Nothing here runs
// at import time: main.ts calls installCertPrompts() at the point in the boot
// order where this code used to be inline.

import { reconnectAfterCertAccept } from "@lib/net/certReconnect";
import { answeredLook } from "@lib/net/listedCert";
import { refuseOtherCert, scannedCertFor } from "@lib/net/scannedCert";
import { createLogger } from "@lib/logger";
import { isCertDeclined, normalizeHostForCertCompare } from "@lib/ws";
import type { CertTofuEvent, WsClient } from "@lib/ws";
import { authStore, clearAuth } from "@stores/auth.store";
import { setTransientError } from "@stores/ui.store";
import { connectText } from "../i18n/connect";
import type { PageId } from "./context";
import { abandonInFlight, sessionTarget } from "./session";

const log = createLogger("main");

let ws: WsClient;
let getPage: () => PageId;
let navigate: (page: PageId) => void;
let rerunHealth: (acceptedHost: string) => void;

// Shared guard so the first-use and mismatch cert modals never stack.
let certModalActive = false;

// The modals only open on a cert event, so they load on demand and stay out of
// the startup closure. A failed load (or a modal that throws while opening)
// releases the guard so a later event retries, then runs `onFail`.
function withCertModals(
  open: (m: typeof import("../features/connection/CertMismatchModal")) => void,
  onFail: () => void,
): void {
  void import("../features/connection/CertMismatchModal").then(open).catch((err: unknown) => {
    log.error("Failed to open certificate modal", err);
    certModalActive = false;
    onFail();
  });
}

// A mismatch the user never got to answer must fail closed. Only tear down the
// live session when the mismatch is FOR that session's host — a rotated cert on
// an unrelated saved profile must not disconnect and log out an unrelated
// authenticated session. Returns whether it told the user why.
function dropSessionOnMismatch(host: string): boolean {
  if (host !== normalizeHostForCertCompare(sessionTarget()?.host ?? "")) return false;
  if (authStore.getState().isAuthenticated) {
    ws.disconnect();
    clearAuth();
    navigate("connect");
    return false;
  }
  // Before the first auth_ok the logout subscriber never fires (the flag was
  // already false), so tear the attempt down here the way a cancelled
  // auto-login does, and end its spinner with the reason.
  clearAuth();
  abandonInFlight();
  setTransientError(connectText("cert.notAccepted"));
  navigate("connect");
  return true;
}

/** Ask natively to pin a first certificate, then carry on with what it held up. `scanned` is the
 *  code that named this certificate, when one did. */
async function trustFirstUse(evt: CertTofuEvent, scanned?: string): Promise<void> {
  try {
    await ws.acceptCertFingerprint(evt.host, evt.fingerprint, scanned);
    // Refresh server health so the now-trusted host becomes reachable,
    // resubmit a sign-in this certificate refused, and resume a pending
    // connect if one was in flight — but only when it was pending for
    // THIS host. Accepting a first-use cert for one
    // profile must not force-reconnect (or churn) a session already
    // live for a different host.
    rerunHealth(evt.host);
    const target = sessionTarget();
    if (target?.token && evt.host === normalizeHostForCertCompare(target.host)) {
      ws.connect(target);
    }
  } catch (err) {
    if (isCertDeclined(err)) {
      log.info("First-use certificate not accepted", { host: evt.host });
      setTransientError(connectText("cert.notAccepted"));
    } else {
      log.error("Failed to trust first-use certificate", err);
    }
  } finally {
    certModalActive = false;
  }
}

/**
 * Registers the certificate prompts against the ws client and starts the
 * native cert listener. `recheck` re-checks the connect page's servers
 * and resubmits a sign-in the accepted host's certificate refused (a no-op
 * when the page is not mounted). Positional rather than an options object:
 * object keys survive minification, and this runs in the startup chunk.
 */
export function installCertPrompts(
  wsClient: WsClient,
  currentPage: () => PageId,
  navigateTo: (page: PageId) => void,
  recheck: (acceptedHost: string) => void,
): void {
  ws = wsClient;
  getPage = currentPage;
  navigate = navigateTo;
  rerunHealth = recheck;

  // First-use certificate confirmation (F4/F8). The Rust proxy REJECTS the first
  // connection to a server until the user confirms its fingerprint, so no
  // credential is ever sent to an unconfirmed host. This fires during the connect
  // page's health check (the first TLS contact), before login.
  ws.onCertFirstUse((evt: CertTofuEvent) => {
    if (answeredLook(evt.host) || certModalActive) return;
    // Someone scanned a code that names this server's certificate: that comparison replaces the
    // first prompt, and another certificate is refused without the offer to trust it.
    const scanned = scannedCertFor(evt.host);
    if (scanned !== null && scanned.fingerprint !== evt.fingerprint.toLowerCase()) {
      log.warn("Certificate is not the one in the scanned code", { host: evt.host });
      if (!refuseOtherCert(scanned)) setTransientError(connectText("cert.notTheScannedOne"));
      return;
    }
    certModalActive = true;
    if (scanned !== null) {
      void trustFirstUse(evt, scanned.text);
      return;
    }
    withCertModals(
      ({ createCertFirstUseModal }) => {
        const modal = createCertFirstUseModal({
          host: evt.host,
          fingerprint: evt.fingerprint,
          onAccept: () => {
            // The guard stays set until the native confirmation settles, so a
            // repeated event cannot mount a second modal behind the OS dialog.
            modal.destroy?.();
            void trustFirstUse(evt);
          },
          onReject: () => {
            modal.destroy?.();
            certModalActive = false;
          },
        });
        modal.mount(document.body);
      },
      () => {},
    );
  });
  ws.onCertMismatch((evt: CertTofuEvent) => {
    if (certModalActive) return;
    certModalActive = true;
    withCertModals(
      ({ createCertMismatchModal }) => {
        const reject = (): boolean => {
          modal.destroy?.();
          certModalActive = false;
          return dropSessionOnMismatch(evt.host);
        };

        const modal = createCertMismatchModal({
          host: evt.host,
          storedFingerprint: evt.storedFingerprint ?? connectText("common.unknown"),
          newFingerprint: evt.fingerprint,
          onAccept: () => {
            // The guard stays set until the native confirmation settles, so a
            // repeated event cannot mount a second modal behind the OS dialog.
            modal.destroy?.();
            void (async () => {
              try {
                await ws.acceptCertFingerprint(evt.host, evt.fingerprint);
                // As after a first-use accept: re-check the server and carry on
                // with a sign-in the changed certificate held up.
                rerunHealth(evt.host);
                const target = sessionTarget();
                if (target?.token && evt.host === normalizeHostForCertCompare(target.host)) {
                  reconnectAfterCertAccept(
                    ws,
                    { getCurrentPage: getPage, navigate },
                    target.host,
                    target.token,
                  );
                }
              } catch (err) {
                if (isCertDeclined(err)) {
                  log.info("Certificate not accepted", { host: evt.host });
                  if (!reject()) setTransientError(connectText("cert.notAccepted"));
                } else {
                  log.error("Failed to accept cert fingerprint", err);
                }
              } finally {
                certModalActive = false;
              }
            })();
          },
          onReject: reject,
        });
        modal.mount(document.body);
      },
      () => dropSessionOnMismatch(evt.host),
    );
  });

  // Register the global cert-tofu listener now so first-use / mismatch prompts
  // are received during the connect page's health checks, before any WS connect.
  ws.startCertListener().catch((err: unknown) =>
    log.warn("cert listener registration failed", err),
  );
}
