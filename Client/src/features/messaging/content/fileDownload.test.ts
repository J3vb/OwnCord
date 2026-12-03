import { describe, it, expect, vi, beforeEach } from "vitest";

const { fetchServerFile, pickSaveLocation, writeFile, shareFile, showToast, endBusy, showBusy } =
  vi.hoisted(() => {
    const done = vi.fn();
    return {
      fetchServerFile: vi.fn(),
      pickSaveLocation: vi.fn(),
      writeFile: vi.fn(),
      shareFile: vi.fn(),
      showToast: vi.fn(),
      endBusy: done,
      showBusy: vi.fn(() => done),
    };
  });

vi.mock("./attachmentCache", () => ({ fetchServerFile }));
vi.mock("@lib/ui/toast", () => ({ showToast, showBusyToast: showBusy }));
vi.mock("@lib/ui/savedNotice", () => ({ announceSaved: vi.fn() }));
vi.mock("../../../platform/desktop", () => ({
  desktop: {
    fileSaver: { pickSaveLocation, writeFile },
    shareSheet: { shareFile },
  },
}));

import { downloadFile } from "./fileDownload";
import { expectConsole } from "../../../../tests/helpers/console";

/** A response whose body arrives when `release` is called. */
function slowResponse(): { response: Promise<Response>; release: () => void } {
  let resolveBody: ((body: ArrayBuffer) => void) | null = null;
  const body = new Promise<ArrayBuffer>((resolve) => {
    resolveBody = resolve;
  });
  const release = (): void => resolveBody?.(new ArrayBuffer(4));
  const res = { ok: true, status: 200, arrayBuffer: () => body } as unknown as Response;
  return { response: Promise.resolve(res), release };
}

describe("downloadFile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pickSaveLocation.mockResolvedValue("/storage/Download/clip.mp4");
    writeFile.mockResolvedValue("downloads");
    shareFile.mockResolvedValue(undefined);
  });

  it("says it is downloading as soon as the tap lands, until the file is saved", async () => {
    const slow = slowResponse();
    fetchServerFile.mockReturnValue(slow.response);
    const done = downloadFile("https://s.example/f/1", "clip.mp4");
    await vi.waitFor(() => expect(showBusy).toHaveBeenCalledWith("Downloading clip.mp4…"));
    expect(endBusy).not.toHaveBeenCalled();

    slow.release();
    await done;
    expect(writeFile).toHaveBeenCalled();
    expect(endBusy).toHaveBeenCalledTimes(1);
  });

  it("answers a second tap on the same file instead of ignoring it", async () => {
    const slow = slowResponse();
    fetchServerFile.mockReturnValue(slow.response);
    const first = downloadFile("https://s.example/f/1", "clip.mp4");
    await downloadFile("https://s.example/f/1", "clip.mp4");
    expect(showToast).toHaveBeenCalledWith("clip.mp4 is already downloading");
    expect(fetchServerFile).toHaveBeenCalledTimes(1);

    // Sharing the same file is another action, not a repeat.
    fetchServerFile.mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)),
    });
    await downloadFile("https://s.example/f/1", "clip.mp4", "share");
    expect(fetchServerFile).toHaveBeenCalledTimes(2);
    expect(showBusy).toHaveBeenCalledWith("Getting clip.mp4 ready to share…");

    slow.release();
    await first;
  });

  it("shows nothing busy when the save dialog is cancelled", async () => {
    pickSaveLocation.mockResolvedValue(null);
    await downloadFile("https://s.example/f/1", "clip.mp4");
    expect(showBusy).not.toHaveBeenCalled();
    expect(fetchServerFile).not.toHaveBeenCalled();
  });

  it("clears the busy notice when the download fails", async () => {
    fetchServerFile.mockRejectedValue(new Error("offline"));
    await downloadFile("https://s.example/f/2", "clip.mp4");
    expect(endBusy).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining("clip.mp4"), "error");
    expectConsole("error", "Download failed");
  });
});
