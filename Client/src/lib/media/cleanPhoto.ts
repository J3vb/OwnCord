/**
 * Takes the place, the camera's data and what else a camera adds out of a
 * photo before it goes up. The picture is not encoded again: its bytes stay as
 * they are, and so does the way it is turned. The work is in `photo/`, loaded
 * for the first photo. The Rust client (J3vb/OwnCord-GPUI,
 * `owncord_client::images::photo`) does the same.
 */

/** The largest photo that is cleaned: it is held in memory for it. */
const MAX_BYTES = 256 * 1024 * 1024;

/** Every photo format `photo/` knows starts with one of these, at that place. */
const STARTS: readonly (readonly [at: number, text: string])[] = [
  [0, "\xff\xd8\xff"],
  [0, "\x89PNG"],
  [8, "WEBP"],
  [4, "ftyp"],
];

/** `file` without that data, or `file` itself when it is no photo. */
export async function cleanPhoto(file: File): Promise<File> {
  if (file.size > MAX_BYTES) return file;
  const head = String.fromCharCode(...new Uint8Array(await file.slice(0, 256).arrayBuffer()));
  if (!STARTS.some(([at, text]) => head.startsWith(text, at))) return file;
  const { photoCleaner } = await import("./photo/photoCleaner");
  const clean = photoCleaner(Uint8Array.from(head, (c) => c.charCodeAt(0)));
  if (clean === null) return file;
  const cleaned = clean(new Uint8Array(await file.arrayBuffer()));
  return new File([cleaned], file.name, { type: file.type, lastModified: file.lastModified });
}
