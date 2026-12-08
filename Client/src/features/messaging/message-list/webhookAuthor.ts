// DOM for a webhook message's author: its picture or a letter avatar, a
// plain-text name and a "BOT" tag. None of it is a control: a webhook has no
// profile to open, no one to mention and no one to message.
import { createElement } from "@lib/dom";
import type { WebhookAuthor } from "@lib/types";
import { webhookName, webhookSubject } from "../webhookAuthor";
import { messagingText } from "../../../i18n/messaging";
import { createAvatarElement, pickAvatarColor } from "../../profiles/avatar";

/** The name as drawn: the poster's, or a stand-in when it is blank. */
export function webhookDisplayName(author: WebhookAuthor): string {
  const name = webhookName(author);
  return name === "" ? messagingText("webhook.unknownName") : name;
}

/** The webhook's picture, or the first letter of its name when it has none. */
export function createWebhookAvatar(author: WebhookAuthor, className: string): HTMLDivElement {
  const subject = webhookSubject(author, messagingText("webhook.unknownName"));
  return createAvatarElement(subject, {
    className,
    background: pickAvatarColor(subject.username),
    decorative: true,
  });
}

/** The name, as text. */
export function createWebhookName(author: WebhookAuthor, className: string): HTMLSpanElement {
  const text = webhookDisplayName(author);
  const name = createElement("span", { class: `${className} imported-name`, title: text });
  name.textContent = text;
  return name;
}

/** The small "BOT" label shown beside the name. */
export function createWebhookTag(): HTMLSpanElement {
  const tag = createElement("span", {
    class: "imported-tag webhook-tag",
    title: messagingText("webhook.tagTitle"),
  });
  tag.textContent = messagingText("webhook.tag");
  return tag;
}
