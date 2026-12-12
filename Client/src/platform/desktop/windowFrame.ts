// The app's own title bar (`src-tauri/src/window_frame.rs`). Every call turns a
// failure into a quiet result: the bar is drawn only when `info` says so, and a
// button whose command fails leaves the window as it was. The window API stays
// a dynamic `import()`, as in `window.ts`.
import { listen } from "@tauri-apps/api/event";
import { createLogger } from "@lib/logger";
import { tryInvoke } from "./nativeInvoke";
import type {
  FrameInfo,
  FrameState,
  SnapPointer,
  SnapRect,
  WindowFrame,
} from "../contracts/windowFrame";

const log = createLogger("windowFrame");

/** `window_frame/snap.rs`'s event. */
const SNAP_EVENT = "window-frame://snap";
const NO_FRAME: FrameInfo = { frameless: false, tiling: false };
const POINTERS: ReadonlySet<string> = new Set(["enter", "leave", "down", "up"]);

function isInfo(value: unknown): value is FrameInfo {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.frameless === "boolean" && typeof v.tiling === "boolean";
}

async function currentWindow() {
  return (await import("@tauri-apps/api/window")).getCurrentWindow();
}

/** Runs one window command; a failure is logged and swallowed. */
async function act(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    log.warn("window command failed", { name, error: String(err) });
  }
}

async function readState(): Promise<FrameState> {
  try {
    const win = await currentWindow();
    const [maximized, fullscreen] = await Promise.all([win.isMaximized(), win.isFullscreen()]);
    return { maximized, fullscreen };
  } catch {
    return { maximized: false, fullscreen: false };
  }
}

/** An owned subscription: released when `signal` aborts, also if it registers late. */
function own(signal: AbortSignal, register: () => Promise<() => void>): void {
  if (signal.aborted) return;
  register()
    .then((stop) => {
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    })
    .catch(() => {
      // No Tauri bridge (a browser or test host): nothing will arrive.
    });
}

export const windowFrame: WindowFrame = {
  async info() {
    const result = await tryInvoke<unknown>("window_frame_info");
    if (!result.ok) {
      log.warn("window frame info unavailable", { error: result.error.message });
      return NO_FRAME;
    }
    return isInfo(result.value) ? result.value : NO_FRAME;
  },
  minimize: () => act("minimize", async () => (await currentWindow()).minimize()),
  toggleMaximize: () => act("toggleMaximize", async () => (await currentWindow()).toggleMaximize()),
  close: () => act("close", async () => (await currentWindow()).close()),
  state: readState,
  watch(onChange, signal) {
    // Reads overlap in a burst of resizes; only the newest one is drawn.
    let latest = 0;
    own(signal, async () =>
      (await currentWindow()).onResized(() => {
        const read = ++latest;
        void readState().then((state) => {
          if (!signal.aborted && read === latest) onChange(state);
        });
      }),
    );
  },
  async setSnapTarget(rect: SnapRect | null) {
    const result = await tryInvoke("window_frame_snap_target", { rect });
    if (!result.ok) log.debug("layout-menu target not placed", { error: result.error.message });
  },
  onSnapPointer(onPointer: (pointer: SnapPointer) => void, signal) {
    own(signal, () =>
      listen<unknown>(SNAP_EVENT, (e) => {
        if (!signal.aborted && typeof e.payload === "string" && POINTERS.has(e.payload)) {
          onPointer(e.payload as SnapPointer);
        }
      }),
    );
  },
};
