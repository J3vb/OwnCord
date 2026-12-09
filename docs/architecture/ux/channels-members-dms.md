# Channels, Members & Direct Messages — target UX

**Verified against:** commit `5630aa1`, 2026-08-04
Part of the [Client UX Specification](README.md).

Covers the sidebar surfaces: the channel list (switch, categories, reorder,
announcement affordance), the member list (presence, typing, roles), and DMs
(open/close, blocking).

---

## 1. Channel sidebar

Renders from `channels.store` (`channels` map, `activeChannelId`), grouped by
category, sorted by position. The sidebar has two modes (`ui.store.sidebarMode`):
`channels` and `dms`.

| State              | Trigger                                                                                                                                                                                                                                  | Target reaction                                                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `ready`            | Channels loaded from `ready`                                                                                                                                                                                                             | Grouped, collapsible category list                                                                                     |
| `empty`            | Zero channels                                                                                                                                                                                                                            | "No channels yet" + hint (already the empty-state branch of the list render, `features/channels/channelListRender.ts`) |
| category collapsed | User toggles                                                                                                                                                                                                                             | Persisted per-server in localStorage (`ui.toggleCategory`); chevron reflects state                                     |
| active channel     | `setActiveChannel`                                                                                                                                                                                                                       | Highlighted; unread cleared only when actually mounted (UX-8)                                                          |
| unread             | `chat_message` in a non-active channel, or in the active channel while the reader is away (`isChannelAway`: window unfocused, loaded window detached, or list scrolled away from the live tail) ([messaging.md §7](messaging.md), P4-03) | Unread pill; badge on the channel                                                                                      |

### 1.1 Channel type affordances

Each channel type gets a distinct icon and interaction:

| Type           | Icon           | Click behavior                                                                                             |
| -------------- | -------------- | ---------------------------------------------------------------------------------------------------------- |
| `text`         | hash           | Focus → load messages                                                                                      |
| `announcement` | megaphone (D1) | Focus → load messages; **composer read-only unless MANAGE_MESSAGES** (see [messaging.md §2](messaging.md)) |
| `voice`        | speaker        | Join voice (see [voice-and-e2ee.md](voice-and-e2ee.md)); shows the participant roster inline               |
| `dm`           | —              | Not in the channel list; lives in DM mode                                                                  |

### 1.1a Per-channel notification mutes

The channel context menu offers "Mute Channel" / "Unmute Channel"
(the Mute Channel item in `attachChannelContextMenu()`, `features/channels/sidebar/contextMenu.ts`, backed by `lib/prefs/channelMutes.ts`).
Discord semantics, deliberately: a mute silences the channel's _noise_ — no
desktop notification, no chime — while the unread badge still counts but
renders dimmed, and a message that mentions you still notifies and shows the
red mention badge. It is a client-side preference on purpose (stored in
`localStorage` under `mutedChannels`): the server has no per-user channel
settings table, and "which of my devices bothers me" is a property of the
device, not the account.

The mute sits under the **notification level** (Settings › Notifications,
`lib/prefs/notificationLevel.ts`): All, Mentions only (a DM counts as addressed to
you) or Nothing, a device-wide default with a per-server override keyed by
host like the mutes. The level is checked first, so Nothing silences even a
mention, which a mute never does. A new install starts at Mentions only; an
install with earlier OwnCord state keeps All.

An admin can set a **default level** for the server (Settings › Default
notifications in the admin panel, the `default_notification_level` setting) and
for single channels (the channel's edit dialog, "Notifications default"), for
members who have not chosen. The app resolves a channel's level in this order,
and the first one set wins: the member's own level for the channel, the member's
own level for the server, then the member's device-wide level with the admin's
default for the channel (else the admin's server default) applied to it. The
device-wide level is the member's choice too, and the stored value cannot tell
a chosen level from the first-start default, so an admin default may only make
it quieter, never louder: All messages changes nothing for a member at Only
@mentions or Nothing. "Use server default" in the channel menu reads as the
level that results, and the Settings server row names the admin's default only
while it is not louder than the device-wide level. The admin layers arrive in
`auth_ok`, `ready` and the `notification_default`, `channel_create` and
`channel_update` frames, are kept by `lib/prefs/notificationDefaults.ts`
(emptied on every session reset) and follow a change at once, with no
reconnect. Phone push is not affected.

### 1.1b Forum board (Command Deck)

A forum channel lists its posts in one of four layouts (Cards, List, List and
reader, Feed), remembered in `forumLayout`. In Command Deck on a desktop, List
draws as a board (`features/forums/forumBoardRow.ts`, `styles/app/deck-forums.css`):
an unread dot, the post (title, tags, a one-line preview), who started it,
replies with "+N new", and last activity, under column labels that are drawn
only. The dot and "+N new" come from the follow map, so only followed posts
show them; the server sends no reply avatars or last author, and sorts by
activity or creation only. With no stored layout, Deck on a desktop opens a
forum in List (nothing is written until the user picks); Classic opens Cards.
Each board row stays today's `li.forum-post-item` > `button.forum-post`, and
its accessible name is read from its cells. The guidelines strip and the tag,
sort and layout controls are squared in every layout. A phone, and Classic,
keep today's rows; a phone flip creates the other rows.

### 1.2 Channel switching

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant CS as ChannelSidebar
    participant CH as channels.store
    participant CC as ChannelController
    U->>CS: click channel
    CS->>CH: setActiveChannel(id)  %% selecting; badge cleared on mount, not here
    CH-->>CC: activeChannelId change
    CC->>CC: mountChannel(id, type) — MessageList + Typing + Composer
    CC->>CH: viewChannel → clearUnread(id) + rememberLastChannel(id)  %% not recorded for a DM
    CC->>SRV: viewChannel → channel_focus{channel_id}  %% server read-state
```

> **✓ UX-8 (2026-09).** A launch restores the last channel viewed for that
> server (`lib/prefs/lastChannel.ts`, host-scoped like `lib/prefs/channelMutes.ts`) instead of
> always jumping to the first text channel, and the ready-time auto-select no
> longer zeroes a badge the user never looked at: the restore selects with
> `clearUnread: false`, and `mountChannel` — the channel actually on screen —
> clears its badge and records it as the last channel. A DM mount clears its
> badge but is not recorded, because the restore only matches server channels
> from `ready` (DMs arrive in `dm_channels`).

**Target rules:**

- Switching is instantaneous from cache; the message area shows its own loading
  state for uncached history ([messaging.md §1](messaging.md)), never a global block.
- If the active channel is **deleted** server-side (`channel_delete`), redirect to
  the first text channel by position and toast "This channel was deleted."
  (**✓ implemented 2026-08** — `handleChannelDelete`,
  `features/channels/wsHandlers.ts`, redirects and toasts; a non-active
  deletion stays silent).

### 1.3 Reorder & CRUD (admin)

Drag-reorder and create/edit/delete are admin affordances — see
[settings-and-admin.md §3](settings-and-admin.md). **Target:** reorder should be
optimistic (position updates locally, then `PATCH` per moved channel) and roll
back on failure.

---

## 2. Member list

Renders from `members.store` (`members` map + `typingUsers`). Shows presence and
role grouping.

| State           | Trigger                    | Target reaction                                                                                                         |
| --------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `ready`         | `ready.members`            | Grouped by role, sorted; presence dot per member                                                                        |
| `empty`         | No online members          | "No members online" (already the empty-state branch of `renderList()`, `features/members/MemberList.ts`)                |
| presence change | `presence` event           | Live dot update; offline members styled distinctly                                                                      |
| role change     | `member_update`            | Re-group live                                                                                                           |
| profile change  | `user_update`              | Name/avatar update; if it's us, also patch `auth.store` (already `handleUserUpdate`, `features/channels/wsHandlers.ts`) |
| join/ban        | `member_join`/`member_ban` | Add/remove with no reflow flash                                                                                         |

### 2.1 Typing indicator

`typing` events populate `members.typingUsers` with a 5 s auto-clear timer.
**Target:** show "X is typing…" / "X and Y are typing…" / "Several people are
typing…" below the message list, excluding the current user (already
`formatTypingText()` in `features/messaging/TypingIndicator.ts`). The client emits `typing_start` while composing
(debounced), never per-keystroke. A `chat_message` clears its sender's entry at
once (`handleChatMessage`, `features/messaging/wsHandlers.ts`), and the bar keeps
its 24 px row while empty so typing start/stop never shifts the message list.

### 2.2 Member actions (context menu)

Right-click / long-press a member, or Shift+F10 / the Menu key on a focused
row → context menu (roles, nickname, warn, timeout, kick, ban; Warn asks for the
reason the member will see). Every context menu (member, channel, DM,
voice participant) shares one keyboard model — `enableMenuKeyboard()` in
`lib/ui/contextMenu.ts`. Moderation affordances are covered in [settings-and-admin.md §3](settings-and-admin.md). Actions
the user lacks permission for are **not shown** (menu items gated by the actor's
role), consistent with the affordance principle.

> **✓ Resolved 2026-07-20 — single role store.** Roles live only in
> `channels.store` (`roles`/`getRoleIdByName`), the store the dispatcher writes on
> `ready` (`applyReadyChannels`, `features/channels/wsHandlers.ts`). `SidebarMemberSection.ts` now reads from it, and the
> parallel, never-updated `roles.store` has been deleted — so the member context
> menu can no longer mis-map a role name→id from stale data.

### 2.3 Buddies (Command Deck)

Under Command Deck the right-hand column draws the same list as **Buddies**;
Classic keeps its role groups. Search, the profile popup, the context menu,
keyboard movement between rows and the banned section are the shared list's
and do not change.

- **Title.** "Buddies" and "{online}/{total}": online members
  (`getOnlineMembers()`, the tree's rule) out of all members. Screen readers
  hear "{online} of {total} online".
- **Groups.** By activity, in this order: IN GAME (online, idle or dnd with a
  game; the dot still shows idle or dnd), ONLINE, AWAY (idle, no game), DO NOT
  DISTURB (dnd, no game) and OFFLINE (offline or invisible, whatever the game).
  Headers read like Classic's, "IN GAME — 3"; empty groups are not drawn; rows
  sort by name within a group. Only the game decides IN GAME, so someone who
  only listens to music is in ONLINE. A search filters within the groups and the
  counts show the matches.
- **Rows.** Two lines at a fixed height that grows only with the text size
  (at least 40 px). Line 1: the avatar and status dot, the name, and a voice
  icon for a member in a server voice room (your own room and the AFK room
  included), whose tooltip and the row's description name the room. Line 2:
  the controller icon and the game; without a game the custom status, else
  the song ("Listening to Spotify"), else nothing. In OFFLINE only the custom
  status shows, never a stale game or song. Offline-status rows are dimmed;
  AWAY and DO NOT DISTURB rows are not. A member who looks offline but is in a
  voice room stays in OFFLINE with the voice icon.
- **What the client cannot show.** No play time on the row (the profile card
  keeps "for 23 min"), no "away for" time (the client is not told when someone
  went idle), and no voice icon for a room the viewer cannot read (the server
  sends no voice state for it).
- **Updates.** A status change moves the row to its new group and keeps its
  element, so focus and an open profile popup stay. A change of line 2 (a game
  starts or stops) rebuilds the row, which closes its popup, as a custom status
  change does in Classic. Voice moves patch the icon in place; speaking, mute,
  camera and screen share do not touch the list.
- **Profile card.** Opened from a row or a name in chat, the Deck card sits
  beside it with an arrow (`features/profiles/userProfileDeck.ts`,
  `placeBeside` in `profilePlacement.ts`) and shows a status pill, the custom
  status (with when it clears, on your own card only), labelled Role, Joined
  (date and age), Voice and Playing rows that follow the stores, the note and
  a squared action row with Mention; opened from elsewhere it has no arrow, and
  it closes when the window turns into the phone layout.

- **Join.** For a member in a server voice room, the row's context menu
  (right-click, Shift+F10 or the Menu key) offers **"Join {room}"** after Call.
  It calls the same join the tree's voice rooms use (`onVoiceJoin`, with its
  join backoff and switch wait), so the password dialog and the server's
  checks follow as for a click on the room. There is no Join button on the
  row. The item is left out, not greyed, for your own room, the AFK room, a
  member in no room or in a DM call, while a switch waits for the server,
  while the socket is not connected and while you are timed out. The menu
  reads the target when it opens and again on the click, so a member who
  moved is joined in their new room, and one who left (or a room that filled)
  joins nothing. The one full statement of the rule is `joinTarget.ts`.
- **Full rooms.** A room with a user limit that is at or over it offers no
  Join unless the channel's `can_moderate_voice` is true: the server lets a
  voice moderator past the limit, and computes that flag with the same
  authorizer. An absent flag (an older server) counts as no bypass, so a
  moderator there joins a full room from the tree instead. **Buddies differs
  from the tree here:** the tree's room row still lets the click through and
  shows "n/max", and the server refuses it.
- **The Join gap.** The client cannot see every refusal. It holds no
  per-room connect flag (`CONNECT_VOICE` is checked nowhere in the client),
  so in a room the viewer can read but may not connect to, every member there
  offers Join; the first click is refused with the server's error toast and
  starts the join backoff (a password refusal does not), and a refused switch
  keeps the current call. The tree's room row has the same gap. Between a
  reconnect's `auth_ok` and its `ready`, the menu can offer a room the member
  has since left, as the tree's rows can. A room the viewer cannot read sends
  no voice state, so it shows no voice icon and no Join.

Code: `src/features/members/buddies/` (`activityGroups.ts`,
`buddiesRenderer.ts`, `buddyContext.ts`, `buddiesTitle.ts`, `buddiesSetup.ts`,
`joinTarget.ts`, `joinInputs.ts`), `src/features/members/memberVoice.ts`,
`src/styles/app/buddies.css`.

---

## 3. Direct messages

DM mode (`sidebarMode: "dms"`) renders from `dm.store` (`channels` list, each with
recipient, last-message preview, unread).

| State                         | Trigger                                              | Target reaction                                                                                                                                                                                                                                                       |
| ----------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ready`                       | `ready.dm_channels`                                  | DM list sorted by recency                                                                                                                                                                                                                                             |
| `empty`                       | No DMs                                               | "No direct messages yet" + "Start one from a member's profile"                                                                                                                                                                                                        |
| open DM                       | `dm_channel_open`                                    | Prepend/move-to-top, dedup (already `addDmChannel()`, `stores/dm.store.ts`)                                                                                                                                                                                           |
| close DM                      | `dm_channel_close`                                   | Remove from list                                                                                                                                                                                                                                                      |
| new DM message                | `chat_message` in a DM                               | `updateDmLastMessage` (unread bump + reorder) unless the message is own or the reader is looking at that active DM (`!isChannelAway`: window focused, its loaded window attached, and the list at the live tail); `updateDmLastMessagePreview` (no bump) then (P4-03) |
| last-message empty            | Never messaged                                       | "No messages yet" fallback, keyed on an empty `lastMessageAt` (`dmPreviewText()`, `features/direct-messages/SidebarDmHelpers.ts`)                                                                                                                                     |
| last message edited / deleted | `chat_edited` / `chat_deleted` / `chat_bulk_deleted` | `reviseDmLastMessage` swaps the preview text; a delete blanks it, then takes the last message from `GET /dms` unless a newer message has already replaced it                                                                                                          |

### 3.1 Opening a DM

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant P as Member profile popup
    participant API as api.ts
    participant DM as dm.store
    U->>P: "Message" on a member
    P->>API: POST /dms {recipient_id}
    API-->>P: DM channel
    P->>DM: open DM mode + focus channel
    Note over U,DM: on a newly created DM the server sends dm_channel_open to the recipient
```

### 3.1b The DM side panels

A 1:1 DM shows the partner's profile panel (`features/direct-messages/DmProfileSidebar.ts`:
name, @username under a nickname, custom status, about, note, Report, Block)
and a group shows its member panel, both in the slot beside the chat. On a
computer they open with the conversation while the saved preference is on
(`features/direct-messages/dmProfilePanel.ts`, `GroupMemberPanelController.ts`). On the
phone layout neither opens by itself: the header's profile button opens the
member profile sheet (`features/direct-messages/dmProfileSheet.ts`), the members button
opens the group panel as an overlay that Back closes, and the saved preference
is left alone. Turning the device across the phone layout closes or restores
the panels.

### 3.1c People (DM mode's home)

People (`features/people-home/`) lists everyone on the server but you and
the people you blocked, with Message on each row and an Active now column of
people playing a game or in a server voice room; a card opens that person's
DM. In Command Deck on a desktop the list is a roster
(`peopleRoster.ts`, `peopleRosterRow.ts`): filters Online, All, In voice and
Playing with their counts, a search that "/" focuses, the people grouped by
status, and columns for name and role, status, activity (the game with its
play time, updated each minute, or the custom status), voice room (with its
mute and a Join that follows the Buddies Join rule, `joinTarget`) and the
Message and Call buttons. Classic and the phone layout keep the list; a
window that crosses the phone layout swaps the two.

### 3.1a Group DMs

One picker covers 1:1 and group creation
(`features/direct-messages/MemberPickerModal.ts`): selecting a single member opens a
1:1 DM, selecting two or more creates a group (cap
the `MAX_GROUP_DM_PARTICIPANTS = 10` constant in `lib/constants.ts`) — "new conversation"
is one intent, so the user is not asked to choose DM-vs-group up front. Group
DMs are `channels` rows with `type='dm'` and `is_group=1` server-side
(migration 028), so leaving a two-person group does not collapse it back into
a 1:1. "Rename Group" / "Leave Group" affordances live in the DM row context
menu (the contextmenu handler in `renderDmItem()`, `features/direct-messages/DmSidebar.ts`; leave doubles as "Close DM" for 1:1s);
ring/incoming calls work the same as 1:1 DMs (`call_ring` fans out to every
other participant).

### 3.2 Blocking

Blocking gates DM delivery server-side (a blocked user can't post into the DM,
and `IsEitherBlocked` is bidirectional). **Target UX:**

| Action        | Reaction                                                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Block user    | Confirm → block; DM composer becomes read-only with "You've blocked this user. Unblock to send messages."                                                    |
| Being blocked | Composer read-only with a neutral "You can't message this user right now." (do not reveal the block state explicitly — the server returns a generic refusal) |
| Unblock       | Composer re-enables                                                                                                                                          |

> **✅ Wired (composer gating).** DM block state now drives the same
> disabled-with-reason composer mode (see [messaging.md §2](messaging.md)) via
> `blocks.store`. `blockedByMe` is loaded authoritatively from `GET /blocks` on
> every `ready` (`applyReadyBlocks`, `features/direct-messages/wsHandlers.ts`) → the explicit "You've blocked this user…"
> reason. `blockedByThem` is inferred from a refused DM send (`ErrBlocked` →
> `FORBIDDEN`, bidirectional) → the neutral "You can't message this user right
> now." reason, and is cleared on the next `ready` so a reconnect re-evaluates.
> `ChannelController` reads `dmComposerBlockReason(recipientId)` and subscribes to
> `blocks.store`, so an unblock (shrunken `GET /blocks`) re-enables the composer
> live. `blockedByMe` takes precedence when both directions apply.
>
> **✓ Implemented (2026-07/08).** The in-client **Block/Unblock** affordance now
> lives in the member context menu (`AdminActions.ts` renders the item;
> `MemberList.ts` passes it through; the `onToggleBlock` handler in `createSidebarMemberSection()` (`pages/main-page/SidebarMemberSection.ts`) calls
> `api.blockUser`/`api.unblockUser`, updates `blocks.store` via
> `setUserBlockedByMe` for an instant local un-gate, and confirms with a
> success toast — or an error toast on failure).

---

## Source of truth

`src/features/channels/ChannelSidebar.ts` (+ its siblings `channelListRender.ts`, `voiceSidebarRows.ts` and `sidebar/`),
`src/features/members/MemberList.ts`, `src/features/messaging/TypingIndicator.ts`,
`src/features/direct-messages/DmSidebar.ts`, `src/features/direct-messages/DmProfileSidebar.ts`,
`src/pages/main-page/SidebarArea.ts`, `SidebarMemberSection.ts`,
`src/features/direct-messages/SidebarDmSection.ts`, `SidebarDmHelpers.ts`, `src/stores/channels.store.ts`,
`members.store.ts`, `dm.store.ts`, `src/app/dispatcher.ts` (+ `src/features/{channels,direct-messages}/wsHandlers.ts`);
server `Server/service/channel.go`, `dm.go`, `block.go`.
