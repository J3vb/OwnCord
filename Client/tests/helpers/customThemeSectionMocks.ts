// The spies behind the custom theme section tests' vi.mock calls. Kept apart
// from the harness so it can be imported while the mocks are being set up,
// before the modules they replace are loaded.
import { vi } from "vitest";
import type { PreparedBackground } from "../../src/features/custom-themes/themeBackground";

export function makeSectionMocks() {
  return {
    prepareBackground: vi.fn<(file: File) => Promise<PreparedBackground>>(),
    showToast: vi.fn(),
    pickSaveLocation: vi.fn<(name: string) => Promise<string | null>>(),
    writeFile: vi.fn<(path: string, data: Uint8Array) => Promise<null>>(),
    shareSheet: {
      available: false,
      shareFile: vi.fn<(name: string, data: Uint8Array) => Promise<void>>(),
    },
  };
}

const mocks = makeSectionMocks();
export { mocks };

export const toastModule = () => ({ showToast: mocks.showToast });

export const backgroundModule = (original: object) => ({
  ...original,
  prepareBackground: mocks.prepareBackground,
});

export const desktopModule = () => ({
  desktop: {
    fileSaver: { pickSaveLocation: mocks.pickSaveLocation, writeFile: mocks.writeFile },
    shareSheet: mocks.shareSheet,
  },
});
