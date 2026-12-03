// UpdateNotifier — shows a non-modal banner when a client update is available.
// Mounts at the top of the main page and allows the user to update or dismiss.
// On a phone the main page's banner is a card docked in the toast stack above
// the composer instead, where a thumb reaches it and nothing hides it under
// the status bar; it moves between the two as the layout changes (rotation,
// a resized window), as one element, so a download's progress carries over.

import { createElement, appendChildren, setText } from "@lib/dom";
import { Disposable } from "@lib/disposable";
import { isPhoneLayout, onPhoneLayoutChange } from "@lib/ui/bottomSheet";
import { dockNotice } from "@lib/ui/toast";
import { createIcon } from "@lib/icons";
import type { IconName } from "@lib/icons";
import { createLogger } from "@lib/logger";
import { downloadAndInstallUpdate, subscribeToUpdateInstall } from "@lib/net/updater";
import { createUpdateChecker } from "./updateChecker";
import type { UpdateCheckReason, UpdateOutcome } from "./updateChecker";
import {
  getAvailableUpdate,
  setAvailableUpdate,
  setAvailableUpdateDismissed,
} from "./availableUpdate";
import {
  formatDownloadSize,
  installStateAnnouncement,
  installStateText,
  isActionableFailure,
  meteredUpdateNote,
  offerText,
} from "./installText";
import { loadDismissedUpdate, saveDismissedUpdate } from "./updateDismissal";
import { openSettings, uiStore } from "@stores/ui.store";
import type { DownloadProgress, UpdateInstallState } from "@lib/net/updater";
import type { MountableComponent } from "@lib/text/safeRender";
import { connectText } from "../../i18n/connect";

const log = createLogger("update-notifier");

export interface UpdateNotifierOptions {
  readonly serverUrl: string;
  /** Keep checking while mounted — on an interval and after a reconnect —
   *  and take the Settings "Check for updates" button.
   *  The main page sets it; the connect page's refused-client notifier needs
   *  the one startup check only. */
  readonly keepChecking?: boolean;
  /** On the phone layout, dock the banner in the toast stack as a card. The
   *  main page sets it; the connect page has no toast stack. */
  readonly dockOnPhone?: boolean;
}

const MANUAL_KEY = "manual-upgrade";

export { formatDownloadProgress, formatDownloadSize } from "./installText";

export function isWindows(): boolean {
  return typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent);
}

/** The banner's fixed frame: an icon tile, then a body for the headline and
 *  its second line. Callers add the actions after the body. */
function buildFrame(banner: HTMLDivElement, icon: IconName, headline: string): HTMLDivElement {
  const tile = createElement("div", { class: "update-banner-icon" });
  tile.appendChild(createIcon(icon, 18));
  const body = createElement("div", { class: "update-banner-body" });
  body.appendChild(createElement("span", { class: "update-banner-text" }, headline));
  banner.replaceChildren(tile, body);
  return body;
}

function buildProgressBar(p: DownloadProgress): HTMLDivElement | null {
  const size = formatDownloadSize(p);
  if (size === null || p.total === null) return null;
  const pct = Math.min(100, Math.max(0, (p.received / p.total) * 100));
  const row = createElement("div", { class: "update-banner-sub" });
  // The headline already carries the percentage; the bar repeats it visually.
  const track = createElement("div", { class: "update-banner-progress", "aria-hidden": "true" });
  const fill = createElement("div", { class: "update-banner-progress-fill" });
  fill.style.width = `${pct}%`;
  track.appendChild(fill);
  appendChildren(row, track, createElement("span", { class: "update-banner-size" }, size));
  return row;
}

export function createUpdateNotifier(options: UpdateNotifierOptions): MountableComponent {
  const { serverUrl, keepChecking = false, dockOnPhone = false } = options;
  /** Owns the phone/desktop layout watch while mounted. */
  let layoutWatch: Disposable | null = null;
  let container: Element | null = null;
  let banner: HTMLDivElement | null = null;
  /** Polite live region carrying the coarse install status, so a screen
   *  reader hears "update available / downloading / installed / failed" once —
   *  never the once-a-percent progress tick, which would read out continuously. */
  let liveRegion: HTMLDivElement | null = null;
  /** What the user last dismissed on this page (a version, or MANUAL_KEY):
   *  that same offer is not shown again by a background check, a newer one is.
   *  On the phone a put-off version is also kept in prefs (updateDismissal). */
  let dismissedKey: string | null = null;
  /** The offer the banner currently shows. */
  let shownKey: string | null = null;
  /** The version the install button installs: the one the banner showed. */
  let offeredVersion: string | undefined;
  let checkTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribeInstall: (() => void) | null = null;
  let unsubscribeOutcome: (() => void) | null = null;
  let unsubscribeStatus: (() => void) | null = null;
  const checker = createUpdateChecker({ serverUrl });
  let installState: UpdateInstallState = { status: "idle" };

  function announce(text: string): void {
    // Idempotent: re-setting identical text on a live region can re-read it,
    // and the download phase fires this on every progress tick.
    if (liveRegion !== null && liveRegion.textContent !== text) setText(liveRegion, text);
  }

  /** Dock the banner as the phone card, or put it at the top of the page. */
  function placeBanner(el: HTMLDivElement): void {
    const docked = dockOnPhone && isPhoneLayout() && dockNotice(el);
    el.classList.toggle("update-banner--docked", docked);
    if (!docked && container !== null) container.prepend(el);
  }

  /** Whether a put-off version outlives this page: only the phone card, whose
   *  menu dot and drawer row bring the offer back. The desktop banner has no
   *  such way back, so there Later lasts for this page only. */
  function keepsPutOff(): boolean {
    return dockOnPhone && isPhoneLayout();
  }

  function isDismissed(key: string): boolean {
    if (key === dismissedKey) return true;
    return key !== MANUAL_KEY && keepsPutOff() && loadDismissedUpdate() === key;
  }

  /** The user closed the banner: this offer is not shown again by a
   *  background check, and the phone points at it from the menu instead. A
   *  banner that names no offer records nothing, so it never clears an
   *  earlier put-off. */
  function dismissBanner(): void {
    const key = shownKey;
    if (key !== null) {
      dismissedKey = key;
      if (key !== MANUAL_KEY && keepsPutOff()) saveDismissedUpdate(key);
    }
    removeBanner();
    setAvailableUpdateDismissed(true);
  }

  function installBusy(): boolean {
    return (
      installState.status !== "idle" &&
      !(installState.status === "failed" && !installState.restartRequired)
    );
  }

  function handleOutcome(outcome: UpdateOutcome, reason: UpdateCheckReason): void {
    // The About tab reads the offer even when the banner was dismissed.
    if (outcome.kind === "available") {
      setAvailableUpdate({ version: outcome.version, body: outcome.body, serverUrl });
    } else if (outcome.kind !== "failed") {
      setAvailableUpdate(null);
    }
    if (installBusy()) return;
    const key =
      outcome.kind === "available"
        ? outcome.version
        : outcome.kind === "manual-upgrade"
          ? MANUAL_KEY
          : null;
    if (key === null) return;
    // The user asked (Settings → Check for updates): a dismissal does not apply.
    if (reason === "manual") forgetDismissal(key);
    else if (isDismissed(key)) {
      // Put off on an earlier start: the phone's menu still points at it.
      if (shownKey !== key && outcome.kind === "available") setAvailableUpdateDismissed(true);
      return;
    }
    if (shownKey === key) return;
    removeBanner();
    if (outcome.kind === "available") showBanner(outcome.version);
    else showManualUpgradeBanner(outcome.kind === "manual-upgrade" && outcome.unconfirmed === true);
  }

  function forgetDismissal(key: string): void {
    dismissedKey = null;
    if (key !== MANUAL_KEY && loadDismissedUpdate() !== null) saveDismissedUpdate(null);
  }

  /**
   * A package install (see `manual_upgrade` in `@lib/net/updater`): the server
   * serves no updater artifact for it, so the check can never report an
   * available update however far behind the client is. Answering that with
   * silence would be a claim — "you are up to date" — the user cannot check.
   *
   * `unconfirmed` is the .deb install that can update itself but was given no
   * offer (an older server, one withholding the release, a release without a
   * .deb). It may well be current, so it is told only that the server offered
   * nothing, not that the install cannot update itself.
   */
  function showManualUpgradeBanner(unconfirmed: boolean): void {
    if (container === null || banner !== null) return;

    const text = connectText(unconfirmed ? "update.unconfirmed" : "update.unavailable");
    banner = createElement("div", { class: "update-banner" });
    shownKey = MANUAL_KEY;
    buildFrame(banner, "triangle-alert", text);

    const dismissBtn = createElement(
      "button",
      { class: "update-banner-btn update-banner-later" },
      connectText("update.dismiss"),
    );
    dismissBtn.addEventListener("click", dismissBanner);

    banner.appendChild(dismissBtn);
    placeBanner(banner);
    announce(text);
  }

  function showBanner(version: string): void {
    if (container === null || banner !== null) return;

    banner = createElement("div", { class: "update-banner" });
    shownKey = version;
    offeredVersion = version;
    const headline = offerText(version);
    const body = buildFrame(banner, "download", headline);
    // Tapping Update Now downloads the whole update: say so on mobile data.
    const metered = meteredUpdateNote();
    if (metered !== null) {
      body.appendChild(
        createElement("span", { class: "update-banner-sub update-banner-metered" }, metered),
      );
    }

    // The notes live on the About tab's update card, which reads the same offer.
    const notesBtn = createElement(
      "button",
      { class: "update-banner-link", type: "button" },
      connectText("update.seeWhatsNew"),
    );
    // i18n-exempt: settings tab key, not shown text
    notesBtn.addEventListener("click", () => openSettings("About"));

    const updateBtn = createElement(
      "button",
      { class: "update-banner-btn update-banner-install" },
      connectText("update.now"),
    );
    updateBtn.addEventListener("click", () => {
      void installUpdate();
    });

    const laterBtn = createElement(
      "button",
      { class: "update-banner-btn update-banner-later" },
      connectText("update.later"),
    );
    laterBtn.addEventListener("click", dismissBanner);

    appendChildren(banner, notesBtn, updateBtn, laterBtn);
    if (isWindows()) {
      // The Windows installer is unsigned, so SmartScreen warns when the
      // updater launches it. Say so before the click, not as a surprise.
      const warning = createElement("span", {
        class: "update-banner-warning update-banner-sub",
        id: "update-banner-warning",
      });
      warning.appendChild(createIcon("triangle-alert", 13));
      warning.append(connectText("update.smartScreen"));
      body.appendChild(warning);
      updateBtn.setAttribute("aria-describedby", "update-banner-warning");
    }
    placeBanner(banner);
    setAvailableUpdateDismissed(false);
    announce(headline);
  }

  function installUpdate(): void {
    void downloadAndInstallUpdate(serverUrl, offeredVersion).catch((err: unknown) => {
      log.error("Update install failed", { error: String(err) });
    });
  }

  function onInstallState(state: UpdateInstallState): void {
    renderInstallState(state);
    // Nothing was downloaded. The banner says so, with Retry and Dismiss, and
    // a fresh check replaces it with the version the server offers now (the
    // About tab follows the same offer). A failed check leaves it actionable.
    if (state.status === "failed" && state.reason === "version-changed") {
      void checker.checkNow("manual");
    }
  }

  function renderInstallState(state: UpdateInstallState): void {
    installState = state;
    if (container === null || state.status === "idle") return;
    if (banner === null) {
      banner = createElement("div", { class: "update-banner" });
      // An install started elsewhere (Settings > About): the banner stands for
      // the offer it installs, so dismissing it puts that version off.
      shownKey = getAvailableUpdate()?.version ?? offeredVersion ?? null;
      placeBanner(banner);
      setAvailableUpdateDismissed(false);
    }
    const text = installStateText(state);
    const body = buildFrame(
      banner,
      isActionableFailure(state) ? "triangle-alert" : "download",
      text,
    );
    if (state.status === "downloading" && state.progress !== null) {
      const bar = buildProgressBar(state.progress);
      if (bar !== null) body.appendChild(bar);
    }

    // Announce only the coarse transition. A percentage tick is not a new
    // event; reading "Downloading update… 47%" every frame is noise, so the
    // live region keeps the phase and updates only when it changes.
    announce(installStateAnnouncement(state));

    if (state.status === "failed") appendFailureActions(banner, state);
  }

  function appendFailureActions(
    target: HTMLDivElement,
    state: Extract<UpdateInstallState, { status: "failed" }>,
  ): void {
    if (!state.restartRequired) {
      const retryBtn = createElement(
        "button",
        { class: "update-banner-btn update-banner-install" },
        connectText("update.retry"),
      );
      retryBtn.addEventListener("click", installUpdate);
      target.appendChild(retryBtn);
    }
    const dismissBtn = createElement(
      "button",
      { class: "update-banner-btn update-banner-later" },
      connectText("update.dismiss"),
    );
    dismissBtn.addEventListener("click", dismissBanner);
    target.appendChild(dismissBtn);
  }

  function removeBanner(): void {
    if (banner !== null) {
      banner.remove();
      banner = null;
      shownKey = null;
    }
  }

  function mount(target: Element): void {
    container = target;
    // Present from mount, empty: a screen reader skips a live region inserted
    // already filled. The banner text itself is visual-only; this carries the
    // phase so an update is heard once without reading every progress tick.
    liveRegion = createElement("div", {
      class: "sr-only",
      role: "status",
      "aria-live": "polite",
      "aria-atomic": "true",
      "data-testid": "update-announce",
    });
    target.appendChild(liveRegion);
    if (dockOnPhone) {
      layoutWatch = new Disposable();
      onPhoneLayoutChange(() => {
        if (banner !== null) placeBanner(banner);
      }, layoutWatch.signal);
    }
    unsubscribeInstall = subscribeToUpdateInstall(onInstallState);
    unsubscribeOutcome = checker.onOutcome(handleOutcome);
    if (keepChecking) {
      // A socket that comes back may be an updated server: ask again. Read-only
      // use of the store; this is not a ws.on handler and writes nothing.
      let wasDown = false;
      unsubscribeStatus = uiStore.subscribeSelector(
        (s) => s.connectionStatus,
        (status) => {
          if (status !== "connected") wasDown = true;
          else if (wasDown) {
            wasDown = false;
            checker.notifyReconnected();
          }
        },
      );
      checker.start();
    }
    // Delay the first check slightly so the main UI renders first
    checkTimer = setTimeout(() => {
      checkTimer = null;
      if (!installBusy()) void checker.checkNow("startup");
    }, 3000);
  }

  function destroy(): void {
    unsubscribeInstall?.();
    unsubscribeInstall = null;
    unsubscribeOutcome?.();
    unsubscribeOutcome = null;
    unsubscribeStatus?.();
    unsubscribeStatus = null;
    layoutWatch?.destroy();
    layoutWatch = null;
    checker.stop();
    if (checkTimer !== null) {
      clearTimeout(checkTimer);
      checkTimer = null;
    }
    removeBanner();
    // Another server may offer a different version, or none.
    setAvailableUpdate(null);
    setAvailableUpdateDismissed(false);
    liveRegion?.remove();
    liveRegion = null;
    container = null;
  }

  return { mount, destroy };
}
