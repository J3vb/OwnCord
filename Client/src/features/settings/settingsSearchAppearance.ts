/**
 * The Appearance tab's entries in the settings search index
 * (`settingsSearch.ts`): the label, description and section-heading text the
 * tab shows, beyond its own name.
 */

import { settingsText } from "../../i18n/settings";
import { desktop } from "../../platform/desktop";
import { desktopOnly, platformText } from "./helpers";
import { layoutSearchEntries } from "./screenLayoutRow";
import { densitySearchEntries } from "./appearanceDeck";

const s = settingsText;

/** What the Appearance tab says, as `SETTINGS_SEARCH_INDEX` lists it. */
export function appearanceEntries(): readonly string[] {
  return [
    s("appearance.theme"),
    s("appearance.theme.dark"),
    s("appearance.theme.neon-glow"),
    s("appearance.theme.midnight"),
    s("appearance.theme.gunmetal"),
    s("appearance.theme.light"),
    platformText(s("appearance.theme.system"), s("appearance.theme.system.android")),
    s("appearance.accentColor"),
    s("appearance.section.textSize"),
    s("appearance.section.layout"),
    s("appearance.fontSize"),
    ...(desktop.window.available ? desktopOnly(s("appearance.zoom")) : []),
    ...densitySearchEntries(),
    s("appearance.timeFormat"),
    s("appearance.timeFormat.desc"),
    s("appearance.dateFormat"),
    s("appearance.dateFormat.desc"),
    ...layoutSearchEntries(),
    s("appearance.accentNote"),
    s("appearance.customThemes"),
    platformText(s("appearance.customThemes.desc"), s("appearance.customThemes.desc.android")),
    s("appearance.customThemes.background"),
    s("appearance.customThemes.background.desc"),
  ];
}
