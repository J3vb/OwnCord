/**
 * The share dialog's live pictures (Windows own list), split from
 * `ScreenSharePicker.ts`: while the dialog is open the sources are listed
 * again and the pictures of the listed ones swapped in.
 */

import type { ScreenSharePickerOptions } from "./ScreenSharePicker";

/** How often the pictures refresh while the dialog is open. */
const REFRESH_MS = 2000;

/** Refresh the source pictures in `content` every REFRESH_MS until the
 *  returned stop runs, when the dialog has a refresh and sources. One listing
 *  at a time; a slow one skips a beat. */
export function refreshThumbnails(
  content: HTMLElement,
  opts: ScreenSharePickerOptions,
  latest: Map<string, string | null>,
): (() => void) | null {
  const refresh = opts.refresh;
  if (refresh === undefined || opts.sources.length === 0) return null;
  let busy = false;
  let stopped = false;
  const tick = (): void => {
    if (busy || stopped) return;
    busy = true;
    refresh()
      .then((listed) => {
        if (stopped || listed === null) return;
        for (const source of listed) {
          if (source.thumbnail !== null && latest.has(source.id))
            latest.set(source.id, source.thumbnail);
        }
        for (const card of content.querySelectorAll<HTMLElement>(".ssp-source")) {
          const picture = latest.get(card.dataset["sourceId"] ?? "");
          const img = card.querySelector<HTMLImageElement>(".ssp-thumb img");
          if (img !== null && typeof picture === "string") img.src = picture;
        }
      })
      .catch(() => undefined)
      .finally(() => {
        busy = false;
      });
  };
  const timer = setInterval(tick, REFRESH_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
