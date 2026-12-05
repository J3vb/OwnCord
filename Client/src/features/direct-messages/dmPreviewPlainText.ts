/**
 * A DM's last message as plain text, remembered by its text and the spoiler
 * label, so a redraw of the DM lists (a partner's presence, an unread, a
 * channel switch) parses only the messages that changed.
 */

import { registerSessionReset } from "@lib/net/sessionRegistry";
import { markdownToPlainText } from "@lib/text/markdown";

const MAX_ENTRIES = 256;
/** Least recently used first. */
const plainByText = new Map<string, string>();

/** `markdownToPlainText(text, spoilerLabel)`, from memory when this text was
 *  seen. Text holding a `<` token is parsed every time: a mention's name and a
 *  timestamp's wording can change while the text stays the same. */
export function dmPreviewPlainText(text: string, spoilerLabel: string): string {
  if (text.includes("<")) return markdownToPlainText(text, spoilerLabel);
  const key = `${spoilerLabel}\u0000${text}`;
  const known = plainByText.get(key);
  if (known !== undefined) {
    plainByText.delete(key);
    plainByText.set(key, known);
    return known;
  }
  const plain = markdownToPlainText(text, spoilerLabel);
  plainByText.set(key, plain);
  if (plainByText.size > MAX_ENTRIES) {
    const oldest = plainByText.keys().next().value;
    if (oldest !== undefined) plainByText.delete(oldest);
  }
  return plain;
}

/**
 * How many texts are remembered. For tests.
 * @public
 */
export function rememberedDmPreviews(): number {
  return plainByText.size;
}

void registerSessionReset("dm:preview-text", () => plainByText.clear(), { phase: "cache" }); // app-lifetime reset hook, registered at module load
