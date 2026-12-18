/**
 * The popup chat's size: the clamp maths, the keyboard steps and the size kept
 * on this device per server, under the host the open tabs use
 * (`getChannelMutesHost`). The kept size is what the person chose; a window too
 * small for it only draws it smaller, so widening the window brings it back.
 * Loaded with dmPopup.ts, not in the startup chunk.
 */
import { getChannelMutesHost } from "@lib/prefs/channelMutes";
import { STORAGE_PREFIX, loadPref, removeStored, savePref } from "@lib/prefs/preferences";

export interface PopupSize {
  readonly width: number;
  readonly height: number;
}

/** What deck.css draws, and the smallest the popup gets. */
export const POPUP_DEFAULT: PopupSize = { width: 380, height: 470 };
/** One arrow key press; Shift takes the big step. */
export const STEP = 16;
export const STEP_BIG = 64;

export interface PopupBounds {
  readonly maxWidth: number;
  readonly maxHeight: number;
}

/** The least the popup is ever drawn: its header and composer stay usable in a short window. */
export const FLOOR = 240;

function fit(v: number, min: number, max: number): number {
  return Math.round(Math.min(Math.max(v, min), Math.max(FLOOR, max)));
}

/**
 * `size` inside the default and `bounds`. A window too small for the default
 * wins over it, down to FLOOR: the popup stays on screen and usable, and where
 * even FLOOR does not fit, FLOOR wins.
 */
export function clampSize(size: PopupSize, bounds: PopupBounds): PopupSize {
  return {
    width: fit(size.width, POPUP_DEFAULT.width, bounds.maxWidth),
    height: fit(size.height, POPUP_DEFAULT.height, bounds.maxHeight),
  };
}

export type ResizeKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home";

export function isResizeKey(key: string): key is ResizeKey {
  return (
    key === "ArrowLeft" ||
    key === "ArrowRight" ||
    key === "ArrowUp" ||
    key === "ArrowDown" ||
    key === "Home"
  );
}

/**
 * The size after a key. The popup is anchored bottom-right, so the corner
 * moves with the arrows: Left and Up grow it, Right and Down shrink it.
 * Home is the default size.
 */
export function sizeAfterKey(size: PopupSize, key: ResizeKey, shift: boolean): PopupSize {
  const step = shift ? STEP_BIG : STEP;
  switch (key) {
    case "ArrowLeft":
      return { ...size, width: size.width + step };
    case "ArrowRight":
      return { ...size, width: size.width - step };
    case "ArrowUp":
      return { ...size, height: size.height + step };
    case "ArrowDown":
      return { ...size, height: size.height - step };
    default:
      return POPUP_DEFAULT;
  }
}

function storageKey(host: string | null): string {
  return host === null ? "deckDmPopupSize" : `deckDmPopupSize:${host}`;
}

function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function parseSize(raw: unknown): PopupSize | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { width, height } = raw as { width?: unknown; height?: unknown };
  if (!finite(width) || !finite(height)) return null;
  return { width: Math.round(width), height: Math.round(height) };
}

/** The host the kept size is read for and written under. */
export function popupSizeHost(): string | null {
  return getChannelMutesHost();
}

/** The size kept for the current server; the default when none (or a damaged one) is kept. */
export function loadPopupSize(): PopupSize {
  return parseSize(loadPref<unknown>(storageKey(getChannelMutesHost()), null)) ?? POPUP_DEFAULT;
}

/** Keep `size` for the current server; the default size removes the entry. */
export function savePopupSize(size: PopupSize): void {
  const key = storageKey(getChannelMutesHost());
  const isDefault = size.width === POPUP_DEFAULT.width && size.height === POPUP_DEFAULT.height;
  if (isDefault) removeStored(STORAGE_PREFIX + key);
  else savePref(key, size);
}
