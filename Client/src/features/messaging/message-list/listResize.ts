/**
 * The message list's resize handling: a ResizeObserver over the content and
 * the scroller that re-measures rendered rows and holds the reader's reading
 * position (or the bottom) while rows change height.
 */
import { readMetrics } from "./listShared";
import type { ListState, ListApi } from "./listState";
import type { ListDom } from "./listDom";
import {
  anchorShift,
  appliedDensity,
  needsReseed,
  readerPlace,
  syncLogFit,
  takeEstimateBasis,
} from "./listDensity";

export function observeListResize(st: ListState, api: ListApi, dom: ListDom): void {
  const { root, content } = dom;

  // Watch for height changes in rendered items (images loading, embeds expanding).
  // A plain re-measure runs inside the observer callback, which comes after
  // layout and before paint: deferring it to the next frame painted one frame
  // with the rows below a grown image or card shifted, then snapped them back.
  // A pass that may build rows (a resized viewport, a jump settling, the NEW
  // divider still to place) resizes the observed content itself, so it waits
  // for the next frame instead of looping the observer. A new look is held
  // in the callback, before the browser reports the scroll position it
  // clamped, and only its refill waits.
  const firstRowStartingInView = (scrollTop: number, clientHeight: number): number => {
    const idx = api.offsetToIndex(scrollTop);
    const startsAbove = api.offsetBefore(idx) < scrollTop;
    const nextInView =
      idx + 1 < st.renderedEnd && api.offsetBefore(idx + 1) < scrollTop + clientHeight;
    return startsAbove && nextInView ? idx + 1 : idx;
  };
  const resizePass = (): void => {
    if (st.root === null || st.contentContainer === null) return;
    syncLogFit(st);
    // The text estimates wrap at the list's width and follow the look it is
    // drawn in: when either changes, the rows are estimated again (below).
    // A list mounted hidden learns its width here, even at the default one,
    // so the rows an earlier visit measured seed it.
    const width = st.root.clientWidth;
    const density = appliedDensity(st.root);
    const reseed = needsReseed(st, width, density);

    // A viewport that grew (pane enlarged, window maximized) needs more
    // rows than the window holds, with no scroll event to say so.
    const viewportHeight = st.root.clientHeight;
    if (viewportHeight !== st.lastViewportHeight) api.renderWindow();

    const jumpIdx = api.activeJumpIndex();
    if (jumpIdx !== -1) {
      if (reseed !== "none") {
        takeEstimateBasis(st, width, density);
        api.reseedUnmeasured();
      }
      api.measureRendered();
      api.updateSpacers();
      api.centreOnIndex(jumpIdx);
      return;
    }

    // Where the reader was before the content changed size (readerPlace).
    const live = readMetrics(st.root);
    const { clientHeight } = live;
    const nearBottom = api.isNearBottom(undefined, live);
    const { scrollTop, atBottom } = readerPlace(st, reseed, {
      scrollTop: live.scrollTop,
      nearBottom,
    });

    // Capture anchor: the first item that starts in view, and its offset
    // from the viewport top. Not the item straddling the top edge: growth
    // inside it (an image box settling below its header) would then move
    // every row the reader is looking at.
    const anchorIdx = firstRowStartingInView(scrollTop, clientHeight);
    const anchorOffset =
      scrollTop -
      api.offsetBefore(anchorIdx) +
      anchorShift(st, density, st.virtualItems, anchorIdx);

    // The anchor above was read against the old estimates; the restore
    // below reads the new ones, so the reading position holds.
    if (reseed !== "none") {
      takeEstimateBasis(st, width, density);
      api.reseedUnmeasured();
    }

    // Re-measure rendered elements
    api.measureRendered();

    // Update spacer heights with new measurements
    api.updateSpacers();

    // Restore scroll position using anchor
    if (atBottom) {
      // A list mounted while hidden still owes the reader its NEW divider
      // or the spot they left.
      if (!api.openAtDividerIfReady() && !api.restoreReadingPositionIfReady()) {
        api.scrollToBottom();
      }
    } else {
      api.setScrollTop(api.offsetBefore(anchorIdx) + anchorOffset);
    }
    st.bottomGapBeforeResize = api.bottomGap();
    api.keepEditorCaretInView();
    // Rows that shrank to a new look can leave the window short of the
    // viewport, with no scroll to fill it.
    if (reseed === "density") refillNextFrame();
  };
  // A refill builds rows, which inside the observer callback would loop it:
  // it runs on the next frame, after a pass that takes the place of any
  // pass already waiting for that frame.
  const refillNextFrame = (): void => {
    if (st.resizeRafId !== 0) cancelAnimationFrame(st.resizeRafId);
    st.resizeRafId = requestAnimationFrame(() => {
      st.resizeRafId = 0;
      if (st.root === null || st.root.clientHeight === 0) return;
      resizePass();
      api.renderWindow();
    });
  };
  st.resizeObserver = new ResizeObserver(() => {
    if (st.root === null || st.contentContainer === null) return;
    // Hidden (the call grid has the chat column, display: none): nothing is
    // laid out, so there is nothing to measure, and the position from before
    // it was hidden is what showing it again restores.
    if (st.root.clientHeight === 0) return;
    const buildsRows =
      st.root.clientHeight !== st.lastViewportHeight ||
      api.activeJumpIndex() !== -1 ||
      st.openAtDividerPending ||
      st.restorePosition !== null;
    if (!buildsRows) {
      if (st.resizeRafId === 0) resizePass();
      return;
    }
    if (st.resizeRafId !== 0) return;
    st.resizeRafId = requestAnimationFrame(() => {
      st.resizeRafId = 0;
      if (st.root !== null && st.root.clientHeight > 0) resizePass();
    });
  });
  st.resizeObserver.observe(content);
  st.resizeObserver.observe(root);
}
