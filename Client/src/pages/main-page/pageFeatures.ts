// Page-lifetime features that only need to start with the page and stop with
// it. A new one adds an entry here, not to MainPage.
import { bracketBareIPv6Host } from "@lib/ws";
import { openSettings } from "@stores/ui.store";
import { createUpdateNotifier } from "../../features/updates/UpdateNotifier";
import { startUpdateLaterCue } from "../../features/updates/updateLaterCue";
import { desktop } from "../../platform/desktop";
import { startVoiceUiSounds } from "../../features/voice/uiSounds";
import type { PageState } from "./pageState";

/** Starts a feature on the page in `st`. A feature loaded on demand must check
 *  `st.tornDown` once its chunk arrives: destroy() sets it before it runs the
 *  unsubscribers, so a stopper pushed while it is false always runs. */
export type PageFeature = (st: PageState, root: HTMLDivElement) => void;

/** Background work, started before the page body mounts. */
export const backgroundFeatures: readonly PageFeature[] = [
  // Timed mutes: redraws the sidebars when one ends. Page-owned, so a socket
  // reconnect leaves it alone and a server switch remounts a fresh one.
  (st) => {
    void import("@lib/prefs/channelMuteExpiry").then((expiry) => {
      if (!st.tornDown) st.unsubscribers.push(expiry.startMuteExpiryWatch());
    });
  },
  // The taskbar and tray unread badge, cleared again on teardown so a logout
  // or server switch does not leave this session's count behind. With it, the
  // phone's notifications for a channel go once it is read (its stopper
  // withdraws what is left), and the phone asks once for the permission.
  (st) => {
    void import("../../features/unread-badge/unreadBadge").then((badge) => {
      if (st.tornDown) return;
      st.unsubscribers.push(badge.startUnreadBadge(desktop.notifier));
      st.unsubscribers.push(badge.startNotificationClearing(desktop.notifier));
      void badge.askNotificationPermissionOnce(desktop.notifier);
    });
  },
  // Shares from other apps (Android): the "Send to" sheet, then the picked
  // channel's composer.
  (st) => {
    if (!desktop.shareSheet.available) return;
    void import("../../features/share/shareIn").then((share) => {
      if (!st.tornDown) st.unsubscribers.push(share.startShareIn(desktop.shareSheet));
    });
  },
  // Short voice UI sounds on join/leave and mute/deafen. It statically imports
  // stores the page already pulls in, so it rides the MainPage chunk.
  (st) => {
    if (!st.tornDown) st.unsubscribers.push(startVoiceUiSounds());
  },
];

const openAbout = (): void => openSettings("About"); // i18n-exempt: settings tab key

/** Prompts and notices, mounted on top of the finished page in this order. */
export const overlayFeatures: readonly PageFeature[] = [
  // Auto-update notifier: checks the server for a newer client version. A
  // bare IPv6 literal must be bracketed or the URL is unparseable and the
  // updater silently reports "no update available" forever.
  (st, root) => {
    if (!st.apiConfig.host) return;
    const serverUrl = `https://${bracketBareIPv6Host(st.apiConfig.host)}`;
    const notifier = createUpdateNotifier({ serverUrl, keepChecking: true, dockOnPhone: true });
    notifier.mount(root);
    st.children.push(notifier);
    // A phone's reminder of an update put off with Later: opens Settings > About.
    const drawerTop = root.querySelector<HTMLElement>(".unified-sidebar-header");
    st.unsubscribers.push(startUpdateLaterCue({ root, drawerTop, openAbout }));
  },
  // Once per device: a notice when push to the closed app needs a push app.
  (st) =>
    void import("../../features/push/pushSetupNotice").then(({ startPushSetupNotice }) => {
      if (!st.tornDown) st.unsubscribers.push(startPushSetupNotice());
    }),
  // The join alarm's banner for staff, above the app row.
  (st, root) =>
    void import("../../features/moderation/joinAlarmBanner").then(({ startJoinAlarmBanner }) => {
      if (!st.tornDown) st.unsubscribers.push(startJoinAlarmBanner(root, st.api));
    }),
  // Release notes, once, on the first start after an update, then a one-time
  // notice: Command Deck's or the new app's. Loaded on demand so the prompts stay out of
  // the eager MainPage chunk (bundle budget).
  (st, root) => {
    void import("../../features/layout-notice/startupNotices").then(({ createStartupNotices }) => {
      if (st.tornDown) return;
      const notices = createStartupNotices(openSettings);
      notices.mount(root);
      st.unsubscribers.push(() => notices.destroy?.());
    });
  },
];
