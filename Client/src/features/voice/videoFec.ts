// Downstream video repair (FlexFEC): whether this app asks the media server
// to add repair packets to the video it receives, so a lost packet can be
// rebuilt instead of freezing the picture. The server's admin switch decides
// (voice_video_fec_enabled); it follows auth_ok on every connect and resume
// and the server_settings frame after a save.
import { registerSessionReset } from "../../lib/net/sessionRegistry";
import { serverSetting } from "../connection/serverSettingRow";

/** The media server's FECProtectionMode values this app asks for. */
export const FEC_MODE_OFF = 0;
export const FEC_MODE_ADAPTIVE = 1;

let enabled = false;

/** Who wants to hear the switch change. The voice session's listener lives
 *  as long as the app; other owners remove theirs. */
const listeners = new Set<() => void>();

/** The mode to ask for on every received video track. Adaptive adds repair
 *  packets only while the receiver reports loss. */
export function videoFecMode(): number {
  return enabled ? FEC_MODE_ADAPTIVE : FEC_MODE_OFF;
}

/** Record the server's switch. Returns whether it changed, and tells the
 *  listeners when it did. */
export function applyVideoFec(on: boolean): boolean {
  if (on === enabled) return false;
  enabled = on;
  // A Set tolerates a listener unsubscribing itself while it is called.
  for (const listener of listeners) listener();
  return true;
}

/** Listen for the switch changing; returns the unsubscribe. */
export function onVideoFec(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * `voice_video_fec_enabled`. A server that states none is older than the
 * switch: its media server was not set up for repair packets, so off.
 */
export const videoFecSetting = serverSetting<boolean>({
  key: "voice_video_fec_enabled",
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  fallback: false,
  apply: (on) => {
    applyVideoFec(on);
  },
});

/** Session end: off until the next server says otherwise. */
export function resetVideoFec(): void {
  applyVideoFec(false);
}

// The switch belongs to the server that stated it; a session end forgets it.
void registerSessionReset("voice:video-fec", resetVideoFec, { phase: "voice" });
