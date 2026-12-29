/**
 * Dragging a chat tab along its row. The held tab follows the pointer and the
 * others make room at once: the row is drawn in the order a release would keep
 * (`arrange`), and the held tab is then shifted from its place to the pointer
 * (`settle`). The new order is kept on release (`moveTab`). Escape, a lost
 * release or another server puts the tabs back.
 *
 * The gesture knows the tab by its conversation, never by its element: a
 * message or "typing..." rebuilds tabs while one is held. Its listeners are on
 * the document and end with it.
 */
import { Disposable } from "@lib/disposable";
import { getChannelMutesHost } from "@lib/prefs/channelMutes";
import { isImeCommit } from "@lib/text/ime";
import { suppressNextClick } from "@lib/ui/suppressClick";
import { moveTab, movedTo } from "./openTabs";

/** Pixels the pointer travels before a press becomes a drag. */
const DRAG_THRESHOLD = 5;

export interface TabDragInput {
  /** The tabs' container; each tab carries `data-channel-id`. */
  readonly list: HTMLElement;
  /** From one tab's start to the next. */
  readonly step: number;
  /** Draws the row again. */
  readonly redraw: () => void;
  /** The held tab moved, or is back in its place. */
  readonly onMoved: () => void;
}

export interface TabDrag {
  /** The order to draw the open tabs in, of which the first `visible` are shown. */
  readonly arrange: (ids: readonly number[], visible: number) => readonly number[];
  /** Call after each draw: puts the held tab under the pointer. */
  readonly settle: () => void;
  readonly destroy: () => void;
}

interface Held {
  readonly id: number;
  readonly host: string | null;
  /** From the tab's left edge to the pointer. */
  readonly grab: number;
  pointerX: number;
  /** Its place among the shown tabs. */
  slot: number;
}

export function createTabDrag(input: TabDragInput): TabDrag {
  const { list, step } = input;
  const owner = new Disposable();
  let gesture: Disposable | null = null;
  let held: Held | null = null;
  let ids: readonly number[] = [];
  let shown = 0;

  const tabOf = (id: number): HTMLElement | null =>
    list.querySelector<HTMLElement>(`:scope > [data-channel-id="${id}"]`);

  /** Let go of the held tab; the next draw is in the kept order. */
  function drop(): void {
    const el = held === null ? null : tabOf(held.id);
    held = null;
    if (el === null) return;
    el.classList.remove("dragging");
    el.style.transform = "";
  }

  function putBack(): void {
    drop();
    input.redraw();
    input.onMoved();
  }

  function end(): void {
    gesture?.destroy();
    gesture = null;
    if (held === null) return;
    putBack();
  }

  function arrange(next: readonly number[], visible: number): readonly number[] {
    ids = next;
    shown = Math.min(next.length, visible);
    if (held === null) return ids;
    // Its tab closed, or the row shows another server's tabs.
    if (shown === 0 || !ids.includes(held.id) || held.host !== getChannelMutesHost()) {
      drop();
      return ids;
    }
    held.slot = Math.min(held.slot, shown - 1);
    return movedTo(ids, held.id, ids[held.slot]!);
  }

  function settle(): void {
    if (held === null) return;
    const el = tabOf(held.id);
    if (el === null) return;
    const start = held.pointerX - held.grab - list.getBoundingClientRect().left;
    const left = Math.min(Math.max(start, 0), (shown - 1) * step);
    const slot = Math.round(left / step);
    if (slot !== held.slot) {
      held.slot = slot;
      input.redraw();
      return;
    }
    el.classList.add("dragging");
    el.style.transform = `translateX(${left - slot * step}px)`;
    input.onMoved();
  }

  function release(): void {
    const target = held === null ? undefined : ids[held.slot];
    if (held !== null && target !== undefined && held.host === getChannelMutesHost()) {
      moveTab(held.id, target);
    }
    end();
  }

  function onPointerDown(e: PointerEvent): void {
    if (e.button !== 0 || gesture !== null || !(e.target instanceof Element)) return;
    const tab = e.target.closest<HTMLElement>(".deck-dm-tab");
    if (tab === null || e.target.closest(".deck-dm-tab-close") !== null) return;
    const id = Number(tab.dataset.channelId);
    const grab = e.clientX - tab.getBoundingClientRect().left;
    const host = getChannelMutesHost();
    const scope = new Disposable();
    const { signal } = scope;
    gesture = scope;
    /** The press became a drag, so its release is not a click, also after Escape. */
    let dragged = false;

    document.addEventListener(
      "pointermove",
      (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        // The release never reached the page.
        if (ev.buttons === 0) {
          end();
          return;
        }
        if (!dragged) {
          const far = Math.abs(ev.clientX - e.clientX) + Math.abs(ev.clientY - e.clientY);
          const slot = ids.indexOf(id);
          if (far < DRAG_THRESHOLD || slot < 0) return;
          dragged = true;
          held = { id, host, grab, pointerX: ev.clientX, slot };
        }
        if (held === null) return;
        held.pointerX = ev.clientX;
        settle();
      },
      { signal },
    );
    document.addEventListener(
      "pointerup",
      (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        if (dragged) suppressNextClick();
        release();
      },
      { signal },
    );
    document.addEventListener(
      "pointercancel",
      (ev) => {
        if (ev.pointerId === e.pointerId) end();
      },
      { signal },
    );
    // Before the popup chat's own Escape, which would minimise it.
    document.addEventListener(
      "keydown",
      (ev) => {
        if (ev.key !== "Escape" || held === null || isImeCommit(ev)) return;
        ev.preventDefault();
        ev.stopPropagation();
        putBack();
      },
      { signal, capture: true },
    );
    window.addEventListener("blur", end, { signal });
  }

  list.addEventListener("pointerdown", onPointerDown, { signal: owner.signal });
  // The browser's own drag of a profile picture would end this one.
  list.addEventListener("dragstart", (e) => e.preventDefault(), { signal: owner.signal });
  owner.addCleanup(() => {
    gesture?.destroy();
    gesture = null;
    held = null;
  });

  return { arrange, settle, destroy: () => owner.destroy() };
}
