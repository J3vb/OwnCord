import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NativeVoiceScreenSources } from "../../../platform/contracts/nativeVoice";

interface FakePickOptions {
  readonly sources: readonly unknown[];
  readonly portal: boolean;
  readonly sourceOnly?: boolean;
  readonly audioAvailable?: boolean;
}
type FakePick = {
  source: string;
  quality: "low" | "medium" | "high" | "source";
  fps: number;
  audio?: boolean;
} | null;

const host = vi.hoisted(
  (): {
    sources: NativeVoiceScreenSources;
    pick: (opts: FakePickOptions) => FakePick;
  } => ({
    sources: { portal: false, sources: [], audio: false },
    pick: () => null,
  }),
);
vi.mock("../../../platform/desktop", () => ({
  desktop: { nativeVoice: { screenSources: () => Promise.resolve(host.sources) } },
}));

import {
  armScreenRestart,
  disarmScreenRestart,
  noteChangedQuality,
  noteChangedSource,
  pickChangeSource,
  pickScreenSource,
  shareSettings,
} from "./screenPicker";
import { cancelPendingScreenPicks, setScreenSourcePicker } from "./screenPickerSlot";
import { savePref } from "../../../lib/prefs/preferences";

const x11: NativeVoiceScreenSources = {
  portal: false,
  audio: false,
  sources: [
    {
      id: "screen:277",
      kind: "screen",
      title: "screen",
      thumbnail: "data:image/png;base64,iVBORw==",
    },
    { id: "window:81", kind: "window", title: "Terminal", thumbnail: null },
  ],
};

describe("pickScreenSource", () => {
  beforeEach(() => {
    host.sources = x11;
    host.pick = () => null;
    // The UI layer (MainPage) registers the dialog; this test registers a
    // stand-in so the adapter's mapping from the dialog's choice to the host
    // capture settings is pinned without depending on the component.
    setScreenSourcePicker((opts) => Promise.resolve(host.pick(opts)));
  });
  afterEach(() => {
    setScreenSourcePicker(null);
    document.body.replaceChildren();
  });

  it("maps the dialog's choice onto the host capture and the saved quality", async () => {
    host.pick = () => ({
      source: "window:81",
      quality: "high",
      fps: 30,
      mode: "detail",
    });
    await expect(pickScreenSource()).resolves.toEqual({
      source: "window:81",
      sourceInfo: { kind: "window", title: "Terminal" },
      quality: "high",
      fps: 30,
      mode: "detail",
      capture: { fps: 30, maxWidth: 1920, maxHeight: 1080 },
      maxBitrate: 3_000_000,
      maxFramerate: 30,
      degradationPreference: "maintain-resolution",
      // One layer: the backup copy is off by default.
      simulcast: false,
    });
  });

  it("publishes a High pick at 120 fps without the lower layer", async () => {
    host.pick = () => ({ source: "screen:277", quality: "high", fps: 120 });
    await expect(pickScreenSource()).resolves.toMatchObject({
      maxFramerate: 120,
      simulcast: false,
    });
  });

  it("defaults the dialog to the screen share's own quality (1080p30 in Crisp Desktop)", async () => {
    let seen: unknown;
    host.pick = (opts) => {
      seen = (opts as { defaultQuality?: unknown }).defaultQuality;
      return null;
    };
    await pickScreenSource();
    expect(seen).toBe("high");
  });

  it("lets the dialog's per-share quality override the saved prefs", async () => {
    host.pick = () => ({ source: "screen:277", quality: "low", fps: 30 });
    await expect(pickScreenSource()).resolves.toEqual({
      source: "screen:277",
      sourceInfo: { kind: "screen", title: "screen" },
      quality: "low",
      fps: 30,
      mode: "detail",
      capture: { fps: 5, maxWidth: 1280, maxHeight: 720 },
      maxBitrate: 1_000_000,
      maxFramerate: 5,
      degradationPreference: "maintain-resolution",
      simulcast: false,
    });
  });

  it("uncaps the size for Source at every frame rate", async () => {
    host.pick = () => ({ source: "screen:277", quality: "source", fps: 60 });
    await expect(pickScreenSource()).resolves.toEqual({
      source: "screen:277",
      sourceInfo: { kind: "screen", title: "screen" },
      quality: "source",
      fps: 60,
      mode: "detail",
      capture: { fps: 60, maxWidth: 0, maxHeight: 0 },
      maxBitrate: 7_425_000,
      maxFramerate: 60,
      degradationPreference: "maintain-resolution",
      simulcast: false,
    });
    host.pick = () => ({ source: "screen:277", quality: "source", fps: 60, mode: "motion" });
    await expect(pickScreenSource()).resolves.toMatchObject({
      mode: "motion",
      capture: { fps: 60, maxWidth: 0, maxHeight: 0 },
      maxBitrate: 15_000_000,
      maxFramerate: 60,
      degradationPreference: "maintain-framerate",
    });
    host.pick = () => ({ source: "screen:277", quality: "source", fps: 120 });
    await expect(pickScreenSource()).resolves.toMatchObject({
      capture: { fps: 120, maxWidth: 0, maxHeight: 0 },
      maxFramerate: 120,
    });
    host.pick = () => ({ source: "screen:277", quality: "source", fps: 30 });
    await expect(pickScreenSource()).resolves.toMatchObject({
      capture: { fps: 30, maxWidth: 0, maxHeight: 0 },
      maxFramerate: 30,
    });
  });

  it("shows only the quality step on Wayland and hands the portal the pick", async () => {
    host.sources = { portal: true, sources: [], audio: false };
    host.pick = (opts) => {
      expect(opts.portal).toBe(true);
      expect(opts.sources).toEqual([]);
      return { source: "portal", quality: "medium", fps: 60 };
    };
    await expect(pickScreenSource()).resolves.toMatchObject({ source: "portal" });
  });

  it("resolves null when the dialog is dismissed", async () => {
    host.pick = () => null;
    await expect(pickScreenSource()).resolves.toBeNull();
  });

  it("does not open the dialog for a share cancelled while the sources were loading", async () => {
    const opened = vi.fn(() => null);
    host.pick = opened;
    const picking = pickScreenSource();
    cancelPendingScreenPicks();
    await expect(picking).resolves.toBeNull();
    expect(opened).not.toHaveBeenCalled();
  });

  it("opens the dialog for a share started after an earlier one was cancelled", async () => {
    cancelPendingScreenPicks();
    const opened = vi.fn(() => null);
    host.pick = opened;
    await pickScreenSource();
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("resolves null when no picker is registered (headless), without touching the host", async () => {
    setScreenSourcePicker(null);
    await expect(pickScreenSource()).resolves.toBeNull();
  });
});

/** Lists the x11 sources and routes the dialog to host.pick for each test, then disarms. */
function useX11Picker(): void {
  beforeEach(() => {
    host.sources = x11;
    setScreenSourcePicker((opts) => Promise.resolve(host.pick(opts)));
  });
  afterEach(() => {
    disarmScreenRestart();
    setScreenSourcePicker(null);
  });
}

describe("armScreenRestart", () => {
  useX11Picker();

  it("reuses the last pick, with no dialog, while the host still lists its source", async () => {
    host.pick = () => ({ source: "window:81", quality: "high", fps: 30 });
    const first = await pickScreenSource();

    await expect(armScreenRestart()).resolves.toBe(true);
    const shown = vi.fn(() => null);
    host.pick = shown;
    await expect(pickScreenSource()).resolves.toEqual(first);
    expect(shown).not.toHaveBeenCalled();
    // Used once: the next share asks again.
    await expect(pickScreenSource()).resolves.toBeNull();
    expect(shown).toHaveBeenCalledOnce();
  });

  it("a confirmed pick carries the audio choice, and a restart reuses it", async () => {
    host.sources = { ...x11, audio: true };
    let offered: boolean | undefined;
    host.pick = (opts) => {
      offered = opts.audioAvailable;
      return { source: "screen:277", quality: "medium", fps: 30, audio: true };
    };
    const first = await pickScreenSource();
    expect(offered).toBe(true);
    expect(first).toMatchObject({ audio: true });

    await expect(armScreenRestart()).resolves.toBe(true);
    await expect(pickScreenSource()).resolves.toEqual(first);
  });

  it("a pick without the switch has no audio, and a restart keeps audio while the server restarts", async () => {
    host.pick = () => ({ source: "screen:277", quality: "medium", fps: 30 });
    await expect(pickScreenSource()).resolves.not.toHaveProperty("audio");

    host.sources = { ...x11, audio: true };
    host.pick = () => ({ source: "screen:277", quality: "medium", fps: 30, audio: true });
    await pickScreenSource();
    host.sources = { ...x11, audio: false };
    await expect(armScreenRestart()).resolves.toBe(true);
    await expect(pickScreenSource()).resolves.toMatchObject({ audio: true });
  });

  it("refuses when the shared window is gone", async () => {
    host.pick = () => ({ source: "window:81", quality: "high", fps: 30 });
    await pickScreenSource();
    host.sources = {
      portal: false,
      audio: false,
      sources: x11.sources.filter((s) => s.id !== "window:81"),
    };

    await expect(armScreenRestart()).resolves.toBe(false);
  });

  it.each([
    ["on Wayland, where only the portal dialog can pick", []],
    [
      "for a portal pick even when the host lists a source of that name",
      [{ id: "portal", kind: "screen" as const, title: "portal", thumbnail: null }],
    ],
  ])("refuses %s", async (_label, sources) => {
    host.sources = { portal: true, audio: false, sources };
    host.pick = () => ({ source: "portal", quality: "medium", fps: 30 });
    await pickScreenSource();

    await expect(armScreenRestart()).resolves.toBe(false);
  });

  it("disarming puts the dialog back", async () => {
    host.pick = () => ({ source: "screen:277", quality: "medium", fps: 30 });
    await pickScreenSource();
    await armScreenRestart();
    disarmScreenRestart();
    const shown = vi.fn(() => null);
    host.pick = shown;

    await expect(pickScreenSource()).resolves.toBeNull();
    expect(shown).toHaveBeenCalledOnce();
  });
});

describe("pickChangeSource", () => {
  useX11Picker();

  it("asks for the source only, and a later restart shares the new one", async () => {
    host.pick = () => ({ source: "window:81", quality: "high", fps: 30 });
    const first = await pickScreenSource();
    host.pick = (opts) => {
      expect(opts.sourceOnly).toBe(true);
      return { source: "screen:277", quality: "low", fps: 5 };
    };
    const changed = await pickChangeSource();
    expect(changed).toEqual({
      source: "screen:277",
      sourceInfo: { kind: "screen", title: "screen" },
    });
    noteChangedSource(changed!);

    await expect(armScreenRestart()).resolves.toBe(true);
    // Same capture and encoding as the share's own pick, the new source.
    await expect(pickScreenSource()).resolves.toEqual({ ...first, ...changed });
  });

  it("offers the listed sources, not the portal, to the dialog", async () => {
    let offered: FakePickOptions | undefined;
    host.pick = (opts) => {
      offered = opts;
      return { source: "screen:277", quality: "low", fps: 5 };
    };

    await pickChangeSource();

    expect(offered).toMatchObject({ portal: false, sourceOnly: true, sources: x11.sources });
  });

  it("leaves the pick to the portal on Wayland, with no dialog", async () => {
    host.sources = { portal: true, sources: [], audio: false };
    const shown = vi.fn(() => null);
    host.pick = shown;
    await expect(pickChangeSource()).resolves.toEqual({ source: "portal", sourceInfo: null });
    expect(shown).not.toHaveBeenCalled();
  });

  it("a picked source the host never swapped in leaves the restart on the old one", async () => {
    host.pick = () => ({ source: "window:81", quality: "high", fps: 30 });
    const first = await pickScreenSource();
    host.pick = () => ({ source: "screen:277", quality: "low", fps: 5 });
    await expect(pickChangeSource()).resolves.toMatchObject({ source: "screen:277" });

    await expect(armScreenRestart()).resolves.toBe(true);
    await expect(pickScreenSource()).resolves.toEqual(first);
  });

  it("resolves null when the dialog is dismissed", async () => {
    host.pick = () => null;
    await expect(pickChangeSource()).resolves.toBeNull();
  });

  it("describes each pick from the listing it was made from, not a later one", async () => {
    host.pick = () => ({ source: "window:81", quality: "high", fps: 30 });
    const first = await pickScreenSource();
    // The window is retitled and the host lists again (a restart check).
    host.sources = {
      ...x11,
      sources: x11.sources.map((s) => (s.id === "window:81" ? { ...s, title: "vim" } : s)),
    };
    await armScreenRestart();
    disarmScreenRestart();
    expect(first?.sourceInfo).toEqual({ kind: "window", title: "Terminal" });
    host.pick = () => ({ source: "window:81", quality: "low", fps: 5 });
    await expect(pickChangeSource()).resolves.toEqual({
      source: "window:81",
      sourceInfo: { kind: "window", title: "vim" },
    });
  });
});

describe("shareSettings", () => {
  it("maps a quality and frame rate onto the host capture and the publish encoding", () => {
    expect(shareSettings("high", 30)).toEqual({
      capture: { fps: 30, maxWidth: 1920, maxHeight: 1080 },
      maxBitrate: 3_000_000,
      maxFramerate: 30,
      degradationPreference: "maintain-resolution",
      simulcast: false,
    });
    expect(shareSettings("source", 120)).toMatchObject({
      capture: { fps: 120, maxWidth: 0, maxHeight: 0 },
      maxFramerate: 120,
      degradationPreference: "maintain-resolution",
      simulcast: false,
    });
    expect(shareSettings("high", 60, "motion")).toEqual({
      capture: { fps: 60, maxWidth: 1920, maxHeight: 1080 },
      maxBitrate: 9_000_000,
      maxFramerate: 60,
      degradationPreference: "maintain-framerate",
      simulcast: false,
    });
  });
});

describe("shareSettings with the backup copy on", () => {
  afterEach(() => localStorage.clear());

  it("publishes Medium and High with the lower layer, and High at 120 fps without", () => {
    savePref("screenShareBackupLayer", true);
    expect(shareSettings("high", 30).simulcast).toBe(true);
    expect(shareSettings("medium", 30).simulcast).toBe(true);
    expect(shareSettings("high", 120).simulcast).toBe(false);
  });
});

describe("noteChangedQuality", () => {
  useX11Picker();

  it("a restart after a reconnect re-shares at the changed quality, on the same source", async () => {
    host.pick = () => ({ source: "window:81", quality: "high", fps: 30, audio: true });
    await pickScreenSource();

    noteChangedQuality("low", 30);

    await expect(armScreenRestart()).resolves.toBe(true);
    await expect(pickScreenSource()).resolves.toEqual({
      source: "window:81",
      sourceInfo: { kind: "window", title: "Terminal" },
      quality: "low",
      fps: 30,
      mode: "detail",
      ...shareSettings("low", 30),
      audio: true,
    });
  });
});
