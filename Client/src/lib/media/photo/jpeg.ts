/**
 * A JPEG without what its camera added. It is a row of segments; those that the
 * picture needs are kept, by name.
 */
import { concat, fromText, hasText, view, type Bytes } from "./bytes";
import { EXIF_PREFIX, onlyTurn } from "./exif";
import { onlyGainMap } from "./xmp";

/** What an XMP segment starts with. */
const XMP = "http://ns.adobe.com/xap/1.0/\0";

/** The index of the pictures that follow the first one in the file. */
const INDEX = "MPF\0";

const END = 0xd9;
const SCAN = 0xda;
const APP1 = 0xe1;
const APP2 = 0xe2;

/** Application segments (APP0 to APP15) that say how the picture is shown. */
const NEEDED: Readonly<Record<number, readonly string[]>> = {
  0xe0: ["JFIF\0", "JFXX\0"],
  0xe2: ["ICC_PROFILE\0", INDEX, "urn:iso:std:iso:ts:21496:-1\0"],
  // i18n-exempt: bytes of the file format, never rendered
  0xee: ["Adobe"],
};
const COMMENT = 0xfe;

interface Segment {
  readonly at: number;
  readonly code: number;
  /** Null for a marker without a segment. Cut off where the file ends. */
  readonly body: Uint8Array | null;
  readonly end: number;
}

/**
 * The first marker from `from` on. What stands before it is picture data: a 0
 * after FF stands for FF there, and a second FF fills up.
 */
function segmentFrom(bytes: Uint8Array, from: number): Segment | null {
  let at = bytes.indexOf(0xff, from);
  while (at >= 0 && (bytes[at + 1] === 0 || bytes[at + 1] === 0xff)) {
    at = bytes.indexOf(0xff, at + 1);
  }
  const code = at < 0 ? undefined : bytes[at + 1];
  if (code === undefined) return null;
  const alone = code === 0x01 || (code >= 0xd0 && code <= END) || at + 4 > bytes.length;
  const size = alone ? 0 : view(bytes).getUint16(at + 2);
  if (size < 2) return { at, code, body: null, end: at + 2 };
  const end = Math.min(at + 2 + size, bytes.length);
  return { at, code, body: bytes.subarray(at + 4, end), end };
}

/** Whether the file states where further pictures are, such as an HDR gain map. */
function hasIndex(bytes: Uint8Array): boolean {
  let s = segmentFrom(bytes, 2);
  while (s !== null && s.code !== SCAN && s.code !== END) {
    if (s.code === APP2 && s.body !== null && hasText(s.body, 0, INDEX)) return true;
    s = segmentFrom(bytes, s.end);
  }
  return false;
}

function isNeeded(code: number, body: Uint8Array): boolean {
  if (code === COMMENT) return false;
  if (code < 0xe0 || code > 0xef) return true;
  return NEEDED[code]?.some((name) => hasText(body, 0, name)) ?? false;
}

/** The picture at the start of `bytes`, written to `out`. */
class Picture {
  private turned = false;

  /**
   * `indexed`: a segment that goes keeps its room, so that the index stays
   * right.
   */
  constructor(
    private readonly bytes: Uint8Array,
    private readonly indexed: boolean,
    private readonly out: Uint8Array[],
  ) {}

  /** Gives its length. */
  write(): number {
    const { bytes, out } = this;
    out.push(bytes.subarray(0, 2));
    let at = 2;
    for (let s = segmentFrom(bytes, at); s !== null; s = segmentFrom(bytes, at)) {
      out.push(bytes.subarray(at, s.at));
      at = s.end;
      if (s.body === null || isNeeded(s.code, s.body)) out.push(bytes.subarray(s.at, s.end));
      else this.replace(s, s.body);
      if (s.code === END) return at;
    }
    // It ends too early.
    out.push(bytes.subarray(at));
    return bytes.length;
  }

  private replace(s: Segment, body: Uint8Array): void {
    let left = this.leftOf(s.code, body);
    if (this.indexed) {
      const padded = new Uint8Array(body.length);
      padded.set(left.subarray(0, body.length));
      left = padded;
    } else if (left.length === 0) return;
    const size = left.length + 2;
    this.out.push(Uint8Array.of(0xff, s.code, size >> 8, size & 0xff), left);
  }

  private leftOf(code: number, body: Uint8Array): Uint8Array {
    if (code !== APP1) return new Uint8Array();
    if (!this.turned && hasText(body, 0, EXIF_PREFIX)) {
      this.turned = true;
      const turn = onlyTurn(body);
      if (turn !== null) return concat([fromText(EXIF_PREFIX), turn]);
    }
    if (this.indexed && hasText(body, 0, XMP)) {
      return concat([fromText(XMP), onlyGainMap(body.subarray(XMP.length))]);
    }
    return new Uint8Array();
  }
}

export function cleanJpeg(bytes: Bytes): Bytes {
  const indexed = hasIndex(bytes);
  const out: Uint8Array[] = [];
  let at = new Picture(bytes, indexed, out).write();
  // The pictures of the index follow, sometimes after zeros. What else follows
  // (a phone's short video of the moment) is left out.
  if (!indexed) return concat(out);
  for (;;) {
    let next = at;
    while (bytes[next] === 0) next++;
    if (!hasText(bytes, next, "\xff\xd8")) return concat(out);
    out.push(bytes.subarray(at, next));
    at = next + new Picture(bytes.subarray(next), true, out).write();
  }
}
