/**
 * The phone's reminder of an update the user put off with Later: the update
 * card is gone, so the page root carries `.update-later` (responsive.css draws
 * a dot on the menu buttons from it) and the drawer gets an "Update to X" row
 * at its top that opens Settings > About, whose update card installs it.
 * Both show only on the phone layout; a desktop's banner needs neither.
 */

import { createElement, setText } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { connectText } from "../../i18n/connect";
import { subscribeDismissedUpdate } from "./availableUpdate";

export interface UpdateLaterCueOptions {
  /** The page root, which carries `.update-later` while an offer is put off. */
  readonly root: HTMLElement;
  /** The drawer row goes right after this (the sidebar's header); none without it. */
  readonly drawerTop: HTMLElement | null;
  /** Opens Settings > About. */
  readonly openAbout: () => void;
}

/** Starts the reminder; returns its teardown. */
export function startUpdateLaterCue(opts: UpdateLaterCueOptions): () => void {
  const { root, drawerTop, openAbout } = opts;
  const label = createElement("span", { class: "update-drawer-row-text" });
  const row = createElement("button", {
    type: "button",
    class: "update-drawer-row",
    "data-testid": "update-drawer-row",
  });
  row.hidden = true;
  row.append(createIcon("download", 18), label);
  const onClick = (): void => openAbout();
  row.addEventListener("click", onClick);
  drawerTop?.after(row);

  const unsubscribe = subscribeDismissedUpdate((update) => {
    root.classList.toggle("update-later", update !== null);
    row.hidden = update === null;
    if (update !== null)
      setText(label, connectText("update.drawerRow", { version: update.version }));
  });

  return () => {
    unsubscribe();
    row.removeEventListener("click", onClick);
    row.remove();
    root.classList.remove("update-later");
  };
}
