import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as mocks from "../../helpers/videoGridMocks";
import { usePhone } from "../../helpers/phoneMedia";
import { useClassic, useDeckDesktop } from "../../helpers/layoutMatrix";
import { expectNothingNew, useDeckCallPreview } from "../../helpers/deckGate";
import { clearHost, hostAndroidApp } from "../../helpers/androidHost";
import { makeChannel } from "../../helpers/channelFactory";
import { resetVoiceState, signInAsAdmin } from "../../helpers/storeSeeds";
import { voiceUser } from "../../helpers/voiceUsers";
import type {
  CallState,
  VideoGridComponent,
} from "../../../src/features/voice/videoGrid/VideoGrid";
import type { RoomInfoModel } from "../../../src/features/deck/roomInfoModel";
import { decorateDock } from "../../../src/features/voice/videoGrid/deckDock";
import { dockLine } from "../../../src/features/voice/videoGrid/dockLine";
import { Disposable } from "../../../src/lib/disposable";
import { channelsStore } from "../../../src/stores/channels.store";
import { voiceStore, type VoiceUser } from "../../../src/stores/voice.store";
import {
  callControls,
  fakeStream,
  makeTileConfig,
  useCallGrid,
} from "../../helpers/videoGridHarness";

vi.mock("@lib/ui/toast", () => mocks.uiToastMock());
vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());

// The Android app's extra controls, placed at once where the bar asks.
vi.mock("../../../src/features/voice/talkSlot", async () => {
  const { isAndroidApp } = await import("@lib/hostOs");
  return {
    createTalkSlot: () => ({
      attach: (bar: HTMLElement, before?: Node | null) => {
        if (!isAndroidApp()) return;
        const btn = document.createElement("button");
        btn.className = "talk-btn talk-btn--call";
        btn.setAttribute("aria-label", "Hold to talk");
        bar.insertBefore(btn, before ?? bar.firstChild);
      },
      clear: () => {},
    }),
  };
});
vi.mock("../../../src/features/voice/routeSlot", async () => {
  const { isAndroidApp } = await import("@lib/hostOs");
  return {
    createRouteSlot: () => ({
      attach: (bar: HTMLElement, before?: Node | null) => {
        if (!isAndroidApp()) return;
        const btn = document.createElement("button");
        btn.className = "route-btn";
        btn.setAttribute("aria-label", "Sound output");
        bar.insertBefore(btn, before ?? bar.firstChild);
      },
      clear: () => {},
    }),
  };
});

const NEW_SELECTORS = [".deck-dock", ".deck-btn-label", ".deck-dock-line", ".deck-dock-sep"];

const ME = 1;
const GAMING = 10;
const LOUNGE = 11;
const CALM: CallState = { muted: false, deafened: false, listenOnly: false };

function roster(room: number, count: number): Map<number, Map<number, VoiceUser>> {
  const list = Array.from({ length: count }, (_, i) => voiceUser(ME + i));
  return new Map([[room, new Map(list.map((u) => [u.userId, u]))]]);
}

function model(over: Partial<RoomInfoModel> = {}): RoomInfoModel {
  const none = { word: "", detail: "", level: "none" as const, sr: "" };
  return {
    channelId: GAMING,
    roomName: "Gaming",
    users: { count: 4, max: 8 },
    audio: none,
    security: { word: "Secured", detail: "", level: "ok", sr: "Secured" },
    streams: none,
    ...over,
  };
}

describe("dockLine", () => {
  it.each<[string, RoomInfoModel | null, string]>([
    ["a channel with a limit", model(), "Gaming · 4/8 · Secured"],
    ["no limit", model({ users: { count: 4, max: 0 } }), "Gaming · 4 · Secured"],
    [
      "a security notice",
      model({ security: { word: "New key", detail: " · 1", level: "warn", sr: "New key." } }),
      "Gaming · 4/8 · New key",
    ],
    ["a null model", null, ""],
  ])("%s", (_name, m, text) => {
    expect(dockLine(m).text).toBe(text);
  });

  it("says the room, the people and the security in full", () => {
    expect(dockLine(model()).sr).toBe("Gaming. In the room: 4 of 8. Secured");
    expect(dockLine(null).sr).toBe("");
  });
});

describe("the Deck call view's dock", () => {
  let container: HTMLDivElement;
  let grid: VideoGridComponent;
  const { root, startCall, startDeckCall, ...call } = useCallGrid();
  const dock = () => root().querySelector<HTMLElement>(":scope > .video-grid__controls")!;
  const btn = (name: string) =>
    dock().querySelector<HTMLButtonElement>(`[data-call-control='${name}']`)!;
  const label = (name: string) => btn(name).querySelector(".deck-btn-label")?.textContent ?? null;
  const line = () => dock().querySelector<HTMLElement>(".deck-dock-line")!;
  const lineText = () => line().querySelector("[aria-hidden='true']")!.textContent;

  function setVoice(patch: Parameters<typeof voiceStore.setState>[0]): void {
    voiceStore.setState(patch);
    voiceStore.flush();
  }

  beforeEach(() => {
    container = call.container();
    grid = call.grid();
    localStorage.clear();
    document.body.appendChild(container);
    signInAsAdmin("me");
    channelsStore.setState((p) => ({
      ...p,
      channels: new Map([
        [GAMING, makeChannel({ id: GAMING, name: "Gaming", type: "voice", voiceMaxUsers: 8 })],
        [LOUNGE, makeChannel({ id: LOUNGE, name: "Lounge", type: "voice", voiceMaxUsers: 0 })],
      ]),
    }));
    channelsStore.flush();
    resetVoiceState({
      currentChannelId: GAMING,
      voiceUsers: roster(GAMING, 4),
      voiceStatus: "connected",
    });
    voiceStore.flush();
  });

  afterEach(() => {
    container.remove();
    useClassic();
    resetVoiceState();
    voiceStore.flush();
    vi.unstubAllGlobals();
  });

  it("Classic creates nothing new", () => {
    useClassic();
    useDeckCallPreview();
    startCall();
    grid.setCallState(CALM);
    expectNothingNew(root(), NEW_SELECTORS);
  });

  it("Deck phone shows nothing new", () => {
    useDeckDesktop();
    usePhone();
    useDeckCallPreview();
    startCall();
    grid.setCallState(CALM);
    expectNothingNew(root(), NEW_SELECTORS);
  });

  it("orders the dock: Mute, Deafen, divider, Camera, Share, Music, the room line, Leave", () => {
    startDeckCall();
    const parts = [...dock().children]
      .filter((el) => !(el as HTMLElement).hidden && !el.matches(".video-fs-paused"))
      .map((el) => el.getAttribute("data-call-control") ?? el.className);
    expect(parts).toEqual([
      "mute",
      "deafen",
      "deck-dock-sep",
      "camera",
      "share",
      "views",
      "chat",
      "deck-dock-line",
      "leave",
    ]);
    // Chat and View are the phone's; CSS keeps them hidden on a desktop.
    expect(btn("chat").classList.contains("video-fs-btn--chat")).toBe(true);
    expect(btn("views").classList.contains("video-fs-btn--views")).toBe(true);
    expect(dock().querySelector(".deck-dock-sep")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("each label is inside its button and part of its accessible name", () => {
    startDeckCall();
    grid.setCallState(CALM);
    const expected: [string, string][] = [
      ["mute", "Mute"],
      ["deafen", "Deafen"],
      ["camera", "Camera"],
      ["share", "Share"],
      ["music", "Music"],
      ["leave", "Leave"],
    ];
    for (const [name, text] of expected) {
      expect(label(name), name).toBe(text);
      const accessible = btn(name).getAttribute("aria-label")!.toLowerCase();
      expect(accessible, name).toContain(text.toLowerCase());
    }
  });

  it("after two mute toggles the svg is still the button's first element", () => {
    startDeckCall();
    grid.setCallState({ ...CALM, muted: true });
    grid.setCallState(CALM);
    const mute = btn("mute");
    expect(mute.firstElementChild!.tagName.toLowerCase()).toBe("svg");
    expect(mute.firstElementChild!.getAttribute("data-icon")).toBe("mic");
    expect(mute.lastElementChild!.classList.contains("deck-btn-label")).toBe(true);
    expect(mute.querySelectorAll("svg")).toHaveLength(1);
  });

  it("Share reads Stop while sharing", () => {
    startDeckCall();
    grid.setCallState({ ...CALM, screenshare: true });
    expect(label("share")).toBe("Stop");
    expect(btn("share").getAttribute("aria-label")).toBe("Stop sharing");
    grid.setCallState(CALM);
    expect(label("share")).toBe("Share");
  });

  it("Music's label goes with its button", () => {
    startDeckCall();
    const music = btn("music");
    expect(music.querySelector(".deck-btn-label")!.parentElement).toBe(music);
    expect(dock().querySelectorAll(":scope > .deck-btn-label")).toHaveLength(0);
  });

  it("a full-screen tile's bar gets no label after setCallState", async () => {
    startDeckCall();
    grid.addStream(2, "Otto", fakeStream(), makeTileConfig({ audioUserId: 2 }));
    const cell = root().querySelector<HTMLElement>(".video-cell[data-user-id='2']")!;
    cell.querySelector<HTMLButtonElement>("[data-tile-control='fullscreen']")!.click();
    await Promise.resolve();
    const fs = cell.querySelector<HTMLElement>(".video-fs-calls")!;
    expect(fs).not.toBeNull();
    grid.setCallState({ ...CALM, screenshare: true });
    expect(fs.classList.contains("deck-dock")).toBe(false);
    expect(fs.querySelector(".deck-btn-label")).toBeNull();
  });

  it("Android tablet: talk before Mute, route after Music, both unlabelled", () => {
    hostAndroidApp();
    vi.stubGlobal(
      "navigator",
      Object.assign(Object.create(navigator), {
        mediaDevices: { getDisplayMedia: () => Promise.resolve() },
      }),
    );
    try {
      startDeckCall();
      const order = [...dock().children].map(
        (el) => el.getAttribute("data-call-control") ?? el.className,
      );
      expect(order.indexOf("talk-btn talk-btn--call")).toBe(order.indexOf("mute") - 1);
      expect(order.indexOf("route-btn")).toBeGreaterThan(order.indexOf("music"));
      expect(order.indexOf("route-btn")).toBeLessThan(order.indexOf("deck-dock-line"));
      expect(dock().querySelector(".talk-btn--call .deck-btn-label")).toBeNull();
      expect(dock().querySelector(".route-btn .deck-btn-label")).toBeNull();
    } finally {
      clearHost();
    }
  });

  it("the room line shows the room, its people and security, and writes nothing when they hold", () => {
    startDeckCall();
    expect(lineText()).toBe("Gaming · 4/8 · Secured");
    expect(line().querySelector(".sr-only")!.textContent).toBe(
      "Gaming. In the room: 4 of 8. Secured",
    );
    const observer = new MutationObserver(() => {});
    const opts = { subtree: true, childList: true, characterData: true };
    observer.observe(line(), opts);
    for (const span of dock().querySelectorAll(".deck-btn-label")) observer.observe(span, opts);
    for (let i = 0; i < 10; i++) {
      grid.setCallState(CALM);
      setVoice((p) => ({ ...p, localMuted: i % 2 === 0 }));
    }
    expect(observer.takeRecords()).toEqual([]);
    observer.disconnect();
  });

  it("a rebuild decorates the new dock once", () => {
    startDeckCall();
    grid.setCallbacks({ callControls: callControls(), onExitGrid: vi.fn() });
    expect(root().querySelectorAll(".deck-dock")).toHaveLength(1);
    expect(dock().querySelectorAll(".deck-dock-line")).toHaveLength(1);
    expect(dock().querySelectorAll(".deck-dock-sep")).toHaveLength(1);
    expect(btn("mute").querySelectorAll(".deck-btn-label")).toHaveLength(1);
    expect(lineText()).toBe("Gaming · 4/8 · Secured");
  });

  it("decorating one bar twice adds its labels, divider and room line once", () => {
    const bar = document.createElement("div");
    for (const control of ["mute", "deafen", "leave"]) {
      const b = document.createElement("button");
      b.dataset["callControl"] = control;
      bar.appendChild(b);
    }
    const owner = new Disposable();
    decorateDock(bar, owner, CALM);
    decorateDock(bar, owner, CALM);
    expect(bar.querySelectorAll(".deck-dock-line")).toHaveLength(1);
    expect(bar.querySelectorAll(".deck-dock-sep")).toHaveLength(1);
    for (const control of ["mute", "deafen", "leave"]) {
      expect(
        bar.querySelectorAll(`[data-call-control='${control}'] > .deck-btn-label`),
      ).toHaveLength(1);
    }
    expect(
      [...bar.children].map((el) => el.getAttribute("data-call-control") ?? el.className),
    ).toEqual(["mute", "deafen", "deck-dock-sep", "deck-dock-line", "leave"]);
    owner.destroy();
  });

  describe("edge cases", () => {
    it("the chat socket drops mid-call: camera and share lock with today's titles, labels and room line hold", () => {
      startDeckCall();
      grid.setCallState(CALM);
      grid.setCallState({ ...CALM, offline: "reconnecting" });
      for (const name of ["camera", "share"]) {
        expect(btn(name).disabled, name).toBe(true);
        expect(btn(name).title, name).toBe("Reconnecting…");
      }
      expect(label("camera")).toBe("Camera");
      expect(label("share")).toBe("Share");
      expect(lineText()).toBe("Gaming · 4/8 · Secured");
    });

    it("a voice channel switch from A to B: the room line names B after one store change", () => {
      startDeckCall();
      expect(lineText()).toBe("Gaming · 4/8 · Secured");
      setVoice((p) => ({ ...p, currentChannelId: LOUNGE, voiceUsers: roster(LOUNGE, 2) }));
      expect(lineText()).toBe("Lounge · 2 · Secured");
    });
  });
});
