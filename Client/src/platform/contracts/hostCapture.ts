/**
 * Windows screen and window capture done by the app itself
 * (`src-tauri/src/windows_capture/`), so OwnCord's own share dialog lists what
 * can be shared and no second Windows picker opens. Frames reach the page
 * through shared memory the host posts once per capture, and a loopback socket
 * says which buffer holds the newest frame. Every call resolves and never
 * rejects: off Windows, in a plain browser or when the host fails, the answer
 * is "unavailable".
 */

/** One screen or window the dialog lists. `id` is what `start` takes. */
export interface HostCaptureSource {
  readonly id: string;
  readonly kind: "screen" | "window";
  readonly title: string;
  /** A small picture of the source now, or its app's icon, as a data URL. */
  readonly thumbnail: string | null;
  /** A screen's refresh rate in Hz; null for windows and when unknown. */
  readonly refreshHz?: number | null;
}

/** A running capture: its session, frame socket and first frame size. */
export interface HostCaptureSession {
  readonly session: number;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  /** The shared buffers, by slot. The page releases them when it stops. */
  readonly buffers: readonly ArrayBuffer[];
}

export type HostCaptureErrorCode = "unavailable" | "not_found" | "failed";

export type HostCaptureStart =
  | { readonly ok: true; readonly capture: HostCaptureSession }
  | { readonly ok: false; readonly code: HostCaptureErrorCode };

/** What a capture is asked for: its pacing and largest size (0 for the
 *  source's own size, within the encoder's limit). */
export interface HostCaptureRequest {
  readonly source: string;
  readonly fps: number;
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly cursor?: boolean;
}

/** Live reconfiguration of an active capture session without restarting WGC. */
export interface HostCaptureUpdate {
  readonly session?: number;
  readonly fps: number;
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly cursor?: boolean;
}

export interface HostCapture {
  /** Whether this machine can capture screens and windows itself. */
  available(): Promise<boolean>;
  /** The screens and windows that can be shared, with pictures when
   *  `thumbnails`; null when the host cannot list them. */
  sources(thumbnails: boolean): Promise<readonly HostCaptureSource[] | null>;
  /** Start a capture and wait for its shared buffers. */
  start(request: HostCaptureRequest): Promise<HostCaptureStart>;
  /** Update dimensions, frame rate, or cursor capture on an active session in-place. */
  update(request: HostCaptureUpdate): Promise<boolean>;
  /** Stop a capture and give its buffers back. A stale session is a no-op. */
  stop(capture: HostCaptureSession): Promise<void>;
}
