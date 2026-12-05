# Messaging — target UX

**Verified against:** commit `5630aa1`, 2026-08-04
Part of the [Client UX Specification](README.md). Shared vocabulary and the error
matrix live in the [README](README.md).

Covers the chat surface: loading history, the composer, sending (optimistic),
edit/delete, reactions, attachments, replies, pins, search, read/unread,
slow-mode, and announcement read-only gating.

---

## 1. Message list — states

The list renders from `messages.store` (`messagesByChannel`, capped 500/channel).

| State           | Trigger                                                 | Target reaction                                                                                                                                 |
| --------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `loading`       | Channel opened, history fetch in flight, nothing cached | **In-region loading placeholder** in the message area                                                                                           |
| `ready`         | Messages present                                        | Virtualized list                                                                                                                                |
| `empty`         | Loaded, zero messages                                   | "This is the beginning of #channel." welcome state (already `renderEmptyState()`, `features/messaging/MessageList.ts`)                          |
| `loading older` | Scroll within ~2 viewports of the top with `hasMore`    | Top spinner while `prependMessages` resolves (already the scroll-top `hasMore` branch of `handleScroll()`, `features/messaging/MessageList.ts`) |
| `error`         | History fetch failed                                    | **Inline section error + Retry** in the message area                                                                                            |

> **✓ Implemented (2026-07).** `messages.store` tracks a per-channel
> `historyLoadState` (`loading` / `error`, absent = idle); `loadMessages` sets it
> synchronously before the fetch and `setMessages` clears it. With no rows,
> `MessageList` renders the matching region state: a `.messages-loading` spinner
> placeholder, or `.messages-load-error` with an inline **Retry** button
> (`onRetryLoad` re-invokes `loadMessages`) — no toast. The welcome/empty state
> renders only once the channel is actually loaded and empty.

### 1a. Log density

Command Deck on a desktop has a third chat density beside Cosy and Compact:
**Log**, one line per message with the time, an 18 px avatar and the name in a
gutter at the left (`src/styles/app/deck-chat.css`, sizes in
`message-list/logGutter.ts`). Log is the default in Command Deck on a desktop.
Settings > Appearance > Chat density (Cosy, Compact, Log) picks it there
(`features/settings/appearanceDeck.ts`); Classic and phones keep the Compact
toggle.

- **Storage.** `chatDensity` (`"cosy"` or `"log"`) sits beside `compactMode`
  and is read only in Deck desktop: a stored `"log"` wins, then Compact, then a
  stored `"cosy"`, then the default, Log. Classic and phones read `compactMode`
  only. Picking Log stores only `chatDensity: "log"`, so Classic and phones keep
  their Compact choice; Cosy and Compact store `"cosy"` and set `compactMode`. One writer,
  `applyChatDensityClasses()` (`src/lib/prefs/chatDensity.ts`), puts exactly
  one of `html.chat-log` and `html.compact-mode` on the page, or neither; it
  runs at startup and again when the window moves onto or off the phone
  layout. The Compact toggle, shown in Deck desktop only if the row is
  reverted, also stores `"cosy"` there, so it always leads out of Log.
- **Which lists draw it.** `syncLogFit()` (`message-list/listDensity.ts`) puts
  `log-fit` on a list root in the main chat (not a feature view, the call chat
  or the thread panel) from 560 px wide and keeps it down to 544 px, in every
  density, at mount and at the start of every resize pass. Log's rules need
  both `html.chat-log` and `log-fit`; any other list draws as Cosy. Server rows
  (call, group, pin and welcome rows) keep Cosy's look in a Log list.
- **The tight step.** Below full Log, the same function adds `log-tight` beside
  `log-fit` from 360 px, and a list already in Log keeps it down to 344 px, so
  the main chat keeps Log with a thread open beside it. Its rows have no avatar
  and a 72 px name column (`LOG_TIGHT_WHO_PX`); the time column is unchanged.
  One writer, `syncLogFit()`.
- **Heights.** `appliedDensity()` reads `"log"` from those two classes, and
  `"log-tight"` when the list also has `log-tight`, so a list going in or out
  of Log, or between its steps, re-estimates in one resize pass, as a Compact
  change does. Log's row estimate is a 25 px line (31 px with a first row's
  margin), 21 px per wrapped line in a text column 224 px narrower than the
  list (184 px in the tight step), a 22 px reply quote line, and media boxes
  capped at the text column.
- **Labels.** In Command Deck the day and NEW dividers also carry a Log label
  ("Today · Sat 28 Nov"; "NEW · 3" with an Esc hint), created by
  `message-list/logLabels.ts` from a chunk that loads only in Deck
  (`logLabelsLoad.ts`), hidden everywhere but on a list drawn in Log, and 32 px
  tall like the dividers they replace.

---

## 2. Composer — permission & connection gating

This is the spec's canonical example of **permission-as-affordance**. The
composer must reflect, _before the user types or sends_, whether posting is
possible.

```mermaid
stateDiagram-v2
    [*] --> Evaluate: channel mounted
    Evaluate --> Enabled: text/DM channel + SEND perm + connected
    Evaluate --> ReadOnly: announcement channel without MANAGE_MESSAGES
    Evaluate --> NoPerm: no SEND_MESSAGES on this channel
    Evaluate --> Offline: socket not connected
    Evaluate --> SlowMode: slow-mode cooldown active
    Enabled --> Sending: submit
    Sending --> Enabled: ack / next message
    ReadOnly --> [*]
    NoPerm --> [*]
    Offline --> Enabled: reconnected
    SlowMode --> Enabled: cooldown elapsed
```

| Composer state                                 | Presentation                                                                                                                                 | Reason shown                                         |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `enabled`                                      | Editable textarea, attach + pickers active                                                                                                   | —                                                    |
| `read-only` (announcement, no MANAGE_MESSAGES) | Locked bar: no buttons, the reason is the box's one line (ellipsized, full text as its title); main list and thread panel alike              | "Only moderators can post in announcement channels." |
| `no-permission`                                | Locked bar, as above                                                                                                                         | "You don't have permission to send messages here."   |
| `offline`                                      | Gated — "Reconnecting…" while retrying, "Not connected" when disconnected; the textarea uses `aria-disabled` + `readOnly` so the caret stays | connection status (README §3)                        |
| `slow-mode`                                    | Send held back with a live countdown; the textarea stays editable (`MessageInput.setSendGate`)                                               | "Slow mode — Ns"                                     |
| `uploading`                                    | Send disabled until uploads settle or are removed (an in-flight upload's owner blocks `handleSend()`, `features/messaging/MessageInput.ts`)  | per-attachment progress bar                          |

**Per-channel drafts (UX-1).** Switching away from a channel stashes its unsent
state — text, reply target and staged upload ids — in `ChannelController`'s
`draftByChannel`, and restores it when the user returns; a send that consumes
the draft leaves nothing behind. Mid-edit, the draft the edit displaced is
stashed and the edit text itself is dropped (restored outside edit mode it
would send as a duplicate); cancelling or sending an edit also restores that
displaced draft (P1-08). A reply whose target was deleted meanwhile is
dropped, and a staged upload older than
`attachmentTtlMs()` (five sixths of the `staged_lifetime_seconds` auth_ok
advertises, 20 h on a current server; 50 min on an older server with a ~1 h
sweep) is dropped with an "attach it again" notice. Gating the composer
(offline, no permission) uses `aria-disabled` + `readOnly` rather
than the `disabled` attribute, so a mid-sentence caret is never dropped to
`<body>`; paste-to-upload and ArrowUp-to-edit are ignored while gated. Slow mode
gates only Send (and a picked GIF), leaving the draft editable. A
refused Send shows the reason on the composer's refusal line (linked by
`aria-describedby`, kept current as the slow-mode countdown ticks).

**Chat bar buttons (user setting).** Settings → Text & images has one switch
each for the emoji, sticker, GIF, Poll and voice-message buttons
(`features/messaging/composerButtons.ts`, local prefs `composerShow*`, all on
by default). A switch hides its button in every open composer at once through
`onPrefChange`; it only removes the icon, so the emoji and GIF shortcuts still
open the picker. Switching a button back on never shows one the server or host
left out (no stickers, polls or voice messages). Send and "+" cannot be hidden.
Sticker and Poll are tiles in the "+" menu, so their switches add or remove
the tile; a composer without "+" (a thread's) keeps Sticker in its bar.

**Command Deck message box.** In Command Deck, `composer/composerDeckLoad.ts`
loads `composer/composerDeck.ts` after the composer mounts, which adds a tag
naming the chat ("#general", "@name") before the text box, a hint line with the
send keys in the box's 20 px bottom padding, and the primary look on Send;
`deck-composer.css` shows them only in the main chat of a desktop window taller
than 560 px (the tag at any height), never in the thread panel, the call chat,
a feature view or on a phone, and a failed load leaves the box as it was.

> **✓ Implemented (2026-07).** The server sends an authoritative per-channel
> `can_send` in the ready payload (`ws/serve.go` `channelCanSend`, mirroring
> `MessageService.checkSendPermission`: READ|SEND, plus MANAGE_MESSAGES for
> announcement, admin bypass, channel overrides). `channels.store` carries it as
> `Channel.canSend`; `MessageInput.setDisabled(reason)` disables the composer
> with a visible reason, and `ChannelController` derives that reason from
> `can_send` + channel type + connection status. Older servers that omit
> `can_send` default permissive. The slow-mode countdown has since shipped too
> (see §8); DM block-state gating is handled via `dmComposerBlockReason` in the
> same composer-reason derivation.

---

## 3. Sending — optimistic lifecycle

**Target: send is optimistic.** On submit, the message renders immediately in a
`pending` state, then reconciles against the server.

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant C as Composer
    participant S as messages.store
    participant WS as ws.ts
    participant SRV as Server
    U->>C: type + Enter
    C->>S: addPendingSend(correlationId, optimistic row)  %% renders "sending…"
    C->>WS: chat_send{correlationId, channel, content, reply_to, attachments}
    alt server accepts
        SRV-->>WS: chat_send_ok{id=correlationId, message_id, timestamp}
        WS->>S: confirmSend(correlationId, message_id, timestamp)  %% row → "sent", real id
        SRV-->>WS: chat_message (broadcast)
        WS->>S: addMessage — reconcile: replace pending row, do not duplicate
    else server rejects
        SRV-->>WS: error{code}  %% SLOW_MODE / RATE_LIMITED / FORBIDDEN / INVALID_INPUT
        WS->>S: markSendFailed(correlationId, code)  %% row → "failed", Retry
    else transport drop
        WS-->>S: markSendFailed(correlationId, code)  %% channel full → "NETWORK"; closed/not-open → "OFFLINE"
    end
```

| Optimistic state       | Presentation                                                                                   | Transition                                |
| ---------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `pending`              | Row shown dimmed with a subtle "sending" affordance                                            | `chat_send_ok` → `sent`; error → `failed` |
| `sent`                 | Normal row; the subsequent `chat_message` broadcast reconciles (same `id`), never duplicates   | —                                         |
| `failed`               | Row marked failed with **Retry** and **Delete draft**; content preserved                       | Retry re-sends with a new correlation id  |
| `failed` (pre-restore) | Row kept with its text; says the server was restored — check the conversation before resending | Retry re-sends the same id (OC-0476)      |

**Reconciliation contract:** the correlation id (`ws.ts` per-send UUID, echoed as
`chat_send_ok.id`) is the join key. `addMessage` from the broadcast must detect an
existing pending/sent row for that id and replace-in-place rather than append.

> **✓ Implemented (2026-07).** `messages.store` now has `addOptimisticMessage`
> (pending row), `confirmSend` (stamps the real id + "sent" on the `chat_send_ok`
> ack), `markSendFailed`, and `removeOptimistic`; `addMessage` reconciles the
> broadcast by real id (idempotent, replay-safe) with a defensive author match.
> `ChannelController.performSend` renders the pending row and `MessageList`
> shows pending (dimmed) and failed (reason + **Retry** / **Delete**) states.
> Failures are precise: the server now echoes the request id on error replies
> (`ws/handlers.go` → `buildErrorMsgWithID`), so the dispatcher's `error` handler
> maps `SLOW_MODE` / `FORBIDDEN` / `RATE_LIMITED` / `BAD_REQUEST` to the exact
> row (`handleMessagingError`, `features/messaging/wsHandlers.ts`), and an offline send is shown failed rather than dropped.
> The transport-drop arm is wired too: `ws.ts` notifies `onSendFailure(id, code)`
> when `ws_send` fails locally (channel full → `NETWORK`, closed/not-open →
> `OFFLINE`), and the dispatcher fails the matching pending row — fire-and-forget
> sends (typing, presence) have no pending entry and stay silent by design.

---

## 4. Edit / delete

| Action                   | Target UX                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Edit (own message)       | Inline edit in the composer (`startEdit`, `MessageInput.ts`); the frame's envelope id is tracked (CLI-08) and resolved by the `chat_edited` echo; a refused or dropped frame shows exactly one error and puts the text back in the composer when it is empty, so no "edited" toast is claimed before delivery                                                                                                |
| Delete (own / moderator) | **Confirmation modal** from the row (`openDeleteConfirm`, `pages/main-page/ChannelController.ts`): Cancel is focused, and Shift-click deletes without the dialog; the frame's envelope id is tracked (CLI-08) and resolved by the `chat_deleted` echo; a refused or dropped frame shows one error instead of a false success, and the button is disabled with the connection reason while the socket is down |
| Delete (no permission)   | The delete affordance is not offered on others' messages unless the user has MANAGE_MESSAGES                                                                                                                                                                                                                                                                                                                 |

A frame counts as dropped when the socket leaves `connected` before its echo
arrives; if several edits fail together, only the newest is put back. A tracked
entry still unechoed after 90 s on a socket that stayed connected is dropped
silently (`TRACKED_ACTION_EXPIRY_MS`, `ChannelController.ts`): the frame reached
the server, and the echo can miss this client when it left the channel first.

Deleted messages are soft-deleted (kept as a tombstone in the array, `deleted:true`)
so surrounding context and reply references stay intact.

---

## 5. Reactions

| Action              | Target UX                                                                                                                                                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add/remove reaction | Optimistic pill toggle + count adjustment, reflecting `me`; `reaction_update` echo reconciles; failure rolls the pill back                                                                                                                                                            |
| Emoji picker        | `EmojiPicker`: the full Unicode set (`features/messaging/emojiCatalog.ts`, data lazy-loaded on first open), a remembered skin tone, recent-emoji memory (`owncord:recent-emoji`). In Command Deck on a desktop it opens above the emoji button and names the emoji under the pointer. |

> **✓ Implemented (2026-08).** The pill toggles on the click:
> `ReactionController.sendReaction` applies the toggle locally
> (`addOptimisticReaction`, `stores/messages.store.ts`; its reducer is in
> `features/messaging/reactionState.ts`) under the send's WS
> envelope id — the same correlation scheme as §3's optimistic rows.
> `updateReaction` consumes the matching self-echo instead of re-applying it
> (the delta arithmetic would double-count), other users' echoes apply
> normally, and an error reply or transport failure rolls back exactly that
> toggle (`rollbackReaction`, wired in the dispatcher's error and
> send-failure handlers). The pill reverting is the failure feedback — no
> toast on top.

**Who reacted (✓ implemented 2026-08):** hovering (or focusing) a reaction pill
for 300 ms fetches the reactor list and shows a tooltip reading
_"alice, bob, carol and 4 others reacted with 👍"_. The debounce keeps a pointer crossing a row of pills fires no requests.
The list comes from `GET /channels/{id}/messages/{messageId}/reactions/{emoji}/users`
(oldest first, capped at 100 server-side) and is cached per message+emoji in
`features/messaging/reactionUsers.ts` (the tooltip component renders it); a
`reaction_update` for that message evicts every one of its lists, since the
event names only the emoji that changed.
Usernames are inserted as text nodes — never markup.

---

## 6. Attachments

The composer supports file attach with client-side validation and per-item
upload state (already thorough — `MessageInput.ts`).

**The "+" menu.** The chat bar is "+", the text, GIF, emoji, the mic and
send; "+" opens a menu of tiles (`features/messaging/attachSheet.ts`). On a
computer it is a two-wide grid above the bar (`role="menu"`, arrow keys move,
Escape closes and hands focus back to "+") with Upload, Poll and Sticker. On
the phone layout it is a bottom sheet with Take photo
(`accept="image/*" capture="environment"`), Gallery (`accept="image/*,video/*"`,
several at once), Files (any file, several at once) and Poll; stickers stay a
tab of the smiley's picker there. Each file tile has its own hidden input; all
three feed `handlePasteFile()`. With uploads off the file tiles go and "+"
stays usable for Poll and Sticker; it is disabled only when nothing is left. A
tile tapped after the composer locked does nothing, and locking it closes an
open menu. On a phone row the mic and send take turns: the mic shows while
there is nothing to send, send once there is text or a picked file.

| State      | Presentation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| selected   | Thumbnail/chip per file                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| validating | Reject oversize files inline via `showUploadError`: a size pre-check in `handlePasteFile()` (`features/messaging/MessageInput.ts`) against `authStore` `uploadPolicy.max_upload_bytes` from `auth_ok`, falling back to 100 MiB when absent, and a file-type pre-check against its `blocked_extensions`/`allowed_extensions` (the server's rule: case-insensitive, the final extension only). With no lists any file type is accepted; the server decides. When the server advertises `0`, uploads are disabled: the attach button is disabled with a tooltip and a pasted file is refused |
| uploading  | Per-item progress bar; **send disabled** until all settle (the per-item uploading preview in `handlePasteFile()` + the `handleSend()` upload guard, `features/messaging/MessageInput.ts`). The bar is indeterminate until the Rust HTTP proxy's first `upload-progress` tick, then determinate. Removing the chip (×) aborts its `POST /uploads` and frees Send at once, with no error shown                                                                                                                                                                                              |
| uploaded   | Chip ready; ids attached to the `chat_send` payload                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| failed     | Inline error on the chip with remove/retry                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

Upload goes through `POST /uploads` (multipart). **✓ Implemented (2026-07):**
`uploadFile` now honors the global 401 handler like every other call — a 401
calls `onUnauthorized` (clearAuth → connect page with "Your session expired —
sign in again.") and throws `ApiClientError(401)`.

**Inline players (✓ implemented 2026-08):** a received attachment renders by MIME
family, not as a download chip for everything but images:

| MIME                                                                                               | Rendering                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `image/*` except `image/svg+xml`                                                                   | Inline `<img>` (existing)                                                                                                                                                                                                                                                                                                                                                                                             |
| `video/mp4`, `video/webm`, `video/ogg`, `video/quicktime`; `application/octet-stream` named `.mov` | Inline `<video controls preload="metadata">` capped at 300px tall (a 16:9 placeholder until the real ratio is known), with the download button on hover or keyboard focus; a file with no picture (audio-only, or a codec the device lacks) switches to the audio player with "Video picture cannot be shown on this device"; a file the engine cannot decode becomes the download chip with "Can't play this format" |
| `audio/mpeg`/`mp3`, `audio/ogg`, `audio/opus`, `audio/wav`, `audio/webm`                           | Inline `<audio controls preload="metadata">` row with filename, size and download                                                                                                                                                                                                                                                                                                                                     |
| anything else, including `image/svg+xml`                                                           | Download chip                                                                                                                                                                                                                                                                                                                                                                                                         |

Both player families are allowlists, not `video/`/`audio/` prefix tests: an
unknown container gets a chip rather than a player that fails to decode. The
server types a QuickTime upload (`ftyp` brand `qt  `) as `video/quicktime`;
the extension check covers `.mov` files stored before it did. SVG is
excluded from every inline path because it can carry script.

`/api/v1/files/{id}` is permission-checked, so a player cannot point at the raw
URL. The source is fetched through the same cert-pinned proxy with the session
bearer token that images use, then handed over as a `blob:` URL — deliberately
not the image path's base64 data URI, which would inflate a 50 MB video into a
string and park it in the LRU + IndexedDB caches.

---

## 7. Replies, pins, search, read/unread

| Feature     | Target UX                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reply       | Reply target chip above the composer (`setReplyTo`/`clearReply`), and the row it answers tinted in the accent colour while it is open; `reply_to` sent; rendered as a quoted preview                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Pin/unpin   | Offered only with `MANAGE_MESSAGES` or in a DM (else hidden, and the pinned panel is read-only); optimistic (`setMessagePinned()`, `stores/messages.store.ts`) and synced from the `chat_pinned` broadcast; pinned panel lists them newest-pinned first, empty state "This channel doesn't have any pinned messages… yet!" (`features/messaging/PinnedMessages.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Search      | Overlay with a status line cycling _type-N-chars → searching → results → no results → failed_ (already thorough: `doSearch()`/`setStatus()` in `features/navigation/SearchOverlay.ts`); abort in-flight on new query, and clearing or shortening the query below the minimum aborts it too, so a late response never repaints old hits. Whole-server by default (D4), with a "Whole server" / "in #channel" scope control when the overlay opened on a channel (never behind the NSFW gate, B9-7). Newest-first, with "Load more" paging through `next_before`. Picking a hit jumps to it without closing the panel (Escape or the backdrop closes), so the reader can walk several. Each hit names its author by display name, followed by a muted `@username` when the two differ. In Command Deck on a desktop (`searchDeckHead.ts`) the same overlay drops down under the search box it opened from (the focused top-bar button or chat header box, else whichever is laid out, else centred) and returns focus to it on close; its head holds the scope, chips that add `from:`, `in:`, `has:` and `before:` to the query, and a Newest / Best sort radio group (Best sends `sort=relevance`, which the server does not page, so it has no Load more). Results are grouped by channel (`searchGroups.ts`: `role="group"` per channel, rows reordered so indexes, clicks and arrow keys follow the painted order, also after Load more); a phone flip closes it |
| Read/unread | Unread badge per channel; cleared on focus (`setActiveChannel`); incremented for non-active, non-own messages **and** for the active channel while the reader is away (`isChannelAway`, `stores/readState.ts`: window unfocused via `document.hasFocus()`, its loaded window detached, or its list scrolled more than the 100 px auto-scroll threshold from the live tail (`setLiveTailInView`); P4-03; `handleChatMessage`, `features/messaging/wsHandlers.ts`); scrolling the focused window to the bottom of the channel marks it read via `mark_read` (`MessageList`); replayed frames count like live ones; focus emits `channel_focus` for server read-state                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

**Read-state target rule:** unread counts are **not** suppressed during
reconnect replay — a replayed frame increments its channel exactly as a live one
does, because catching up 500 buffered messages _did_ happen while the reader was
away (`features/messaging/wsHandlers.ts`). The local replay classifier (`isReplayFrame`,
`features/messaging/wsHandlers.ts`) gates only the desktop notification/sound/taskbar flash and
the `@here` mention badge, never an unread count.

**Jump-to-bottom count (P4-03 step C):** while the reader is scrolled away from
the bottom, the ↓ button shows how many messages from other people were appended
below the view (`formatBadgeCount`, so "99+" from 100). Own messages, pending
sends, prepended history and a wholesale window replacement (a jump to present
or a reconnect resync) never count; the count clears on return to the bottom
(`MessageList`). When any of them mentions the reader, the badge shows the
mention count in the mention red instead, as a channel's sidebar badge does.

**Reading position on a revisit:** a channel left scrolled up, with nothing new
on return, opens where the reader left it (the topmost row and its offset, per
channel, for the session: `message-list/readingPositions.ts`). Unread on return
opens at the NEW line instead; a list left at its bottom, a detached window, or
a remembered row that is no longer loaded opens at the bottom.

**Deferred to P4-04 (server read-on-open):** the server still advances a
channel's read state when `channel_focus` lands, and `handleAuthOk` sends it
for the active channel on every `auth_ok` — including a reconnect while the
window is unfocused — so the unread (and the mention total) a full `ready`
restates for that channel can still be cleared server-side. The client-side
counting above is the delivered P4-03 behaviour.

**New-messages divider (✓ implemented 2026-08):** opening a channel that had
unread messages renders a red **NEW** line above the first one. Opening the
channel clears the badge, which destroys the only record of where the reader had
got to, so `setActiveChannel` snapshots the count first
(`channels.store.getUnreadOnOpen`); MessageList reads it once at mount and places
the line above the last _N_ loaded messages. On a revisit the cached rows predate
what arrived while away, so the line waits for the refetched tail to land and
is then inserted on its own, without redrawing the rows already shown.
Consequences of that derivation: the line is suppressed while the message window
is detached (a slice around some old message is not the tail), and it clears on
the next visit, when the snapshot is 0.
The message under the line never renders as a grouped continuation of the one
above it. A snapshot at the wire cap (`unread_count` is capped at 100, see
`docs/protocol.md`) is only a lower bound, so the line stays above the oldest
loaded message as older history loads rather than latching to a derived row.
The exact boundary needs the last-read message id, which `ready` does not carry.
**Unread bar and open at the divider (P4-03):** while the visit carries an unread
snapshot, a bar at the top of the message region reads "_N_ new messages since
_time_" (the time is the message the line latched to; `formatBadgeCount` gives
"99+ new messages", with no time, at the wire cap). Its **Mark as read** button
sends `mark_read` and hides the bar, as does reaching the true bottom (within 1 px,
not the 100 px near-bottom used for stick-to-bottom) with the window focused; the
bar stays while a revisit's divider is still deferred, and a reader already at the
true bottom is marked read once it settles. The count is also announced
through a persistent `role="status"` live region outside the hidden bar, once when
it first appears. The NEW line stays for the visit. The list opens scrolled to the line
rather than the bottom, and a deferred (revisit) line moves the view when it
lands, provided the reader has not scrolled away. The server still marks a channel
read when it opens, so the bar covers only the visit in progress.

**Explicit mark-as-read (✓ implemented 2026-08):** the channel context menu gains
**Mark as Read** (disabled when the channel is already read, absent for voice
channels), and the server name menu gains **Mark as Read** for the whole
server (also Shift+Esc), shown only while a server channel is unread. It is not
a header icon: an icon that came and went with read state wrapped a long server
name's header row and moved the channel list under the pointer. Both go through `stores/readState.ts`,
which sends the `mark_read` WS message and clears the local badges. `mark_read`
rather than `channel_focus`: focus also rebinds the connection's focused channel,
which would misroute unread bookkeeping for the channel actually on screen.

**DM badges (✓ implemented 2026-08):** the DM sidebar renders the real unread
count ("99+" from 100 up; a red mention count outranks it) instead of a bare dot. The ready
payload's `dm_channels[]` and `GET /dms` both carry `mention_count` — the
`GetUserDMChannels` query reads it from `read_states` — so a DM mention badge
survives a reconnect or a REST reload of the DM list instead of resetting to 0.

---

## 7a. Jumping to a message

Every affordance that can jump — a search hit, a pinned entry, the quoted
reply bar above a reply, an `owncord://message/…` permalink pasted into chat or
opened from the OS, a clicked message notification — goes through one path
(`lib/nav/messageNavigation.ts` registry → `features/messaging/MessageJump.ts`), so they
behave identically. A reply never groups into the previous message, so it
always keeps its quoted-parent header (`shouldGroup`).

| Step                                  | Target UX                                                                                                              |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Target loaded                         | Scroll to the row, keep it centred while rows above resize (~3s), and flash it (`.highlight-flash`, 1.5s)              |
| Target not loaded                     | Fetch `GET /channels/{id}/messages/around/{messageId}`, replace the channel's window with it, then scroll + flash      |
| Target in another channel             | Open that channel first, then the above — the jumper owns the switch so the fetch is sequenced after it, not racing it |
| Channel not visible / message deleted | Toast and stay put; never blank the chat area on an unresolvable link                                                  |

**Detached windows.** An around-window whose `has_more_after` is true is
_detached_: the bottom of the list is history, not "now". While detached the
store refuses to append live broadcasts (they belong below a gap, and splicing
them on would be a lie about ordering) and the message list shows a **Jump to
Present** pill. Clicking it reattaches and refetches the live tail. Scrolling
further up (`prependMessages`) keeps the window detached; only a fresh tail
fetch reattaches. A window also detaches when a history fetch fails with
delivered rows still on screen (they may end short of the live tail), and when
a full-resync splice past the row cap trims its newest end to keep the reader's
row (`features/messaging/historyWindows.ts`). A reload (a reconnect's resync or
a revisit) whose pages stop short of the rows a scrolled-up reader is on, with a
gap between, keeps those rows as a detached window and leaves the newer pages to
Jump to Present (`features/messaging/historyGap.ts`); a reader at the bottom
follows the new tail instead.

**Permalinks.** The hover action bar's _Copy Message Link_ yields
`owncord://message/{channelId}/{messageId}`. Pasted back into chat, that link
renders as a compact chip (channel name + _Jump_) rather than a bare URL; a
link to a channel the reader cannot see stays plain text.

---

## 7b. Mentions

The server resolves mentions at send time and ships `mentions` (user IDs) +
`mentions_everyone` on `chat_message`, `chat_edited` and REST history, plus a
per-channel `mention_count` in `ready`. `<@id>` and `<@&id>` tokens resolve the
same way; the roles that cleared the ping gate ride as `mention_roles` (WP 6.3f-1),
and a client counts a role mention only when it is listed there. The client treats those fields as
authoritative and only falls back to parsing `@tokens` locally when an older
server omits them.

A mention in a channel the reader is **not** viewing never arrives as a
`chat_message` (that is delivered only to the channel's topic subscribers), so
the server pushes a per-user `mention_count` frame with the reader's new total
when a mention raises their badge, and the lowered total when a delete or purge
reverses it (DP-27). The count is the server total, not a delta, so a lost or
duplicated frame still converges. The client ignores the frame for the active
channel (whose own `chat_message` already handles the badge, including while the
window is unfocused) and for a DM-channel id (`handleMentionCount`,
`features/channels/wsHandlers.ts`).

| Surface               | Target UX                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@username`           | Highlighted **only** when it resolves — against the server's `mentions` list or `membersStore` (case-insensitive). An unresolvable `@nobody`, an email local part (`mail@example`) or an address-shaped `@bob@example.com` stays plain text                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `@everyone` / `@here` | Highlighted only when `mentions_everyone` is true; a sender without `MENTION_EVERYONE` produces ordinary text with no mention semantics anywhere in the client                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Mention of _you_      | The `@token` gets `.mention-self` **and** the whole row gets `.mentioned` (left accent + tinted background)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `#channel-name`       | Rendered as a clickable chip when the name resolves in `channelsStore` (DM channels excluded); click / Enter routes through `navigateToChannel`, the same activation path the sidebar and quick switcher use                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Channel badge         | `mentionCount` per channel, seeded from `ready`, kept live per `setMentionCount`: incremented on an incoming `chat_message` that mentions you in a channel you are not viewing, or in the active channel while the window is unfocused, its loaded window is detached, or its list is scrolled away from the live tail (`isChannelAway`, `stores/readState.ts`; a focused active channel is skipped), and set from the server's per-user `mention_count` frame (raising or lowering it) for a channel you are not viewing; for the active channel it is ignored while you are present, and while you are away (`isChannelAway`) it may only lower the badge, never raise it. Cleared on activation alongside unread. A server channel shows plain unread as a bold name and pill with no count; the red `.mention-badge` carries the only count |
| Notification          | "_X_ mentioned you in #channel" for a direct mention or an honoured `@everyone`. The **Suppress @everyone** preference drops only `mentions_everyone`-driven notifications; a message that also names you still notifies. DND still silences the popup and the chime                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Composer              | Typing `@` opens `MentionAutocomplete` (up/down/enter/tab/escape), filtered by username or display name. Prefix matches list before substring matches; within each group, members who posted most recently in the channel's loaded history come first (never you), then the rest alphabetically. A row with a distinct display name shows it as the label with `@username` in the detail line. `@everyone`/`@here` appear only when your role holds `MENTION_EVERYONE`. Selection inserts `@username ` and the popup owns Enter so a half-typed mention never sends                                                                                                                                                                                                                                                                             |

**Editing rule:** an edit re-resolves mentions (the row's highlight follows the
new text) but never re-notifies and never re-increments a badge — that is
enforced server-side and mirrored here by never incrementing off `chat_edited`.

---

## 7c. Markdown

Message text is rendered as Discord-flavoured markdown. Parsing is entirely
client-side — the server stores and ships the raw text — and the renderer
builds DOM nodes only: `innerHTML` is never used with message content, and
every `href` passes `isSafeUrl` first.

| Construct                          | Syntax                                    | Notes                                                                                                                                                                                                                   |
| ---------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bold / italic / underline / strike | `**b**`, `*i*` or `_i_`, `__u__`, `~~s~~` | Nest freely (`**bold *and italic***`). `_` only opens on a word boundary, so `snake_case_names` stay literal                                                                                                            |
| Spoiler                            | `\|\|hidden\|\|`                          | Obscured `role="button"` span with `aria-pressed`; revealing is per-span and one-way, and the revealing click is swallowed so a link underneath cannot open with it                                                     |
| Escape                             | `\*literal\*`                             | A backslash neutralises any markdown punctuation; escapes are inert inside code                                                                                                                                         |
| Block quote                        | `> line` at line start                    | Contiguous `>` lines merge into one quote; `>>>` quotes the rest of the message. Quotes may contain other blocks, one level deep                                                                                        |
| Heading                            | `# `, `## `, `### ` at line start         | h1–h3; the space is required, so `#nospace` and `#channel` are untouched                                                                                                                                                |
| Subtext                            | `-# ` at line start                       | One line in smaller, muted text                                                                                                                                                                                         |
| Timestamp                          | `<t:unix>`, `<t:unix:style>`              | A `<time>` in the reader's time zone and 12h/24h setting, the full date as its tooltip. Styles `t T d D f F R` as in Discord (`f` default, `R` relative)                                                                |
| Link with no embed                 | `<https://…>`                             | Shown without the brackets and left out of link previews                                                                                                                                                                |
| Lists                              | `- ` / `* ` bullets, `1. ` ordered        | Contiguous items form one list; two leading spaces nest a single level; an ordered list keeps its starting number                                                                                                       |
| Masked link                        | `[text](url)`                             | `http(s)` absolute URLs only — `javascript:`, `data:` and relative URLs render as literal source text. Shows `title=url`, and produces **no** link embed (an author who hid the address does not get it previewed back) |
| Inline code                        | `` `code` ``, ` ``code`` `                | Markdown, mentions and autolinking are all dead inside                                                                                                                                                                  |
| Code fence                         | ` ```lang ` … ` ``` `                     | The tag renders as a label and selects a lightweight highlighter (js/ts, go, python, rust, json, bash, css, html — anything else falls back to plain). Copy button unchanged                                            |

Bare URLs are still autolinked, and mention/`#channel` chips render inside
styled spans — a URL's own `_` and `*` are treated as address, not markup.

**Composer:** Ctrl+B / Ctrl+I / Ctrl+U wrap the selection in `**`, `*` and
`__` (and unwrap it when it is already wrapped); with an empty selection the
markers are inserted around the caret. Ctrl+U is only Underline; the file
picker is Ctrl+Shift+U, Ctrl+E and Ctrl+G open the emoji and GIF pickers, Page
Up / Page Down scroll the chat, and typing with nothing focused starts a
message. Escape cancels an edit or reply first; with nothing to cancel it marks
the channel read (Shift+Escape the server). Typing `#` after a space or at the start offers
channels to link, and a typed `:name:` shortcode is sent as its Unicode emoji
(custom emoji keep their shortcode, code is left as written).

---

## 8. Slow-mode

Server enforces per-channel slow-mode. **Target:** after a successful send in a
slow-mode channel, hold back Send with a live countdown (derived from the
channel's `slow_mode` seconds) and re-enable at zero; on a WS `SLOW_MODE`
rejection, snap Send to the countdown state without dropping the drafted
text.

> **✓ Implemented (2026-07/08).** `SLOW_MODE` errors mark the optimistic row
> failed with a "Slow mode — wait before sending again" reason and a **Retry**
> (via the request-id error correlation in §3). The live countdown exists too:
> the ready payload carries per-channel `slow_mode` seconds
> (`Channel.slowMode` in `channels.store`), and `ChannelController`'s
> `startSlowMode`/`refreshComposerState` gate Send (`setSendGate`) with a
> ticking "Slow mode — Ns" reason after each accepted send (`chat_send_ok`) and snap
> to the full window on a `SLOW_MODE` rejection — without dropping the drafted
> text (the textarea stays editable through the cooldown). Moderators (`canManageMessages`)
> bypass the client gate exactly as they bypass the server's limiter.

---

## Note — effective per-channel permissions (resolved)

§2's composer gating needs the user's **effective permission on the active
channel** (base role ± channel overrides, with the announcement MANAGE_MESSAGES
rule). This was resolved by **option (a)**: the server sends an authoritative
per-channel `can_send` in the ready payload, computed by `channelCanSend`
(`ws/serve.go`) as a mirror of `MessageService.checkSendPermission`. The client
consumes it directly rather than re-deriving permission math, so overrides and
the announcement rule are always correct. The delete affordance (§4) remains
role-name based; tightening it to effective per-channel permission could reuse
the same signal in future.

---

## Source of truth

`src/features/messaging/MessageList.ts` (+ `message-list/`), `src/features/messaging/MessageInput.ts` (+ `composer/`, `src/features/messaging/attachSheet.ts`),
`src/pages/main-page/ChannelController.ts`,
`src/features/messaging/MessageController.ts`, `src/features/messaging/ReactionController.ts`,
`src/stores/messages.store.ts` (+ its reducers in `src/features/messaging/`), `src/app/dispatcher.ts`, `src/features/messaging/wsHandlers.ts`, `src/lib/ws.ts`,
`src/features/navigation/SearchOverlay.ts`, `src/features/messaging/PinnedMessages.ts`,
`src/features/messaging/composer/MentionAutocomplete.ts`, `src/features/messaging/mentions.ts`,
`src/features/messaging/content/contentParser.ts` (+ `features/messaging/content/syntaxHighlight.ts`),
`src/lib/text/markdown.ts`, `src/features/navigation/channelNavigation.ts`, `src/features/notifications/notifications.ts`;
server `Server/service/message.go`, `Server/service/mentions.go`,
`Server/ws/handlers_chat.go`.
