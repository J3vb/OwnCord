import { afterEach, beforeEach } from "vitest";
import { membersStore, type Member } from "../../src/stores/members.store";
import { setChannels } from "../../src/stores/channels.store";
import type { ReadyChannel } from "../../src/lib/types";
import { signInAs, resetChannelsState } from "./storeSeeds";
import { readyChannel } from "./channelVerdicts";

const CHANNELS: ReadyChannel[] = [readyChannel(1, "general")];

/** The given members, the signed-in user (id 12) and exactly `channels`. */
export function seedMembersAndChannels(
  members: ReadonlyArray<[number, Member]>,
  channels: ReadyChannel[],
): void {
  membersStore.setState(() => ({ members: new Map(members), typingUsers: new Map() }));
  signInAs(
    { role_ids: [], id: 12, username: "me", avatar: null, role: "member" },
    { token: "t", serverName: null },
  );
  resetChannelsState();
  setChannels(channels);
}

/** One known member (alice, id 10), the signed-in user (id 12) and a #general channel. */
export function seedContentStores(): void {
  seedMembersAndChannels(
    [[10, { id: 10, username: "alice", avatar: null, role: "member", status: "online" }]],
    CHANNELS,
  );
}

/** Seeds the stores and gives each test a fresh <div> on document.body; `bind` receives it when the suite needs it. */
export function useContentContainer(bind: (container: HTMLDivElement) => void = () => {}): void {
  let container: HTMLDivElement;

  beforeEach(() => {
    seedContentStores();
    container = document.createElement("div");
    document.body.appendChild(container);
    bind(container);
  });

  afterEach(() => {
    container.remove();
  });
}
