/**
 * Text & Images settings tab — link previews, embeds, inline media, GIF/emoji animation, spoilers.
 */

import { appendChildren, createElement, setText } from "@lib/dom";
import { resetExternalConsent } from "../content-consent/external";
import { externalConsentText } from "../../i18n/externalConsent";
import { composerButtonPrefKey, type ComposerButton } from "../messaging/composerButtons";
import { appendToggleRows, platformText, savePref } from "./helpers";
import { buildSettingsSection } from "./settingsSection";
import { isAndroidHost } from "../../lib/hostPlatform";
import { dataSaverPreference, type DataSaverPreference } from "../messaging/content/dataSaver";
import { settingsText as t } from "../../i18n/settings";

export function buildTextImagesTab(signal: AbortSignal): HTMLDivElement {
  const section = createElement("div", { class: "settings-pane active" });

  const toggles: ReadonlyArray<{ key: string; label: string; desc: string; fallback: boolean }> = [
    {
      key: "showLinkPreviews",
      label: t("images.linkPreview.label"),
      desc: t("images.linkPreview.desc"),
      fallback: true,
    },
    {
      key: "showEmbeds",
      label: t("images.embeds.label"),
      desc: t("images.embeds.desc"),
      fallback: true,
    },
    {
      key: "inlineMedia",
      label: t("images.inline.label"),
      desc: t("images.inline.desc"),
      fallback: true,
    },
    {
      key: "animateGifs",
      label: t("images.animateGifs.label"),
      desc: t("images.animateGifs.desc"),
      fallback: true,
    },
    {
      key: "sendGifsImmediately",
      label: t("images.sendGifs.label"),
      desc: t("images.sendGifs.desc"),
      fallback: false,
    },
    {
      key: "animateEmoji",
      label: t("images.animateEmoji.label"),
      desc: t("images.animateEmoji.desc"),
      fallback: true,
    },
  ];

  const media = buildSettingsSection({ label: t("images.section.media") });
  appendToggleRows(media.card, toggles, signal);
  if (isAndroidHost()) media.card.appendChild(buildDataSaverRow(signal));
  media.card.appendChild(buildConsentResetRow(signal));

  const bar = buildSettingsSection({ label: t("images.chatBar.title") });
  appendChildren(section, media.el, bar.el);
  const chatBar: ReadonlyArray<{ button: ComposerButton; label: string; desc: string }> = [
    {
      button: "emoji",
      label: t("images.chatBar.emoji.label"),
      desc: platformText(t("images.chatBar.emoji.desc"), t("images.chatBar.emoji.desc.android")),
    },
    {
      button: "sticker",
      label: t("images.chatBar.sticker.label"),
      desc: t("images.chatBar.sticker.desc"),
    },
    {
      button: "gif",
      label: t("images.chatBar.gif.label"),
      desc: platformText(t("images.chatBar.gif.desc"), t("images.chatBar.gif.desc.android")),
    },
    { button: "poll", label: t("images.chatBar.poll.label"), desc: t("images.chatBar.poll.desc") },
    {
      button: "voice",
      label: t("images.chatBar.voice.label"),
      desc: t("images.chatBar.voice.desc"),
    },
  ];
  appendToggleRows(
    bar.card,
    chatBar.map(({ button, label, desc }) => ({
      key: composerButtonPrefKey(button),
      label,
      desc,
      fallback: true,
    })),
    signal,
  );

  return section;
}

function buildDataSaverRow(signal: AbortSignal): HTMLDivElement {
  const row = createElement("div", { class: "setting-row stacked" });
  const info = createElement("div", { class: "setting-info" });
  appendChildren(
    info,
    createElement("div", { class: "setting-label" }, t("images.dataSaver.label")),
    createElement("div", { class: "setting-desc" }, t("images.dataSaver.desc")),
  );
  const select = createElement("select", {
    class: "settings-select",
    "aria-label": t("images.dataSaver.label"),
  });
  const choices: readonly DataSaverPreference[] = ["off", "mobile", "always"];
  for (const value of choices) {
    select.appendChild(createElement("option", { value }, t(`images.dataSaver.${value}`)));
  }
  select.value = dataSaverPreference();
  select.addEventListener("change", () => savePref("dataSaver", select.value), { signal });
  appendChildren(row, info, select);
  return row;
}

/** Forget every server's external-content choice. Turning off one
 *  of the toggles above does the same. */
function buildConsentResetRow(signal: AbortSignal): HTMLDivElement {
  const row = createElement("div", { class: "setting-row" });
  const info = createElement("div", {});
  const status = createElement("div", { class: "setting-desc", role: "status" });
  appendChildren(
    info,
    createElement("div", { class: "setting-label" }, externalConsentText("reset.label")),
    createElement("div", { class: "setting-desc" }, externalConsentText("reset.desc")),
    status,
  );
  const btn = createElement(
    "button",
    { class: "ac-btn secondary", type: "button", "aria-label": externalConsentText("reset.label") },
    externalConsentText("reset.button"),
  );
  btn.addEventListener(
    "click",
    () => {
      resetExternalConsent();
      setText(status, externalConsentText("reset.done"));
    },
    { signal },
  );
  appendChildren(row, info, btn);
  return row;
}
