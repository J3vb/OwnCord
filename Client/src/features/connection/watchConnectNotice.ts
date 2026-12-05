// A notice left for the connect page (the account was just deleted) reads as
// news, not as a failure, so it goes through showNotice rather than showError.
import { uiStore, setTransientNotice } from "@stores/ui.store";

/** Show the pending notice now and any set while mounted, once each. Returns the unsubscribe. */
export function watchConnectNotice(showNotice: (message: string) => void): () => void {
  const take = (msg: string | null | undefined): void => {
    if (!msg) return;
    showNotice(msg);
    setTransientNotice(null);
  };
  const unsubscribe = uiStore.subscribeSelector((s) => s.transientNotice ?? null, take);
  take(uiStore.getState().transientNotice);
  return unsubscribe;
}
