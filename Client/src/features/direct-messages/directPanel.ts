/**
 * The Command Deck's Direct panel: every DM in one list, opened from the
 * Direct button at the end of the status bar while the server tree has no
 * Direct folder. A header with "+", the People and Message requests rows, a
 * search box and every conversation with its last line and time.
 *
 * The dock builds it on open and destroys it on close, so its subscriptions
 * live only while it is on screen. It reuses the preview section's rows,
 * leave prompt and redraw triggers.
 */
import { Disposable } from "@lib/disposable";
import { appendChildren, createElement } from "@lib/dom";
import { reconcileModels } from "@lib/net/reconcile";
import { enableRovingNavigation, setRovingTabindex } from "@lib/ui/a11y";
import { onPrefChange } from "@lib/prefs/preferences";
import { atEachMidnight } from "../messaging/formatting";
import { channelsStore } from "@stores/channels.store";
import { dmStore, type DmChannel } from "@stores/dm.store";
import { requestsText } from "../../i18n/requests";
import { shellText } from "../../i18n/shell";
import { buildDmEntries } from "./dmEntries";
import type { DmFolderOptions } from "./dmFolder";
import { dmMatchesQuery, dmSearchText } from "./dmSearch";
import { pinnedDms } from "./SidebarDmHelpers";
import {
  buildDmPreviewRow,
  createLeavePrompt,
  createRowOwners,
  dmPreviewRowModel,
  type DmPreviewRowModel,
  watchDmListInputs,
} from "./sidebarDmRow";
import { openTabIds, subscribeOpenTabs } from "./dmTabs/openTabs";

const ROW = "[data-testid='dm-entry']";

export interface DirectPanel {
  readonly element: HTMLElement;
  /** Focus the search box, where a keyboard open lands. */
  readonly focusFirst: () => void;
  readonly destroy: () => void;
}

type PanelRowModel = DmPreviewRowModel & { readonly openTab: boolean };

/** A row whose conversation has a chat tab carries a marker, so a tab that did not fit is still found here. */
function markOpenTab(row: HTMLElement, model: PanelRowModel): HTMLElement {
  if (!model.openTab) return row;
  row.classList.add("has-tab");
  row.setAttribute("aria-description", requestsText("dm.tabOpen"));
  return row;
}

/** `markTabs`: the chat tabs are on screen, so the rows with a tab are marked. */
export function createDirectPanel(opts: DmFolderOptions, markTabs = false): DirectPanel {
  const owner = new Disposable();
  const unsubs: Array<() => void> = [];
  const leave = createLeavePrompt(owner.signal);
  const rowContext = {
    onSelectDm: opts.onSelectDm,
    menu: opts.menu,
    confirmLeave: leave.confirmLeave,
  };
  const rows = createRowOwners<PanelRowModel>((model, signal) =>
    markOpenTab(buildDmPreviewRow(model, signal, rowContext), model),
  );

  const panel = createElement("div", {
    class: "deck-direct-panel",
    role: "dialog",
    "aria-labelledby": "deck-direct-panel-title",
    "data-testid": "deck-direct-panel",
  });
  const head = createElement("div", { class: "deck-direct-panel-head" });
  const title = createElement(
    "span",
    { class: "deck-direct-panel-title", id: "deck-direct-panel-title" },
    shellText("dm.folder"),
  );
  const add = createElement(
    "button",
    {
      type: "button",
      class: "category-add-btn",
      title: shellText("dm.new"),
      "aria-label": shellText("dm.new"),
      "data-testid": "dm-folder-new",
    },
    "+",
  );
  add.addEventListener("click", () => opts.onNewDm(), { signal: owner.signal });
  appendChildren(head, title, add);

  const entries = buildDmEntries(opts, unsubs);
  const filter = createElement("input", {
    class: "dm-search",
    type: "search",
    placeholder: requestsText("dm.find"),
    "aria-label": requestsText("dm.find"),
    "data-testid": "dm-folder-search",
  });
  const list = createElement("div", {
    class: "deck-direct-panel-list",
    role: "group",
    "aria-label": requestsText("dm.heading"),
  });
  const empty = createElement(
    "p",
    { class: "deck-direct-panel-empty", hidden: "" },
    requestsText("dm.empty"),
  );
  appendChildren(panel, head, ...entries, filter, list, empty);

  function render(): void {
    const channels = pinnedDms(dmStore.getState().channels);
    const shown = channels.filter((dm) => dmMatchesQuery(dmSearchText(dm), filter.value));
    const tabbed = markTabs ? openTabIds() : [];
    reconcileModels<DmChannel, PanelRowModel>(list, shown, {
      key: (dm) => String(dm.channelId),
      model: (dm) => ({ ...dmPreviewRowModel(dm), openTab: tabbed.includes(dm.channelId) }),
      create: rows.create,
      dispose: rows.dispose,
    });
    const activeId = String(channelsStore.getState().activeChannelId ?? "");
    for (const row of list.querySelectorAll<HTMLElement>(ROW)) {
      row.classList.toggle("active", row.dataset.channelId === activeId);
    }
    empty.hidden = channels.length > 0;
    leave.closeIfGone(channels);
    setRovingTabindex(list, ROW);
  }

  render();
  filter.addEventListener("input", render, { signal: owner.signal });
  enableRovingNavigation(list, ROW, owner.signal, "vertical");
  atEachMidnight(owner.signal, render);
  onPrefChange(["timeFormat", "dateFormat"], render, owner.signal);
  watchDmListInputs(owner.signal, unsubs, render);
  owner.onStoreChange(channelsStore, (s) => s.activeChannelId, render);
  if (markTabs) unsubs.push(subscribeOpenTabs(render));

  return {
    element: panel,
    focusFirst: () => filter.focus(),
    destroy: () => {
      owner.destroy();
      rows.destroyAll();
      for (const unsub of unsubs) unsub();
      panel.remove();
    },
  };
}
