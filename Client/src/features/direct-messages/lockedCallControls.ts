/**
 * The main page's ring and call, for the call's screen on a locked phone
 * (`features/voice/lockedPhone.ts`). Its buttons go through the same doors as
 * the app's own and the call notification's, so a press there and a press
 * anywhere else can not answer two rings or end a call twice.
 */
import { Disposable } from "../../lib/disposable";
import { provideLockedCallControls } from "../voice/lockedCallSource";
import { abandonCallRejoin } from "../voice/rejoinHold";
import { incomingCallView } from "./IncomingCallBanner";
import type { CallControls } from "./callNotificationActions";
import type { PageApi, PageState } from "../../pages/main-page/pageState";

/** Hand the page's ring and call to the locked phone's call screen until the
 *  returned function is called. */
export function followLockedCall(
  st: Pick<PageState, "ringCtrl">,
  pg: Pick<PageApi, "acceptRing">,
  controls: CallControls,
): () => void {
  const owner = new Disposable();
  provideLockedCallControls(
    {
      ring: () => {
        const ring = st.ringCtrl?.current() ?? null;
        return ring === null ? null : incomingCallView(ring);
      },
      accept: () => pg.acceptRing(false),
      decline: () => st.ringCtrl?.decline(),
      toggleMute: () => controls.onMuteToggle(),
      leave: () => {
        // As the notification's Leave: a call held for a rejoin is left too.
        abandonCallRejoin();
        controls.onDisconnect();
      },
    },
    owner.signal,
  );
  return () => owner.destroy();
}
