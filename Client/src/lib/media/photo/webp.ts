/**
 * A WebP without the place and the camera's data. It is a row of chunks in one
 * that holds them all.
 */
import { concat, fromText, view, type Bytes } from "./bytes";
import { onlyTurn } from "./exif";

/** What the first chunk (`VP8X`) says is in the file. */
const HAS_EXIF = 0x08;
const HAS_XMP = 0x04;

export function cleanWebp(whole: Bytes): Bytes {
  const stated = view(whole).getUint32(4, true) + 8;
  // Nothing after it belongs to the picture.
  const bytes = whole.subarray(0, Math.max(stated, 12));
  const v = view(bytes);
  const out: Uint8Array[] = [bytes.slice(0, 12)];
  let flagged: Uint8Array | null = null;
  let turned = false;
  let at = 12;
  while (at + 4 <= bytes.length) {
    const name = String.fromCharCode(...bytes.subarray(at, at + 4));
    const size = at + 8 <= bytes.length ? v.getUint32(at + 4, true) : 0;
    const next = Math.min(at + 8 + size + (size & 1), bytes.length);
    const chunk = bytes.slice(at, next);
    at = next;
    if (name === "EXIF") {
      const turn = turned ? null : onlyTurn(chunk.subarray(8));
      if (turn === null) continue;
      out.push(fromText("EXIF\x1a\0\0\0"), turn);
      turned = true;
    } else if (name !== "XMP " && name !== "C2PA") {
      if (name === "VP8X" && chunk.length > 8) flagged = chunk;
      out.push(chunk);
    }
  }
  if (flagged !== null) flagged[8]! &= ~(HAS_XMP | (turned ? 0 : HAS_EXIF));
  const clean = concat(out);
  // A file that is cut off keeps stating the size it should have.
  view(clean).setUint32(4, clean.length - 8 + (Math.max(stated, 12) - bytes.length), true);
  return clean;
}
