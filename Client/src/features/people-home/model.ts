/**
 * What the People view draws, from the stores' plain data. Pure: the view
 * passes the state in, so the rules here are tested without a DOM.
 */

import type { IconName } from "@lib/icons";
import type { UserStatus } from "@lib/types";
import { statusIndicatorLabel } from "@lib/ui/statusIndicator";
import type { Channel } from "@stores/channels.store";
import { memberDisplayName, type Member } from "@stores/members.store";
import type { VoiceUser } from "@stores/voice.store";
import { nameCollator } from "../members/memberModel";
import { playingLine } from "../members/gameActivityLine";
import { rowActivity } from "../members/listeningLine";

/** The view's filters. Classic offers Online and All; Command Deck on a
 *  desktop adds In voice and Playing. */
export type PeopleTab = "online" | "all" | "voice" | "playing";

/** The server voice room a person sits in, as the roster's voice column shows it. */
export interface PersonVoice {
  readonly channelId: number;
  readonly name: string;
  readonly muted: boolean;
}

/** One person, as a row or an Active now card shows them. */
export interface PersonModel {
  readonly id: number;
  readonly name: string;
  readonly username: string;
  readonly avatar: string | null;
  readonly status: UserStatus;
  readonly mobile: boolean;
  /** The line under the name: custom status, else game or music, else the status. */
  readonly line: string;
  /** The icon in front of `line`; null for a custom status or a plain status. */
  readonly lineIcon: IconName | null;
  /** The member's role name, as the server sends it. */
  readonly role: string;
  /** The game being played, or null. */
  readonly gameName: string | null;
  /** When that game started (unix ms), or null. */
  readonly playingSince: number | null;
  /** The server voice room they sit in; null when none or not asked for. */
  readonly voice: PersonVoice | null;
}

/** An Active now card: someone playing a game, in voice, or both. */
export interface ActiveModel extends PersonModel {
  /** "Playing <game>", or null. */
  readonly game: string | null;
  /** "In <voice channel>" as the channel's name, or null. */
  readonly voiceChannel: string | null;
}

/** Who the lists leave out: you, and anyone you blocked. */
export interface PeopleScope {
  readonly selfId: number | null;
  readonly blocked: ReadonlySet<number>;
}

/** Shown as online to everyone; invisible reads as offline, as in the member list. */
export function isOnline(status: UserStatus): boolean {
  return status !== "offline" && status !== "invisible";
}

function personOf(member: Member, voice: PersonVoice | null = null): PersonModel {
  const custom = member.customStatus;
  const mobile = member.mobile === true;
  const game = member.activity ?? null;
  const base = {
    id: member.id,
    name: memberDisplayName(member),
    username: member.username,
    avatar: member.avatar,
    status: member.status,
    mobile,
    role: member.role,
    gameName: game?.name ?? null,
    playingSince: game?.startedAt ?? null,
    voice,
  };
  if (typeof custom === "string" && custom.length > 0) {
    return { ...base, line: custom, lineIcon: null };
  }
  const shown = rowActivity(member.activity, member.listening);
  if (shown !== null) return { ...base, line: shown.text, lineIcon: shown.icon };
  return { ...base, line: statusIndicatorLabel(member.status, mobile), lineIcon: null };
}

const byName = (a: PersonModel, b: PersonModel): number =>
  nameCollator.compare(a.name, b.name) || a.id - b.id;

function inScope(member: Member, scope: PeopleScope): boolean {
  return member.id !== scope.selfId && !scope.blocked.has(member.id);
}

/** Matches the shown name or the username, ignoring case. */
export function matchesQuery(
  person: Pick<PersonModel, "name" | "username">,
  query: string,
): boolean {
  const q = query.trim().toLocaleLowerCase();
  if (q === "") return true;
  return (
    person.name.toLocaleLowerCase().includes(q) || person.username.toLocaleLowerCase().includes(q)
  );
}

/** Whether a person in scope belongs on `tab`: In voice is anyone with a seat,
 *  Playing is anyone online with a game. */
function onTab(member: Member, voice: PersonVoice | null, tab: PeopleTab): boolean {
  if (tab === "all") return true;
  if (tab === "voice") return voice !== null;
  if (!isOnline(member.status)) return false;
  return tab === "online" || member.activity != null;
}

/**
 * The list for a tab: everyone but you and the people you blocked, online
 * only on the Online tab, filtered by the search, sorted by name. `voice`
 * (member id to seat) fills each person's voice room; without it nobody has one.
 */
export function peopleRows(
  members: Iterable<Member>,
  scope: PeopleScope,
  tab: PeopleTab,
  query: string,
  voice: ReadonlyMap<number, PersonVoice> = new Map(),
): PersonModel[] {
  const rows: PersonModel[] = [];
  for (const member of members) {
    if (!inScope(member, scope)) continue;
    const seat = voice.get(member.id) ?? null;
    if (!onTab(member, seat, tab)) continue;
    const person = personOf(member, seat);
    if (matchesQuery(person, query)) rows.push(person);
  }
  return rows.toSorted(byName);
}

/** How many people each tab holds, before the search. */
export function tabCounts(
  members: Iterable<Member>,
  scope: PeopleScope,
  voice: ReadonlyMap<number, PersonVoice>,
): Record<PeopleTab, number> {
  const counts: Record<PeopleTab, number> = { online: 0, all: 0, voice: 0, playing: 0 };
  const tabs = Object.keys(counts) as PeopleTab[];
  for (const member of members) {
    if (!inScope(member, scope)) continue;
    const seat = voice.get(member.id) ?? null;
    for (const tab of tabs) if (onTab(member, seat, tab)) counts[tab] += 1;
  }
  return counts;
}

/**
 * Member id to the server voice room they sit in, with their mute. Only voice
 * channels count (a DM call is private); someone listed twice keeps the first.
 */
export function voiceSeats(
  voiceUsers: ReadonlyMap<number, ReadonlyMap<number, VoiceUser>>,
  channels: ReadonlyMap<number, Channel>,
): ReadonlyMap<number, PersonVoice> {
  const seats = new Map<number, PersonVoice>();
  for (const [channelId, users] of voiceUsers) {
    const channel = channels.get(channelId);
    if (channel?.type !== "voice") continue;
    for (const [userId, user] of users) {
      if (!seats.has(userId))
        seats.set(userId, { channelId, name: channel.name, muted: user.muted });
    }
  }
  return seats;
}

/**
 * Active now: online people playing a game or in one of the server's voice
 * channels. A DM call is private to its members, so only server channels
 * count, and only ones this client can see.
 */
export function activeNow(
  members: ReadonlyMap<number, Member>,
  voiceUsers: ReadonlyMap<number, ReadonlyMap<number, VoiceUser>>,
  channels: ReadonlyMap<number, Channel>,
  scope: PeopleScope,
): ActiveModel[] {
  const voiceOf = new Map<number, string>();
  for (const [channelId, users] of voiceUsers) {
    const channel = channels.get(channelId);
    if (channel === undefined || channel.type === "dm") continue;
    for (const userId of users.keys()) {
      if (!voiceOf.has(userId)) voiceOf.set(userId, channel.name);
    }
  }
  const cards: ActiveModel[] = [];
  for (const member of members.values()) {
    if (!inScope(member, scope) || !isOnline(member.status)) continue;
    const game = member.activity != null ? playingLine(member.activity) : null;
    const voiceChannel = voiceOf.get(member.id) ?? null;
    if (game === null && voiceChannel === null) continue;
    cards.push({ ...personOf(member), game, voiceChannel });
  }
  return cards.toSorted(byName);
}
