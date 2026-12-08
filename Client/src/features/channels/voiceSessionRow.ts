/**
 * The sidebar side of a voice channel's session: the status line's edit click
 * and the timer ticker, kept out of `voiceSidebarRows.ts`.
 */

import { openVoiceStatusEditor } from "./voiceStatusEditor";
import { patchStatusLine, type VoiceChannelChromeModel } from "./voiceRow.view";

export interface VoiceStatusLineDeps {
  /** The model the wrapper was last drawn or patched to. */
  readonly chrome: () => VoiceChannelChromeModel | undefined;
  /** Sends the status; absent where the page wired none (no line is editable then). */
  readonly onSave: ((channelId: number, status: string) => void) | undefined;
  /** The wrapper's own lifetime: its listeners. */
  readonly signal: AbortSignal;
}

/**
 * Open the editor when the channel's status line is clicked while it is
 * editable (you are in the channel). Delegated on the wrapper, because a patch
 * replaces the line.
 */
export function bindVoiceStatusLine(
  wrapper: HTMLElement,
  channelId: number,
  deps: VoiceStatusLineDeps,
): void {
  const { onSave } = deps;
  if (onSave === undefined) return;
  wrapper.addEventListener(
    "click",
    (e) => {
      const line = (e.target as Element | null)?.closest<HTMLElement>(
        "button.ch-voice-status:not(.editing)",
      );
      const model = deps.chrome();
      if (line === null || line === undefined || line.parentElement !== wrapper) return;
      if (model?.status?.editable !== true) return;
      e.stopPropagation();
      openVoiceStatusEditor(line, {
        current: model.status.text,
        onSave: (status) => onSave(channelId, status),
        onClose: () => {
          const item = wrapper.querySelector<HTMLElement>(":scope > .channel-item");
          const latest = deps.chrome();
          if (item === null || latest === undefined) return;
          patchStatusLine(wrapper, item, latest, true);
          wrapper.querySelector<HTMLElement>(":scope > .ch-voice-status")?.focus();
        },
        signal: deps.signal,
      });
    },
    { signal: deps.signal },
  );
}
