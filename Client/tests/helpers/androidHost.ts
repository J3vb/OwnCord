// Makes the page look like the Tauri app on Android (a Tauri host marker and
// an Android user agent), the way `isAndroidApp()` reads it, or like a desktop
// app, and puts the plain page back afterwards.
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 16; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0 Mobile Safari/537.36";
const WINDOWS_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0 Safari/537.36 Edg/155.0";
const LINUX_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

function setHost(userAgent: string): void {
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent });
  (globalThis as Record<string, unknown>)["__TAURI_INTERNALS__"] = {};
}

export function hostAndroidApp(): void {
  setHost(ANDROID_UA);
}

export function hostDesktopApp(): void {
  setHost(WINDOWS_UA);
}

/** `platform` is WebKitGTK's: "Linux" and the kernel's machine. */
export function hostLinuxApp(platform: string): void {
  setHost(LINUX_UA);
  Object.defineProperty(navigator, "platform", { configurable: true, value: platform });
}

export function clearHost(): void {
  Reflect.deleteProperty(navigator, "userAgent");
  Reflect.deleteProperty(navigator, "platform");
  delete (globalThis as Record<string, unknown>)["__TAURI_INTERNALS__"];
}
