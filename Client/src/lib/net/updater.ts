// updater.ts — Client auto-update service.
// Uses custom Tauri commands that build the updater with a dynamic server URL
// at runtime (required because OwnCord is self-hosted).
//
// The install itself — its native commands, the app-wide install state and
// the install guard — is `platform/desktop/updater.ts`; these exports
// stay where their callers already import them.

import { desktop } from "../../platform/desktop";

export interface UpdateCheckResult {
  readonly available: boolean;
  readonly version: string | null;
  readonly body: string | null;
  /** This install cannot update itself at all — see `cannot_self_update` in
   *  `src-tauri/src/update_commands.rs`. `available: false` then says nothing
   *  about whether a newer version exists. */
  readonly manual_upgrade: boolean;
  /** With `manual_upgrade`: a .deb install that can update itself got no offer
   *  from the server (an older server, or one withholding the release), which
   *  is not proof it cannot be updated. */
  readonly unconfirmed?: boolean;
  /** The check itself could not complete (network, feed error): `available: false`
   *  then says nothing about whether a newer version exists. */
  readonly failed?: boolean;
}

/** Download progress reported by the Rust updater during install. */
export interface DownloadProgress {
  readonly received: number;
  readonly total: number | null;
}

export type UpdateFailureReason =
  | "cancelled"
  | "not-authorized"
  | "android-confirm"
  | "android-permission"
  | "version-changed"
  | "location-readonly";

export type UpdateInstallState =
  | { readonly status: "idle" }
  | { readonly status: "downloading"; readonly progress: DownloadProgress | null }
  /** A .deb asks for the system password; on Android the APK is verified and
   *  the installer opens next (once the app is on screen). */
  | { readonly status: "installing" }
  | { readonly status: "restarting" }
  | {
      readonly status: "failed";
      readonly restartRequired: boolean;
      /** Why a .deb install did not run, when the system password prompt was
       *  dismissed or could not authorize. On Android: the installer is open
       *  and waits for the user's Install tap (`android-confirm`), or OwnCord
       *  may not install apps yet (`android-permission`). `version-changed`:
       *  the server now offers a different version from the one shown, and
       *  nothing was downloaded. `location-readonly`: an AppImage in a
       *  folder this user cannot write; nothing was downloaded either. Absent
       *  for every other failure. */
      readonly reason?: UpdateFailureReason;
    };

/** Observe the app-wide install, including when its original page has closed. */
export function subscribeToUpdateInstall(
  listener: (state: UpdateInstallState) => void,
): () => void {
  return desktop.updater.subscribeToInstall(listener);
}

/** Check if a newer client version is available on the connected server. */
export async function checkForUpdate(serverUrl: string): Promise<UpdateCheckResult> {
  return desktop.updater.checkForUpdate(serverUrl);
}

/**
 * Download and install a pending update, then relaunch the app.
 * All callers join the same operation, even across page changes.
 */
export function downloadAndInstallUpdate(
  serverUrl: string,
  expectedVersion?: string,
): Promise<void> {
  return desktop.updater.downloadAndInstallUpdate(serverUrl, expectedVersion);
}
