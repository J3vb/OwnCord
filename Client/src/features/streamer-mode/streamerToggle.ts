/** The streamer mode keybind: flip the user's own switch and say what it did. */

import { savePref } from "@lib/prefs/preferences";
import {
  STREAMER_MODE_PREF,
  isStreamerModeActive,
  streamerModeAuto,
  streamerModeManual,
} from "@lib/prefs/streamerMode";
import { showToast } from "@lib/ui/toast";
import { connectText } from "../../i18n/connect";

export function toggleStreamerMode(): void {
  savePref(STREAMER_MODE_PREF, !streamerModeManual());
  if (!isStreamerModeActive()) {
    showToast(connectText("streamer.toast.off"));
  } else if (!streamerModeManual() && streamerModeAuto()) {
    // Switched off by hand, but sharing or OBS still holds it on.
    showToast(connectText("streamer.toast.stillOn"));
  } else {
    showToast(connectText("streamer.toast.on"));
  }
}
