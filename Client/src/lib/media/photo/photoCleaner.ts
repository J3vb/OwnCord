/**
 * Picks how a photo is cleaned, by its first bytes. This folder is one lazy
 * chunk: it imports nothing from the start of the app, which would split that.
 */
import { hasText, type Bytes } from "./bytes";
import { cleanHeif, isHeif } from "./heif";
import { cleanJpeg } from "./jpeg";
import { cleanPng, PNG_SIGNATURE } from "./png";
import { cleanWebp } from "./webp";

/** How the photo that starts with `head` is cleaned; null for another file. */
export function photoCleaner(head: Bytes): ((bytes: Bytes) => Bytes) | null {
  if (hasText(head, 0, "\xff\xd8\xff")) return cleanJpeg;
  if (hasText(head, 0, PNG_SIGNATURE)) return cleanPng;
  if (hasText(head, 0, "RIFF") && hasText(head, 8, "WEBP")) return cleanWebp;
  return isHeif(head) ? cleanHeif : null;
}
