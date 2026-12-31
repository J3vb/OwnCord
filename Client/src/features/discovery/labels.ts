/** What the values of the public list are called on screen. */

import { discoverText } from "../../i18n/discover";
import { TEXT_LOCALE } from "../../i18n/format";
import type { Region, Tag } from "./serverList";

let names: Intl.DisplayNames | null = null;

/** The English name of a two-letter language code; the code itself when it has none. */
export function languageName(code: string): string {
  names ??= new Intl.DisplayNames(TEXT_LOCALE, { type: "language" });
  return names.of(code) ?? code;
}

// i18n-exempt: catalog key assembled from the tag
export const tagName = (tag: Tag): string => discoverText(`tag.${tag}`);

// i18n-exempt: catalog key assembled from the region code
export const regionName = (region: Region): string => discoverText(`region.${region}`);
