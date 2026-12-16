// The screen share picker in Command Deck on a desktop (screenSharePickerDeck.ts):
// what each layout creates at open, the X11 list with its large picture, the
// one-column Windows and portal forms, and the quality buttons driving the
// picker's own quality menu.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showScreenSharePicker, type ScreenSharePickerOptions } from "./ScreenSharePicker";
import { createQualitySegment } from "./voiceWidget/qualitySegment";
import type { NativeVoiceScreenSource } from "../../platform/contracts/nativeVoice";
import { voiceStore, resetVoiceStore, type VoiceUser } from "@stores/voice.store";
import { channelsStore } from "@stores/channels.store";
import type { Channel } from "@stores/channels.store";
import { useClassic, useDeckDesktop } from "../../../tests/helpers/layoutMatrix";
import { usePhone } from "../../../tests/helpers/phoneMedia";

// Offer 120 fps so the monitor gate and the portal cap have something to grey.
vi.mock("@lib/voice/shareFps", () => ({ SHARE_FPS_OPTIONS: [60, 120] }));

const sources: NativeVoiceScreenSource[] = [
  { id: "screen:1", kind: "screen", title: "Display 1", thumbnail: "data:image/png;base64,AA==" },
  { id: "screen:2", kind: "screen", title: "Display 2", thumbnail: null, refreshHz: 50 },
  { id: "window:9", kind: "window", title: "Code", thumbnail: null },
];

const dialog = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-testid="screen-share-picker"]');
const byTestId = (id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const segment = (q: string): HTMLButtonElement =>
  document.querySelector<HTMLButtonElement>(
    `[data-testid="ssp-deck-quality"] [data-quality="${q}"]`,
  )!;
const selects = (): HTMLSelectElement[] => [
  ...document.querySelectorAll<HTMLSelectElement>(".ssp-select"),
];
const fpsOption = (fps: string): HTMLOptionElement =>
  selects()[1]!.querySelector<HTMLOptionElement>(`option[value="${fps}"]`)!;
const card = (id: string): HTMLButtonElement =>
  document.querySelector<HTMLButtonElement>(`.ssp-source[data-source-id="${id}"]`)!;
const cancel = (): void => document.querySelector<HTMLButtonElement>(".btn-modal-cancel")!.click();

async function open(
  extra: Partial<ScreenSharePickerOptions> = {},
): Promise<{ picking: Promise<unknown> }> {
  const picking = showScreenSharePicker({
    sources,
    portal: false,
    defaultQuality: "high",
    defaultFps: 30,
    ...extra,
  });
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  // The picture follows the list through a MutationObserver.
  await Promise.resolve();
  return { picking };
}

/** The quality buttons load with the stream card's module. */
const segmentLoaded = (): Promise<void> =>
  vi.waitFor(() => expect(byTestId("ssp-deck-quality")).not.toBeNull());

/** Sit in "Gaming" with three people. */
function joinGaming(): void {
  channelsStore.setState((prev) => ({
    ...prev,
    channels: new Map([[5, { id: 5, name: "Gaming", type: "voice" } as Channel]]),
  }));
  const users = new Map([1, 2, 3].map((id) => [id, { userId: id } as VoiceUser]));
  voiceStore.setState((prev) => ({
    ...prev,
    currentChannelId: 5,
    voiceUsers: new Map([[5, users]]),
  }));
}

/** Classic and a Deck phone open today's dialog. */
function expectNothingNew(): void {
  const root = dialog()!;
  expect(root.querySelector(".ssp-deck")).toBeNull();
  expect(byTestId("ssp-deck-room")).toBeNull();
  expect(byTestId("ssp-deck-preview")).toBeNull();
  expect(byTestId("ssp-deck-quality")).toBeNull();
  expect(root.querySelector("h3")?.textContent).toBe("Share your screen");
  expect(selects()[0]!.style.display).toBe("");
}

describe("the Deck screen share picker", () => {
  beforeEach(() => {
    useDeckDesktop();
    joinGaming();
  });

  afterEach(() => {
    // Closing ends the dialog's own listeners and the decorator's.
    if (dialog() !== null) cancel();
    document.body.replaceChildren();
    useClassic();
    resetVoiceStore();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("Classic creates nothing new", async () => {
    useClassic();
    await open();
    expectNothingNew();
  });

  it("Deck phone shows nothing new", async () => {
    usePhone(true);
    await open();
    expectNothingNew();
  });

  it("names the title and where the share goes", async () => {
    await open();
    expect(dialog()!.querySelector("h3")?.textContent).toBe("Choose what to share");
    const kicker = dialog()!.querySelector(".modal-header > .deck-eyebrow");
    expect(kicker?.textContent).toBe("Screen share");
    expect(kicker?.getAttribute("aria-hidden")).toBe("true");
    expect(byTestId("ssp-deck-room")?.textContent).toBe("to Gaming · 3 in the room");
    // The count follows the room while the picker is open.
    voiceStore.setState((prev) => ({ ...prev, voiceUsers: new Map([[5, new Map()]]) }));
    await vi.waitFor(() =>
      expect(byTestId("ssp-deck-room")?.textContent).toBe("to Gaming · 0 in the room"),
    );
  });

  it("the decorator's Disposable ends when the picker closes", async () => {
    const { picking } = await open();
    await segmentLoaded();
    const room = byTestId("ssp-deck-room")!;
    const low = segment("low");
    const quality = selects()[0]!;
    cancel();
    await expect(picking).resolves.toBeNull();
    voiceStore.setState((prev) => ({ ...prev, voiceUsers: new Map([[5, new Map()]]) }));
    voiceStore.flush();
    expect(room.textContent).toBe("to Gaming · 3 in the room");
    low.click();
    expect(quality.value).toBe("high");
  });

  it("a picker closed before the quality buttons load keeps its menu", async () => {
    const { picking } = await open();
    const root = dialog()!;
    cancel();
    await expect(picking).resolves.toBeNull();
    await import("./voiceWidget/qualitySegment");
    await new Promise((r) => setTimeout(r, 0));
    expect(root.querySelector("[data-testid='ssp-deck-quality']")).toBeNull();
    expect(root.querySelector<HTMLSelectElement>(".ssp-select")!.style.display).toBe("");
  });

  it("X11 shows the list and a large preview", async () => {
    await open();
    const root = dialog()!;
    expect(root.querySelector(".ssp-deck--list")).not.toBeNull();
    const list = root.querySelector(".ssp-deck-list")!;
    expect(list.querySelector(".ssp-sources")).not.toBeNull();
    const preview = byTestId("ssp-deck-preview")!;
    expect(preview.closest(".ssp-deck-main")).not.toBeNull();
    expect(preview.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AA==");
    expect(preview.textContent).toBe("Display 1");
    await segmentLoaded();
    expect(root.querySelector(".ssp-deck-main [data-testid='ssp-deck-quality']")).not.toBeNull();
  });

  it("no thumbnail shows the title", async () => {
    await open();
    card("screen:2").click();
    await Promise.resolve();
    const preview = byTestId("ssp-deck-preview")!;
    expect(preview.querySelector("img")).toBeNull();
    expect(preview.querySelector(".ssp-deck-nothumb")?.textContent).toBe("Display 2");
  });

  it("`sourceOnly` on X11 shows the list and no settings", async () => {
    await open({ sourceOnly: true });
    expect(dialog()!.querySelector(".ssp-deck-list .ssp-sources")).not.toBeNull();
    expect(byTestId("ssp-deck-preview")).not.toBeNull();
    expect(byTestId("ssp-deck-quality")).toBeNull();
    expect(selects()).toHaveLength(0);
  });

  it.each<[string, Partial<ScreenSharePickerOptions>, string]>([
    ["Windows", { osPicker: true, sources: [] }, "Windows will now ask"],
    ["Wayland", { portal: true, sources: [] }, "Your desktop will now ask"],
  ])("%s shows the note and the settings", async (_name, extra, note) => {
    if (extra.osPicker === true) {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/141",
      );
    }
    await open(extra);
    await segmentLoaded();
    const root = dialog()!;
    expect(root.querySelector(".ssp-deck--list")).toBeNull();
    expect(byTestId("ssp-deck-preview")).toBeNull();
    expect(root.querySelector(".ssp-portal")?.textContent).toContain(note);
    expect(byTestId("ssp-deck-quality")).not.toBeNull();
    expect(root.querySelector(".ssp-deck-row")?.contains(selects()[1]!)).toBe(true);
    // The quality hint moves to the footer, beside the actions.
    expect(root.querySelector(".modal-footer > .ssp-hint")).not.toBeNull();
    // The dialog opens with the checked stream mode button focused (first
    // radio group in the settings row), and high quality checked below it.
    expect(document.activeElement).toBe(
      root.querySelector<HTMLButtonElement>('[data-mode="detail"]'),
    );
    expect(segment("high").getAttribute("aria-checked")).toBe("true");
  });

  it("the segment starts showing the current quality", async () => {
    await open({ defaultQuality: "medium" });
    await segmentLoaded();
    const group = byTestId("ssp-deck-quality")!;
    expect(group.hidden).toBe(false);
    expect(segment("medium").getAttribute("aria-checked")).toBe("true");
    expect(selects()[0]!.style.display).toBe("none");
  });

  it("quality change through the segment updates the default label", async () => {
    const { picking } = await open();
    expect(fpsOption("30").textContent).toBe("Default (30 fps)");
    await segmentLoaded();
    segment("low").click();
    expect(selects()[0]!.value).toBe("low");
    expect(fpsOption("30").textContent).toBe("Default (5 fps)");
    document.querySelector<HTMLButtonElement>('[data-testid="screen-share-go-live"]')!.click();
    await expect(picking).resolves.toMatchObject({ source: "screen:1", quality: "low" });
  });

  it("a 50 Hz screen greys 120", async () => {
    await open();
    expect(fpsOption("120").disabled).toBe(false);
    card("screen:2").click();
    expect(fpsOption("120").disabled).toBe(true);
    expect(fpsOption("60").disabled).toBe(false);
  });

  it("a portal source greys above 60", async () => {
    await open({ portal: true, sources: [] });
    expect(fpsOption("120").disabled).toBe(true);
    expect(fpsOption("60").disabled).toBe(false);
  });
});

describe("createQualitySegment's test id", () => {
  it("the stream card keeps vw-stream-quality", () => {
    const ac = new AbortController();
    expect(createQualitySegment(() => {}, ac.signal).el.dataset["testid"]).toBe(
      "vw-stream-quality",
    );
    expect(createQualitySegment(() => {}, ac.signal, "ssp-deck").el.dataset["testid"]).toBe(
      "ssp-deck-quality",
    );
    ac.abort();
  });
});
