// The app zoom that `devicePixelRatio` leaves out. Chromium (WebView2) folds
// the webview zoom into `devicePixelRatio`; WebKit (WebKitGTK) reports the
// screen's scale alone, so there a CSS size times `devicePixelRatio` falls
// short of the device pixels by the zoom. The desktop host notes each zoom it
// applies; code that turns the app window's CSS pixels into device pixels
// multiplies by this. Other windows (a pop-out) are not zoomed. A leaf.

let factor = 1;
const listeners = new Set<() => void>();

/** Whether this engine's `devicePixelRatio` already carries the page zoom.
 *  Every Chromium-based engine puts `Chrome/<version>` in its user agent:
 *  WebView2 (Windows) and Android System WebView match, and both fold the
 *  zoom in; WebKitGTK and WKWebView do not name Chrome. */
function ratioCarriesZoom(): boolean {
  return typeof navigator !== "undefined" && /\bChrome\//.test(navigator.userAgent);
}

/** The app window's webview now shows at `scale` (1 is 100%). */
export function notePageZoom(scale: number): void {
  if (!Number.isFinite(scale) || scale <= 0) return;
  const next = ratioCarriesZoom() ? 1 : scale;
  if (next === factor) return;
  factor = next;
  for (const listener of listeners) listener();
}

/** Device pixels per CSS pixel that the app window's `devicePixelRatio`
 *  leaves out: the app zoom on WebKit, 1 where the engine counts it. */
export function zoomOutsidePixelRatio(): number {
  return factor;
}

/** Call `listener` when that factor changes; ends with `signal`. */
export function onZoomOutsidePixelRatioChange(listener: () => void, signal: AbortSignal): void {
  if (signal.aborted) return;
  listeners.add(listener);
  signal.addEventListener("abort", () => listeners.delete(listener), { once: true });
}
