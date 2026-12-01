/**
 * Loads a composer's Command Deck parts (./composerDeck) when Deck is the
 * running layout, a desktop or a phone: CSS decides where they show. Until the
 * module arrives, or if it never does, the composer is drawn as before.
 */
import { setOwnedTimeout } from "@lib/dom";

export function loadComposerDeck(
  wrap: HTMLElement,
  textarea: HTMLElement,
  channelId: number,
  signal: AbortSignal,
  load = () => import("./composerDeck"),
): void {
  if (!document.documentElement.classList.contains("layout-deck")) return;
  setOwnedTimeout(
    signal,
    () =>
      void load().then(
        (m) => m.addComposerDeck(wrap, textarea, channelId, signal),
        // A failed load leaves today's composer; nothing to tell the user.
        () => undefined,
      ),
    0,
  );
}
