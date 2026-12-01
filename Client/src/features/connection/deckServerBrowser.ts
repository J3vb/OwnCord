/**
 * The Command Deck server browser on the connect page (desktop only, loaded by
 * the connect route). It lays today's server rows out as table columns and adds
 * an Info panel for the selected row and a status bar. The server panel writes
 * each health and compatibility report on its row as raw data attributes, so
 * results that arrived before this module loaded show at once; this module
 * copies the saved profile's own data beside them and does all the formatting,
 * keeping the startup chunk small. The rows, their buttons and their click and
 * keyboard behaviour stay the panel's own.
 */
import { appendChildren, clearChildren, createElement, setText } from "@lib/dom";
import { formatDate } from "../../i18n/format";
import { connectDeckText as t } from "../../i18n/connectDeck";
import type { ServerProfile } from "@lib/presence/profiles";
import type { SimpleProfile } from "./ServerPanel";

/** The row attributes the panel writes on each health or compatibility report. */
const REPORTS = ["data-health", "data-ping", "data-online", "data-compat"];

const HEALTH = ["online", "slow", "offline", "checking"] as const;
const COMPAT = ["compatible", "client-older", "server-older", "unreachable"] as const;
type Health = (typeof HEALTH)[number];
type Compat = (typeof COMPAT)[number];

const isHealth = (v: string | undefined): v is Health => HEALTH.includes(v as Health);
const isCompat = (v: string | undefined): v is Compat => COMPAT.includes(v as Compat);

/** The Status line's words for a row's last health report; no report yet reads as checking. */
export function healthLabel(health: string | undefined): string {
  return t(isHealth(health) ? health : "checking");
}

/** The Compatibility line's words; no verdict yet reads as Unknown. */
export function compatLabel(compat: string | undefined): string {
  return t(isCompat(compat) ? compat : "unreachable");
}

/** A stored ISO time as the page writes it, or null when absent or unreadable. */
export function formatLast(iso: string | undefined): string | null {
  const time = iso === undefined ? NaN : Date.parse(iso);
  if (Number.isNaN(time)) return null;
  return formatDate(time, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** The row a selection is kept by: its saved profile, or its host for a synthetic row. */
export function rowKey(row: HTMLElement): string {
  return row.dataset.profileId ?? `host:${row.dataset.host ?? ""}`;
}

const rowName = (row: HTMLElement): string =>
  row.querySelector(".srv-name")?.textContent ?? row.dataset.host ?? "";

/** "N of M servers reachable": M leaves out rows still being checked. */
export function reachableCounts(rows: readonly HTMLElement[]): [number, number] {
  let reachable = 0;
  let total = 0;
  for (const row of rows) {
    const health = row.dataset.health;
    if (health === undefined || health === "checking") continue;
    total += 1;
    if (health === "online" || health === "slow") reachable += 1;
  }
  return [reachable, total];
}

/** The row connected most recently, if any row has a readable time. */
export function newestRow(rows: readonly HTMLElement[]): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestTime = -Infinity;
  for (const row of rows) {
    const time = Date.parse(row.dataset.last ?? "");
    if (time > bestTime) {
      best = row;
      bestTime = time;
    }
  }
  return best;
}

const onOff = (v: string | undefined): string => t(v === "true" ? "info.on" : "info.off");

/**
 * Copy each saved profile's data onto its row, found by the profile id the
 * panel writes on a saved row. The placeholder row (no id) is matched by its
 * place in the list and its host, and gets no remember or auto.
 */
export function stampRows(
  rows: readonly HTMLElement[],
  profiles: readonly (SimpleProfile & Partial<ServerProfile>)[],
): void {
  rows.forEach((row, i) => {
    const id = row.dataset.profileId;
    const p = id === undefined ? profiles[i] : profiles.find((q) => q.id === id);
    if (p === undefined || p.host !== row.dataset.host) return;
    if (p.lastConnected) row.dataset.last = p.lastConnected;
    if (id !== undefined) {
      row.dataset.remember = String(p.rememberPassword === true);
      row.dataset.auto = String(p.autoConnect === true);
    }
  });
}

/**
 * The row the Info panel shows: the selected row; after a re-render cleared
 * the selection, the row for the server in the form (the one last shown if
 * two profiles share it); then the one last shown; then the first row.
 */
export function infoRow(
  rows: readonly HTMLElement[],
  formHost: string | undefined,
  lastKey: string,
): HTMLElement | undefined {
  const active = rows.find((r) => r.classList.contains("active"));
  if (active !== undefined) return active;
  const last = (list: readonly HTMLElement[]) => list.find((r) => rowKey(r) === lastKey);
  const onHost = rows.filter((r) => r.dataset.host === formHost);
  return last(onHost) ?? onHost[0] ?? last(rows) ?? rows[0];
}

/** The Info panel's label and value pairs for one row. */
export function infoPairs(row: HTMLElement): Array<readonly [string, string]> {
  const d = row.dataset;
  const status = healthLabel(d.health);
  const pairs: Array<readonly [string, string]> = [
    [t("info.status"), !d.ping ? status : t("info.ping", { status, ms: d.ping })],
  ];
  if (d.online) {
    pairs.push([t("info.online"), t("info.onlineCount", { count: d.online })]);
  }
  pairs.push([t("info.compat"), compatLabel(d.compat)]);
  if (d.profileId !== undefined) {
    pairs.push([t("info.remember"), onOff(d.remember)], [t("info.auto"), onOff(d.auto)]);
  }
  return pairs;
}

function columnHead(): HTMLDivElement {
  const head = createElement("div", { class: "deck-srv-head", "aria-hidden": "true" });
  appendChildren(
    head,
    createElement("span", { class: "deck-srv-col-name" }, t("head.name")),
    createElement("span", {}, t("head.address")),
    createElement("span", {}, t("head.ping")),
    createElement("span", { class: "deck-srv-col-user" }, t("head.user")),
    createElement("span", { class: "deck-srv-col-last" }, t("head.last")),
  );
  return head;
}

/** A cell of `cls` in `row`, created before the row's buttons the first time. */
function cell(row: HTMLElement, cls: string): HTMLElement {
  let el = row.querySelector<HTMLElement>(`:scope > .${cls}`);
  if (el === null) {
    // The Info panel carries the same facts for the selected row.
    el = createElement("span", { class: cls, "aria-hidden": "true" });
    row.insertBefore(el, row.querySelector(":scope > .srv-actions"));
  }
  return el;
}

/** The Ping cell: the time when the server answered, else Unreachable or nothing yet. */
export function pingText(row: HTMLElement): string {
  const { ping, health } = row.dataset;
  if (ping) return t("ping", { ms: ping });
  return health === "offline" ? t("offline") : "";
}

/** Each row's Ping and Last connected cells, rewritten on every change. */
function syncCells(rows: readonly HTMLElement[]): void {
  for (const row of rows) {
    setText(cell(row, "deck-srv-ping"), pingText(row));
    setText(cell(row, "deck-srv-last"), formatLast(row.dataset.last) ?? t("last.never"));
  }
}

function drawInfo(title: HTMLElement, list: HTMLElement, row: HTMLElement): void {
  setText(title, t("info.title", { name: rowName(row) }));
  clearChildren(list);
  const health = row.dataset.health;
  infoPairs(row).forEach(([label, value], i) => {
    const dd = createElement("dd", {}, value);
    if (i === 0) {
      // The Status line leads with the row's own status dot (colour beside the words).
      const dot = createElement("span", { class: "srv-status-dot", "aria-hidden": "true" });
      dot.classList.add(isHealth(health) ? health : "checking");
      dd.prepend(dot);
    }
    appendChildren(list, createElement("dt", {}, label), dd);
  });
}

function drawBar(reach: HTMLElement, last: HTMLElement, rows: readonly HTMLElement[]): void {
  const [reachable, total] = reachableCounts(rows);
  setText(reach, t("bar.reachable", { reachable, total }));
  const newest = newestRow(rows);
  const when = newest === null ? null : formatLast(newest.dataset.last);
  setText(
    last,
    newest !== null && when !== null ? t("bar.last", { name: rowName(newest), when }) : "",
  );
}

/**
 * Turn the connect page in `appEl` into the Deck server browser until `signal`
 * (the page's scope) aborts. A page with no server rows (the web portal), or
 * one already torn down, is left as it is.
 */
export function mountDeckServerBrowser(
  appEl: HTMLElement,
  signal: AbortSignal,
  getProfiles: () => readonly SimpleProfile[],
): void {
  const root = appEl.querySelector<HTMLElement>(".connect-page");
  const list = root?.querySelector<HTMLElement>(".server-list");
  if (signal.aborted || !root || !list || !list.querySelector(".server-item")) return;

  root.classList.add("deck-login");
  const info = createElement("section", {
    class: "deck-srv-info",
    "aria-labelledby": "deck-srv-info-title",
    "data-testid": "deck-server-info",
  });
  const title = createElement("h3", { class: "deck-eyebrow", id: "deck-srv-info-title" });
  const pairs = createElement("dl", { class: "deck-srv-pairs" });
  appendChildren(info, title, pairs);
  const bar = createElement("div", { class: "deck-login-bar", "data-testid": "deck-login-bar" });
  const reach = createElement("span", {});
  const last = createElement("span", {});
  appendChildren(bar, reach, last);
  list.before(columnHead());
  list.after(info);
  root.appendChild(bar);

  // The Info panel redraws only when what it shows changes: an update for
  // another row leaves it untouched.
  let shown = "";
  let lastKey = "";
  const refresh = (): void => {
    const rows = [...list.querySelectorAll<HTMLElement>(".server-item")];
    stampRows(rows, getProfiles());
    syncCells(rows);
    drawBar(reach, last, rows);
    const row = infoRow(rows, root.querySelector<HTMLInputElement>("#host")?.value, lastKey);
    info.hidden = row === undefined;
    if (row === undefined) return;
    lastKey = rowKey(row);
    const next = JSON.stringify([rowKey(row), rowName(row), { ...row.dataset }]);
    if (next === shown) return;
    shown = next;
    drawInfo(title, pairs, row);
  };

  refresh();
  // A re-render replaces the list's rows, and each report rewrites a row's
  // attributes; the cells this module adds inside a row are not a change.
  const observer = new MutationObserver((records) => {
    if (records.some((r) => r.type === "attributes" || r.target === list)) refresh();
  });
  observer.observe(list, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: REPORTS,
  });
  signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  // Selection is the panel's own `.active` row, set by its click and Enter
  // handlers, which run before these bubble up to the list.
  list.addEventListener("click", refresh, { signal });
  list.addEventListener("keydown", refresh, { signal });
}
