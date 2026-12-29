/** How a photo is turned, the one thing of its Exif data that is kept. */
import { fromText, hasText, view, type Bytes } from "./bytes";

/** What stands before the data in a JPEG, and in some WebPs. */
export const EXIF_PREFIX = "Exif\0\0";

/** Exif data without anything in it. */
export const EMPTY_EXIF = "MM\0*\0\0\0\x08\0\0\0\0\0\0";

/** The tag that says how the picture is turned. */
const ORIENTATION = 0x0112;

/** 2 to 8; null when the picture stands as it is stored. */
function turnOf(bytes: Uint8Array): number | null {
  const data = hasText(bytes, 0, EXIF_PREFIX) ? bytes.subarray(EXIF_PREFIX.length) : bytes;
  const little = hasText(data, 0, "II*\0");
  if ((!little && !hasText(data, 0, "MM\0*")) || data.length < 8) return null;
  const v = view(data);
  const first = v.getUint32(4, little);
  if (first + 2 > data.length) return null;
  const count = v.getUint16(first, little);
  for (let n = 0; n < count; n++) {
    const at = first + 2 + n * 12;
    if (at + 10 > data.length) return null;
    if (v.getUint16(at, little) !== ORIENTATION) continue;
    const value = v.getUint16(at + 8, little);
    return value >= 2 && value <= 8 ? value : null;
  }
  return null;
}

/**
 * Exif data that says how the picture that has the Exif `data` is turned, and
 * nothing else; null when it stands as it is stored.
 */
export function onlyTurn(data: Uint8Array): Bytes | null {
  const turn = turnOf(data);
  if (turn === null) return null;
  const entry = `\x01\x12\0\x03\0\0\0\x01\0${String.fromCharCode(turn)}\0\0`;
  // i18n-exempt: bytes of the file format, never rendered
  return fromText(`MM\0*\0\0\0\x08\0\x01${entry}\0\0\0\0`);
}
