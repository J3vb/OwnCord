/**
 * The incoming call card in Command Deck on a desktop, loaded lazily by
 * `incomingCallShow.ts`. It wraps the mounted ring banner in
 * `div.incoming-call-card` (no role) and draws the extras in a sibling: an
 * eyebrow, the caller's status, the DM's last message, the 30-second countdown
 * bar and a hint line for the keys that already answer a ring (Ctrl+Enter
 * accepts, Escape declines; GlobalKeybinds).
 *
 * The extras sit beside the banner, outside its `role="alert"`, so the alert
 * reads as today. The last message is the line the DM list shows
 * (`dmPreviewText`: a blocked author's label, spoilers hidden), and every
 * user-controlled string is set as text. The key chips are drawn only; the
 * keys are written out once in visually hidden text.
 */
import { createElement } from "@lib/dom";
import { keyChip } from "@lib/ui/keyChip";
import { statusColor, statusIndicatorLabel } from "@lib/ui/statusIndicator";
import type { RingState } from "@lib/voice/callRing";
import type { CallCard } from "./incomingCallShow";
import { dmStore } from "@stores/dm.store";
import { membersStore } from "@stores/members.store";
import { dmCallText } from "../../i18n/dmCall";
import { dmPreviewText } from "./SidebarDmHelpers";

function span(cls: string, text?: string): HTMLSpanElement {
  return createElement("span", { class: cls }, text);
}

/** A green dot, a status dot or the like: drawn only, its words are beside it. */
function dot(cls: string, fill: string): HTMLSpanElement {
  const el = span(cls);
  el.setAttribute("aria-hidden", "true");
  el.style.background = fill;
  return el;
}

/** The caller's status and the DM's last message, each only when it is known. */
function metaLine(ring: RingState): HTMLElement {
  const meta = createElement("div", { class: "incoming-call-meta" });
  const member = membersStore.getState().members.get(ring.fromUserId);
  if (member !== undefined) {
    const status = createElement("span", {
      class: "incoming-call-status",
      "data-testid": "incoming-call-status",
    });
    status.append(
      dot("incoming-call-status-dot", statusColor(member.status)),
      statusIndicatorLabel(member.status, member.mobile === true),
    );
    meta.append(status);
  }
  const dm = dmStore.getState().channels.find((c) => c.channelId === ring.channelId);
  if (dm !== undefined) {
    const last = createElement(
      "span",
      { class: "incoming-call-last", "data-testid": "incoming-call-last" },
      dmCallText("cardLast", { text: dmPreviewText(dm) }),
    );
    meta.append(last);
  }
  return meta;
}

/** "Ctrl+Enter accept  Esc decline": drawn chips and words, with the keys read once. */
function keysLine(): HTMLElement {
  const drawn = span("incoming-call-keys-drawn");
  drawn.setAttribute("aria-hidden", "true");
  drawn.append(
    keyChip(dmCallText("cardAcceptKey")),
    span("incoming-call-key-word", dmCallText("cardAcceptWord")),
    keyChip(dmCallText("cardDeclineKey")),
    span("incoming-call-key-word", dmCallText("cardDeclineWord")),
  );
  const keys = createElement("div", { class: "incoming-call-keys" });
  keys.append(drawn, span("sr-only", dmCallText("cardKeys")));
  return keys;
}

/** Draws the extras for `ring` into `extras`, replacing what was there. */
function renderCallExtras(extras: HTMLElement, ring: RingState, delayMs: number): void {
  const isGroup =
    dmStore.getState().channels.find((c) => c.channelId === ring.channelId)?.isGroup === true;
  const head = createElement("div", { class: "incoming-call-head" });
  const eyebrow = span("deck-eyebrow", dmCallText(isGroup ? "cardGroup" : "cardDirect"));
  eyebrow.prepend(dot("incoming-call-live", "var(--green)"));
  head.append(eyebrow);

  // A fresh fill each draw, so the animation starts again from its delay.
  const fill = span("incoming-call-bar-fill");
  fill.style.animationDelay = `${delayMs}ms`;
  const bar = createElement("div", {
    class: "incoming-call-bar",
    "data-testid": "incoming-call-bar",
    "aria-hidden": "true",
  });
  bar.append(fill);

  extras.replaceChildren(head, metaLine(ring), bar, keysLine());
}

/**
 * Puts the banner `root` in the card, where it is mounted, and returns the
 * card's show switch. `.deck-on` lays the card out with its extras; without it
 * (no extras: the phone layout, Back on the phone ring) the banner inside
 * draws as today. The card leaves the page with `signal`.
 */
export function createCallCard(root: HTMLElement, signal: AbortSignal): CallCard {
  const card = createElement("div", { class: "incoming-call-card" });
  const extras = createElement("div", {
    class: "incoming-call-extras",
    "data-testid": "incoming-call-extras",
  });
  root.before(card);
  card.append(root, extras);
  signal.addEventListener("abort", () => card.remove(), { once: true });
  return (on, ring, delayMs) => {
    card.hidden = !on;
    card.classList.toggle("deck-on", ring !== null);
    extras.hidden = ring === null;
    if (ring !== null) renderCallExtras(extras, ring, delayMs);
  };
}
