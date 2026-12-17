/**
 * The Direct panel's People tab: who is on the server, as a compact list. The
 * Online / All chips with their counts, a search box and a row per person with
 * the picture (presence dot on its corner), the name, one status or activity
 * line and a Message button, which opens (or creates) the DM exactly as the
 * People page's Message button does.
 *
 * It reads the same models as that page (`people-home/model.ts`) and redraws
 * on the same store changes (`watchPeople`), until the panel's signal aborts.
 */
import { appendChildren, createElement, setText } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { reconcileModels } from "@lib/net/reconcile";
import { membersStore } from "@stores/members.store";
import { peopleHomeText as t } from "../../i18n/peopleHome";
import { peopleRows, tabCounts, type PeopleTab, type PersonModel } from "../people-home/model";
import { peopleScope, personAvatar, refreshPersonAvatar, watchPeople } from "../people-home/shared";

const CHIPS = ["online", "all"] as const satisfies readonly PeopleTab[];
type Chip = (typeof CHIPS)[number];

export interface DirectPeopleInput {
  /** Ends every subscription: the panel's lifetime. */
  readonly signal: AbortSignal;
  /** Open (or create) the DM with a member; absent, rows carry no Message button. */
  readonly messageUser: ((userId: number) => void) | undefined;
  /** Open the full People page (voice column, Active now); absent, no link. */
  readonly openFullList?: (() => void) | undefined;
}

export interface DirectPeople {
  readonly element: HTMLElement;
  /** The search box, where a keyboard open lands. */
  readonly focusFirst: () => void;
  /** Redraw now: the pane was just shown (it skips redraws while hidden). */
  readonly refresh: () => void;
}

/** The person's name and their one status or activity line. */
function buildText(person: PersonModel): HTMLElement {
  const wrap = createElement("span", { class: "deck-direct-person-text" });
  wrap.appendChild(createElement("span", { class: "deck-direct-person-name" }, person.name));
  const line = createElement("span", { class: "deck-direct-person-line" });
  if (person.lineIcon !== null) {
    const icon = createIcon(person.lineIcon, 12);
    icon.setAttribute("aria-hidden", "true");
    line.appendChild(icon);
  }
  line.appendChild(document.createTextNode(person.line));
  wrap.appendChild(line);
  return wrap;
}

/** What a row draws, as plain values; a change to the status or the line is patched in place. */
type PersonRow = { readonly [K in keyof Omit<PersonModel, "voice">]: PersonModel[K] };

const rowModel = ({ voice: _voice, ...row }: PersonModel): PersonRow => row;
const personOf = (row: PersonRow): PersonModel => ({ ...row, voice: null });

function buildRow(row: PersonRow, messageUser: DirectPeopleInput["messageUser"]): HTMLLIElement {
  const person = personOf(row);
  const li = createElement("li", {
    class: "deck-direct-person",
    "data-testid": `direct-person-${person.id}`,
  });
  li.dataset["userId"] = String(person.id);
  appendChildren(li, personAvatar(person), buildText(person));
  if (messageUser === undefined) return li;
  const label = t("message", { name: person.name });
  const msg = createElement("button", {
    type: "button",
    class: "deck-direct-person-msg",
    title: label,
    "aria-label": label,
    "data-testid": `direct-person-message-${person.id}`,
  });
  msg.appendChild(createIcon("message-square", 16));
  msg.addEventListener("click", (e) => {
    e.stopPropagation();
    messageUser(person.id);
  });
  // The whole row opens the DM, as on the People page; the button is its keyboard stop.
  li.addEventListener("click", () => messageUser(person.id));
  li.appendChild(msg);
  return li;
}

/** The status or the line changed: the picture stays (an animated avatar is not rebound). */
function patchRow(li: Element, row: PersonRow): void {
  const person = personOf(row);
  const avatar = li.firstElementChild;
  const next = refreshPersonAvatar(avatar, person);
  if (next !== avatar) avatar?.replaceWith(next);
  li.querySelector(".deck-direct-person-text")?.replaceWith(buildText(person));
}

export function createDirectPeople(input: DirectPeopleInput): DirectPeople {
  const { signal, messageUser } = input;
  let chip: Chip = "online";
  let query = "";

  const element = createElement("div", {
    class: "deck-direct-people",
    "data-testid": "deck-direct-people",
  });
  const chips = createElement("div", {
    class: "deck-direct-chips",
    role: "group",
    "aria-label": t("tabs.label"),
  });
  const chipButtons = new Map<Chip, { button: HTMLButtonElement; count: HTMLElement }>();
  for (const id of CHIPS) {
    const button = createElement(
      "button",
      { type: "button", class: "deck-direct-chip", "data-testid": `direct-people-chip-${id}` },
      t(id === "online" ? "tab.online" : "tab.all"),
    );
    const count = createElement("span", { class: "deck-direct-chip-count" });
    button.appendChild(count);
    button.addEventListener(
      "click",
      () => {
        if (chip === id) return;
        chip = id;
        render();
      },
      { signal },
    );
    chipButtons.set(id, { button, count });
    chips.appendChild(button);
  }

  const search = createElement("input", {
    type: "search",
    class: "dm-search",
    placeholder: t("search"),
    "aria-label": t("search"),
    "data-testid": "direct-people-search",
  });
  search.addEventListener(
    "input",
    () => {
      query = search.value;
      render();
    },
    { signal },
  );
  const list = createElement("ul", {
    class: "deck-direct-people-list",
    "aria-label": t("list.label"),
    "data-testid": "direct-people-list",
  });
  const empty = createElement("p", {
    class: "deck-direct-panel-empty",
    "data-testid": "direct-people-empty",
  });
  appendChildren(element, chips, search, list, empty);
  if (input.openFullList !== undefined) {
    const openFullList = input.openFullList;
    const full = createElement(
      "button",
      { type: "button", class: "deck-direct-people-full", "data-testid": "direct-people-full" },
      t("fullList"),
    );
    full.addEventListener("click", () => openFullList(), { signal });
    element.appendChild(full);
  }

  function emptyText(): string {
    if (query.trim() !== "") return t("empty.search", { query: query.trim() });
    return t(chip === "online" ? "empty.online" : "empty.all");
  }

  function render(): void {
    if (signal.aborted || element.hidden) return;
    const members = membersStore.getState().members;
    const scope = peopleScope();
    const counts = tabCounts(members.values(), scope, new Map());
    for (const [id, { button, count }] of chipButtons) {
      button.setAttribute("aria-pressed", String(id === chip));
      setText(count, String(counts[id]));
    }
    const focused = document.activeElement;
    const focusedId =
      focused instanceof HTMLElement && list.contains(focused)
        ? focused.closest<HTMLElement>("[data-user-id]")?.dataset["userId"]
        : undefined;
    const rows = peopleRows(members.values(), scope, chip, query);
    reconcileModels<PersonModel, PersonRow>(list, rows, {
      key: (p) => String(p.id),
      model: rowModel,
      create: (model) => buildRow(model, messageUser),
      patch: { fields: ["status", "mobile", "line", "lineIcon"], apply: patchRow },
    });
    empty.hidden = rows.length > 0;
    if (rows.length === 0) setText(empty, emptyText());
    // The person left this chip: the search keeps the focus inside the tab.
    if (focusedId !== undefined && !list.contains(document.activeElement)) search.focus();
  }

  render();
  watchPeople(render, signal);
  return { element, focusFirst: () => search.focus(), refresh: render };
}
