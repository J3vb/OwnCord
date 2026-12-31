/** The left side of Discover: search, filters and the servers that match. */

import { clearChildren, createElement } from "@lib/dom";
import { discoverText as t } from "../../i18n/discover";
import { getIconColor, getIconInitials } from "../connection/serverIcon";
import { languageName, regionName, tagName } from "./labels";
import {
  DIRECTORY_URL,
  REGIONS,
  TAGS,
  filterServers,
  loadServerList,
  type DiscoverServer,
} from "./serverList";

export interface DiscoverList {
  readonly element: HTMLElement;
  /** The tag, language and region choices; a phone moves them out of the list into a sheet. */
  readonly filters: HTMLElement;
  /** Show the list, downloading it when there is no fresh copy, and `onPick` the picked server again. */
  load(): void;
}

/** A letter on a colour: the list never makes this client fetch a picture from a listed server. */
export function serverTile(name: string): HTMLElement {
  return createElement(
    "span",
    { class: "discover-icon", style: `background:${getIconColor(name)}`, "aria-hidden": "true" },
    getIconInitials(name),
  );
}

export function externalLink(href: string, text: string): HTMLAnchorElement {
  return createElement(
    "a",
    { class: "discover-link", href, target: "_blank", rel: "noopener noreferrer" },
    text,
  );
}

function buildCard(server: DiscoverServer): HTMLElement {
  const card = createElement("button", { type: "button", class: "discover-card" });
  const top = createElement("span", { class: "discover-card-top" });
  top.append(
    createElement("span", { class: "discover-name" }, server.name),
    createElement(
      "span",
      { class: server.needsApproval ? "discover-approval" : "discover-open" },
      t(server.needsApproval ? "signUp.approval" : "signUp.open"),
    ),
  );
  const meta = createElement("span", { class: "discover-meta" });
  meta.append(
    ...server.tags.map((tag) => createElement("span", { class: "discover-tag" }, tagName(tag))),
  );
  const where = server.languages.map(languageName);
  if (server.region !== "") where.push(regionName(server.region));
  if (where.length > 0) meta.append(createElement("span", {}, where.join(" · ")));
  const main = createElement("span", { class: "discover-card-main" });
  main.append(top, createElement("span", { class: "discover-desc" }, server.description), meta);
  card.append(serverTile(server.name), main);
  return card;
}

/** A filter that offers only what the loaded servers have. Its label is on screen in a sheet only. */
function buildFilter(name: string, label: string, any: string) {
  const row = createElement("label", { class: "discover-filter-row" });
  const element = createElement("select", {
    class: "form-input discover-filter",
    "aria-label": label,
    "data-testid": `discover-${name}`,
  });
  row.append(createElement("span", { class: "discover-filter-label" }, label), element);
  return {
    row,
    element,
    offer(values: readonly (readonly [value: string, text: string])[]): void {
      const chosen = element.value;
      element.replaceChildren(
        createElement("option", { value: "" }, any),
        ...values.map(([value, text]) => createElement("option", { value }, text)),
      );
      element.value = values.some(([value]) => value === chosen) ? chosen : "";
    },
  };
}

export function createDiscoverList(
  signal: AbortSignal,
  onPick: (server: DiscoverServer | null, byUser: boolean) => void,
  onFiltered?: (chosen: number) => void,
): DiscoverList {
  const element = createElement("div", {
    class: "discover-list",
    "data-testid": "discover-list",
  });
  const search = createElement("input", {
    class: "form-input discover-search",
    type: "search",
    placeholder: t("filter.search"),
    "aria-label": t("filter.search"),
    autocomplete: "off",
    spellcheck: "false",
  });
  const tag = buildFilter("tag", t("filter.tag"), t("filter.anyTag"));
  const language = buildFilter("language", t("filter.language"), t("filter.anyLanguage"));
  const region = buildFilter("region", t("filter.region"), t("filter.anyRegion"));
  const filters = createElement("div", { class: "discover-filters" });
  filters.append(tag.row, language.row, region.row);
  const bar = createElement("div", { class: "discover-bar" });
  bar.append(search, filters);

  const cards = createElement("ul", { class: "discover-cards", "aria-label": t("list.label") });
  const message = createElement("p", { class: "discover-message", role: "status" });
  const retry = createElement(
    "button",
    { type: "button", class: "btn-secondary-wide discover-retry" },
    t("list.retry"),
  );
  const count = createElement("span", { role: "status" });
  const foot = createElement("p", { class: "discover-foot" });
  foot.append(count, " ", t("list.note"), " ", externalLink(DIRECTORY_URL, t("list.yours")));
  element.append(bar, message, retry, cards, foot);

  let servers: readonly DiscoverServer[] = [];
  let picked: string | null = null;
  const shown = new Map<Element, DiscoverServer>();

  function mark(): void {
    for (const [card, server] of shown) {
      if (server.host === picked) card.setAttribute("aria-current", "true");
      else card.removeAttribute("aria-current");
    }
  }

  function say(text: string, canRetry = false): void {
    message.textContent = text;
    message.hidden = text === "";
    retry.hidden = !canRetry;
  }

  function render(): void {
    const matches = filterServers(servers, {
      text: search.value,
      tag: tag.element.value,
      language: language.element.value,
      region: region.element.value,
    });
    clearChildren(cards);
    shown.clear();
    for (const server of matches) {
      const card = buildCard(server);
      const item = createElement("li");
      item.append(card);
      cards.append(item);
      shown.set(card, server);
    }
    if (picked !== null && !matches.some((s) => s.host === picked)) {
      picked = null;
      onPick(null, false);
    }
    mark();
    onFiltered?.([tag, language, region].filter((f) => f.element.value !== "").length);
    count.textContent = t("list.count", { count: matches.length });
    if (servers.length === 0) say(t("list.empty"));
    else say(matches.length === 0 ? t("list.noMatch") : "");
  }

  function offerFilters(): void {
    tag.offer(
      TAGS.filter((v) => servers.some((s) => s.tags.includes(v))).map((v) => [v, tagName(v)]),
    );
    language.offer(
      [...new Set(servers.flatMap((s) => s.languages))]
        .map((code) => [code, languageName(code)] as const)
        .toSorted((a, b) => a[1].localeCompare(b[1])),
    );
    region.offer(
      REGIONS.filter((v) => servers.some((s) => s.region === v)).map((v) => [v, regionName(v)]),
    );
  }

  async function load(): Promise<void> {
    if (servers.length === 0) say(t("list.loading"));
    const loaded = await loadServerList();
    if (signal.aborted) return;
    foot.hidden = loaded === null;
    if (loaded === null) {
      say(t("list.failed"), true);
      return;
    }
    if (loaded !== servers || loaded.length === 0) {
      servers = loaded;
      offerFilters();
      render();
    }
    // It may have been saved, or have changed on the list, since it was shown.
    const again = servers.find((s) => s.host === picked);
    if (again !== undefined) onPick(again, false);
  }

  for (const el of [search, filters]) el.addEventListener("input", render, { signal });
  retry.addEventListener("click", () => void load(), { signal });
  cards.addEventListener(
    "click",
    (e) => {
      const card = (e.target as Element).closest(".discover-card");
      const server = card === null ? undefined : shown.get(card);
      if (server === undefined) return;
      picked = server.host;
      mark();
      onPick(server, true);
    },
    { signal },
  );
  foot.hidden = true;
  say("");
  offerFilters();
  return { element, filters, load: () => void load() };
}
