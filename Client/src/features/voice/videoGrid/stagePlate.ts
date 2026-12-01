/**
 * The Deck stage plate: the stage tile's name line across its foot, with the
 * game its person is playing. Today's quality chip and watcher badge are
 * placed in it by CSS. Drawing writes only what changed.
 */
import type { Disposable } from "@lib/disposable";
import { createElement } from "@lib/dom";
import { select } from "@lib/ui/select";
import { membersStore, type MembersState } from "@stores/members.store";
import { stageEntry, syncDeckTileParts } from "./deckTiles";
import type { CellEntry } from "./gridShared";
import type { GridState } from "./gridState";

const GAME_CLASS = "deck-plate-game";

/** The game the tile's person is playing, or "". */
function gameOf(entry: CellEntry | null, members: MembersState): string {
  const userId = entry?.config?.audioUserId;
  if (userId === undefined) return "";
  return members.members.get(userId)?.activity?.name ?? "";
}

/** Put the game into the stage tile's label, and take it out of every other. */
export function drawPlate(st: GridState, stage = stageEntry(st)): void {
  const game = gameOf(stage, membersStore.getState());
  for (const entry of st.cells.values()) {
    const span = entry.el.querySelector(`.${GAME_CLASS}`);
    if (entry !== stage || game === "") {
      span?.remove();
      continue;
    }
    if (span !== null) {
      if (span.textContent !== game) span.textContent = game;
      continue;
    }
    const label = entry.el.querySelector(".video-label");
    label?.insertBefore(
      createElement("span", { class: GAME_CLASS }, game),
      label.querySelector(".video-quality"),
    );
  }
}

/** Redraw the plate when the stage person's game changes, owned by the
 *  Deck chrome; the plate and tile parts leave when it does. */
export function watchPlate(st: GridState, owner: Disposable): void {
  select(
    [membersStore],
    (m) => gameOf(stageEntry(st), m),
    () => drawPlate(st),
    {
      signal: owner.signal,
    },
  );
  owner.addCleanup(() => {
    drawPlate(st, null);
    syncDeckTileParts(st, null, false);
  });
}
