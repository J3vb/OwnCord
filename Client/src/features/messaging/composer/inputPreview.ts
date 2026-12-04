/**
 * Attachment preview helpers for the message input: read small images as data
 * URLs for preview chips, and fall back to a file chip for non-images or large
 * images so huge photos do not allocate ~1.33x base64 strings in WebView RAM.
 */
import { createElement } from "@lib/dom";
import { appendFileLabel, fileLabel, isPreviewableImage } from "./inputShared";

/** Maximum image byte size read into a base64 data: URL preview chip (15 MiB). */
export const MAX_IMAGE_PREVIEW_BYTES = 15 * 1024 * 1024;

/** Read a File as a data: URL (more reliable than createObjectURL in WebView2). */
export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(reader.result as string));
    // i18n-exempt: internal read failure, surfaced only as the caller's own upload toast
    reader.addEventListener("error", () => reject(new Error("Failed to read file")));
    reader.readAsDataURL(file);
  });
}

/** The chip's picture: the image itself when the webview can draw it from
 *  the picked bytes within the memory cap, else the file icon and name. A
 *  restored chip without its file has only the name. */
export function appendPreview(
  item: HTMLDivElement,
  file: File | undefined,
  filename: string,
  signal: AbortSignal,
): void {
  if (file === undefined || !isPreviewableImage(file) || file.size > MAX_IMAGE_PREVIEW_BYTES) {
    appendFileLabel(item, filename);
    return;
  }
  // Read file as data URL for preview (works reliably in WebView2)
  const img = createElement("img", { class: "attachment-preview-img", alt: filename });
  item.appendChild(img);
  // A type the webview cannot decode (a camera RAW, PSD, ...) would leave
  // a broken-image icon; the file chip is the honest preview for it.
  const showFileChip = (): void => {
    if (signal.aborted || !img.isConnected) return;
    img.replaceWith(...fileLabel(img.alt));
  };
  img.addEventListener("error", showFileChip, { once: true, signal });
  readFileAsDataUrl(file)
    .then((dataUrl) => {
      if (signal.aborted) return;
      img.src = dataUrl;
    })
    .catch(showFileChip);
}
