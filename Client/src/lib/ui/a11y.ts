/**
 * Shared dialog accessibility helpers.
 *
 * Generalizes the pattern UserProfilePopup pioneered — dialog semantics, a
 * Tab-cycling focus trap, and focus save/restore — so every modal applies the
 * same behavior instead of re-implementing (or forgetting) it. All listeners
 * register against the caller's AbortSignal, matching the component teardown
 * idiom used across the codebase.
 */

/** The elements a dialog's Tab cycle visits. */
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Elements hidden by an inline `style.display = "none"` or by a stylesheet
 * rule (the codebase's standard show/hide idioms — e.g. a group-name field
 * revealed only once a second member is picked) still match FOCUSABLE_SELECTOR: the selector is
 * structural, not a visibility check. A browser silently refuses to move
 * focus onto a display:none element, so treating one as the dialog's "first"
 * or "last" focusable leaves .focus() a no-op and the Tab trap comparing
 * against an edge focus never actually reached — Tab then falls through to
 * the browser's native order and can walk out of the dialog entirely.
 *
 * A `disabled` control has the identical failure mode: it can never be
 * `document.activeElement` (disabling a focused control blurs it to
 * `document.body`, outside the container the trap listens on), so it is
 * excluded at the selector level above rather than here.
 */
function isFocusable(el: HTMLElement, container: HTMLElement): boolean {
  // Stylesheet rules count too (a control hidden at some widths only), and
  // display:none on an ancestor hides the whole subtree, so walk up to the
  // container. visibility is inherited, so the element's own value covers it.
  for (let node: HTMLElement | null = el; node !== null; node = node.parentElement) {
    if (getComputedStyle(node).display === "none") return false;
    if (node === container) break;
  }
  const visibility = getComputedStyle(el).visibility;
  return visibility !== "hidden" && visibility !== "collapse";
}

/** The first visible focusable in `candidates`, scanning in the order given. */
function firstVisible(candidates: readonly HTMLElement[], container: HTMLElement) {
  return candidates.find((el) => isFocusable(el, container));
}

/** The first and last focusable controls, checking only as many as needed. */
function focusableEdges(container: HTMLElement): { first: HTMLElement; last: HTMLElement } | null {
  const all = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  const first = firstVisible(all, container);
  if (first === undefined) return null;
  const last = firstVisible(all.toReversed(), container) ?? first;
  return { first, last };
}

export interface DialogSemanticsOptions {
  /** Accessible name for the dialog (aria-label). */
  readonly label?: string;
  /** Id of the element naming the dialog (aria-labelledby); wins over label. */
  readonly labelledBy?: string;
}

/**
 * Stamp WAI-ARIA dialog semantics on a modal container: role="dialog",
 * aria-modal="true", and tabindex="-1" so the container itself can take
 * initial focus when it holds no focusable control.
 */
export function applyDialogSemantics(el: HTMLElement, opts: DialogSemanticsOptions = {}): void {
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("tabindex", "-1");
  if (opts.labelledBy !== undefined) {
    el.setAttribute("aria-labelledby", opts.labelledBy);
  } else if (opts.label !== undefined) {
    el.setAttribute("aria-label", opts.label);
  }
}

/**
 * Trap Tab/Shift+Tab inside `container` for as long as `signal` lives:
 * tabbing past the last focusable wraps to the first and vice versa. The
 * focusable set is queried per keystroke, so contents may change freely.
 */
export function trapFocus(container: HTMLElement, signal: AbortSignal): void {
  container.addEventListener(
    "keydown",
    (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const edges = focusableEdges(container);
      if (edges === null) {
        // Nothing tabbable inside — keep focus on the container itself.
        e.preventDefault();
        return;
      }
      const { first, last } = edges;
      // Focus outside the set (e.g. on the container) also wraps to an edge.
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === container)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || active === container)) {
        e.preventDefault();
        first.focus();
      }
    },
    { signal },
  );
}

/**
 * Make exactly one cell in `container` tabbable and the rest focusable only
 * programmatically. Call after every render that replaces the cell set —
 * search results swap the cells out from under the tabindex, and a grid with
 * zero (or many) Tab stops breaks the "Tab enters the grid once" contract.
 *
 * The Tab stop survives a re-render: it stays on the focused cell, else the
 * cell that already held it, else the current one (`.active` or
 * `aria-current="page"`), and only then falls back to the first cell.
 */
export function setRovingTabindex(container: HTMLElement, cellSelector: string): void {
  const cells = Array.from(container.querySelectorAll<HTMLElement>(cellSelector));
  const stop =
    cells.find((c) => c === document.activeElement) ??
    cells.find((c) => c.getAttribute("tabindex") === "0") ??
    cells.find((c) => c.matches(".active, [aria-current='page']")) ??
    cells[0];
  for (const cell of cells) cell.setAttribute("tabindex", cell === stop ? "0" : "-1");
}

type RovingOrientation = "horizontal" | "vertical" | "grid";

/** The cell index a key moves to in a grid, or null for a key that does not move. */
function gridTarget(
  key: string,
  from: number,
  cells: readonly HTMLElement[],
  origin: HTMLElement,
  gridColumns: number,
): number | null {
  // A whole-row step within the origin's own grid. Past its edge, stay
  // put: the next grid restarts at column 0, so a flat-list step would
  // land on the wrong column.
  const rowStep = (to: number): number =>
    cells[to]?.parentElement !== origin.parentElement ? from : to;
  if (key === "ArrowRight") return Math.min(from + 1, cells.length - 1);
  if (key === "ArrowLeft") return Math.max(from - 1, 0);
  if (key === "ArrowDown") return rowStep(from + gridColumns);
  if (key === "ArrowUp") return rowStep(from - gridColumns);
  if (key === "Home") return 0;
  if (key === "End") return cells.length - 1;
  return null;
}

/** The cell index a key moves to in a flat list, or null for a key that does not move. */
function flatTarget(
  key: string,
  from: number,
  count: number,
  orientation: RovingOrientation,
): number | null {
  const nextKey = orientation === "vertical" ? "ArrowDown" : "ArrowRight";
  const prevKey = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";
  if (key === nextKey) return Math.min(from + 1, count - 1);
  if (key === prevKey) return Math.max(from - 1, 0);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** Move the single Tab stop along with focus so tabbing away and back
 *  returns to the last visited cell, not the first. Clear every cell, not
 *  just the origin: a mouse click can focus a cell that isn't the stop. */
function focusCell(cells: readonly HTMLElement[], to: number): void {
  for (const cell of cells) cell.setAttribute("tabindex", "-1");
  const target = cells[to]!;
  target.setAttribute("tabindex", "0");
  target.focus();
}

/**
 * Roving-tabindex keyboard support for a flat list of option cells:
 * ArrowLeft/ArrowRight step, Home/End jump to the edges, and Enter/Space
 * activate the focused cell through its own click handler so keyboard and
 * mouse take the identical code path.
 *
 * The listener lives on the container (which survives re-renders) and the
 * cell set is queried per keystroke, so callers may rebuild cells freely as
 * long as they re-run setRovingTabindex afterwards.
 *
 * `orientation` picks the stepping axis: the horizontal default (the picker
 * grids) keeps ArrowLeft/Right; `"vertical"` is for a stacked navigation list
 * (the shell sidebars) and uses ArrowUp/ArrowDown instead. `"grid"`
 * treats each cell's parent element as rows of `gridColumns` (the emoji
 * picker's eight-column category grids): Up/Down step a whole row within that
 * parent and stay put at its top/bottom edge, while Left/Right still step by
 * one across the whole list and clamp at the ends. Home/End and Enter/Space are
 * the same in every mode.
 */
export function enableRovingNavigation(
  container: HTMLElement,
  cellSelector: string,
  signal: AbortSignal,
  orientation: RovingOrientation = "horizontal",
  gridColumns = 8,
): void {
  container.addEventListener(
    "keydown",
    (e: KeyboardEvent) => {
      // Only keystrokes originating on a cell itself rove; the search input
      // above the grid and a control nested inside a cell keep their native
      // key behavior.
      const origin =
        e.target instanceof HTMLElement && e.target.matches(cellSelector) ? e.target : null;
      if (origin === null) return;
      const cells = Array.from(container.querySelectorAll<HTMLElement>(cellSelector));
      const from = cells.indexOf(origin);
      if (from === -1) return;

      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        origin.click();
        return;
      }
      // A modified arrow is an app shortcut (Alt+↑/↓ steps channels), not a
      // move within this list.
      if (e.altKey || e.ctrlKey || e.metaKey) return;

      const to =
        orientation === "grid"
          ? gridTarget(e.key, from, cells, origin, gridColumns)
          : flatTarget(e.key, from, cells.length, orientation);
      if (to === null) return;

      e.preventDefault();
      focusCell(cells, to);
    },
    { signal },
  );
}

/**
 * Move initial focus into a just-opened dialog (its first focusable control,
 * else the container itself) and return a restorer that puts focus back on
 * whatever held it before — call the restorer on close. Capturing happens NOW,
 * so call this before anything inside the dialog grabs focus.
 *
 * `fallback` names a safe target for when the opener is gone by close time (a
 * re-render replaced it, or the dialog deleted the row that opened it) or can
 * no longer take focus (it sits in an `inert` subtree, such as the collapsed
 * narrow-width sidebar); without one, focus would drop to <body> and a screen
 * reader to the top of the document.
 */
export function focusDialog(
  container: HTMLElement,
  fallback?: () => HTMLElement | null,
): () => void {
  const previous = document.activeElement;
  const firstFocusable = focusableEdges(container)?.first;
  (firstFocusable ?? container).focus();
  return () => {
    if (
      previous instanceof HTMLElement &&
      previous.isConnected &&
      previous.closest("[inert]") === null
    ) {
      previous.focus();
      if (document.activeElement === previous) return;
    }
    const target = fallback?.();
    if (target?.isConnected === true) target.focus();
  };
}
