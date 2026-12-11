/**
 * What the mounted composer keeps in step with the stores after it is built: its idle hint (the
 * channel or group's name) and the server's per-channel verdicts on attaching and slow mode.
 */
import { channelsStore } from "@stores/channels.store";
import { dmStore, dmDisplayName } from "@stores/dm.store";
import { composerPlaceholder } from "./composerPlaceholder";
import { messagingText } from "../../i18n/messaging";
import { bypassesSlowMode } from "@stores/permissions";
import type { MessageInputComponent } from "./MessageInput";
import { newMemberWaitStore } from "../safety/newMemberWait";

/** The idle hint for a channel or DM as the stores name it now; null when neither knows it. */
function idleHintFor(channelId: number, channelType: string | undefined): string | null {
  if (channelType === "dm") {
    const dm = dmStore.getState().channels.find((c) => c.channelId === channelId);
    return dm === undefined
      ? null
      : composerPlaceholder(dm.isGroup ? "group" : "dm", dmDisplayName(dm));
  }
  const name = channelsStore.getState().channels.get(channelId)?.name;
  return name === undefined ? null : composerPlaceholder("channel", name);
}

/** Keep the composer's idle hint on the channel's current name; returns the unsubscribers. */
function watchIdleHint(
  input: Pick<MessageInputComponent, "setIdleHint">,
  channelId: number,
  channelType: string | undefined,
): Array<() => void> {
  const refresh = (): void => {
    const hint = idleHintFor(channelId, channelType);
    if (hint !== null) input.setIdleHint(hint);
  };
  return [
    channelsStore.subscribeSelector((s) => s.channels.get(channelId)?.name, refresh),
    dmStore.subscribeSelector(
      (s) => s.channels.find((c) => c.channelId === channelId)?.name,
      refresh,
    ),
  ];
}

/** Why files cannot be attached in this channel, or null (also while the server has not said). */
export function attachGateText(channelId: number): string | null {
  return channelsStore.getState().channels.get(channelId)?.canAttach === false
    ? messagingText("composer.noAttach")
    : null;
}

/**
 * Call `onChange` when a role or override edit flips the user's slow-mode exemption or Attach
 * Files in this channel; the role list changing moves the fallback for an older server. Also
 * each tick of the new-member wait, whose countdown the composer shows.
 */
function watchComposerVerdicts(channelId: number, onChange: () => void): Array<() => void> {
  return [
    channelsStore.subscribeSelector((s) => {
      const ch = s.channels.get(channelId);
      return `${String(ch?.canBypassSlowMode)}|${String(ch?.canAttach)}`;
    }, onChange),
    channelsStore.subscribeSelector((s) => s.roles, onChange),
    // The new-member wait's countdown ticks once a second while it runs.
    newMemberWaitStore.subscribe(onChange),
  ];
}

/** Everything the mounted composer follows in the stores; returns the unsubscribers. */
export function watchComposerContext(
  input: Pick<MessageInputComponent, "setIdleHint" | "setAttachGate"> | null,
  channelId: number,
  channelType: string | undefined,
  onVerdictChange: () => void,
): Array<() => void> {
  if (input === null) return [];
  const apply = (): void => {
    input.setAttachGate(attachGateText(channelId));
    onVerdictChange();
  };
  apply();
  return [
    ...watchIdleHint(input, channelId, channelType),
    ...watchComposerVerdicts(channelId, apply),
  ];
}

/** The standing slow-mode note for a channel; null when it has none or the viewer is exempt. */
export function slowModeNoteText(channelId: number): string | null {
  const seconds = channelsStore.getState().channels.get(channelId)?.slowMode ?? 0;
  return seconds > 0 && !bypassesSlowMode(channelId)
    ? messagingText("composer.slowModeNote", { seconds: String(seconds) })
    : null;
}
