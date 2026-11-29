/**
 * The terms a message row's height estimate adds up: the text lines it wraps
 * to, and the boxes its attachments, image mosaic and inline images reserve.
 * The density a list is drawn in chooses the inputs (listDensity.ts).
 */
import {
  isAudioMime,
  isGalleryImage,
  isImageMime,
  isVideoAttachment,
  resolveServerUrl,
  thumbnailUrl,
} from "../content/attachments";
import {
  ATTACHMENT_BOX_MAX_H,
  fitImageBox,
  getImageBox,
  type ImageBox,
} from "../content/imageSizes";
import { extractUrls, isDirectImageUrl } from "../content/media";
import type { Message } from "@stores/messages.store";

/** A message line: `.msg-text` is 1.45 x 15 px; the header line shares the
 *  first row's 44 px minimum with it. */
export const TEXT_LINE_HEIGHT = 22;
/** Average glyph width of the message font, in px (a proportional sans). */
export const AVERAGE_CHAR_WIDTH = 7.5;
/** Width of `.messages-container` assumed before a real one is measured, and
 *  what the row padding (`--message-content-left/right`) takes from it. */
export const DEFAULT_LIST_WIDTH = 900;
export const ROW_HORIZONTAL_PADDING = 120;
/** Margin above an inline image or attachment box. */
const MEDIA_MARGIN = 4;

/** Rows of text a message fills in a text column `textWidth` wide: each
 *  source line wraps at the characters of `charWidth` that fit; an empty line
 *  still takes one. */
export function estimateTextLines(content: string, textWidth: number, charWidth: number): number {
  const perLine = Math.max(8, Math.floor(Math.max(textWidth, 0) / charWidth));
  let lines = 0;
  for (const line of content.split("\n")) lines += Math.max(1, Math.ceil(line.length / perLine));
  return lines;
}

/** An image box the list already knows: the server's dimensions, else the
 *  size remembered for its URL; undefined when neither exists. */
function knownAttachmentBox(att: Message["attachments"][number]): ImageBox | undefined {
  if (att.width != null && att.height != null) {
    const box = fitImageBox(att.width, att.height, ATTACHMENT_BOX_MAX_H);
    if (box !== null) return box;
  }
  return getImageBox(thumbnailUrl(resolveServerUrl(att.url), att.mime));
}

/** `box`'s height in a column at most `mediaCap` wide: it shrinks with the
 *  column (max-width 100%), keeping its ratio. */
function cappedHeight(box: ImageBox, mediaCap: number): number {
  return Math.round(box.h * Math.min(1, mediaCap / box.w));
}

/** A YouTube card (`.msg-embed-youtube`, 420 px wide at most, with a 4 px
 *  left border): its 86 px of margin and header, the header holding one line
 *  of the privacy note (`.msg-embed-link-desc`, about 276 px of 14 px text at
 *  16 px, measured in the browser suite), and a 16:9 player as wide as the
 *  card less the border. In a narrower column the card shrinks with it: the
 *  player keeps its ratio and the note wraps in the card less 28 px (the
 *  border and the header's padding), one 20.3 px line at a time. A Log
 *  column is at least 176 px, so the note stays under its 3-line clamp. */
export function youtubeHeight(mediaCap: number): number {
  const card = Math.min(420, mediaCap);
  const noteLines = Math.ceil(276 / (card - 28));
  return Math.round(86 + (noteLines - 1) * 20.3 + ((card - 4) * 9) / 16);
}

/** Height of the mosaic `.msg-image-grid` makes for `count` tiles (messages.css):
 *  140 px rows, 200 px for exactly two, 4 px gaps and the 4 px margin above.
 *  The first row holds one tile (7, 10), two (the default) or fills the width. */
function galleryGridHeight(count: number): number {
  let rows: number;
  if (count === 2) rows = 1;
  else if (count === 3 || count === 4) rows = 2;
  else if (count === 6 || count === 9) rows = Math.ceil(count / 3);
  else if (count === 7 || count === 10) rows = 1 + Math.ceil((count - 1) / 3);
  else rows = 1 + Math.ceil((count - 2) / 3);
  const rowHeight = count === 2 ? 200 : 140;
  return rows * rowHeight + (rows - 1) * 4 + MEDIA_MARGIN;
}

/** `height` plus what the attachments reserve, with image boxes at most
 *  `mediaCap` wide. Video shares the image box, so it reserves the same
 *  space; the audio player is a chip-height row. Two or more images share
 *  one mosaic, whatever their own sizes are. */
export function addAttachmentsHeight(
  height: number,
  attachments: Message["attachments"],
  mediaCap = Infinity,
): number {
  const tiles = attachments.filter(isGalleryImage);
  const gridded = tiles.length >= 2;
  if (gridded) height += galleryGridHeight(tiles.length);
  for (const att of attachments) {
    if (gridded && tiles.includes(att)) continue;
    if (isVideoAttachment(att)) {
      height += 220;
    } else if (isAudioMime(att.mime)) {
      height += 96;
    } else if (isImageMime(att.mime)) {
      const known = knownAttachmentBox(att);
      height += known === undefined ? 220 : cappedHeight(known, mediaCap) + MEDIA_MARGIN;
    }
  }
  return height;
}

/** `height` plus the box measured for each inline image URL in `content`, else
 *  220, in a text column `textWidth` wide. */
export function addInlineImagesHeight(height: number, content: string, textWidth: number): number {
  // The URLs renderUrlEmbeds draws (none inside code, masked links,
  // spoilers or angle brackets), one embed per distinct URL.
  const rowWidth = Math.max(textWidth, 1);
  for (const url of new Set(extractUrls(content).filter(isDirectImageUrl))) {
    const box = getImageBox(url);
    height += box === undefined ? 220 : cappedHeight(box, rowWidth) + MEDIA_MARGIN;
  }
  return height;
}
