/**
 * Asks for feedback once, on a small corner card, after the app updates. The
 * What's new check marks the ask pending when it spots an update (a fresh
 * install never does); the card shows once the startup dialogs have settled
 * and any close (✕ or a link) marks it done for good. A page torn down while
 * the card is up, or a start where Version history took the person to
 * Settings, leaves it pending for the next start.
 *
 * To ask again in a later release, give the pref a new name.
 */

import type { MountableComponent } from "../../lib/text/safeRender";
import { createLogger } from "../../lib/logger";
import { loadPref, savePref } from "../../lib/prefs/preferences";
import type { FeedbackNoticeCard } from "./FeedbackNoticeCard";

const log = createLogger("feedback-notice");

export const FEEDBACK_NOTICE_PREF = "feedbackNotice";

type AskState = "none" | "pending" | "done";

function askState(): AskState {
  const value = loadPref<string>(FEEDBACK_NOTICE_PREF, "none");
  return value === "pending" || value === "done" ? value : "none";
}

/** The app just updated: ask on this start, unless this install already did. */
export function markFeedbackPending(): void {
  if (askState() === "none") savePref(FEEDBACK_NOTICE_PREF, "pending");
}

export function feedbackPending(): boolean {
  return askState() === "pending";
}

export function createFeedbackNotice(): MountableComponent {
  let destroyed = false;
  let card: FeedbackNoticeCard | null = null;

  async function run(container: Element): Promise<void> {
    if (!feedbackPending()) return;
    // The card loads only on the start that shows it.
    const { showFeedbackNoticeCard } = await import("./FeedbackNoticeCard");
    if (destroyed || card !== null || !feedbackPending()) return;
    card = showFeedbackNoticeCard(container, () => {
      card = null;
      savePref(FEEDBACK_NOTICE_PREF, "done");
    });
  }

  return {
    mount(container: Element): void {
      void run(container).catch((err: unknown) => {
        log.warn("Feedback notice failed", { error: String(err) });
      });
    },
    destroy(): void {
      destroyed = true;
      card?.destroy();
      card = null;
    },
  };
}
