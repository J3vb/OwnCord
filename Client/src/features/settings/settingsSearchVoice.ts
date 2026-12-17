/**
 * The Voice & Video tab's entries in the settings search index
 * (`settingsSearch.ts`): the label, description and section-heading text the
 * tab shows, beyond its own name.
 */

import { isAndroidApp, isLinuxDesktop, isWindowsDesktop } from "@lib/hostOs";
import { settingsText } from "../../i18n/settings";
import { voiceText } from "../../i18n/voice";
import { desktopOnly, platformText } from "./helpers";

const s = settingsText;

/** What the Voice & Video tab says, as `SETTINGS_SEARCH_INDEX` lists it. */
export function voiceVideoEntries(): readonly string[] {
  return [
    s("voiceAudio.card.inputMode"),
    s("voiceAudio.inputMode.ptt"),
    ...(isAndroidApp() ? [s("voiceAudio.inputMode.ptt.android")] : []),
    s("voiceAudio.card.microphone"),
    s("voiceAudio.card.speakers"),
    platformText(s("voiceAudio.card.camera"), s("voiceAudio.card.camera.android")),
    s("voiceAudio.card.processing"),
    s("voiceAudio.micTest.label"),
    s("voiceAudio.micTest.desc"),
    platformText(s("voiceAudio.inputDevice"), s("voiceAudio.microphone.android")),
    ...(isAndroidApp() ? [s("voiceAudio.microphone.android.desc")] : []),
    s("voiceAudio.inputVolume"),
    s("voiceAudio.inputSensitivity"),
    s("voiceAudio.autoSensitivity"),
    ...desktopOnly(s("voiceAudio.outputDevice")),
    s("voiceAudio.outputVolume"),
    s("voiceAudio.rememberMutedStreams"),
    s("voiceAudio.rememberMutedStreamsDesc"),
    s("voiceAudio.videoDevice"),
    s("voiceAudio.autoPlayCameras"),
    s("voiceAudio.autoPlayCamerasDesc"),
    s("voiceAudio.mirrorSelfCamera"),
    s("voiceAudio.mirrorSelfCameraDesc"),
    s("voiceAudio.cameraQuality"),
    s("voiceAudio.cameraQualityDesc"),
    ...desktopOnly(
      s("voiceAudio.screenMode"),
      s("voiceAudio.screenModeDesc"),
      s("voiceAudio.screenQuality"),
      s("voiceAudio.screenQualityDesc"),
      s("voiceAudio.screenFps"),
      s("voiceAudio.screenFpsDesc"),
      s("voiceAudio.screenBackupLayer"),
      s("voiceAudio.screenBackupLayerDesc"),
      s("voiceAudio.screenCursor"),
      s("voiceAudio.screenCursorDesc"),
      s("voiceAudio.videoCodec"),
      s("voiceAudio.videoCodecDesc"),
    ),
    // The graphics card and share picker rows exist on Windows only.
    ...(isWindowsDesktop()
      ? [
          s("voiceAudio.windowsSharePicker"),
          s("voiceAudio.windowsSharePickerDesc"),
          s("voiceAudio.gpuAdapter"),
          s("voiceAudio.gpuAdapterDesc"),
        ]
      : []),
    s("voiceAudio.echo.label"),
    s("voiceAudio.echo.desc"),
    s("voiceAudio.noise.label"),
    s("voiceAudio.noise.desc"),
    s("voiceAudio.agc.label"),
    s("voiceAudio.agc.desc"),
    s("voiceAudio.enhanced.label"),
    s("voiceAudio.enhanced.desc"),
    ...(!isLinuxDesktop()
      ? [
          s("voiceAudio.softSpeech.label"),
          s("voiceAudio.softSpeech.desc"),
          voiceText("audio.buffer.label"),
          voiceText("audio.buffer.desc"),
        ]
      : []),
  ];
}
