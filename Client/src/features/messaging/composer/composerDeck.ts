/**
 * The Command Deck parts of a composer: a tag naming the chat before the text
 * box ("#general", "@Ana") and a footer line with the keys that send. They are
 * created in every Deck composer and shown by CSS (deck-composer.css) only in
 * the main chat on a desktop, so a phone flip needs no redraw. The send button
 * takes the shared primary look, which the same stylesheet keeps to that chat.
 */
import { createElement, setText } from "@lib/dom";
import { keyChip } from "@lib/ui/keyChip";
import { channelsStore } from "@stores/channels.store";
import { dmDisplayName, dmStore } from "@stores/dm.store";
import { messagingText } from "../../../i18n/messaging";

/** The tag's text for `channelId`: "@name" for a DM, the name for a group,
 *  "#name" for a channel, and "" while neither store knows it. */
export function composerTagText(channelId: number): string {
  const dm = dmStore.getState().channels.find((c) => c.channelId === channelId);
  if (dm !== undefined) {
    const name = dmDisplayName(dm);
    return dm.isGroup ? name : messagingText("composer.deck.tagDm", { name });
  }
  const channel = channelsStore.getState().channels.get(channelId);
  return channel === undefined ? "" : messagingText("composer.deck.tag", { channel: channel.name });
}

function buildFooter(): HTMLDivElement {
  const keys = createElement("span", { "aria-hidden": "true" });
  keys.append(
    keyChip(messagingText("composer.deck.enter")),
    createElement("span", {}, messagingText("composer.deck.send")),
    keyChip(messagingText("composer.deck.shiftEnter")),
    createElement("span", {}, messagingText("composer.deck.newLine")),
  );
  const footer = createElement("div", { class: "composer-keys" });
  footer.append(
    keys,
    createElement("span", { class: "sr-only" }, messagingText("composer.deck.keys")),
  );
  return footer;
}

/**
 * Adds the tag before `textarea` and the footer at the end of `wrap`, and
 * gives `wrap`'s send button the primary look. The tag follows the stores
 * (a rename, a DM that loads late) until `signal` aborts.
 */
export function addComposerDeck(
  wrap: HTMLElement,
  textarea: HTMLElement,
  channelId: number,
  signal: AbortSignal,
): void {
  if (signal.aborted || !wrap.contains(textarea)) return;
  const tag = createElement("span", { class: "composer-tag", "data-testid": "composer-tag" });
  const refresh = (): void => {
    const text = composerTagText(channelId);
    setText(tag, text);
    tag.hidden = text === "";
  };
  refresh();
  textarea.before(tag);
  wrap.append(buildFooter());
  wrap.querySelector(".send-btn")?.classList.add("btn-primary");
  const stops = [channelsStore.subscribe(refresh), dmStore.subscribe(refresh)];
  signal.addEventListener("abort", () => stops.forEach((stop) => stop()), { once: true });
}
