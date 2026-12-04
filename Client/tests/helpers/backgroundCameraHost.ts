import { vi } from "vitest";
import { resetVoiceStore, voiceStore } from "../../src/stores/voice.store";

/** The camera half of the livekitSession module, for `vi.mock(".../livekitSession", () => cameraSession)`. */
export const cameraSession = { enableCamera: vi.fn(), disableCamera: vi.fn() };

let vis: DocumentVisibilityState = "visible";

/** Shows or hides the page and fires visibilitychange. */
export function setVisibility(next: DocumentVisibilityState): void {
  vis = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

/** Lets pending camera work run before an assertion that nothing happened. */
export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

/** A visible page, a fresh voice store and camera calls that update localCamera like the real session. */
export function resetCameraHost(): void {
  vis = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => vis });
  resetVoiceStore();
  cameraSession.enableCamera.mockReset().mockImplementation(async () => {
    voiceStore.setState((s) => ({ ...s, localCamera: true }));
  });
  cameraSession.disableCamera.mockReset().mockImplementation(async () => {
    voiceStore.setState((s) => ({ ...s, localCamera: false }));
  });
}
