// The server settings the app follows, one row each. auth_ok states every one
// on each connect and resume; the server_settings frame names the ones an
// admin save changed. A new setting is a serverSetting() row beside the code
// that uses it, listed here.
import { gameActivitySetting } from "../channels/wsGameActivity";
import { notificationDefaultSetting } from "../channels/wsNotificationDefaults";
import { voiceTextChatSetting } from "../channels/wsVoiceTextChat";
import { videoBitrateCapSetting } from "../voice/videoBitrateCap";
import { videoFecSetting } from "../voice/videoFec";
import type { Payload } from "./dispatchContext";
import type { ServerSettingRow } from "./serverSettingRow";

export const serverSettingRows: readonly ServerSettingRow[] = [
  notificationDefaultSetting,
  voiceTextChatSetting,
  gameActivitySetting,
  videoBitrateCapSetting,
  videoFecSetting,
];

/** `auth_ok`: apply every setting, so a client away during a save follows it. */
export function applyAuthOkServerSettings(payload: Payload<"auth_ok">): void {
  for (const row of serverSettingRows) row.fromAuthOk(payload);
}

/** `server_settings`: an admin save changed these; a key this app does not know is ignored. */
export function handleServerSettings(payload: Payload<"server_settings">): void {
  for (const row of serverSettingRows) {
    if (Object.hasOwn(payload.settings, row.key)) row.fromFrame(payload.settings[row.key]);
  }
}
