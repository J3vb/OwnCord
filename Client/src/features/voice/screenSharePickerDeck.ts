/**
 * The screen share picker's Command Deck layout, created only when the picker
 * opens in Deck on a desktop. A title bar says where the share goes ("to
 * General · 3 in the room"). Where the picker lists sources (Linux X11), the
 * list sits on the left and a large picture of the chosen source on the
 * right; without a list (the Windows and portal pickers) it is one column.
 * The stream card's quality buttons (loaded with the stream card) stand in for
 * the quality menu, which they drive, and the frame rate and the sound sit
 * side by side under them.
 *
 * It only moves the picker's own parts and drives its quality menu; picking
 * and Go Live stay in ScreenSharePicker.ts. Text is set with textContent.
 */
import { Disposable } from "@lib/disposable";
import { clearChildren, createElement, setText } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { keyChip } from "@lib/ui/keyChip";
import type { StreamQuality } from "@lib/voice/videoPresets";
import { channelsStore } from "@stores/channels.store";
import { dmDisplayName, dmStore } from "@stores/dm.store";
import { voiceStore, type VoiceState } from "@stores/voice.store";
import { voiceText as t } from "../../i18n/voice";

export interface SharePickerDeckContext {
  /** The quality the picker starts with. */
  readonly quality: StreamQuality;
  /** Change source on a live share: the picker has no settings to arrange. */
  readonly sourceOnly?: boolean | undefined;
}

/** "to General · 3 in the room" for the call the user is in, or null outside one. */
export function roomLine(voice: VoiceState): string | null {
  const id = voice.currentChannelId;
  if (id === null) return null;
  const dm = dmStore.getState().channels.find((c) => c.channelId === id);
  const room =
    dm !== undefined
      ? dmDisplayName(dm)
      : (channelsStore.getState().channels.get(id)?.name ?? t("widget.channelFallback"));
  return t("picker.deck.room", { room, count: voice.voiceUsers.get(id)?.size ?? 0 });
}

/** A small Deck heading. */
function eyebrow(text: string): HTMLElement {
  return createElement("div", { class: "deck-eyebrow" }, text);
}

/** The title bar: "SCREEN SHARE / Choose what to share", where the share goes, and Esc. */
function decorateHeader(content: HTMLElement, own: Disposable): void {
  const header = content.querySelector<HTMLElement>(".modal-header");
  const title = content.querySelector(".modal-header h3");
  if (header === null || title === null) return;
  setText(title, t("picker.deck.title"));
  const roomText = createElement("span");
  const room = createElement("span", { class: "ssp-deck-room", "data-testid": "ssp-deck-room" });
  room.append(createIcon("volume-2", 12), roomText);
  const sync = (): void => {
    const line = roomLine(voiceStore.getState());
    room.hidden = line === null;
    setText(roomText, line ?? "");
  };
  sync();
  own.addCleanup(voiceStore.subscribe(sync));
  // The h3 names the dialog; the eyebrow over it is drawn only.
  const kicker = eyebrow(t("card.eyebrow"));
  kicker.setAttribute("aria-hidden", "true");
  header.prepend(kicker);
  header.append(room, keyChip(t("picker.deck.escKey")));
}

/** Show the checked source's picture large in `preview`, or its title when it has none. */
function showChecked(panel: HTMLElement, preview: HTMLElement): void {
  clearChildren(preview);
  const card = panel.querySelector<HTMLElement>('.ssp-source[aria-checked="true"]');
  if (card === null) return;
  const title = card.querySelector(".ssp-title")?.textContent ?? "";
  const src = card.querySelector(".ssp-thumb img")?.getAttribute("src") ?? null;
  if (src === null) {
    preview.append(createElement("span", { class: "ssp-deck-nothumb" }, title));
    return;
  }
  preview.append(
    createElement("img", { src, alt: "" }),
    createElement("span", { class: "ssp-deck-label" }, title),
  );
}

/** The list on the left, the large picture (and the settings) on the right. */
function splitBody(body: HTMLElement, panel: HTMLElement, own: Disposable): void {
  const list = createElement("div", { class: "ssp-deck-list" });
  const tabs = body.querySelector(".ssp-tabs");
  if (tabs !== null) list.append(tabs);
  list.append(panel);
  // The radio cards already name each source; the picture repeats it.
  const preview = createElement("div", {
    class: "ssp-deck-preview",
    "aria-hidden": "true",
    "data-testid": "ssp-deck-preview",
  });
  const main = createElement("div", { class: "ssp-deck-main" });
  main.append(preview);
  const options = body.querySelector(".ssp-options");
  if (options !== null) main.append(options);
  body.replaceChildren(list, main);
  showChecked(panel, preview);
  // The picker re-renders the cards on a tab switch and flips aria-checked on a pick.
  const watch = new MutationObserver(() => showChecked(panel, preview));
  watch.observe(panel, { childList: true, subtree: true, attributeFilter: ["aria-checked"] });
  own.addCleanup(() => watch.disconnect());
}

/**
 * Put the stream card's quality buttons in place of the picker's quality menu,
 * which they drive, so its handler still refreshes "Default (N fps)". They
 * load with the stream card; until then, or if that fails, the menu stays.
 */
async function swapInSegment(
  qualitySelect: HTMLSelectElement,
  quality: StreamQuality,
  own: Disposable,
): Promise<void> {
  const { createQualitySegment } = await import("./voiceWidget/qualitySegment");
  if (own.signal.aborted) return;
  const segment = createQualitySegment(
    (q) => {
      qualitySelect.value = q;
      qualitySelect.dispatchEvent(new Event("change"));
    },
    own.signal,
    "ssp-deck",
  );
  segment.set(quality);
  const hadFocus = document.activeElement === qualitySelect;
  qualitySelect.after(segment.el);
  // Hidden inline, which is what the dialog's focus trap reads.
  qualitySelect.style.display = "none";
  if (hadFocus) segment.el.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
}

/** Quality over the frame rate and the sound; the quality hint moves to the footer. */
function arrangeOptions(
  content: HTMLElement,
  options: HTMLElement,
  quality: StreamQuality,
  own: Disposable,
): void {
  const modeOpt = options.querySelector(".ssp-opt--wide");
  modeOpt?.remove();
  const [qualitySelect, fpsSelect] = options.querySelectorAll<HTMLSelectElement>("select");
  const qualityOpt = qualitySelect?.closest(".ssp-opt");
  if (qualitySelect === undefined || fpsSelect === undefined || qualityOpt == null) return;
  const qualityBlock = createElement("div", { class: "ssp-deck-field" });
  qualityBlock.append(eyebrow(t("card.quality")), qualitySelect);

  const fpsBlock = createElement("div", { class: "ssp-deck-field" });
  fpsBlock.append(eyebrow(t("picker.frameRate")), fpsSelect);
  const fps120Hint = qualityOpt.querySelector("#ssp-fps120-hint");
  if (fps120Hint !== null) fpsBlock.append(fps120Hint);
  const hint = qualityOpt.querySelector(".ssp-hint");
  if (hint !== null) content.querySelector(".modal-footer")?.prepend(hint);
  qualityOpt.remove();

  const row = createElement("div", { class: "ssp-deck-row" });
  row.append(fpsBlock);
  const sound = [...options.children];
  if (sound.length > 0) {
    const soundBlock = createElement("div", { class: "ssp-deck-field" });
    soundBlock.append(eyebrow(t("picker.deck.sound")), ...sound);
    row.append(soundBlock);
  }
  const fields: Element[] = [qualityBlock, row];
  if (modeOpt !== null) fields.unshift(modeOpt);
  options.replaceChildren(...fields);
  swapInSegment(qualitySelect, quality, own).catch(() => {
    // The stream card's chunk did not load: the quality menu stays, as in Classic.
  });
}

/**
 * Lay the picker's dialog `content` out the Deck way. Every listener ends with
 * the returned function, which the picker calls when it closes.
 */
export function decorateSharePicker(content: HTMLElement, ctx: SharePickerDeckContext): () => void {
  const own = new Disposable();
  content.classList.add("ssp-deck");
  decorateHeader(content, own);
  const body = content.querySelector<HTMLElement>(".modal-body");
  const panel = content.querySelector<HTMLElement>(".modal-body .ssp-sources");
  if (body !== null && panel !== null) {
    content.classList.add("ssp-deck--list");
    splitBody(body, panel, own);
  }
  const options = content.querySelector<HTMLElement>(".ssp-options");
  if (ctx.sourceOnly !== true && options !== null) {
    arrangeOptions(content, options, ctx.quality, own);
  }
  return () => own.destroy();
}
