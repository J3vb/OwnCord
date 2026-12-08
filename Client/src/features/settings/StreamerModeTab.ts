/**
 * Streamer mode tab: the switch, what is on now, and the two automatic
 * reasons. The OBS row is shown only where the host can see other programs.
 */

import { createElement, setText } from "@lib/dom";
import {
  STREAMER_AUTO_OBS_PREF,
  STREAMER_AUTO_SHARE_PREF,
  STREAMER_MODE_PREF,
  isStreamerModeActive,
  onStreamerModeChange,
  streamerModeManual,
} from "@lib/prefs/streamerMode";
import { desktop } from "../../platform/desktop";
import { appendToggleRows, type ToggleItem } from "./helpers";
import { buildSettingsSection } from "./settingsSection";
import { settingsText as t } from "../../i18n/settings";

function statusText(): string {
  if (!isStreamerModeActive()) return t("streamer.status.off");
  return streamerModeManual() ? t("streamer.status.on") : t("streamer.status.auto");
}

function autoToggles(): ToggleItem[] {
  const items: ToggleItem[] = [
    {
      key: STREAMER_AUTO_SHARE_PREF,
      label: t("streamer.autoShare.label"),
      desc: t("streamer.autoShare.desc"),
      fallback: true,
    },
  ];
  if (desktop.gameDetector.available) {
    items.push({
      key: STREAMER_AUTO_OBS_PREF,
      label: t("streamer.autoObs.label"),
      desc: t("streamer.autoObs.desc"),
      fallback: true,
    });
  }
  return items;
}

export function buildStreamerModeTab(signal: AbortSignal): HTMLDivElement {
  const pane = createElement("div", { class: "settings-pane active" });

  const main = buildSettingsSection({ label: t("streamer.group.main") });
  pane.appendChild(main.el);
  appendToggleRows(
    main.card,
    [
      {
        key: STREAMER_MODE_PREF,
        label: t("streamer.enabled.label"),
        desc: t("streamer.enabled.desc"),
        fallback: false,
      },
    ],
    signal,
  );
  const status = createElement("div", {
    class: "setting-desc streamer-status",
    role: "status",
    "data-testid": "streamer-status",
  });
  main.card.appendChild(status);
  const paint = (): void => {
    setText(status, statusText());
  };
  paint();
  onStreamerModeChange(paint, signal);

  const auto = buildSettingsSection({ label: t("streamer.group.auto") });
  pane.appendChild(auto.el);
  appendToggleRows(auto.card, autoToggles(), signal);

  return pane;
}
