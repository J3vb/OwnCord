/**
 * One popup chat's call strip: the page's DM call panel in its own surface,
 * mounted under the header once the page can make one. The popup holds only
 * what it says here, so the strip's order of events (shown, detached,
 * destroyed) is in one place. The popup shows nothing before it hides, and ends
 * the strip before its root leaves the page: the strip is the one part of the
 * chat the page holds a reference to.
 */
import { createLogger } from "@lib/logger";
import type { DmCallPanelComponent } from "../DmCallPanel";
import type { PopupCallKit } from "../callPanelWiring";
import type { DmPopupDeps } from "./dmPopupDeps";

const log = createLogger("dm-popup-call");

export interface PopupCall {
  /** The strip shows `channelId`'s call (the chat is expanded) or nothing (null). */
  show(channelId: number | null): void;
  /** Let go of the strip: it shows nothing, the page stops telling it, then it is destroyed. */
  end(): void;
}

/**
 * Start the strip for a chat: `slot` is where it mounts, `signal` ends the
 * chat, and `shown` is the DM it should show once it is there. A chat closed
 * before the page's kit arrives mounts nothing.
 */
export function createPopupCall(
  calls: DmPopupDeps["calls"],
  slot: HTMLElement,
  signal: AbortSignal,
  shown: () => number | null,
): PopupCall {
  let held: { readonly panel: DmCallPanelComponent; readonly kit: PopupCallKit } | null = null;

  function show(channelId: number | null): void {
    if (held === null) return;
    held.panel.showDm(channelId);
    // The ring's one surface may have moved: the page re-decides it.
    held.kit.syncRing();
  }

  async function mount(): Promise<void> {
    const kit = await calls();
    if (kit === null || signal.aborted || held !== null) return;
    const panel = kit.create();
    panel.mount(slot);
    kit.attach(panel);
    held = { panel, kit };
    show(shown());
  }

  void mount().catch((err: unknown) => {
    log.warn("The chat window's call strip failed to load", { error: String(err) });
  });

  return {
    show,
    end: () => {
      if (held === null) return;
      const { panel, kit } = held;
      held = null;
      panel.showDm(null);
      kit.detach(panel);
      panel.destroy?.();
    },
  };
}
