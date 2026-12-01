import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as mocks from "../../helpers/videoGridMocks";
import { usePhone } from "../../helpers/phoneMedia";
import { useClassic, useDeckDesktop } from "../../helpers/layoutMatrix";
import { expectNothingNew, useDeckCallPreview } from "../../helpers/deckGate";
import {
  createVideoGrid,
  type VideoGridComponent,
} from "../../../src/features/voice/videoGrid/VideoGrid";
import {
  fakePopup,
  fakeStream,
  installFullscreenApi,
  makeTileConfig,
  useVideoGridHarness,
  viewButton,
  viewMenuRow,
} from "../../helpers/videoGridHarness";

vi.mock("@lib/ui/toast", () => mocks.uiToastMock());
vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());

// Each hold-to-talk slot a grid makes, in order, with its clears counted.
const talkSlots = vi.hoisted(() => [] as { clears: number }[]);
vi.mock("../../../src/features/voice/talkSlot", () => ({
  createTalkSlot: () => {
    const slot = { clears: 0 };
    talkSlots.push(slot);
    return {
      attach: () => {},
      clear: () => {
        slot.clears += 1;
      },
    };
  },
}));

const NEW_SELECTORS = [".video-grid--deck", ".video-grid--stage"];

const controls = () => ({
  onMuteToggle: vi.fn(),
  onDeafenToggle: vi.fn(),
  onLeave: vi.fn(),
});

/** `usePhone`, with the change listeners a grid mounted under it adds. */
function phoneMedia(on: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((q: string) => ({
      matches: on && q.includes("pointer: coarse"),
      addEventListener: () => {},
      removeEventListener: () => {},
    })),
  );
}

/** The window crosses the phone query, as a resize reports it. */
function flipPhone(on: boolean): void {
  phoneMedia(on);
  window.dispatchEvent(new Event("resize"));
}

/** Class writes on `target` that left its class as it was. */
function noOpClassWrites(records: readonly MutationRecord[], target: Element): number {
  return records.filter((m, i) => (records[i + 1]?.oldValue ?? target.className) === m.oldValue)
    .length;
}

describe("the call view's Deck chrome", () => {
  let container: HTMLDivElement;
  let grid: VideoGridComponent;
  /** The call view's talk slot of the grid the harness made (its first). */
  let callTalk: { clears: number };

  const harness = useVideoGridHarness((c, g) => {
    container = c;
    grid = g;
    callTalk = talkSlots.at(-2)!;
  });

  const root = () =>
    container.querySelector<HTMLElement>("[data-testid='video-grid']") ??
    document.querySelector<HTMLElement>("[data-testid='video-grid']")!;
  const count = (selector: string) => root().querySelectorAll(`:scope > ${selector}`).length;
  const isDeck = () => root().classList.contains("video-grid--deck");
  const leave = () =>
    root().querySelector<HTMLButtonElement>(".video-grid__controls [data-call-control='leave']")!;

  function startCall(cc = controls()) {
    grid.setCallbacks({ callControls: cc, onExitGrid: vi.fn() });
    grid.setExitVisible(true);
    return cc;
  }

  beforeEach(() => {
    localStorage.clear();
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    useClassic();
    vi.unstubAllGlobals();
  });

  it("Classic creates nothing new", () => {
    useClassic();
    useDeckCallPreview();
    startCall();
    expectNothingNew(root(), NEW_SELECTORS);
  });

  it("Deck phone shows nothing new", () => {
    useDeckDesktop();
    usePhone();
    useDeckCallPreview();
    startCall();
    expectNothingNew(root(), NEW_SELECTORS);
  });

  it("preview key off: Deck desktop creates nothing new", () => {
    useDeckDesktop();
    startCall();
    expectNothingNew(root(), NEW_SELECTORS);
  });

  it("puts the chrome up on Deck desktop with the preview key", () => {
    useDeckDesktop();
    useDeckCallPreview();
    startCall();
    expect(isDeck()).toBe(true);
    expect(count(".video-grid__views")).toBe(1);
    expect(count(".video-grid__controls")).toBe(1);
  });

  it("the switch is read at each build", () => {
    useDeckDesktop();
    useDeckCallPreview();
    startCall();
    expect(isDeck()).toBe(true);
    grid.setExitVisible(false);
    expect(isDeck()).toBe(false);
    localStorage.clear();
    grid.setExitVisible(true);
    expect(isDeck()).toBe(false);
    expect(count(".video-grid__views")).toBe(1);
  });

  it("setCallbacks in Deck: the old View button is gone from the DOM, and a click on it does nothing", () => {
    useDeckDesktop();
    useDeckCallPreview();
    startCall();
    const old = viewButton(root());
    grid.setCallbacks({ callControls: controls(), onExitGrid: vi.fn() });
    expect(old.isConnected).toBe(false);
    expect(viewButton(root())).not.toBe(old);
    expect(count(".video-grid__views")).toBe(1);
    old.click();
    expect(document.querySelector(".context-menu")).toBeNull();
    expect(old.getAttribute("aria-expanded")).toBe("false");
    expect(isDeck()).toBe(true);
  });

  it("setCallbacks in Classic: the View bar node is the same one as before", () => {
    useClassic();
    useDeckCallPreview();
    startCall();
    const bar = root().querySelector(".video-grid__views");
    const oldLeave = leave();
    grid.setCallbacks({ callControls: controls(), onExitGrid: vi.fn() });
    expect(root().querySelector(".video-grid__views")).toBe(bar);
    expect(leave()).not.toBe(oldLeave);
  });

  it("after setCallbacks in Deck, Leave calls the new onLeave, not the old one", () => {
    useDeckDesktop();
    useDeckCallPreview();
    const first = startCall();
    const next = controls();
    grid.setCallbacks({ callControls: next, onExitGrid: vi.fn() });
    leave().click();
    expect(next.onLeave).toHaveBeenCalledTimes(1);
    expect(first.onLeave).not.toHaveBeenCalled();
    expect(count(".video-grid__controls")).toBe(1);
  });

  describe("popped out", () => {
    let popup: ReturnType<typeof fakePopup>;

    beforeEach(() => {
      vi.useFakeTimers();
      popup = fakePopup();
      Object.assign(popup.win, { focus: vi.fn() });
      vi.stubGlobal(
        "open",
        vi.fn(() => popup.win as unknown as Window),
      );
    });

    afterEach(() => {
      grid.destroy?.();
      vi.useRealTimers();
    });

    it("a rebuild keeps the pop-out open", () => {
      useDeckDesktop();
      phoneMedia(false);
      useDeckCallPreview();
      startCall();
      grid.addStream(2, "Otto", fakeStream(), makeTileConfig({ audioUserId: 2 }));
      const popped = root();
      viewMenuRow(popped, "popout")!.click();
      expect(popup.doc.body.contains(popped)).toBe(true);

      grid.setCallbacks({ callControls: controls(), onExitGrid: vi.fn() });

      expect(popup.win.close).not.toHaveBeenCalled();
      expect(popup.doc.body.contains(popped)).toBe(true);
      expect(grid.raiseCallPopout()).toBe(true);
      expect(popped.classList.contains("video-grid--deck")).toBe(true);
      expect(popped.querySelectorAll(":scope > .video-grid__views")).toHaveLength(1);
      expect(popped.querySelectorAll(":scope > .video-grid__controls")).toHaveLength(1);
      expect(viewMenuRow(popped, "popout")!.textContent).toBe("Bring the call back");
    });
  });

  it("setExitVisible(true) before mount(): the chrome is built once (one owner, one View bar)", () => {
    useDeckDesktop();
    phoneMedia(false);
    useDeckCallPreview();
    grid.destroy?.();
    const early = harness.adopt(createVideoGrid());
    early.setCallbacks({ callControls: controls() });
    early.setExitVisible(true);
    const host = document.createElement("div");
    document.body.appendChild(host);
    early.mount(host);
    const r = host.querySelector<HTMLElement>("[data-testid='video-grid']")!;
    const btn = viewButton(r);
    // The lazy chunk replays the call it got before it loaded.
    early.setExitVisible(true);
    expect(r.classList.contains("video-grid--deck")).toBe(true);
    expect(r.querySelectorAll(":scope > .video-grid__views")).toHaveLength(1);
    expect(r.querySelectorAll(":scope > .video-grid__controls")).toHaveLength(1);
    expect(viewButton(r)).toBe(btn);
    early.destroy?.();
    expect(r.classList.contains("video-grid--deck")).toBe(false);
    host.remove();
  });

  it("destroy() removes video-grid--deck", () => {
    useDeckDesktop();
    useDeckCallPreview();
    startCall();
    const r = root();
    expect(r.classList.contains("video-grid--deck")).toBe(true);
    grid.destroy?.();
    expect(r.classList.contains("video-grid--deck")).toBe(false);
    expect(r.isConnected).toBe(false);
  });

  it("Classic: 20 relayouts write no attribute or class change beyond today's", () => {
    useClassic();
    phoneMedia(false);
    const person = { userId: 9, label: "Ada", content: document.createElement("div") };
    /** The attribute writes 20 relayouts make in a call view built with `seed`. */
    function writes(g: VideoGridComponent, host: HTMLElement): string[] {
      g.setCallbacks({ callControls: controls(), onExitGrid: vi.fn() });
      g.setExitVisible(true);
      g.addStream(2, "Otto", fakeStream(), makeTileConfig({ audioUserId: 2 }));
      const r = host.querySelector<HTMLElement>("[data-testid='video-grid']")!;
      const observer = new MutationObserver(() => {});
      observer.observe(r, { attributes: true, subtree: true, attributeOldValue: true });
      for (let i = 0; i < 20; i++) g.setPeople([person]);
      const records = observer.takeRecords();
      observer.disconnect();
      expect(r.className).not.toMatch(/video-grid--(deck|stage)/);
      return records.map((m) => `${(m.target as Element).className}|${m.attributeName}`);
    }
    const today = writes(grid, container);
    grid.destroy?.();

    useDeckCallPreview();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const seeded = harness.adopt(createVideoGrid());
    seeded.mount(host);
    expect(writes(seeded, host)).toEqual(today);
    host.remove();
  });

  it("Classic: the call view on and off and a phone flip make no class write that changes nothing", () => {
    useClassic();
    const r = root();
    const observer = new MutationObserver(() => {});
    observer.observe(r, { attributes: true, attributeFilter: ["class"], attributeOldValue: true });
    startCall();
    grid.setExitVisible(false);
    flipPhone(true);
    flipPhone(false);
    grid.setExitVisible(true);
    grid.destroy?.();
    const records = observer.takeRecords();
    observer.disconnect();
    expect(records.length).toBeGreaterThan(0);
    expect(noOpClassWrites(records, r)).toBe(0);
  });

  it("bars built before the key was set keep their kind on a repeat setExitVisible(true)", () => {
    useDeckDesktop();
    startCall();
    useDeckCallPreview();
    grid.setExitVisible(true);
    expect(isDeck()).toBe(false);
    expect(count(".video-grid__views")).toBe(1);
  });

  describe("a phone flip", () => {
    it("and back while the call view is up rebuilds each way, keeping focus on View", () => {
      useDeckDesktop();
      useDeckCallPreview();
      startCall();
      viewButton(root()).focus();
      const clearsBefore = callTalk.clears;

      flipPhone(true);
      expect(isDeck()).toBe(false);
      expect(count(".video-grid__views")).toBe(1);
      expect(count(".video-grid__controls")).toBe(1);
      expect(callTalk.clears - clearsBefore).toBe(1);
      expect(document.activeElement).toBe(viewButton(root()));

      flipPhone(false);
      expect(isDeck()).toBe(true);
      expect(count(".video-grid__views")).toBe(1);
      expect(count(".video-grid__controls")).toBe(1);
      expect(document.activeElement).toBe(viewButton(root()));
    });

    it("with the call view off builds nothing, and a later call view builds once", () => {
      useDeckDesktop();
      useDeckCallPreview();
      grid.setCallbacks({ callControls: controls(), onExitGrid: vi.fn() });
      grid.setExitVisible(false);

      flipPhone(true);
      expect(count(".video-grid__views")).toBe(0);
      expect(count(".video-grid__controls")).toBe(0);
      expect(isDeck()).toBe(false);
      flipPhone(false);
      expect(count(".video-grid__views")).toBe(0);
      expect(count(".video-grid__controls")).toBe(0);
      expect(isDeck()).toBe(false);

      grid.setExitVisible(true);
      expect(isDeck()).toBe(true);
      expect(count(".video-grid__views")).toBe(1);
      expect(count(".video-grid__controls")).toBe(1);
    });

    it("puts keyboard focus on a dock control back on its rebuilt twin", () => {
      useDeckDesktop();
      useDeckCallPreview();
      startCall();
      const mute = root().querySelector<HTMLButtonElement>(
        ".video-grid__controls [data-call-control='mute']",
      )!;
      mute.focus();
      flipPhone(true);
      expect(document.activeElement).toBe(
        root().querySelector(".video-grid__controls [data-call-control='mute']"),
      );
    });

    it("sends keyboard focus inside an open tile menu to the grid root", () => {
      useDeckDesktop();
      useDeckCallPreview();
      startCall();
      const menu = document.createElement("div");
      menu.className = "video-tile-menu";
      const row = document.createElement("button");
      menu.appendChild(row);
      document.body.appendChild(menu);
      row.focus();
      flipPhone(true);
      expect(document.activeElement).toBe(root());
      menu.remove();
    });

    it("puts keyboard focus on the rebuilt View button when its menu was open", () => {
      useDeckDesktop();
      useDeckCallPreview();
      startCall();
      viewMenuRow(root(), "strip")!.focus();
      expect(viewButton(root()).getAttribute("aria-expanded")).toBe("true");
      flipPhone(true);
      expect(document.activeElement).toBe(viewButton(root()));
      expect(document.querySelector(".context-menu")).toBeNull();
    });

    it("sends keyboard focus on an unnamed bar control to the grid root", () => {
      useDeckDesktop();
      useDeckCallPreview();
      startCall();
      const extra = document.createElement("button");
      root().querySelector(".video-grid__controls")!.appendChild(extra);
      extra.focus();
      flipPhone(true);
      expect(document.activeElement).toBe(root());
    });

    it("puts keyboard focus back on the dock, not on a full-screen tile's bar", async () => {
      const fsApi = installFullscreenApi();
      try {
        useDeckDesktop();
        useDeckCallPreview();
        startCall();
        const share = makeTileConfig({ audioUserId: 2, isScreenshare: true, name: "Otto" });
        grid.addStream(2 + 1_000_000, "Otto (Screen)", fakeStream(), share);
        root().querySelector<HTMLElement>("[data-tile-control='fullscreen']")!.click();
        await Promise.resolve();
        expect(
          root().querySelector(".video-cell .video-fs-calls [data-call-control='mute']"),
        ).not.toBeNull();
        const dockMute = "[data-call-control='mute']";
        root().querySelector<HTMLElement>(`.video-grid__controls ${dockMute}`)!.focus();
        flipPhone(true);
        expect(document.activeElement).toBe(
          root().querySelector(`.video-grid__controls ${dockMute}`),
        );
      } finally {
        fsApi.restore();
      }
    });

    it("sends keyboard focus inside a full-screen tile's open menu to the grid root", () => {
      useDeckDesktop();
      useDeckCallPreview();
      startCall();
      grid.addStream(2, "Otto", fakeStream(), makeTileConfig({ audioUserId: 2 }));
      const menu = document.createElement("div");
      menu.className = "video-tile-menu";
      const row = document.createElement("button");
      menu.appendChild(row);
      root().querySelector(".video-cell")!.appendChild(menu);
      row.focus();
      flipPhone(true);
      expect(document.activeElement).toBe(root());
    });

    it("leaves keyboard focus outside the grid alone", () => {
      useDeckDesktop();
      useDeckCallPreview();
      startCall();
      const outside = document.createElement("button");
      document.body.appendChild(outside);
      outside.focus();
      flipPhone(true);
      expect(document.activeElement).toBe(outside);
      outside.remove();
    });
  });
});
