// The screen-share dialog is a component, so a lower layer may not import it.
// The UI layer registers the dialog here, the same injection shape
// as `stores/readState.ts`'s `setMarkReadSender`; the native picker adapter and
// the web path's quality step (`features/voice/screenShare.ts`) call it. A leaf module
// with no runtime imports of its own, so the UI can import the setter without
// pulling the native voice tree into its chunk.
import type { ScreenSharePick, ScreenSharePickerOptions } from "../ScreenSharePicker";

/** The dialog itself. Returns null on dismissal. */
export type ScreenSourcePicker = (
  request: ScreenSharePickerOptions,
) => Promise<ScreenSharePick | null>;

let picker: ScreenSourcePicker | null = null;

/**
 * Register the screen-share dialog. Called once from MainPage (which owns the
 * component layer). Registering null (page teardown) leaves a share cancelled
 * rather than throwing.
 */
export function setScreenSourcePicker(next: ScreenSourcePicker | null): void {
  picker = next;
}

let pickEpoch = 0;

/** A share attempt ended (a second press, a leave, a reconnect): any picker still loading for an
 *  earlier attempt must not open. Returns a check for the attempt starting now, which turns true
 *  once this is called again. */
export function screenPickGuard(): () => boolean {
  const epoch = pickEpoch;
  return () => pickEpoch !== epoch;
}

/** Cancel every share picker that has not opened yet. */
export function cancelPendingScreenPicks(): void {
  pickEpoch += 1;
}

/** The registered dialog, or null when none is registered (headless). */
export function getScreenSourcePicker(): ScreenSourcePicker | null {
  return picker;
}
