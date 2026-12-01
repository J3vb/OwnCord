/**
 * Stored appearance preferences — applied at app startup.
 *
 * Extracted from SettingsOverlay so the startup path (main.ts, ConnectPage)
 * can apply the stored theme/font/compact prefs without pulling in the full
 * settings overlay (whose tabs statically import the LiveKit stack).
 */

import { applyChatDensityClasses } from "@lib/prefs/chatDensity";
import { loadPref } from "@lib/prefs/preferences";
import { loadScreenLayout, setRunningScreenLayout } from "@lib/prefs/screenLayout";
import { applyThemeChoice, getActiveThemeName, restoreAccent } from "@lib/prefs/themes";
import { SYNC_OS_MOTION_DEFAULT, syncOsMotionListener } from "@lib/ui/osMotion";

/** The Appearance slider's range, and the clamp applied to a stored value. */
export const MIN_FONT_SIZE_PX = 12;
export const MAX_FONT_SIZE_PX = 20;
/** The floor Large Font raises the effective size to. */
export const LARGE_FONT_MIN_PX = 18;

/**
 * The font size that should actually be rendered, from both preferences.
 *
 * Exported so the Appearance slider's label can show what the user will see
 * rather than the raw slider position — with Large Font on they differ.
 */
export function effectiveFontSize(): number {
  const stored = loadPref<number>("fontSize", 16);
  // localStorage is a trust boundary. loadPref only checks the parsed value's
  // typeof against the fallback, so Infinity (JSON.parse("1e999")) gets
  // through, and a hand-edited or corrupted entry can be anything at all.
  const size = typeof stored === "number" && Number.isFinite(stored) ? stored : 16;
  // Clamping to the slider's own range matters in the low direction: the old
  // code wrote a negative size straight out, which CSS rejected as invalid so
  // the app stayed readable by accident. A floor of 0 would make it *valid* —
  // a 0px UI you cannot read well enough to reach the setting that caused it.
  const floor = loadPref<boolean>("largeFont", false) ? LARGE_FONT_MIN_PX : MIN_FONT_SIZE_PX;
  return Math.min(Math.max(size, floor), MAX_FONT_SIZE_PX);
}

/**
 * Write the effective `--font-size` on documentElement.
 *
 * The single writer of that property, deliberately. The Appearance slider and
 * the Accessibility "Large Font" toggle both want a say, and an inline style
 * always beats a class rule on the same element — so `.large-font` in app.css
 * could never take effect and the toggle was inert. Same shape as
 * reducedMotion's sideEffect: one function re-derives, rather than
 * two writers fighting over one property.
 *
 * Large Font raises the *floor* to 18px and never lowers what the slider
 * chose. Pinning it at 18px (what `!important` would have done) shrinks the UI
 * of anyone whose slider sits at 19 or 20 — a "Large Font" that makes text
 * smaller.
 */
export function applyFontSize(): void {
  document.documentElement.style.setProperty("--font-size", `${effectiveFontSize()}px`);
}

/** Saturation slider range (percent) and its default, which is "off". */
export const DEFAULT_SATURATION_PCT = 100;

/**
 * The stored saturation, 0-100. A value that is not a whole-number-or-fraction
 * in range (a hand-edit, "abc", 500) is not clamped, it is the default: a
 * corrupted entry must never leave the UI grey.
 */
export function effectiveSaturation(): number {
  const stored: unknown = loadPref<number>("saturation", DEFAULT_SATURATION_PCT);
  return typeof stored === "number" && stored >= 0 && stored <= 100
    ? stored
    : DEFAULT_SATURATION_PCT;
}

/**
 * Write `--ui-saturation` (0-1) and the `custom-saturation` marker. The filter
 * in accessibility.css hangs off the marker, so the default 100 % adds no
 * filter (and no stacking context) anywhere.
 */
export function applySaturation(): void {
  const pct = effectiveSaturation();
  const root = document.documentElement;
  root.style.setProperty("--ui-saturation", String(pct / 100));
  root.classList.toggle("custom-saturation", pct !== DEFAULT_SATURATION_PCT);
}

export const MIRROR_SELF_CAMERA_PREF = "mirrorSelfCamera";

/** Your own camera preview is mirrored when on, or shows what others see
 *  when off (the default); others always get the unflipped picture either way. */
export function mirrorSelfCamera(): boolean {
  return loadPref<boolean>(MIRROR_SELF_CAMERA_PREF, false);
}

export function applyMirrorSelfCamera(on: boolean = mirrorSelfCamera()): void {
  document.documentElement.classList.toggle("mirror-self-camera", on);
}

/**
 * Apply stored appearance preferences (theme, font size, chat density).
 * Call at app startup so the UI doesn't flash default styles.
 */
export function applyStoredAppearance(): void {
  applyThemeChoice(getActiveThemeName());
  restoreAccent();
  applyFontSize();
  applySaturation();
  document.documentElement.classList.toggle(
    "underline-links",
    loadPref<boolean>("underlineLinks", false),
  );
  document.documentElement.classList.toggle(
    "reduced-motion",
    loadPref<boolean>("reducedMotion", false),
  );
  document.documentElement.classList.toggle(
    "high-contrast",
    loadPref<boolean>("highContrast", false),
  );
  document.documentElement.classList.toggle("large-font", loadPref<boolean>("largeFont", false));
  applyMirrorSelfCamera();
  const layout = loadScreenLayout();
  setRunningScreenLayout(layout);
  document.documentElement.classList.toggle("layout-deck", layout === "deck");
  // After layout-deck: Log is drawn only in Deck desktop.
  applyChatDensityClasses();

  syncOsMotionListener(loadPref<boolean>("syncOsMotion", SYNC_OS_MOTION_DEFAULT));
}
