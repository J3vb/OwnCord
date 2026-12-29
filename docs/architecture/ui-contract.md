# B9 shared UI contract

**Status:** in force from B9-2, 2026-09-23.
**Decisions:** owner Q1 (accessibility acceptance), Q8 (theme and custom
accent), with the 2026-09-23 Q8 clarification, and Q13 (visual direction: Refined
Neon), in
[b9-unified-experience-accessibility-polish.prd.md](../archive/plans/b9-unified-experience-accessibility-polish.prd.md#open-questions).
**Evidence:** [b9-shared-a11y-evidence-2026-09-23.md](../archive/plans/b9-shared-a11y-evidence-2026-09-23.md).

Every B9 feature PR builds its screens from the tokens and patterns below and
runs the shared checks in `Client/tests/e2e/support/accessibility.ts`
against its own journey. The bar is Q1's WCAG 2.2 AA-oriented checklist, not a
certification claim. Automated checks supplement the owner's review; the owner
**declined the native NVDA/Orca recordings on 2026-09-24**, and the manual OS
200 % zoom owner check was **replaced by the automated reflow evidence** in
`Client/tests/e2e/zoom-reflow.spec.ts` on 2026-09-25 (see
[Checks for a feature PR](#checks-for-a-feature-pr)). The automated evidence is
the acceptance record and no lane is blocked by the absent recordings or the
retired manual zoom check.

Four interpretations of Q1/Q8 made while implementing B9-2 were accepted by
the owner on 2026-09-23:

1. "Contrast against the theme background" means the minimum over all four
   surfaces the accent can sit on (see [Colour tokens](#colour-tokens)).
2. **Sync with OS** defaults to on, and motion is reduced when either the OS
   or the in-app toggle asks (see [Motion](#motion)).
3. `--text-faint` and `--text-micro` are for incidental text only, and are
   measured but not qualified.
4. The Q8 fallback target is the theme's tested `--accent-text`/`--focus-ring`
   token. Since Q13 it is `#2fd0ff` on neon-glow, `#a3aaf8` on dark and
   midnight, `#ff7a45` (text and focus ring) on gunmetal, and on light
   `#4150c4` as text and `#4752c4` as the focus ring.
   The default fill accents (`#00c8ff`, `#5865f2`, light's `#4f5bd5`) are
   below Q1 as text on at least one of their surfaces.

## Thresholds (Q1)

| What                                                                             | Minimum                        | Criterion                         |
| -------------------------------------------------------------------------------- | ------------------------------ | --------------------------------- |
| Text, including placeholders and status messages                                 | 4.5:1                          | WCAG 1.4.3                        |
| Large text, UI component boundaries, focus rings                                 | 3:1                            | WCAG 1.4.3/1.4.11                 |
| Pointer targets                                                                  | 24×24px                        | WCAG 2.5.8                        |
| App text scale 12–20px with Large Font, OS zoom 200%, the 940×500 minimum window | nothing clipped or unreachable | WCAG 1.4.10 as applied to desktop |

Disabled controls are exempt from contrast, as WCAG allows. Colour is never
the only signal: an error says it is an error in words.

At 800px or less (a 1280px window at 200 % zoom) the sidebar collapses to
zero width. Every entry point that lives only there — channels and DMs, the
requests inbox, the Moderation Center, Settings and My reports — must stay
reachable: the header's menu button opens the existing `.unified-sidebar` as
an overlay drawer, which closes on Escape, on an outside click and after
choosing a destination, moves focus into the drawer on open and back to the
button on close, and exposes `aria-expanded`. Above 800px nothing changes.
`Client/tests/e2e/responsive-nav.spec.ts` pins the keyboard and pointer
paths at the 640×400 zoom viewport.

Swipes. On a phone the drawer opens with a swipe right on the chat and the
member list with a swipe left, and each closes when swiped back. Both follow
the finger while the swipe lasts (`Client/src/lib/ui/panelDrag.ts`) and, on
release, open (or close) past the larger of 60 px and 40 % of the panel's
width, or on a flick (at least 30 px, at 0.4 px/ms or faster over the last
100 ms); otherwise they snap back. A swipe that is interrupted (a second
finger, the app going to the background, the window leaving the phone layout,
or a Back while the finger is down) leaves the panel as it was, and that Back
then does what it does with no drag. A panel is dragged only where its button
would open it: the member list not in a direct message, in a content view or
when it sits on the left. With Reduce motion on nothing follows the finger,
and a swipe of 60 px opens or closes the panel on release. A drag changes
none of the drawer's `aria-expanded`, focus or Escape behaviour above until
it opens or closes the panel; every swipe also has a button.

Call controls on a phone. On Command Deck on a phone, in a call, Mute, Leave
and hold-to-talk are only in the bottom bar while the voice widget is up: the
call bar, the call view and the DM call panel hide their copies only then
(`display: none`, so a screen reader meets one of each), so a widget that fails
to load leaves them in place. The voice widget does not scroll on a phone, so its call row,
with Leave and "Unsecured", is always drawn; its panels scroll on their own.
Signal and noise suppression are 44 px. While the message box has focus on a
phone, the status bar's contents hide out of a call and keep its bottom inset;
in a call the status bar stays, and the call bar and the tall widget panels
hide. On Android, Back closes the keyboard but keeps focus in the box, so the
box lets go of focus when the keyboard closes (the visual viewport grows back)
and the bar comes back; a tap on the box opens the keyboard again.

Command Deck runs on phones too, in phone browsers and in the Android app. A
new install starts on Command Deck, and an install that ran Classic before
moves to it once (settings-and-admin.md, "New installs and the move to
Command Deck").

## Colour tokens

`Client/src/styles/tokens.css` holds the dark defaults, which midnight shares
where its `THEMES` entry does not override them, and light's accent fills
(`body.theme-light`). `theme-neon-glow.css`, `theme-gunmetal.css` (the Ember
orange accent block) and the midnight, gunmetal and light entries in
`lib/prefs/themes.ts` `THEMES` override them.
`app/accessibility.css` holds High Contrast. A "surface" is any of
`--bg-primary`, `--bg-secondary`, `--bg-tertiary` and `--bg-input`. The values
are the owner's Q13 direction A, Refined Neon.

| Token                                                                     | Use                                                    | Qualified                                                              |
| ------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------- |
| `--text-normal`, `--text-muted`, `--header-primary`, `--header-secondary` | body text, secondary text, headings                    | ≥ 4.5:1 on every surface, every theme, High Contrast                   |
| `--text-link`                                                             | links                                                  | same                                                                   |
| `--text-positive`, `--text-warning`, `--text-danger`                      | success, warning and error **text**                    | same                                                                   |
| `--accent-text`                                                           | the accent used as text (selected item, active option) | same, including every preset accent                                    |
| `--focus-ring`                                                            | every focus indicator                                  | ≥ 3:1 on every surface                                                 |
| `--on-accent`                                                             | text or icons on an accent fill                        | ≥ 4.5:1 on `--accent`, `--accent-hover`, `--accent-active`             |
| `--danger-fill`, `--danger-fill-hover`                                    | destructive button fills (white text)                  | ≥ 4.5:1 with white                                                     |
| `--border`                                                                | decorative separators and panel frames                 | **not qualified**; never a control's edge (that is `--border-control`) |
| `--border-control`                                                        | the 1px edge of an input or other control              | ≥ 3:1 on `--bg-primary` and `--bg-secondary` (1.4.11)                  |
| `--on-fill`, `--on-warning`                                               | text on a theme-independent fill or media scrim        | white on `--danger-fill`; `--on-warning` on `--yellow`                 |
| `--text-faint`, `--text-micro`                                            | incidental text only: decoration, separators, disabled | **not qualified**                                                      |

Rules:

- Text on an accent fill is `var(--on-accent)`, never `white` or `#fff`.
- The accent as text is `var(--accent-text)`, never `var(--accent)`.
- A focus indicator is `var(--focus-ring)`, never `var(--accent)`.
- `--red`, `--green` and `--yellow` are fill colours. For text, use the
  `--text-*` status tokens. A badge or banner with white text fills with
  `--danger-fill`, not `--red`.
- An input's edge is `1px solid var(--border-control)`; a fill difference
  alone is not a boundary. Placeholders are `--text-muted`.
- A role colour (server-set) is text only through `readableRoleColor()` in
  `lib/prefs/themes.ts`: the colour where it reads at 4.5:1 on every surface,
  otherwise `--text-normal`, with the same math as `--accent-text`. The element
  keeps the raw colour in `data-role-color`, and a theme switch re-clamps it.
- Style sheets use tokens, not literals: colours from the tables above,
  shadows `--shadow-sm/md/lg`, media scrims `--scrim`, `--bg-overlay`,
  `--scrim-strong` and `--scrim-hover`, radii `--radius-sm/md/lg/pill/circle`
  (4 / 8 / 12 / pill), spacing `--space-1..8` (4px steps), and text sizes
  `--font-size-xxs..xxl` and `--font-size-display`, which follow the app text
  scale. Kept literals are deliberate: true-black video letterbox, each theme
  tile's own preview colours, and px glyph sizes in fixed boxes (avatar
  initials, icon buttons, emoji).
  Under Command Deck only: `--deck-radius` (3 px) and `--deck-gap` (6 px),
  outside the radius and spacing scales.
- Do not use `--text-faint` or `--text-micro` for text a user needs to read.
  Their ~78 existing uses predate B9-2, and the feature polish milestones
  (B9-21..B9-24) review them. Qualifying these tokens at 4.5:1 would make
  them the same colour as `--text-muted`, so B9-2 records them instead.

### Custom accent (Q8)

`applyAccent()` in `Client/src/lib/prefs/themes.ts` is the only writer of the
accent's inline tokens. The math lives in `Client/src/lib/text/colorContrast.ts`.

- **Fills** always take the user's colour.
- **`--on-accent`** is white or black, whichever contrasts more with the
  accent (WCAG relative luminance). Black rather than a softer near-black
  guarantees ≥ 4.58:1 on any accent.
- **`--accent-hover`** and **`--accent-active`** mix the accent 15% and 30%
  away from `--on-accent`: darker under white text, lighter under black. Their
  contrast with the text therefore only rises.
- **`--accent-text`** is the user's colour only if it reaches 4.5:1 on every
  surface.
- **`--focus-ring`** is the user's colour only if it reaches 3:1 on every
  surface.
- Below either threshold, that use keeps the theme's tested colour. An
  unreadable surface also falls back (fail closed). This split by use is the
  owner's 2026-09-23 clarification of Q8 aligning it with Q1.
- **High Contrast** restores every theme's tested `--accent-text` and
  `--focus-ring`, even over a readable custom accent.
- The Appearance tab discloses this under the accent input.

## Typography

`--font-body` and `--font-display` are Segoe UI Variable on Windows and the
bundled Inter Variable (`Client/src/assets/fonts/`, SIL OFL 1.1, licence
beside it) everywhere else. The `@font-face` is in `base.css`; font-src is
`'self'`, and no font is ever fetched from a CDN.

## Focus

- `base.css` draws a 2px `--focus-ring` outline, offset 2px, on
  `:focus-visible` for buttons, inputs, selects, textareas, links and every
  `[tabindex]` element except `tabindex="-1"` containers. Do not suppress it.
  If a control needs a different shape, replace the outline with another
  indicator of at least 2px at 3:1. Never remove it without a replacement.
  The `[tabindex]` part is wrapped in `:where()`, so a component
  `.x:focus-visible` rule overrides it; for the same reason, never set
  `outline: none` outside a `:focus-visible` rule on a `[tabindex]` widget.
- The composer draws one ring: `.message-input-box` takes the textarea's
  `--focus-ring` outline around the whole box, and the textarea draws none.
  Login fields likewise show only the base outline, with no focus glow.
- Dialogs use `createModal` (`Client/src/lib/ui/modalFactory.ts`). It applies
  `role="dialog"` and `aria-modal`, traps Tab, closes on Escape, and restores
  focus to the opener on close.
  - Pass `ariaLabel` or `ariaLabelledBy` to name the dialog.
  - Pass `fallbackFocus` when the dialog can remove its own opener (deleting
    the row that opened it) or the opener can turn `inert` (a sidebar control
    once the narrow-width drawer closes). Otherwise focus drops to `<body>`.
- Pending states keep focus where it is. Mark a busy button with
  `aria-busy="true"` and `aria-disabled="true"`, not `disabled`: disabling
  the focused button moves focus to `<body>`. Exception: the Settings
  account and recovery forms and the connect page's login, 2FA and recovery
  forms still set `disabled` and, once the request settles, put focus back
  with `focusIsOurs` (`lib/dom.ts`).
- After an error, focus stays on or returns to the field at fault.

## Keyboard

| Control                                                  | Keys                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every action                                             | reachable with Tab/Shift+Tab; activates with Enter (and Space for buttons); nothing is hover-only                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Dialog                                                   | Tab cycles inside; Escape closes and restores focus                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Switch (`createToggle`)                                  | Enter or Space toggles; `label` is required and becomes the accessible name                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Radio group, grid of options, navigation list            | `setRovingTabindex` + `enableRovingNavigation` (`lib/ui/a11y.ts`): one Tab stop, arrows/Home/End move, Enter/Space choose; a stacked list passes `"vertical"` for ArrowUp/Down; a grid of rows passes `"grid"` (Up/Down step a row within the cell's parent)                                                                                                                                                                                                                                                                                                                 |
| Combobox over a listbox                                  | as the quick switcher: `aria-controls`, `aria-activedescendant`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Tree (Command Deck's channel list, `lib/ui/treeKeys.ts`) | one Tab stop; Up/Down step the items in order; Right opens a closed header, else enters the first child; Left closes an open header, else goes to the parent; Home/End; Enter or Space activates (a header folds); a typed character jumps to the next name that starts with it; Alt, Ctrl and Meta are left to the app. Every row is a `treeitem` and `aria-level`, `aria-setsize` and `aria-posinset` are stamped from DOM order. The category "+" and the Listen pill leave the Tab order: the category menu's Create channel and the voice user menu's Listen reach them |
| Message menu (Command Deck on a desktop)                 | while it is open, R replies, F forwards, T starts a thread, U marks unread, P pins or unpins, Delete deletes. No Ctrl, Alt or Meta, not a held key, not during IME, not in a text field; a locked or missing row runs nothing. Each row names its key in `aria-keyshortcuts` and an `aria-hidden` key chip. The member and channel menus have no shortcuts                                                                                                                                                                                                                   |
| People (Command Deck on a desktop)                       | "/" focuses the search, while focus is in the view and not in a text field, with no Ctrl, Alt or Meta; the field carries `aria-keyshortcuts="/"` and its key chip is `aria-hidden`                                                                                                                                                                                                                                                                                                                                                                                           |
| Call layout (Command Deck call view)                     | one Tab stop; all four arrows move and choose, wrapping; Home/End; Space or Enter chooses; a disabled option is skipped. A custom handler like Search's sort, because `enableRovingNavigation` only moves keyboard focus                                                                                                                                                                                                                                                                                                                                                     |

Command Deck's Buddies group headers are focusable buttons (`role="button"`,
`aria-expanded`) that fold or open their group with a click, Enter or Space;
the folded set is kept on the device. Arrows, Home and End skip them and walk
the member rows only; pressed on a header they are not handled, so the browser
scrolls the list, as for any focused element that is not a row. During a
search the headers are plain text, and every group shows its matches. They
carry no `aria-controls`, because their rows are list siblings, not a
container. The Deck tree differs: there a category folds with Right and Left.

## Announcements

| Situation                                                                                  | Pattern                                                                                                                                                                                                                                                                                       | Politeness          |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| A field error after submit                                                                 | `.form-error` whose id is in the input's `aria-describedby`, `aria-invalid="true"` on the input, and focus moved to the input with no live role. Add `role="alert"` only when focus does not move (the field already has focus, or focus stays on the submit), so the error is announced once | assertive when live |
| Pending ("Saving…"), success, a count or a background result                               | `.form-status` or another element with `role="status"` (or `aria-live="polite"`)                                                                                                                                                                                                              | polite              |
| A blocking failure that stops the journey (the login error banner, an incompatible server) | `role="alert"`                                                                                                                                                                                                                                                                                | assertive           |
| Toasts, typing indicator                                                                   | the existing `aria-live="polite"` regions                                                                                                                                                                                                                                                     | polite              |

Live regions exist in the DOM before their text changes. Screen readers skip
a region that is inserted already filled. An announcement never carries
hidden, private or secret content: no message bodies from gated content, no
tokens, no keys.

## Motion

Motion is reduced when the in-app **Reduce motion** toggle is on, or when
**Sync with OS** is on and the OS asks for it. Sync with OS defaults to on.
Either source can reduce motion, and neither can force it back on over the
other. `syncOsMotionListener()` in `lib/ui/osMotion.ts` derives the
`reduced-motion` class on `<html>` (`applyStoredAppearance()` in
`lib/prefs/appearance.ts` pre-sets it from the manual preference, then calls it), and
`app/accessibility.css` zeroes animation and transition durations under it.
Feedback never depends on an animation playing.

## Teardown ownership

Listeners belong to the owning component's `AbortSignal` or `Disposable`.
`createModal` takes a `signal` and tears itself down, restoring focus, when
the signal aborts. The lifecycle rules are in `Client/CLAUDE.md` (B7-11).

## Checks for a feature PR

From `Client/tests/e2e/support/accessibility.ts`:

| Helper                            | What it checks                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `setAppearance(page, prefs)`      | stores theme, accent, High Contrast, font size, Large Font and motion prefs, then reloads so startup applies them |
| `findUnnamedControls(root)`       | every visible focusable control under `root` has an accessible name                                               |
| `focusIndicator(page)`            | the focused element's ring is visible, at least 2px, and 3:1 against its background                               |
| `keyboardReachable(page, target)` | Tab from the top of the document reaches `target`; a named control can still be unfocusable                       |
| `textContrast(locator, pseudo?)`  | text (or `::placeholder`) against its composited background                                                       |
| `tokenContrasts(page, pairs)`     | token pairs as the page resolves them                                                                             |
| `mountSharedControls(page)`       | the shared-controls fixture, including its pending, error and success states                                      |

A feature works in both layouts: Classic and Command Deck, checked in the e2e
`screen-layout` spec, in the feature's own spec under Deck, or by the Deck job
(`playwright.config.deck.ts`).

The server header is one such feature. Classic draws the icon, the server-name
button (the server menu's anchor), the online count and the invite, Audit Log
and Moderation buttons. Command Deck draws a second layout from the same module
(`features/server-header/serverHeader.ts`): a strip labelled "Server tree" with
the server menu (≡), invite, Audit Log and Moderation buttons, over the tree's
root row (status dot, server name, online count). The menu button is shown to
everyone; the other three keep their permission rules and test ids. The root
row's rules live in `styles/app/server-tree.css`, whose colours are held to the
tree policy in `tests/unit/deck/server-tree-css.test.ts`; `deck.css` stays last.

The Direct button is another. Classic counts unread DMs and waiting message
requests on the server rail's Home button; Command Deck shows the same count on
an envelope button at the right end of its top bar
(`features/direct-messages/directButton.ts`, `data-testid="deck-direct"`),
hidden at zero, while the sidebar is folded into the drawer (800px and below,
and the phone layout). A click moves focus to the Direct folder's header in
the tree, opening the drawer first. Its rules live in
`styles/app/server-tabs.css`, held to its own colour policy in
`tests/unit/deck/server-tabs-css.test.ts`.

Wider, the DMs live in the Direct dock instead
(`features/direct-messages/directDock.ts`): the same button with a "Direct"
label at the right end of the status bar (`data-testid="deck-direct-dock"`)
opens the Direct panel above itself (`directPanel.ts`,
`data-testid="deck-direct-panel"`): "+", People, Message requests, a search
box and every DM with its last line and time. The panel is built on open and
destroyed on close; Esc, a click away, the button again, a picked DM, "+" and
People or Message requests close it, while a row's menu and the leave prompt
leave it open. While the dock is on screen (`directDocked`) the tree takes its
Direct folder out, so the tree's keys never reach a hidden row.

The dock also draws chat tabs left of its button
(`features/direct-messages/dmTabs/`, `data-testid="deck-dm-tab"`): one 200px
tab per open conversation with its avatar, name, last line (or "typing...")
and unread count. Picking a DM in the panel opens its tab; x, a middle click or
Delete closes it, and a new message in a closed conversation brings it back.
A new tab comes in front, and a tab dragged along the row takes another place
while the others make room (`dmTabDrag.ts`); Escape puts it back. The list is
kept on this device per server, in the row's order. The panel marks every
conversation with a tab (`.has-tab`), so one whose tab did not fit is still
found there. The arrow keys move between tabs, so the
row is one Tab stop.

A tab, or a DM picked in the panel, opens that conversation in the popup chat
above its tab (`dmTabs/dmPopup.ts`, `data-testid="deck-dm-popup"`, 380x470,
loaded on first use): a header with the avatar and name, Call (1:1 only), Open
in the main chat, Minimise and Close, then the conversation's own message list
and composer. One popup at a time; another tab swaps it, and the tab of the
expanded chat folds it (`aria-expanded` on the tab). Minimise, Esc (taken by
the popup, so the page's Escape does not mark the main chat read) or a click on
the page minimises it: the list is destroyed and the composer stays mounted but
hidden, so the draft survives. Close closes the tab too, and the draft goes to
the draft stash as a channel switch leaves it. A DM that leaves the list closes
its tab and popup. The popup never sends `channel_focus`; while expanded its DM
is a read surface (`stores/popupSurface.ts`) beside the active channel, read by
the list's read marking, unread counting, `read_state`, notifications, the
notification shade, the unload mark and the ready mark. A conversation the main
chat shows never opens in the popup: its tab or pick focuses the main chat, and
the main chat opening the popup's DM minimises the popup (its list is displaced,
`messaging/listSurfaces.ts`) and takes its draft (`holdDraft`).

The room Info block is Command Deck only. While you are in a server voice room
(not a DM call), the member column shows it after the Buddies scroller
(`features/deck/roomInfoPanel.ts`, `data-testid="room-info"`): a header with the
room name and a status light, then Users, Audio, Security, Quality and Streams.
It is built and torn down with the column's panel, so it hides whenever the
column does, and the column also hides it while the call view is up, even when
the toggle opens the column there. At 600 px tall or less it shrinks to its
header and one summary line ("4/8 · Secured · 18 ms"). It is read-only: nothing
in it takes focus and it has no live region. Its rules live in
`styles/app/room-info.css`, held to its own colour policy in
`tests/unit/deck/room-info-css.test.ts`.

Under Command Deck the member toggle sits at the end of the top bar's
connection cell, after the connection state. At 900 px wide or more, in a
connected call while the chat connection is up and the server tabs are not
folded, the ping sits before the connection state
(`features/deck/deckPing.ts`). At 1200 px or less the column folds into an
overlay under the chat header, 280 px wide. It works as Classic's overlay with
two exceptions: from 900 to 1200 px it has no shadow, and at 600 px or less it
stays 280 px wide instead of taking the full width. On a phone it is the Buddies
drawer: it runs from just below the top bar to the status bar, so in a call
Mute and Leave stay reachable, and it is `min(320px, 88vw)` wide, with no dim
backdrop. The Buddies button opens it with focus on the Buddies heading
(`tabindex="-1"`), not the member search, so the keyboard stays closed; a
swipe opens it without moving focus. One Back closes it, and a buddy menu open
over it closes with it. The tree drawer's rows and its strip buttons are at
least 44 px on a phone, and foldable Buddies group headers are 44 px tall.

The server switcher is a third. Classic draws the server rail; Command Deck draws
a row of server tabs under the top bar's first row, folded into a Servers button
at most 640 px wide or 499 px tall, and on a phone. The button's accessible name
is "Servers, {name}" with the current server's name. On a phone it shows that
name, every top-bar control is 44 px, and a tap opens the server list as a
bottom sheet (`features/server-rail/serverSheet.ts`) in place of the menu; the
sheet replaces Switch server in your row. A browser has no tabs, so on a phone
it shows the name as plain text and keeps Sign out. Both are drawn from one
controller (`features/server-rail/railController.ts`), share the saved order and
folders, and run the same cases in `tests/unit/serverRail/railContract.test.ts`.

`Client/tests/e2e/accessibility-primitives.spec.ts` shows each one in use, including
the negative controls that prove each check fails when its behaviour is
removed.

The OS 200 % zoom/reflow check is automated in
`Client/tests/e2e/support/zoom-reflow.ts` (`ZOOM_VIEWPORT`, `auditReflow`,
`expectScreenReflows`): each screen is rendered at a 640×400 CSS viewport — the
layout a 1280×800 window shows at 200 % page zoom — and asserted to have no
horizontal page scroll, no vertical scroll area that also scrolls sideways, no
text or control clipped without an intended scroll area, no control painted
over, and every primary action reachable, with one screenshot per screen.
`Client/tests/e2e/zoom-reflow.spec.ts` opens every screen through the entry point a
zoomed user actually has, after zooming.

Screens that pass at 200 %: the connect page (B9-18), the shell's message
surface, history and composer (B9-3, 18, 19, 21, 22), the search overlay, the
report dialog (B9-10), and every settings tab the connect page's Settings gear
(`button.settings-gear`) opens — Appearance, Notifications, Text & images,
Accessibility, Voice & Audio, Keybinds, Advanced and Diagnostics & logs (B9-20,
23). The Diagnostics & logs tab's log controls row and each log message wrap
(`LogsTab.ts`), so its filter and level selects, its Copy all, Clear logs and
Refresh buttons, and any log line holding an unbroken URL, token or hash no
longer push `.settings-content` into a sideways scroll at 640 CSS px.

Navigation at 200 %: below 800 CSS px `responsive.css` collapses
`.unified-sidebar` to zero width, so the header's menu button opens it as the
drawer above. That restores every entry point that lives only in the sidebar —
the Message Requests inbox and its Block confirm (B9-5, 6), My reports (the
second half of B9-10), the Moderation Center queue, review, actions and ban
confirm (B9-11, 12, 13, 14), the appeal review (B9-17), the signed-in Account
pane (B9-20, 23; the user-bar Settings button), and the sidebar navigation half
of B9-18 and B9-21. `zoom-reflow.spec.ts` reaches each of those screens through
the drawer and runs the reflow audit on it, like every other screen, and
`Client/tests/e2e/responsive-nav.spec.ts` pins the drawer journey itself.
