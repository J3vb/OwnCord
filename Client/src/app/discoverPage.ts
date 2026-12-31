/**
 * Discover in the Android app: a page over the whole connect page, loaded by the connect route in
 * its own chunk. The list comes first, a picked server's details take its place, and the filters
 * open in a bottom sheet. What is in it comes from discoverBrowse.ts.
 */

import { Disposable } from "@lib/disposable";
import { createElement } from "@lib/dom";
import { createIcon } from "@lib/icons";
import type { SessionScope } from "@lib/net/sessionScope";
import { isImeCommit } from "@lib/text/ime";
import { applyDialogSemantics, focusDialog, trapFocus } from "@lib/ui/a11y";
import { claimBack } from "@lib/ui/backHistory";
import { openBottomSheet } from "@lib/ui/bottomSheet";
import { discoverText as t } from "../i18n/discover";
import {
  createBrowse,
  mountDiscovery,
  type DiscoverMount,
  type DiscoverOptions,
  type DiscoverView,
} from "./discoverBrowse";

export function mountDiscover(
  appEl: HTMLElement,
  owner: SessionScope,
  options: DiscoverOptions,
): DiscoverMount {
  return mountDiscovery(appEl, owner, (scope) => buildPage(appEl, scope, options));
}

function buildPage(
  appEl: HTMLElement,
  owner: SessionScope,
  options: DiscoverOptions,
): DiscoverView | null {
  const root = appEl.querySelector(".connect-page");
  const saved = root?.querySelector(".server-list");
  const form = root?.querySelector(".form-panel");
  if (!root || !saved || !form) return null;
  const { signal } = owner;

  /** Lives while the page is open, and `picked` while a server's details are. */
  let shown: Disposable | null = null;
  let picked: Disposable | null = null;

  const { list, details, leave } = createBrowse(form, owner, options, {
    onPicked(server, byUser) {
      if (server === null) picked?.destroy();
      else if (byUser) showDetails();
    },
    showForm: () => shown?.destroy(),
    onFiltered(chosen) {
      filterButton.textContent =
        chosen === 0 ? t("page.filters") : t("page.filtersChosen", { count: chosen });
    },
  });

  const back = createElement("button", {
    type: "button",
    class: "discover-page-back",
    "aria-label": t("page.back"),
  });
  back.append(createIcon("arrow-left", 20));
  const filterButton = createElement(
    "button",
    { type: "button", class: "discover-page-filters", "data-testid": "discover-filters" },
    t("page.filters"),
  );
  const bar = createElement("div", { class: "discover-page-bar" });
  bar.append(
    back,
    createElement("h2", { id: "discover-page-title" }, t("tabs.discover")),
    filterButton,
  );
  const page = createElement("div", { class: "discover-page", "data-testid": "discover-page" });
  applyDialogSemantics(page, { labelledBy: "discover-page-title" });
  details.element.tabIndex = -1;
  page.append(bar, list.element, details.element);

  const done = createElement("button", { type: "button", class: "btn-primary" }, t("page.done"));
  const sheetContent = createElement("div", { class: "discover-filter-sheet" });
  sheetContent.append(list.filters, done);

  function showDetails(): void {
    if (shown === null || picked !== null) return;
    const mine = new Disposable();
    picked = mine;
    mine.addCleanup(() => {
      picked = null;
      page.classList.remove("discover-picked");
      // The list may have dropped the server, and its card with it.
      (list.element.querySelector<HTMLElement>("[aria-current]") ?? back).focus();
    });
    claimBack(() => mine.destroy(), mine.signal);
    page.classList.add("discover-picked");
    details.element.scrollTop = 0;
    details.element.focus();
  }

  function open(): void {
    if (shown !== null) return;
    const mine = new Disposable();
    shown = mine;
    claimBack(() => mine.destroy(), mine.signal);
    root!.append(page);
    const restoreFocus = focusDialog(page);
    trapFocus(page, mine.signal);
    mine.addCleanup(() => {
      picked?.destroy();
      shown = null;
      page.remove();
      leave();
      restoreFocus();
    });
    list.load();
  }

  const stepBack = (): void => (picked ?? shown)?.destroy();
  back.addEventListener("click", stepBack, { signal });
  page.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || isImeCommit(e)) return;
      e.preventDefault();
      stepBack();
    },
    { signal },
  );
  filterButton.addEventListener(
    "click",
    () => {
      const sheet = openBottomSheet({
        label: t("page.filters"),
        content: sheetContent,
        testId: "discover-filter-sheet",
        ...(shown === null ? {} : { signal: shown.signal }),
      });
      done.addEventListener("click", sheet.close, { signal: sheet.signal });
    },
    { signal },
  );

  // The first launch has no saved server yet; later the Add Server dialog leads here.
  const browse = createElement(
    "button",
    {
      type: "button",
      class: "btn-secondary-wide discover-browse",
      "data-testid": "discover-browse",
    },
    t("page.browse"),
  );
  browse.addEventListener("click", open, { signal });
  saved.after(browse);
  owner.addCleanup(() => shown?.destroy());

  return {
    open,
    leave: () => shown?.destroy(),
    remove(): void {
      owner.dispose();
      browse.remove();
    },
  };
}
