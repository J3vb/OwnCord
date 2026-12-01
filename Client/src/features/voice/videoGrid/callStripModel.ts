/**
 * What the call view's status strip shows, read from the grid's state: who is
 * sharing, which layout is on, and which tile Stage would put up.
 */
import { callDeckText } from "../../../i18n/callDeck";
import { isPlayingHere, isSelfCamera, type CellEntry } from "./gridShared";
import type { GridState } from "./gridState";

export interface StripState {
  /** The LIVE line's text, or null when nobody shares. */
  readonly live: string | null;
  /** A shown tile has tile focus: the layout reads Stage. */
  readonly stage: boolean;
  /** Stage can be chosen: it is on, or there is a tile to put up. */
  readonly stageAvailable: boolean;
  readonly popped: boolean;
  readonly chat: boolean;
}

/** Who is sharing a screen, offered or watched, in tile order. A share that
 *  ended (its tile says so for a moment) no longer counts. */
export function liveLine(cells: Iterable<CellEntry>): string | null {
  const remote: string[] = [];
  let self = false;
  for (const entry of cells) {
    if (entry.config?.isScreenshare !== true || entry.ending !== undefined) continue;
    if (entry.config.isSelf) self = true;
    else remote.push(entry.name);
  }
  const first = remote[0];
  if (first === undefined) return self ? callDeckText("live.you") : null;
  const others = remote.length - 1 + (self ? 1 : 0);
  if (others === 0) return callDeckText("live.one", { name: first });
  return callDeckText("live.many", { name: first, count: others });
}

const shown = (entry: CellEntry): boolean => !entry.el.hidden;

/** The tile Stage puts up when none has tile focus: the first remote screen
 *  share playing here, else the first remote camera playing here, else your
 *  own camera; null when there is none on show. */
export function stageCandidate(st: GridState): number | null {
  const entries = [...st.cells].filter(([, e]) => shown(e));
  const playing = entries.filter(([, e]) => isPlayingHere(e));
  const pick =
    playing.find(([, e]) => e.config?.isScreenshare === true) ??
    playing[0] ??
    entries.find(([, e]) => isSelfCamera(e.config));
  return pick?.[0] ?? null;
}

/** A shown tile has tile focus. A tile focused before it arrives does not. */
function stageOn(st: GridState): boolean {
  const id = st.focusedTileId;
  if (id === null) return false;
  const entry = st.cells.get(id);
  return entry !== undefined && shown(entry);
}

export function stripState(st: GridState): StripState {
  const stage = stageOn(st);
  return {
    live: liveLine(st.cells.values()),
    stage,
    stageAvailable: stage || stageCandidate(st) !== null,
    popped: st.callPop !== null,
    chat: st.callPop === null && st.callbacks.onExitGrid !== undefined,
  };
}
