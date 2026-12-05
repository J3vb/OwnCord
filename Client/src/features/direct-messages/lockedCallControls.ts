/**
 * The main page's ring and call, for the call's screen on a locked phone
 * (`features/voice/lockedPhone.ts`). Its buttons go through the same doors as
 * the app's own and the call notification's, so a press there and a press
 * anywhere else can not answer two rings or end a call twice. It also tells
 * the locked phone whether the page rings or holds a call, so a ring that
 * starts on a locked phone covers the page before the app comes over the
 * lock screen.
 */
import { Disposable } from "../../lib/disposable";
import { voiceStore, type VoiceState } from "../../stores/voice.store";
import { onLockedCallChange, provideLockedCallControls } from "../voice/lockedCallSource";
import { setPageCall } from "../voice/lockedPhone";
import { abandonCallRejoin, callHeldForRejoin, onCallRejoinHoldChange } from "../voice/rejoinHold";
import { incomingCallView } from "./IncomingCallBanner";
import type { CallControls } from "./callNotificationActions";
import type { PageApi, PageState } from "../../pages/main-page/pageState";

function inCall(voice: VoiceState): boolean {
  return voice.currentChannelId !== null || voice.voiceStatus !== "idle";
}

/** Hand the page's ring and call to the locked phone's call screen until the
 *  returned function is called. */
export function followLockedCall(
  st: Pick<PageState, "ringCtrl">,
  pg: Pick<PageApi, "acceptRing">,
  controls: CallControls,
): () => void {
  const owner = new Disposable();
  const ringing = (): boolean => (st.ringCtrl?.current() ?? null) !== null;
  const update = (): void =>
    setPageCall(ringing() || inCall(voiceStore.getState()) || callHeldForRejoin());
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
  onLockedCallChange(owner.signal, update);
  owner.addCleanup(voiceStore.subscribeSelector((voice) => inCall(voice), update));
  owner.addCleanup(onCallRejoinHoldChange(update));
  owner.addCleanup(() => setPageCall(false));
  update();
  return () => owner.destroy();
}
