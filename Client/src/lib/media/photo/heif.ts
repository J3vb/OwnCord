/**
 * A HEIC or AVIF without the place and the camera's data. It is a tree of boxes
 * that state where the parts of the picture are in the file, so the data is
 * written over and nothing moves. How the picture is turned is not in its Exif
 * data.
 */
import { fromText, hasText, type Bytes } from "./bytes";
import { EMPTY_EXIF } from "./exif";
import { onlyGainMap } from "./xmp";

/** The kinds of file (brands) that hold a picture in this form. */
const BRANDS: ReadonlySet<string> = new Set(
  "heic heix heim heis hevc hevx mif1 msf1 avif avis".split(" "),
);

/**
 * The outer boxes a picture is made of. Others hold a phone's short video of
 * the moment, or who made the picture.
 */
// i18n-exempt: bytes of the file format, never rendered
const OUTER: ReadonlySet<string> = new Set("ftyp meta mdat moov moof mfra free skip".split(" "));

interface Box {
  readonly name: string;
  readonly nameAt: number;
  readonly start: number;
  readonly end: number;
}

function textAt(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + 4));
}

/** Reads the fields of a box, one after the other. Past the end they are NaN. */
class Fields {
  constructor(
    private readonly bytes: Uint8Array,
    public at: number,
    private readonly end = bytes.length,
  ) {}

  /** The next number, of `size` bytes: 0 when it has none. */
  number(size: number): number {
    const from = this.at;
    this.at += size;
    if (this.at > this.end) return Number.NaN;
    let n = 0;
    for (const b of this.bytes.subarray(from, this.at)) n = n * 256 + b;
    return n;
  }
}

/** The boxes from `from` to `to`. */
function boxesIn(bytes: Uint8Array, from: number, to: number): Box[] {
  const all: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    const f = new Fields(bytes, at, to);
    let size = f.number(4);
    f.at += 4;
    if (size === 1) size = f.number(8);
    // 0: up to the end.
    else if (size === 0) size = to - at;
    const end = Math.min(at + size, to);
    if (!(end >= f.at)) break;
    all.push({ name: textAt(bytes, at + 4), nameAt: at + 4, start: f.at, end });
    at = end;
  }
  return all;
}

export function isHeif(head: Uint8Array): boolean {
  const first = boxesIn(head, 0, head.length)[0];
  if (first?.name !== "ftyp") return false;
  for (let at = first.start; at + 4 <= first.end; at += 4) {
    if (BRANDS.has(textAt(head, at))) return true;
  }
  return false;
}

/** Makes the box free space. */
function empty(box: Box, out: Uint8Array): void {
  out.set(fromText("free"), box.nameAt);
  out.fill(0, box.start, box.end);
}

type Kind = "exif" | "xmp";

/** What an entry of the item list describes; null when it is the picture. */
function detailOf(bytes: Uint8Array, entry: Box): [item: number, kind: Kind] | null {
  const f = new Fields(bytes, entry.start + 4, entry.end);
  const item = f.number((bytes[entry.start] ?? 0) > 2 ? 4 : 2);
  const type = f.at + 2;
  // i18n-exempt: bytes of the file format, never rendered
  if (hasText(bytes, type, "Exif")) return [item, "exif"];
  if (!hasText(bytes, type, "mime")) return null;
  // Its name, then the kind of its content, each ended by a 0.
  const content = bytes.indexOf(0, type + 4) + 1;
  return hasText(bytes, content, "application/rdf+xml\0") ? [item, "xmp"] : null;
}

function detailItems(bytes: Uint8Array, infos: Box): Map<number, Kind> {
  const first = infos.start + ((bytes[infos.start] ?? 0) > 0 ? 8 : 6);
  const details = boxesIn(bytes, first, infos.end).map((entry) => detailOf(bytes, entry));
  return new Map(details.filter((d) => d !== null));
}

type Range = readonly [from: number, to: number];

/** Calls `each` with every item and where its data is. */
function eachItem(
  bytes: Uint8Array,
  places: Box,
  data: Range,
  each: (item: number, found: Range[]) => void,
): void {
  const version = bytes[places.start] ?? 0;
  const f = new Fields(bytes, places.start + 4, places.end);
  const sizes = f.number(2);
  const [offsetSize, lengthSize, baseSize, last] = [12, 8, 4, 0].map((n) => (sizes >> n) & 0xf);
  const indexSize = version > 0 ? last! : 0;
  const wide = version > 1 ? 4 : 2;
  for (let items = f.number(wide); items > 0; items--) {
    const item = f.number(wide);
    const method = version > 0 ? f.number(2) & 0xf : 0;
    f.at += 2;
    const base = f.number(baseSize!);
    const room = ([[0, bytes.length], data] as const)[method] ?? [0, 0];
    const found: Range[] = [];
    for (let parts = f.number(2); parts > 0; parts--) {
      f.at += indexSize;
      const from = room[0] + base + f.number(offsetSize!);
      const length = f.number(lengthSize!);
      if (Number.isNaN(length)) return;
      // 0: all there is.
      found.push([from, length === 0 ? room[1] : Math.min(from + length, room[1])]);
    }
    if (f.at > places.end) return;
    each(item, found);
  }
}

function writeOver(kind: Kind, places: readonly Range[], out: Uint8Array): void {
  const [first] = places;
  if (first === undefined) return;
  if (kind === "xmp") {
    const kept = places.length === 1 ? onlyGainMap(out.subarray(...first)) : null;
    for (const place of places) out.fill(0x20, ...place);
    if (kept !== null && first[0] < first[1]) out.set(kept, first[0]);
    return;
  }
  for (const place of places) out.fill(0, ...place);
  // Four zeros before it say that it starts right after them.
  if (first[1] - first[0] >= EMPTY_EXIF.length + 4) out.set(fromText(EMPTY_EXIF), first[0] + 4);
}

function cleanMeta(bytes: Uint8Array, meta: Box, out: Uint8Array): void {
  const inner = boxesIn(bytes, meta.start + 4, meta.end);
  const box = (name: string): Box | undefined => inner.find((b) => b.name === name);
  const infos = box("iinf");
  const places = box("iloc");
  if (infos === undefined || places === undefined) return;
  const kinds = detailItems(bytes, infos);
  const data = box("idat");
  eachItem(bytes, places, [data?.start ?? 0, data?.end ?? 0], (item, found) => {
    const kind = kinds.get(item);
    if (kind !== undefined) writeOver(kind, found, out);
  });
}

/**
 * A picture that moves has the boxes of a video, with what its camera added in
 * those named here.
 */
function cleanMovie(bytes: Uint8Array, movie: Box, out: Uint8Array): void {
  const inner = boxesIn(bytes, movie.start, movie.end);
  const tracks = inner.filter((b) => b.name === "trak");
  for (const box of [inner, ...tracks.map((t) => boxesIn(bytes, t.start, t.end))].flat()) {
    if (["udta", "meta", "uuid"].includes(box.name)) empty(box, out);
  }
}

export function cleanHeif(bytes: Bytes): Bytes {
  const out = bytes.slice();
  for (const box of boxesIn(bytes, 0, bytes.length)) {
    if (box.name === "meta") cleanMeta(bytes, box, out);
    else if (box.name === "moov") cleanMovie(bytes, box, out);
    else if (!OUTER.has(box.name)) empty(box, out);
  }
  return out;
}
