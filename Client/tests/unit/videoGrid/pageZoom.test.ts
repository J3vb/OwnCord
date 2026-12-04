import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as mocks from "../../helpers/videoGridMocks";
import { notePageZoom } from "../../../src/lib/ui/pageZoomRatio";
import {
  createVideoGrid,
  type VideoGridComponent,
} from "../../../src/features/voice/videoGrid/VideoGrid";
import {
  fakeStream,
  makeTileConfig,
  stubTileSizes,
  useVideoGridHarness,
  type TileSizes,
} from "../../helpers/videoGridHarness";

vi.mock("@lib/ui/toast", () => mocks.uiToastMock());
vi.mock("../../../src/features/voice/livekitSession", () => mocks.voiceLivekitSessionMock());

const WEBKIT_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const CHROMIUM_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";

function useEngine(ua: string): void {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
}

describe("VideoGrid tile sizes under the app zoom", () => {
  let container: HTMLDivElement;
  let grid: VideoGridComponent;
  let resize: TileSizes["resize"];
  const setStreamView = vi.fn();

  const harness = useVideoGridHarness((c, g) => {
    container = c;
    grid = g;
  });

  beforeEach(() => {
    grid.destroy?.();
    vi.useFakeTimers();
    ({ resize } = stubTileSizes());
    setStreamView.mockClear();
    grid = harness.adopt(createVideoGrid());
    grid.mount(container);
    grid.setCallbacks({ setStreamView });
    grid.addStream(2, "Otto", fakeStream(), makeTileConfig({ audioUserId: 2 }));
    grid.addStream(3, "Ada", fakeStream(), makeTileConfig({ audioUserId: 3 }));
  });

  afterEach(() => {
    useEngine(WEBKIT_UA);
    notePageZoom(1);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("counts the zoom that WebKit's devicePixelRatio leaves out", () => {
    useEngine(WEBKIT_UA);
    notePageZoom(1.5);
    resize({ 2: [466, 262], 3: [466, 262] });
    expect(setStreamView).toHaveBeenLastCalledWith(3, {
      enabled: true,
      size: { width: 699, height: 393 },
    });
  });

  it("does not count it twice where Chromium's devicePixelRatio already does", () => {
    useEngine(CHROMIUM_UA);
    notePageZoom(1.5);
    resize({ 2: [466, 262], 3: [466, 262] });
    expect(setStreamView).toHaveBeenLastCalledWith(3, {
      enabled: true,
      size: { width: 466, height: 262 },
    });
  });

  it("sends the sizes again when the zoom changes and the CSS sizes do not", () => {
    useEngine(WEBKIT_UA);
    resize({ 2: [466, 262], 3: [466, 262] });
    expect(setStreamView).toHaveBeenLastCalledWith(3, {
      enabled: true,
      size: { width: 466, height: 262 },
    });

    notePageZoom(2);
    vi.advanceTimersByTime(150);

    for (const id of [2, 3]) {
      expect(setStreamView).toHaveBeenCalledWith(id, {
        enabled: true,
        size: { width: 932, height: 524 },
      });
    }
  });
});
