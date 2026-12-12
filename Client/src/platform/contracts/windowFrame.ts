/**
 * The app's own title bar (`src-tauri/src/window_frame.rs`). On Windows and
 * Linux the main window has no system frame, so the page draws the bar and
 * its buttons call these. The host decides whether the window is frameless;
 * the page only asks.
 */

/** What the host says about the main window's frame. */
export interface FrameInfo {
  /** The page draws the title bar. */
  readonly frameless: boolean;
  /** A tiling window manager: Minimize and Maximize would do nothing there. */
  readonly tiling: boolean;
}

/** The window's state the title bar draws. */
export interface FrameState {
  readonly maximized: boolean;
  readonly fullscreen: boolean;
}

/** The maximize button's box in the window, physical pixels. */
export interface SnapRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The pointer over the native layout-menu target that covers the maximize button. */
export type SnapPointer = "enter" | "leave" | "down" | "up";

export interface WindowFrame {
  /** Resolves with the host's answer; frameless false wherever it cannot tell. */
  info(): Promise<FrameInfo>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  /** Asks the window to close: close to tray still applies. */
  close(): Promise<void>;
  state(): Promise<FrameState>;
  /** Calls back with the fresh state after every resize until `signal` aborts. */
  watch(onChange: (state: FrameState) => void, signal: AbortSignal): void;
  /** Where Windows 11's layout menu target goes; null takes it away. */
  setSnapTarget(rect: SnapRect | null): Promise<void>;
  /** The pointer over that target, until `signal` aborts. */
  onSnapPointer(onPointer: (pointer: SnapPointer) => void, signal: AbortSignal): void;
}
