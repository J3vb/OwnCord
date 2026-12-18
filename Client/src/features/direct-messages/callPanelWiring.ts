/**
 * What the main page hands the DM call panel: its callbacks, and the kit the
 * Deck's popup chat builds its own call strip from. Loaded in DmCallPanel's
 * lazy chunk (the page reaches it through that module, as it does the call
 * alerts), so none of it is in the page's own chunk.
 *
 * The popup chat takes the factory from the kit instead of importing the
 * panel, so the popup's chunk stays free of the panel's code.
 */
import { showToast } from "@lib/ui/toast";
import { uiStore } from "@stores/ui.store";
import { shellText } from "../../i18n/shell";
import type { PageApi, PageState } from "../../pages/main-page/pageState";
import type { DmCallPanelComponent, DmCallPanelOptions } from "./DmCallPanel";

/** The voice widget's own callbacks, which the panel's controls share. */
export interface CallControlActions {
  onMuteToggle(): void;
  onDeafenToggle(): void;
  onCameraToggle(): void;
  onScreenshareToggle(): void;
  onDisconnect(): void;
}

/** Everything a call panel takes except what only the main chat's panel has: the video. */
export type CallPanelBase = Omit<DmCallPanelOptions, "videoGrid" | "onVideoHostChange">;

/** The popup chat's way to a call strip. */
export interface PopupCallKit {
  /** A new strip for one popup chat, not yet mounted. */
  readonly create: () => DmCallPanelComponent;
  /** The page now hears ring and outgoing-call changes through `panel`. */
  readonly attach: (panel: DmCallPanelComponent) => void;
  /** The strip is gone: the page stops telling it anything. */
  readonly detach: (panel: DmCallPanelComponent) => void;
  /** The strip started or stopped showing a DM: the ring's one surface may move. */
  readonly syncRing: () => void;
}

/** The popup strip's root test id; the main panel's `dm-call-panel` stays unique. */
export const POPUP_CALL_TEST_ID = "deck-dm-popup-callstrip";

export function callPanelBase(
  st: PageState,
  pg: PageApi,
  actions: CallControlActions,
): CallPanelBase {
  return {
    onMuteToggle: () => actions.onMuteToggle(),
    onDeafenToggle: () => actions.onDeafenToggle(),
    onCameraToggle: () => actions.onCameraToggle(),
    onScreenshareToggle: () => actions.onScreenshareToggle(),
    onLeave: () => actions.onDisconnect(),
    onAccept: (withVideo) => pg.acceptRing(withVideo),
    onDecline: () => st.ringCtrl?.decline(),
    onJoin: pg.joinDmCall,
    onRingAgain: (channelId) => {
      if (uiStore.getState().connectionStatus !== "connected") {
        showToast(shellText("channel.notConnected"), "error");
        return;
      }
      pg.ringCallees(channelId);
    },
  };
}

export function createPopupCallKit(
  st: PageState,
  pg: PageApi,
  base: CallPanelBase,
  create: (options: DmCallPanelOptions) => DmCallPanelComponent,
): PopupCallKit {
  return {
    create: () => create({ ...base, surface: "popup", testId: POPUP_CALL_TEST_ID }),
    attach: (panel) => {
      st.popupCallPanel = panel;
      panel.setOutgoing(st.outgoingCall?.current() ?? null);
      pg.syncRingSurfaces();
    },
    detach: (panel) => {
      if (st.popupCallPanel === panel) st.popupCallPanel = null;
      pg.syncRingSurfaces();
    },
    syncRing: () => pg.syncRingSurfaces(),
  };
}
