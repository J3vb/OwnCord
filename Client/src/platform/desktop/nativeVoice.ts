// The registered native-voice capability: a facade that loads the host
// bindings (`./nativeVoiceService.ts`) on first use, so the Linux-only
// backend costs the startup chunk nothing on any platform.
import type { NativeVoice } from "../contracts/nativeVoice";

async function service(): Promise<NativeVoice> {
  return (await import("./nativeVoiceService")).nativeVoice;
}

export const nativeVoice: NativeVoice = {
  setRoomKey: async (key, placement) => (await service()).setRoomKey(key, placement),
  useKeySlot: async (slot) => (await service()).useKeySlot(slot),
  clearRoomKey: async () => (await service()).clearRoomKey(),
  connect: async (url, token, audio) => (await service()).connect(url, token, audio),
  disconnect: async (session) => (await service()).disconnect(session),
  setMicrophone: async (session, enabled, bitrate) =>
    (await service()).setMicrophone(session, enabled, bitrate),
  setPttGated: async (session, gated) => (await service()).setPttGated(session, gated),
  setVoiceGate: async (session, threshold, retune, speech) =>
    (await service()).setVoiceGate(session, threshold, retune, speech),
  setInputGain: async (session, percent) => (await service()).setInputGain(session, percent),
  setAudioProcessing: async (session, audio) =>
    (await service()).setAudioProcessing(session, audio),
  setSubscribed: async (session, identity, sid, subscribed) =>
    (await service()).setSubscribed(session, identity, sid, subscribed),
  setVideoView: async (session, identity, sid, enabled, quality, width, height) =>
    (await service()).setVideoView(session, identity, sid, enabled, quality, width, height),
  setVolume: async (session, identity, volume) =>
    (await service()).setVolume(session, identity, volume),
  setScreenshareVolume: async (session, identity, volume) =>
    (await service()).setScreenshareVolume(session, identity, volume),
  setMusicVolume: async (session, identity, volume) =>
    (await service()).setMusicVolume(session, identity, volume),
  startMusic: async (session, appId) => (await service()).startMusic(session, appId),
  stopMusic: async (session) => (await service()).stopMusic(session),
  publishCamera: async (session, capture, options) =>
    (await service()).publishCamera(session, capture, options),
  unpublishCamera: async (session, sid) => (await service()).unpublishCamera(session, sid),
  listCameras: async () => (await service()).listCameras(),
  cameraSupport: async () => (await service()).cameraSupport(),
  videoCodecs: async () => (await service()).videoCodecs(),
  startCamera: async (session, source, capture) =>
    (await service()).startCamera(session, source, capture),
  stopCamera: async (session, capture) => (await service()).stopCamera(session, capture),
  startCameraPreview: async (source, capture) =>
    (await service()).startCameraPreview(source, capture),
  stopCameraPreview: async () => (await service()).stopCameraPreview(),
  screenSources: async () => (await service()).screenSources(),
  startScreen: async (session, source, capture) =>
    (await service()).startScreen(session, source, capture),
  publishScreen: async (session, capture, options) =>
    (await service()).publishScreen(session, capture, options),
  unpublishScreen: async (session, capture) => (await service()).unpublishScreen(session, capture),
  publishScreenAudio: async (session, capture) =>
    (await service()).publishScreenAudio(session, capture),
  unpublishScreenAudio: async (session, sid) =>
    (await service()).unpublishScreenAudio(session, sid),
  stopScreen: async (session, capture) => (await service()).stopScreen(session, capture),
  setScreenQuality: async (session, capture, options, publish) =>
    (await service()).setScreenQuality(session, capture, options, publish),
  setVideoBitrate: async (session, kind, sid, maxBitrate) =>
    (await service()).setVideoBitrate(session, kind, sid, maxBitrate),
  changeCamera: async (session, source, capture) =>
    (await service()).changeCamera(session, source, capture),
  changeScreen: async (session, source, capture) =>
    (await service()).changeScreen(session, source, capture),
  getStats: async (session) => (await service()).getStats(session),
  debugInfo: async () => (await service()).debugInfo(),
  listDevices: async () => (await service()).listDevices(),
  setDevice: async (session, kind, deviceId) =>
    (await service()).setDevice(session, kind, deviceId),
  startMicTest: async (options) => (await service()).startMicTest(options),
  updateMicTest: async (test, update) => (await service()).updateMicTest(test, update),
  stopMicTest: async (test) => (await service()).stopMicTest(test),
  onMicTestEvent(handler) {
    let active = true;
    let unlisten: (() => void) | null = null;
    void service().then((s) => {
      const stop = s.onMicTestEvent(handler);
      if (active) unlisten = stop;
      else stop();
    });
    return () => {
      active = false;
      unlisten?.();
      unlisten = null;
    };
  },
  watchDevices(handler) {
    let active = true;
    let unlisten: (() => void) | null = null;
    void service().then((s) => {
      const stop = s.watchDevices(handler);
      if (active) unlisten = stop;
      else stop();
    });
    return () => {
      active = false;
      unlisten?.();
      unlisten = null;
    };
  },
  async playSound(notes, deviceId, gain) {
    try {
      return await (await service()).playSound(notes, deviceId, gain);
    } catch {
      // The chunk failed to load: the caller falls back, as for a host failure.
      return null;
    }
  },
  async stopSound(id) {
    try {
      await (await service()).stopSound(id);
    } catch {
      // Nothing to cut when the host bindings never loaded.
    }
  },
  onEvent(handler) {
    // The service load is itself asynchronous: an unsubscribe that lands
    // before it resolves must release the subscription it would have made.
    let active = true;
    let unlisten: (() => void) | null = null;
    void service().then((s) => {
      const stop = s.onEvent(handler);
      if (active) unlisten = stop;
      else stop();
    });
    return () => {
      active = false;
      unlisten?.();
      unlisten = null;
    };
  },
};
