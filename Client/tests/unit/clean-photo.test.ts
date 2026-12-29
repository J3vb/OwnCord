import { deflateSync, crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import { cleanPhoto } from "../../src/lib/media/cleanPhoto";

// Every byte string here is one character for each byte.

/** Stands for a place or a camera's data: none of it may be left. */
const PLACE = "PLACE";
const PREFIX = "Exif\0\0";
const XMP = "http://ns.adobe.com/xap/1.0/\0";

const bin = (bytes: Uint8Array): string => Buffer.from(bytes).toString("latin1");
const u16 = (n: number): string => String.fromCharCode(n >> 8, n & 0xff);
const u32 = (n: number): string => u16(n >>> 16) + u16(n & 0xffff);
const le32 = (n: number): string => [...u32(n)].toReversed().join("");

const fileOf = (text: string, name = "photo.jpg"): File =>
  new File([Uint8Array.from(text, (c) => c.charCodeAt(0))], name, { type: "image/x-test" });

async function clean(text: string): Promise<string> {
  return bin(new Uint8Array(await (await cleanPhoto(fileOf(text))).arrayBuffer()));
}

/** Exif data with a turn and a place. */
const exif = (turn: number): string =>
  "II*\0\x08\0\0\0\x02\0\x0f\x01\x02\0\x05\0\0\0\x26\0\0\0" +
  `\x12\x01\x03\0\x01\0\0\0${String.fromCharCode(turn)}\0\0\0\0\0\0\0${PLACE}`;

/** The same turn and nothing else, as it is written. */
const onlyTurn = (turn: number): string =>
  `MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0${String.fromCharCode(turn)}\0\0\0\0\0\0`;

const segment = (code: number, body: string): string =>
  `\xff${String.fromCharCode(code)}${u16(body.length + 2)}${body}`;

const JFIF = segment(0xe0, "JFIF\0\x01\x01\0\0\x01\0\x01\0\0");
const ICC = segment(0xe2, "ICC_PROFILE\0colours");
const ADOBE = segment(0xee, "Adobe\0d\0\0\0\0\0");
/** Tables and two scans, with an FF of the picture, a restart and a fill byte. */
const PICTURE =
  segment(0xdb, "table") +
  segment(0xda, "scan") +
  "ab\xff\0cd\xff\xd0ef\xff" +
  segment(0xda, "more") +
  "gh\xff\xd9";

const jpeg = (...segments: string[]): string =>
  `\xff\xd8${JFIF}${segments.join("")}${ICC}${ADOBE}${PICTURE}`;

const chunk = (name: string, data: string): string => {
  const sum = crc32(Buffer.from(name + data, "latin1"));
  return u32(data.length) + name + data + u32(sum);
};

const png = (chunks: string): string =>
  "\x89PNG\r\n\x1a\n" +
  chunk("IHDR", `${u32(1)}${u32(1)}\x08\x02\0\0\0`) +
  chunk("pHYs", "\0\0\x0b\x13\0\0\x0b\x13\x01") +
  chunks +
  chunk("IDAT", bin(deflateSync(Buffer.from([0, 1, 2, 3])))) +
  chunk("IEND", "");

const riffChunk = (name: string, data: string): string =>
  name + le32(data.length) + data + (data.length % 2 ? "\0" : "");

const webp = (flags: number, more: string): string => {
  const body =
    "WEBP" +
    riffChunk("VP8X", `${String.fromCharCode(flags)}\0\0\0\x1f\0\0\x0f\0\0`) +
    riffChunk("ICCP", "colours") +
    riffChunk("VP8L", "picture") +
    more;
  return `RIFF${le32(body.length)}${body}`;
};

const box = (name: string, ...parts: string[]): string => {
  const body = parts.join("");
  return u32(body.length + 8) + name + body;
};

const heicItems = (at: number, items: readonly string[]): string => {
  let from = at;
  const places = items.map((item, n) => {
    const place = `${u16(n + 1)}\0\0${u16(1)}${u32(from)}${u32(item.length)}`;
    from += item.length;
    return place;
  });
  return box("iloc", `\0\0\0\0\x44\0${u16(items.length)}`, ...places);
};

/** A HEIC whose items are a picture, Exif data and XMP text, in that order. */
const heic = (...items: [string, string, string]): string => {
  const info = (id: number, kind: string): string => box("infe", `\x02\0\0\0${u16(id)}\0\0${kind}`);
  const infos = box(
    "iinf",
    `\0\0\0\0${u16(3)}`,
    info(1, "hvc1\0"),
    info(2, "Exif\0"),
    info(3, "mime\0application/rdf+xml\0"),
  );
  const kind = box("ftyp", "heic\0\0\0\0mif1heic");
  const start = kind.length + 12 + infos.length + heicItems(0, items).length + 8;
  return kind + box("meta", "\0\0\0\0", infos, heicItems(start, items)) + box("mdat", ...items);
};

const user = box("udta", PLACE);

/** Photos with a place wherever a camera or a program puts one, and what must be left of them. */
const photos: Record<string, readonly [photo: string, left: string]> = {
  jpeg: [
    jpeg(
      segment(0xe1, PREFIX + exif(6)),
      segment(0xe1, XMP + PLACE),
      segment(0xe1, `http://ns.adobe.com/xmp/extension/\0${PLACE}`),
      segment(0xe2, `FPXR\0${PLACE}`),
      segment(0xe6, `GoPro\0${PLACE}`),
      segment(0xed, `Photoshop 3.0\0${PLACE}`),
      segment(0xfe, PLACE),
    ) + box("moov", PLACE),
    jpeg(segment(0xe1, PREFIX + onlyTurn(6))),
  ],
  png: [
    png(
      chunk("eXIf", exif(6)) +
        chunk("iTXt", `XML:com.adobe.xmp\0\0\0\0\0${PLACE}`) +
        chunk("zTXt", `Raw profile type exif\0\0${PLACE}`) +
        chunk("tEXt", `GPSLatitude\0${PLACE}`) +
        chunk("caBX", PLACE),
    ) + PLACE,
    png(chunk("eXIf", onlyTurn(6))),
  ],
  webp: [
    webp(0x2c, riffChunk("EXIF", exif(6)) + riffChunk("XMP ", PLACE) + riffChunk("C2PA", PLACE)) +
      PLACE,
    webp(0x28, riffChunk("EXIF", onlyTurn(6))),
  ],
  heic: [
    heic("picture", `\0\0\0\0${exif(6)}`, `<x>${PLACE}</x>`) +
      box("mpvd", PLACE) +
      box("moov", user, box("trak", user)),
    heic("picture", "\0\0\0\0MM\0*\0\0\0\x08".padEnd(exif(6).length + 4, "\0"), "<x>     </x>") +
      box("free", "\0".repeat(5)) +
      box("moov", box("free", "\0".repeat(5)), box("trak", box("free", "\0".repeat(5)))),
  ],
};

describe("cleanPhoto", () => {
  it.each(Object.entries(photos))(
    "takes every place out of a %s and leaves the picture as it is",
    async (_name, [photo, left]) => {
      expect(photo).toContain(PLACE);
      expect(await clean(photo)).toBe(left);
      expect(await clean(left)).toBe(left);
    },
  );

  it("keeps the name and the type of the file", async () => {
    const cleaned = await cleanPhoto(fileOf(photos.png![0], "SPOILER_a.png"));
    expect(cleaned.name).toBe("SPOILER_a.png");
    expect(cleaned.type).toBe("image/x-test");
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9])("keeps a photo turned as it is (%i)", async (turn) => {
    const turned = turn > 1 && turn < 9;
    expect(await clean(jpeg(segment(0xe1, PREFIX + exif(turn))))).toBe(
      turned ? jpeg(segment(0xe1, PREFIX + onlyTurn(turn))) : jpeg(),
    );
    expect(await clean(png(chunk("eXIf", exif(turn))))).toBe(
      png(turned ? chunk("eXIf", onlyTurn(turn)) : ""),
    );
    expect(await clean(webp(0x08, riffChunk("EXIF", PREFIX + exif(turn))))).toBe(
      turned ? webp(0x08, riffChunk("EXIF", onlyTurn(turn))) : webp(0, ""),
    );
  });

  it.each(Object.entries(photos))(
    "cleans a %s that is cut off as far as it goes",
    async (_name, [photo]) => {
      for (let end = 24; end < photo.length; end++) {
        const cleaned = await clean(photo.slice(0, end));
        expect(cleaned).not.toContain(PLACE);
        expect(cleaned.length).toBeLessThanOrEqual(end);
      }
    },
    20_000,
  );

  it("keeps the bright parts of an HDR photo, and their place in the file", async () => {
    const gain = (more: string): string =>
      "<?xpacket begin='' id='PLACE'?><x:xmpmeta xmlns:x='adobe:ns:meta/' x:xmptk='PLACE,'>" +
      "<rdf:Description xmlns:hdrgm='http://ns.adobe.com/hdr-gain-map/1.0/' rdf:about='' " +
      `hdrgm:Version='1.0' tiff:Model='PLACE' exif:GPSLatitude='51.5'>${more}` +
      "<hdrgm:GainMapMax><rdf:Seq><rdf:li>2.5</rdf:li></rdf:Seq></hdrgm:GainMapMax>" +
      "<exif:GPSLongitude>4.25</exif:GPSLongitude></rdf:Description></x:xmpmeta>";
    const item = "<Container:Item Item:Semantic='GainMap' Item:Length='640'/>";
    const index = segment(0xe2, "MPF\0index");
    const first = jpeg(
      segment(0xe1, PREFIX + exif(6)),
      segment(0xe1, XMP + gain(item)),
      index,
      segment(0xfe, PLACE),
    );
    const second = jpeg(segment(0xe1, XMP + gain("")));
    const cleaned = await clean(`${first}\0\0\0\0\0${second}video ${PLACE}`);

    // The index states where the second picture is: it did not move.
    const at = first.length + 5;
    expect(cleaned).toHaveLength(at + second.length);
    expect(cleaned.slice(at, at + 2)).toBe("\xff\xd8");
    expect(cleaned).toContain(index);
    expect(cleaned).toContain(item);
    expect(cleaned).toContain(PREFIX + onlyTurn(6));
    for (const gone of [PLACE, "51.5", "4.25"]) expect(cleaned).not.toContain(gone);
    for (const picture of [cleaned.slice(0, at), cleaned.slice(at)]) {
      expect(picture).toContain("hdrgm:Version='1.0'");
      expect(picture).toContain("<hdrgm:GainMapMax><rdf:Seq><rdf:li>2.5</rdf:li>");
      expect(picture).toContain(PICTURE);
    }
  });

  it("gives any other file back as it is", async () => {
    const video = box("ftyp", "isom\0\0\0\0isommp42");
    for (const other of ["", "GIF89a", "%PDF-1.7", "RIFF\x04\0\0\0WAVE", "AAAAAAAAWEBP", video]) {
      const file = fileOf(other + PLACE);
      expect(await cleanPhoto(file)).toBe(file);
    }
  });
});
