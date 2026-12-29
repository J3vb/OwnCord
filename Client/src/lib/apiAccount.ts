// REST calls for sign-in and the signed-in account: auth, profile, sessions, recovery, privacy, notes, reports and appeals.

import type {
  AuthResponse,
  DeviceCodeAdded,
  DeviceCodeClaimed,
  DeviceCodeOpened,
  DeviceCodePoll,
  DeviceCodeRequest,
  RegisterResponse,
  MemberResponse,
  UploadResponse,
  PartialSuccessResponse,
} from "./types";
import {
  DELETE_ACCOUNT_TIMEOUT_MS,
  LOGOUT_TIMEOUT_MS,
  ApiClientError,
  type RecoveryKitIssue,
  type RecoveryKitStatus,
  type UserNote,
  type DmPrivacy,
  type SessionInfo,
  type RevokeAllSessionsResponse,
  type OwnApiToken,
} from "./apiShared";
import type { ApiTransport } from "./apiShared";
import { cleanPhoto } from "./media/cleanPhoto";

/** The auth and account calls of the REST client. */
export function createAccountApi(t: ApiTransport) {
  return {
    // ── Auth ──────────────────────────────────────────────

    /** A refused credential (401) is a form error, not a session expiring:
     *  the sign-in calls skip the global 401 sink, as confirmTotp does. */
    login(username: string, password: string, signal?: AbortSignal): Promise<AuthResponse> {
      return t.request("AuthResponse", "POST", "/auth/login", { username, password }, signal, {
        skipUnauthorized: true,
      });
    },

    register(
      username: string,
      password: string,
      inviteCode: string,
      signal?: AbortSignal,
    ): Promise<RegisterResponse> {
      return t.request(
        "RegisterResponse",
        "POST",
        "/auth/register",
        { username, password, invite_code: inviteCode },
        signal,
      );
    },

    /** Revokes this session's token. It runs outside the session's scope, so the
     *  session teardown that follows a logout cannot cancel it, and a 401 (the
     *  token is already gone) does not start a second logout. */
    logout(signal?: AbortSignal): Promise<void> {
      return t.request("NoBody", "POST", "/auth/logout", undefined, signal, {
        detached: true,
        skipUnauthorized: true,
        timeoutMs: LOGOUT_TIMEOUT_MS,
      });
    },

    verifyTotp(code: string, partialToken: string, signal?: AbortSignal): Promise<AuthResponse> {
      return t.request("AuthResponse", "POST", "/auth/verify-totp", { code }, signal, {
        token: partialToken,
        skipUnauthorized: true,
      });
    },

    /** POST /auth/recover. `secret` is a recovery kit secret or an
     *  owner-issued recovery credential; the server tells them apart by
     *  shape, so both travel in `kit_secret`. Answers the login shape. */
    recoverAccount(
      username: string,
      secret: string,
      newPassword: string,
      signal?: AbortSignal,
    ): Promise<AuthResponse> {
      return t.request(
        "AuthResponse",
        "POST",
        "/auth/recover",
        { username, kit_secret: secret, new_password: newPassword },
        signal,
        { skipUnauthorized: true },
      );
    },

    /** A QR code that a signed-in phone scans to sign this device in. */
    openDeviceCode(signal?: AbortSignal): Promise<DeviceCodeOpened> {
      return t.request("DeviceCodeOpened", "POST", "/auth/device-code", undefined, signal, {
        skipUnauthorized: true,
      });
    },

    /** Answer the QR code a signed-in computer shows, to sign this device in. */
    claimDeviceCode(code: string, signal?: AbortSignal): Promise<DeviceCodeClaimed> {
      return t.request("DeviceCodeClaimed", "POST", "/auth/device-code/claim", { code }, signal, {
        skipUnauthorized: true,
      });
    },

    /** How that sign-in stands; once approved, the answer carries the session token. */
    pollDeviceCode(secret: string, signal?: AbortSignal): Promise<DeviceCodePoll> {
      return t.request("DeviceCodePoll", "POST", "/auth/device-code/poll", { secret }, signal, {
        skipUnauthorized: true,
      });
    },

    /** The server drops this session's socket while it erases, so the redial can end the
     *  session before the answer arrives: the request runs outside the session's scope and
     *  survives that teardown. */
    deleteAccount(password: string, signal?: AbortSignal): Promise<void> {
      return t.request("NoBody", "DELETE", "/auth/account", { password }, signal, {
        detached: true,
        skipUnauthorized: true,
        timeoutMs: DELETE_ACCOUNT_TIMEOUT_MS,
      });
    },

    // ── Users ─────────────────────────────────────────────

    getMe(signal?: AbortSignal): Promise<MemberResponse> {
      return t.request("MemberResponse", "GET", "/auth/me", undefined, signal);
    },

    updateProfile(
      data: {
        username?: string;
        avatar?: string;
        identity_public_key?: string;
        /** Omit to leave unchanged; "" clears the field. */
        display_name?: string;
        about?: string;
        /** `#rgb` / `#rrggbb`; omit to leave unchanged, "" clears. */
        banner_color?: string;
      },
      signal?: AbortSignal,
    ): Promise<MemberResponse> {
      return t.request("MemberResponse", "PATCH", "/users/me", data, signal);
    },

    /**
     * Upload an avatar image (PNG/JPEG/WebP, max 1 MB, max 1024x1024).
     *
     * Multipart rather than JSON for the same reason attachments are, and it
     * shares uploadFile's shape: no Content-Type header (the browser has to
     * set the multipart boundary) and the bearer token attached by hand.
     * On success the server has already pointed the user's avatar at the
     * served file and broadcast a user_update.
     */
    async uploadAvatar(file: File, signal?: AbortSignal): Promise<UploadResponse> {
      const formData = new FormData();
      formData.append("file", await t.session.run(cleanPhoto(file)));

      return t.request("UploadResponse", "POST", "/users/me/avatar", formData, signal, {
        multipart: true,
      });
    },

    /**
     * Remove the signed-in user's avatar and return the updated user.
     * `DELETE /users/me/avatar`; an older server answers 405, so fall back to
     * `PATCH /users/me` with the current username and `avatar: ""`.
     */
    async removeAvatar(currentUsername: string, signal?: AbortSignal): Promise<MemberResponse> {
      try {
        return await t.request("MemberResponse", "DELETE", "/users/me/avatar", undefined, signal);
      } catch (err) {
        if (!(err instanceof ApiClientError) || err.status !== 405) throw err;
        return t.request(
          "MemberResponse",
          "PATCH",
          "/users/me",
          { username: currentUsername, avatar: "" },
          signal,
        );
      }
    },

    /**
     * Upload a profile banner (PNG/JPEG/WebP, max 1 MiB, max 1920x960).
     * `POST /users/me/banner`. A server with attachment storage off advertises
     * `profile_banners` but does not mount this route, so it answers 404; the
     * caller turns that into its own message. On success the server has already
     * broadcast a user_update.
     */
    async uploadBanner(file: File, signal?: AbortSignal): Promise<UploadResponse> {
      const formData = new FormData();
      formData.append("file", await t.session.run(cleanPhoto(file)));

      return t.request("UploadResponse", "POST", "/users/me/banner", formData, signal, {
        multipart: true,
      });
    },

    /** Remove the signed-in user's banner image and return the updated user.
     *  `DELETE /users/me/banner`; the colour is cleared by `updateProfile`. */
    removeBanner(signal?: AbortSignal): Promise<MemberResponse> {
      return t.request("MemberResponse", "DELETE", "/users/me/banner", undefined, signal);
    },

    changePassword(
      currentPassword: string,
      newPassword: string,
      revokeApiTokens = false,
      signal?: AbortSignal,
    ): Promise<PartialSuccessResponse | undefined> {
      // 204 on full success; 200 with a warning body when the password
      // changed but the other sessions or API tokens could not be revoked.
      return t.request(
        "PartialSuccessOrNone",
        "PUT",
        "/users/me/password",
        {
          old_password: currentPassword,
          new_password: newPassword,
          revoke_api_tokens: revokeApiTokens,
        },
        signal,
      );
    },

    enableTotp(
      password: string,
      signal?: AbortSignal,
    ): Promise<{ qr_uri: string; backup_codes: string[] }> {
      return t.request("TotpEnrolment", "POST", "/users/me/totp/enable", { password }, signal);
    },

    confirmTotp(
      password: string,
      code: string,
      signal?: AbortSignal,
    ): Promise<PartialSuccessResponse | undefined> {
      // Unlike every other endpoint on this client, a wrong answer here
      // (an invalid enrollment code) is reported as 401 UNAUTHORIZED rather
      // than 400/403 — see doFetch's `skipUnauthorized`. Without this the
      // global session-expiry sink would fire on a mistyped code, signing
      // the user out and deleting their stored credential for a session
      // that was never actually invalid.
      return t.request(
        "PartialSuccessOrNone",
        "POST",
        "/users/me/totp/confirm",
        { password, code },
        signal,
        {
          skipUnauthorized: true,
        },
      );
    },

    disableTotp(
      password: string,
      signal?: AbortSignal,
    ): Promise<PartialSuccessResponse | undefined> {
      return t.request("PartialSuccessOrNone", "DELETE", "/users/me/totp", { password }, signal);
    },

    /** Replace the emergency recovery codes; the new set is returned once. */
    regenerateRecoveryCodes(
      password: string,
      signal?: AbortSignal,
    ): Promise<{ backup_codes: string[] }> {
      return t.request(
        "RecoveryCodes",
        "POST",
        "/users/me/totp/recovery-codes",
        { password },
        signal,
      );
    },

    /** Issue (or replace) the recovery kit; the server generates the secret. */
    enrolRecoveryKit(password: string, signal?: AbortSignal): Promise<RecoveryKitIssue> {
      return t.request("RecoveryKitIssue", "POST", "/users/me/recovery-kit", { password }, signal);
    },

    getRecoveryKitStatus(signal?: AbortSignal): Promise<RecoveryKitStatus> {
      return t.request("RecoveryKitStatus", "GET", "/users/me/recovery-kit", undefined, signal);
    },

    /** The caller's private note about `userId` ("" when none). Callers wrap in try/catch. */
    getUserNote(userId: number, signal?: AbortSignal): Promise<UserNote> {
      return t.request("UserNote", "GET", `/users/me/notes/${userId}`, undefined, signal);
    },

    /** Store (or, when empty after trimming, delete) the caller's note about
     *  `userId`; resolves to the stored value. Callers wrap in try/catch. */
    putUserNote(userId: number, note: string, signal?: AbortSignal): Promise<UserNote> {
      return t.request("UserNote", "PUT", `/users/me/notes/${userId}`, { note }, signal);
    },

    /** The caller's DM privacy settings. Callers wrap in try/catch. */
    getDmPrivacy(signal?: AbortSignal): Promise<DmPrivacy> {
      return t.request("DmPrivacy", "GET", "/users/me/privacy", undefined, signal);
    },

    /** Replace both DM privacy settings; resolves to the stored values. Callers wrap in try/catch. */
    putDmPrivacy(settings: DmPrivacy, signal?: AbortSignal): Promise<DmPrivacy> {
      return t.request("DmPrivacy", "PUT", "/users/me/privacy", settings, signal);
    },

    getSessions(signal?: AbortSignal): Promise<SessionInfo[]> {
      const owner = t.session;
      return t
        .request("SessionsListResponse", "GET", "/users/me/sessions", undefined, signal)
        .then((r) => {
          owner.assertCurrent();
          return r.sessions;
        });
    },

    revokeSession(sessionId: number, signal?: AbortSignal): Promise<void> {
      return t.request("NoBody", "DELETE", `/users/me/sessions/${sessionId}`, undefined, signal);
    },

    getApiTokens(signal?: AbortSignal): Promise<readonly OwnApiToken[]> {
      const owner = t.session;
      return t
        .request("OwnApiTokensListResponse", "GET", "/users/me/api-tokens", undefined, signal)
        .then((r) => {
          owner.assertCurrent();
          return r.tokens;
        });
    },

    revokeApiToken(tokenId: number, signal?: AbortSignal): Promise<void> {
      return t.request("NoBody", "DELETE", `/users/me/api-tokens/${tokenId}`, undefined, signal);
    },

    /** A QR code that signs a new device in to this account. */
    addDevice(password: string, signal?: AbortSignal): Promise<DeviceCodeAdded> {
      return t.request("DeviceCodeAdded", "POST", "/users/me/device-codes", { password }, signal);
    },

    /** Answer the QR code a signed-out device shows, to sign it in to this account. */
    scanDeviceCode(code: string, signal?: AbortSignal): Promise<DeviceCodeRequest> {
      return t.request(
        "DeviceCodeRequest",
        "POST",
        "/users/me/device-codes/scan",
        { code },
        signal,
      );
    },

    getDeviceCode(id: string, signal?: AbortSignal): Promise<DeviceCodeRequest> {
      return t.request(
        "DeviceCodeRequest",
        "GET",
        `/users/me/device-codes/${id}`,
        undefined,
        signal,
      );
    },

    /** Approve with the number the new device shows; a wrong number ends the sign-in. */
    approveDeviceCode(id: string, number: string, signal?: AbortSignal): Promise<void> {
      return t.request(
        "NoBody",
        "POST",
        `/users/me/device-codes/${id}/approve`,
        { number },
        signal,
      );
    },

    cancelDeviceCode(id: string, signal?: AbortSignal): Promise<void> {
      return t.request("NoBody", "DELETE", `/users/me/device-codes/${id}`, undefined, signal);
    },

    revokeAllSessions(signal?: AbortSignal): Promise<RevokeAllSessionsResponse> {
      return t.request(
        "RevokeAllSessionsResponse",
        "DELETE",
        "/users/me/sessions",
        undefined,
        signal,
      );
    },
  };
}
