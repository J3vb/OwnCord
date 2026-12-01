/**
 * Appearance's theme tiles in the Command Deck on a desktop. Each tile's
 * picture is a strip of its theme's own colours (deepest surface, sidebar,
 * chat, then the accent) instead of today's drawn preview. The tile around it
 * (its button, classes, data-value, test id and aria state) is unchanged; the
 * rest of the look is CSS (deck-settings.css). Elsewhere the tiles keep
 * today's previews (themePreview.ts).
 */
import { appendChildren, createElement } from "@lib/dom";
import { isDeckDesktop } from "@lib/ui/deckMode";
import { onSystemThemePainted, resolveSystemTheme, type ThemeName } from "@lib/prefs/themes";
import { drawSystemPreview, drawThemePreview, themeColours } from "./themePreview";

/** The strip's bands, left to right, as themeColours names them. */
const BANDS = ["--pv-deep", "--pv-surface", "--pv-bg", "--pv-accent"] as const;

function paintStrip(strip: HTMLElement, name: ThemeName): void {
  const colours = themeColours(name);
  strip.dataset.theme = name;
  BANDS.forEach((band, i) => {
    const el = strip.children.item(i);
    if (el instanceof HTMLElement) el.style.backgroundColor = colours[band] ?? "";
  });
}

function drawBand(): HTMLElement {
  return createElement("span", { class: "theme-preview-main theme-strip-band" });
}

/**
 * A theme's swatch strip. It borrows the preview's frame and column classes,
 * so it draws its bands at any width; the Settings window draws it as one
 * thin strip.
 */
export function drawThemeStrip(name: ThemeName): HTMLElement {
  const strip = createElement("span", { class: "theme-preview theme-strip" });
  appendChildren(strip, ...BANDS.map(drawBand));
  paintStrip(strip, name);
  return strip;
}

/** A built-in theme's tile picture: a strip in Deck desktop, else today's preview. */
export function themeTilePicture(name: ThemeName): HTMLElement {
  return isDeckDesktop() ? drawThemeStrip(name) : drawThemePreview(name);
}

/**
 * Match my computer's tile picture. In Deck desktop it is the strip of the
 * theme the choice resolves to now, repainted when an OS light/dark flip
 * repaints the app; elsewhere today's half-and-half preview.
 */
export function systemTilePicture(signal: AbortSignal): HTMLElement {
  if (!isDeckDesktop()) return drawSystemPreview();
  const strip = drawThemeStrip(resolveSystemTheme());
  onSystemThemePainted(() => paintStrip(strip, resolveSystemTheme()), signal);
  return strip;
}
