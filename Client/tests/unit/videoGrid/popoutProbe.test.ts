import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as mocks from "../../helpers/videoGridMocks";
import { useClassic, useDeckDesktop } from "../../helpers/layoutMatrix";
import { useDeckCallPreview } from "../../helpers/deckGate";
import { attachRecorder } from "../../../src/lib/diagnostics/eventSink";
import type { VideoGridComponent } from "../../../src/features/voice/videoGrid/VideoGrid";
import { POPOUT_CLICK_WAIT_MS } from "../../../src/features/voice/videoGrid/popoutProbe";
import {
  fakeStream,
  makeTileConfig,
  phoneMedia,
  stubPopupOpen,
  useVideoGridHarness,
} from "../../helpers/videoGridHarness";

vi.mock("@lib/ui/toast", () => mocks.uiToastMock());
vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());

const CAMERA = 3;
const BOX = { left: 900, top: 8, right: 1000, bottom: 38, width: 100, height: 30, x: 900, y: 8 };

type Logged = { code: string; fields: Record<string, unknown> };

const popButton = (doc: Document = document) =>
  doc.querySelector<HTMLButtonElement>(".video-grid__strip [data-grid-control='popout']")!;

/** The button's box on screen (jsdom lays nothing out). */
function placeButton(btn: HTMLElement): void {
  btn.getBoundingClientRect = () => ({ ...BOX, toJSON: () => BOX }) as DOMRect;
}

function pressAt(target: Element, x = 950, y = 20): void {
  target.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: x, clientY: y }),
  );
}

describe("the call pop-out button's support-bundle events", () => {
  let container: HTMLDivElement;
  let grid: VideoGridComponent;
  let popup: ReturnType<typeof stubPopupOpen>;
  let events: Logged[];
  let detach: () => void;

  useVideoGridHarness((c, g) => {
    container = c;
    grid = g;
  });

  const popoutEvents = () => events.filter((e) => e.code.startsWith("voice.call_popout"));

  beforeEach(() => {
    localStorage.clear();
    document.body.appendChild(container);
    vi.useFakeTimers();
    popup = stubPopupOpen();
    useDeckDesktop();
    phoneMedia(false);
    useDeckCallPreview();
    events = [];
    detach = attachRecorder((code, fields) => events.push({ code, fields: { ...fields } }));
    grid.setCallbacks({
      callControls: { onMuteToggle: vi.fn(), onDeafenToggle: vi.fn(), onLeave: vi.fn() },
      onExitGrid: vi.fn(),
    });
    grid.setExitVisible(true);
    grid.addStream(CAMERA, "kai", fakeStream(), makeTileConfig({ audioUserId: CAMERA }));
  });

  afterEach(() => {
    // Torn down while the recorder still listens: an event after detach would
    // wait in the sink for the next test's recorder.
    grid.destroy?.();
    detach();
    container.remove();
    useClassic();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("records each click on the button and the window opening and closing", () => {
    popButton().click();
    popup.reload();
    popButton(popup.doc).click();

    expect(popoutEvents()).toEqual([
      {
        code: "voice.call_popout_press",
        fields: expect.objectContaining({ result: "clicked", popped: false, in_popout: false }),
      },
      { code: "voice.call_popout", fields: { action: "drawn", restore: false, by_user: false } },
      {
        code: "voice.call_popout",
        fields: { action: "opened", restore: false, by_user: false },
      },
      // The window loaded its page: the call is drawn into it again.
      { code: "voice.call_popout", fields: { action: "drawn", restore: false, by_user: false } },
      {
        code: "voice.call_popout_press",
        fields: expect.objectContaining({
          result: "clicked",
          popped: true,
          window_closed: false,
          in_popout: true,
          target: "video-grid__strip-btn",
        }),
      },
      {
        code: "voice.call_popout",
        fields: { action: "closed", restore: true, by_user: false },
      },
    ]);
  });

  it("names what took a press that fell on the button's box", () => {
    popButton().click();
    popup.reload();
    events = [];
    placeButton(popButton(popup.doc));
    const cover = popup.doc.querySelector<HTMLElement>(".video-cell")!;

    pressAt(cover);
    // A press elsewhere in the window is not the button's.
    pressAt(cover, 10, 300);

    expect(popoutEvents()).toEqual([
      {
        code: "voice.call_popout_press",
        fields: expect.objectContaining({ result: "covered", popped: true, target: "video-cell" }),
      },
    ]);
  });

  it("records a press on the button that no click follows", () => {
    placeButton(popButton());
    pressAt(popButton());
    vi.advanceTimersByTime(POPOUT_CLICK_WAIT_MS - 1);
    expect(popoutEvents()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(popoutEvents()).toEqual([
      {
        code: "voice.call_popout_press",
        fields: expect.objectContaining({ result: "no_click", popped: false, in_popout: false }),
      },
    ]);

    // A press the click follows is only the click.
    events = [];
    pressAt(popButton());
    popButton().click();
    vi.advanceTimersByTime(POPOUT_CLICK_WAIT_MS);
    expect(popoutEvents().map((e) => [e.code, e.fields["result"] ?? e.fields["action"]])).toEqual([
      ["voice.call_popout_press", "clicked"],
      ["voice.call_popout", "drawn"],
      ["voice.call_popout", "opened"],
    ]);
  });

  it("counts a click on a button a redraw replaced after the press", () => {
    placeButton(popButton());
    const pressed = popButton();
    pressAt(pressed);
    const twin = pressed.cloneNode(true) as HTMLButtonElement;
    pressed.replaceWith(twin);
    twin.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    vi.advanceTimersByTime(POPOUT_CLICK_WAIT_MS);
    expect(popoutEvents().map((e) => e.fields["result"])).toEqual(["clicked"]);
  });

  it("drops a press left waiting when the window loads its page again", () => {
    popButton().click();
    events = [];
    placeButton(popButton(popup.doc));
    pressAt(popButton(popup.doc));
    popup.reload();
    vi.advanceTimersByTime(POPOUT_CLICK_WAIT_MS);
    expect(popoutEvents().map((e) => e.fields["action"] ?? e.fields["result"])).toEqual(["drawn"]);
  });

  it("never blocks the press or the click it records", () => {
    placeButton(popButton());
    const down = new MouseEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: 950,
      clientY: 20,
    });
    popButton().dispatchEvent(down);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    popButton().dispatchEvent(click);
    expect([down.defaultPrevented, click.defaultPrevented]).toEqual([false, false]);
    // The click still did its job.
    expect(popup.doc.querySelector("[data-testid='video-grid']")).not.toBeNull();
  });

  it("records the user closing the window", () => {
    popButton().click();
    events = [];
    popup.win.closed = true;
    vi.advanceTimersByTime(300);
    expect(popoutEvents()).toEqual([
      { code: "voice.call_popout", fields: { action: "closed", restore: true, by_user: true } },
    ]);
  });
});
