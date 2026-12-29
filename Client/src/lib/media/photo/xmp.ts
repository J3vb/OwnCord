/**
 * What is kept of a photo's XMP text: how to show its bright parts on a screen
 * that can (its HDR gain map).
 */

/** The prefixes that describe a gain map, as the makers of these photos write them. */
// i18n-exempt: names in the file format, never rendered
const GAIN_MAP: ReadonlySet<string> = new Set(["hdrgm", "HDRGainMap", "Item"]);

/** A value that is short and a number, a size or a plain word. */
const PLAIN = /^[a-z0-9+\-.,/\s]{0,64}$/i;

const NAME = /[\w:.-]*/y;
const ADDRESS = /^[!-~]*$/;

function nameAt(text: string, at: number): string {
  NAME.lastIndex = at;
  return NAME.exec(text)?.[0] ?? "";
}

function prefixOf(name: string): string {
  return name.split(":", 1)[0] ?? "";
}

/** Where the tag that opens at `open` ends: a `>` outside quotes. -1: nowhere. */
function tagEnd(text: string, open: number): number {
  let quote = "";
  for (let at = open; at < text.length; at++) {
    const c = text[at]!;
    if (quote !== "") {
      if (c === quote) quote = "";
    } else if (c === ">") return at;
    else if (c === '"' || c === "'") quote = c;
  }
  return -1;
}

/** Whether an attribute is about the gain map, or the text is no XMP without it. */
function isKept(name: string, value: string): boolean {
  const prefix = prefixOf(name);
  if (prefix === "xmlns") return ADDRESS.test(value);
  if (prefix === "rdf") return value === "" || (name === "rdf:parseType" && PLAIN.test(value));
  return GAIN_MAP.has(prefix) && PLAIN.test(value);
}

type Keep = (from: number, to: number) => void;

function keepAttributes(text: string, from: number, end: number, keep: Keep): void {
  let at = from;
  while (at < end) {
    const name = nameAt(text, at);
    if (name === "") {
      at++;
      continue;
    }
    const rest = text.slice(at + name.length, end);
    const open = rest.search(/["']/);
    const close = open < 0 ? -1 : rest.indexOf(rest[open]!, open + 1);
    if (close < 0) return;
    const next = at + name.length + close + 1;
    if (isKept(name, rest.slice(open + 1, close))) keep(at, next);
    at = next;
  }
}

/**
 * `bytes` with spaces over all that does not describe a gain map. It keeps its
 * length: a file can state where things are.
 */
export function onlyGainMap(bytes: Uint8Array): Uint8Array {
  // A character for each byte; what is kept is ASCII.
  const text = new TextDecoder("latin1").decode(bytes);
  const out = new Uint8Array(bytes.length).fill(0x20);
  const keep: Keep = (from, to) => out.set(bytes.subarray(from, to), from);
  let at = 0;
  // Whether the text at `at` belongs to an element about the gain map.
  let described = false;
  for (;;) {
    const open = text.indexOf("<", at);
    const end = open < 0 ? -1 : tagEnd(text, open);
    if (open >= 0 && described && PLAIN.test(text.slice(at, open))) keep(at, open);
    if (end < 0) return out;
    at = end + 1;
    if (text[open + 1] === "!" || text[open + 1] === "?") continue;
    const closes = text[open + 1] === "/";
    const nameAtTag = open + (closes ? 2 : 1);
    const name = nameAt(text, nameAtTag);
    keep(open, nameAtTag + name.length);
    keepAttributes(text, nameAtTag + name.length, end, keep);
    const alone = text[end - 1] === "/";
    keep(alone ? end - 1 : end, end + 1);
    const prefix = prefixOf(name);
    if (prefix !== "rdf") described = !closes && !alone && GAIN_MAP.has(prefix);
  }
}
