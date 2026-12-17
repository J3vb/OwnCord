/**
 * The Direct panel's Requests tab: the message requests inbox inside the panel.
 * It is the inbox view's own code (`message-requests/Inbox.ts`, compact), so the
 * panel and the full page share one decision path. The inbox loads with a
 * dynamic import the first time the tab is shown, as the full view loads it on
 * first open, so the panel's chunk does not grow.
 *
 * Decisions run on `decisionSignal`, which outlives the panel: closing it with
 * an Accept in flight leaves the call alone, and the answer lands in the store.
 */
import { createElement, setText } from "@lib/dom";
import { createLogger } from "@lib/logger";
import { messageRequestsText } from "../../i18n/messageRequests";

const log = createLogger("direct-requests");

export interface DirectRequestsInput {
  /** The panel's lifetime: the inbox's listeners end with it. */
  readonly signal: AbortSignal;
  /** What a decision's server call runs on; outlives the panel. */
  readonly decisionSignal: AbortSignal;
  /** A request was accepted and its conversation is opening. */
  readonly onAccepted: () => void;
}

export interface DirectRequests {
  readonly element: HTMLElement;
  /** Draw the inbox, loading its code on the first call. */
  readonly show: () => void;
  /** The list, else the pane itself, where a keyboard open lands. */
  readonly focusFirst: () => void;
}

export function createDirectRequests(input: DirectRequestsInput): DirectRequests {
  const { signal } = input;
  const element = createElement("div", {
    class: "deck-direct-requests requests-inbox",
    "data-testid": "deck-direct-requests",
    tabindex: "-1",
  });
  let started = false;

  function show(): void {
    if (started || signal.aborted) return;
    started = true;
    import("../message-requests/Inbox").then(
      ({ renderInbox }) => {
        if (signal.aborted) return;
        element.replaceChildren();
        renderInbox(element, signal, {
          compact: true,
          decisionSignal: input.decisionSignal,
          onAccepted: input.onAccepted,
        });
      },
      (err: unknown) => {
        log.error("The message requests failed to load", { error: String(err) });
        if (signal.aborted) return;
        // A later show tries again.
        started = false;
        setText(element, messageRequestsText("unavailable"));
      },
    );
  }

  function focusFirst(): void {
    const list = element.querySelector<HTMLElement>(".requests-list");
    (list !== null && !list.hidden ? list : element).focus();
  }

  return { element, show, focusFirst };
}
