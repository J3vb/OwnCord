import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as mocks from "../../helpers/videoGridMocks";
import type { GridPerson } from "../../../src/features/voice/videoGrid/VideoGrid";
import {
  fakeStream,
  makeTileConfig,
  useCallGrid,
  viewChecked,
  viewMenuRow,
  stubGridRect,
} from "../../helpers/videoGridHarness";

vi.mock("@lib/ui/toast", () => mocks.uiToastMock());
vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());

describe("call bar People button", () => {
  const call = useCallGrid();
  let gridSize = { width: 1920, height: 1080 };

  const person = (id: number): GridPerson => ({
    userId: id,
    label: `Person ${id}`,
    content: document.createElement("button"),
  });
  const button = (): HTMLButtonElement =>
    call.root().querySelector<HTMLButtonElement>("[data-call-control='people']")!;
  const strip = (): HTMLElement | null =>
    call.root().querySelector<HTMLElement>(".video-people-strip");
  const addCamera = (): void =>
    call.grid().addStream(2, "Otto", fakeStream(), makeTileConfig({ audioUserId: 2 }));
  const settle = (): void => {
    vi.advanceTimersByTime(50);
  };

  beforeEach(() => {
    gridSize = { width: 1920, height: 1080 };
    document.body.appendChild(call.container());
    vi.useFakeTimers();
    stubGridRect(() => gridSize);
    call.startCall();
  });

  afterEach(() => {
    call.grid().destroy?.();
    call.container().remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("hides while nobody without video is seated, and shows once the strip is in use", () => {
    expect(button().hidden).toBe(true);
    addCamera();
    settle();
    expect(button().hidden).toBe(true);

    call.grid().setPeople([person(10)]);
    settle();
    expect(button().hidden).toBe(false);

    call.grid().setPeople([]);
    settle();
    expect(button().hidden).toBe(true);
  });

  it("hides when the grid is too small for the strip", () => {
    call.grid().setPeople([person(10)]);
    addCamera();
    settle();
    expect(button().hidden).toBe(false);

    gridSize = { width: 600, height: 250 };
    call.grid().setPeople([person(10), person(11)]);
    settle();
    expect(strip()).toBeNull();
    expect(button().hidden).toBe(true);
  });

  it("toggles the strip, saves it and agrees with the View menu, keeping focus", () => {
    call.grid().setPeople([person(10)]);
    addCamera();
    settle();
    const btn = button();
    btn.focus();
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(btn.getAttribute("aria-label")).toBe("Hide people");
    expect(btn.getAttribute("aria-controls")).toBe(strip()!.id);

    btn.click();
    settle();
    expect(localStorage.getItem("owncord:settings:callShowStrip")).toBe("false");
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(btn.getAttribute("aria-label")).toBe("Show people");
    expect(btn.title).toBe("Show people");
    expect(strip()!.hidden).toBe(true);
    expect(btn.hidden).toBe(false);
    expect(call.container().ownerDocument.activeElement).toBe(btn);
    expect(viewChecked(call.root(), "strip")).toBe("false");

    btn.click();
    settle();
    expect(localStorage.getItem("owncord:settings:callShowStrip")).toBe("true");
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(strip()!.hidden).toBe(false);
    expect(document.activeElement).toBe(btn);
    expect(viewChecked(call.root(), "strip")).toBe("true");
  });

  it("follows the View menu's toggle", () => {
    call.grid().setPeople([person(10)]);
    addCamera();
    settle();
    viewMenuRow(call.root(), "strip")!.click();
    settle();
    expect(button().getAttribute("aria-expanded")).toBe("false");
    expect(button().title).toBe("Show people");
  });

  it("drops aria-controls when the strip element is gone", () => {
    call.grid().setPeople([person(10)]);
    addCamera();
    settle();
    expect(button().hasAttribute("aria-controls")).toBe(true);
    call.grid().setPeople([]);
    settle();
    expect(button().hasAttribute("aria-controls")).toBe(false);
  });

  it("stays hidden when the View menu hides everyone without video", () => {
    call.grid().setPeople([person(10)]);
    addCamera();
    settle();
    expect(button().hidden).toBe(false);
    viewMenuRow(call.root(), "nonVideo")!.click();
    settle();
    expect(button().hidden).toBe(true);
    viewMenuRow(call.root(), "nonVideo")!.click();
    settle();
    expect(button().hidden).toBe(false);
  });

  it("hands focus to the bar when it hides under the keyboard", () => {
    call.grid().setPeople([person(10)]);
    addCamera();
    settle();
    button().focus();
    expect(document.activeElement).toBe(button());
    call.grid().setPeople([]);
    settle();
    expect(button().hidden).toBe(true);
    expect(document.activeElement?.getAttribute("data-grid-control")).toBe("views");
  });
});
