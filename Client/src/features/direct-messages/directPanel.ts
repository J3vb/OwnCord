/**
 * The Command Deck's Direct panel: every DM in one list, opened from the
 * Direct button at the end of the status bar while the server tree has no
 * Direct folder. A header with "+", three tabs and the shown tab's body:
 * Chats (a search box and every conversation with its picture, last line and
 * time), People (directPeople.ts) and Requests (the message requests inbox,
 * directRequests.ts). The last tab chosen is kept while the app runs.
 *
 * The dock builds it on open and destroys it on close, so its subscriptions
 * live only while it is on screen. It reuses the preview section's rows,
 * leave prompt and redraw triggers.
 */
import { Disposable } from "@lib/disposable";
import { appendChildren, createElement, setText } from "@lib/dom";
import { reconcileModels } from "@lib/net/reconcile";
import { enableRovingNavigation, setRovingTabindex } from "@lib/ui/a11y";
import { onPrefChange } from "@lib/prefs/preferences";
import { atEachMidnight } from "../messaging/formatting";
import { channelsStore } from "@stores/channels.store";
import { dmStore, type DmChannel } from "@stores/dm.store";
import { requestsText } from "../../i18n/requests";
import { shellText } from "../../i18n/shell";
import type { DmFolderOptions } from "./dmFolder";
import { dmMatchesQuery, dmSearchText } from "./dmSearch";
import { pinnedDms } from "./SidebarDmHelpers";
import { dmAvatarFields, type DmAvatarFields } from "./dmRowPicture";
import { createDirectPeople } from "./directPeople";
import { createDirectRequests } from "./directRequests";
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

export type DirectTab = "chats" | "people" | "requests";

/** The tab last chosen, kept while the app runs (no storage). */
let lastTab: DirectTab = "chats";

export interface DirectPanelOptions {
  /** The chat tabs are on screen, so the rows with a tab are marked. */
  readonly markTabs?: boolean;
  /** What a request decision's server call runs on; outlives the panel. Defaults to the panel's own. */
  readonly lifetime?: AbortSignal;
  /** A request was accepted: the host closes the panel. */
  readonly onAccepted?: () => void;
  /** The tab to show; defaults to the last one chosen. */
  readonly tab?: DirectTab;
}

export interface DirectPanel {
  readonly element: HTMLElement;
  /** Show a tab (the last chosen is remembered). A tab the server lacks is ignored. */
  readonly show: (tab: DirectTab) => void;
  readonly tab: () => DirectTab;
  /** Focus the shown tab's search box, where a keyboard open lands. */
  readonly focusFirst: () => void;
  readonly destroy: () => void;
}

type PanelRowModel = DmPreviewRowModel & DmAvatarFields & { readonly openTab: boolean };

const TAB_LABEL = {
  chats: "dm.tabChats",
  people: "dm.tabPeople",
  requests: "dm.tabRequests",
} as const satisfies Record<DirectTab, string>;

interface TabBar {
  readonly element: HTMLElement;
  readonly mark: (tab: DirectTab) => void;
  readonly setPending: (count: number) => void;
}

/** The segmented control: one Tab stop, arrows move between the tabs and select them. */
function buildTabBar(
  tabs: readonly DirectTab[],
  signal: AbortSignal,
  onPick: (tab: DirectTab) => void,
): TabBar {
  const element = createElement("div", {
    class: "deck-direct-tabs",
    role: "tablist",
    "aria-label": requestsText("dm.panelTabs"),
  });
  const buttons = new Map<DirectTab, HTMLButtonElement>();
  let badge: HTMLElement | null = null;
  for (const tab of tabs) {
    const button = createElement(
      "button",
      {
        type: "button",
        class: "deck-direct-tab",
        role: "tab",
        id: `deck-direct-tab-${tab}`,
        "aria-controls": `deck-direct-pane-${tab}`,
        "data-testid": `deck-direct-tab-${tab}`,
      },
      requestsText(TAB_LABEL[tab]),
    );
    if (tab === "requests") {
      badge = createElement("span", {
        class: "deck-direct-tab-badge",
        "aria-hidden": "true",
        "data-testid": "deck-direct-tab-requests-badge",
        hidden: "",
      });
      button.appendChild(badge);
    }
    button.addEventListener("click", () => onPick(tab), { signal });
    // Arrow keys move the focus; the focused tab is the shown one.
    button.addEventListener("focus", () => onPick(tab), { signal });
    buttons.set(tab, button);
    element.appendChild(button);
  }
  enableRovingNavigation(element, "[role=tab]", signal, "horizontal");
  return {
    element,
    mark: (tab) => {
      for (const [id, button] of buttons) {
        button.setAttribute("aria-selected", String(id === tab));
        button.setAttribute("tabindex", id === tab ? "0" : "-1");
      }
    },
    setPending: (count) => {
      if (badge === null) return;
      badge.hidden = count === 0;
      setText(badge, count === 0 ? "" : String(count));
      const label =
        count === 0
          ? requestsText("dm.tabRequests")
          : requestsText("dm.tabRequestsWaiting", { count });
      buttons.get("requests")?.setAttribute("aria-label", label);
    },
  };
}

/** A row whose conversation has a chat tab carries a marker, so a tab that did not fit is still found here. */
function markOpenTab(row: HTMLElement, model: PanelRowModel): HTMLElement {
  if (!model.openTab) return row;
  row.classList.add("has-tab");
  row.setAttribute("aria-description", requestsText("dm.tabOpen"));
  return row;
}

export function createDirectPanel(
  opts: DmFolderOptions,
  options: DirectPanelOptions = {},
): DirectPanel {
  const markTabs = options.markTabs === true;
  const owner = new Disposable();
  const unsubs: Array<() => void> = [];
  const leave = createLeavePrompt(owner.signal);
  const rowContext = {
    onSelectDm: opts.onSelectDm,
    menu: opts.menu,
    confirmLeave: leave.confirmLeave,
  };
  const rows = createRowOwners<PanelRowModel>((model, signal) =>
    markOpenTab(buildDmPreviewRow(model, signal, rowContext, null, model), model),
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

  const pending = opts.destinations?.requests?.pending;
  const available: DirectTab[] = ["chats"];
  if (opts.destinations?.people !== undefined) available.push("people");
  if (pending !== undefined) available.push("requests");
  const tabBar = buildTabBar(available, owner.signal, (tab) => show(tab));
  const filter = createElement("input", {
    class: "dm-search",
    type: "search",
    placeholder: requestsText("dm.find"),
    "aria-label": requestsText("dm.find"),
    "data-testid": "dm-folder-search",
  });
  const chats = createElement("div", {
    class: "deck-direct-pane",
    role: "tabpanel",
    id: "deck-direct-pane-chats",
    "aria-labelledby": "deck-direct-tab-chats",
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
  appendChildren(chats, filter, list, empty);
  const people = createDirectPeople({
    signal: owner.signal,
    messageUser: opts.messageUser,
    openFullList:
      opts.onOpenView === undefined ? undefined : () => opts.onOpenView?.("people", panel),
  });
  const requests = createDirectRequests({
    signal: owner.signal,
    decisionSignal: options.lifetime ?? owner.signal,
    onAccepted: () => options.onAccepted?.(),
  });
  const panes: Record<DirectTab, HTMLElement> = {
    chats,
    people: people.element,
    requests: requests.element,
  };
  for (const tab of ["people", "requests"] as const) {
    const pane = panes[tab];
    pane.classList.add("deck-direct-pane");
    pane.setAttribute("role", "tabpanel");
    pane.id = `deck-direct-pane-${tab}`;
    pane.setAttribute("aria-labelledby", `deck-direct-tab-${tab}`);
  }
  appendChildren(panel, head, tabBar.element, chats, panes.people, panes.requests);

  let current: DirectTab = "chats";
  function show(tab: DirectTab): void {
    if (!available.includes(tab)) return;
    current = tab;
    lastTab = tab;
    tabBar.mark(tab);
    for (const id of available) panes[id].hidden = id !== tab;
    if (tab === "requests") requests.show();
    if (tab === "people") people.refresh();
  }
  const paintPending = (): void => tabBar.setPending(pending?.get() ?? 0);
  paintPending();
  if (pending !== undefined) unsubs.push(pending.subscribe(paintPending));
  const wanted = options.tab ?? lastTab;
  show(available.includes(wanted) ? wanted : "chats");

  function render(): void {
    const channels = pinnedDms(dmStore.getState().channels);
    const shown = channels.filter((dm) => dmMatchesQuery(dmSearchText(dm), filter.value));
    const tabbed = markTabs ? openTabIds() : [];
    reconcileModels<DmChannel, PanelRowModel>(list, shown, {
      key: (dm) => String(dm.channelId),
      model: (dm) => ({
        ...dmPreviewRowModel(dm),
        ...dmAvatarFields(dm),
        openTab: tabbed.includes(dm.channelId),
      }),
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
    show,
    tab: () => current,
    focusFirst: () => {
      if (current === "people") people.focusFirst();
      else if (current === "requests") requests.focusFirst();
      else filter.focus();
    },
    destroy: () => {
      owner.destroy();
      rows.destroyAll();
      for (const unsub of unsubs) unsub();
      panel.remove();
    },
  };
}
