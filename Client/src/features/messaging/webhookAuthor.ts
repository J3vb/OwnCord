// How a webhook message's author is shown. The name is chosen by whatever
// posted, so it is only ever text; the picture is an uploaded server file,
// drawn through the avatar helper like any member's.
import type { AvatarSubject } from "@lib/ui/avatar";
import type { WebhookAuthor } from "@lib/types";

/** Longest name drawn, in code points; CSS clips what still overflows. */
export const WEBHOOK_NAME_MAX = 80;

// Control and bidi-override characters would reorder or hide the name.
const UNSAFE_CHARS = /[\p{Cc}‪-‮⁦-⁩]/gu;

/** The name to draw: control characters dropped, cut to WEBHOOK_NAME_MAX with an ellipsis. */
export function webhookName(author: WebhookAuthor): string {
  const clean = author.name.replace(UNSAFE_CHARS, "").trim();
  const points = Array.from(clean);
  return points.length > WEBHOOK_NAME_MAX
    ? `${points.slice(0, WEBHOOK_NAME_MAX - 1).join("")}…`
    : clean;
}

/** The server-relative URL of the picture, or null when the webhook has none. */
export function webhookAvatarUrl(author: WebhookAuthor): string | null {
  const id = author.avatar_id;
  return typeof id === "string" && id !== "" ? `/api/v1/files/${encodeURIComponent(id)}` : null;
}

/** What the avatar is drawn from: the picture when there is one, else the name's letter. */
export function webhookSubject(author: WebhookAuthor, fallbackName: string): AvatarSubject {
  const name = webhookName(author);
  return { username: name === "" ? fallbackName : name, avatar: webhookAvatarUrl(author) };
}

/** Stable key for the identity a row was drawn from, for in-place repaints. */
export function webhookAuthorKey(author: WebhookAuthor): string {
  return ["webhook", author.webhook_id ?? "", author.name, author.avatar_id ?? ""].join("\u0000");
}
