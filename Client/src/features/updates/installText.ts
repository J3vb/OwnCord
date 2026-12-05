/**
 * What an update install says at each phase, shared by the update banner and
 * the About tab's update card: on a phone the banner sits behind full-screen
 * Settings, so the card has to say the same thing in its own place.
 */

import { isAndroidHost } from "@lib/hostPlatform";
import { desktop } from "../../platform/desktop";
import { connectText } from "../../i18n/connect";
import type { DownloadProgress, UpdateInstallState } from "@lib/net/updater";

export type ActiveInstallState = Exclude<UpdateInstallState, { status: "idle" }>;
type FailedInstallState = Extract<UpdateInstallState, { status: "failed" }>;

/**
 * Human-readable download status. Shows a percentage when the total size is
 * known, otherwise the bytes received so the banner never looks hung.
 */
export function formatDownloadProgress(p: DownloadProgress): string {
  if (p.total !== null && p.total > 0) {
    const pct = Math.min(100, Math.max(0, Math.round((p.received / p.total) * 100)));
    return connectText("update.downloadingPercent", { percent: pct });
  }
  const mb = (p.received / (1024 * 1024)).toFixed(1);
  return connectText("update.downloadingMb", { mb });
}

function toMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

/** "38.4 of 61.9 MB" under the progress bar, or null while the size is unknown. */
export function formatDownloadSize(p: DownloadProgress): string | null {
  if (p.total === null || p.total <= 0) return null;
  return connectText("update.progressMb", {
    received: toMb(Math.min(p.received, p.total)),
    total: toMb(p.total),
  });
}

/** The "installing" phase: a .deb asks for the system password; Android has
 *  the verified APK and opens its installer next (once OwnCord is on screen). */
function installingText(): string {
  return connectText(isAndroidHost() ? "update.androidOpening" : "update.installing");
}

export function failedText(state: FailedInstallState): string {
  if (state.restartRequired) return connectText("update.installedRestart");
  if (state.reason === "cancelled") return connectText("update.cancelled");
  if (state.reason === "not-authorized") return connectText("update.notAuthorized");
  if (state.reason === "android-confirm") return connectText("update.androidConfirm");
  if (state.reason === "android-permission") return connectText("update.androidPermission");
  if (state.reason === "version-changed") return connectText("update.versionChanged");
  if (state.reason === "location-readonly") return connectText("update.locationReadonly");
  return connectText("update.failed");
}

/** Whether a failed install offers Retry: not once the update is installed
 *  (only a restart helps), and not for an AppImage in a folder this user
 *  cannot write, where every retry fails the same way until it moves. */
export function canRetry(state: FailedInstallState): boolean {
  return !state.restartRequired && state.reason !== "location-readonly";
}

/** A failure the user should act on (Retry, or allow the permission): not
 *  the installer waiting for its Install tap, and not an installed update. */
export function isActionableFailure(state: UpdateInstallState): boolean {
  return state.status === "failed" && !state.restartRequired && state.reason !== "android-confirm";
}

/** The headline for an install phase. */
export function installStateText(state: ActiveInstallState): string {
  if (state.status === "downloading") {
    return state.progress === null
      ? connectText("update.downloading")
      : formatDownloadProgress(state.progress);
  }
  if (state.status === "installing") return installingText();
  if (state.status === "restarting") return connectText("update.installedRestarting");
  return failedText(state);
}

/** What a live region says for an install phase: the phase, never the percentage. */
export function installStateAnnouncement(state: ActiveInstallState): string {
  if (state.status === "downloading") return connectText("update.downloading");
  return installStateText(state);
}

/** Text for an install that is under way or done: offering Install again would
 *  only rejoin the same operation, so say where it stands instead. A failed
 *  download that can be retried is not one of these. */
export function installInProgressText(state: UpdateInstallState): string | null {
  if (state.status === "downloading") return connectText("update.downloading");
  if (state.status === "installing") return installingText();
  if (state.status === "restarting") return connectText("update.installedRestarting");
  if (state.status === "failed" && state.restartRequired) {
    return connectText("update.installedRestart");
  }
  return null;
}

/** A word before the download on a metered (mobile data) connection, where
 *  the phone app can tell; null otherwise. The update feed names no size, so
 *  the warning cannot say how much. */
export function meteredUpdateNote(): string | null {
  return desktop.meteredNetwork.isMetered() ? connectText("update.metered") : null;
}

/** The offer's headline. On Android nothing is downloaded until the tap, so it
 *  is "available", not "ready to install". */
export function offerText(version: string): string {
  return connectText(isAndroidHost() ? "update.availableAndroid" : "update.ready", { version });
}
