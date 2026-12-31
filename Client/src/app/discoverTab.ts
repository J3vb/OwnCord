/**
 * The Discover tab beside "My servers" on the desktop connect page, loaded by the connect route in
 * its own chunk. What is in it comes from discoverBrowse.ts.
 */

import { createElement } from "@lib/dom";
import type { SessionScope } from "@lib/net/sessionScope";
import { discoverText as t } from "../i18n/discover";
import {
  createBrowse,
  mountDiscovery,
  type DiscoverMount,
  type DiscoverOptions,
  type DiscoverView,
} from "./discoverBrowse";

const TABS = ["mine", "discover"] as const;

export function mountDiscover(
  appEl: HTMLElement,
  owner: SessionScope,
  options: DiscoverOptions,
): DiscoverMount {
  return mountDiscovery(appEl, owner, (scope) => buildTab(appEl, scope, options));
}

function buildTab(
  appEl: HTMLElement,
  owner: SessionScope,
  options: DiscoverOptions,
): DiscoverView | null {
  const root = appEl.querySelector(".connect-page");
  const panel = root?.querySelector(".server-panel");
  const header = panel?.querySelector(".server-panel-header");
  const mine = panel?.querySelector(".server-list");
  const form = root?.querySelector(".form-panel");
  if (!root || !panel || !header || !mine || !form) return null;
  const { signal } = owner;

  const { list, details, leave } = createBrowse(form, owner, options, {
    onPicked(_server, byUser) {
      // Stacked (a narrow window), the details are below the list.
      if (byUser) details.element.scrollIntoView?.({ block: "nearest" });
    },
    showForm: () => choose(0),
  });

  const tablist = createElement("div", {
    class: "discover-tabs",
    role: "tablist",
    "aria-label": t("tabs.label"),
  });
  const panels = [mine, list.element];
  const tabs = TABS.map((name) =>
    createElement(
      "button",
      {
        type: "button",
        class: "discover-tab",
        role: "tab",
        id: `server-tab-${name}`,
        "aria-controls": name === "mine" ? "server-list" : "discover-list",
      },
      // i18n-exempt: catalog key assembled from the tab
      t(`tabs.${name}`),
    ),
  );
  tablist.append(...tabs);
  list.element.id = "discover-list";
  panels.forEach((el, i) => {
    el.setAttribute("role", "tabpanel");
    el.setAttribute("aria-labelledby", tabs[i]!.id);
  });

  function choose(index: number): void {
    tabs.forEach((tab, i) => {
      tab.setAttribute("aria-selected", String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
    });
    root!.classList.toggle("discovering", index === 1);
    if (index === 1) list.load();
    else leave();
  }
  tabs.forEach((tab, i) => tab.addEventListener("click", () => choose(i), { signal }));
  tablist.addEventListener(
    "keydown",
    (e) => {
      const other = tabs[0]!.tabIndex === 0 ? 1 : 0;
      const to = { ArrowLeft: other, ArrowRight: other, Home: 0, End: 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      choose(to);
      tabs[to]!.focus();
    },
    { signal },
  );

  header.prepend(tablist);
  root.classList.add("has-discover");
  panel.append(list.element);
  form.append(details.element);
  choose(0);

  return {
    open(): void {
      choose(1);
      tabs[1]!.focus();
    },
    leave: () => choose(0),
    remove(): void {
      choose(0);
      owner.dispose();
      root.classList.remove("has-discover");
      for (const el of [tablist, list.element, details.element]) el.remove();
      mine.removeAttribute("role");
      mine.removeAttribute("aria-labelledby");
    },
  };
}
