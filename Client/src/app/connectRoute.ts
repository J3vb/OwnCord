// The connect route: the connect page with its login, register, recover and
// TOTP callbacks, the profile callbacks, the update-required notifier, the
// periodic health check and the invite hook. Moved out of main.ts's renderPage
// connect branch verbatim. The edits: the collaborators arrive as
// arguments, the three route-scoped `let`s for the 2FA challenge live in the
// renderConnect closure, and the branch's three outputs (the page handle,
// the health refresh and the invite hook) are returned as a tuple. Nothing
// here runs at import time.

import type { ApiClient } from "@lib/api";
import { loginWithSavedPassword, readRelayedLogin } from "../features/connection/credentials";
import { createLogger } from "@lib/logger";
import { deactivatePendingMessages } from "../features/messaging/pendingMessages";
import type { ProfileManager } from "@lib/presence/profiles";
import { safeMount } from "@lib/text/safeRender";
import { isDeckDesktop } from "@lib/ui/deckMode";
import type { MountableComponent, RenderRecovery } from "@lib/text/safeRender";
import { SessionScope } from "@lib/net/sessionScope";
import { parseRegistrationMode, retentionNotice } from "@lib/types";
import type { AuthResponse } from "@lib/types";
import { bracketBareIPv6Host } from "@lib/ws";
import { createConnectPage } from "@pages/ConnectPage";
import { setTransientError, setUpdateRequiredHost, uiStore } from "@stores/ui.store";
import type { UpdateRequired } from "@stores/ui.store";
import { desktop } from "../platform/desktop";
import { connectText } from "../i18n/connect";
import { unregisterPushForHost } from "../features/push/pushInstance";
import { takePushOpens } from "../features/push/pushOpenRoute";
import { showToastWhenReady } from "@lib/ui/toast";
import { isAndroidApp } from "@lib/hostOs";
import { createAutoLogin } from "./autoLogin";
import type { DiscoverMount } from "./discoverBrowse";
import { createConnectProfiles } from "./connectProfiles";
import {
  isSignInUnwanted,
  removeSavedSignIn,
  removeUnwantedSignIns,
  retryRefusedRemovals,
} from "./credentialCleanup";
import {
  checkHealth,
  probeServerInfo,
  runHealthChecks,
  serverInfoFor,
  serverInfoProbing,
} from "./serverHealth";
import { createQrSignIn } from "./qrSignIn";
import { scheduleHealthChecks } from "./healthSchedule";
import { abandonInFlight, sessionTarget, signInPending, startSession } from "./session";

const log = createLogger("main");

/** A recovery code was just spent: say how many are left, once the app is up. */
function noteRecoveryCodesLeft(remaining: number | undefined): void {
  if (remaining === undefined) return;
  const text =
    remaining <= 0
      ? connectText("totp.recoveryLast")
      : connectText("totp.recoveryLeft", { count: String(remaining) });
  showToastWhenReady(text, "warning", () => true, 12_000);
}

/**
 * Mounts the connect page and returns [page, rerunHealth, applyInvite] as a
 * tuple, not an object: object keys survive minification, and this runs in the
 * startup chunk. `page.destroy` tears the route down; `rerunHealth` re-checks
 * the profiles' servers and, given the host of a just-trusted certificate,
 * resubmits a sign-in that certificate refused; `applyInvite` pre-fills the register form. A link that
 * arrived before the page mounted is taken from `takePendingInvite`, which
 * hands it over once and forgets it.
 */
export function renderConnect(
  api: ApiClient,
  profileManager: ProfileManager,
  appEl: HTMLElement,
  renderRecovery: RenderRecovery,
  takePendingInvite: () => { code: string; host?: string } | null,
): readonly [
  { destroy(): void },
  (acceptedHost?: string) => void,
  (code: string, host?: string) => void,
] {
  // Track partial auth state for TOTP flow
  let pendingTotpHost = "";
  let pendingTotpPartialToken = "";
  let pendingTotpUsername = "";

  const pageOwner = new SessionScope({ host: "", generation: 0 });

  // A saved sign-in the user removed is still in the credential store (the
  // store refused or failed the delete): say so while this page is up. The
  // removal is retried when the connect page next mounts.
  function reportSignInStillStored(hosts: readonly string[]): void {
    if (hosts.length === 0 || !pageOwner.isCurrent()) return;
    log.warn("Credential delete failed — the saved sign-in is still stored", { hosts });
    setTransientError(connectText("session.passwordRemoveFailed"));
  }
  const [getSavedProfiles, persistProfiles, mutateAutoLogin, ensureProfileExists] =
    createConnectProfiles(profileManager, pageOwner);

  // The web portal is bound to the server that served it: its one
  // profile is all the page lists, so no health check probes anything else.
  // Written literally so the desktop build drops every use.
  const fixedHost = __OWNCORD_WEB__ ? (desktop.serverScope.fixedHost ?? undefined) : undefined;
  const getProfileList = (): ReturnType<typeof getSavedProfiles> =>
    __OWNCORD_WEB__ && fixedHost !== undefined
      ? [
          ...getSavedProfiles().filter((p) => p.host === fixedHost),
          ...(profileManager.getAll().some((p) => p.host === fixedHost)
            ? []
            : [{ name: fixedHost, host: fixedHost, synthetic: true }]),
        ]
      : getSavedProfiles();

  // Shared tail of both login paths: branch to the 2FA challenge, or wire the
  // session. Structural rather than duplicated, so the saved-password path
  // cannot drift from the typed-password one. `password` is undefined on the
  // saved-password path — the plaintext never leaves the credential store,
  // and save_credential preserves it when none is supplied.
  async function completeLogin(
    host: string,
    username: string,
    result: AuthResponse,
    password?: string,
  ): Promise<void> {
    if (result.requires_2fa) {
      pendingTotpHost = host;
      pendingTotpPartialToken = result.partial_token ?? "";
      pendingTotpUsername = username;
      connectPage.showTotp();
      return;
    }
    if (!result.token) return;
    const remember = connectPage.getRememberPassword();
    await ensureProfileExists(host, username, remember, connectPage.getAutoConnect());
    pageOwner.assertCurrent();
    startSession(
      host,
      result.token,
      username,
      remember ? password : undefined,
      remember,
      true,
      undefined,
      connectPage.getAutoConnect(),
    );
  }

  function addServer(name: string, host: string): void {
    profileManager.addProfile({
      name,
      host,
      username: "",
      autoConnect: false,
      rememberPassword: false,
      color: "#5865F2",
    });
    persistProfiles();
    connectPage.refreshProfiles(getProfileList());
    // Check health for the new profile
    runHealthChecks(connectPage, getProfileList(), pageOwner);
  }

  let discover: DiscoverMount | undefined;
  const connectPage = createConnectPage(
    {
      // The mode is read from the per-host snapshot `runHealthChecks` fills
      // beside the health probe. Unknown (no snapshot / unrecognised value)
      // returns null, which LoginForm treats as invite-required.
      getRegistrationMode(host) {
        const info = serverInfoFor(host);
        return parseRegistrationMode(info?.registration_mode);
      },
      getRetentionNotice: (host) => retentionNotice(serverInfoFor(host)),
      ...(__OWNCORD_WEB__ ? { getServerName: (host) => serverInfoFor(host)?.name ?? null } : {}),
      // A typed host has no health row; probe it so register mode can read its mode.
      onHostSettled(host) {
        if (!serverInfoFor(host) && !serverInfoProbing(host))
          void probeServerInfo(connectPage, host, pageOwner);
      },
      async onLogin(host, username, password) {
        api.endSession();
        api.setConfig({ host });
        const attempt = api.getSession();
        const result = await api.login(username, password);
        attempt.assertCurrent();
        pageOwner.assertCurrent();
        await completeLogin(host, username, result, password);
      },
      async onLoginWithSavedPassword(host, username) {
        api.endSession();
        api.setConfig({ host });
        const attempt = api.getSession();
        // loginWithSavedPassword's own IPC await isn't cancellable, so a
        // cancelled login would otherwise hang until the backend's own
        // SAVED_LOGIN_TIMEOUT — route it through the scope so it rejects
        // promptly instead.
        const relayed = await attempt.run(loginWithSavedPassword(host, username));
        attempt.assertCurrent();
        pageOwner.assertCurrent();
        if (!relayed) {
          throw new Error(connectText("session.savedLoginUnavailable"));
        }
        // The relayed body is the same AuthResponse shape api.login returns,
        // so from here the flow is literally the typed-password one: a
        // refused credential throws to the form and touches no session state.
        const auth = await attempt.run(readRelayedLogin(relayed));
        attempt.assertCurrent();
        pageOwner.assertCurrent();
        await completeLogin(host, username, auth);
      },
      async onRegister(host, username, password, inviteCode) {
        api.endSession();
        api.setConfig({ host });
        const attempt = api.getSession();
        const result = await api.register(username, password, inviteCode);
        attempt.assertCurrent();
        pageOwner.assertCurrent();
        if (result.status === "pending_approval" || result.token === undefined) {
          // Approval mode: no session yet — an admin decides. This is
          // an expected state, not a failure, so it is an informational
          // notice rather than a red error.
          connectPage.showNotice(connectText("registration.pendingApproval"));
          return;
        }
        const remember = connectPage.getRememberPassword();
        const savedPassword = remember ? password : undefined;
        await ensureProfileExists(host, username, remember, connectPage.getAutoConnect());
        pageOwner.assertCurrent();
        startSession(
          host,
          result.token,
          username,
          savedPassword,
          remember,
          true,
          undefined,
          connectPage.getAutoConnect(),
        );
      },
      async onRecover(host, username, secret, newPassword) {
        api.endSession();
        api.setConfig({ host });
        const attempt = api.getSession();
        const result = await api.recoverAccount(username, secret, newPassword);
        attempt.assertCurrent();
        pageOwner.assertCurrent();
        // The login shape: sign the session in exactly as a login does.
        await completeLogin(host, username, result, newPassword);
      },
      qrSignIn: createQrSignIn(api, pageOwner, completeLogin),
      async onTotpSubmit(code) {
        if (!pendingTotpPartialToken) {
          log.error("TOTP submit without pending partial token");
          return;
        }
        const attempt = api.getSession();
        const result = await api.verifyTotp(code, pendingTotpPartialToken);
        attempt.assertCurrent();
        pageOwner.assertCurrent();
        if (result.token) {
          // Clear the sensitive partial token now that it has been
          // exchanged for a real session token. A rejected code must NOT
          // clear it here — the TOTP *code* is single-use (the server
          // 401s a replay), but the partial token is the short-lived 2FA
          // challenge itself and stays valid for a retry. LoginForm keeps
          // the TOTP overlay open across a failed verify for exactly that
          // retry; clearing this unconditionally (the old `finally`) made
          // every retry hit the guard above and silently do nothing.
          pendingTotpPartialToken = "";
          noteRecoveryCodesLeft(result.recovery_codes_remaining);
          const remember = connectPage.getRememberPassword();
          // "" when the saved-password placeholder was used — save_credential
          // then keeps the stored password rather than clearing it.
          const savedPassword = remember ? connectPage.getPassword() || undefined : undefined;
          await ensureProfileExists(
            pendingTotpHost,
            pendingTotpUsername,
            remember,
            connectPage.getAutoConnect(),
          );
          pageOwner.assertCurrent();
          startSession(
            pendingTotpHost,
            result.token,
            pendingTotpUsername,
            savedPassword,
            remember,
            true,
            undefined,
            connectPage.getAutoConnect(),
          );
        }
      },
      onAddProfile: addServer,
      browseServers: () => discover?.browse() ?? null,
      onDeleteProfile(profileId) {
        // Look the host up before removal: deleting a saved profile must
        // also drop its OS credential, or re-adding the same host resumes
        // the old remembered password (F11). Credentials are keyed by host,
        // so keep it while another profile still points at that server.
        const host = profileManager.getAll().find((p) => p.id === profileId)?.host;
        profileManager.removeProfile(profileId);
        if (host && !profileManager.getAll().some((p) => p.host === host)) {
          void removeSavedSignIn(host).then((removed) => {
            if (!removed) reportSignInStillStored([host]);
          });
          unregisterPushForHost(host);
          forgetServerWait(host);
        }
        persistProfiles();
        connectPage.refreshProfiles(getProfileList());
      },
      onToggleAutoLogin(profileId, enabled) {
        void mutateAutoLogin(() => profileManager.setAutoLogin(enabled ? profileId : null));
        persistProfiles();
        connectPage.refreshProfiles(getProfileList());
      },
      onAutoLoginCancel() {
        cancelAutoLogin();
        deactivatePendingMessages();
        api.endSession();
        // The overlay carrying this Cancel button goes up when the session
        // is in flight (startSession has registered listeners, and dials once
        // the dispatcher is wired): tear it down the same way the logout path does. It
        // also shows while a saved sign-in is still being checked; then
        // nothing is in flight yet, and ending the API session above drops
        // the pending answer.
        abandonInFlight();
      },
      onUpdateClient(host) {
        // The portal's update ships with the server: reloading fetches it.
        if (__OWNCORD_WEB__) location.reload();
        else mountUpdateNotifier(host);
      },
    },
    getProfileList(),
  );

  const signInUnwanted = (host: string): boolean =>
    isSignInUnwanted(host, sessionTarget()?.host, profileManager.getAll());

  // Once the profiles are loaded: retry the saved sign-in removals the
  // credential store refused while a session ran, reporting any it still
  // keeps, and on the desktop quietly remove a stored sign-in no saved server
  // keeps any more (a removal can be refused while a session is live, and the
  // app may have quit since). The web portal's store is shared by every tab
  // of the origin, so only removals the user asked for run there.
  function cleanUpSavedSignIns(): void {
    void retryRefusedRemovals(signInUnwanted).then(reportSignInStillStored);
    if (!__OWNCORD_WEB__) {
      void removeUnwantedSignIns(
        signInUnwanted,
        profileManager.getAll().map((p) => p.host),
      );
    }
  }

  const [startAutoLogin, cancelAutoLogin, forgetServerWait, resumeAfterCertAccept, switchTo] =
    createAutoLogin(
      api,
      profileManager,
      pageOwner,
      connectPage,
      ensureProfileExists,
      getProfileList,
      cleanUpSavedSignIns,
    );

  safeMount(connectPage, appEl, renderRecovery);

  // Command Deck on a desktop lays the saved servers out as a browser, in its
  // own chunk. A failed load is ignored: today's page stays as it is.
  if (isDeckDesktop()) {
    void import("../features/connection/deckServerBrowser").then(
      (m) => m.mountDeckServerBrowser(appEl, pageOwner.signal, getProfileList),
      () => {},
    );
  }

  // Discover: a page of its own in the Android app, a tab on a desktop, each in its own chunk.
  // A failed load leaves the connect page without it.
  if (!__OWNCORD_WEB__) {
    void (isAndroidApp() ? import("./discoverPage") : import("./discoverTab")).then(
      (m) => {
        discover = m.mountDiscover(appEl, pageOwner, {
          page: connectPage,
          getProfiles: getProfileList,
          addServer,
          checkHealth,
          recheck: () => runHealthChecks(connectPage, getProfileList(), pageOwner),
        });
      },
      () => {},
    );
  }

  // A server refused this client's protocol epoch as too old: state the
  // requirement on the connect page itself and offer the update there. The
  // main page's notifier never mounts on a refusal, so without this the user
  // would have to fetch the installer by hand. Subscribed, not read once:
  // on a first login or a startup auto-login this page is already mounted
  // when the refusal arrives and nothing re-renders it (no overlay exists
  // before auth_ok, so the isAuthenticated subscriber below does not
  // navigate).
  let updateNotifier: MountableComponent | null = null;
  let notifierRequest = 0;
  const mountUpdateNotifier = (host: string): void => {
    // A later refusal (another server tried from this same page) replaces
    // the banner rather than being ignored. The banner is its own chunk: only
    // the newest request mounts, and never after this page is gone.
    updateNotifier?.destroy?.();
    updateNotifier = null;
    const request = ++notifierRequest;
    import("../features/updates/UpdateNotifier")
      .then(({ createUpdateNotifier }) => {
        if (request !== notifierRequest || !pageOwner.isCurrent()) return;
        const notifier = createUpdateNotifier({
          serverUrl: `https://${bracketBareIPv6Host(host)}`,
        });
        notifier.mount(appEl);
        // The banner sits above the connect page, which then fills the rest
        // of the window instead of running a banner's height off its bottom.
        appEl.classList.add("app--banner-above");
        updateNotifier = notifier;
      })
      .catch((err: unknown) => log.warn("Update banner failed to load", { error: String(err) }));
  };
  const offerUpdate = (required: UpdateRequired | null): void => {
    if (!required) return;
    // Consume the fact: the next connect page must not re-offer it.
    setUpdateRequiredHost(null);
    connectPage.showIncompatible(required.host, required.serverEpoch, required.clientEpoch);
    if (
      !__OWNCORD_WEB__ &&
      required.serverEpoch !== null &&
      required.serverEpoch > required.clientEpoch
    ) {
      mountUpdateNotifier(required.host);
    }
  };
  const unsubUpdateRequired = uiStore.subscribeSelector((s) => s.updateRequiredHost, offerUpdate);
  offerUpdate(uiStore.getState().updateRequiredHost);

  // Periodic health check, so offline servers update when they come back.
  // Paused while hidden or signing in; the page scope stops it.
  scheduleHealthChecks(
    pageOwner.signal,
    () => runHealthChecks(connectPage, getProfileList(), pageOwner),
    signInPending,
  );

  pageOwner.addCleanup(unsubUpdateRequired);
  // Page-owned checks and listeners cannot update a later connect screen: the
  // scope's signal stops the health schedule, its cleanup drops the store subscription, and
  // destroy also tears down the update notifier and the page.
  const page = {
    destroy(): void {
      pageOwner.dispose();
      updateNotifier?.destroy?.();
      appEl.classList.remove("app--banner-above");
      connectPage.destroy?.();
    },
  };

  // Route deep-link invites into this connect page. Apply any that arrived
  // before it mounted.
  const pendingInvite = takePendingInvite();
  if (pendingInvite !== null) connectPage.applyInviteLink(pendingInvite.code, pendingInvite.host);

  startAutoLogin();

  // A tap on a saved server's push notification (the Android app) signs in to
  // that server instead of the one this page was resuming or showing.
  takePushOpens(pageOwner.signal, (host) => {
    deactivatePendingMessages();
    abandonInFlight();
    discover?.leave();
    switchTo(host);
  });

  return [
    page,
    // A health-refresh hook so trusting a first-use certificate can re-check
    // the now-reachable server without a full page navigation, and carry on
    // with the sign-in or the saved-session resume that certificate held up.
    (acceptedHost) => {
      runHealthChecks(connectPage, getProfileList(), pageOwner);
      if (acceptedHost === undefined) return;
      connectPage.resubmitAfterCertAccept(acceptedHost);
      resumeAfterCertAccept(acceptedHost);
    },
    (code, host) => {
      discover?.leave();
      connectPage.applyInviteLink(code, host);
    },
  ];
}
