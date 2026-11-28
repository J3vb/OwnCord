/**
 * The Settings window of the Command Deck on a desktop. Each open decides:
 * in Deck desktop, and not the paged layout, the overlay root carries
 * `deck-settings` and the panel gets a title bar with a breadcrumb
 * (SETTINGS / group · tab). Everything else about the look is CSS
 * (deck-settings.css): the search field and the close button are placed in
 * the bar there, so the DOM and its focus order stay as in Classic. The
 * breadcrumb repeats the page heading and is hidden from screen readers.
 */
import { createElement, appendChildren } from "@lib/dom";
import { isDeckDesktop } from "@lib/ui/deckMode";
import { settingsText } from "../../i18n/settings";
import { ACCOUNT, MY_UPLOADS, SAFETY, tabLabel } from "./settingsTabs";
import type { TabName } from "./settingsTabs";

/** The overlay root's class while the window look is on. */
export const DECK_SETTINGS_CLASS = "deck-settings";

/** The group a tab sits under in the sidebar, as the breadcrumb names it. */
export function tabGroupLabel(tab: TabName): string {
  const user = tab === ACCOUNT || tab === SAFETY || tab === MY_UPLOADS;
  return settingsText(user ? "shell.crumbUser" : "shell.crumbApp");
}

export interface DeckSettingsChrome {
  /** On each open: turn the window look on or off, and paint the breadcrumb. */
  sync(root: HTMLElement, panel: HTMLElement, tab: TabName): void;
  /** The open tab changed. */
  paintTab(tab: TabName): void;
}

export function createDeckSettingsChrome(pagedLayout: () => boolean): DeckSettingsChrome {
  let group: HTMLElement | null = null;
  let page: HTMLElement | null = null;

  function buildBar(panel: HTMLElement): void {
    const bar = createElement("div", {
      class: "settings-deck-bar",
      "aria-hidden": "true",
      "data-testid": "settings-deck-bar",
    });
    const title = createElement("span", { class: "deck-eyebrow" }, settingsText("shell.title"));
    const sep = createElement("span", { class: "settings-deck-sep" }, "/");
    const crumb = createElement("span", { class: "settings-deck-crumb" });
    group = createElement("span", { class: "settings-deck-group" });
    page = createElement("b", { class: "settings-deck-page" });
    appendChildren(crumb, group, " · ", page);
    appendChildren(bar, title, sep, crumb);
    panel.prepend(bar);
  }

  function paintTab(tab: TabName): void {
    if (group === null || page === null) return;
    group.textContent = tabGroupLabel(tab);
    page.textContent = tabLabel(tab);
  }

  function sync(root: HTMLElement, panel: HTMLElement, tab: TabName): void {
    const on = isDeckDesktop() && !pagedLayout();
    root.classList.toggle(DECK_SETTINGS_CLASS, on);
    if (!on) return;
    if (group === null) buildBar(panel);
    // The close button shows only an icon in the bar; name it there.
    panel
      .querySelector(".settings-close-btn")
      ?.setAttribute("aria-label", settingsText("shell.close"));
    paintTab(tab);
  }

  return { sync, paintTab };
}
