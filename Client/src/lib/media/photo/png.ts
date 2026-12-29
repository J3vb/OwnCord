/**
 * A PNG without the place and the camera's data. It is a row of chunks, each
 * with a checksum.
 */
import { concat, fromText, view, type Bytes } from "./bytes";
import { onlyTurn } from "./exif";

// i18n-exempt: bytes of the file format, never rendered
export const PNG_SIGNATURE = "\x89PNG\r\n\x1a\n";

/**
 * Exif data, texts (XMP, a place, a camera, a program's notes), and who made and
 * changed the picture. None of it is drawn.
 */
const DETAILS: ReadonlySet<string> = new Set(["eXIf", "iTXt", "tEXt", "zTXt", "caBX"]);

/** CRC-32 (IEEE), for a few bytes. */
function checksum(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(name: string, data: Uint8Array): Uint8Array {
  const named = concat([fromText(name), data]);
  const out = new Uint8Array(named.length + 8);
  view(out).setUint32(0, data.length);
  out.set(named, 4);
  view(out).setUint32(named.length + 4, checksum(named));
  return out;
}

export function cleanPng(bytes: Bytes): Bytes {
  const v = view(bytes);
  let at = PNG_SIGNATURE.length;
  const out: Uint8Array[] = [bytes.subarray(0, at)];
  for (let name = ""; at + 4 <= bytes.length && name !== "IEND";) {
    const size = v.getUint32(at);
    // Its size, name, data and checksum.
    const next = Math.min(at + size + 12, bytes.length);
    name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (!DETAILS.has(name)) {
      out.push(bytes.subarray(at, next));
    } else if (name === "eXIf") {
      const turn = onlyTurn(bytes.subarray(at + 8, Math.min(at + 8 + size, bytes.length)));
      if (turn !== null) out.push(chunk("eXIf", turn));
    }
    at = next;
  }
  return concat(out);
}
