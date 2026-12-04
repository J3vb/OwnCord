/**
 * The third-party notice list in Settings > About. The list is built into the
 * app at build time (scripts/third-party-notices.mjs) as its own lazy chunk:
 * this module and the JSON load only when the reader opens the disclosure.
 * Groups, packages and licence texts render on open, so a list of several
 * hundred crates costs nothing until it is read.
 */

import { createElement } from "@lib/dom";
import { createDisclosure } from "./status";
import { whatsNewText as t } from "../../i18n/whatsNew";

export interface NoticePackage {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly url: string;
  readonly note?: string;
  readonly texts: readonly number[];
}

export interface NoticeGroup {
  readonly id: string;
  readonly title: string;
  readonly packages: readonly NoticePackage[];
}

export interface Notices {
  readonly groups: readonly NoticeGroup[];
  readonly texts: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPackage(value: unknown): value is NoticePackage {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    typeof value.version === "string" &&
    typeof value.license === "string" &&
    typeof value.url === "string" &&
    (value.note === undefined || typeof value.note === "string") &&
    Array.isArray(value.texts) &&
    value.texts.every((i) => Number.isInteger(i))
  );
}

function isGroup(value: unknown): value is NoticeGroup {
  return (
    isRecord(value) &&
    typeof value.title === "string" &&
    Array.isArray(value.packages) &&
    value.packages.every(isPackage)
  );
}

/** The notice file (format 1), or null when the text is not one. */
export function parseNotices(json: string): Notices | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw.format !== 1) return null;
  const { groups, texts } = raw;
  if (!Array.isArray(groups) || !groups.every(isGroup)) return null;
  if (!Array.isArray(texts) || !texts.every((x) => typeof x === "string")) return null;
  return { groups, texts };
}

export async function loadNotices(): Promise<Notices | null> {
  const mod = await import("virtual:owncord-notices");
  return parseNotices(mod.default);
}

// A capped, scrolling panel: focusable and named, so a keyboard user can reach and scroll it.
function noticeText(text: string, name: string): HTMLPreElement {
  return createElement(
    "pre",
    {
      class: "notice-text",
      tabindex: "0",
      role: "region",
      "aria-label": t("about.noticesText", { name }),
    },
    text,
  );
}

function packageBody(pkg: NoticePackage, texts: readonly string[]): HTMLDivElement {
  const body = createElement("div", { class: "notice-body" });
  if (pkg.note !== undefined)
    body.appendChild(createElement("p", { class: "setting-desc" }, pkg.note));
  if (pkg.url.startsWith("https://")) {
    body.appendChild(
      createElement(
        "a",
        { class: "notice-link", href: pkg.url, target: "_blank", rel: "noopener noreferrer" },
        pkg.url,
      ),
    );
  }
  const shown = pkg.texts.flatMap((i) => texts[i] ?? []);
  shown.forEach((text, k) => {
    const name = shown.length > 1 ? `${pkg.name} (${k + 1}/${shown.length})` : pkg.name;
    body.appendChild(noticeText(text, name));
  });
  return body;
}

function packageRow(pkg: NoticePackage, texts: readonly string[]): HTMLDetailsElement {
  const label = pkg.version === "" ? pkg.name : `${pkg.name} ${pkg.version}`;
  const { details, count } = createDisclosure(label);
  count.textContent = pkg.license === "" ? t("about.noticesNoLicence") : pkg.license;
  details.addEventListener(
    "toggle",
    () => {
      if (details.open) details.appendChild(packageBody(pkg, texts));
    },
    { once: true },
  );
  return details;
}

function groupRow(group: NoticeGroup, texts: readonly string[]): HTMLDetailsElement {
  const { details } = createDisclosure(
    t("about.noticesGroup", { title: group.title, count: String(group.packages.length) }),
  );
  details.classList.add("notice-group");
  details.addEventListener(
    "toggle",
    () => {
      if (!details.open) return;
      const list = createElement("div", { class: "notice-list" });
      for (const pkg of group.packages) list.appendChild(packageRow(pkg, texts));
      details.appendChild(list);
    },
    { once: true },
  );
  return details;
}

/** The notice list, or the reason there is none. */
export function renderNotices(notices: Notices | null): HTMLDivElement {
  const box = createElement("div", { class: "about-notices", "data-testid": "about-notices" });
  if (notices === null || notices.groups.length === 0) {
    box.appendChild(createElement("p", { class: "setting-desc" }, t("about.noticesEmpty")));
    return box;
  }
  for (const group of notices.groups) box.appendChild(groupRow(group, notices.texts));
  return box;
}
