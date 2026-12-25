// The voice composer's send path: stop and upload, the failed-upload Retry rules,
// the staged-lifetime withdrawal, and discard / destroy while an upload runs.
import { describe, expect, it, vi } from "vitest";
import type { VoiceClip } from "../../src/features/voice-messages/recorder";
import type { VoiceUploadResult } from "../../src/features/voice-messages/voiceComposer";
import { ATTACHMENT_TTL_MS } from "../../src/features/messaging/attachmentTtl";
import { ApiClientError } from "@lib/api";
import { authStore } from "@stores/auth.store";
import {
  TEXT,
  bar,
  build,
  clipOf,
  comp,
  flush,
  lifetime,
  opts,
  primary,
  rebuild,
  rec,
  recorderCount,
  root,
  startRecording,
  status,
  toReady,
  useComposerHarness,
} from "../helpers/voiceComposerHarness";

useComposerHarness();

describe("sending", () => {
  it("stops, uploads with the clip's meta and posts one attachment", async () => {
    const clip = clipOf({ durationMs: 4321, waveform: "WAVE" });
    rec.stop.mockResolvedValue(clip);
    await startRecording();
    primary().click();
    await flush();
    expect(rec.stop).toHaveBeenCalledTimes(1);
    expect(opts.upload).toHaveBeenCalledTimes(1);
    const [file, meta, signal] = opts.upload.mock.calls[0]!;
    expect(file.name).toBe("voice-message.webm");
    expect(file.type).toBe("audio/webm");
    expect(file.size).toBe(8);
    expect(meta).toEqual({ durationMs: 4321, waveform: "WAVE" });
    expect(signal.aborted).toBe(false);
    expect(opts.send).toHaveBeenCalledTimes(1);
    expect(opts.send).toHaveBeenCalledWith({ id: "up-1", filename: "voice-message.webm", file });
    expect(bar()).toBeNull();
    expect(root.classList.contains("voice-active")).toBe(false);
    expect(opts.onActiveChange).toHaveBeenLastCalledWith(false);
    expect(opts.discardUpload).not.toHaveBeenCalled();
    expect(comp.isActive()).toBe(false);
  });

  it("disables the button while stopping and while uploading", async () => {
    let finish: (c: VoiceClip | null) => void = () => {};
    rec.stop.mockImplementation(() => new Promise((r) => (finish = r)));
    await startRecording();
    primary().click();
    await flush();
    expect(bar()!.dataset["phase"]).toBe("stopping");
    expect(primary().disabled).toBe(true);
    expect(primary().getAttribute("aria-busy")).toBe("true");
    expect(bar()!.classList.contains("recording")).toBe(false);
    primary().click();
    expect(rec.stop).toHaveBeenCalledTimes(1);
    let release: (r: VoiceUploadResult) => void = () => {};
    opts.upload.mockImplementation(() => new Promise((r) => (release = r)));
    finish(clipOf());
    await flush();
    expect(bar()!.dataset["phase"]).toBe("uploading");
    expect(primary().disabled).toBe(true);
    expect(primary().getAttribute("aria-busy")).toBe("true");
    expect(status().textContent).toBe("Sending…");
    expect(status().hidden).toBe(false);
    expect(status().getAttribute("role")).toBe("status");
    expect(status().classList.contains("voice-bar-error")).toBe(false);
    primary().click();
    await flush();
    expect(opts.upload).toHaveBeenCalledTimes(1);
    release({ id: "u", url: "/u", filename: "voice-message.webm" });
    await flush();
    expect(opts.send).toHaveBeenCalledTimes(1);
  });

  it("a stop that finds the clip too short resets with that line", async () => {
    rec.stop.mockResolvedValue(null);
    await startRecording();
    primary().click();
    await flush();
    expect(opts.onError).toHaveBeenCalledWith(TEXT.tooShort);
    expect(bar()).toBeNull();
    expect(opts.upload).not.toHaveBeenCalled();
  });

  it("a rejected stop resets with a recording-failed line", async () => {
    rec.stop.mockRejectedValue(new Error("x"));
    await startRecording();
    primary().click();
    await flush();
    expect(opts.onError).toHaveBeenCalledWith(TEXT.recordingFailed);
    expect(bar()).toBeNull();
    expect(opts.upload).not.toHaveBeenCalled();
  });

  it("a rejected stop after a discard says nothing", async () => {
    let fail: (e: unknown) => void = () => {};
    rec.stop.mockImplementation(() => new Promise((_, rej) => (fail = rej)));
    await startRecording();
    primary().click();
    await flush();
    comp.cancel();
    fail(new Error("x"));
    await flush();
    expect(opts.onError).not.toHaveBeenCalled();
  });

  it("a clip that stops after destroy is neither held nor uploaded", async () => {
    let finish: (c: VoiceClip | null) => void = () => {};
    rec.stop.mockImplementation(() => new Promise((r) => (finish = r)));
    await startRecording();
    primary().click();
    await flush();
    comp.destroy();
    finish(clipOf());
    await flush();
    expect(opts.upload).not.toHaveBeenCalled();
    expect(opts.send).not.toHaveBeenCalled();
  });

  it("a clip that stops after a null result of a discard does not report too short", async () => {
    let finish: (c: VoiceClip | null) => void = () => {};
    rec.stop.mockImplementation(() => new Promise((r) => (finish = r)));
    await startRecording();
    primary().click();
    await flush();
    comp.cancel();
    finish(null);
    await flush();
    expect(opts.onError).not.toHaveBeenCalled();
  });

  it("sends a clip held by the limit without stopping again", async () => {
    await toReady();
    primary().click();
    await flush();
    expect(rec.stop).not.toHaveBeenCalled();
    expect(opts.send).toHaveBeenCalledTimes(1);
  });

  it("does nothing on a click after destroy", async () => {
    await startRecording();
    const btn = primary();
    comp.destroy();
    btn.click();
    await flush();
    expect(rec.stop).not.toHaveBeenCalled();
  });
});

describe("failed uploads", () => {
  it("shows Retry with the server's words and keeps the clip", async () => {
    opts.upload.mockRejectedValueOnce(new ApiClientError(413, "FILE_TOO_LARGE", "Too big for me"));
    await toReady();
    primary().click();
    await flush();
    expect(bar()!.dataset["phase"]).toBe("failed");
    expect(primary().textContent).toBe("Retry");
    expect(primary().classList.contains("voice-bar-retry")).toBe(true);
    expect(primary().hasAttribute("title")).toBe(false);
    expect(primary().hasAttribute("aria-label")).toBe(false);
    expect(primary().querySelector("svg")).toBeNull();
    expect(primary().disabled).toBe(false);
    expect(primary().getAttribute("aria-busy")).toBe("false");
    expect(status().hidden).toBe(false);
    expect(status().textContent).not.toBe("");
    expect(status().textContent).not.toBe(TEXT.uploadFailed);
    expect(status().getAttribute("role")).toBe("alert");
    expect(status().classList.contains("voice-bar-error")).toBe(true);
    expect(opts.send).not.toHaveBeenCalled();
    expect(opts.discardUpload).not.toHaveBeenCalled();
  });

  it("uses the generic line for a lost request, then Retry sends once and restores Send", async () => {
    opts.upload.mockRejectedValueOnce(new Error("network"));
    await toReady();
    primary().click();
    await flush();
    expect(status().textContent).toBe(TEXT.uploadFailed);
    primary().click();
    await flush();
    expect(opts.upload).toHaveBeenCalledTimes(2);
    expect(opts.send).toHaveBeenCalledTimes(1);
    expect(opts.send.mock.calls[0]![0].id).toBe("up-1");
  });

  it("Retry is back to Send once a retry runs", async () => {
    opts.upload.mockRejectedValueOnce(new Error("network"));
    await toReady();
    primary().click();
    await flush();
    let release: (r: VoiceUploadResult) => void = () => {};
    opts.upload.mockImplementation(() => new Promise((r) => (release = r)));
    primary().click();
    await flush();
    expect(primary().classList.contains("voice-bar-retry")).toBe(false);
    expect(primary().title).toBe("Send voice message");
    expect(primary().querySelector("svg")).not.toBeNull();
    expect(primary().textContent).toBe("");
    release({ id: "r", url: "/r", filename: "voice-message.webm" });
    await flush();
  });

  it("a gate that closes before the upload fails the bar without uploading", async () => {
    await toReady();
    opts.gate.mockReturnValue("Slow mode");
    primary().click();
    await flush();
    expect(opts.upload).not.toHaveBeenCalled();
    expect(status().textContent).toBe("Slow mode");
    expect(bar()!.dataset["phase"]).toBe("failed");
    expect(primary().textContent).toBe("Retry");
  });

  it("a gate that closes during the upload keeps the uploaded clip for the retry", async () => {
    await toReady();
    opts.gate.mockReturnValueOnce(null).mockReturnValueOnce("Slow mode");
    primary().click();
    await flush();
    expect(status().textContent).toBe("Slow mode");
    expect(opts.send).not.toHaveBeenCalled();
    expect(opts.discardUpload).not.toHaveBeenCalled();
    opts.gate.mockReturnValue(null);
    primary().click();
    await flush();
    expect(opts.upload).toHaveBeenCalledTimes(1);
    expect(opts.send).toHaveBeenCalledTimes(1);
    expect(opts.send.mock.calls[0]![0].id).toBe("up-1");
    expect(opts.discardUpload).not.toHaveBeenCalled();
  });

  it("re-uploads once the retained id is as old as the staged lifetime, withdrawing it", async () => {
    await toReady();
    opts.gate.mockReturnValueOnce(null).mockReturnValueOnce("Slow mode");
    primary().click();
    await flush();
    opts.upload.mockResolvedValueOnce({ id: "up-2", url: "/f/2", filename: "voice-message.webm" });
    vi.setSystemTime(1_000_000 + ATTACHMENT_TTL_MS);
    primary().click();
    await flush();
    expect(opts.discardUpload).toHaveBeenCalledTimes(1);
    expect(opts.discardUpload).toHaveBeenCalledWith("up-1");
    expect(opts.upload).toHaveBeenCalledTimes(2);
    expect(opts.send.mock.calls[0]![0].id).toBe("up-2");
  });

  it("keeps a retained id one millisecond younger than the staged lifetime", async () => {
    await toReady();
    opts.gate.mockReturnValueOnce(null).mockReturnValueOnce("Slow mode");
    primary().click();
    await flush();
    vi.setSystemTime(1_000_000 + ATTACHMENT_TTL_MS - 1);
    primary().click();
    await flush();
    expect(opts.discardUpload).not.toHaveBeenCalled();
    expect(opts.upload).toHaveBeenCalledTimes(1);
    expect(opts.send.mock.calls[0]![0].id).toBe("up-1");
  });

  it("honours the server's staged lifetime", async () => {
    authStore.setState((s) => ({
      ...s,
      uploadPolicy: { max_upload_bytes: 1024 * 1024, staged_lifetime_seconds: 60 },
    }));
    await toReady();
    opts.gate.mockReturnValueOnce(null).mockReturnValueOnce("Slow mode");
    primary().click();
    await flush();
    vi.setSystemTime(1_000_000 + 50_000);
    primary().click();
    await flush();
    expect(opts.discardUpload).toHaveBeenCalledWith("up-1");
    expect(opts.upload).toHaveBeenCalledTimes(2);
  });

  it("a clip over the upload limit blocks Send for good", async () => {
    authStore.setState((s) => ({ ...s, uploadPolicy: { max_upload_bytes: 4 } }));
    await toReady();
    primary().click();
    await flush();
    expect(opts.upload).not.toHaveBeenCalled();
    expect(status().textContent).toBe(TEXT.tooLarge);
    expect(primary().disabled).toBe(true);
    expect(bar()!.dataset["phase"]).toBe("failed");
    expect(primary().textContent).toBe("Retry");
  });

  it("a clip exactly at the limit is accepted", async () => {
    authStore.setState((s) => ({ ...s, uploadPolicy: { max_upload_bytes: 8 } }));
    await toReady();
    primary().click();
    await flush();
    expect(opts.upload).toHaveBeenCalledTimes(1);
    expect(opts.send).toHaveBeenCalledTimes(1);
  });

  it("a refused format blocks Send with the extension named", async () => {
    authStore.setState((s) => ({
      ...s,
      uploadPolicy: { max_upload_bytes: 1024, blocked_extensions: ["webm"] },
    }));
    await toReady();
    primary().click();
    await flush();
    expect(status().textContent).toBe(
      "This server doesn't accept voice messages in this format (.webm)",
    );
    expect(primary().disabled).toBe(true);
    expect(opts.upload).not.toHaveBeenCalled();
  });

  it("a fresh recording after a blocked clip can send again", async () => {
    authStore.setState((s) => ({ ...s, uploadPolicy: { max_upload_bytes: 4 } }));
    await toReady();
    primary().click();
    await flush();
    comp.cancel();
    authStore.setState((s) => ({ ...s, uploadPolicy: { max_upload_bytes: 1024 } }));
    await toReady();
    expect(primary().disabled).toBe(false);
    primary().click();
    await flush();
    expect(opts.send).toHaveBeenCalledTimes(1);
  });
});

describe("discard and destroy", () => {
  it("withdraws a finished upload that was discarded while it ran, and sends nothing", async () => {
    let release: (r: VoiceUploadResult) => void = () => {};
    opts.upload.mockImplementation(() => new Promise((r) => (release = r)));
    await toReady();
    primary().click();
    await flush();
    const signal = opts.upload.mock.calls[0]![2];
    comp.cancel();
    expect(signal.aborted).toBe(true);
    release({ id: "late", url: "/l", filename: "voice-message.webm" });
    await flush();
    expect(opts.discardUpload).toHaveBeenCalledTimes(1);
    expect(opts.discardUpload).toHaveBeenCalledWith("late");
    expect(opts.send).not.toHaveBeenCalled();
  });

  it("withdraws an upload that finished after destroy", async () => {
    let release: (r: VoiceUploadResult) => void = () => {};
    opts.upload.mockImplementation(() => new Promise((r) => (release = r)));
    await toReady();
    primary().click();
    await flush();
    comp.destroy();
    release({ id: "late", url: "/l", filename: "voice-message.webm" });
    await flush();
    expect(opts.discardUpload).toHaveBeenCalledWith("late");
    expect(opts.send).not.toHaveBeenCalled();
  });

  it("shows no failure for an upload that rejects after a discard", async () => {
    let fail: (e: unknown) => void = () => {};
    opts.upload.mockImplementation(() => new Promise((_, rej) => (fail = rej)));
    await toReady();
    primary().click();
    await flush();
    comp.cancel();
    fail(new Error("aborted"));
    await flush();
    expect(opts.onError).not.toHaveBeenCalled();
    expect(bar()).toBeNull();
    expect(opts.discardUpload).not.toHaveBeenCalled();
  });

  it("a superseded upload does not touch the next recording", async () => {
    let release: (r: VoiceUploadResult) => void = () => {};
    opts.upload.mockImplementationOnce(() => new Promise((r) => (release = r)));
    await toReady();
    primary().click();
    await flush();
    comp.cancel();
    await toReady(clipOf({ waveform: "NEXT" }));
    release({ id: "old", url: "/o", filename: "voice-message.webm" });
    await flush();
    expect(opts.discardUpload).toHaveBeenCalledWith("old");
    expect(bar()!.dataset["phase"]).toBe("ready");
    primary().click();
    await flush();
    expect(opts.send).toHaveBeenCalledTimes(1);
    expect(opts.send.mock.calls[0]![0].id).toBe("up-1");
  });

  it("withdraws a retained upload when the clip is discarded", async () => {
    await toReady();
    opts.gate.mockReturnValueOnce(null).mockReturnValueOnce("Slow mode");
    primary().click();
    await flush();
    comp.cancel();
    expect(opts.discardUpload).toHaveBeenCalledTimes(1);
    expect(opts.discardUpload).toHaveBeenCalledWith("up-1");
    expect(opts.send).not.toHaveBeenCalled();
  });

  it("does not withdraw an upload it handed to the message", async () => {
    await toReady();
    primary().click();
    await flush();
    comp.destroy();
    expect(opts.discardUpload).not.toHaveBeenCalled();
  });

  it("survives a withdrawal that throws or rejects", async () => {
    opts.discardUpload.mockImplementationOnce(() => {
      throw new Error("sync");
    });
    await toReady();
    opts.gate.mockReturnValueOnce(null).mockReturnValueOnce("Slow mode");
    primary().click();
    await flush();
    expect(() => comp.cancel()).not.toThrow();
    opts.discardUpload.mockRejectedValueOnce(new Error("async"));
    await toReady();
    opts.gate.mockReturnValueOnce(null).mockReturnValueOnce("Slow mode");
    primary().click();
    await flush();
    comp.cancel();
    await flush();
    expect(opts.discardUpload).toHaveBeenCalledTimes(2);
  });

  it("works without a discardUpload handler", async () => {
    rebuild({ discardUpload: undefined });
    await toReady();
    opts.gate.mockReturnValueOnce(null).mockReturnValueOnce("Slow mode");
    primary().click();
    await flush();
    expect(() => comp.cancel()).not.toThrow();
  });

  it("cancel with nothing recorded does nothing", () => {
    comp.cancel();
    expect(opts.onActiveChange).not.toHaveBeenCalled();
    expect(comp.isActive()).toBe(false);
  });

  it("cancel after destroy does nothing more", async () => {
    await startRecording();
    comp.destroy();
    opts.onActiveChange.mockClear();
    comp.cancel();
    expect(opts.onActiveChange).not.toHaveBeenCalled();
  });

  it("destroy stops the microphone without notifying and disables start", async () => {
    await startRecording();
    opts.onActiveChange.mockClear();
    comp.destroy();
    expect(rec.dispose).toHaveBeenCalledTimes(1);
    expect(bar()).toBeNull();
    expect(root.classList.contains("voice-active")).toBe(false);
    expect(opts.onActiveChange).not.toHaveBeenCalled();
    comp.destroy();
    expect(rec.dispose).toHaveBeenCalledTimes(1);
    opts.gate.mockClear();
    comp.start();
    await flush();
    expect(recorderCount).toBe(1);
    expect(opts.gate).not.toHaveBeenCalled();
  });

  it("aborting the composer's signal destroys it", async () => {
    await startRecording();
    lifetime.abort();
    expect(rec.dispose).toHaveBeenCalledTimes(1);
    expect(bar()).toBeNull();
  });

  it("a composer built on an aborted signal is already destroyed", async () => {
    const dead = new AbortController();
    dead.abort();
    const c = build({ signal: dead.signal });
    c.start();
    await flush();
    expect(recorderCount).toBe(0);
    expect(opts.gate).not.toHaveBeenCalled();
  });

  it("destroy tolerates a started recorder still being null-safe with no bar", () => {
    comp.destroy();
    expect(opts.onError).not.toHaveBeenCalled();
    expect(opts.onClearError).not.toHaveBeenCalled();
  });
});
