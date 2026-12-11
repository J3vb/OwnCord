// Shared harness for the voice composer tests: the composer driven directly with
// a fake recorder, its host and root in the DOM, and every callback a spy. The
// state is module-level and rebuilt by `useComposerHarness()` before each test.
import { afterEach, beforeEach, vi } from "vitest";
import {
  createVoiceComposer,
  type VoiceComposer,
  type VoiceComposerOptions,
  type VoiceUploadResult,
} from "../../src/features/voice-messages/voiceComposer";
import { type VoiceClip, type VoiceRecorder } from "../../src/features/voice-messages/recorder";
import { authStore } from "@stores/auth.store";

export type Hooks = Parameters<NonNullable<VoiceComposerOptions["createRecorder"]>>[0];

export interface FakeRec extends VoiceRecorder {
  start: ReturnType<typeof vi.fn<() => Promise<void>>>;
  stop: ReturnType<typeof vi.fn<() => Promise<VoiceClip | null>>>;
  dispose: ReturnType<typeof vi.fn<() => void>>;
}

export const TEXT = {
  limit: "Reached the 5 minute limit — send it or discard it",
  tooShort: "That recording was too short to send",
  recordingFailed: "Recording failed",
  deviceLost: "The microphone was disconnected — the recording was discarded",
  uploadFailed: "Couldn't send the voice message — check your connection and retry",
  tooLarge: "This voice message is too long for this server's upload limit",
};

export function clipOf(over: Partial<VoiceClip> = {}): VoiceClip {
  return {
    blob: new Blob([new Uint8Array(8)], { type: "audio/webm" }),
    mime: "audio/webm",
    filename: "voice-message.webm",
    durationMs: 2600,
    waveform: "AAEC",
    bars: new Uint8Array(64).fill(255),
    ...over,
  };
}

export let host: HTMLDivElement;
export let root: HTMLDivElement;
export let lifetime: AbortController;
export let hooks: Required<Hooks>;
export let rec: FakeRec;
export let recorderCount: number;
export let comp: VoiceComposer;
export let opts: {
  upload: ReturnType<typeof vi.fn<VoiceComposerOptions["upload"]>>;
  discardUpload: ReturnType<typeof vi.fn<(id: string) => Promise<void>>>;
  send: ReturnType<typeof vi.fn<VoiceComposerOptions["send"]>>;
  gate: ReturnType<typeof vi.fn<() => string | null>>;
  onError: ReturnType<typeof vi.fn<(m: string) => void>>;
  onClearError: ReturnType<typeof vi.fn<() => void>>;
  onActiveChange: ReturnType<typeof vi.fn<(a: boolean) => void>>;
};

function makeRec(): FakeRec {
  return {
    state: "idle",
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => clipOf()),
    cancel: vi.fn(),
    dispose: vi.fn(),
  };
}

export function build(extra: Partial<VoiceComposerOptions> = {}): VoiceComposer {
  const c = createVoiceComposer({
    host,
    root,
    signal: lifetime.signal,
    upload: opts.upload,
    discardUpload: opts.discardUpload,
    send: opts.send,
    gate: opts.gate,
    onError: opts.onError,
    onClearError: opts.onClearError,
    onActiveChange: opts.onActiveChange,
    createRecorder: (h) => {
      hooks = h as Required<Hooks>;
      recorderCount++;
      return rec;
    },
    ...extra,
  });
  return c;
}

export const bar = (): HTMLElement | null =>
  host.querySelector<HTMLElement>('[data-testid="voice-bar"]');
export const primary = (): HTMLButtonElement =>
  host.querySelector<HTMLButtonElement>('[data-testid="voice-send"]')!;
export const cancelBtn = (): HTMLButtonElement =>
  host.querySelector<HTMLButtonElement>('[data-testid="voice-cancel"]')!;
export const status = (): HTMLElement =>
  host.querySelector<HTMLElement>('[data-testid="voice-error"]')!;
export const ticks = (): HTMLElement[] =>
  Array.from(host.querySelectorAll<HTMLElement>(".voice-bar-tick"));
export const timeText = (): string => host.querySelector(".voice-bar-time")!.textContent ?? "";
export const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

export async function startRecording(): Promise<void> {
  comp.start();
  await flush();
}

/** Recording, then a stopped clip, ready to upload (via the limit hook). */
export async function toReady(clip: VoiceClip = clipOf()): Promise<void> {
  await startRecording();
  hooks.onLimit(clip);
}

export function press(
  key: string,
  init: KeyboardEventInit = {},
  target: EventTarget = document.body,
) {
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
}

export function useComposerHarness(): void {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    host = document.createElement("div");
    root = document.createElement("div");
    host.append(document.createElement("span"));
    root.append(host);
    document.body.append(root);
    lifetime = new AbortController();
    rec = makeRec();
    recorderCount = 0;
    opts = {
      upload: vi.fn(async (f: File): Promise<VoiceUploadResult> => ({
        id: "up-1",
        url: "/f/1",
        filename: f.name,
      })),
      discardUpload: vi.fn(async () => {}),
      send: vi.fn(),
      gate: vi.fn(() => null),
      onError: vi.fn(),
      onClearError: vi.fn(),
      onActiveChange: vi.fn(),
    };
    authStore.setState((s) => ({ ...s, uploadPolicy: { max_upload_bytes: 1024 * 1024 } }));
    comp = build();
  });

  afterEach(() => {
    lifetime.abort();
    root.remove();
    document.body.replaceChildren();
    authStore.setState((s) => ({ ...s, uploadPolicy: null }));
    vi.useRealTimers();
  });
}

/** Rebuild the composer on a fresh lifetime (the previous one is aborted). */
export function rebuild(extra: Partial<VoiceComposerOptions>): void {
  lifetime.abort();
  lifetime = new AbortController();
  comp = build(extra);
}

/** Make the next `start()` use `next` as its recorder. */
export function useRecorder(next: FakeRec): void {
  rec = next;
}

export { makeRec };
