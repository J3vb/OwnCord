import { vi, type Mock } from "vitest";

/** The module factory body for `vi.mock("@lib/ui/toast", ...)`, with the suite's own showToast spy. */
export function toastMock(showToast: Mock) {
  return {
    showToast,
    // The notice that stays while a download runs (fileDownload.ts).
    showBusyToast: () => () => {},
    initToast: vi.fn(),
    teardownToast: vi.fn(),
  };
}
