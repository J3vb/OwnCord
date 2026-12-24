// The connect route's QR code sign-in callbacks. Nothing here runs at import time.

import type { ApiClient } from "@lib/api";
import type { SessionScope } from "@lib/net/sessionScope";
import type { AuthResponse } from "@lib/types";
import type { QrSignInSource } from "../features/device-sign-in/signInCodePanel";
import { serverInfoFor } from "./serverHealth";

/** `completeLogin` is the connect page's shared tail of every sign-in, and `pageOwner` its scope. */
export function createQrSignIn(
  api: ApiClient,
  pageOwner: SessionScope,
  completeLogin: (host: string, username: string, result: AuthResponse) => Promise<void>,
): QrSignInSource {
  let attempt: SessionScope | null = null;
  function startAttempt(host: string): void {
    api.endSession();
    api.setConfig({ host });
    attempt = api.getSession();
  }

  return {
    supported(host) {
      const info = serverInfoFor(host);
      return info && info.qr_sign_in === true;
    },
    open(host) {
      startAttempt(host);
      return api.openDeviceCode();
    },
    claim(host, code) {
      startAttempt(host);
      return api.claimDeviceCode(code);
    },
    async poll(secret) {
      // The secret belongs to the server it came from: never after another sign-in started.
      attempt?.assertCurrent();
      return api.pollDeviceCode(secret);
    },
    async finish(host, username, token) {
      attempt?.assertCurrent();
      pageOwner.assertCurrent();
      await completeLogin(host, username, { token, requires_2fa: false });
    },
  };
}
