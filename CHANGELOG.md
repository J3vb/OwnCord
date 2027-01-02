# Changelog

All notable changes to OwnCord are listed here. The repository's release
tooling (`npm run changelog`) auto-generates entries from commit messages
on each release; this file is the curated counterpart that calls out
behavioural changes operators must know about.

## How to write an entry

**Scannable lists, never walls of text.** A reader should be able to find what
affects them in about ten seconds, without reading a paragraph they do not care
about. Entries below `v1.2.0-alpha.3` do not follow this and are left as
shipped history; everything from the next release forward does.

The rules:

1. **Open with what is user-visible and what is not.** Most releases carry a
   mixture. Say which is which up front, so nobody reads twenty lines of
   repository plumbing looking for a fix.
2. **Group by the area a user recognises** — Login & connection, Voice,
   Mentions, Messages & files, Accounts & admin, Desktop UI. Not by subsystem,
   package, or which PR it came from.
3. **One line per fix.** If it needs two lines, it needs two entries or it does
   not belong here.
4. **Say what was broken, then what it does now.** "Banned users could still
   connect — ban is re-checked on connect." A reader must be able to tell
   whether it bit them, without opening the PR.
5. **Plain language.** Name the thing a user sees, not the function that owned
   the bug. `voiceJoinLeaveCurrent` means nothing to an operator; "moderator
   mute survives a channel move" does.
6. **No `OC-*` ids, no file paths, no PR-body prose.** The ledger and the pull
   request already carry those, and this file is the one place that does not
   need them. A PR number is fine where it genuinely helps someone dig.
7. **Counts belong in a summary line, not per item.** "62 fixes" once at the
   top beats a number attached to every bullet.
8. **Write the release section for end users, not contributors.** It opens
   with a one-paragraph intro and then **Highlights**, **Added**, **Changed**,
   **Fixed** and **Known issues** in plain language — what a user gets, not a
   wall of PR numbers. Internal, CI and test-only changes go in a short **Under
   the hood** list at the end. The GitHub release page shows only the intro,
   any **Upgrading…** steps, **Highlights** and **Known issues**, word for
   word, with a link to the rest here, so those parts must stand on their own.

Anything a user cannot observe — repository layout, CI gates, generated-code
ownership, dependency automation — gets **at most a short block at the end**,
and only when it changes something a contributor or fork holder must do
(a moved directory, a renamed module, a new required command).

### Known issues are required

Every release section after v2.9.0 carries a `### Known issues` list with at
least one bullet; `release.yml` refuses to publish without it
(`scripts/release/verify-release-notes.mjs`). Keep the running list under
**Unreleased**: add a line when a user-visible problem is accepted for a
release, remove it when the fix merges. At release time, check each line is
still true, then carry the list into the new section. With nothing to report,
write one bullet that says no issues are known. Where the lines come from:
the previous release's list, open ledger entries a user can run into, and
anything the hands-on checks for this release did not cover.

### Release section template

Copy this under the new tag heading and delete the headings you do not need,
except **Known issues**. A fix-only release usually needs only the intro,
**Fixed**, **Known issues** and **Under the hood**.

```markdown
## vX.Y.Z

**OwnCord X.Y** (what kind of release: features, fixes only) gives you … One
short paragraph in plain words.

It is a **hobby project** with no support promise. Update the server and the
desktop app together. (Say here if this release changes the database, and
anything an operator must do first.)

### Highlights

- **The thing**: what a user gets.

### Added

- …

### Changed

- …

### Fixed

- What was broken. What it does now.

### Known issues

- **What still goes wrong**, who it hits, and what to do about it.

### Under the hood

- Internal, CI and test-only changes, short.
```

## Unreleased

### Added

- **You can find public servers in the new Discover tab on the desktop sign-in page.** Search or filter the list, look at a server's details and join it from there. The app only contacts a server when you pick it. The tab is on by default; turn it off under Settings > Advanced.
- **The Android app has the public server list too.** Tap Browse servers on the sign-in page or under Add Server.
- **Server owners can get ready for the public server list with the new Discovery card under Settings in the admin panel.** It is off until you turn it on. You write a description, pick tags, languages and a region, and apply with one button; being listed makes your server's address public.

### Changed

- **Photos you send no longer hold the place where they were taken, or data about your camera.** The app takes that out before the upload; the picture itself stays the same.
- **Drag the direct message tabs in the bottom bar into the order you want.** The other tabs make room while you drag, and the order stays after a restart.
- **The connection to your server now starts with a quantum-safe key exchange.** You need not set anything up; a reverse proxy that does not know it yet still connects as before.

### Fixed

- **Windows: F5 or Ctrl+R could reload the app if the page missed the key, which left you as a ghost in the call.** The main window no longer has the browser's own keys, such as reload and print; OwnCord's own shortcuts work as before.
- **Linux: after undeafening you heard nobody until you rejoined the call, and a stream you watched again stayed black.** Sound and picture now come back.
- **The chat window from the bottom bar opened beside its tab when that tab was new.** It now opens right above it.
- **A quote of a message with a spoiler, and the question before you delete one, said "Spoiler — revealed" while the spoiler was still hidden.** They now say "Spoiler".
- **Signing in with a QR code: a code scanned in its last seconds was replaced or cancelled on the computer.** The computer now shows the number, or asks for it, as usual.
- **Signing in with a QR code: a sign-in you approved late could end with "That took too long" when the connection dropped for a moment.** The computer now keeps asking until the server answers.
- **Windows: F5 or Ctrl+R in a popped-out stream or call left that window blank.** Those keys do nothing there now.
- **A server could refuse to start after restoring a backup from another server that once had `#` or `?` in its folder path.** It now starts when that backup holds no records of erased accounts or messages.
- **Windows: sharing one window of an app that plays its sound from a built-in web page (WebView2) sent no sound.** The share now picks that sound up after a second or two.
- **Signing in with a QR code: the code on the computer's sign-in screen is now covered in streamer mode.** The code in Add a phone already was.
- **A game or music player you hid could stay on your profile for several seconds, or longer.** It now goes away at once.
- **Linux: "Share audio" and "Share music" now send only sound that your apps play.**
- **Linux: voice and video could pause for a moment in large calls when someone left.** A new call key is now prepared once, not once for each person.
- **Linux with PulseAudio: app sounds did not play during a call or while another sound still played.** They play now. Desktops with PipeWire never had this, nor the next two.
- **Linux with PulseAudio: choosing another output during a call did nothing.** The call moves to it now.
- **Linux with PulseAudio: some microphones stayed silent.** They are heard now.

### Known issues

- **Windows: the fix for silent windows with a built-in web page is not yet tried on a real PC.** If such a window is still silent, share the whole screen with sound instead.
- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on each update; click **More info**, check it says "Unknown publisher", then **Run anyway**.
- **Signing in with a QR code is new and not yet tried on many phones.** If your camera doesn't pick up the code, sign in with your password as before.
- **Windows: with the call popped out, its Pop out / Bring back button can stop reacting.** Resizing the main window brings it back. If it happens to you, a support bundle made right after helps to find it.
- **Linux: the crash with your camera on during a screen share is fixed for realtime-priority setups, but not yet confirmed on every PC that showed it.** If it still happens to you, use one at a time.
- **Linux: this release was not checked by hand on X11, GNOME Wayland and KDE Plasma Wayland.** It works, but it is less tested than Windows.
- **A certificate change that is not a public-CA renewal shows every member a warning.** Compare the new fingerprint with the server owner through another channel before accepting.
- **In the Android app with gesture navigation, a swipe that starts at the very edge of the screen goes Back.** Start the swipe a little way in.
- **On Android, after unlocking the phone, the message box does not get the keyboard back by itself.** Tap it once.

## v3.1.1

**OwnCord 3.1.1** is a small release with fixes only, for three things people saw
right after 3.1.0.

It is a **hobby project** with no support promise. This release does not change
the database or the protocol. Coming from 3.0? Read
[Upgrading from 3.0](CHANGELOG.md#upgrading-from-30) in the 3.1.0 notes first.

### Fixed

- **Two title bars after updating from 3.0 or older**, on Windows and on some Linux desktops: the system's own bar sat above OwnCord's. Only OwnCord's bar shows now.
- **Command Deck: a long last message, such as a long link, stretched its chat tab over the whole bottom bar.** The tab keeps its size and the text is cut off with "...".
- **Windows: sharing a whole screen with sound sent the call back to the people watching.** OwnCord's own sound is left out of the share again.

### Known issues

- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on each update; click **More info**, check it says "Unknown publisher", then **Run anyway**.
- **Signing in with a QR code is new and not yet tried on many phones.** If your camera doesn't pick up the code, sign in with your password as before.
- **Windows: with the call popped out, its Pop out / Bring back button can stop reacting.** Resizing the main window brings it back. If it happens to you, a support bundle made right after helps to find it.
- **Linux: the crash with your camera on during a screen share is fixed for realtime-priority setups, but not yet confirmed on every PC that showed it.** If it still happens to you, use one at a time.
- **Linux: this release was not checked by hand on X11, GNOME Wayland and KDE Plasma Wayland.** It works, but it is less tested than Windows.
- **A certificate change that is not a public-CA renewal shows every member a warning.** Compare the new fingerprint with the server owner through another channel before accepting.
- **In the Android app with gesture navigation, a swipe that starts at the very edge of the screen goes Back.** Start the swipe a little way in.
- **On Android, after unlocking the phone, the message box does not get the keyboard back by itself.** Tap it once.

## v3.1.0

**OwnCord 3.1** is a feature release. It lets you sign in on a new device with a
QR code, makes inviting friends one link, moves Command Deck's direct messages
and calls into a small chat window, gives screen sharing on Windows its own
one-step picker, and adds tools that keep an open server calm.

It is a **hobby project** with no support promise. Apps on 3.0.0 keep working
with a 3.1.0 server; most of the new things need both updated. This release
changes the database (change 103), so read **Upgrading** first.

### Upgrading from 3.0

- **Update the server first.** Its apps then offer the 3.1.0 update by themselves. The server takes a safety copy of the database before it applies change 103. Going back to 3.0.0 means restoring that copy.
- **A `#`, `?` or `%` in your database path or data folder:** older versions could keep the database in another file than the one you set. 3.1.0 then stops at start-up, changes nothing, and names the file to move. Follow [Moving a misplaced database](docs/server-configuration.md#moving-a-misplaced-database). The default paths are not affected.
- **You run LiveKit yourself** (`docker-compose.yml` or your own `livekit.yaml`): pull the new image (1.14.1), then add the `token_revocation:` and `flexfec:` blocks from `Server/livekit.yaml.example` and restart LiveKit. Both need LiveKit 1.14.0 or later; an older one refuses to start with them. If you pinned `voice.livekit_version`, raise it to `1.14.1`.
- **New limits are on by default:** voice channels without their own limit stop at 200 people, a member can make 30 mentions a minute, and on a server with open sign-up a new member waits 5 minutes before posting. Change or turn off each one in the admin panel under Settings.
- **Coming from 2.12 or older?** Read [Upgrading from 2.12 or older](CHANGELOG.md#upgrading-from-212-or-older) in the 3.0.0 notes too.

### Highlights

- **Sign in with a QR code, both ways**: scan a code on your computer to sign in on your phone, or scan one with your phone to sign in on a computer. No password to type on the new device.
- **Invites are one link**: it opens a page on your server with an open button and a download button, and the app trusts the server's certificate from the link.
- **Command Deck chat window**: your direct messages open in a small window you can resize, with tabs in the bottom bar, and calls and video work inside it.
- **Screen sharing on Windows in one step**: OwnCord's own window shows live previews of your screens and windows. Choose **Crisp Text & UI** or **Smooth Game & Motion**.
- **Video that freezes less** on a connection that loses packets.
- **Calmer open servers**: a lockdown switch, a warning when many people join at once, a short wait for new members and a limit on mentions.
- **Webhooks for more tools**: Discord forms, Slack and GitHub payloads, and messages a sender can edit or delete.
- **One title bar** on Windows and Linux instead of two.

### Added

**Login & connection**

- Sign in with a QR code, both ways. Signed in on your computer? **Add a phone** in Settings, Account shows a code; the Android app scans it from its sign-in screen and fills in the server for you. Signed in on your phone? Click **Sign in with a QR code** on a computer and scan it with **Scan QR code** in your phone's Settings, Account. You type a two-digit number to confirm.
- Invite links open a page anyone can use. `https://<your server>/invite/<code>` shows your server's name, an **Open in OwnCord** button that opens the app with the invite filled in, a download button, and **Use it in this browser** when the server hosts the browser client.
- Invite links skip the certificate check. A link copied from **Invite people** carries the server's certificate fingerprint, so a friend's app trusts that server on first connect without the two "trust this certificate?" prompts, as long as the certificate matches. A changed certificate still warns.

**Voice & video**

- Video freezes less on a connection that loses packets. The app asks for repair data on the video it receives, only while packets are being lost: in testing, about 70% fewer freezes at 8% packet loss, for about half again as much download while it lasts. Turn it off in the admin panel under Settings, Voice, "Repair lost video packets". Not yet in the Linux desktop app.
- Screen sharing on Windows is one step. OwnCord's own share window lists your screens and windows with live previews, and sharing starts from your pick. A whole screen shares all sound except OwnCord's own, one window shares its app's sound. **Use the Windows share picker** in Settings, Voice & video brings the Windows picker back; if OwnCord can't capture something, Windows' picker opens instead.
- Screen share presets. **Crisp Text & UI** (1080p at 30 fps by default, with a 15 fps option) keeps text sharp on less bandwidth; **Smooth Game & Motion** is for games at 60 or 120 fps. Pick one in the share window, on the live stream card, or in Settings under Voice & video.
- **Capture mouse cursor** in Settings under Voice & video, on Windows and in the browser. On Windows it changes a running share straight away.
- A **Hide people** / **Show people** button in the call bar while people without video sit in the strip. Not on a phone.

**Accounts & admin**

- A lockdown pauses new members for 30 minutes up to 24 hours, or until turned off: sign-ups and invite codes stop, the sign-up mode stays as it was, and it ends by itself. Needs `MANAGE_SERVER`.
- Moderators are told when many people join at once: a banner in the app with Lock down, Review new members and Dismiss, and a phone notification on Android. By default at 10 new accounts in 5 minutes; admins can change the numbers, turn it off, or let it start a one-hour lockdown by itself (off by default).
- New accounts wait a few minutes before posting. In open sign-up mode, a new member who holds only the default role waits 5 minutes before they can post, react, upload, start a DM or join voice, and sees a countdown in the message box. Admins can set the wait (up to a day) or turn it off, in any mode.
- A mention budget per member: 30 mentions a minute by default, with `@everyone` counting 10. A message over it is not sent; doing it again within 10 minutes brings an automatic 10-minute timeout. Moderators are exempt; admins can change the number or turn it off.
- A limit on how big one voice room gets, 200 by default. A 2 vCPU server carries 200 people in one room; past that sound starts to break up. Change it under Settings, Voice, "Largest voice room" (0 = no limit, up to 1,000). A channel's own limit can only make a room smaller, and can now go up to 1,000 (was 99); voice moderators can still join a full room. Administrators get a warning in the app at 80%.
- Voice channel text chat can be turned off or on. One switch in the admin panel under Settings, "Voice channel chat", and each voice channel can follow it or set its own. When off, the chat is hidden and new messages are refused; old messages are kept. This adds database change 103.
- Webhooks work with more tools that post to Discord or Slack. They now take form and file posts (files are listed, not attached), Slack's format at the address plus `/slack`, and GitHub's own events at the address plus `/github`. A sender can also check its address and edit or delete messages it posted. With the optional WAF on, the bodies of these routes are not scanned, like other webhook posts. See `docs/webhooks.md`.
- Admin API: `GET /admin/api/settings/schema` lists every server setting with its default and accepted values.

**Hosting**

- The setup wizard ends with a ready invite link, using this machine's network address instead of `localhost`.

**Desktop app**

- After updating, the app asks once for your feedback. A small card asks what's bugging you, what's missing, what you love and how setup went, with links to the OwnCord subreddit and GitHub. Close it or follow a link and it never shows again. A fresh install doesn't show it.

### Changed

**Command Deck** (on a desktop; a narrow window and a phone keep the server tree's Direct folder and the bottom bar's call controls)

- Direct messages moved from the server tree to a **Direct** button at the right end of the bottom bar, with your unread messages and waiting requests. Its panel has three tabs: Chats with every conversation, People with who is online, and Requests, where you accept, decline, delete or block a message request.
- Open conversations get tabs in the bottom bar. A tab, or a pick in the Direct panel, opens a small chat window above it with Call, Open in the main chat, Minimise and Close. Esc or a click away minimises it and keeps what you typed. The window never opens by itself.
- Drag the chat window's top edge or top-left corner to resize it (arrow keys work on the corner, Home or a double-click resets it). It keeps its size for each server.
- Tabs that don't fit go behind a **+N** button, with a red dot for a mention or a new message in a hidden chat.
- Calls work inside the chat window: mute, deafen, camera, share and leave sit under its header, Accept and Decline show there while that chat is open, and the tab shows the call time. Cameras and shares appear above the controls.
- The call controls of a voice channel are back under the server tree, as in Classic, instead of at the far right of the bottom bar.

**Voice & video**

- A share without a saved mode or a saved 60 fps or higher choice now starts as **Crisp Text & UI**, at lower bitrates. With a saved 60 fps or higher you keep **Smooth Game & Motion** and the bitrates you had.
- Automatic codec choice is smarter: VP9 for text shares, the graphics card's H.264 for game shares where it is supported. Linux stays on VP8 or VP9 unless you pick H.264 yourself. Video nobody watches pauses, and a tile gets sharper as soon as you zoom in.
- LiveKit itself now turns away someone removed from a call. After a kick, a ban or a leave, the bundled LiveKit refuses that call's old voice pass.
- The app on the server's own PC now joins voice through the server, like every other app. Nothing to set up.
- The bundled LiveKit voice server moves from 1.13.11 to 1.14.1, and the app's voice library from 2.24.1 to 2.26.3. Reconnecting after a network drop is faster, and turning the mic on while a camera or share is still starting no longer fails.

**Desktop & Android app**

- Windows and Linux have one title bar instead of two. The app's own bar has Minimize, Maximize and Close, and you drag it to move the window. Hovering Maximize on Windows 11 still shows the snap layouts. Tiling window managers (Hyprland, Sway, i3) get Close only.
- The Android app no longer shows in Android TV launchers. Phones and tablets are unchanged.

**Hosting**

- **Quick setup** is now the main button in the setup wizard. It creates your admin account with the recommended settings in one step; **Choose the settings myself** still walks through every option.
- The generated LiveKit config now sets the TCP fallback port 7881 explicitly. `livekit.yaml.example` adds keyframe tuning, a ready-to-enable TURN/TLS block and a warning about Docker bridge networks. `voice.udp_port` falls back to the default range, with a warning, if it is set to LiveKit's own port 7880 or 7881.
- Support bundles use one event code for an unreadable server setting. `server_setting_unreadable`, with the setting's key, replaces `notification_default_unreadable`, `voice_text_chat_unreadable`, `game_activity_policy_unreadable` and `video_bitrate_cap_unreadable`.

### Fixed

**Login & connection**

- The sign-in screen showed a version mismatch twice, in developer wording. It now shows one card that says which side is out of date, with its Update and Choose another server buttons.

**Messages & files**

- On Android, Send needed two taps while the keyboard was open. It now sends on the first tap and the keyboard stays open.
- A voice message showed as a plain audio file until you loaded the channel again. It now shows as a voice message the moment it arrives, and new pictures arrive with their size, so the chat reserves the right space. Server update only.
- A DM you opened on one device did not show up on your other signed-in devices until they reconnected. It now appears there right away, also when you reopen a DM you had closed.
- The forum post and new-thread dialogs said "The server took too long" when you were timed out. They now say "You're timed out", as everywhere else.
- Slow mode and mention-limit refusals read differently depending on where you hit them. Posting, forwarding, polls and threads now say the same thing.
- In the light theme, some role-coloured names were hard to read while you pointed at the message. They are now dark enough on that row too.

**Voice & video**

- Joining a voice channel with a few hundred people in it disconnected you, over and over. The people already in the channel now arrive in a few messages instead of one each. An older app still has the problem in very big channels.
- Screen share and music sound was now and then sent in mono. It is put back to stereo within a few seconds, also after a reconnect. This covers Windows, Linux and the browser.
- Changing the frame rate, the cursor or a lower resolution on Windows made the share flicker. It now changes without restarting the share.
- Changing a share's quality could put it back in another stream mode. It now keeps the mode you picked.
- Shared screens stayed slightly soft with fractional display scaling and at high zoom. Tiles now line up with the screen's own pixels, and zooming past 300% shows crisp pixels.
- Linux desktop: video uses less graphics work, a still picture no longer leaves the zoom map empty, "Source" shares stop at 4K, and video you don't watch is not downloaded when you join.
- Tapping a voice channel while timed out did nothing. It now tells you why you can't join.

**Accounts & admin**

- A new member's name, picture or role, changed right as they joined for the first time, could switch back for everyone else until they reconnected. The change now stays.
- Erasing an account now also removes the stored voice channel status updates it made. Before, they stayed until the server's normal clean-up.

**Android**

- The app asked the server for push notifications over and over. It now registers once per sign-in, and again only when the push app gives it a new address. When the server asks it to wait, it does.

**Hosting**

- A `#`, `?` or `%` in the database path put the database in another file. The server now uses exactly the path you set; see **Upgrading** above.

### Known issues

- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on each update; click **More info**, check it says "Unknown publisher", then **Run anyway**.
- **Signing in with a QR code is new and not yet tried on many phones.** If your camera doesn't pick up the code, sign in with your password as before.
- **Windows: with the call popped out, its Pop out / Bring back button can stop reacting.** Resizing the main window brings it back. If it happens to you, a support bundle made right after helps to find it.
- **Linux: the crash with your camera on during a screen share is fixed for realtime-priority setups, but not yet confirmed on every PC that showed it.** If it still happens to you, use one at a time.
- **Linux: this release was not checked by hand on X11, GNOME Wayland and KDE Plasma Wayland.** It works, but it is less tested than Windows.
- **A certificate change that is not a public-CA renewal shows every member a warning.** Compare the new fingerprint with the server owner through another channel before accepting.
- **In the Android app with gesture navigation, a swipe that starts at the very edge of the screen goes Back.** Start the swipe a little way in.
- **On Android, after unlocking the phone, the message box does not get the keyboard back by itself.** Tap it once.

### Under the hood

- The desktop app moves to Tauri 2.13 and its HTTP plugin to 2.10.0; the server image moves to Debian 13.
- Support bundles note when you mute or unmute with how many voices were playing (counts only, not in the Linux desktop app), when the window freezes for a second or more (Windows and the browser), and what the call's pop-out button did.
- The release is checked by more tests before it ships: a full mutation run on the exact code, the Android app started on an emulator, and every update signature.

## v3.0.0

**OwnCord 3.0** is the first stable release. It brings the app and the server
onto a new protocol version, adds incoming webhooks, join-to-create voice
channels, sidebar pins that follow you across devices, a status line on voice
channels, streamer mode, owner recovery and full-archive restore from the
command line, and carries the fixes of a security review, adversarial bug hunts,
a Linux parity review, a user-journey audit and a performance pass.

It is a **hobby project** with no support promise. What stable means is in the
[README](README.md): only the newest release gets fixes, the previous release's
app keeps working with a newer server (from 3.0.0 on), upgrades only go
forward, and your data and settings carry over. This release changes the
database (changes 096 to 102) and the protocol, so read **Upgrading** first.

### Upgrading from 2.12 or older

- **Update the server to 3.0.0 first.** Its apps then offer the 3.0.0 update by themselves. Until a server is updated, its 2.12 apps keep working with it and are not offered 3.0.0.
- **2.12 apps and servers upgrade together.** A 2.12 (or older) app connecting to a 3.0.0 server is told to update instead of half-working. A 3.0.0 app shows "Needs server update" on a server still on 2.12, so someone who uses several servers, or installs 3.0.0 by hand, sees that until each owner updates. The promise that the previous release's app works with a newer server starts at 3.0.0.
- **Upgrades from 2.5.0 or newer straight to 3.0.0 are tested.** The server takes a safety copy of the database before it applies changes 096 to 102. An older server refuses to start on the updated database, so going back means restoring that copy.
- **`server.allowed_origins` entries must be full origins** (`https://host[:port]`) for the chat connection, as they already were for voice and setup. Patterns such as `https://*.example.com` and entries without a scheme no longer match there; the server logs a warning at startup for each.
- **Push registrations made with an API token before this update** are not tied to that token, so revoking the token does not end them. They end with signing out everywhere, a password change, a recovery, or the regular clean-up of stale registrations.
- **Linux service:** copy the new `deploy/owncord.service` to get the crash-loop limit (see Fixed, Hosting).
- **Windows:** the installers are not code-signed, so Windows shows "Windows protected your PC" on install and on each update. Click **More info**, check it says "Unknown publisher", then **Run anyway**.

### Highlights

- **Stable**: the first release with the stable promises above, after a full round of reviews and fixes.
- **Join to create voice**: an admin turns a voice channel into a "Join to create" channel, and joining it opens your own room next to it that disappears once it empties.
- **Sidebar pins, voice channel status and GIFs that wait**: pin a channel or DM to the top of your sidebar on all your devices, see how long a voice channel has been in use and set a short status line under it, and check a picked GIF in the message box before you send it.
- **Incoming webhooks**: other programs (CI, monitoring, home automation) post into a channel under the webhook's own name, set up in the admin panel. Admins can also set the default notification level for the server and per channel.
- **Streamer mode**: hides server addresses, invite links, IP addresses and message text in notifications, by hand or by itself while you share your screen or run OBS.
- **One protocol version for app and server**, with clear "update" messages on both sides instead of half-working connections.
- **Owner recovery and full-archive restore**: `chatserver owner-recovery` and `chatserver restore --force <archive.zip>`, run with the server stopped, also in a throwaway Docker container.
- **Faster and lighter**: less memory after sign-in, a near-idle server that barely uses the CPU, channel lists that stay fast as DMs and threads pile up, and less voice delay while you talk.
- **Android calls**: Android's own call style, calls over the lock screen, the screen off at your ear, and other apps' sound kept during a call.
- **Hosting**: listen on one address (`server.bind_address`), a default connection cap, and built-in Let's Encrypt tested through renewals.

### Added

**Login & connection**

- The app sends reads it needs at the same moment (for example when Settings opens) as one request to the new `POST /api/v1/batch`, so your proxy log shows fewer lines. Each read still counts toward its own rate limit. An older server gets separate requests as before.

**Messages & files**

- Thread settings, from the thread header, change a thread's auto-archive time and a forum post's tags.
- A thread's header has a Pins button that lists the messages pinned in that thread.
- Polls can be created and voted on inside threads and forum posts.
- Pin a channel or DM to the top of your sidebar and see it on all your devices.
- A picked GIF waits in the message box before it is sent. You can remove it, swap it by picking another, or add text and send both as one message. Settings > Text & Images > Send GIFs right away brings back sending on pick.

**Voice & video**

- Remember muted streams. A new setting in Settings > Voice & Audio keeps a stream muted the next time that person shares; it is off by default.
- Join to create voice channels. An admin can turn a voice channel into a "Join to create" channel (channel settings in the app or the admin panel). Joining it opens your own room next to it, named after you, with the same permissions; you can rename it and set its user limit. A room is deleted 30 seconds after it empties, and a server holds at most 50 at once. This adds database change 102.
- Voice channels show how long they have been in use and a status line. A timer at the end of an occupied voice channel counts from when the first person joined it, and anyone in the channel can set a short line under it (like "Helldivers, join!"). Both go away when the channel empties. This changes the database (change 099); a server needs this version for either to show.

**Accounts & admin**

- Incoming webhooks: an admin can create a webhook for a text channel in the admin panel (Integrations, Webhooks), with a name, an optional picture and an `@everyone` switch (off by default). Other programs post to its secret address (Discord-style JSON, Slack-style `text`, or plain text) and the message appears under the webhook's name with a BOT tag. The address is shown once; rotate it if it leaks. The database gains two tables (migration 100). With the optional WAF on, webhook message bodies are not scanned, like chat messages; the address and headers still are. See `docs/webhooks.md`.
- Default notification level, set by the admin. Admins can choose All messages or Only `@mentions` for the whole server (Settings, Default notifications) and for single channels (the channel's edit dialog). Members' apps use it for anyone who has not chosen a level for that channel or server, and the choice follows a change straight away. A default can make a member's app quieter than its own notification setting, never louder. Phone push is unchanged, and the database gains one column (migration 101).

**Desktop app**

- Streamer mode (desktop and browser). Settings > Streamer mode hides server addresses, invite links, IP addresses, 2FA keys and recovery codes, and shows message notifications as "New message" only. It can turn itself on while you share your screen or while OBS, Streamlabs or XSplit runs, and has an optional keybind.

**Hosting**

- A full archive (`.zip`) can be put back from the command line while the server is stopped: `chatserver restore --force <archive.zip>`. It checks the archive first, saves the current files as a `pre_restore_` archive, keeps account deletions and message clean-ups made since the archive was taken, and swaps the data folder in one go. `config.yaml` is replaced only with `--with-config`. Before, a full archive had to be unpacked by hand.
- A locked-out owner with a shell on the server's host can run `chatserver owner-recovery` (with the server stopped) for a one-time recovery credential, instead of restoring a backup and running setup again. Issuing and using it show in the audit log as `owner_recovery_issued` and `owner_recovery_used`. See [Locked out of the owner account](docs/hosting/backups.md#locked-out-of-the-owner-account).
- The hosting guide explains how to let the OwnCord app through CrowdSec and similar request filters, and how to lift a block.

### Changed

**Login & connection**

- Server and apps now speak protocol version 2. A 2.12.x (or older) app connecting to an updated server is told to update instead of half-working, and its built-in updater offers the new version. Update the server and the apps together.
- An app that cannot sign its call key now reports that the key exchange failed.
- When a security filter in front of the server (CrowdSec, a captcha page) answers instead of OwnCord, the app shows one notice and waits, instead of many errors and retries. Pictures and messages you click still load right away.
- When the server says to slow down, automatic loading waits as long as it asks (at most 5 minutes).
- The app asks for the same list once when several parts of it need it at the same moment, so opening Settings sends fewer requests.

**Messages & files**

- Picture, video and sound links end in a file extension (`.webp`, `.mp4`, `.mp3`), so request filters such as CrowdSec no longer count them as crawling. Your proxy log shows these paths; the server still sends the real file type. An older server keeps the old paths.
- Keep your proxy's asset cache (such as "Cache Assets" in Nginx Proxy Manager) off for the OwnCord host. OwnCord's files are private to the people who may see them.
- The server checks the coded picture data of a HEIC photo more closely before it makes the preview. A file outside the plain still-photo shape is still uploaded and downloadable, but shows no preview; photos from phones and cameras are unaffected.

**Voice & video**

- On a screen share someone else is sharing, the tile's buttons, volume and name bar stay hidden until you move the mouse over it (or tap it), so more of the shared screen shows.
- Staying muted or deafened with Enhanced Noise Suppression on no longer keeps the app busy: after a few seconds the microphone's noise suppression and voice detection pause until you unmute (about a fifth of a CPU core down to almost nothing).
- Less delay while you talk: the voice gate still holds your first word back a moment so its start is not cut off, but after your first short pause in a quiet room your voice now goes out without that delay (about 45 ms less by default, about 100 ms less with Enhanced noise suppression). In a noisy room it may keep the delay, as before.
- The Voice buffer for Enhanced noise suppression now starts at 100 ms instead of 200 ms, so your first word arrives about 100 ms sooner. A value you set yourself is kept.
- A click on the stream mini-player takes you back to the call. It opens the voice channel's own view, focused on the stream you were watching; dragging it still just moves it.

**Moderation**

- A timeout now also turns off the member's camera and screen share in voice and keeps them off until it ends, not only the microphone. A member whose call was briefly disconnected gets the change when they reconnect.

**Accounts & admin**

- A sign-in that overlaps a password change, a two-factor change or a recovery is asked to sign in again.
- Push notifications registered with an API token end when that token is revoked or expires, and with signing out everywhere or a recovery.
- The retired `push.dispatch_enabled` setting is gone. A value left in the config file or the stored settings is ignored with a warning; phone pushes are switched with `push.enabled`, as before.
- Windows programs (`.exe`, `.dll`) could never be uploaded, even with the extension taken off the blocked list — the owner can now allow them by removing `exe` or `dll` from the blocked file types (an empty list allows them too). Still blocked by default; a program renamed to another extension is still refused.
- Successful file and picture downloads and the built-in voice server's routine room listings are now logged at debug, not info; failures still show.
- A channel name that differs from another channel's name in the same category only by characters that cannot be seen now counts as the same name.

**Speed**

- The app uses less memory after sign-in (emoji pictures load in smaller pieces), and the sign-in screen and Settings load less code up front.
- Switching channels in Command Deck is faster, and the app no longer piles up memory for pictures you've already seen when you go back to a channel.

**Desktop app**

- The desktop app passes its requests to your server with less work, sends grouped reads over a connection it already has open, and keeps six connections ready between avatar bursts instead of four, so the first screen after login and long member lists load sooner on a distant server.
- Command Deck: the envelope (Direct messages) button in the top bar now shows only in a narrow window or on a phone, where the sidebar is folded away. In a wider window the Direct folder in the sidebar already shows the same counts.

**Android app**

- The in-call notification uses Android's own call style on Android 12 and later, with Leave as its hang-up button.
- If you choose Later on an app update, it stays put off for that version, even after a restart. The dot on the phone menu and the row in the drawer bring it back; a newer version is offered again.
- Settings > About shows how far an app update has got, what to do next, and why it failed.
- The update offer says the new version is available (nothing is downloaded until you tap Update Now), and warns you when you are on mobile data.
- Download and Share show a notice and a busy button as soon as you tap them, and a second tap tells you the first is still running.
- The Send to sheet for something shared from another app names the server it goes to.
- If pushes to the closed app need a push app and none is set up, the app says so once and points to Settings > Notifications.
- Full screen on a call tile fills the app's window, with its name and buttons clear of the status bar, the camera cutout and the gesture bar.
- Music and other sound from other apps play on, quieter, during a call.
- Another app's call (WhatsApp, Signal, Teams) puts the OwnCord call on hold while it lasts, as a phone call already did; a call that only rings does not.
- Holding the phone to your ear on the earpiece turns the screen off, so your cheek cannot press Leave or Mute.
- A call that rings on a locked phone opens the app over the lock screen, where you can answer it without unlocking, and the answered call stays in view until it ends. The notification's own Accept button still asks you to unlock first.

**Hosting**

- New `server.bind_address` setting: the server can listen on one address only, such as `127.0.0.1` for a reverse proxy on the same machine. Left empty (the default), it still listens on every network.
- Live connections are now capped at 4,000 by default (`server.max_ws_connections`), far above what one server carries. Set `0` for no limit; a value you already set is kept.
- Built-in Let's Encrypt (`tls.mode: "acme"`) is now tested end to end against a test certificate authority: first certificate, renewal before expiry with no restart and no dropped connections, a failed renewal, and restarts. The hosting guide explains how renewal behaves.
- A Let's Encrypt renewal that keeps failing now logs a warning ("Let's Encrypt certificate renewal is failing", support event `acme_renewal_failing`) within about two hours of the first failed try, and every 6 hours while it lasts. Before, only the admin panel's attention list showed it.
- The `ready` frame and channel updates now carry two more per-channel fields, `can_attach` and `can_bypass_slow_mode`, next to `can_send`, so clients show Attach Files and the slow-mode exemption the way the server will enforce them.
- The chat connection now reads `server.allowed_origins` the same way voice, first-run setup and file downloads do: each entry must be a full origin. Pattern entries such as `https://*.example.com` and entries without a scheme such as `chat.example.com` no longer match there. List each `https://host[:port]` origin, or use `"*"`. The server logs a warning at startup for each such entry.
- The chat connection now accepts the desktop app's own origins, a page served from the server itself when the proxy adds an explicit `:443` or `:80` to the host, and IPv6 origins such as `https://[::1]:8443` listed in `server.allowed_origins`.
- Plugins: the `http`, `storage`, `events` and `ui` manifest permissions are now reserved names that grant nothing, and `plugins.http_allowlist` is a reserved setting with no effect. Existing manifests and config files still load unchanged.
- The first-run setup page works behind a proxy that adds an explicit `:443` or `:80` to the host.
- The setup wizard refuses an IP address as the Let's Encrypt domain; it needs a full domain name such as `chat.example.com`.
- An idle server uses much less CPU: its background save timers now run only while there is something to save (about 93% less CPU when nobody is active, noticeable on a NAS or Raspberry Pi).
- `chatserver` commands (`token`, `restore`, `config reset-overrides`, `healthcheck`) now take `--config <path>`, and without a `config.yaml` they run on the defaults and your `OWNCORD_*` variables instead of writing one, so they work in a throwaway Docker container with only the data volume (see Docker in detail, "Commands in a container"). Starting the server with `--config` is refused; the server still reads `config.yaml` from its working folder.
- On a database over 256 MB the server could hold about 2 GB of memory in page caches; each reader connection now keeps 8 MB (the writer keeps 64 MB). Sign-in and file lookups that run on every request are also prepared once instead of each time.

### Fixed

**Login & connection**

- Coming back after losing access to the open channel showed an unexplained error — the app now says the channel was removed, on a resumed connection too.
- The reconnect notice named the wrong state for a dropped connection — it now says what is happening.
- Switching channel or typing while the app reconnected could sign you out and forget your saved login. The app now waits until it is signed in again before it sends anything.
- Signing out, removing a saved server or turning off Remember password while the OS keyring (or the phone's key store) refused the change could leave the older saved sign-in in place for a later start. The app now says the sign-in is still stored, never uses that older copy, and finishes the removal once the keyring answers again.
- A connection the server ends (signed in on another device, a sign-out, a full message queue) now closes within seconds. The app is told why before anything else still queued for it.

**Messages & files**

- The attach button stayed usable (or locked) when your role changed — it now follows Attach Files in that channel at once, and says why when it is withheld.
- Moderators and members a channel exempts from slow mode still saw the slow-mode note or got held by a running cooldown — the exemption is now shown and applied as soon as it is granted.
- A reply to a message in a channel you cannot post in did nothing — the message box now says why.
- Deleting a failed message that carried only files left its uploads behind — they are now released.
- Links to a message in a thread, search filters and the thread list jumped to the wrong place or did nothing — they now open the thread at the message.
- A link to a message in a thread opens it when you open OwnCord from the link, and says the thread is gone when it was deleted.
- The New Post and Create Thread dialogs closed on a refusal without saying why — they now wait for the answer and show the reason.
- Pictures that loaded while a filter showed its captcha page stayed broken, even after a restart. That page is no longer saved as a picture, and the picture loads again once the filter lets the app through.
- When loading newer messages failed, the app showed an error and tried again every few seconds. It now shows a Retry button at the bottom of the list.
- A message posted just as you opened a channel could be missing from it until you came back. The channel checks for new messages once more right after it opens.
- Scrolled far back in a long channel, the list could jump to another spot when it reloaded after a reconnect or when you came back to it with many new messages. It now stays on the message you were reading; Jump to Present takes you to the newest ones.
- A forum reloading after a reconnect could show older reply counts and drop a brand-new post. Changes that arrive while it reloads now stay.
- Closing New Post while it was still sending could post it without its files. The files are kept until the post is confirmed or refused.
- Clicking a picture or clip while automatic loading was paused by a request filter left the viewer blank. A click now loads it right away.
- With a channel open on one device, your other devices got no unread dot for it. Each device now gets it unless it has that channel open itself.
- After a failed channel read on the server, some people missed a message until they reloaded. They now catch up on their own.

**Direct messages**

- Group chats refused by the server (full group, blocked member) showed a generic error — the refusal now names the reason.
- Direct message list, folder, member picker and profile panel fixes: search finds people in the Direct Messages folder, previews and names stay current, and the picker no longer shows stale results.
- Opening a DM and answering a message request now allow 20 calls a minute per account each, as closing a DM does.

**Voice & video**

- Taking Speak, Video or Share Screen away from someone already in a call now applies to them straight away.
- A call that ends because its channel was deleted or archived now says so.
- Without video permission the camera button is switched off and says why, instead of lighting the webcam and failing.
- When Speak is taken away mid-call the mic shows muted to you and to everyone, and it reopens by itself when Speak comes back.
- A screen share picker you had already cancelled no longer opens afterwards.
- Declining two different calls within a few seconds now reaches both callers.
- After a quick reconnect in a call, someone whose volume you had set above 100% could go silent, and leaving the call could leave a stray audio player in the app — both now clean up properly.
- Switching voice channel while the first one was still connecting took about 15 seconds. The new channel now connects right away.
- In an encrypted call, some people could not hear others for a few minutes after the call's key holder briefly lost connection. Everyone gets the new call key again after the reconnect.
- When a caller reloaded the app or lost connection, the other person's phone kept ringing for about 30 seconds. The ring now stops right away.
- A voice join that landed while its channel was being archived could leave you in the closed channel. The join is now undone.

**Accounts & admin**

- Signing in again after being signed out from another device, kicked, or having your session expire now says you were signed out, instead of showing "invalid token".
- Deleting your own account ends on the sign-in page with "Account deleted".
- Signing in with a recovery code tells you how many are left, and says so when it was the last one.
- After a correct two-factor code the sign-in shows that it is connecting, instead of leaving the code card up.
- Two-factor setup has a Cancel on both steps, and says when a setup timed out.
- Blocking someone clears their waiting message request, so it can no longer be accepted.
- When someone deletes their account, their messages and your direct message with them disappear for you at once, without a reload.
- The confirmed backup folder in the admin panel's settings is now shown only to the owner and administrators, like the backup folder itself.

**Settings**

- Settings > Account kept every past listing of your sessions and API tokens in memory until you closed the tab — a refreshed list now lets the old one go.
- After Settings was closed by a logout or a server switch with an edit half-typed, opening it again asked to discard that edit, which was already gone — it now opens straight away, and the closed page is no longer kept in memory.
- The game you are playing disappeared from your status for a while when Settings > Activity was open. It now stays.

**Accessibility**

- Screen readers said "is typing" again every few seconds while someone kept typing. It is said once, and again only when who is typing changes.
- Screen readers now hear the Push to talk key in Settings, the prompt to press one, and the key you picked. The prompt's colour is easier to read on dark themes.

**Desktop app**

- Desktop: a server answer that redirects a picture, video, sound or other request now shows as an error. The app's local connection to your server carries each request to one address only.
- Links in the notes of an offered update opened at once, and very long notes kept Settings > About busy. Those links now show their address and ask first, as labelled links in messages do, and the notes are cut to a readable length.

**Linux app**

- With an HTTP proxy set (http_proxy), Linux could not sign in or join voice; connections to OwnCord's own local tunnel now skip the proxy.
- With KeePassXC as your keyring and closed when OwnCord started, the app made a new voice identity key, so others saw a key-changed warning; it now treats the keyring as unavailable until KeePassXC is open again and keeps the old key.
- After you cancelled the keyring unlock prompt (or with KWallet closed), every message you sent asked to unlock again; it now asks at most once.
- The log now says whether saved logins are in the OS keyring or in the encrypted fallback file.
- On X11 the taskbar flashed only for the first mention or call; it now flashes again each time, and the highlight clears when you open OwnCord.
- On Wayland, Settings showed a Flash taskbar switch that did nothing there; it is hidden now.
- On Wayland, the tray's Show/Hide hid a minimised window instead of bringing it back.
- On X11 desktops with an older-style tray (i3bar, tint2), closing the window quit OwnCord and Start minimised was ignored; it now goes to the tray.
- The .deb did not open an owncord:// link clicked before OwnCord was first started.
- An AppImage kept in a folder you cannot write to (such as /opt) downloaded the whole update and then failed; it now says at once to move it to a folder you own.
- After an in-app restart, the AppImage passed its own media settings on to programs it opened, such as the file manager.
- The .deb now lists the sound library (libasound2) it needs, so a minimal install starts.
- On Linux, the share card and your own share tile said "your screen" when you shared one window, and showed the preview's size instead of the share's.
- On Linux at app zoom above 100%, other people's video in small tiles was blurrier than on Windows.
- On Linux, a touchpad pinch magnified the whole app; it now does nothing (hold Ctrl and scroll to zoom a picture or video).
- Games started from the Flatpak or Snap version of Steam did not show as "Playing".
- The connection test in Settings > Logs said incoming media could not be checked on Linux; in a call it now checks that other people's audio and video really decode, as on Windows.
- Linux: your microphone could stay silent for the rest of a call after the call reconnected, while the app showed it as on. It is sent again after the reconnect and when you unmute.

**Android app**

- Changing the font size, display size or bold text in the phone's settings reloaded the app, and could drop a call — the app now just adjusts.
- With the app open, pushes from your other servers did not show — only the server you are looking at is left to the app now.
- Sharing more than ten files to the app dropped the rest without a word — the Send to sheet now says how many were left out.
- Take photo could not open the camera app on some phones, or got no picture back — it works now.
- An app update was downloaded again after you allowed installs or backed out of the installer — Retry now uses the download it already checked.
- An app update that finished downloading while you were in another app reported an install prompt you never saw — the installer now opens once you are back in the app.
- Full screen on a call tile flickered back to the grid — it now opens.
- A call that reconnected while the app was in the background or the phone was locked turned your camera back on — it now stays off until you return to the app.
- A call that started ringing with the app open kept ringing only inside the app once you went Home or switched apps — the call notification with Answer and Decline takes over now. Pressing Power leaves the ring in the app, so a phone going into a pocket cannot answer it.
- Turning the camera off as the app went to the background could stop the call's background service and silence your microphone — the service now carries on.
- After the phone's key store was reset, the app could not use or save your sign-in and could not join encrypted calls — on Android 12 and later it now asks you to sign in again and makes a new voice security key (people you call see that your key changed).
- Removing a saved server, or the server no longer accepting your saved sign-in, left the phone registered for that server's pushes — its push registration is now removed too.
- Tapping a message notification from another server opened the app on the server you were last on — it now opens the server the notification came from, and asks first if you are in a call.
- Files shared to the app from another app stayed in its storage after you attached them — each copy is now removed once it is read.
- A share that would leave the phone low on storage could fail without a word — the Send to sheet now says how many files were left out.
- Sharing or pasting a file into a channel you cannot post in did nothing — the message box now says why.
- The app now clears photos from Take photo that are older than a day each time you come back to it.
- Restart now, after changing the screen layout, did not restart the app on a phone — it now reloads the app.
- Attaching a very large picture (over 15 MB) could run the app short of memory while it drew the preview — it now shows as a file instead.
- Leaving a call right after joining it could close the app — the call now ends cleanly.
- On Android 9 to 11, Back on the main screen closed the app, and ended any call with it — Back there now sends the app to the background, as on newer Android, so a call keeps going.
- A call that started before you allowed the microphone could lose your voice once the app was in the background — the call picks the microphone up as soon as you allow it.
- A call joined while the screen was off, or from a ring's Accept before the app had opened, could stay without your microphone once you left the app — it now gets the microphone once you open the app.
- Accept on a ring that was still showing after the app reloaded did nothing and left the phone ringing — the ring now stops.
- A call over the lock screen now shows only its call screen (Accept, Decline, Mute, Speaker, Leave) until the phone is unlocked; Open app asks for the unlock first.
- On a phone in Command Deck, the bottom bar stayed hidden after you closed the keyboard with Back. It comes back as the keyboard closes; your draft stays, and a tap on the message box opens the keyboard again.
- With push notifications on, each push now gets its full time once it starts sending, and call rings have their own lane. A ring reaches each of your devices at once.
- After the phone's key store was reset, every message sent showed "Could not save this pending message for recovery after restart". The unreadable saved copy is now cleared and new messages save again.
- After the phone's key store was reset, the app said your session had expired and stopped push notifications for that server. It now says the saved sign-in could not be read on this device and keeps notifications on.
- Tapping a message notification from a server registered with an older version did nothing. The tap now opens the app on that server.

**Hosting**

- Safari and other WebKit browsers could not connect from the browser client when the server ran without TLS (`tls.mode: off`) on plain HTTP. The page now allows a plain `ws://` connection to its own server; a page served over HTTPS still allows only `wss://`.
- A Linux service whose server failed at every start (an invalid config, a database from a newer version) restarted forever. The shipped systemd unit now stops after 5 starts within a minute and shows the service as failed. Copy the new `deploy/owncord.service` to get this; after fixing the cause, run `systemctl reset-failed owncord` and start it.
- `chatserver restore` could remove the backup it was restoring from when its path was written differently from the database's. It now refuses that file.
- Events and audit entries still queued when the server shut down during a write could be lost. They are now kept, and the log history reports lines it dropped when the server stops.

### Known issues

- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on each update; click **More info**, check it says "Unknown publisher", then **Run anyway**.
- **Linux: the crash with your camera on during a screen share is fixed for realtime-priority setups, but not yet confirmed on every PC that showed it.** If it still happens to you, use one at a time.
- **Linux: this release was not checked by hand on X11, GNOME Wayland and KDE Plasma Wayland.** It works, but it is less tested than Windows.
- **A certificate change that is not a public-CA renewal shows every member a warning.** Compare the new fingerprint with the server owner through another channel before accepting.
- **In the Android app with gesture navigation, a swipe that starts at the very edge of the screen goes Back.** Start the swipe a little way in.
- **Screen share sound from the Windows app is now and then sent in mono instead of stereo.** It still plays.
- **On Android, after unlocking the phone, the message box does not get the keyboard back by itself.** Tap it once.

### Under the hood

- Faster server path: the once-a-second unread hints are built once per distinct list instead of once per member (about a quarter of the CPU and a third of the memory per round with 2,000 online).
- Faster server paths: a batch of reads of one channel (history, pins, threads) is sent gzipped, and big photo thumbnails are made about a quarter faster.
- Database change 096: an index over the server's own channels. The first start after the update builds it. Signing in and the channel list no longer slow down as DMs and threads pile up (unread counts with 30,000 DMs on the server: about 35 ms before, about 1 ms after). An older server version refuses to start on the updated database.
- Database change 097: a push registration made with an API token now records that token, so revoking the token ends it.
- Release checks: the browser client end-to-end tests are a required check, the packaged-app smoke test checks that real audio decodes on all four desktop targets, a red nightly test-depth run blocks a release, the supply-chain scan fails on an ignore that no longer matches an advisory, and release PRs run the protocol compatibility check against the previous release.
- The release notes inside the app and the admin panel start at 3.0.0; About and the admin panel link the full history on GitHub.

## v2.12.0

**OwnCord 2.12** (the thirteenth public beta) finishes the Command Deck look on the desktop: Settings, People, search, menus, the emoji picker, the sign-in page, forums and the screen share picker all have their Command Deck version now, chat gets a new denser Log look, and calls get a new call view with a Stage layout. It also carries a round of fixes for sign-in, voice access and encrypted calls.

It is still a **beta and a hobby project**. Update the server and the desktop app together. This release does not change the database.

### Highlights

- **A new call view in Command Deck**: Stage shows the stream you watch, or your camera, large, with everyone else in one row below. A strip at the top shows who is sharing.
- **Command Deck on every desktop screen**: Settings as a window, a People list with status, game and voice room, search grouped by channel, and menus with keyboard keys.
- **Log, a denser chat look**, the new default in Command Deck on a desktop.
- **Fixes** for sign-in, voice access after a role change, and trusted keys in encrypted calls.

### Changed

**Command Deck on a desktop**

- Calls have a new call view. Choose Stage to show the stream you watch, or your camera, large, with the other cameras, screen shares and music in one row below; when the row is full, the focused layout is used.
- A strip at the top of the call shows who is sharing and holds Stage, Grid, Chat, View and Pop out call. In wider windows the call controls show text labels.
- Video tiles other than your own screen share have a "..." button that opens their menu, where Focus now reads "Put on stage".
- The screen-share and connection panels are new cards. The share card shows a live preview, the resolution, frame rate and audio, and picks the quality with four buttons; the connection card adds a graph of your recent ping. Both open above their buttons in the bottom bar, and while you share, the share button opens the card (Stop sharing is inside it).
- The screen share picker uses the same quality buttons and shows where you are sharing to. On Linux with X11 it lists your screens and windows on the left with a large picture of the one you pick.
- An incoming call shows as a small card under the top bar, so it no longer covers search.
- Chat uses a new denser look, Log, by default. To switch back, pick Cosy or Compact under Settings > Appearance > Chat density. If you use Compact, you keep it.
- The message box shows the channel and the keys to send.
- Search results drop down from the search box, grouped by channel, and can be sorted by best match.
- The emoji, GIF and sticker picker opens above the emoji button and shows the name of the emoji you point at or move to with the keyboard.
- Right-click menus show a header naming the message, member or channel, and the message menu shows its keyboard keys. With a message menu open: R replies, F forwards, T starts a thread, U marks unread, P pins, Delete deletes.
- People lists everyone with their status, game and voice room. You can filter the list and join a voice room from it.
- Settings opens as a window with a title bar and labelled panels, and Appearance shows each theme as a colour strip.
- Forums open in List view by default, shown as a table: title, tags, who started it, replies and last activity.
- The sign-in page lists your saved servers with their ping, how many people are online and when you last connected.
- The profile card shows role, join date, voice room and game as labelled rows.
- Create channel shows where the new channel will appear in the list.

### Fixed

- **Voice: a peer switching to an unconfirmed second device keeps its amber shield across reconnects and new calls** until you confirm it in the trusted keys panel, and a sixth unseen key asks for confirmation instead of replacing an earlier trusted key.
- **Voice: peer encryption capabilities update only after an announcement is verified**, and a late leave notice from a previous room no longer clears capabilities in your current room.
- **Accounts: account recovery, password changes, forced sign-outs and two-factor changes clear pending sign-in steps right away**, and signing out or revoking a session ends any parked call without waiting for the reconnect grace window.
- **Permissions: losing voice access, including through a role change, removes live and reconnect-parked members from the room immediately** instead of waiting for the periodic check.
- **Desktop connections: saved credentials for other servers stay locked while you are connected to a server**, peer identity pins match uppercase and default-port spellings of the same address, and timed-out connections close their old socket before reconnecting.
- **Web app: you stay signed in through a reconnect**, and the desktop app removes saved sign-ins for servers you no longer remember or auto-connect to.

### Known issues

- **Linux: the crash with your camera on during a screen share is fixed for realtime-priority setups, but not yet confirmed on every PC that showed it.** If it still happens to you, use one at a time.
- **Linux: this release was not checked by hand on X11, GNOME Wayland and KDE Plasma Wayland.** It works, but it is less tested than Windows.
- **Scrolling far back in a long channel while it reloads can make the list jump** to another spot. Scroll back to where you were; nothing is lost.
- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on updates; choose "More info", then "Run anyway".
- **A certificate change that is not a public-CA renewal shows every member a warning.** Compare the new fingerprint with the server owner through another channel before accepting.
- **On a phone in Command Deck, out of a call, after you close the keyboard with Back, the bottom bar stays hidden** until you tap outside the message box.
- **In the Android app with gesture navigation, a swipe that starts at the very edge of the screen goes Back.** Start the swipe a little way in.

### Under the hood

- The pre-release security review found nothing open after the fixes above.
- The server sets its security headers with fewer allocations per request.
- Shared Command Deck pieces and message list heights moved into one place; unused re-exports and duplicate emoji helpers were removed.
- Dependency updates for the Go server and its Docker image, the client's npm and Rust packages and the GitHub Actions.

## v2.11.0

**OwnCord 2.11** (the twelfth public beta) gives OwnCord its own look: **Command Deck**, a new layout built for gaming groups, now on every device, phones and the Android app included, with a new Gunmetal theme. Everyone moves over once; a short note says how to go back to Classic in Settings > Appearance > Screen layout. Automatic backups can now save everything (uploads, keys and settings, not only the database), shared music plays only for those who choose to listen, the speaking ring others see matches the speaker's own, and the release carries the fixes of a Windows and a Linux bug hunt, a full security review and a review of every settings, voice and sidebar control.

It is still a **beta and a hobby project**. Update the server and the desktop app together. **This release changes the database** (change 095). The server upgrades it on first start and keeps a safety copy first; you cannot go back to 2.10 without restoring that copy. **Existing servers keep database-only automatic backups** until the owner picks a choice on Backups & restore; pick Everything. **If the server runs its own voice server on the same machine** (the default), LiveKit's port 7880 now listens on that machine only; voice is unaffected.

### Highlights

- **Command Deck**: servers in tabs across the top, channels, voice rooms and DMs in one list, Buddies grouped by what people are doing, and an Info block for your voice room. On every device; Classic stays one setting away.
- **Gunmetal theme**: blue-grey surfaces with an orange accent, the default for new installs.
- **Backups of everything**: automatic backups can keep a full archive with uploads, keys and settings, and the Dashboard warns when backups sit on the server's own disk.
- **Listen to music by choice**: shared music stays silent until you tap Listen, and the music tile shows who is listening.
- **A speaking ring everyone agrees on**: others see your ring exactly when your own app shows it.
- **Many fixes**: Windows hosting and updates, Linux voice, camera and AppImage, phones, settings that show their real value, and mute and deafen buttons that follow what really happens.

### Added

**Appearance & layout**

- A new screen layout, Command Deck: your channels, voice rooms and direct messages in one list, Buddies on the right grouped by what people are doing, and an Info block for the voice room you are in. On desktop, your servers are in tabs across the top. Command Deck is now the layout everywhere: on desktop, in the browser, on phones and in the Android app. Your theme stays as it is. If you used Classic, OwnCord moves you to Command Deck once and shows a short note on how to go back: Settings > Appearance > Screen layout, then Classic. If you go back, you stay on Classic. On a phone, the top bar shows the server's name (in the Android app, tap it to switch servers), the channel list has larger rows, Buddies opens from the right, and the bottom bar holds Mute and Leave during a call. Out of a call, the bottom bar hides while you type. During a call, the bar above the chat hides instead, and the bottom bar shrinks to one row with Mute, the call timer, the call's security state and Leave. A layout you pick applies the next time OwnCord starts or reloads; Restart now applies it at once.
- The Gunmetal theme, with blue-grey surfaces and an orange accent, in both layouts.

**Accounts & admin**

- Automatic backups can include everything. On Backups & restore, "What to back up" has a new choice, Everything: next to each database copy the server keeps a full archive with uploads, keys and settings. The newest 3 archives are kept. New servers start on Everything. Servers that already ran keep database only, and the page asks the owner to choose.
- The Dashboard warns when your backups may be on the same disk as your server. If it is a false alarm, the owner can press "This is another disk".
- A full archive can be downloaded or deleted from the backup list by the owner or a member with Restore Backups. It is restored by hand, not from the panel: see the backups guide.

### Changed

**Appearance & layout**

- A new install starts in Command Deck and on the Gunmetal theme. A new Android app install starts in Command Deck too and keeps the theme it had before. If you used OwnCord before, your theme stays as it is.
- On phones and tablets, the channel list and the member list follow your finger when you swipe them open or closed. With Reduce motion on, they open as before.
- In Command Deck, screen readers read the Servers button with the current server's name.

**Voice**

- Shared music is silent until you choose to listen, one person at a time. Tap Listen to music on their tile in the call view, or Listen beside their name in the channel list; the tile and the voice panel show who you are listening to with a volume control and Stop. Listening to someone else switches over, and leaving the call clears it; if their connection drops and their music comes back, you keep listening. Mute music and each person's Music volume work as before. Needs this version of the app on the listener's side only.
- The music tile shows who is listening ("Listening: You, Alex"), like a screen share shows who is watching. Needs this version of the server and app; with an older server the tile shows only you.
- When the server runs its own voice server and reaches it on the same machine (the default), the voice server's sign-in port 7880 now listens on the local machine only. Voice works as before through 8443 and the media ports; to listen on other addresses, manage `livekit.yaml` yourself.

**Accounts & admin**

- Failed sign-ins from one network address keep counting toward that address's limit for the whole window, also after someone signs in correctly from it.
- Changing your sign-in name now needs a signed-in session, like changing the password; an API token can still edit the rest of the profile.
- The admin panel refuses an upload folder that is the data folder, the database's folder, the backup folder or a folder above them.
- A new install creates the database, its side files and uploaded files readable by the server's user only (folders likewise); existing files keep their permissions.
- The server log records an upload by its id, size and type, without the file name.
- Editing a channel's permission overrides (directly, through a category template, or by syncing) now needs the editor to be able to read that channel; the owner and Administrators are not limited.
- Giving a member a role now follows the same rule as editing a role: a role manager without Administrator can only hand out permissions their own roles carry.
- Banning an account removes its push notification registrations; the app registers again after the ban ends.
- Warnings and timeouts are limited to 10 each per moderator per minute; blocking, the age-restricted content setting and closing DMs to 20 per account per minute.
- Thread and forum post titles follow the display name text rules (single line, no invisible characters); existing titles are unchanged.
- A connection that sends far more messages than any app does is answered "rate limited" and then closed.

**Settings**

- Clear all cache & restart keeps your screen layout and folded Buddies groups.

### Fixed

**Appearance & layout**

- In Gunmetal, category and section headings, role headings and the "Stay signed in" hint were hard to read; they are brighter now, and the scrollbar, icons and hover shading are blue-grey to match.
- The orange or cyan "+" for a new direct message, Start one, a selected forum filter and a server icon with no colour of its own had white text that was hard to read; they now use the accent's own text colour.
- Join Voice, the Join button on a call message and the This device tag use a darker green so their white text reads.
- Gunmetal's orange accent has its own swatch, so you can pick it again after trying another colour.

**Login & connection**

- A server whose host name also has an IPv6 address that does not answer could not be reached from the desktop app (login, chat and voice timed out) while a browser reached it. The app now tries the server's IPv6 and IPv4 addresses side by side and uses whichever answers first.

**Voice**

- Other people's speaking ring could light late, blink off in the middle of a sentence or stay dark for a quiet voice, while the speaker's own ring was fine. Each app now reports its own ring to the server, which passes it on to the call, so everyone sees the ring the speaker sees, also while deafened. It needs this version of the server and of the app on both sides (Windows, Android and Linux): someone on an older app, and everyone on an older server, is shown as before.
- If a moderator muted or deafened you and you left the call, you no longer start your next call muted or deafened; your own mute and deafen are kept.
- In the AFK channel the call view's mic button shows the mic as locked like the user bar, and the mute shortcut or the Android call notification no longer sets a hidden mute.
- While a moderator has you deafened, every mic button shows the mic as off.
- A person's volume slider on their camera tile (and in its pop-out) follows a change made in the voice list menu, and unmuting from the tile no longer puts back the old level. Music at 0% shows as muted.
- In a popped-out call the Music button brings the call back first so its app picker is in view, like Share. Double-clicking a control in a stream pop-out no longer switches full screen, and the voice shortcuts (mute, deafen, camera, share, disconnect) work while a pop-out has focus.
- Pop-out windows use the theme's colours, also after a custom theme changes.
- The tile Pop out button is gone on Android and on your own screen share, a tile you are not watching offers Watch stream instead of Stop watching, and the Stream info box closes when you leave focus.
- Windows: with OwnCord minimised or behind a game, push-to-talk could keep your mic open up to a second after you let go of the key; it now closes after your release delay, as when the window is in front.
- A screen share at Source (native resolution) with the default frame rate went out at 1080p, like High; it now keeps the screen's or window's own size at every frame rate (Windows and Linux).
- A Source screen share on the graphics card's H.264 encoder whose window later grew wider than 3840 pixels (a game going full screen on a super-ultrawide monitor) dropped to a few frames per second; it is now kept within the encoder's size for the whole share.
- In a popped-out call on a monitor with a different display scale, video tiles asked for the wrong picture size (blurry on a high-DPI screen); they now use that window's scale and ask again when it moves to another monitor.
- On Windows, sharing a Store app's window with its sound (Media Player, the Netflix app) sent silence; the app's own sound is shared now, and you are told when it cannot be found.
- On Windows, sharing a window with its sound (often Chrome) could be refused without a word after Windows reused an old process number; that window's sound is shared now.
- On Linux systems that let apps use realtime priority (audio-tuned setups such as CachyOS), the app could close a few seconds after you started a screen share with your camera on; it now stays open.
- When a moderator lifted their mute on you, a mute you had set yourself was lifted too; your own mute now stays on.
- A move to another voice channel is followed only by the device that is in the call.

**Settings**

- In the web client the zoom keys (Ctrl+=, Ctrl+- and Ctrl+0) work as the browser's own zoom again, and the Zoom slider that could not work there is hidden. The Flash taskbar switch, which a browser cannot do, is hidden too.
- Clear all cache & restart keeps each channel's notification level, as it says.
- The Account status picker follows a status changed from the tray, a timed status or going idle while Settings is open.
- Choosing a new push-to-talk key and another shortcut at the same time no longer saves one key press for both.
- After choosing another graphics card, Restart to apply stays visible until you restart, also after reopening Settings.
- An accent colour typed in capitals shows its swatch as selected.

**Messages and sidebar**

- Pressing Escape while a voice message is recording or waiting to be sent closes the dialog, menu, image or edit you meant instead of throwing the recording away.
- Voice messages recorded on Windows or Android can be skipped ahead before the first play without Play hanging, and seeking while one plays keeps it playing.
- The Direct Messages section in the channel sidebar stays collapsed after you open a DM, switch server or reload.
- The reply bar clears when the message you reply to is deleted, the character counter counts what will actually be sent (`/me`, `/spoiler`, `:shortcodes:`), and ArrowUp edits your last message in threads and forum posts too.
- On Android, Enter in the message edit box adds a new line; Save saves.
- Older messages you scrolled up to no longer disappear when a busy channel reloads, or when the app reconnects after an outage while it reloads.
- Older messages kept on screen through a reload now show edits, deletes and reactions made while you were away.
- A mention badge on a voice channel can be cleared with Mark as Read, and the DM header no longer shows a Media button left over from the last channel.
- Screen readers read a revealed spoiler's text and the member list's collapse arrow.
- A link preview card's small host line named the site the page claimed to be; it now names the link's real host.
- The DM list could show a blocked person's text after they edited their message or after a reconnect; it now shows "Blocked message" when that message is loaded, and in a DM where everyone else is blocked.
- The desktop Save dialog could open with a folder path or hidden characters in the suggested name; it now opens with a plain file name.

**Server (Windows hosting)**

- Download full archive always failed on a Windows server ("could not build the archive"); it now builds while the server runs.
- The saved-log history on a Windows server could miss the newest lines of today's log; it now shows them.
- A Windows server run as a service (NSSM) or as a scheduled task stopped whenever any user signed out of the machine; it now keeps running. Stopping the service and shutting down still stop it cleanly.

**Linux**

- Pressing Play on a YouTube card showed YouTube's "Error 153" instead of the video; Play now opens the video in your browser.
- The .deb now needs WebKitGTK 2.44 or newer, and apt installs it with the update: on an older WebKitGTK, Settings opened empty.
- The diagnostics event log names a page crash or an out-of-memory kill instead of "unknown".
- Mute, switching your mic and leaving a call no longer hang when the mic accepts the call but never sends sound (a Bluetooth headset that failed to switch, a mic busy in another app): the app stops waiting for it after 5 seconds.
- After Update and restart or Clear & Restart, the app keeps its error output for the next start's report again, so a silent close after an update is reported. The start that logs a close also keeps the display error GTK printed when the app was started from the menu.
- AppImage: Launch on login keeps working after you rename or move the AppImage, and when it sits in a folder with a space in its name.
- AppImage: the app no longer rewrites your system's shared GStreamer plugin cache each time it starts, so your other media apps no longer rescan their plugins after OwnCord ran.
- Turning your camera on right after opening Voice & Video settings no longer fails with "camera capture failed to start".
- Your own camera and screen-share preview is now sent at tile size and at most 30 times a second, so a large or fast screen share puts much less load on the app. What others see is unchanged.
- A picture the app had kept for more than a day (most often an animated GIF avatar in a profile card) showed as a broken image until you restarted the app; it now shows.

**Desktop app**

- If Windows SmartScreen or antivirus stopped the update installer, OwnCord kept running with no window and no tray icon; the window and tray icon now come back and show that the update failed.
- Opening OwnCord while an update was starting its installer opened a second copy of the old version, which the installer later closed; the update now goes ahead without it.
- After an update or a restart from Settings, OwnCord no longer opens the invite or message link it was first started from again; new links still open.
- In-app updates always failed on computers whose antivirus or company network scans HTTPS; the update download now trusts what your computer and browser trust.
- A message notification whose text was cut short in the middle of an emoji fell back to a plain web notification, or did not show at all; it shows as the app's own notification now.
- On Windows, the log recorded a frozen window after every sleep or hibernate longer than a few seconds; time asleep is no longer counted as a freeze.

**Phones and the Android app**

- On a small phone your name in the channel list's bottom bar shrank to one letter; it now keeps its room, and the mic, headphones and Settings buttons move to a row under it when they do not fit beside it.
- On a small phone the channel name at the top of a chat and the "Message #channel" hint in the message box were cut short. Threads and Start video call are now in the top bar's More menu there, and the bar and the message box use less spacing.
- A notice (such as "Unreviewed sign-in") no longer shows on top of an open emoji picker or message menu: it waits under the dimmed background and is still there when you close it.
- Small buttons are easier to tap on a phone: the server header's Invite, Audit Log and Moderation buttons, the emoji categories, Message on the People page, member rows, the Settings buttons and Accept or Ignore on a message request.

### Known issues

- **Linux: the crash with your camera on during a screen share is fixed for realtime-priority setups, but not yet confirmed on every PC that showed it.** If it still happens to you, use one at a time.
- **Linux: this release was not checked by hand on X11, GNOME Wayland and KDE Plasma Wayland.** It works, but it is less tested than Windows.
- **Scrolling far back in a long channel while it reloads can make the list jump** to another spot. Scroll back to where you were; nothing is lost.
- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on updates; choose "More info", then "Run anyway".
- **A certificate change that is not a public-CA renewal shows every member a warning.** Compare the new fingerprint with the server owner through another channel before accepting.
- **On a phone in Command Deck, out of a call, after you close the keyboard with Back, the bottom bar stays hidden** until you tap outside the message box.
- **In the Android app with gesture navigation, a swipe that starts at the very edge of the screen goes Back.** Start the swipe a little way in.

### Under the hood

- The pre-release security review found nothing blocking; the fixes of the full security review are in the lists above.
- Client code moved further into feature folders (voice, notifications, members, connection diagnostics), and the admin panel scripts are typed without casts.
- New tests: a nightly restore of a full automatic backup, a real disk-full drill in the container, Android screen-recreate tests and an accessibility scan, markdown parser edge cases, and tests for the vendored LiveKit patches.
- The release pipeline pins the AppImage repack tools; the Android build caches its Gradle downloads.
- Dependency updates for the Go server, the client's npm and Rust packages and the GitHub Actions; the LiveKit server SDK stays at 2.19.0.

## v2.10.0

**OwnCord 2.10** (the eleventh public beta) gives the app a new look and new sounds, and brings Android message and call notifications that work while the app is closed. Settings, dialogs, menus and avatars get a cleaner, consistent design; the app sounds are new, with a Classic style to go back to; and the Android app gets UnifiedPush notifications, a sound route button and calls that pause for a phone call. You can share music in a voice channel, your server now builds link previews so your computer never contacts linked sites, custom themes can have a background picture, and owners can give the server an icon. Emoji are now drawn as images, soft speech gets through Enhanced Noise Suppression, search finds thread and forum posts, and many voice, thread and admin fixes are included.

It is still a **beta and a hobby project**: don't use it for anything sensitive. Update the server and the desktop app together. **This release changes the database** (changes 092, 093 and 094). The server upgrades it on first start and keeps a safety copy first; you cannot go back to 2.9 without restoring that copy. **Passwords are stored in a new format**: once members have signed in, do not roll back below 2.10.0, or they cannot sign in until you upgrade again. **Push now has one switch**: a server that had `push.enabled` on but `push.dispatch_enabled` off starts sending pushes after the upgrade; set `push.enabled: false` first if you do not want that. **Link previews are on by default**: the server fetches the links members post (turn it off with `link_previews.enabled: false`). **If you run LiveKit through Docker or manage `livekit.yaml` yourself**, set `audio.active_level` to 60 in that file and restart LiveKit, so the speaking ring lights for soft voices.

### Highlights

- **A new look**: Settings in a larger window with the same layout on every page, theme preview tiles, an icon in front of every menu action, tidier invite and Create channel dialogs, and letter avatars with one colour per person everywhere.
- **New sounds**: a fresh set of app sounds (Classic brings back the old ones), sounds for a dropped voice connection and an unanswered call, and a play button for every sound in Settings.
- **Android notifications and calls**: messages and call rings reach the phone while the app is closed, through UnifiedPush with no Google service; plus a sound route button, calls that pause for a phone call, and Mute and Leave in the call notification.
- **Emoji as images**: emoji look the same on every computer and the emoji picker scrolls smoothly.
- **Soft speech**: a soft "hmm" or "yes" gets through Enhanced Noise Suppression, and the speaking ring lights for it.
- **Search in threads**: search now finds text in threads and forum posts.
- **Share music in voice**: share one app's sound in a voice channel without a screen share; listeners get their own music volume.
- **Link previews from your server**: previews and YouTube cards come from your server and show at once, and your computer never contacts the linked site.
- **Theme background pictures**: a custom theme can show a picture behind the chat, with Dim and Blur.
- **Server icon**: owners can give the server an icon that shows in members' server lists.

### Added

**Android**

- Calls have a sound route button, in the call view and in a DM call: pick Speaker, Earpiece, or a wired or Bluetooth headset. A headset you connect is used by itself, and the call goes back to the speaker when it disconnects. Needs Android 12 or newer.
- A phone call now pauses your OwnCord call: your mic closes and the call goes silent, and both come back by themselves when the phone call ends. Your own mute and deafen stay as you left them.
- The screen stays on while a call shows a camera or a stream, and may sleep again once no picture is on screen.
- The "In a call" notification has Mute and Leave buttons, so you can mute, unmute or hang up without opening the app. It also says when you are muted.
- A direct message call that comes in while the app is not on screen rings like a phone call: a notification with Accept and Decline and your phone's ringtone, on the lock screen too. Accept joins the call (after you unlock, on a locked phone). A call you missed leaves a notification that opens the conversation. On a phone with Android's notification cooldown switched on, a call that comes right after a message can ring more quietly.
- A call now rings the phone even when the app is closed or asleep, through the same UnifiedPush setup as message push. The ring says "Incoming call on <server>" (a push names nobody), Accept opens the conversation and joins the call once the app has connected, and the ring stops when you answer or decline on another device or the caller hangs up. Declining from a ring the app was closed for only silences it on the phone: the caller hears no answer until their ring times out. A ring that runs out while the app is closed leaves no missed-call notification. Do Not Disturb gets no ring, and nor does anyone already in that call.
- New messages reach the phone while the app is closed, through UnifiedPush: install ntfy (Settings > Notifications offers it from the Play Store or F-Droid) and the app sets itself up, with no Google service involved. The phone shows "New messages on <server>", one notification per server, and opening the app clears it. Signing out, or turning off message notifications, stops them. Needs a server with push turned on (`push.enabled`) and a push server on a public address, such as ntfy.sh.
- Your status goes Idle once the app has been out of view for ten minutes (in the background, or the screen off) and back to Online as soon as you open it. A phone that sleeps can take several minutes longer, and a phone that stops the app in the background shows you as offline instead.
- `owncord://` links open the app: an invite link opens the join screen, and a message link copied on the desktop opens that message (after sign-in, if the app was closed).
- Saved sign-ins, your voice key and unsent messages are kept in the Android Keystore. Updating moves them there once; you stay signed in and your voice safety number does not change.

**Voice**

- Enhanced Noise Suppression has a new switch, "Let more soft speech through", in Settings > Voice & Video. It is on by default, so a soft "hmm" or "yes" gets through. Turn it off if coughs or other short sounds get through too often; soft words are then cut off a little more often. The Linux desktop app does not have it: its gate works differently.
- **Zoom into a screen share or camera with your fingers.** On a phone or touch screen, pinch a video tile to zoom, drag with one finger to look around, and double tap to go back.
- A call with no camera or screen share on shows one small card per person instead of large empty tiles, and on desktop the five small view buttons are now one View menu.

**Server**

- A push subscription now ends with the session that made it: signing out, "sign out everywhere", an expired session or a ban stops the pushes to that device (migration 093). A server older than this keeps a signed-out phone's subscription until its staleness sweep; the phone has already let go of it, so nothing shows.
- With push on, a direct message call also sends a ring push to the people it rings, whether or not they look online, and a ring-end push when one of them answers or declines on any device or the caller leaves. Both carry only the conversation's id, never a name, and skip a member on Do Not Disturb or already in the call.

**Voice: music**

- **Share music in a voice channel.** The new music button in the call controls shares one app's sound, with no screen share needed. Pick the player from the list and everyone in the call hears it beside your voice.
- **Listeners set the music apart from voices.** Right-click someone who is sharing music for a Music volume slider and Mute music. Deafening yourself silences it too.
- **Windows and Linux only.** The button says why it is off on a computer or a server that cannot share an app's sound.
- **A music share ends with the call.** After a dropped connection the app shares the same player again when it can, and says so when it cannot.

**Desktop UI**

- **Custom themes can have a background picture.** In Settings > Appearance > Custom themes, pick a PNG, JPEG or WebP picture for a theme. It shows behind the chat, with Dim and Blur sliders so text stays readable. The picture is shrunk and kept in the app, so it keeps working after the original file is deleted; Export and Copy carry only the CSS. Theme CSS can place it anywhere with `var(--theme-background-image)`.

**Messages & files**

- **Avatars and group icons load faster.** Lists and messages now fetch a small 128 px preview, and profile cards a 256 px one, instead of the full-size picture. An animated GIF avatar shows a still and plays when you hover it.
- **Servers make the small previews once.** `GET /api/v1/files/{id}/thumb` takes an optional `size` of `128` or `256`, and a GIF with more than one frame is answered with an `X-Image-Animated: 1` header. Avatars and group icons get both sizes when uploaded; older ones get them the first time they are shown.
- **Link previews show up instantly after a restart.** The server fetches each link once, keeps the preview and its picture, and sends both with the message. Your app no longer fetches them again on every launch.
- **Your computer no longer contacts the sites people link to.** Page previews and YouTube titles and stills now come from your server, so the linked site never sees your IP address and the "Load external content" prompt does not appear for them.
- **A message with a link can show its preview a moment after it appears.** The server builds it right after sending; an older message you scroll to gets its preview shortly after it loads.
- **Servers that do not build previews work as before for one more release** (an older server, or one with `link_previews.enabled` off; the server now says so in its `ready` capabilities): the app fetches those previews itself and still asks first.
- **Pictures and GIFs linked in chat work as before.** A link that is itself an image is still loaded by your app, still animates and still asks first; only page previews and YouTube cards come from your server.
- **Settings > Text & Images says which content still needs your say-so.** Link previews built by your server no longer do.

**Accounts & admin**

- **Moderators can warn a member from the member list.** Right-click a member and choose Warn; until now a warning could only come from a report.
- **Three new warnings on the admin Attention page.** One says the owner has no recovery kit (without one, a lost owner password means restoring a backup and running setup again). One says fewer than two people can work reports. One says no role besides Owner carries Moderate Members, which a customised Moderator role can be missing. Each clears by itself once fixed.
- **Owners can set an appeal contact in admin Settings; a banned member sees it when sign-in is refused.**
- **Owners can give the server an icon.** Choose a picture under Settings > General in the admin panel (it is cropped to a square and shrunk), and it shows in your members' server list in place of the initials. Remove it there to go back to initials.
- **The server owner gets a notice on their phone when something needs fixing.** When a disk, backup, certificate, last-exit, last-restore or voice warning turns critical, the owner's devices get one notice that says only "Your OwnCord server needs attention"; the admin panel says what. At most one per warning every 6 hours while the server runs, and only when `push.enabled` is on.

**Push**

- **Settings > Notifications says when push cannot work.** Members now see it when their push server is on a private network or a non-standard port, instead of silently getting nothing.

**Direct messages**

- On Home, People and Message requests are now proper rows with an icon. Message requests shows how many requests are waiting, and the Home icon counts them too, so a new request is hard to miss.

**Notifications**

- New app sounds: a short bubble pop for a message, its own two-note chime for a mention, a marimba phrase for an incoming call, and softer voice and call sounds. Settings > Notifications has a new "Sound style" choice under the volume slider; Classic brings back the plain tones OwnCord had before.
- Three new sounds: a short phrase when your voice connection drops (and the join sound when it is back), soft tones when your call is declined or not answered, and an optional quiet tick when push-to-talk opens and closes your mic. The connection and push-to-talk sounds have their own switches in Settings > Notifications (the push-to-talk tick starts off); the call sound follows the Ringback switch.
- Every app sound can be tried in Settings > Notifications: each sound switch has a play button, which works with the switch off. Previews, including the volume slider's and the sound style's, now also sound while you are deafened or on Do Not Disturb.

### Changed

- Right-click menus and the phone action sheets now show an icon in front of every action (message, channel, server, member, direct message, thread, category, folder, image, volume and camera menus), so an action is quicker to find. Destructive actions keep their red colour.
- The invite dialog is tidier: the link to share and its Copy button come first, a new link is made with two labelled choices, and the other links sit in a short list. A link with no uses left says "Used up", and a link you just made shows your name, not "unknown".
- The Create channel dialog starts with the channel type, shown as cards that each say what the type is for. On a small screen the buttons of a tall dialog stay in view.
- The alert for a new sign-in to your account is readable now: it names the device ("Chrome on Windows"), the address and the time, and a Review devices button opens the devices list in Settings. That list names devices the same way.
- Pins, Threads and Media in the channel header now open the same side panel: same place, same header and Close button, one open at a time, and the button shows which one is open.
- Settings opens in a larger window that uses the space you have, and every page is laid out the same way: a small heading above a card of rows. Narrow windows and phones keep their full width.
- Settings labels are written the same way everywhere, with a capital on the first word only ("Voice & video", "Push to talk").
- Settings > Appearance shows each theme as a small preview tile, with "Match my computer" for following your system. The page now reads Theme, Accent color, Text & size, then Layout, date & time.
- The connect page shows the OwnCord logo once and its button reads "Sign in".
- @mention suggestions show each member's picture or letter avatar next to their name.
- The search box in the channel header and the one in the member list now look the same, and the header search has a magnifier icon.
- On a phone, the GIF and emoji buttons step aside while you type, so the message box has room, and come back when the box is empty.
- Letter avatars use ten clearly different colours with readable white letters, and a person has the same colour everywhere: chat, member list, direct messages, pins, profile card and your own user bar. Colours change once with this update.
- The admin panel's member list gives each member the same avatar colour as the app.
- The right-click menu on a video tile shows an icon in front of every action.

**Accounts & admin**

- **Passwords are stored as argon2id.** Older accounts switch over at their next sign-in, and both formats keep working.
- **Do not roll back below 2.10.0 once members have signed in.** Older versions cannot read the new password format, so those members could not sign in until you upgrade again.
- **One switch turns push on.** `push.enabled` now lets phones register and sends them notifications; the second switch, `push.dispatch_enabled`, is retired. **Upgrade note:** a server that had push on but sending off starts sending after the upgrade (to the push service each phone named, such as ntfy.sh); set `push.enabled: false` before upgrading if you do not want that. A `config.yaml` or admin-panel setting that still names `push.dispatch_enabled` loads fine and is ignored, and the server logs one line at start-up saying so. The admin Settings row "Send push notifications" is gone; "Enable push notifications" covers both.
- **The settings request no longer takes `server_icon` by hand.** Use the new icon control (`PUT` and `DELETE /admin/api/server-icon`); a request that sets it directly is refused. A regular backup holds the database only, so after a restore on a new machine the icon has to be uploaded again (the full archive carries it).

### Fixed

- **Voice:** while the Go Live dialog is open, the voice panel no longer says you are sharing your screen; the stream card shows once the share is live.
- **Invites:** an invite link that has expired or is used up no longer offers a Copy button.
- **Settings:** on a phone, the header of a Settings page stays solid while you scroll, and report messages point to Settings, Privacy & safety.
- **Server:** after first-run setup or a rename in the admin settings, the new server name and welcome message show at the next sign-in instead of up to 30 seconds later. Clients that are already connected see them when they reconnect.
- **Direct messages:** calling someone who has not accepted your message request yet no longer leaves you alone in a call. The chat now says you are waiting for them to accept.
- **Invites:** the list shows all usable invites first and pages older ones; invites can be revoked by id (an older server still works through a fallback to the code); creating invites is limited to 20 per user per hour.
- **Accounts:** an account recovery, sign-up, two-factor sign-in or report that already went through no longer asks you to try again just because the request ran long.
- **Voice:** a full voice channel stays at its limit while someone moves their call to another device.
- **Voice:** a call that is still connecting follows the channel's permissions as soon as it connects.
- **Voice:** with LiveKit webhooks on, a voice reconnect no longer drops the member from the call.
- **Channels:** a channel permission change on a busy server now always applies to every connected member.
- **Voice:** if the server could not read who is in voice while you connect, the connect now retries instead of showing voice channels as empty.
- **Group DMs:** a group DM created just as your connection dropped is no longer reported as failed.
- **Group DMs:** creating group DMs now has a per-user limit of 5 a minute and 50 in any 24 hours.
- **Sign-in:** after a password change in Settings, a remembered password was still the old one, so the next one-click sign-in was refused. It now holds the new password.
- **Voice:** on a phone, tapping someone in a voice channel who had their camera or screen on joined the call at once. It now asks first, like a tap on the channel.
- **Moderation:** closing the ban dialog after a failed ban said the member was banned. It now says the ban could not be confirmed.
- **Desktop UI:** animated avatars and banners kept old rows in memory after every channel switch. They no longer do.
- **Direct messages:** the People view redrew every row on each presence change or new message on busy servers. It now updates only the rows that changed.
- **Admin:** `chatserver restore` on a symlinked database path wrote its message-retry cutoff where the server did not read it. The cutoff now sits beside the real database, and one left beside the link is still honoured.
- **Linux:** while the camera or a screen share was being published on a slow connection, mute, push-to-talk release, deafen, volume changes and Leave waited for it (up to 10 seconds or more). They now act at once.
- **Linux:** after a microphone device change landed during an unmute, you could show as unmuted while others heard nothing.
- **Linux:** when the window's page process ends unexpectedly, the app now leaves your call and reloads the window instead of staying blank.
- **Admin:** the `chatserver token` commands applied pending database updates themselves, skipping the safety copy an upgrade takes. They now stop and ask you to start the server once first.
- **Linux:** on a desktop without a keyring service (no gnome-keyring or KWallet), the app now creates your voice identity key and saves unsent messages for recovery, instead of showing "Could not save this pending message" on every send.
- **Threads:** thread edits (rename, archive, lock, tags) are now limited to 5 a second per user, and an edit that changes nothing is no longer announced.
- **Admin:** the support bundle could not be created while the database was slow or unreadable. It now still builds, with `database.json` marked unavailable.
- **Retention:** the 15-minute clean-up no longer rewrites its records or holds the database for writing on channels and threads that have nothing old enough to remove.
- **Channels:** opening the media gallery of a channel with few or no pictures no longer reads every attachment on the server, so it opens quickly on a large server.
- **Admin:** restoring a backup from the admin panel on a symlinked database path replaced the link with a plain file. The link is now kept and the restore goes to the linked file.
- **Accounts:** erasing an account now also removes the erased user's messages from stored reconnect history, including later edits and reactions on them.
- **Accounts:** erasing an account, and the retention clean-up, now also remove the link preview cards of the removed messages from stored reconnect history.
- **Push:** registering a device for push is limited to 30 times an hour per member.
- **Settings:** closing Settings while a recovery code or a half-written custom theme was on screen lost it without asking. It now asks first.
- **Settings:** the Devices list kept signed-out devices after a password change, and signing out a device that was already gone put it back with an error. Both now stay in step.
- **Settings:** "Clear All Cache & Restart" also wiped Push to Talk, muted channels, drafts, notes and server folders. It now keeps them.
- **Server rail:** when the saved-server list could not be read, a folder or order change could drop folders. The rail now waits for the list.
- **Channels:** Move Up / Move Down jumped two places when channels shared a position, and a channel drag whose mouse release was lost stayed armed. Both fixed.
- **Members:** the member right-click menu kept its old state after Block, Unblock or a role change. It now closes when the action is done.
- **Direct messages:** the New DM and Add people picker opens and filters faster on large servers.
- **Desktop UI:** one Escape (or Android back) closed every stacked dialog. It now closes only the top one.
- **Desktop UI:** after the daily log limit was reached, Clear logs left the app writing no log lines until the next day. Logging now resumes.
- **Browser client:** Chrome and Edge never showed the unread count in the tab title. They now do.
- **Admin:** a blank `OWNCORD_*` list variable (such as `OWNCORD_SERVER_ADMIN_ALLOWED_CIDRS=`) locked everyone out of the admin panel. It is now ignored with a start-up warning and the list keeps its configured value.
- **Admin:** a backup folder set to the database's own folder counted the live database as a backup, so scheduled backups stopped. That folder is now refused, and the live database is never listed, deleted or restored as a backup.
- **Admin:** first-run setup opened over a bare IPv6 address showed a broken link after a port or TLS change.
- **Server rail:** the connected server's icon showed digits from its address ("12" for 127.0.0.1) instead of the server's initials. It now shows the initials of the server's name.

**Messages & files**

- **Search never found text written in a thread or a forum post.** Search now covers the threads and forum posts of every channel you can read (a forum post follows its forum's permissions and NSFW acknowledgement), and picking such a result opens it in the thread panel. Search hits gain a `thread_parent_id` field; an older desktop client lists these hits but cannot open them.
- **An open thread could close and disappear after a reconnect when the server was slow to answer.** It now stays and can be reloaded.
- **A thread reply that failed to send was lost when you restarted the desktop app.** It now comes back after a restart with Retry, like a channel message.
- **A thread reply whose delivery was never confirmed kept spinning.** After 20 seconds it now shows as failed with Retry.
- **GIFs in the GIF picker show up faster in the desktop app.** Thumbnails from the same site now share open connections instead of opening a new one each, and six load at a time instead of four.
- **Large outside images and GIF pages were cut off on a slow connection** in the browser client. They now load in full as long as the connection keeps moving.
- **The text on a message with a picture or file could not be removed.** Clearing it offered to delete the whole message. It now removes just the text and keeps the files.
- **Typing just @ listed only 10 people**, so members who were offline or had not posted lately were missing until you typed part of their name. The list now holds up to 50 people and scrolls.
- **A voice message, video or YouTube player stopped and went back to the start when anyone reacted to or pinned that message**, and a spoiler you had opened was covered again. A reaction or pin now only redraws the reactions and pin button; playback and opened spoilers stay.
- **In a thread or forum post, clicking a reply quote did nothing.** It now jumps to the replied-to message, loading it if needed.
- **Pin, edit and delete in a thread or forum post skipped the channel's safety checks**: a quick double click could pin and unpin at once, and an edit or delete lost to a bad connection vanished silently. They now behave like in a channel: one pin request at a time, and a failed edit puts your text back.
- **Emoji now look the same on every computer and the emoji picker scrolls smoothly.** Emoji in messages, reactions, polls and the picker are drawn as images (Twemoji, the set Discord uses) instead of your system's emoji font, which was slow to draw on Windows. Copying a message still gives you the emoji.
- **An edit, delete or pin that arrived while older history or a jump was loading was undone when it finished.** It now stays applied.
- **A message posted at the moment you jumped back to the present could be missing until you reopened the channel.** It is now fetched right after the jump lands.
- **A message the server refused showed its real reason for only 20 seconds**, then changed to "Delivery not confirmed". It now keeps the reason.
- **A too-long message sent as a text file was lost when its upload failed after you switched channel.** The text now comes back in the composer.
- **A voice message that hit the 5-minute limit and failed to stop froze the recording bar.** The bar now closes and shows "Recording failed".
- **Link previews are limited to five per message**; further links stay plain links.

**Voice**

- **A reconnect after a live update the app could not read took you out of your call**, and everyone saw you leave. The reconnect now keeps the call. Update the app as well as the server: an older app still drops the call.
- **A soft voice was heard, but the speaking ring the others see stayed dark**, mostly with Automatic Gain Control off. The ring now lights for soft speech too. The server update brings it; with Docker, or if you manage `livekit.yaml` yourself, set `audio.active_level` to 60 in that file and restart LiveKit.
- **With Enhanced Noise Suppression on, a soft "hmm" or "yes" after a pause or after typing was often cut off.** Short soft words now get through much more often, while keys, clicks and thumps stay out. A cough or a sneeze gets through a little more often than before.

**Phone app**

- **On a small phone the buttons at the end of a direct message's header were off screen**, so Pins could not be reached. Profile and Pins now sit behind a More button there, and a long name is shortened instead.
- **In a call, the round controls were stacked in two short rows.** They now sit in one row.

### Known issues

- **Linux: the app can crash when you turn on your camera and share your screen in the same call.** It has not been tracked down yet; use one at a time if it happens to you.
- **Linux: this release was not checked by hand on X11, GNOME Wayland and KDE Plasma Wayland.** It works, but it is less tested than Windows.
- **Scrolling far back in a long channel while it reloads can make the list jump** to another spot. Scroll back to where you were; nothing is lost.
- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on updates; choose "More info", then "Run anyway".
- **A certificate change that is not a public-CA renewal shows every member a warning.** Compare the new fingerprint with the server owner through another channel before accepting.

### Under the hood

- **Message history, search and other big lists download smaller.** The server gzips them (about a fifth of the size) for the browser client, and the desktop and Android app now ask for it too. Sign-in, tokens, invites, voice and files are sent as before.
- **The browser client loads faster.** With `server.browser_client_enabled` on, the server sends the browser client's files brotli- or gzip-compressed (about a third of the download). It builds the compressed copies in the background for a few seconds after start and keeps them in memory beside the originals, a few extra MB.
- **How server-built link previews work** (see Messages & files above):
  - Database change 094 adds four tables for link cards and their thumbnails.
  - The server fetches the links in a new or edited message once and stores the card (title, description, site name, shrunk image). Message history and a new live event carry the cards; older apps ignore them.
  - Thumbnails are kept in a new `link-previews/` folder in the server data folder, trimmed on the 15-minute maintenance pass, and served to signed-in members from `GET /api/v1/link-previews/images/{hash}`.
  - Three settings in `config.yaml`: `link_previews.enabled` (default on; can be changed in the admin panel, a restart applies it, and `false` stops fetching only), `link_previews.thumbnail_cache_mb` (default 512, `0` keeps no thumbnails) and `link_previews.thumbnail_unused_days` (default 30).
- Database change 092: eight indexes for the lookups a message or channel delete runs. The first start after the update builds them, which takes a little longer on a large database. Deleting a busy channel, a thread or a group DM, and retention clean-up, are much faster on a server with many channels (a 20,000-message channel on a server with 5,000 channels: 23 s before, under 1 s after).

## v2.9.0

**OwnCord 2.9** (the tenth public beta) is mostly about speed. The app starts sooner, scrolling through chat and long member lists is smoother, a screen share leaves your graphics card more room while you game, and Enhanced Noise Suppression gets the Silero VAD speech-detection model. Calls get a smarter layout: tiles take the shape of their picture, people without video move to a strip, and you can pin and resize tiles. On top of that come many voice fixes for switching channels and reconnecting, and fixes for threads, unread hints and multi-device sync.

It is still a **beta and a hobby project**: don't use it for anything sensitive. Update the server and the desktop app together. **This release changes the database.** The server upgrades it on first start and keeps a safety copy first; you cannot go back to 2.8 without restoring that copy. **If you run your own LiveKit server**, list only OwnCord's key under `keys:` in `livekit.yaml` before you update; with more than one key there, voice reconnects are refused after about 5 minutes.

### Highlights

- **Faster and smoother**: a quicker start, channels that open sooner, smoother scrolling in chat, a member list that keeps up on big servers, and lighter emoji and GIF pickers.
- **Better noise suppression**: Enhanced Noise Suppression now uses the Silero VAD speech-detection model (v5) that keeps keyboard clicks and background noise out while you're not talking.
- **Lighter screen shares**: a Medium or High share sends one stream instead of two, and a stream you muted is no longer sent to you at all.
- **Smart call layout**: tiles in the shape of their picture, a participant strip for people without video, and Small, Medium, Large and Pin on every tile.
- **Steadier voice**: switching channels, rejoining and reconnecting no longer leave you in the wrong channel or with no call.
- **Admin video cap**: limit how much video one member may send, live, with a hint of how many viewers your upload can carry.

### Faster

- The app starts faster: the code for a signed-in session loads in the background while the sign-in screen shows, and more parts of the app load only when you first need them.
- Scrolling through chat does less work per frame: the message hover bar is built only for the message under your mouse, and page-wide style rules that slowed every new message are gone.
- A channel you haven't opened yet opens sooner: the app starts loading it when you press the mouse button, instead of when you let go.
- Fast scrolling through a long member list no longer downloads every profile picture it passes; pictures load once the list slows down.
- The emoji picker builds only the categories you can see.
- The sign-in screen's logo glow no longer makes the whole page redraw every frame.
- Moderators: the banned-members list asks the server for banned members only, instead of loading everyone.
- The server sends live updates to many people with less work.
- Voice: muting a stream's sound (or deafening) now stops the server sending it to you, instead of only silencing it on your side. That saves about 140 kbps per muted stream; unmuting brings the sound back.
- Voice: a Medium or High screen share now sends one stream instead of two, which leaves your graphics card more room while gaming. A viewer on a slow connection may see stutters instead of a softer 720p picture; turn on Settings > Voice & Video > **Send a backup copy for slow connections** to send the 720p copy again.
- Emoji and GIF pickers load the previews you can see first, fetch the next GIF page earlier, and scroll the emoji list more smoothly.

### Added

**Calls**

- Video tiles take the shape of their picture, so a 21:9 or 32:9 screen share fills an ultrawide window instead of sitting in a 16:9 box with black bars, and the other tiles use the space left beside or below it.
- People without a camera or screen share sit in a compact strip (along the bottom, or down the side on a window wider than 21:9) while someone has video on. With nobody on video they stay in the main area as before.
- Each video tile has **Small**, **Medium** and **Large** buttons and **Pin**, on hover and in its right-click menu. A pinned tile is drawn large and stays put when people join or leave. Sizes and pins last for the current call.
- Focusing a tile now pins it and draws the other video tiles small in the same grid. **Back to grid** puts every tile back; **Show participant strip** hides or shows the strip.
- Zooming a screen share (Ctrl+scroll) shows a small overview you can drag to move around, with the zoom level and a Reset button.
- Enhanced Noise Suppression uses the Silero VAD speech-detection model (v5.1.2) to decide when you are talking: background noise and clicks stay out while you're quiet. The new **Voice Buffer** slider tunes the microphone delay during a call.

**Windows**

- Settings > Voice & Video > **Graphics card for video** picks which graphics card OwnCord uses for video, applied after a restart. Auto (the default) leaves the choice to Windows. If OwnCord cannot start on the chosen card, the next start goes back to Auto.

**Android**

- Data saver in Text & Images: defer images, GIFs and preview images until tapped on mobile data, or on every network.

**Server admin**

- Settings > Voice has **Max video upload per person** (default No limit), the most one member may send for camera and screen share together. Apps follow a change live, with no rejoin.
- Settings > Voice has **Server upload speed (Mbit/s)**. The page then shows, under the video cap, about how many people can watch one stream at the same time.
- After the built-in LiveKit crashed 10 times in a row, voice used to stay off until the server restarted. OwnCord now tries again every 10 minutes, and System health has a **Restart voice server** button.
- An opt-in `voice.restrict_data_publishing` setting issues voice grants without the right to send data packets through the media server. Voice, video and screen share work the same. Off by default.
- On Linux, a crash report after an unexpected exit includes the app's last error output.

### Changed

- The server now makes each voice connection to the voice server itself, for a member who is in the channel at that moment and with the rights they hold then. Nothing changes for members. With your own LiveKit server, list only OwnCord's key under `keys:`.
- The app checks each server reply before using it. A reply it cannot read (from a much older or newer server, or a proxy answering in its place) shows "The server sent a reply this version of OwnCord cannot read" instead of half-loading.
- The microphone gate starts closed and keeps its state when you change the sensitivity.
- The admin Server configuration page has plain titles, a fixed order (Server, TLS, Uploads, Voice, Backup, Logging, Integrations, Advanced), and a jump bar and filter box that stay at the top. Settings and Dashboard link there instead of telling you to edit config.yaml.
- The admin Live log no longer fills with the panel's own request lines, and a viewer that falls behind sees how many lines were skipped.
- Settings rows on Appearance and Notifications look the same everywhere: name and description on the left, the control on the right; choices turn into a dropdown on a narrow screen.
- In-app dialogs (invite link, rename prompts, new DM picker, nickname, new thread) use the same Save and Cancel buttons as Create Channel.
- A file attached to a draft is kept for a day instead of an hour, so a message written across a laptop sleep still sends its files. Unsent uploads count against storage quota until then.
- Desktop: an upload that keeps moving is no longer cut by the app after 10 minutes, and an upload ended by the server's time limit says it took too long for this connection.
- Desktop: the update button installs only the version the banner showed.
- Desktop: the app's daily log file stops at about 20 MB, and the support bundle keeps the newest 4 MB of each log.
- In Open and Approval registration, a refused attempt (username taken, server busy, queue full) no longer uses up one of the address's 5 registrations per day.
- A voice-channel password attempt refused because the whole server is busy no longer counts against the member's own attempts.
- Privacy & Safety shows a failed load the same way in every section, with Retry beside it.
- Small polish across pickers, prompts, the chat header and phone sheets.

### Fixed

**Voice**

- Clicking between voice channels quickly, switching while connecting, or switching right after muting or toggling the camera could leave you listed in a channel your app did not show, or with no call. The switch now completes, and the app tells the server to end any call it left behind.
- Clicking a password-protected or full voice channel while in a call ended your call. You now stay in it until the switch goes through.
- Leaving a voice channel and rejoining it right away could leave you with no call.
- A join whose answer was lost stayed on "Connecting…" until you pressed Disconnect. It now ends after 15 seconds with a message.
- A reconnect could get stuck on "Reconnecting voice…" or show you connected with no audio. It now carries on or ends with "Voice connection lost" so you can rejoin.
- Taking your call over on a second device in the same channel could end the call on both; a full channel no longer refuses your own take-over.
- A server mute given while a member was being moved or switching channel, or a failed join while muted, could be lost. The mute now follows the member.
- A webcam using H.264 could quietly fall back to the slow software encoder. Webcams now switch to VP8 when that happens.
- Linux: voice controls no longer wait while switching audio devices, muting, or stopping a camera or share.
- Desktop: signing out, switching servers or accepting a changed server certificate closes the voice tunnel right away.

**Messages, threads and sync**

- A thread that lost its newest replies now recovers: Jump to present reloads them, and new replies from others appear again. A failed reply can still be retried after you reopen the thread.
- A thread renamed, locked, archived or deleted while you were elsewhere now shows its current state when you return.
- A message edited, deleted or pinned just as you opened a channel no longer shows its old state.
- Reading old messages while a thread was open no longer throws you to the newest messages after a server restart.
- An app that reconnected at the moment a channel was renamed or someone joined or left voice could miss that change. It now receives it.
- After one of your devices disconnected while switching channels quickly, your other devices could stop showing activity for one channel.
- A status chosen on one device is adopted by your other devices, blocking reaches them after a reconnect, and a DM call answered on one device stops ringing on the others.
- Deleting a message that mentioned you no longer makes the mention badge one too low.
- In slow mode, a message that failed to send no longer starts your wait.
- After you blocked, unblocked and then wrote to someone, their reply arrives in the conversation instead of as a message request.
- A forum set to "Require a tag" with no tags could not be posted in.
- After a database restore, forwarding and polls work again right away.
- After saving your profile, the fields show what the server stored, and Settings no longer asks to discard saved changes.
- Desktop and Android: switching to another saved server for the first time since start showed "Auto-login failed". It now signs in with the saved login.
- Desktop and Android: saved logins, notifications, file saving and updates no longer hold up the app when the system is slow to answer.

**Server**

- Two admins editing the same channel at once no longer undo each other's changes.
- After turning message retention off or making it longer, an unpinned old message could be deleted on the next server start. The server now remembers which clean-up each channel finished.
- Going back to the pre-restore safety copy no longer leaves messages with missing files.
- Backups and updates failed when the server's folder path held characters such as an accented letter, brackets, `+`, `@` or an apostrophe. Those paths now work.
- An allowed web origin saved with a trailing slash never matched. The slash is now dropped.
- A group DM icon could never be deleted after its uploader left the group.
- Android: the app stops its file-saving and sharing work cleanly when Android recreates the app screen.

### Under the hood

- Database change 091: the server records which retention clean-up each channel finished.
- Large client and server files split under 500 lines, thinner Go comments, and plain complexity limits.
- An opt-in media cost measurement, secret scanning on every pull request, and steadier nightly tests.
- Dependency updates: Go modules (including the SQLite driver), the Go Docker image, the Rust `log` crate, and the client's test and build tools (vitest, Playwright, vite).

## v2.8.0

**OwnCord 2.8** (the ninth public beta) makes the Android app feel at home on a phone: share photos and files to OwnCord from other apps, notifications while the app is open, a People page with Active now, swipes in the image viewer, and calls that keep running in the background with the camera pausing cleanly. Admins get a **System health** page and a **LiveKit card** on the Dashboard, and the support bundle now removes private details before you share it. Calls no longer freeze when the call key changes.

It is still a **beta and a hobby project**: don't use it for anything sensitive. Update the server and the desktop app together, and **update the app on every device you use** (the call-key fix needs everyone in a call on 2.8). **This release changes the database.** The server upgrades it on first start and keeps a safety copy first; you cannot go back to 2.7 without restoring that copy. **Check `server.trusted_proxies`** before you update: an entry that covers every address (such as `0.0.0.0/0`) now stops the server from starting.

### Highlights

- **Share to OwnCord** on Android: send photos, videos, files or a link from any app to a channel or DM.
- **Phone notifications** for DMs and mentions while the app is open, and calls that keep running in the background.
- **People page**: Home with no conversation open shows who is online and who is playing or in voice.
- **The "+" menu** in the message box: Upload, Poll and Sticker on a computer; Take photo, Gallery, Files and Poll on a phone.
- **Smooth calls**: cameras and screen shares no longer freeze every five minutes, and a VP8 share on a slow link stays smooth.
- **Your camera the right way round**: your own preview shows you as others see you, with a switch to mirror it.
- **Admin System health page and LiveKit card**: connections, database, voice, the server process and LiveKit on one screen.
- **Safer support bundles**: tokens, passwords, links, emails, IP addresses and your home folder are removed before saving.

### Added

**Android**

- OwnCord is in the share menu of other apps. Share photos, videos, files or a link to it, pick a channel or DM in the "Send to" sheet, and they wait in that chat's message box for you to press Send.
- A DM or mention raises an Android notification while the app is open on another channel, as on the desktop. A tap opens the message; reading the channel, here or on another device, removes it.
- Save and Share for images and files: saves go to Pictures/OwnCord or Downloads with a note saying where, and Share opens the phone's share sheet (image viewer, image and message menus, theme export, support bundle).
- Your camera pauses while the app is in the background, so others see your avatar instead of a frozen picture, and turns back on when you return.
- A call shows an "In a call" notification and keeps your mic, sound and camera running in the background until you leave.
- A Bluetooth headset's mic joins the call (Android asks once), and Voice & Video shows "Microphone: Automatic" instead of a device list that did not apply on a phone.

**Phones and touch screens**

- Home with no conversation open shows a **People** page: Online and All tabs, a search, a Message button per person and an **Active now** column of people playing a game or in a server voice channel. A "People" entry at the top of the DM list reopens it; the phone drawer has it too.
- The image viewer: swipe left or right for the next or previous image, swipe up or down to close. Zoomed in, one finger still moves the picture.
- The message box on a phone is "+", the text, the smiley and Send. The smiley opens emoji, GIFs and stickers; "+" opens Take photo, Gallery, Files and Poll, so you can take a photo and send it straight away. DMs say "Message `@name`".
- On a phone, a long-press on a message with one web link offers Copy Link and Open Link, wherever you pressed.
- On a phone, your own profile card, the poll composer and the quick switcher open as sheets that fit the screen. The thread panel and the forum view fit the screen too, with their extra actions in a bottom sheet.

**Desktop UI**

- The "+" in the message box opens a menu of tiles: Upload, Poll and Sticker. The Poll and Sticker buttons left the chat bar for it; GIF, emoji and the voice message mic stay.
- While you are in a DM call, that person's avatar stays in the server rail under Home with a green call badge, so you can get back to the call in one click from any server.
- The DM profile panel also shows the person's `@username` (under a nickname) and custom status, and has a Report button.
- Animated stickers pause like GIFs: they follow "Animate GIFs", stop after 10 seconds or when they scroll away, and play again on hover, a tap or their play button.
- A new "Mirror my camera preview" switch in Voice & Video (off by default) mirrors your own camera preview.

**Accounts**

- **Settings → Account → Signed-in devices** also lists your API tokens (label, created, last used) with a Revoke button each. Changing your password offers "Also revoke my API tokens", ticked by default when you have any.

**Diagnostics and support**

- The support bundle (Settings → Diagnostics & logs) removes tokens, passwords, keys, cookies, recovery codes, links (cut to the server name), email and IP addresses and your home folder name from every file before saving, and lists what it removed. It also says how the app's last run ended, lists every file with its size and checksum, and stays under 4 MB. Still read it before you share it: words typed in plain text cannot be recognised.
- On Windows, the app's log says why the last run ended: a crash names the error and file, a run Windows closed as not responding or that was ended in Task Manager shows up on the next start, and a crash of WebView2's page, graphics or camera process is logged.
- On Linux, after the app closes unexpectedly, the next start adds what the system recorded about it (from `coredumpctl` and the kernel) to the app's log, and notes whether the camera or a screen share was running.
- On Android 11 and newer, the next start logs how the previous run ended (crash, killed for memory, not responding, stopped), and the log notes app crashes and moving to the background and back. No message text, links or names are written.
- Nothing is sent anywhere: all of this stays in the log until you save a support bundle.

**Server admin panel**

- A new **System health** page (Operations, for anyone with View Diagnostics) shows connections, message-delivery timings, the database (file and log size, schema, reader and writer waits), voice and the server process on one page, refreshed every 5 seconds. Each card lists the Dashboard warnings that belong to it, and **Copy for support** copies the same figures a support bundle carries.
- The Dashboard has a **LiveKit card**: whether LiveKit is reachable, its CPU and memory with one-hour lines, and rooms, participants, tracks and traffic. It finds LiveKit by itself, covers the LiveKit OwnCord runs for you ("Built-in LiveKit"), and says "Not reachable since" when it stops answering. With your own LiveKit, add `prometheus: port: 6789` to `livekit.yaml`; `voice.livekit_metrics_url` is only needed when that page lives elsewhere.

### Changed

- **`server.trusted_proxies`**: the server no longer starts when an entry covers every address (such as `0.0.0.0/0` or `::/0`); the error names the entry. List only your reverse proxy's own address. The admin panel refuses the same values.
- Account-security actions need a normal sign-in: an API token can no longer change the password, turn two-factor on or off, issue recovery codes or a recovery kit, list or sign out sessions, delete the account or publish a device key (it gets `403 LOGIN_SESSION_REQUIRED`). Bots and scripts that read, post or edit the profile keep working.
- Your own camera (call tiles, pop-out and the settings preview) shows you exactly as others see you; before, it was always mirrored. The new switch brings the mirror back.
- The channel topic in the header is plain text again: no popup, and a long topic shows in full when you hover over it.
- Toasts sit just above the message box at a readable width, and move out of the way of the settings window, dialogs and phone sheets.
- On a phone, switching channels or opening a thread no longer pops up the keyboard; tap the text box when you want to type. The phone drawer reaches DMs through Home in the rail only.
- Renaming, deleting or reordering a role that many members hold sends one update per 64 members instead of one per member, so a big server no longer floods everyone's connection. An app older than 2.8 shows the old role name on those members until it reconnects.
- On a big server, marking a channel read and live mention badges no longer wait on other channels, and a message that mentions a few people only checks those people.
- With your own LiveKit server, joining voice no longer waits on a fresh LiveKit check every time; one check is shared for 5 seconds.

### Fixed

**Voice and video**

- Cameras and screen shares could freeze for a few seconds every five minutes (each time the call key changed) and when someone left. A new key now reaches everyone before anyone sends with it. Needs the server and everyone in the call on 2.8.
- Someone joining just as the call key was handed out could make the call change keys twice. The server now passes on a key only from whoever holds the key role at that moment.
- A VP8 screen share on a slow uplink dropped to about one frame per second. It now gets smaller and stays smooth, and grows back to full size once the connection recovers.
- Windows: sharing a screen wider than 3840 pixels at Source and 60 fps fell back to the software encoder and then VP8. It now goes out slightly smaller and stays on the graphics card's H.264 encoder.
- Leaving voice while the connection was dropping could leave you listed in the channel for up to two minutes. The leave is sent as soon as the app reconnects, and the server ends a resumed call that never reached the voice server after about 30 seconds.
- A moderator moving someone whose connection had just dropped ended their call and lost any server mute. They now land in the new channel when they reconnect, still muted.
- When the voice server closed a call with a reason, the app could keep trying to reconnect. The reason now reaches the app, and a voice server that never answers no longer holds the attempt open.
- Voice Activity with the slider set by hand let typing, a fan or breathing through. The slider now also asks the noise filter whether it hears a voice.
- On Linux, someone else's camera could stay black for the whole call when it started as you turned your own camera on or off.
- Turning your camera on and off again no longer leaves your tile showing your initial instead of your profile picture.
- On a phone, a DM call took half the screen. It now fills the screen like a server call; Back or Collapse turns it into a call bar with Mute and Leave.

**Messages and files**

- The first letters typed right after clicking Search or pressing Ctrl+K landed in the message box. They now go into the search or the quick switcher.
- Custom emoji in messages loaded before the emoji set showed as `:shortcode:` text until you reopened the channel. They now redraw once the set arrives.
- An upload that stalled for 30 seconds was cut with no answer. The server now answers `408 TRANSFER_TIMED_OUT`, and its time limit grows with the upload limit (about 27 minutes at 100 MB). Avatar, banner and group-icon uploads no longer fail on a slow link.
- A forwarded file could, rarely, be removed by the storage cleanup just before the forward was saved.
- On Linux, dragging files from the file manager or pasting copied files attached nothing. Both now work, as on Windows.

**Desktop UI**

- Role colours show again on names. A colour that is hard to read on the theme keeps its colour and only gets lighter or darker until it reads well.
- Clicking a channel right after a message arrived sometimes opened the channel below it. The Mark Server as Read icon that pushed the list down is gone; Mark as Read stays in the server name menu and on Shift+Esc.
- After deleting a channel or closing a DM, the app could land in the last category. It now lands on the first channel the sidebar shows, and closing a DM opens the conversation with the newest message.
- Deleting a custom theme did nothing because its confirm opened behind the settings window. It now opens on top.

**Phones and touch screens**

- Tapping a link in the Android app did nothing. Links now open in the phone's browser.
- Opening a DM on a phone squeezed the chat beside the desktop profile panel. The chat gets the whole screen; the profile opens as a sheet and a group's members as a list that Back closes.
- On a phone, Back now closes search, pinned messages and the thread list before it opens the drawer.
- Android: a cold start signed you out unless "Remember password" was ticked, and signing in to a second server signed you out of the first. One "Stay signed in" box, ticked by default, keeps each server's sign-in.
- Android: the app icon's logo ran off the edges of the home-screen icon; Android 13+ themed icons now show a single-colour logo.

### Under the hood

- Database change 090: three indexes for attachment lookups. The first start after the update builds them, which takes a little longer on a large database. The storage cleanup and the admin Storage page's leftover scan are about 60 times faster at 100,000 files.
- `GET /api/v1/server-info` reports `upload.transfer_lifetime_seconds`.
- Two-factor secrets are always stored encrypted; the first start encrypts any older ones. Recovery codes are drawn evenly from their alphabet; existing codes keep working.
- The Android app's own data is left out of cloud backup and device transfer.
- Faster server paths: reconnect replay, a channel's read audience worked out once per change, mark-read in two index reads, and the thread list back on the reader pool.
- The server's big service stores and the WebSocket hub are split into smaller parts, and the LiveKit process supervisor and hub statistics moved into their own packages. The owner guides, security, capacity and contributing pages were rewritten as short, plain pages.
- More shared test setup, nightly test shards sized from measured cost, and Rust files capped at 1,500 lines.

## v2.7.0

**OwnCord 2.7** (the eighth public beta) is the first release with an **Android app**: download the APK from the release page and it updates itself after that. On phones, OwnCord now works like a phone app, with a server drawer, a call bar, a full-screen call view, Push to Talk and a phone-shaped status dot. Admins get a Storage page, per-member upload limits, a health row and saved server logs, and the voice gate now works in decibels like Discord's.

It is still a **beta and a hobby project**: don't use it for anything sensitive. Update the server and the desktop app together, and **update the app on every device you use**. **This release changes the database.** The server upgrades it on first start and keeps a safety copy first; you cannot go back to 2.6 without restoring that copy.

### Highlights

- **Android app**: install `OwnCord_<version>_arm64.apk` from the release page once; after that it shows "Update available" and updates itself.
- **Phone layout**: bottom sheets for message actions and pickers, a drawer with your servers, swipes and Back, a call bar, a full-screen call view with a ring screen, and Push to Talk with a Hold to talk button.
- **On the phone app**: members using the Android app show a phone-shaped status dot.
- **My uploads**: see how much of your upload quota you use and remove files to free space.
- **Admin Storage page**: see what fills the disk, clean up big or unused files, and give one member their own upload limit.
- **Admin health and logs**: CPU, RAM, disk and uptime on the Dashboard, a Slow requests card, and server logs kept for 7 days with search.
- **Voice gate in decibels**: the sensitivity slider works like Discord's, and automatic mode only opens the mic for a voice.
- **Linux cameras**: no more crash when switching cameras, and laptop cameras no longer loop a few frames.

### Added

**Android**

- Members using the Android app now show a phone-shaped status dot (in the same green, yellow or red) in the member list, DM lists, profiles and your own user bar, with "Online on the phone app" on hover. A member on the phone while their computer is idle also shows it; offline and invisible members never do.
- The Android app is on the release page: download `OwnCord_<version>_arm64.apk` and install it (Android asks once to allow installs from your browser). After that the app updates itself: it shows "Update available", downloads the new version and opens Android's installer, where you tap Install. Your sign-in and settings stay.

**Phones and touch screens**

- Message actions, the emoji/GIF/sticker picker and member profiles open as bottom sheets on phones: big reaction buttons, full-width picker, large Message and Call buttons. Swipe down, tap outside or press Back to close. The header search box is a search icon.
- On phones, a call bar under the header shows the call you are in with mute and leave, and tapping a voice channel asks before joining. The call view's chat now starts closed on a phone.
- On phones, the channel drawer has your server list on its left (Direct Messages, your servers, Add a server) and a "Find or start a conversation" search under the server name. Swipe right on the chat for the channels, left for the member list, and a message left to reply; swipe the drawer or member list away to close it. In the Android app, Back closes sheets and dialogs, then the drawer or member list, then opens the channel list, and one more Back leaves the app.
- Phone polish: message times show just the clock (the full date stays in the tooltip), reactions and menu rows are 44 px to tap, the channel menu (long-press), the server menu and the status picker open as bottom sheets (Mute Channel and Notification Settings open a second page), a failed send's "delivery not confirmed" line wraps, the call bar hides while you are in your own DM call, the phone layout now holds when the phone is turned sideways, and the Android app gives a short buzz when a long-press opens a sheet.
- Phone call screen: the call view's controls are 44 px with Chat beside Leave, tapping a stream or camera focuses it and tapping it again gives the focus back, a focused tile's full screen button turns the phone to landscape where it can and Back leaves full screen, and a DM call rings on the whole screen with big Accept and Decline buttons (Back hides it down to the banner, and the ring goes on).
- Push to Talk in the Android app, as on Discord's phone app: pick it in Settings > Voice & Video > Input Mode, then hold the Hold to talk button in the call view, the call bar or a DM call to speak. Letting go, or the app going to the background, mutes the mic again.

**Desktop UI**

- Picking another server in the server rail or the switch list asks "Switch to (server name)?" first, so a stray click no longer drops you out of a call. Tick "Don't ask again" to skip it; turn it back on in Settings > Advanced > Ask before switching servers.
- Settings > My uploads: a usage bar for your upload quota, every file you uploaded across channels and DMs (newest or largest first, searchable), and Remove to free space. Files in use as your avatar, banner or a group icon are shown but kept. The channel Files tab shows how much you have used, with a link there.

**Server admin panel**

- New Storage page (Manage Server): one bar shows what fills the disk (uploads, database, backups, free space), and every uploaded file is listed, largest or newest first, filterable by type, channel, member and age. Tick up to 100 files and delete them; each delete goes in the audit log. It also finds leftover files no message uses and cleans them up.
- Members page: a Storage column shows how much each member has uploaded, and the row menu's Upload limit gives one member their own limit or none, instead of the server-wide one. **This changes the database** (one new column).
- The admin panel's Dashboard opens with a health row: CPU (OwnCord's share and the whole machine's), RAM, free disk space and uptime, each with a one-hour line, refreshed every 5 seconds. Inside Docker with a memory limit, RAM is measured against the container's limit. Tiles turn yellow or red when CPU stays high, memory is nearly full or the disk runs low. Shown to admins with View Diagnostics.
- A Slow requests card under the health row lists the ten slowest kinds of request in the last hour: the route, how many calls, the typical and the worst time. Routes show by pattern (`/api/v1/channels/{id}/messages`), never with ids. Live connections such as voice, the log viewer and file downloads are left out. Shown to admins with View Diagnostics.
- Server logs: Download saves the lines the filters show as a .log file, each level button shows how many lines it holds, and when you scroll up to read, new lines no longer pull the view away; a button shows how many arrived and jumps back to the newest.
- Server logs survive a restart: the server keeps the last 7 days (at most 200 MB) on disk under `data/logs`, and the Logs page's new History tab searches them by time range, level and text, a page at a time. Change or turn off with `logging.history_days` and `logging.history_max_mb`.

### Changed

**Voice**

- The Input Sensitivity slider is now in decibels, like Discord's: each step is the same loudness change anywhere on the slider, and the value beside the meter reads "-40 dB" instead of a percentage. A saved sensitivity is moved onto the new scale once and keeps the gate level it had.
- Voice Activity opens the mic at the slider's level and closes it only 6 dB lower, after half a second of quiet, so a voice near the line no longer flickers and the quieter stretches of a word are not cut.
- Automatic input sensitivity now learns how loud your voice is and sets the gate between the room's noise and your voice, instead of a fixed step above the noise. With Noise Suppression on, breaths, chairs and keyboards no longer open the mic once you have spoken; in a loud room the gate stays low enough for soft words. A louder room is followed within 3 s.
- Automatic input sensitivity also asks the noise suppressor whether what it hears is a voice, like Discord's Krisp gate: typing, a cough or a fan that clears the level no longer opens the mic, and quiet speech at the line still does. This works in the desktop app on Windows and Linux and in the browser client; Enhanced Noise Suppression does not have to be on.
- The video codec for camera and screen share now defaults to Auto: H.264 when your graphics card can encode it, otherwise VP8. In the Windows app on an NVIDIA or AMD graphics card, Auto now uses the graphics card's H.264 encoder (before, it always ended up on VP8). If you picked a codec yourself in Settings > Voice & Audio, that choice is kept.

**Phones and touch screens**

- The Android app hides desktop-only settings and buttons (pop-out, Keybinds, tray, taskbar and screen share options), and Enter adds a new line in the message box there; the send button sends.

### Fixed

**Voice**

- On Linux, the app could crash when you switched or restarted the camera, and a built-in laptop camera could show the same few frames over and over. Cameras are now opened directly instead of through PipeWire where they can be (PipeWire is still used for cameras that need it, with each frame copied out as it arrives).
- On Linux, one failed connection on the local video preview socket stopped every camera, screen and remote video preview until the call was rejoined — the socket now keeps accepting connections.

**Admin panel**

- "Back up now" and "Restore" showed an error after 30 seconds on a big database even though the work finished (and a retried backup made a second copy) — both now run to completion.
- A database error while deciding an appeal told the moderator it was "already decided or withdrawn" — it now reports a server error.
- Server logs opened slowly once many lines were collected. A full log now opens in a fraction of a second, and the page keeps the last 10,000 lines instead of 2,000.

**Forums & threads**

- The thread list of a big forum or channel got slower the more threads it had, even for the first page. Each page now only counts messages for the threads it shows.

**Login & connection**

- Very large `event_persistence` numbers in `config.yaml` or the environment could stop the server from starting — they are now brought into range with a warning, like the same settings in the admin panel.
- The server address was case-sensitive, so `Chat.Example.com` missed the saved `chat.example.com` server and its saved sign-in — the address is now lowercased, and a saved server typed in another case is matched.
- Phone keyboards capitalised and auto-corrected the server address — the address boxes now turn that off.
- Pasting a server link such as `https://chat.example.com/` failed with "Invalid host format" — the link's host is used.
- A mistyped server address was sent anyway and came back as a bare "Invalid host format" — the form now says what a server address looks like before it sends anything.
- The example in the empty server address box looked like a filled-in address — it now reads "e.g. chat.example.com:8443".
- On phones the keyboard popped up over the saved servers as soon as the login page opened — the page no longer focuses the address box on a touch screen.
- Password managers offered the saved password when creating an account — Register now asks for a new one, and phone keyboards no longer capitalise the username or invite code.

**Messages & files**

- A message near the 4,000-character limit with picked `@mentions` was counted before the mentions grew into their longer form, so the box was cleared and the send then failed. The limit, the counter and the edit box now count what is actually sent, and the draft stays when it is too long.
- Stickers added after you opened the app showed as deleted; they now load.
- The Media panel retried a failed page again and again; it now waits until you press Retry.

**Desktop UI**

- Turning Role Colors on or off in Settings > Accessibility now recolours the usernames already in the chat, without reopening the channel.
- The Media panel and the Pinned messages panel stayed open when you clicked outside them — a click anywhere else now closes them.
- The selected ring around the top server in the server rail was cut off; it now shows in full.

**Phones and touch screens**

- Tapping a message popped up its reaction bar — a tap now does nothing, and a long-press opens the message menu with the quick reactions, like Discord.

### Under the hood

- Database changes 088 and 089 (per-member upload limit, a faster index for unread counts).
- Sign-in checks on incoming server messages in the desktop app no longer read every message in full — they skip messages that cannot be the sign-in reply.
- Faster server paths: unread counts read a live-message index, message history pages reuse prepared statements, and a forum's thread list counts messages only for the page it shows. A nightly check flags query plans that get slower.
- The client's biggest files are split so none is over 1,200 lines, and test files are capped at 1,500 lines. Shared UI pieces, Settings and the DM call panel moved into `features/`, so each feature owns its screens. Repeated test setups are shared builders, and a check stops test duplication from growing.
- The client unit tests run in a faster pool, slow server tests run in parallel, a nightly test checks memory through an hour-long call, and the desktop installer has a size budget.
- The Android APK is built and signed in CI and attached to every release.

## v2.6.0

**OwnCord 2.6** (the seventh public beta) adds a Discord-style server rail, a Media panel for every text channel, Discord channel import, passwords on voice channels and your own CSS themes. Screen shares now stay smooth when the connection drops, and the web client catches up with the desktop app.

It is still a **beta and a hobby project**: don't use it for anything sensitive. Update the server and the desktop app together, and **update the app on every device you use**. **This release changes the database.** The server upgrades it on first start and keeps a safety copy first; you cannot go back to 2.5 without restoring that copy.

### Highlights

- **Server rail**: your saved servers sit in a column on the left, like Discord, with Home for your DMs. Drag servers into folders, rename and colour them.
- **Media panel**: text channels have a Media panel: browse a channel's photos, videos and files by month, search by name, filter by who posted, and jump to the message.
- **Import from Discord**: admins can turn a DiscordChatExporter export into a new channel, with the original times, edits, replies, pins and author names.
- **Voice channel passwords**: lock a voice channel; members enter the password once.
- **Custom themes**: write, import or share your own CSS theme in Settings > Appearance.
- **Smoother screen shares**: when the connection can't keep up, a share keeps its motion and gets a bit softer instead of turning into a slideshow.
- **Web client**: GIFs, link previews and outside images now show, invites and the admin panel open properly, and About shows the version.

### Added

**Desktop UI**

- Server rail: a column left of the sidebar with Home (your DMs), your saved servers as coloured initials, and folders (drag a server onto another, then rename, colour, collapse or ungroup). Add a server or join with an invite link at the bottom. Not shown in the web client or on narrow windows.
- Custom themes: Settings > Appearance > Custom Themes keeps a list of your own CSS themes, painted on top of the built-in theme. Write one, import or export a `.css` file, copy it to share. A theme cannot load anything from outside (`url()`, `@import`, fonts are refused), and Ctrl+Shift+Backspace turns a custom theme off.
- Settings > Text & Images > Chat Bar Buttons: hide the emoji, sticker, GIF, poll or voice-message button in the message box. All on by default; keyboard shortcuts keep working.

**Messages & files**

- Media panel: a Media button in a text or announcement channel's header opens a side panel (full screen on phones) with two tabs: Media, a grid of photos and videos, and Files, a list of documents, audio and voice messages. Items are grouped by month, and you can jump to a month, search by file name, filter by who posted and sort newest or oldest first. Clicking an item jumps to its message. Spoiler images stay covered until you click.
- A message over the 4000-character limit now offers "Send as message.txt", which turns the draft into a text file attachment. If the upload fails, the draft comes back.
- The server can now show you your own upload quota and every file you sent, and remove one of your files to free space (new login-only routes under `/api/v1/users/me/storage` and `/api/v1/users/me/uploads`). Removing the last file of a message with no text deletes the message. The desktop page for this comes in a later release.

**Voice**

- A voice channel can have a password. Members enter it once the first time they join, and are asked again only if an admin changes it. Administrators and people who manage channels join without it. Password channels show a lock in the sidebar, and a wrong password or too many tries says so. Admins who manage channels set, change or remove it in Edit Channel; it is never shown back. The desktop app asks for the password; other apps get the prompt in a later release.

**Accounts & admin**

- Import a Discord channel's history: admin panel > Channels > Import from Discord takes a DiscordChatExporter JSON export (a `.json`, or a `.zip` with its media) and builds a new text channel from it, with a progress bar and a Cancel button. The channel appears for everyone at once with every message already read, so nobody is pinged. Messages keep their Discord time, edits, replies and pins, and show the Discord name with an Imported tag. Mentions are plain text and notify nobody. Reactions, embeds, stickers, polls, threads and system messages are skipped and counted in the result. The largest file is `upload.import_max_mb` (500 MB by default); the panel warns when message retention would delete old imported messages.

**Phones**

- Phone screens: sign-in folds the saved servers list, Settings opens as a list with full-screen sections and a back arrow, a Flip camera button in calls, and the Share screen button is hidden where the device can't share its screen. Pinch to zoom in the image viewer, and the Android app no longer zooms the whole page.

**Docs**

- A moderation guide for admins and an accessibility page.

### Changed

**Voice**

- Screen shares keep smooth motion when bandwidth drops, on Windows and in the Linux app: the picture gets softer or smaller instead of the frame rate falling to 5-10 fps. The old behaviour (sharp text, keep resolution) stays available as a test mode.
- Only the Move Members permission lets a role move people between voice channels. Before, Mute Members could also move lower-ranked members, and Administrator counted as Move Members.

**Voice (Linux)**

- Linux voice and video move to LiveKit's Rust SDK 0.10.0 and its newer WebRTC build: a full reconnect brings your published microphone, camera and share back, hardware video encoding no longer leaks memory per frame, and a crash path in sending audio is closed. Stereo screen-share audio keeps working.

**Desktop UI**

- Yes/no confirm dialogs (delete, leave, block, end poll, log out, invite join and others) now all behave the same: Cancel has focus when they open, and a double click or a held Enter can never run the action twice.
- The emoji picker's categories (Recent, Smileys, People...) were squashed under a sideways scrollbar in the GIFs/Stickers/Emoji popup. They now sit in an icon column on the left, like Discord, and the current one lights up as you scroll.

**Server (operators)**

- With "Host a browser client" (`server.browser_client_enabled`) on, the server now fetches the link previews, GIFs and outside images web users open (new login-only routes `/api/v1/external/preview` and `/api/v1/external/image`). Those sites see the server's address instead of the viewer's. Off by default, like the browser client; desktop users are unchanged.
- Every error the server answers is now in the standard JSON shape (`{"error": "...", "message": "..."}`); the plugin admin API, the client update check, the admin log stream, plugin asset files, the LiveKit webhook and the WebSocket "server full" refusal used plain text. The "server full" refusal is `503 SERVER_BUSY`. A plugin upload over 16 MiB now answers `413 PAYLOAD_TOO_LARGE` even when the size cap trips mid-upload.
- The bundled LiveKit voice server moves from 1.13.10 to 1.13.11 (a patch release, no configuration change). Its new options for retransmit caps and upstream FlexFEC stay off unless you turn them on in your own `livekit.yaml`.

### Fixed

**Login & connection**

- Accepting a new server's certificate left an error on the login screen, and you had to press Connect again; the sign-in now carries on by itself once you accept.

**Voice**

- Joining a full voice channel from another device while your call was parked (waiting to reconnect) ended the parked call and then refused the join; the parked call now stays.

**Linux**

- Voice messages record from the microphone you picked; the screen-share test mode is hidden on Linux; sharing one window sends only that app's sound; the AppImage plays H.264/AAC video and finds PipeWire cameras.

**Messages & files**

- A HEIC or TIFF photo waiting to send showed a broken-image icon in the composer; it now shows the file chip with its name, as does any picture the app cannot draw.
- A picture waiting to send lost its preview after switching channels and back; it now keeps it.
- A picture in chat whose file is damaged or unreadable showed a broken-image icon; it now shows the download card.
- Hovering a reaction squeezed the names into a narrow box and split them mid-word ("LordJ / ebus"); the box now fits the names on one line and wraps only between words.

**Web client**

- Clicking Join on another server's invite signed you out and failed; it now opens that server's page in a new tab and keeps you signed in.
- The admin panel and links now open in a new tab instead of replacing the web client.
- Settings > About showed no version, and "What's new" never appeared; both now use the version the web client was built from.
- Settings > Logs showed an "Open Log Folder" button that always failed; the web client keeps logs in memory, so the button is gone there.
- GIFs in the picker and in chat, link previews, YouTube thumbnails and pictures from other sites never showed on the web client; they now load through the server, so the viewer's browser never contacts the linked site.

### Under the hood

- Database changes 086 and 087 (voice channel passwords, Discord import).
- Code comments now explain the reason instead of citing plan or ticket ids, Go comments are thinner, and a CI check keeps ids out. The client source tree is reorganised into themed folders with one file-naming style, held by a structural test. A new page, `docs/ai-workflow.md`, explains how the project uses AI and which checks catch what.
- Nightly benchmarks for search, message history and unread counts, and a sign-in-to-first-message budget, fail CI when they get slower.
- Every error code the server can send is now listed once in the protocol schema and generated into server constants and a client type. A fork that adds a code adds it there and regenerates.
- The desktop app's Rust code locks shared state through one helper, and clippy rejects a lock taken any other way. On Linux, the native voice session no longer stops when an earlier error left the camera or screen-share slot locked.
- Desktop client moves to Tauri 2.12.5 and the latest patch releases of its plugins; the server builds with Go 1.27.3; the client tests run on Vitest 5.
- The release's Docker smoke test now also checks that the image serves the web client (`docker-smoke.sh --browser-client`).

## v2.5.0

**OwnCord 2.5** (the sixth public beta) brings voice messages, stickers, animated avatars, videos that play straight from the chat and iPhone photos that show as pictures. You can now stay signed in on several devices at once, and members can see the game or music someone is playing. Roles get new permissions (Move Members, Manage Backups and more) and presets. Under the surface, dialogs, menus and Japanese, Chinese and Korean typing behave the same everywhere.

It is still a **beta and a hobby project**: don't use it for anything sensitive. Update the server and the desktop app together, and **update the app on every device you use**: an older app may show voice wrongly across devices. **This release changes the database.** The server upgrades it on first start and keeps a safety copy first; you cannot go back to 2.4 without restoring that copy.

### Highlights

- **Several devices at once**: stay signed in on up to 10 connections per account. A new device no longer signs the others out, and joining voice on another device moves your call there.
- **Voice messages**: record up to 5 minutes from the message box and send it as a clip with a waveform and a speed control.
- **Stickers**: one popup with GIFs, Stickers and Emoji tabs. Admins add stickers in the admin panel.
- **Zoom into streams**: Ctrl + scroll on a screen share or webcam, then drag to look around.
- **Videos play in chat**: the first frame shows right away and the clip streams while it plays. More video types (.mkv, .m4v, .3gp, .ogv) play inline.
- **Photos and files**: iPhone photos (.heic, .heif) and .tiff show as pictures, and text and code files show a preview.
- **Animated avatars and banners**: GIF, animated WebP or animated PNG, played on hover.
- **Activity**: the member list, profile and DMs show the game someone is playing and the music they listen to. You choose what is shared.
- **Welcome messages** greet new members in a channel the admin picks, with a Wave to say hi! button.

### Added

**Messages & files**

- **Voice messages**: press the microphone in the message box to record, then send or discard. A message can be up to 5 minutes. The player shows a waveform, lets you seek and change the speed.
- **Stickers**: the GIF, sticker and emoji buttons now open one popup with GIFs, Stickers and Emoji tabs. Click a sticker to send it at once, in channels, threads and DMs, also as a reply. A sticker an admin removed shows as "Deleted sticker: name".
- Videos play straight from the chat: the first frame shows before you press play, and the clip streams instead of downloading in full first. If the server cannot stream a clip, the play button downloads it first.
- More video types play inline: .3gp, .m4v, .mkv and .ogv. .avi files stay a download.
- iPhone photos (.heic, .heif) and .tiff pictures show as images in chat and in the viewer. Download still gives you the original file. Files uploaded before this update stay download cards, and camera RAW files stay downloads.
- Text and code files (.txt, .log, .json, .py, .js, .ts, .sql, .go, .md and more) show a preview: the first lines in a coloured code box, with Expand and Collapse. Files marked as spoilers stay a plain download.
- A message that is only one image or GIF link (like a GIF picker pick) now shows just the image, without the link text.
- Forum channels can be read as Cards, List, List and reader, or Feed, and the post panel can be resized by dragging its edge.

**Members, roles and profiles**

- Avatars and profile banners can be animated (GIF, animated WebP or animated PNG). They play while you hover the message, member or DM row; the profile card plays them straight away. With reduced motion on they never play. Avatars may now be up to 2 MB and banners up to 4 MB.
- The member list, profile and DMs show the game someone is playing ("Playing VALORANT · for 42 min"). The desktop app finds games from Steam, Epic, GOG, Battle.net, Heroic, Lutris and Wine, plus a built-in list. Under Settings → Advanced → Activity you can add any program as a game, rename one, hide one or turn it all off.
- They also show the music someone is listening to, with the song, artist and a progress bar in the profile. The app reads what your media player reports to Windows or Linux. Turn it off, or hide one player, under Settings → Advanced → Activity.
- New role permission **Move Members**: move anyone between voice channels from the voice menu or by dragging. The person moved sees who moved them. The owner can stop it from moving the owner.
- New role permission **Manage Backups**: take, list and download backups without being the owner. The backup schedule stays with the owner.
- Seven more permissions that start with nobody: Restore Backups, Manage Config, Manage Updates, Manage Tokens, Issue Recovery, View Diagnostics and Erase Accounts. The first five can only be given out by the owner.
- **Role presets** in the role editor: Super admin, Server manager, Moderator or Voice moderator fill in the matching boxes, which you can still change before saving.
- No role has any of the new permissions after the upgrade.

**Chat and admin**

- **Welcome messages**: pick a text channel under Settings → Welcome messages in the admin panel, and a line greets each new member there once their account is ready. Off by default.
- Admins add, rename and remove **stickers** on the new Stickers page of the admin panel (up to 60, PNG, GIF or WebP, up to 512 KB).
- Admins can turn **game activity** off for the whole server in the admin panel.

**Voice and video**

- **Zoom into a screen share or webcam**: hold Ctrl and scroll over the stream, then drag to look around. It works in the grid, focus view, full screen and the pop-out window.
- The call view is roomier, and the call chat beside it can be resized by dragging its edge.
- Your own safety number now shows in voice and DM calls (the shield beside your name), so you can compare it with someone out of band.
- Settings → Logs → **Screen share testing** can record screen-share details for 3 minutes, saved in the support bundle. It is off by default and only helps us track down slow screen shares.

### Changed

- **Several devices at once**: you stay online while any device is connected. Only reloading the app on the same device replaces its older connection. Bans, signing out everywhere and an admin disconnect still end every device. The admin panel's online counts now count people, not connections.
- Voice encryption works across devices: each device keeps its own key, and others in the call check your voice against the device you call from. An older app may show a "changed key" warning when you switch devices.
- Joining voice on another device moves your call there; the device you left shows "Call moved to another device".
- The 120 fps screen share option is hidden for now: the Windows app's capture delivers about 60 fps anyway. A saved 120 fps setting shares at 60.

**Server (operators)**

- The bundled LiveKit voice server moves from 1.13.7 to 1.13.10 (a patch release, no configuration change).
- Release server files and the Docker image now carry the browser client. It stays off until you set `server.browser_client_enabled: true`.
- New `POST /api/v1/files/{id}/link` gives a one-hour link a video player can open without signing in. It stops working when the session ends, the account is banned or the channel is no longer readable, and a restart voids every link. **Keep reverse-proxy access logs private**, since a link works like a short-lived password for that file.
- Server stickers live under `/api/v1/stickers`, stored with the other uploads.
- A malformed request body now gets the same "malformed request body" reply on every route, and a body over the size limit answers `413 PAYLOAD_TOO_LARGE` instead of `400`. Admin routes answer `400 BAD_REQUEST` for a path id of 0 or below.

### Fixed

**Login & connection**

- Rejecting a server's changed certificate while signing in left the spinner running forever. The login form now says the certificate was not accepted.
- A remembered password stayed filled in after you switched to another server. It now clears when the server changes.
- A drag-select that ended outside a dialog, or a pan in the image viewer that ended outside the image, closed it. Dialogs now only close on a click that starts outside them.

**Accounts & admin**

- A ban now also ends a connection that was still signing in at that moment.
- Account recovery now spends exactly the kit it checked.
- A moderator could appeal their own channel purge. A purge is not a sanction, so it can no longer be appealed.
- The setup wizard could save a TLS choice the server then could not start with. It now refuses those choices.
- The username box cut some names (rare CJK and mathematical letters) at 16 characters. It now takes the full 32.
- The banned list showed Unban for people ranked at or above you. It now shows it only where it works.

**Chat**

- The default blocked upload types now cover more web page and SVG extensions. A list you saved yourself is kept.
- Deleting an edited message now lowers the mention badges it actually raised, including `@everyone`.
- A reconnect during a permission change could leave the channel list out of date until a restart. It now loads the full list.
- Portrait phone photos showed small in a landscape box. New uploads keep their upright shape.
- Switching channels during a jump to an older message could make that channel open on the old messages later. It now opens on the latest.
- An `@name` inside a `[text](link)` link could turn into a profile button. It now stays part of the link.
- The who-reacted tooltip could show stale names after a channel switch or reconnect. It now reloads.
- Clicking a followed forum post in the sidebar from another channel showed the post list but not the post. It now opens the post.
- Chat no longer jumps while images and YouTube cards load, and a reopened channel lands where you were.

**Direct messages**

- Deleting a message request and later opening the conversation yourself now counts as accepting it, so replies reach you.
- A group's "call ended" notice now goes to the current members.
- Someone added to a group during a call now sees who is in the call, and people you saw in a call no longer stay on screen as ghosts after you leave and rejoin the group.
- A group call that was ringing when you left the group no longer reports a missed call.

**Desktop UI**

- Opening a menu while another was open left both showing. Opening a menu now always closes the one before it.
- Holding Ctrl+M, Ctrl+D or Ctrl+K repeated the action over and over. A held key now acts once.
- The global mute and deafen shortcuts could be set to keys the app already uses. Settings now refuses those.
- With a Chinese, Japanese or Korean input method, the Enter that picks a candidate also sent the half-typed text. It now only picks the candidate.
- With a Chinese, Japanese or Korean input method, the Escape that cancels a candidate also closed the dialog or menu you were typing in. It now only cancels the candidate.
- Unsent messages saved for a retry now stay with the server you are signed in to.
- In the web portal on Android, the message bar and call buttons sat under the gesture bar. They now sit above it.
- In the Linux AppImage, links and Open Log Folder now open, and launching the app a second time raises the open window.
- The Linux app no longer crashes when its terminal is closed, and writes one log file instead of two.

**Voice and video**

- A participant whose connection briefly dropped could leave others deaf and muted until the next join or leave (self-hosted LiveKit with webhooks). The call now recovers right away.
- Switching voice channel while the first was still connecting could get stuck on "Securing". It now connects.
- Switching camera mid-call left your own tile frozen or black. It now follows the new camera.
- After a network drop over about 15 seconds, the call could come back with your camera off and you missing from the channel. It now rejoins properly.
- After a reconnect, ended cameras and screen shares stayed as frozen tiles. They are now removed.
- When unmuting failed because the mic could not open, others still saw you unmuted. They now see you muted.
- Windows: an H.264 screen share or camera always fell back to VP8. It now stays on H.264 and uses the graphics card (not on Intel graphics).
- Linux: voice slowly used up sound-server connections until the whole desktop went silent. Fixed.
- Linux: some webcams sent only about 5 frames a second. The camera now keeps 30 fps, and Settings → Voice & Video shows your call camera during a call.
- Linux: someone else's camera or screen share could freeze after the first picture, and a VP9 camera could stay black. Their video now keeps playing.
- Linux: Wayland global shortcuts now work on desktops whose portal names no keys.
- Linux: the Diagnostics mic check now fails on a muted or blocked microphone instead of passing.

### Known issues

- **Screen shares of fast games can drop to 20-40 fps** for some people. We're looking into it; the new Screen share testing recorder helps.
- **Not yet tested by hand for this release:** several devices at once, the new menus, Japanese typing, the phone layout of the web portal, and the Linux app on X11, GNOME Wayland and KDE Wayland.
- **A call tile with only a profile picture has no right-click menu** yet; right-click the person in the voice channel instead.
- **On Linux**, a Wayland screen share is limited to 60 fps, and Diagnostics cannot test incoming media.
- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on Update Now; choose "More info", then "Run anyway".
- **A certificate change that is not a public-CA renewal prompts every member.** Compare the new fingerprint with the server owner out of band before accepting.
- **The browser client is built in but off by default**, and there is no phone app yet.

### Under the hood

- Several security hardening fixes.
- Dialogs, right-click menus, saved settings and desktop calls each go through one shared helper, and server API errors through shared replies, so they behave the same everywhere.
- Many more client tests (voice, E2EE, screen share, websocket handlers) and nightly mutation testing.
- CI re-runs failed jobs once on its own, and a PR's supply-chain scan only fails on advisories it adds.
- Database changes 080 to 085 (Move Members, Manage Backups, owner-type permissions, stickers, voice message details, per-device identity keys), each with a rollback script.

## v2.4.0-beta.1

**OwnCord 2.4 beta 1** (the fifth public beta) is the community release of the self-hosted chat app with channels, direct messages, voice and video, and file sharing. It adds threads, forum channels, polls, message forwarding, several roles per member, nicknames, real channel categories, an AFK channel and much fuller group DMs. Chat, the member list and Settings work much more like Discord's, the Linux app catches up with Windows, and self-hosting gets sturdier: fewer ports for Docker, safer backup restores and Prometheus metrics.

It is still a **beta and a hobby project**: don't use it for anything sensitive. Update the server and the desktop app together. **This release changes the database.** The server upgrades it on first start and keeps a safety copy first; you cannot go back to 2.3 without restoring that copy. Docker Compose and systemd owners: read **Server (operators)** under Changed before you upgrade.

### Highlights

- **Threads**: start a thread from any message, reply in a side panel, follow threads to keep them under their channel in the sidebar, and archive, lock or rename them.
- **Forum channels**: a channel of posts, each with a title, tags and its own thread, sorted by activity or date and filtered by tag.
- **Polls**: ask a question with up to ten answers, one or several choices and a duration, in channels and DMs.
- **Roles and names**: members can hold several roles, roles can have their own group in the member list and be `@mentioned`, and moderators can change a member's nickname.
- **Forward messages** to another channel or DM, mark images as **spoilers**, see who is **watching your stream**, and share one Windows app's sound with its window.
- **Discord-style chat**: edit in place, a right-click menu on messages, a hover bar with quick reactions, Mark Unread, search filters like `from:` and `has:image`, and a message box that takes several files and keeps your draft.
- **Group DMs** get an owner, a member list, Add People, an icon and call rows; DMs get privacy settings for who may message you.
- **Linux on par with Windows**: mic test, automatic sensitivity, live audio settings, VP9, screen-share audio, Wayland global shortcuts and `.deb` updates from the app.

### Added

**Threads, forums and polls**

- **Create Thread** in a message's right-click menu starts a thread on it. The thread opens in a side panel with its own replies and message box, the message shows a chip linking to it, and the channel header lists its threads.
- A thread's creator can rename or archive it; moderators can also lock and delete it. An idle thread hides itself after the period chosen at creation; sending in it reopens it. A thread follows its channel's permissions.
- You follow a thread by creating it, replying in it, being mentioned in it, or with **Follow** in its header. Followed threads show under their channel in the sidebar (up to five, then "N more"), with unread and mention badges and right-click **Unfollow** and **Mark as Read**. Notifications follow the parent channel's setting.
- **Forum channels** are a new channel type: a list of posts, each with a title, up to five tags and an opening message, and replies in its own thread. Sort by latest activity or newest, filter by tag, and press **New Post** to start one.
- Moderators set a forum's tags (name, emoji, order), whether a post needs a tag, and the default time before an idle post hides, under **Forum settings** in Edit Channel or in the admin panel.
- **Polls**: the poll button beside the message box asks a question with two to ten answers (each with an optional emoji), a duration from 1 hour to 1 week, and an optional "Allow multiple answers". Votes show live; the author or a moderator can end a poll early.

**Messages & files**

- **Forward** in a message's menu copies it, text and files, to another channel or DM you can post in. The original's later edits or deletion don't change the copy, and a forward never pings anyone.
- **Mark as spoiler** on an image or video before sending blurs it in chat until someone clicks it.
- Editing happens inside the message, as in Discord: press ↑ or choose Edit, then Enter saves and Esc cancels. Clearing the text and saving asks to delete the message.
- Right-clicking a message opens a full menu (quick reactions, Edit, Reply, Forward, Copy Text, Pin, Copy Message Link, Mark Unread, Delete, Report). Right-clicking an image offers Copy and Save, and text fields get Cut, Copy, Paste with spelling suggestions.
- The hover bar on a message shows three quick reactions, React, Edit or Reply, and a **...** button for the menu. Hold Shift to also see Pin and Delete.
- **Mark Unread** (or Alt+click) makes a message and everything after it unread. Reading a channel now marks read only what you saw, and the NEW line sits above the first message you had not read.
- The message box takes several files at once, shows **Upload to #channel** when you drag a file over the chat, keeps your draft across restarts, and lets you send while files still upload, with a progress bar and **Cancel upload**.
- A character counter appears near the limit, and pasting very long text attaches it as `message.txt`.
- Discord formatting: `<https://…>` posts a link without a preview, `<t:1700000000:R>` shows a time in each reader's time zone, `-# ` makes a line of small text, and `:joy:` turns into its emoji.
- Slash commands `/shrug`, `/tableflip`, `/unflip`, `/spoiler` and `/me`.
- Typing `#` suggests channels to link. Invite links pasted in chat show as a **Join** card.
- A reply can ping the person you answer, with an **@ ON / @ OFF** switch in the reply bar.
- Search understands `from:`, `in:`, `before:`, `after:`, `during:`, `has:link/file/image/video/sound`, `mentions:` and `pinned:`. Results show the year, highlight the match and offer Retry.
- Messages with several images show them as a grid. The image viewer has arrows between a message's images, **Download** and **Open original**.
- Code blocks highlight C, C++, Java, C#, SQL, YAML, `diff` and `ansi`.
- Pinning a message leaves a quiet "pinned a message" line in the chat. The pins panel shows formatted messages and updates live.
- Links whose text hides the address ask before opening, with an option to trust that site. More YouTube link types get a player.
- Hovering a time shows the full weekday and date. Three people typing are named. Messages group when sent within 7 minutes.
- The GIF picker loads more GIFs as you scroll.
- Hold Shift when picking an emoji to pick several.

**Members, roles and profiles**

- Members can hold several roles. Their permissions are all their roles together; their colour and rank come from the highest. Add or remove roles from the profile card's role chips or the admin panel.
- Roles can be **hoisted** (shown as their own group in the member list) and **mentionable** (anyone can `@mention` them). Everyone holding a mentioned role gets the mention.
- Moderators with the new **Manage Nicknames** permission can **Change Nickname** from a member's right-click menu or the admin panel. The default Moderator role gets it; tick it on any role you renamed or edited.
- The member list is now a right-hand column (Appearance can put it back under the channels), sorts A–Z with offline members in one **Offline** group, updates rows in place, has a search box, works with the arrow keys, and stays fast with hundreds of members.
- Right-clicking a member opens the full menu in Discord's order, with **Timeout** (60 seconds to 1 week) and **Remove Timeout**. Members can see who is timed out.
- **Ban** opens a dialog with a reason, a ban length and how much of their recent message history to delete.
- Profile cards show About Me and the join date for everyone, a **banner** (picture, colour or both, set in Settings → Account), and a **private note** about that person that follows you between devices.
- Clicking your own name in the bottom-left panel opens your profile card. Idle, Do Not Disturb and Invisible can run on a timer, and a custom status can have an emoji and clear itself after a set time.
- **Remove avatar** in Account settings.

**Direct messages**

- Settings → Privacy & Safety → **Direct messages**: turn off DMs from server members you haven't accepted, and turn message requests off so first messages arrive directly.
- Group DMs have an owner, a member list (**Show Member List**), **Add People** (up to 10 members), and for the owner **Remove From Group** and **Make Group Owner**. Joins, leaves, renames and icon changes leave quiet lines in the chat.
- A group DM can have its own icon (**Change Group Icon**).
- DM calls leave a line in the chat: who called and how long it lasted, or "You missed a call". A call still going has a Join button.
- The DM header has **Video Call**, the person's avatar, and click-to-rename for groups. 1:1 DMs open with the profile panel showing.
- The incoming call banner shows the caller's avatar and **Join with video**; Ctrl+Enter accepts and Escape declines.
- A group call lists every member, greys out those not in it, and keeps **Ring again** available.
- **Block** and **Unblock** from a profile card, the DM panel and the DM menu. Messages from blocked people are collapsed and don't notify. Privacy & Safety lists blocked users.
- The New Direct Message picker has search, online-first sorting and real avatars.
- In a DM call, drag the bottom edge of the call area to resize it.

**Channels and notifications**

- Channel categories are real: right-click a category for **Create**, **Rename**, **Move Up/Down**, **Delete** (its channels are kept), **Mark as Read** and **Collapse All**. Moderators can drag channels between categories and reorder categories.
- A category can carry permissions; channels created in it copy them and stay **synced** until you edit a channel's own permissions (admin panel).
- The **AFK channel**: in the admin panel's Settings, pick a voice channel and an idle time. Members idle in voice that long are moved there, where they can listen but not speak, and the app says why.
- A voice channel's text chat opens beside the call grid (**Hide chat** keeps the grid full width), and a voice channel shows unread and mention badges, with **Open chat** in its menu to read without joining.
- Per-channel **Notification Settings** (All, Only `@mentions`, Nothing, Server Default) and **Mute** for 15 minutes up to 24 hours, also for DMs.
- Right-clicking a channel offers **Copy Link** and **Invite People**. Private channels show a lock. The header shows the channel's own icon and the full topic on click.
- The Invite Manager sets expiry and max uses and shows the full link.
- Ctrl+K also finds DMs and shows unread and mention counts. The Create Channel window has a Topic field.
- **Hide Muted Channels** in the server menu, which also opens with a click on the server name; Ctrl+, opens Settings.
- Discord chat keys: Escape marks the channel read, Shift+Escape marks the server read, Page Up/Down scroll from the message box, typing anywhere starts a message, Ctrl+E and Ctrl+G open the emoji and GIF pickers. **Ctrl+/** lists every shortcut.

**Voice and video**

- Stream tiles show who is watching, and the streamer hears a soft sound when someone starts or stops watching.
- Windows: sharing one window can also share that app's sound (**Share the app's sound**, Windows 10 2004 and later).
- **VP9** and, on Windows graphics cards that encode it, **H.265** in Settings → Voice & Video → Video Codec, for sharper text in screen shares. When someone in the call cannot play it, your video switches to VP8 until they leave.
- If your screen share is slow, the app tells you why. A 120 fps share can now really reach 120 fps.
- An **App sounds volume** slider and a switch for each OwnCord sound in Settings → Notifications.

**Settings and desktop**

- **Close to Tray** (on by default) and **Start Minimized**. New logins stay signed in by default.
- A **Search** box in Settings (Ctrl+F) that finds tabs and settings.
- Settings → Keybinds can change the keys for camera, search, upload, emoji and GIF pickers, and set keys for screen share and disconnect.
- **Zoom Level** (50–200 %) with Ctrl+= / Ctrl+- / Ctrl+0, a **Sync with computer** theme, **Always underline links**, a **Saturation** slider and an **Animate emoji** switch.
- Compact mode shows the time before the name. Developer Mode adds **Copy User ID** and **Copy Channel ID**.
- An **Unread message badge** switch for the taskbar and tray. Windows shows unread mentions as a red dot on the tray icon.
- Log Out asks first. Settings tabs follow Discord's order and show the app version.
- An invite link for another server asks before switching servers.

**Linux**

- Settings → Voice & Video has Input Volume, automatic input sensitivity, a working **Mic Test** and a live level meter, and audio processing switches apply during a call.
- App sounds play on your chosen output, and plugging in or removing an audio device switches over.
- Screen share can include other apps' sound (**Share audio**, needs PulseAudio or pipewire-pulse), in stereo.
- Video Codec choice with VP8, H.264, VP9 and Auto. NVIDIA graphics cards encode and decode H.264 on the card. Switching camera keeps your tile, and you can change a live share's quality.
- Wayland: push to talk, Mute and Deafen work while another app is in front on GNOME 48+ and KDE Plasma (**Set up global shortcuts** in Keybinds).
- X11: push to talk on mouse side buttons and F13–F24; 120 fps is greyed out for monitors below 120 Hz.
- `.deb` installs update from the app with one password prompt (the first update onto this version is still manual).
- Spell checking in the message box (needs a hunspell dictionary), ping and quality bars in the voice panel, unread count on the tray icon, Away detection on KDE Wayland and wlroots desktops, and **Open Log Folder** in Settings → Diagnostics.

**Admin panel and server**

- Members show every role as chips you add or remove one at a time, and their nickname. Roles get **Show members separately** and **Allow anyone to `@mention` this role**.
- A Voice: AFK card in Settings, category permissions and **Sync now** on Channels, and Forum in the create-channel dialog.
- `GET /api/v1/metrics/prometheus` serves the metrics in Prometheus format in every build. The JSON metrics gain one-minute and fifteen-minute windows, the write-ahead log size and replay misses, and the log shows how long each migration took.
- `chatserver config reset-overrides` (server stopped) drops settings saved from the admin panel, to recover from a lockout.

### Changed

**Chat and channels**

- A channel with unread messages shows only a bold name and a white pill; numbers are kept for mentions and DMs. Muted channels no longer look unread unless you are mentioned.
- Inside a category, text channels come before voice channels, and a new channel lands at the bottom.
- Deleted messages disappear instead of leaving a "[message deleted]" row.
- Upload File moved from Ctrl+U to Ctrl+Shift+U. Compact mode only changes the message list.
- Suppress `@everyone` and `@here` now hides only those pings; a mention by name still alerts. Do Not Disturb also stops the taskbar flash.
- You now go Idle after ten quiet minutes in a voice or DM call too.
- Rarely used screens (pickers, search, Invite Manager, the voice panel, the video grid) load the first time you open them, so the app starts faster and the installers are smaller.

**Accounts**

- New usernames are 2–32 letters, digits, `_`, `.` or `-`, with no spaces; `everyone` and `here` are reserved. Existing accounts are not affected.
- Display names, custom statuses and group names must fit on one line: line breaks, invisible characters and stacked accents are refused. A display name can't copy someone else's username, and a timed-out member can't change their name.

**Server (operators)**

- **Docker Compose now needs only three ports:** `8443/TCP`, `7881/TCP` and `7882/UDP`. Forward `7882/UDP` instead of `50000-60000/UDP` and close the old range. The LiveKit key and secret now live only in `.env` (letters and digits are safest, never a `'`); compose refuses to run if either is missing. An old `livekit.yaml` keeps working, but remove any `key_file:`, and a `webhook:` `api_key` must match the `.env` key.
- **The systemd unit now keeps config and data in `/var/lib/owncord`** and the program in a root-owned `/opt/owncord`. Your installed unit keeps working until you re-copy it; if you do, follow [Migrating from the /opt/owncord data layout](https://github.com/J3vb/OwnCord/blob/main/docs/deployment.md#migrating-from-the-optowncord-data-layout) first. With `tls.mode: acme`, uncomment `CAP_NET_BIND_SERVICE`. Admin-panel self-update under systemd is now [opt-in](https://github.com/J3vb/OwnCord/blob/main/docs/deployment.md#opt-in-to-admin-panel-updates); otherwise "Update now" says to install by hand.
- **Restoring a backup** now stages a checked copy and swaps it in on the next start, before anything opens the database. A crash midway is picked up on the next start, and a file that fails its check is rolled back. After a restore, apps fetch everything fresh. When you move a data folder by hand, copy `.ws-seq-floor` along with the database.
- The server keeps only the newest three pre-restore and three pre-migration safety copies. Copy any older one you want to keep before upgrading.
- In a container, the setup wizard saves its settings in the data volume, so they survive a recreate.
- An ordinary request stuck behind a long database write gives up after 15 seconds with "service unavailable", and a chat command after 10 seconds with "The server is busy — retry in a moment". Nothing is applied in either case, so Retry is safe.
- Role changes are answered at once and reach members in the background, in paced batches. An admin editing a role from an out-of-date copy is told to reload instead of overwriting the other change.
- The load test at 1,000 people online was run and published; see [Capacity](https://github.com/J3vb/OwnCord/blob/main/docs/capacity.md#scale-profile).

### Fixed

**Messages & files**

- Channels you are not viewing show their unread dot as soon as a message arrives, instead of after a reconnect.
- Losing permission to send in a channel no longer stops you deleting your own messages there.
- Delete, Pin and React follow the channel's own permissions, not just your role, and are disabled while offline.
- Editing a message no longer shows you as typing.
- A video in chat takes the clip's own shape instead of a wide black box.
- Files that could not be attached at send time are named and put back in the message box instead of vanishing.
- A failed load of older messages leaves a "Couldn't load messages" row with Retry. The emoji picker says when emoji could not load. An upload error under the message box can be dismissed.
- Editing a channel no longer overwrites a change someone else made while the dialog was open.
- Picking a channel in Ctrl+K from the DM list now opens the channel list too.

**Voice and video**

- Timing out someone in voice no longer kicks them out of the call; they stay muted, and the mute lifts the moment the timeout ends.
- Voice through the server's built-in proxy no longer drops in a busy room when one signaling message passes 32 KiB.
- An H.264 screen share falls back to VP8 when the graphics card can't encode it.
- The call view's buttons no longer cover the focused tile's name.
- Linux: the voice panel's ping, the quality chip and your Go Live frame rate now show; Diagnostics no longer reports a working call as failed; notifications behave as on Windows.

**Login & connection**

- An app that missed an update from the server now notices at once and fetches everything fresh, instead of keeping the gap until its next disconnect.
- An app that fails to start shows an error dialog instead of closing without a word, including on Linux.

**Server**

- Backup downloads and **Update now** no longer fail after 30 seconds on a slow connection.
- "Update now" on a server that cannot replace its own program file now says so up front instead of failing after the download.
- Deleting an account with a long history no longer holds up the whole server; it runs in short steps and finishes after a restart if interrupted.
- A restored backup no longer reuses the old event numbering, which could make apps miss updates.

### Known issues

- **Role mentions can't be picked from the @ suggestions yet.** Role pings render and notify, but the message box sends `@name` until the next release.
- **Not yet tested with two people on Windows:** threads, forums, polls, forwarding, group DM management and stream viewers.
- **A call tile with only a profile picture has no right-click menu** yet; right-click the person in the voice channel instead.
- **Push to Talk on Caps Lock also toggles Caps Lock**, and key combinations cannot be bound yet.
- **On Linux**, a Wayland screen share is limited to 60 fps, and Diagnostics cannot test incoming media.
- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on Update Now; choose "More info", then "Run anyway".
- **A certificate change that is not a public-CA renewal prompts every member.** Compare the new fingerprint with the server owner out of band before accepting.
- **There is no browser or phone client yet.** The desktop app is the only supported client.

### Under the hood

- Several security hardening fixes.
- Server state has one owner per piece: shutdown waits for background work, hub locks are rank-checked in the deadlock build, and plugin events run after the broadcast lock.
- The client's sidebar and member list render from view-models, a layer-direction lint rule guards imports, and scrolling, images and GIFs do less work per frame.
- Database changes 060 to 079 (mentions, roles, call log, group DMs, AFK, notes and banners, privacy, forwards, categories, polls, threads, forums, nicknames), each with a rollback script.
- The browser client portal is built in but off by default and not part of this release.

## v2.3.0-beta.1

**OwnCord 2.3 beta 1** (the fourth public beta) is the voice release of the self-hosted chat app with channels, direct messages, voice and video, and file sharing. Calls get their own view with tiles and a control bar, voice settings work the way Discord's do, streaming gets a stream card with Change source, and the app tells you what changed after an update. It also fixes a long list of voice, scrolling and server problems.

It is still a **beta and a hobby project**: don't use it for anything sensitive. Update the server and the desktop app together. There is no database change in this release.

### Highlights

- **A real call view**: click the voice channel you are in to see a tile for everyone, with a control bar, view toggles, a full right-click menu on video tiles and a Pop out call button.
- **Voice settings like Discord**: an Input Mode choice (Voice Activity or Push to Talk), automatic input sensitivity, a Let's Check mic test, Push to Talk on Ctrl, Shift, Alt, Caps Lock or the key left of 1, and mute and deafen in the user panel, remembered across restarts.
- **Better streaming**: a stream card with Change source and Quality that keeps your viewers watching, stream start and end sounds, cameras that play without a click, and switching camera mid-call.
- **What's new**: the app and the admin panel show the release notes of the version you run, and the app checks for updates while it runs.
- **Steadier chat**: fast channel switching always lands on the right channel, scrolling down after a jump loads newer messages, and your own message always scrolls into view.

### Added

**Voice and video**

- Clicking the voice channel you are in, or its name in the voice panel, opens the call: a tile for everyone in it, with their picture, a ring while they speak and a mute or deafen badge. It stays open with no cameras on until you leave or go back to chat.
- The call view has a control bar at the bottom: mute, deafen, camera, share your screen and disconnect, in the grid and when one stream is focused. Buttons beside **Show chat** hide people without video, hide your own camera tile (others still see it), and, when a stream is focused, hide the row of other participants. These choices are remembered.
- **Pop out call** in the call view's header moves the whole call (grid, toggles and control bar) into its own window, and the app window goes back to chat. **Bring back**, or closing the window, puts it back; leaving the call closes it.
- Right-clicking someone's video tile gives the full menu: Profile, Message, their volume, **Mute** (for you only), Focus, Full screen, Pop out, Stop watching and, if you can moderate voice, Server Mute, Server Deafen, Move to and Disconnect. Your own camera tile has **Hide my camera** and **Turn off camera**.
- Settings → Voice & Video opens with an **Input Mode** choice: Voice Activity or Push to Talk. Push to Talk shows the key and its release delay and hides the sensitivity slider. If you already had a Push to Talk key bound, you start in Push to Talk, so nothing changes for you.
- **Automatically determine input sensitivity** (on by default) lets Voice Activity set its own threshold just above your room's background noise. If you had moved the slider yourself, it stays manual. On Linux the manual slider stays.
- A **Let's Check** button under the microphone meter plays your processed microphone back through your chosen speakers, so you hear what others hear. It is not available on Linux yet.
- Push to Talk can now be bound to Ctrl, Shift, Alt, Caps Lock and the key left of 1. Letters, digits and other typing keys still cannot be bound. A saved key the app cannot use is cleared instead of leaving Push to Talk silently off.
- While you share your screen, the voice panel shows a stream card with **Change source**, **Quality** and **Stop sharing**. Change source and Quality switch what goes out without ending the stream, so viewers keep watching. Change source works on Windows and Linux.
- On Windows, **Go Live** first asks for stream quality and frame rate (your Settings by default), then opens the Windows screen picker.
- A screen share starting or ending in your channel plays a short sound, and a stream you are watching shows "_name_ ended the stream" for 3 seconds before its tile goes.
- You can switch camera mid-call: pick another camera in Settings → Voice & Video, or from the new arrow beside Camera in the call bar. With the camera off it only saves the choice.
- After voice reconnects from a dropped connection, your camera turns back on by itself (the video limit still applies). A screen share needs the screen picker again, so a message offers **Share again**; on Linux X11 the same source is shared again without the picker when it still exists.
- The share buttons are greyed out, with the reason as a tooltip, when you lack the Share Screen permission or the channel's video limit is used up. Stop sharing always works.
- While you watch a stream, clicking a text channel switches to it straight away and keeps you in voice. The stream keeps playing in a small mini-player you can drag anywhere in the window; it offers Return to stream (or double-click it), Pop out and Stop watching, and closes when the stream ends.
- Moderators can drag someone in a voice channel onto another voice channel in the sidebar to move them there, the same as **Move to** in their right-click menu. Press Escape to cancel a drag.
- The voice panel has a noise suppression button beside the connection quality. It turns Enhanced Noise Suppression on or off during a call, the same setting as in Settings → Voice & Video. On Linux the change applies the next time you join.
- Voice volume goes to 200 % again: each person's volume (right-click them in the voice channel, or on their video tile) and Settings → Voice & Video → Output Volume. Screen-share audio still tops out at 100 %.
- Right-clicking someone in a voice channel offers **Mute**, which silences them for you only and keeps their volume for when you unmute. Their row shows a speaker-off icon while muted, and the mute button on their video tile is the same setting.
- Settings → Voice & Video has a **Video Codec** choice for your camera and screen share: VP8 (the default), H.264, which on Windows can encode on the graphics card, or Auto, which picks H.264 only when your graphics card can encode it and is not Intel's. Linux always uses VP8 and does not show the choice.
- People who can mute and move others in a voice channel (the Mute Members permission, or Administrator) can now join it when it is full. Everyone else still gets "voice channel is full".
- A pop-out window that cannot open now shows "Couldn't open the pop-out window" instead of doing nothing.

**Messages & files**

- After jumping to an old message (a search hit, a pin or a link), scrolling down now loads the messages that follow and, on reaching the newest, returns you to the live channel. Before, the list stopped at the bottom of what the jump had loaded until you chose Jump to present.
- While you have pending message requests, the Direct Messages section lists a **Message Requests (N)** row that opens them. Before, there was only a count with nothing to click.

**Desktop UI**

- A mention in a channel you are not looking at now shows a desktop notification ("You were mentioned in #channel"); clicking it opens the channel.
- Settings → About shows the app version, what changed in it, the notes of every earlier version and a link to OwnCord on GitHub. The client version line and the update check moved there from Diagnostics & logs.
- After the desktop app updates, a **What's new** window shows that version's changes once. It starts with the update after this one, and a fresh install does not show it.
- The desktop app now looks for a newer client while it runs, not only at startup: every few hours, and after a reconnect. Settings → About has a **Check for updates** button that asks your server right away.
- The update banner is quieter and says "OwnCord X is ready to install", with **See what's new**, **Update now** and **Later**. While it downloads it shows a progress bar, and **Later** keeps that version quiet.

**Admin panel**

- A **What's new** page shows the release notes of the version the server runs, every earlier version and a link to OwnCord on GitHub. Click the version in the top bar to open it. The notes ship with the server, so nothing is downloaded.

### Changed

**Voice and video**

- Mute and deafen moved from the voice panel to the user panel, next to Settings. They, the keys and the tray work outside a call too, and are remembered across restarts; your next join applies them.
- Mute and Deafen now use the same keys inside the app as the global shortcuts: Ctrl+Shift+M and Ctrl+Shift+D by default, or whatever you set in Settings → Keybinds. Ctrl+M and Ctrl+D still work for now.
- Other people's cameras play as soon as they turn them on, without clicking Watch stream. Screen shares still wait for a click. To get the old behaviour back, turn off **Automatically play cameras** in Settings → Voice & Video.
- Turning on your camera or screen share while reading a text channel no longer hides the chat and opens the video grid. Open the call to see yourself.
- In the call grid, cameras fill their tile instead of showing black bars; focus a camera to see the whole picture. The quality chip now shows only on screen shares.
- Your own camera tile and the settings preview are mirrored, like a mirror; a screen share never is.
- A self-mute icon is grey and a moderator mute stays red. The speaking ring is steady instead of pulsing.
- Your own join sound plays once voice connects, not on the click, so a failed join is silent. A moderator moving you plays its own tone.
- Voice moderation menu items stay visible but greyed out, with the reason, while the app is reconnecting.
- Clicking someone in a voice channel who has no camera or stream opens their profile. Keyboard users can do the same with Enter or Space.
- You no longer go Idle while you are in a voice call, and joining a call undoes an automatic Idle.
- Deafen now also silences stream audio. Undeafen restores each stream's own mute.
- A call plays another member's audio, camera and screen share only when it arrives end-to-end encrypted. Anything else is not played, and the call's security badge shows Unsecured. On Linux the same rule applies in both directions.
- The green identity badge on a call participant now says what it checked: the key is the same one this device saw before. It points at comparing safety numbers to confirm who it is, instead of saying "Identity verified".
- Settings → Voice & Audio is now called Voice & Video.

**Channels and notifications**

- A collapsed category now still shows its unread and mentioned channels, the channel you are in and voice channels with people in them. A muted channel with unread messages stays hidden, and the category header shows a small dot.
- Setting a server's notification level to Nothing no longer silences direct messages: they still show a notification and count in the taskbar badge. Muting a direct message still silences it.
- The server header's Mark All as Read button is now Mark Server as Read: it marks only the server's channels read and leaves your direct messages alone.

**Accounts & admin**

- The public server name (`/api/v1/info`, `/api/v1/server-info`) now follows the name edited in the admin page. `server.name` in config.yaml is only the fallback when that name is blank.
- The settings API now refuses `max_upload_bytes` and `voice_quality` with a 400: they never had an effect. Set `upload.max_size_mb` and `voice.quality` in config.yaml.
- Two simultaneous config changes in the admin page can no longer combine into a setting the safety checks would have refused.
- The `admin_allowed_cidrs` warning no longer appears on every start. It now shows only when the server looks like it sits behind a reverse proxy or a container port relay.
- A server update shows one restart countdown instead of two.

### Fixed

**Voice and video**

- After a moderator moved you to another voice channel or disconnected you from voice, clicking back into the channel you left was refused for a minute. You can now rejoin it straight away; channel permissions and bans still apply.
- Joining, leaving, a moderator removing you and the server's own cleanup no longer step on each other. Rarely, a join at the same moment as a cleanup left you shown in voice with no seat, or a moderator's disconnect missed you.
- When someone loses the Video or Share Screen permission during a call, their camera or screen share now turns off and shows as off for everyone, and stops counting toward the channel's video limit. Before, it stayed shown as on until they left voice.
- After the chat connection drops and comes back mid-call, the app tells the server again about a camera or share you started meanwhile, so others see it.
- On Linux, the camera and share buttons now follow what the server allows, as on Windows.
- Someone's green speaking ring could stay lit after they stopped talking. Rings now clear when you leave or switch channel, when they leave or rejoin, after your connection drops, and as soon as the speaker mutes.
- Undeafening no longer unmutes you if you were muted before you deafened.
- After you leave and rejoin, or switch channel, others see your mute and deafen as they really are instead of "unmuted" while your mic is off.
- Mute and deafen keep working while the chat connection is reconnecting; the server is told once the connection is back.
- An error from the server about something else (a refused edit, a rate limit) no longer cancels a voice join that is still connecting.
- A voice reconnect you already left or replaced no longer asks for a new voice token, which could delay the live call's own refresh.
- Leaving voice no longer keeps the old call in memory.

**Channels**

- Switching channels quickly (holding Alt+Down) no longer leaves you on a channel that never receives new messages.
- Alt+Up/Down did nothing while typing in the message box; it now switches channels from there too.

**Messages & files**

- Sending a message while scrolled up, or while viewing an old message you jumped to, now takes you to the bottom to see it. Before, your message landed out of sight.
- Jumping to an old message in another channel could draw the NEW line at a random message. The line is now hidden there and returns at the right place once you are back at the latest messages.
- Pressing Up in an empty message box to edit your last message put the cursor at the start; it is now at the end.
- The Pinned Messages panel now shows each author's profile picture, as the chat does.
- Upload file types saved in the admin page now reach open apps straight away. Before, an app kept refusing files by the old lists until it reconnected.
- An attachment still uploading when you switched channels was cancelled. It now keeps uploading and is still there when you come back.
- An attachment left in the message box for over 50 minutes could be sent after the server had already deleted it. It is now uploaded again at Send, or marked expired when it can't be.
- Removing an attachment from the message box now frees its space in your upload quota right away, and so does re-uploading an old one.

**Login & connection**

- When the server was too busy to send an update (a deleted or edited message, a reaction, a member change), the app could miss it until a restart. The server now waits briefly before giving up on a new message, and an app that missed an update fetches everything fresh when it reconnects.
- Logging in again right after a sign-out can no longer leave the new connection refusing to send messages.
- A failed local connection tunnel now shows the normal "could not reach the server" error instead of a raw native message.
- A failed link open or native event registration is logged instead of raising an unhandled error.

**Accounts & admin**

- Creating, renaming, editing and deleting a channel from the desktop app failed behind a reverse proxy that answers `/admin` with a web page ("Unexpected token '<'"). The app now uses `/api/v1/moderation/channels`; it needs a session or token from this server whose role holds Manage Channels, and `server.admin_allowed_cidrs` does not apply to it. The admin panel keeps `/admin/api/channels`.
- Turning on require 2FA while the database was failing showed a "bad request" error; it now reports a server error.
- When sign-in, registration, sign-out, two-factor or account recovery fails on a server-side fault, the cause is now written to the server log. What the client sees is unchanged.

**Server**

- Restoring a backup from the admin panel could come back with leftover changes from the database it replaced. The restore now finishes pending writes and clears the write-ahead log first; if the database is too busy, it is refused with "the database is busy" and you can retry.
- Restoring a backup from the admin panel made the old server process exit with an error code while it restarted, even though the restore worked. It now exits cleanly.
- Deleting an account, or clearing old messages under a channel's retention setting, could hold up new messages for everyone. Messages now keep flowing during the cleanup.
- A slow check on a channel's age-restricted (NSFW) setting could hold up every message, typing indicator and presence update on the server. Now only messages in that one channel wait, for at most 1 second.
- A stalled database could leave background cleanup (expired sessions, mention badges, push notifications, voice-leave retries) waiting forever. Each task now gives up after a timeout.
- The periodic maintenance sweeps could keep running after the server began shutting down or restarting. A sweep now stops when the server stops, gives up after a timeout, and shutdown waits for it.
- A message that was sent but whose confirmation was lost could show as failed when the app resent it, if you had lost permission to post there, been timed out or been blocked in the meantime. The resend is now recognised as the message you already sent and shows as sent.

### Known issues

- **Not yet tested with two people on Windows:** the call view and its pop-out, the stream card and Change source, switching camera mid-call, the camera coming back after a reconnect, drag-to-move, and the new Push to Talk keys.
- **Push to Talk on Caps Lock also toggles Caps Lock**, AltGr counts as Ctrl and Alt for a Ctrl or Alt binding, and key combinations cannot be bound yet.
- **A call tile with only a profile picture has no right-click menu** yet; right-click the person in the voice channel instead.
- **Encrypted H.264 from Intel graphics cannot be played by viewers yet**, so Auto never picks H.264 on Intel.
- **On Linux**, the mic test and automatic input sensitivity are not available, and voice sounds play on the system default speaker.
- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on Update Now; choose "More info", then "Run anyway".
- **A certificate change that is not a public-CA renewal prompts every member.** Compare the new fingerprint with the server owner out of band before accepting.
- **There is no browser client yet.** The desktop app is the only supported client.

### Under the hood

- Several security hardening fixes.
- Releases are refused while the nightly upgrade rehearsal is red or older than 72 hours, every rehearsal drill phase now runs, and a release needs its row in `docs/STATUS.md`. The workflow lint and supply-chain scan are now required checks and also run weekly.
- One failing listener in the app can no longer reorder the updates that follow it.
- Self-hosting, contributor and architecture docs were rewritten in plain English and checked against the code. Client bundle budgets were raised for the new features.

## v2.2.0-beta.3

**OwnCord 2.2 beta 3** is the next step for the self-hosted chat app with channels, direct messages, voice and video, and file sharing. It adds click-to-watch for streams, GIF favorites and inline video playback, and fixes a long list of voice, scrolling and member-list problems.

It is still a **beta and a hobby project** — don't use it for anything sensitive. Update the server and the desktop app together; the server needs a restart to apply the update (new database table).

### Highlights

- **Click-to-watch streams**: someone else's screen share or camera waits behind a Watch stream button, and nothing of it is received until you click it.
- **GIF favorites**: star a GIF and send it again from the picker's new Favorites tab, on every device.
- **Videos play inline**: uploaded and pasted `.mov` and `.mp4` clips play in the message.
- **Member actions work behind a reverse proxy**: role changes, bans and force logouts no longer go through `/admin`.
- **Smoother chat and faster speaking rings**: history no longer jumps when you scroll, and speaking rings light as the voice is heard.

### Added

**Voice and video**

- Stream audio controls: a watched screen share has its own volume and mute on its tile.
- Your own avatar in the user panel at the bottom left shows the green speaking ring while you talk in voice.

**Messages & files**

- GIF favorites: star a GIF in the picker or on a GIF in a message, then open the Favorites tab to send it again (newest first). Favorites are stored on your server, follow you across devices, and are capped at 250.
- Uploaded or pasted `.mov` videos play inline like `.mp4`. A clip with no picture on your system plays as audio, and one it cannot decode shows the download with "Can't play this format".
- Clicking an author name, avatar or `@mention` in a message opens that person's profile card.

**Accounts & admin**

- A **Restart server** button on the admin panel's Server configuration page. It and Restart open one dialog that warns everyone is briefly disconnected, says how the server comes back, then waits and reloads the panel.
- Dashboard warning cards and the update notice have a dismiss (×). A dismissed notice stays hidden for that admin, in that browser, until the problem clears or changes, and a "dismissed, show" link brings them back.
- A Mark All as Read icon beside Invite in the server header whenever a channel or DM is unread.

### Changed

**Accounts & admin**

- **Member actions no longer need the admin network.** Changing a member's role, banning, unbanning and force-logging-out now work from outside `server.admin_allowed_cidrs`, and no longer go through `/admin`, so they work behind a reverse proxy that answers `/admin` with a web page. They accept only this server's own sessions and API tokens, with login, permission and rank checks only.
- The member list offers Change Role, Force Logout and Ban only on members below your rank, and the role menu lists only roles below your own, instead of offering actions the server would refuse.
- The Invite button shows only to members who can manage invites, and Copy on an invite gives a shareable `owncord://` link instead of the bare code.

**Voice and video**

- Someone else's screen share or camera no longer plays for everyone straight away; it shows as a tile with Watch stream, and nothing of it (its audio included) is received until you click it. Stop watching returns the tile to Watch stream.
- Speaking rings light about as the voice is heard, instead of 120-140 ms later, and no longer blink off between words. **For server owners:** a hand-managed `livekit.yaml` should copy the new audio block from `livekit.yaml.example` (`update_interval 100`).
- With enhanced noise suppression on, joining voice downloads the noise model once and reuses it.
- After a failed or refused voice join, the next join waits 2 s, doubling up to 30 s, and says so.

**Messages & files**

- Opening a channel full of new avatars and images, scrolling a long channel, and scrolling past paused GIFs are all lighter: the image cache is opened once, only rows coming into view are built, and GIFs are not re-downloaded as they leave the screen.

**Linux desktop**

- The .deb recommends the system packages that give you colour emoji, mp4 video playback and PipeWire cameras. The AppImage cannot use the host's codecs or camera plugins yet; only the emoji font works from the host.

### Fixed

**Messages & files**

- Scrolling through history no longer jumps: loading an older page, or scrolling through a long channel, no longer shifts the row you are reading.
- A link wrapped in `||spoiler||` no longer shows a link preview or inline image before you reveal it.
- Messages you watched arrive in the open channel no longer come back as "N new messages" after restarting the app.
- A long session with many linked images no longer keeps every one in memory; the image, link-preview and missing-image caches are bounded.
- On Linux, GIF picker previews and linked images no longer show as broken when the webview falls back to its slower internal message channel.
- Switching channels no longer resets the slow-mode countdown on the Send button.

**Voice and video**

- Voice participants in the sidebar show their profile picture instead of a solid circle.
- A DM call the server refuses no longer leaves you hearing the ringback for 30 seconds; calling an offline 1:1 contact says so at once.
- DM calls show an identity shield for each person, and a red (blocked) shield opens the prompt to review their new key.
- A DM call's timer counts from when the other person joined, so both sides show the same length.
- On Windows, the "is calling you" notification no longer stays in Action Center after the ring ends.
- Clicking a voice channel again while it was still connecting no longer cycles join and leave several times a second.
- A join that gave up while securing says the call could not be secured, instead of a raw "e2ee_timeout".
- A screen share watched in a pop-out window had no volume or mute controls; they are back.
- A High-quality screen share at 120 fps reached only about 40-50 fps; it now goes out as one layer, as Source does, and your own tile shows the rate actually sent.
- On Linux Wayland, 120 fps is disabled in the screen-share picker, with the reason, because capture stops at 60.
- On Windows, a popped-out stream or camera no longer leaves an empty black window behind.
- On Windows, Settings > Voice & Audio lists your devices by name again, and a saved device that is still plugged in no longer shows "(disconnected)".

**Desktop UI**

- A channel reorder the server rejects rolls back in the sidebar, with the "Failed to save channel order" message.
- When a reverse proxy answers a request with a web page instead of the API, the client says so instead of "Unexpected token '<'".

### Known issues

- **Not yet tested on a real machine:** the speaking ring across two machines; 120 fps screen share, which needs a 120 Hz or faster monitor on Windows; the restart dialog on a real server; `.mov` playback on Windows without the HEVC codec; and click-to-watch with two clients.
- **Linux camera with screen share:** the crash seen in beta 1 when both are on has not been retested. If the app closes without warning, send the support bundle.
- **Linux voice sounds play on the system default speaker**, because the desktop webview cannot route them to the device you picked.
- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on Update Now; choose "More info", then "Run anyway".
- **A certificate change that is not a public-CA renewal prompts every member.** Compare the new fingerprint with the server owner out of band before accepting.
- **There is no browser client yet.** The desktop app is the only supported client.

### Under the hood

- Eight fixes from a bug hunt of the desktop app's Rust backend, and a fix that keeps image bytes intact on the slower message channel.
- CI: a bounded Playwright install, a tighter guard on the Claude review workflow, and a flaky native-voice test steadied. Client bundle budgets were raised for the new features.
- New performance and Linux platform audits, and a CI flake audit, in the docs.

## v2.2.0-beta.2

**OwnCord 2.2 beta 2** is a fix-heavy follow-up to beta 1 for the self-hosted chat app with channels, direct messages, voice and video, and file sharing. It makes voice clearer and calls steadier, adds a Discord-style pop-out window for streams and cameras, and fixes a long list of Linux voice problems.

It is still a **beta and a hobby project** — don't use it for anything sensitive. Update the server and the desktop app together.

### Highlights

- **Clearer voice**: the robot-voice and chopped-quiet-mic problems are fixed, and the speaking ring lights up at normal speaking volume.
- **Pop-out window for streams and cameras**, like Discord's, with full screen.
- **Steadier DM calls**: rings arrive in order, cancel cleanly and no longer show a false "Missed call".
- **Screen share you can pick and trust**: a source picker on Windows, and a share that lowers quality on a weak link instead of freezing.
- **Linux voice** keeps working through odd audio devices, moderator mutes and quiet mics, and the Linux camera now captures at the resolution you picked.

### Added

**Voice and video**

- **Pop-out window**: Pop out opens a stream or camera in a window of its own that you can move, maximise or put in full screen (its own button, F or a double-click). Closing it, or Bring back on the tile, returns the stream to the grid. Linux gets Pop out for the first time.
- A screen and window picker when you share your screen on Windows.
- The camera defaults to 720p, and a 1080p camera also sends a 720p layer so viewers on slower links still get video.
- Screen-share audio is encoded for music instead of as a voice microphone.

### Changed

- The stream and camera hover preview in the voice sidebar is removed. The indicators and click-to-watch are unchanged.
- Per-user and output volume are capped at 100%, so joining a voice channel cannot fail on an out-of-range level.
- Linux: the camera is captured at the resolution of the preset you picked.
- The voice sidebar's channel categories reorder live when an admin moves them.
- Add Server creates your first saved profile on a fresh install.
- **For server owners:** `.html`, `.svg`, `.sh`, `.docm`, `.xlsm`, `.desktop` and `.command` uploads are refused by default (edit `upload.blocked_extensions` to allow them).
- **For server owners:** `plugins.directory` must be a folder that neither is nor holds your data, uploads or backups folder. In a container, `plugins.directory`, `tls.cert_file` and `tls.key_file` must all sit under the data folder, so move them before upgrading.
- **For server owners:** the generated LiveKit config (and `livekit.yaml.example`) detects speakers faster, which is what lights the speaking ring sooner. A hand-managed `livekit.yaml` needs the same change.
- Update checks fetch release files only from GitHub over https, redirects included.
- Adding a server whose address is already in your list is refused with a message; profiles you already have are left as they are.

### Fixed

**Voice**

- Robot-sounding or choppy voice: the input-sensitivity gate no longer chops quiet microphones.
- The "Secured" badge degrades on repeated decrypt failures even in short bursts; its grace window restarts only after a new key is installed.
- Rejoining voice no longer switches on the browser's voice isolation, which Settings never showed and could make a voice sound robotic; your saved microphone processing settings are applied every time.
- With the microphone set to Default, unplugging and replugging it moves the call back to the system default instead of staying on the device it fell back to.
- The speaking ring lights up at normal speaking volume.
- Screen share degrades instead of freezing on a weak link.
- A stalled voice connection that fails to resume now escalates to a full reconnect.
- Linux: audio devices open in any sample format at 48 kHz, the mic is republished after a moderator unmutes you, the server's voice-quality bitrate applies, and the sensitivity gate works on the native path.
- Voice sockets behind a reverse proxy are accepted when the origin names port `:443`.

**Direct-message calls**

- A call now rings the callee only after the caller's voice session is connected.
- A stale hang-up could cancel a new ring and show a false "Missed call"; call signals now arrive in order with voice events.
- A first-contact call tells the caller at once, and the callee is told if the caller hangs up early.
- A closed DM reopens on a ring, and a ring from someone who is not in the call is refused.
- Queued rings are dropped when you disconnect, and redialling has a little slack.
- In a group call where the caller leaves first, the ring now stops once the last person has left too, instead of ringing on into an empty call.
- Members who are offline no longer hold a ring open, so it ends once everyone who was online has declined.
- Camera and screen-share buttons now wait until the call has connected, instead of failing with "Join a voice channel first".
- Left alone in a 1:1 call after the other person leaves, you see `<name> left the call` with a Ring again button.

**Messages, servers and accounts**

- A reply's snippet refreshes when the original message is edited.
- The unread bar stays until you reach the real bottom, announces its count, and arrivals while scrolled away are counted.
- Typing a server address probes the server correctly, and a stale refusal error clears when you leave.
- Logout is time-limited, Cancel locks during recovery, and Settings stays open while a recovery key is requested.
- Opening a DM accepts a pending request; blocking someone revokes trust and unblocking clears old requests.
- A role with Manage Server but not Manage Channels now sees the channel list on the retention page and can add the first rule. Each member's own moderation history (warnings, timeouts, removals, bans) shows the newest 200 entries.
- Link and image previews have a fetch deadline and a length limit on image URLs.
- Uploads with padded or malformed trailing data now return 413 or 400 and leave no file behind.
- A failed avatar change now gives back its storage quota at once instead of holding it until the next cleanup.
- Replacing a timeout as someone who cannot moderate voice now releases the voice mute the old timeout held, instead of leaving it on.
- First-run setup waits its turn for password checks like sign-in does and says "try again later" when the server is busy, and the owner's setup login no longer shows as an unreviewed new login.
- Unblocking someone you had not blocked no longer clears an ignored Message Request, so their next message does not raise it again.
- Plugin HTTP responses are checked more strictly against their declared content type.
- Dragging files or images from your file manager onto OwnCord did nothing. They now attach to the message you are writing (desktop app and browser).
- Server hardening: stricter upload type checks, updater download hosts, TLS and plugin paths, push delivery, and failed-login counting.
- **GIFs and linked images load on Linux again**: the desktop client's security policy now allows the app's own internal channel on Linux, so image bytes reach the picker and message embeds intact.

**Support bundles**

- Support bundles keep the redacted detail of error events, and their wording and log writes are cleaner.
- Support bundles also hide names made only of punctuation and whole JSON lists or objects under identifying fields, and the preview no longer slows down on servers with thousands of similar names.

### Known issues

- **Not yet tested on a real machine:** the Windows screen-share picker, the pop-out window on Windows and Linux, and how Linux voice handles device changes.
- **Linux camera with screen share:** the crash seen in beta 1 when both are on has not been retested. If the app closes without warning, send the support bundle.
- **Linux voice sounds play on the system default speaker**, because the desktop webview cannot route them to the device you picked.
- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on Update Now; choose "More info", then "Run anyway".
- **A certificate change that is not a public-CA renewal prompts every member.** Compare the new fingerprint with the server owner out of band before accepting.
- **There is no browser client yet.** The desktop app is the only supported client.

### Under the hood

- Go toolchain 1.27.2 and `golang.org/x/net` 0.60.0; the auth and database coverage floors are restored.
- A large batch of new client tests: soak runs that hold media counters flat, stricter mocked end-to-end assertions, a console guard, and a tray menu mapping test.
- CI and repository guards are tighter: the npm audit gate, release gate, per-chunk size budgets, nightly mutation scores, and the Claude shell hook.
- Docs and plans are corrected, including data-lifecycle restore, operator guidance and Dependabot notes; no-mistakes review instructions were added.

## v2.2.0-beta.1

**OwnCord 2.2 beta 1** is the next public beta of OwnCord — a self-hosted chat app with channels, direct messages, voice and video, and file sharing, on a server you run yourself. It adds an unread bar that opens each channel where you left off, camera capture that keeps working while the window is hidden on Linux, voice sounds, and an admin page that edits almost every server setting. The Docker image now carries voice too, so one container is the whole server.

It is still a **beta and a hobby project** — try it if you are comfortable running a small server for a group of friends, and don't use it for anything sensitive. Update the server and the desktop app together.

### Highlights

- **Channels open at the NEW line**, with an unread bar and a counter on the jump-to-bottom button.
- **Linux camera that survives a hidden window**: captured natively, so screen sharing or minimizing no longer freezes it for everyone else.
- **Voice that sounds like a call**: ringback when you place a DM call, and short chimes for join, leave, mute and deafen.
- **Run the whole server from the admin panel**: every setting is explained, and almost all of them can be changed without editing `config.yaml`.
- **One Docker container for chat and voice**, plus a ready-made Unraid template.

### Added

**Messages and channels**

- An unread bar at the top of a channel says how many messages are new and since when; **Mark as read** clears it.
- The jump-to-bottom button counts new messages from other people while you are scrolled up.
- A reply to an old message shows a short snippet of the original, or "[message deleted]".
- `:` autocomplete uses the complete Discord emoji short-name table, so `:cry` is 😢 and `:sunglasses` is 😎.

**Voice and calls**

- A caller hears ringback while a DM call rings, and a toast reports "declined" or "No answer" if you are on another channel.
- Join, leave, mute and deafen play a short sound on the speaker you chose (Settings › Voice & Audio; on Linux they play on the system default speaker); turn them off under Settings › Notifications.
- Linux: the camera is captured in the app's native backend, and the camera list and self-view come from it.
- Linux: an empty camera list now names the missing GStreamer packages, and the `.deb` installs them for you.

**Desktop**

- Settings › Appearance has a **Time Format** choice, 12-hour or 24-hour.
- Trusting a new server certificate also asks in a native operating-system dialog showing the fingerprint.

**Admin and deployment**

- The owner-only **Server configuration** page edits almost every setting, applies it after a restart, and keeps secrets write-only. Risky changes ask for a typed confirmation.
- Each setting shows a plain-language name, a description, the recommended value and what changing it affects.
- The Docker image bundles LiveKit, so `docker run` serves chat and voice; voice uses UDP `7882` and TCP `7881`.
- An Unraid template is included (`deploy/unraid/owncord.xml`).

### Changed

- Voice media in the Docker image uses the single UDP port `7882` instead of the `50000-60000` range, so publish `-p 7882:7882/udp -p 7881:7881`. A compose file with a separate LiveKit must clear `OWNCORD_VOICE_LIVEKIT_BINARY` and set `OWNCORD_VOICE_UDP_PORT` to `0` for range mode (as the shipped `Server/docker-compose.yml` does) or to the same single port configured in LiveKit.
- Messages that arrive while the window is unfocused now count as unread for the channel you are viewing.
- Jumping to a message centres it, and a reply always shows who it quotes.
- Linux: a native crash now ends the client log with a line naming the signal and thread.
- The server spends less CPU delivering live events.

### Fixed

- Leaving a channel and returning keeps the history you had loaded, unless more new messages arrived than five pages of 100 can cover, in which case the oldest loaded rows are still dropped.
- A mention in another channel updates the taskbar and tray badge at once, and the badge no longer undercounts when a mention and a delete land together.
- A deleted mentioning message no longer updates the badge of someone who lost access to the channel.
- A certificate the client cannot verify now says so, instead of "Bad Gateway" or a dropped connection.
- A server counts as signed in only after it confirms the login, and saved credentials are read only for servers used this run.
- Desktop updates check the signed artifact's name against your system before installing.
- The `server.max_ws_connections` limit holds when many connections arrive at once.
- Closing Settings releases the last tab's memory.

### Known issues

- **Linux desktop:** the native camera is new and has not yet been checked on a real machine. Check it on your own setup, including with screen share on; the app can close without warning when both are on, and the new crash line is there to pin that down.
- **Linux voice sounds play on the system default speaker**, because the desktop webview cannot route them to the device you picked.
- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on Update Now; choose "More info", then "Run anyway".
- **A channel that opens at the NEW line with a backlog taller than the screen can miss unread counts.** Messages that arrive below the visible area may not be counted as unread if you leave before scrolling to the bottom.
- **A certificate change that is not a public-CA renewal prompts every member.** Compare the new fingerprint with the server owner out of band before accepting.
- **There is no browser client yet.** The desktop app is the only supported client.

### Under the hood

- Cached reply snippets, per-connection write timers and ordered mention-badge frames keep live delivery cheap and consistent.
- Certificate-trust dialogs load lazily to keep app startup within budget.
- Configuration copy for every setting ships with the server, and a test fails if a key lacks it.

## v2.1.0-beta.2

`v2.1.0-beta.1` was tagged but never published, so these notes ship as `v2.1.0-beta.2`.

**OwnCord 2.1 beta 2** is the third public beta of OwnCord — a self-hosted chat app with channels, direct messages, voice and video, and file sharing, on a server you run yourself. It is the largest release since the beta began: the full Unicode emoji set with remembered skin tones, whole-server search that pages through older results, an unread count on the taskbar and tray, notifications for incoming calls, a message list that updates in place instead of redrawing, and a server built to carry a large community through a restart. Existing `2.0.1-beta.1` servers and clients upgrade in place.

It is still a **beta and a hobby project** — try it if you are comfortable running a small server for a group of friends, and don't use it for anything sensitive.

### Highlights

- **The full Unicode emoji set**, with skin tones you pick and the app remembers, loaded only when you open the picker.
- **Search the whole server**, page through older results, and keep the panel open while you jump between hits.
- **Your unread count on the taskbar and tray**, so a mention or direct message is visible even when the window is not.
- **Incoming calls are noticed when the app is hidden**, and an unanswered ring reports a missed call.
- **A faster, steadier message list**: sending, reacting, editing, deleting, reconnecting or scrolling no longer redraws the whole channel.
- **A server built for a crowd**: after a restart, a large community reconnects without thrashing the database. The 1,000–2,000 online sizing is an estimate, not yet measured (see [Capacity](docs/capacity.md#sizing-for-10002000-online)).
- **Hardened by default**: the desktop can no longer read its own credential and pin files from the web page, and login bursts queue instead of failing.

### Added

**Messages and search**

- Search covers the whole server by default and keeps its panel open when you jump to a hit, with **Load more** for older results and an "in #channel" chip to narrow it.
- Search finds a half-typed last word of three or more characters; the search API can sort newest-first and page past the first 100 results.
- The search and Ctrl+K result lists keep the highlighted row on screen.
- The `@`-mention list ranks recent channel speakers first and matches display names as well as usernames.
- Large images are served as a cached 800-pixel preview; the full file loads only when you open it.
- A file upload shows a determinate progress bar instead of an indefinite spinner.

**Emoji**

- The picker and `:` autocomplete carry the full Unicode 15.1 set (about 1,900 emoji), including Travel, Activities and Flags groups.
- A skin-tone selector is remembered and applies to `:` autocomplete and reactions; Discord-style names such as `:thumbsup` work.
- The emoji list loads lazily the first time you use it, so it does not slow down starting the app.
- The picker is keyboard-friendly: Enter inserts the first match, the arrow keys move through the grid, and a category bar jumps to a group.

**Notifications and calls**

- The taskbar and tray show your unread count (mentions plus unread direct messages); KDE and Ubuntu use the launcher count.
- An incoming DM call raises a notification, flashes the taskbar and rings; after 30 seconds it reports **Missed call from …**, with a new **Incoming Call Sound** switch.
- Desktop notifications strip markdown and hide spoilered text, and clicking one opens that message — including from a Windows Action Center toast.
- Notifications for other channels are suppressed while the window is focused, and an attachment-only message reads "sent an attachment".

**Voice and calls**

- DM calls have their own call panel, with who is in the call, the call controls, and "Calling…", declined and unanswered states; a DM call's camera or screen share can be watched from the DM.
- Watching a stream is more like Discord: click a tile to watch it large, with a speaker ring, a per-stream volume slider and right-click options, and a tile can go full screen or pop out.
- The voice connection and transport-stats panels were redesigned to read at a glance, with upload/download tiles and loss- and jitter-aware quality.
- Voice can run on a single UDP port (`voice.udp_port`) instead of the 10,000-port range, for a restrictive firewall.
- Push-to-talk keeps sending briefly after you release the key (a configurable 0–2000 ms delay) so the end of a word is not clipped.
- On Linux, sharing your screen asks what to share first, with Screens and Applications tabs, thumbnails, a quality choice and a **Go Live** button.
- Settings › Voice & Audio is grouped into microphone, speakers, camera & screen share, and voice processing cards.

**Accounts, privacy and admin**

- The server owner chooses which file types may be uploaded (`upload.blocked_extensions` / `upload.allowed_extensions`); executables are always refused by content.
- The admin panel can issue a temporary ban (1 hour to 30 days) and pages through the whole pending-registration queue.
- Backups can be downloaded from the admin panel, owner-only, through a single-use link.
- The Dashboard has a **Connectivity check** card that runs the voice and connection report and shows the result.
- "Sign out everywhere", account recovery, a password change, a two-factor change and removing a session now revoke the account's API tokens and disconnect the affected device at once.
- A refused sign-up now says why in the server log (at WARN, tied to the request id); the public response is unchanged.

**Desktop app**

- Auto-idle follows keyboard and mouse input anywhere on the computer on Windows, GNOME (X11 and Wayland) and KDE on X11.
- Alt+↑/↓ steps between channels and Alt+Shift+↑/↓ between unread channels.
- Incoming DM calls notify and report missed calls (see Notifications), and Settings shows your uploaded avatar and fetches its data only when you open it.

**Server and platform**

- The server raises its open-file limit at boot and warns when it is too low for the configured online count.
- IPv6 clients share per-address limits across their /64.
- The read-only database connection pool defaults to `max(8, 2× CPU)`.

### Changed

- The app hands off to the server about 0.8 s sooner after signing in; the fixed "Connected!" hold is gone.
- Repeat REST calls and server image fetches reuse one idle connection, and requests leave immediately instead of waiting for the OS to batch them.
- Server refusals read as plain sentences ("Incorrect username or password.") instead of raw lower-case codes.
- A registration held for approval is a neutral notice, not a red error, and an unreachable server shows plain copy instead of a raw transport string.
- "Reconnecting…" clears as soon as the network or the screen comes back, rather than waiting out the retry timer.
- A crowd signing in together now queues for up to 10 seconds (answering `AUTH_BUSY` with `Retry-After`) instead of most being refused; the login form retries by itself.
- The Invite Manager names each invite's creator and hides expired or revoked codes.
- Duplicate channel names are refused with a clear message.
- Message times roll over to "Yesterday at" at midnight, and system notices use the same 12-hour clock.
- Slow mode no longer locks the composer; you can keep typing and only Send is held back.
- Unread badges read "99+" from 100 upward, and the server counts large unread channels faster.
- Status dots use the design tokens, so the offline grey is the same everywhere.
- The DM list is in recency order and shows each conversation's last message and time; leaving a group DM asks first.
- Messages in other channels no longer pop up while the window is focused; the chime still plays and unread badges are unchanged.
- Settings › Logs is now **Diagnostics & logs**, opening with one summary line and the checks as a row of steps.
- The connection-quality readout counts packet loss and jitter, and the detailed stats pane opens only when you ask.

### Fixed

**Connection and session**

- **A server update, backup restore or restart no longer signs everyone out**: the client counts down, reconnects and returns to the channel it was in, and a voice call comes back within ten minutes.
- **A dead connection no longer stays open for up to two minutes** leaving the user showing online; the server pings every 25 seconds and closes a silent peer within about 50 seconds.
- **A half-open connection no longer stays "connected" forever**: the client treats a minute without any server frame as a dead link and redials.
- **Waking a sleeping laptop now probes at once and redials within about 15 seconds**, instead of showing Connected while nothing arrives.
- **A short network blip no longer ends a voice call** — the server holds your place for 15 seconds — and waking a laptop no longer silently takes over another computer's call.
- **An auto-login to a server that is down no longer sits on "Auto-connecting…" forever**; the first connection has a 20-second deadline, then returns to login with a "Waiting for <server>… Cancel" option and keeps checking.
- **A rejected two-factor code now shows the error inside the code card**, where the opaque overlay no longer hides it.
- **Saved servers, logins and trusted certificates survive a crash mid-save**, with atomic writes and a `.corrupt-<time>` copy that fails closed for pins.
- **A locked-out username can still be signed in from an address that recently signed in**, so a flood from elsewhere cannot lock you out of your own account.

**Messages and files**

- **A reconnect after a server restart no longer drops messages** posted in the channel you were reading, and it keeps your loaded history and scroll position.
- **The app opens on the channel you were last reading** and no longer clears another channel's unread badge on launch.
- **Fast scrolling never leaves the message list blank**, and older history loads about two screens before the top without moving your position.
- **Returning to a channel is instant and quiet**, and only the changed rows are redrawn for a reaction, edit, delete, sent message, timeout or role change.
- **A pin or unpin now reaches everyone**, and the pinned list is newest-pinned first; a pin, profile delete or invite action no longer leaves stale data behind.
- **An edit no longer discards a draft or reply**, a failed attachment or download now says so, and removing an attachment cancels its upload.
- **Link previews no longer make a message jump**, and a failed preview names the host once.
- **Clearing or shortening a search no longer repopulates old results**, and **Enter no longer sends a half-finished word** in Japanese, Chinese or Korean input.
- **Deleting a message asks first** (Shift-click deletes at once), and Pin is offered only where it will work.
- **Editing or deleting a message no longer claims success while offline**; success is confirmed by the server's echo.
- Error toasts stay until dismissed and coalesce duplicates, and Message Requests show the right time for everyone.
- **A "X is typing…" indicator clears the moment their message arrives**, and the typing strip no longer shifts the chat.
- **Attachments follow the server's real upload limit**, and a failed upload shows one error.
- Pin/profile/invite stale data (above), and a DM mention badge no longer disappears when the client reloads its DM list over REST.

**Voice and calls**

- **A long voice drop resumes** instead of ejecting you; the client keeps retrying for up to five minutes, and a quick service restart rejoins the call.
- **A voice call survives a LiveKit restart**, and the once-a-minute voice check now covers every room the media server has open.
- **Your microphone never goes out unprocessed**: sensitivity, volume and noise suppression live inside the mic track, so a reconnect or device change cannot leak raw audio, and mouse clicks no longer come through after a reconnect.
- **Push-to-talk no longer reopens the microphone on every press**, and on Linux it stays open; the mic button now reflects your own mute rather than the PTT gate.
- **Changing echo cancellation, noise suppression or gain no longer moves you to the default microphone**, and an unplugged device is remembered and switched back to on replug.
- **On Linux, a call recovers from a suspend or a sound-server restart**, and a screen share that never produces a frame gives up with an error instead of hanging.
- **Enhanced Noise Suppression now actually runs** the modern audio-worklet path, uses the current model against clicks and keyboard noise, and no longer drops you to listen-only when it fails to start.
- The sensitivity meter runs the call's own processing, the gate no longer eats the first syllable, and undeafening a member restores their audio.
- **A voice join is refused instead of minting a dead token when the media server is unreachable**, and joining a non-DM voice channel now also requires Read Messages.
- **The "Secured" badge recovers** after a brief key-delivery stall, and a changed participant key is accepted automatically with a dismissible notice.
- **The "Call" action in a member's profile now works**, an unanswered DM call no longer shows the absent callee's tile, and watching a stream is no longer a dead end.
- **The mic button, deafen and screen-share states read correctly**: a deafened member shows one icon, a cancelled screen-share picker is silent, and the Linux connection readout no longer shows a false "excellent".
- Linux desktop voice works again against a server on the same Docker host and against servers older than v2.0.0-beta.1.
- Camera-heavy calls use less bandwidth while the grid is closed or a tile is a thumbnail.

**Accounts and admin**

- **An invite code is accepted however it is pasted** — trimmed, lower-cased, or pulled out of an `owncord://invite/…` link.
- **Settings refuse values the setup wizard would refuse**, and duplicate channel names are refused with a clear message.
- **Overturning an appeal now needs the authority the reversal itself needs**, and a moderator's timeout request can no longer be silently shortened.
- **A timeout now also covers new DMs, group DMs, call rings, DM pins and custom status.**
- **Setting a custom status while timed out no longer leaves you showing a status nobody else sees.** The app applied and saved the new text straight away, but a timeout refuses it and the server broadcasts nothing, so only you saw it until a reconnect. The previous status and text are now restored in the app, and the usual timeout notice appears.
- **The admin panel no longer discards unsaved edits silently**; dialogs, the Settings form and the channel-access drawer ask first, and the update and restore dialogs stay open while their work runs.
- **The admin Dashboard no longer slows as the audit log grows**, and its nav badges refresh when you return to the tab.
- **Two manual backups in the same second no longer collide**, taking a backup no longer freezes the server's writes, and the full archive streams through a short-lived link.
- The audit log's Export CSV and Copy page no longer hand a spreadsheet a formula.
- Behind a reverse proxy, the log and audit trail now name the real client, and proxies that append their own `X-Forwarded-For` line are read correctly.
- The server warns whenever `trusted_proxies` is empty and the admin allowlist is on, and several server responses now tell the truth (negative invite limits refused, a truncated pin list reported, "already deleted" matching over WebSocket and REST).
- The admin panel's ban, pending, backup and settings paths were completed (see Added), and LiveKit's health and logs are now reported (below).

**Desktop and install**

- **The desktop webview can no longer read the app's credential and pin files**; its file access is limited to the log folder, and credential and identity commands refuse a host other than the active session's.
- **An avatar can no longer point at an arbitrary path on the server**, closing a token-leak vector.
- **A Windows server started from a console now restarts in that same window**, and the desktop client installs only an update built for the running system and signed for the offered version.
- The tray's status menu and the app now use the same word for "Invisible".
- Every channel is visible on a first login to a server with a long member list, and the member list section can be collapsed and the member picker driven from the keyboard.

### Known issues

- **Mentions in channels you are not viewing do not update the taskbar or tray badge live yet.** The count catches up when you open the channel or the app receives a fresh unread update.
- **Incoming-call notification clicks on Windows, and Linux voice device selection, still await a real-machine check.** Both are covered by automated tests but want a hands-on pass before they are called settled.
- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on Update Now; choose "More info", then "Run anyway". Code signing stays declined for the beta.
- **A certificate change that is not a public-CA renewal still prompts every member.** A rotated self-signed or private-CA certificate, or any certificate on an IP-address server, shows "Certificate Changed"; compare the new fingerprint with the server owner out of band before accepting.
- **There is no browser client yet.** The desktop app is the only supported client; the browser adapter is post-beta work.
- **ARM64 server upgrades are not rehearsed.** ARM64 assets are lifecycle-checked, but there is no published ARM64 beta to upgrade _from_ yet.
- **An owner locked out without a recovery kit still has no self-service fix.** The setup wizard offers to generate one at first run, and one can be enrolled any time from the desktop client; without one, restore `data/` from your archive and re-run setup.

### Under the hood

- **A restart with a large community online no longer thrashes the server.** Presence is coalesced into one update per 0.3 s, session keep-alives and connect/disconnect stamps are batched, reconnects are spread over up to 30 s, and concurrent clients share one member-list read, so a reconnect herd no longer overflows queues or blocks message sends. `GET /api/v1/metrics` gains `backpressure_presence_drops`.
- **A burst of mentions no longer spawns a goroutine and a write per message.** One bounded worker collects a short window and writes them per channel in one transaction.
- **The hourly replay-event cleanup now deletes in 5,000-row chunks**, the read pool defaults to `max(8, 2× CPU)`, and a 1,000–2,000 online scale load profile was added to the capacity harness.
- **WebSocket upgrades are limited per address before sign-in**, and pre-auth frames are capped at 8 KiB.
- **The desktop REST tunnel reuses connections and sets `TCP_NODELAY`**, and a voice session no longer waits behind the previous call's teardown or holds a closed Settings copy in memory.
- The desktop writes its JSON stores atomically and keeps two previous log files; the app's own log and OS/webview info ride in the support bundle.
- Release notes are written for users; `release.yml` copies this section verbatim onto the GitHub release page.

## v2.0.1-beta.1

**OwnCord 2.0.1 beta 1** is the second public beta of OwnCord — a self-hosted chat app with channels, direct messages, voice and video, and file sharing, on a server you run yourself. It hardens the rough edges of the first beta: a server update, backup restore or restart no longer signs everyone out, voice survives a network blip or a media-server restart, a laptop waking no longer takes over your desktop call, routine certificate renewals stop prompting, and the admin panel now answers before you dig. Existing `2.0.0-beta.1` servers and clients upgrade in place. It is still a beta and a hobby project — try it if you are comfortable running a small server for a group of friends, and don't use it for anything sensitive.

### Highlights

- **Updates, restores, restarts and dropped links no longer sign you out.** The desktop client counts down, reconnects on its own, returns to the channel it was in and rejoins voice once the server is back — including after an update, a backup restore or first-run setup.
- **Voice recovers instead of dropping.** A Wi-Fi roam, a sleeping laptop or a restart of the media server keeps you in the call, media can run over a single UDP port, and a user whose media path died no longer holds a seat.
- **Your keyboard and your notifications are yours.** Global Mute/Deafen work while OwnCord is in the background and are now rebindable; the notification level (All / Mentions only / Nothing) is set per server, a burst folds into one popup, and clicking a popup opens the message.
- **Calls look and feel better.** DM calls get their own panel with ringing and join states, a stream can be watched large, full screen or popped out, and a changed participant security key no longer blocks you.
- **The admin panel answers first.** It gained an Invites page with redemption history, a Running configuration view, a 15-minute debug log level, a pre-migration safety backup, an offline restore command and a one-zip full archive download.
- **Certificate renewals from a public CA no longer prompt.** Any other certificate change still does, now with clearer words on how to check it.

### Added

- **A refused sign-up now says why in the server log.** An unknown, revoked, used-up or expired invite, an empty invite while the server requires one, and a taken username all answer with the same "invalid invite or credentials" so the response reveals nothing — which left an operator unable to tell a dead invite from a real fault. The server now logs the specific cause at WARN, tied to the request id; the invite code and password are never logged. The public response is unchanged.
- **Half-written messages are no longer lost when you switch channels.** Each channel keeps its own draft — the text, the reply you had selected and any files you had staged — and restores it when you come back. And when the connection drops or slow mode gates the composer, the textarea is locked rather than disabled, so your caret stays exactly where you left it, and pressing Send says why it is blocked. An unfinished edit is not kept, and a file staged more than about 50 minutes ago must be attached again.
- **`@`-mentions and search results now show display names.** Typing `@Ali` used to find only usernames, so it missed a member displayed as Alice; the mention list now matches display names too and shows each member's display name with their `@username` beside it, and search results show the author the same way.
- **A file upload now shows its progress instead of an indefinite spinner.** The chip on each attachment fills as the bytes move, so a large file on a slow connection no longer looks stuck. Until the transfer reports its first byte the bar is indeterminate, as before.
- **The global Mute and Deafen shortcuts are now rebindable.** They shipped fixed as Ctrl+Shift+M / Ctrl+Shift+D, so anyone whose game or another app already owned that combination could not use them. Settings → Keybinds now has a Global Shortcuts section that captures Ctrl+Shift plus a letter, digit, function key, Space or navigation key (Escape cancels the capture, Tab moves on), rejects a combination already used by the other action or by the in-app Toggle Camera (Ctrl+Shift+V), and applies the change immediately — the running poller picks up the new keys without a restart. The choice is remembered per device. The section is hidden where global keys cannot fire (macOS and Wayland), where the tray items and the in-app shortcuts still work; on Linux/X11 the global keys still use the key positions of a US layout.
- **Voice can now run on a single UDP port.** By default LiveKit sends media across the 10,000-port UDP range `50000-60000`, which is awkward on a restrictive firewall or a router with a small port-forwarding table. Setting `voice.udp_port` (for example `7882`) makes OwnCord write LiveKit's single-port `udp_port` into the generated `livekit.yaml` instead, so you forward one UDP port. `0` (the default) keeps the range, so nothing changes on an existing install; the reachability report and the "joins but no audio" guidance name whichever form you chose. On the Docker stack, edit `livekit.yaml` and `docker-compose.yml` directly (the example shows how).
- **Mute and Deafen now work while OwnCord is in the background.** Ctrl+M and Ctrl+D fire only with the window focused, so anyone in a call with a game or another app in front had to switch windows to mute. Ctrl+Shift+M and Ctrl+Shift+D now mute and deafen whether or not OwnCord is focused, on Windows and on Linux/X11 (exactly those keys — with Alt or Win/Super also held they are left to the other app; on Linux/X11 they use the key positions of a US layout), and the tray menu gains Mute / Unmute and Deafen / Undeafen items that work everywhere. On a Wayland desktop the global keys are not available yet, even with XWayland (the desktop portal API is not wired); Settings says so, and the tray items still work.
- **DM calls have their own call panel.** A call used to show only as the small voice bar above your name. The DM now shows who is in the call, who is speaking and the call controls, with the chat still usable below; the caller sees "Calling…", is told when the call is declined or not answered and can ring again; a ringing DM you have open is answered right there; and a call you are not in shows a Join button. The DM list marks a DM with a live call, and the voice bar's call name opens the DM.
- **A screen share or camera in a DM call can now be seen from the DM.** It used to be reachable only for your own camera, which then covered the whole chat. The call panel now shows every stream, with a tile for each person without a camera, and the chat stays usable below; your own camera or screen share shows there while the call is still ringing too. Collapsed, the panel stays collapsed until you expand it.
- **Watching a stream is more like Discord.** Click a tile (or press Enter) to watch it large, with the rest in a strip and Back to grid to return. Screen shares show a LIVE badge, the person speaking gets a ring, and each stream's volume slider says whose it is and shows its level. Right-click a tile (or press Shift+F10) for separate stream and voice volumes, Mute stream and Stop watching; your own screen share shows what is going out, with Stop sharing and Hide preview. In a DM call, watching a stream stays inside the call panel with the chat still below it.
- **Streams can go full screen or pop out.** A tile has Full screen (also F, or a double-click), which fills the monitor and keeps mute, deafen and leave at hand, and Pop out, which opens it in a picture-in-picture window where the system supports it. The stream you are watching shows its resolution and frame rate; click it for bitrate, codec and packet loss.
- **The admin panel now shows whether LiveKit is healthy.** Nothing in Attention, Diagnostics or health reported it, so "voice doesn't work" meant reading the server's stdout by hand. A supervised LiveKit that is down now warns, one whose crashes stopped its restarts is critical, and an external LiveKit is health-probed; the restart count is in the support bundle too.
- **LiveKit's own output now goes to the server log.** Its ICE, port and key errors were written straight to the process's stdout, so the admin live log and the support bundle never saw them; each line is now logged with a `livekit` source.
- **A voice join that fails now records where it failed.** The voice diagnostics in Settings > Diagnostics & logs (and the exported support bundle) used to show only that there was no room; they now carry a timeline per join attempt — the stage it reached, whether the LiveKit address was used directly or tunnelled, how many connect tries it made, and how long each phase took — plus the connection self-test's result and a count of receive-side decrypt failures. "Voice won't connect" reports can be read instead of guessed at.
- **On Linux, sharing your screen now asks what to share first.** Picking the monitor or app window used to open a bare list of cards; it is now a proper "Share your screen" dialog with Screens and Applications tabs, a thumbnail of each source, a per-share quality choice and a Go Live button. Nothing is captured until you press Go Live. On Wayland, where the desktop portal owns the source choice, the dialog covers only the quality setting before the portal opens. A Linux screen share still carries no audio; the dialog says so.
- **The admin Settings page shows the running configuration, and the log level is adjustable for a while.** Settings now carries a **Running configuration** card with the effective values an owner otherwise reads out of `config.yaml` — port, TLS mode and domain, upload and per-user quotas, voice quality and URL, max connections, disk headroom, backup directory, log level, retention windows, and whether the GIF key and GitHub token are set. Secrets are shown only as "configured", never their value, and the backup directory, TLS domain and voice URL are shown only to an administrator. On the Logs page an administrator can switch the server to **debug** logging for 15 minutes; the switch shows the level the server is actually running, and it reverts to the configured level on its own, so a forgotten boost cannot quietly grow the logs. Turning it on or off is recorded in the audit log.
- **A server update can no longer move the database schema without a safety copy.** A routine upgrade — including a Docker `docker compose pull` — used to apply new migrations with nothing to roll back to. The server now takes a verified database backup before it applies any pending migration, named `pre_migrate_<first-migration>.db` in the backup directory (suffixed `_2`, `_3`, … rather than overwriting an earlier copy), and refuses to start if it cannot. It is kept out of retention pruning like the pre-restore copies.
- **The Dashboard shows the certificate fingerprint in every TLS mode.** In `acme` mode it appears after the first HTTPS connection and follows each renewal; with `tls.mode: "off"` behind a reverse proxy, the card gives the `openssl` command that reads the fingerprint members see. Before, both modes showed nothing.
- **The attention panel warns before the TLS certificate expires.** A new **TLS certificate** check warns three weeks before a self-signed or manual certificate expires and turns critical in the last week. A Let's Encrypt certificate warns only once its renewal is overdue (20 days before expiry for today's 90-day certificates, closer to expiry for shorter lifetimes), so a failing renewal or a two-year self-signed certificate running out no longer arrives as a surprise, and a healthy renewal never raises one.
- **Denying a registration asks first.** Approve and Deny sat next to each other and Deny was one click, permanent and silent; the applicant's row is anonymised and cannot be approved afterwards. Deny now opens a confirmation naming the applicant and saying the decision is final.
- **The setup wizard now hands the owner a recovery kit.** A lockout with no kit was the one failure an owner could not fix from inside the server, and the wizard offered no way to prepare for it. The first-run wizard now generates a recovery kit for the owner account and shows it once on the finish step; only its verifier is stored. It is on by default and can be turned off.
- **A server that will not boot can have its database restored without the admin panel.** The only in-product restore needed a running server, so a failed migration or a corrupt database locked an operator out of the very command that would fix it. `chatserver restore --force <file>` now verifies a backup, takes a `pre_restore_*` safety copy and puts it back offline; it refuses unless given `--force` and stops if the server is still running.
- **The owner can now download one archive that is everything a restore needs.** A database backup alone misses uploads, the key files and `config.yaml`, so a restore from one was never complete. **Download full archive** on the Backups & restore page returns a single zip with all of it: the database as a consistent snapshot, the whole data directory, and `config.yaml`. Owner-only.
- **`GET /api/v1/metrics` now reports broadcast latency, per-phase voice join time, dispatch-queue depth, the worst seqMu hold and per-channel message sheds** — figures that previously existed only in an OpenTelemetry build nobody ships, so an operator could not tell a slow server from a slow network. All are in every build, and all but the voice join phases are also in the support bundle's `health.json`.
- A channel frame dropped by the per-channel rate limiter is now counted (`topic_sheds_total`) and raised in the admin Attention panel, so a busy channel's lost frames are visible instead of silent. When the dropped frame carried message content, every client at or behind it reloads on its next reconnect, so the message is recovered from the database instead of being silently missed. The same recovery applies when a full hub-wide broadcast queue drops a message.
- **The admin panel now has an Invites page, and every redemption is recorded.** The setup finish screen said "create more invites later in the admin panel", but the panel had no invite page — invites existed only in the desktop client, and the server never recorded who redeemed a code, so a leaked invite could not be traced. The panel's new **Invites** page creates codes with an optional use limit and expiry, copies them, revokes them, and shows a **Redeemed by** history per code naming each account and when it redeemed. A code's history survives that account being erased (the row keeps the time, the name is gone). The setup invite's own 5-use / 24-hour limit is now stated where it is handed out.
- **The deployment docs now say how to monitor voice.** `/health` checks the hub, database and disk but not LiveKit, so a monitor watching only `/health` stayed green while voice was down. The guide now tells an operator to poll `GET /api/v1/livekit/health` alongside it, names the allowlist that gates it, and notes there is no built-in watchdog (the binary does not implement `sd_notify`).
- **A server that was killed or crashed now says so on the next start.** The Dashboard's attention panel gains a "Last server exit" signal: it warns when the previous run did not shut down cleanly and names when that run started and the last panic it recovered, so an unexplained restart is visible instead of silent. A normal restart or update clears it. On Windows specifically, a nil-pointer or invalid-address crash during a request or WebSocket message now exits for the supervisor to restart rather than running on possibly damaged memory (a Go runtime limitation); every other panic is still recovered as before.
- **The admin panel's address bar now names the page you are on.** Moving between sections used to leave the URL at `/admin`, so a reload or a copied link always returned to the dashboard and the back button left the panel entirely. Each section now sets its `#id` (`/admin#audit`), the back and forward buttons move between the sections you visited, and a link still opens the section it names. Leaving a page — by a click or the back button — while the Settings form or a dialog holds unsaved edits asks first, and declining keeps you where you were.
- **A support bundle keeps the warnings that matter.** Its log timeline held the last 200 records at any level, so an ordinary run of info messages could push a failure out of the bundle before you exported it. Warnings and errors are now kept in preference to lower levels.
- **Failures in a support bundle now name themselves.** Almost every warning or error in the bundle's log summary was reported as a generic `log_event`, so a reader could see that something failed but not what. Every warn/error message the server's own code logs now maps to a fixed event code, and a test fails the build when a new server failure log is added without one; messages from third-party libraries still appear as `log_event`. No message text or request value is exported — the code comes from the fixed message only. The supervised LiveKit's own output is now logged as `livekit companion output` entries with the original text in a `line` attribute (`component=livekit`), no longer as `livekit: ` lines — search for those instead.
- **The desktop client's own log now survives long enough to explain a problem.** It used to delete itself each time it reached ten megabytes; the two previous files are now kept beside it. A crash is written to the log with a backtrace, a window that never finishes loading leaves a `frontend not ready` line after 30 seconds, and the tray icon gains **Open Log Folder** so the log is reachable even when the window is blank.
- **The exported support bundle now carries the desktop app's own log too.** It held only the webview's log, so an update or a Linux voice problem arrived without the file that explains it. The bundle also records your OS and webview; it still makes no server call.
- **You choose how much a server may interrupt you.** Settings › Notifications gains a Notification level — All, Mentions only or Nothing — and, while you are connected, a per-server override beside it. New installs start at Mentions only, so a busy channel no longer pings you for every message; an install that already has OwnCord settings or saved state from before this release keeps its current All behaviour. Nothing silences the popup, the chime and the taskbar flash together, including for a mention, which a channel mute never did.
- **A burst of messages is now one popup, not twenty.** Messages arriving in the same channel within a few seconds fold into the single alert already shown, so a fast conversation — in a channel or a direct message — no longer stacks notifications. A message that mentions you always gets its own alert.
- **On Windows, the update banner now warns before Update Now that SmartScreen will show "Windows protected your PC".** The installer is not code-signed, so the prompt came as a surprise; the banner now says it is expected and to choose **More info**, then **Run anyway**.

### Changed

- **Server refusals now read as plain sentences.** A wrong password, a missing permission or a full storage quota used to surface the server's raw lower-case text ("invalid credentials", "missing CONNECT_VOICE permission"). The client now shows fixed, capitalised copy for the common refusal codes — "Incorrect username or password.", "You don't have permission to do that.", "Your storage is full — delete files or ask a server admin." — and capitalises the server's own message for any code without one.
- **The connect-page latency badge is now labelled "response time".** It times one REST call through the desktop's TLS tunnel, which opens a fresh connection and handshake per request — about three times the network round-trip — so calling it a "ping" set the wrong expectation. The number and its colours are unchanged.
- **Routine Let's Encrypt and reverse-proxy renewals no longer prompt.** When the certificate you accepted was publicly valid for the server's domain and its renewal is too, the desktop client now re-pins it silently instead of showing "Certificate Changed" every couple of months. Self-signed certificates, IP-address servers and any certificate that is not publicly valid still prompt on every change. On a server you already trust, the first connection after updating records this, so the next renewal is the first one that is silent.
- **The "Certificate Changed" prompt now says how to check it.** It used to say only that the change "could indicate a security issue". It now explains that routine renewals from public certificate authorities no longer prompt, so a change deserves extra care, and tells you to get the current fingerprint from the server owner through another channel and accept only if it matches.
- **A dynamic public IP no longer needs a config edit to recover voice.** The docs said to pin `voice.node_ip` to the public address; when the address later changed, calls connected and then carried no audio because the ICE candidate named an address no longer yours. The port-forwarding guide, the server's start-up warning and reachability report now say to leave `node_ip` empty so LiveKit auto-detects the address when it starts (a restart after an IP change picks up the new one), the Docker `livekit.yaml.example` now uses `use_external_ip: true` instead of a pinned `node_ip`, and the Tailscale guide explains the one case where `node_ip` **is** needed (a tailnet-only host, set to the `100.x` address).
- **The admin dashboard now opens with the answer.** It used to show a 19-row table of every health signal, most reading Healthy or Unknown; it now leads with one line — "Everything is running normally" or "1 problem needs your attention" — then a card per active warning with what to do. Every check sits under **All health checks**, open only when something needs attention (a check that can't be measured shows as a grey "not measured" count), with the maintenance jobs folded into one row. The stat cards are smaller and the certificate fingerprint is behind a disclosure.
- **Message retention says the policy in words.** The page opened on a `0` in a number box with the rule in fine print and a table of identical rows; it now reads "Messages are kept forever" or "Messages are deleted after 90 days", with how many channels follow it. The number sits behind **Change…**, together with what the next sweep deletes, and **Channel exceptions** lists only channels with their own rule, the full list (where a channel gets its own rule) behind **Show all N channels**. Every change still previews what it would delete before you confirm.
- **The admin Channels list looks like the channel list members see.** Channels are grouped under their category, the type is an icon beside the name instead of a column, the always-green "Archived: No" column is gone (an archived channel gets an Archived badge), and the lock button is named "Who can see".
- **Server logs are easier to scan.** Each line printed its raw JSON attributes, wrapping every request over two lines; a request now reads `GET /admin/api/channels · 200 · 3 ms` (the status coloured by class, the number always shown), other lines show `key=value` chips, and everything the line logged is one click away under **details**. Search, Copy and the level filters still work on the raw text. The connection state moves to the start of the toolbar, and a level switched off is struck through.
- **Admin pages answer first and stop showing empty tables.** Backups & restore opens with when the last backup was taken and whether automatic backups run; Updates is one line ("You are on the latest version" or "v2.0.0 is available", with **Update now…**) and writes a dev build as `dev`, not `vdev`; API tokens, Plugins and Emoji show a short explanation or one line instead of an empty table. In Settings, **Who can join** is four cards (Closed, Invite-only, Approval, Open) that each say what they mean, and Approval links to Members › Pending.
- **The audit log reads in plain words.** Rows showed raw codes such as `user_register user #4`; each now reads as a sentence ("dave joined the server", "alice created channel #7") under Today / Yesterday headings, with the code kept in the row's tooltip, the action filter, Copy page and Export CSV. Sign-in and connection events, which buried everything else on a quiet server, are hidden until you turn on the new **Sign-ins** filter. The dashboard's Recent activity uses the same sentences.
- The sidebar's Invite, Audit Log and Moderation buttons wrapped unevenly onto two rows under the server name — they are now one quiet row of icon buttons beside it, each with a tooltip.
- Settings no longer paints every action in the accent colour: routine actions (clear a cache, reset consent, clear a push-to-talk key) are now quieter secondary buttons, and **Clear All Cache & Restart** is marked as destructive in red. The empty **Debug** heading under Advanced no longer shows in release builds.
- **Settings › Logs is now Diagnostics & logs, and it answers first.** The connection test opens with one line ("Everything tested is working" or "2 problems found") and shows the checks left to right as one row of steps with status icons; the failing (or picked) step's detail sits below the row. The support bundle has its own Get help card, and the raw client logs and voice engine state sit behind collapsible sections whose headers show the entry, warning and error counts.
- **Settings › Account leads with a Security card.** Two-factor, recovery kit, password and signed-in devices each get one row with a status icon and words ("Disabled — anyone with your password can sign in"), and the card counts the recommended steps left. The change-password form and the device list open on demand, sign-out and other destructive buttons stay quiet until you confirm them, Status is one "Show me as" select, and account deletion sits in a closed "Delete account" section at the bottom. Avatar, display name, about and username now open together from one **Edit profile** button on the profile card.
- Settings › Accessibility groups its switches under Motion, Readability and Chat: Sync with OS sits under Reduce Motion and says whether your system is asking for less motion right now, and a Text size line shows the size Large Font gives you. Settings › Notifications shows the system permission as one word (Allowed, Blocked, Unknown or Unavailable) with a fix only when one is needed, and while notifications are blocked the Desktop Notifications switch is dimmed with the reason.
- Settings › Safety opens with your standing ("Your account is in good standing" or "1 active restriction"), keeps every section heading at one level (My reports no longer looks like a separate page), folds the appeal rules into "How appeals work", and shows an empty history as one line.
- Settings › Voice & Audio is four cards: Microphone (with a Hearing you / No input pill and the sensitivity value in numbers), Speakers, Camera & screen share (the preview says Camera off instead of showing an empty box), and Voice processing, with Enhanced Noise Suppression nested under Noise Suppression.
- The quick-start and deployment docs no longer tell Docker owners to set `voice.livekit_url` and `voice.auto_download_livekit` by hand, and the build-from-source examples show `dev` instead of the stale `1.2.0-alpha.4`. The quick start now warns about the one-time browser certificate prompt on `/admin` before the wizard.

### Fixed

- **An invite code is accepted however it is pasted.** Codes are lower-case hex and the server matches them exactly, so a code pasted in capitals or a pasted `owncord://invite/<code>` link used to be refused with the same opaque error. The register form now trims and lower-cases the code and pulls the code out of a pasted OwnCord invite link.
- **A server update, backup restore or restart no longer signs everyone out.** The desktop client counts down, reconnects on its own and returns to the channel it was in. A voice call now comes back too after an update, backup restore or setup: whoever was in a voice channel or a DM call is rejoined automatically once the server is up within ten minutes, unless they were kicked, moved, banned or had left.
- **A dead connection no longer stays open on the server for up to two minutes, leaving the user showing online.** The server now pings each connection every 25 seconds and closes one that stops answering within about 50 seconds.
- **A half-open connection no longer stays "connected" forever.** When the network path drops silently — a firewall change, a lost Wi-Fi hop — the client used to keep showing Connected while sends vanished. It now treats a minute without any server frame as a dead link, shows Reconnecting and dials again.
- **Waking a sleeping laptop no longer leaves the app looking Connected for up to a minute.** After a brief freeze the client only noticed a dead socket on its next heartbeat or the 60-second silence deadline, so it could show Connected while nothing was arriving. It now probes the moment it notices the wake (a heartbeat that fired long overdue), the screen comes back or the network returns, and redials within about 15 seconds when the server does not answer.
- **A short network blip no longer ends your voice call.** A Wi-Fi roam, a VPN reconnect or a laptop waking from sleep used to drop you from the call the moment the chat socket closed, forcing a manual rejoin and a fresh key exchange for everyone. The server now holds your place for 15 seconds, so a reconnecting client stays in the call with its media and room key intact; a blip longer than that still cleans up.
- **Waking a laptop no longer silently takes over your other computer's call.** One connection per account means the machine that reconnects wins, so a laptop that slept while a desktop kept the call used to reclaim it on wake and drop the desktop. A reconnect the client makes on its own after a sleep is now marked a wake and the server arbitrates: with no other device it connects silently, and while another device holds the session it is refused and the client offers **Use here** instead — after any sleep longer than about 90 seconds, so the old 90–180 second hole is closed and a lone device no longer needs a tap after a long sleep.
- **Saved servers, logins and trusted certificates survive a crash mid-save.** The desktop client rewrote its settings files in place, so a crash or power cut at the wrong moment could leave one torn, and the next start silently treated it as empty. Saves now replace the file atomically. A file that still cannot be read is copied aside as `<name>.corrupt-<time>` and logged; for the trusted-certificate and voice identity pins the client then refuses to connect or verify instead of trusting whatever it sees, until the damaged file is removed from the app data folder and the client restarted. A file the client cannot read or copy aside is left untouched rather than overwritten.
- An admin with the Logs tab open no longer stalls a restart for 30 seconds and cuts the restart notice and the audit flush short — the log stream now ends as shutdown begins, and each shutdown step has its own budget: up to 30 seconds for the HTTP drain and 10 seconds for every other step.
- **A reconnect after a server restart no longer drops messages posted in the channel you were reading while you were reconnecting.** The full re-sync that follows a restart ignored the channel you had open, so frames broadcast during the resume handshake reached nobody; it now subscribes you to that channel immediately, the same as an ordinary reconnect.
- **The Docker stack now wires voice for you.** `docker compose up` used to need two hand edits in `config.yaml` — pointing `voice.livekit_url` at the LiveKit container and turning `voice.auto_download_livekit` off — or the server started a second LiveKit inside its own container on ports nothing published. The compose file now sets both, so the mounted config needs no voice edit.
- **The startup banner prints the LAN admin URL when the main one is not reachable from the admin allowlist.** On a dual-stack host it could print a public IPv6 that the default `admin_allowed_cidrs` refuses with `403`, even from the host itself; the banner now adds an `Admin (LAN)` line with the private address that does pass.
- **The app opens on the channel you were last reading, and no longer silently clears another channel's unread badge on launch.** Every launch or server switch used to jump to the first text channel and zero its unread count even if you never looked at it; it now restores the last channel per server, and a channel's badge clears only when you actually open it.
- **A message queued before a server restore now says why Retry was refused.** If the owner restores a backup, Retry on a draft saved just before it still sends it; when the restored server already has it the row reconciles, and otherwise the row now says the server was restored and asks you to check the conversation before sending it again, instead of a bare refusal. The text stays on the row.
- **Error toasts no longer vanish before you can read them.** Errors used to disappear after five seconds and could not be closed; they now stay until you dismiss them, with a close button. Any toast pauses its countdown while you hover or focus it, and repeated identical toasts show as one with a count instead of stacking.
- Message Requests showed the wrong time for anyone not on UTC — the request's time was read as the viewer's local time instead of the server's instant, so it was off by their UTC offset.
- **Editing or deleting a message no longer claims success while offline.** Both used to show a "Message deleted" / "Message edited" toast the moment they were sent, so a moderator acting during a blip could think a message was gone when the frame had been dropped. Success is now confirmed by the server's echo; a dropped frame reports one error, and an edit's text is put back in an empty composer so it can be sent again. The delete button is disabled, with the reason shown, while the connection is down.
- **Large attachments no longer fail on a slow connection.** Uploads and downloads used to be cut after 30 seconds no matter how steadily they were moving, so a 25 MB file on a 1 Mbit/s uplink was lost mid-transfer and a download stopped without an error. The server now keeps a transfer alive while it is making progress and gives up on one that has stalled; any single transfer is still closed after 10 minutes.
- **Removing an attachment that is still uploading now cancels it.** The × only hid the preview while the upload kept running, and Send stayed blocked until it finished or failed. The upload is now stopped, Send is available at once, and no error is shown for it.
- **A pinned `voice.node_ip` is now honoured.** The generated `livekit.yaml` always set `use_external_ip: true`, and LiveKit overwrites `node_ip` with its STUN result while that is on, so a pin (such as a tailnet `100.x` address) was silently replaced by the detected public address. The generated file now writes `use_external_ip: true` only when `voice.node_ip` is empty — or when `voice.advertise_internal_ip` is on, because LiveKit advertises LAN candidates only alongside discovery; in that case the pin is still ignored and the server warns at start-up. If you pinned a public IP without `advertise_internal_ip`, LiveKit now advertises exactly that address instead of re-detecting it — clear the pin on a dynamic IP.
- **The "Call" action in a member's profile now works.** Clicking a member opens their profile popup, which offered Message but no Call; the menu item was never wired, so it did not render. It now opens (or reuses) your 1:1 DM with them and starts the call there, the same path the DM header's call button uses.
- **A call no longer waits for you to click "Trust New Key" when someone's security key changed** (for example after they reinstalled or used a new device). You couldn't hear them until you clicked. The new key is now accepted automatically and a notice naming that person stays until you dismiss it; their roster badge shows the change for the rest of the call. Compare safety numbers with them if you didn't expect it.
- Linux desktop voice works against a server on the same Docker host again — the client tried LiveKit's Docker-internal hostname, which does not resolve outside the container network, and now uses the same rule as the other platforms: only a loopback `ws:`/`http:` address is used directly, anything else goes through the `/livekit` tunnel.
- Linux desktop voice joins remote servers older than v2.0.0-beta.1. Those servers dropped the voice sign-in the Linux client sent, so the join failed; the client now sends it the way Windows and macOS do.
- The server no longer hands clients LiveKit's internal address — it sends LiveKit's own address only when that address is loopback, so an older Linux client on the Docker host also gets voice through the `/livekit` tunnel.
- On Linux desktop, a call kept showing "Secured" when another participant's audio could not be decrypted — that participant was just silent. The indicator now drops after a few seconds, as it already did on Windows and macOS.
- Switching microphones while muted (or with push-to-talk released) no longer starts audio processing on the muted mic — it kept running until you unmuted. Enhanced Noise Suppression now also turns on at your first unmute after joining muted or with push-to-talk.
- Joining or reconnecting to voice with a chosen microphone no longer opens the system default first — for a moment you were transmitting from the wrong mic. The chosen one is now the only one opened.
- On Linux desktop, unmuting after a connection drop that happened while you were muted left your mic silent until you rejoined — peers heard nothing although you showed as unmuted. Unmuting now works after such a reconnect.
- **Enhanced Noise Suppression now actually runs.** Its audio-worklet path rejected the shipped RNNoise module over its minified export names and fell back to the deprecated ScriptProcessorNode on every call. The worklet now resolves the real function names, so the modern path loads.
- Dragging the voice sensitivity slider restarted voice detection at every step — about 200 times per drag. It now applies once, when you let go.
- **A voice call now survives a LiveKit restart.** The client gave up reconnecting after about six seconds, so killing or restarting the media server (as a managed restart does) dropped everyone from the call. It now keeps retrying with backoff for about half a minute and rejoins on its own, showing "Reconnecting voice…" while it does.
- **A Windows screen share no longer sends the call back into itself.** Sharing your screen offered system audio, which included OwnCord's own playback of the other callers, so viewers heard an echo of the call. Screen-share audio now excludes the local app's own sound where the browser supports it.
- **A user whose voice connection died but whose app stayed open no longer keeps a seat in the call.** When only the media path drops (a severed UDP flow, a firewall change), the server used to keep showing them in the channel, holding a slot and — if they were the room's key holder — stalling everyone else's key exchange. The server now asks LiveKit who is really in each room every minute and removes memberships whose participant is gone, after tolerating one missed check so a momentary blip does not kick a live user.
- **Lifting a member's ban through an appeal now restores them for everyone connected.** Overturning a ban appeal un-banned the account in the database but told no connected client, so anyone who had been online when the ban landed kept seeing the member missing from the list — and a member who never reconnected stayed missing indefinitely. It now announces the unban the same way the admin unban does. Either unban also keeps a member online when they had already reconnected after a temporary ban ran out, instead of showing them offline.
- **A moderator's timeout request can no longer be silently shortened.** The timeout endpoints bounded the duration only after converting it, so an out-of-range `duration_seconds` whose conversion wrapped could be accepted as a much shorter timeout instead of being refused. Both the direct timeout and the moderation-queue action now reject an out-of-range value.
- **The full archive now downloads as a real streamed file.** The panel used to hold the whole archive in the page before saving it, so a large install could exhaust the browser's memory. It now asks the server for a short-lived single-use link (bound to the owner, good for about a minute, never logged) and opens it as a plain download, so the archive streams straight to disk. The old few-GB ceiling is gone; the download must still finish within 2 hours of the request.
- An operator who sets `telemetry.enabled` on a build without the OpenTelemetry SDK (the shipped release and Docker builds) now gets a startup warning instead of a silently inert setting.
- The admin panel's nav badges (pending registrations, active warnings, an available update) loaded only at sign-in, so a warning raised later went unseen until a re-login — they now refresh whenever you come back to the tab.
- **Two manual backups asked for in the same second no longer collide.** They derive the same filename from the second-resolution timestamp; on Windows the second could fail with an "Access is denied" rename error instead of a clear "already exists", and on Linux it silently overwrote the first. Publishing is now serialized with a destination re-check, so exactly one lands and the other is told the name is taken.
- **Taking a backup no longer freezes the server's writes.** The daily scheduled backup copied the database on the single write connection, so for its whole duration (a second or more on a large database) every message, upload and setting change waited, once a day and at a drifting time. The copy now runs alongside them, and a backup that is killed part-way leaves no file the Backups page would offer to restore. The log records how long each backup took; new backups are readable only by the server account.
- The admin panel's update and restore dialogs could be dismissed (Escape, a click outside, Close) while the update or restore was already running, leaving no sign of the restart in progress — they now stay open until the server is back, or until the request fails.
- The admin audit log's Export CSV could hand a spreadsheet a formula — a cell such as a username starting with `=`, `+`, `-` or `@` now gets a leading `'` so it opens as text.
- The audit log's Copy page button could hand a spreadsheet a formula the same way — its tab-separated cells get the same leading `'` as Export CSV.
- **Behind a reverse proxy, the log and audit trail now name the real client instead of the proxy.** With `trusted_proxies` configured — the recommended deployment — the access log, the WebSocket connect log and the `ws_connect` audit row recorded the proxy's address. They now record the client's, the same address the rate limiter and lockouts already used.
- **The admin panel no longer discards unsaved edits silently.** Closing a dialog with Escape, a click outside or a Cancel/Close button used to drop whatever you had typed or toggled, and reloading the page dropped an edited Settings form. Both now ask first: a dialog with edits asks before closing, and the browser's own leave-site prompt appears while the Settings form or a dialog holds unsaved changes.
- **The channel-access drawer's Clear override and target switch no longer drop unsaved edits.** Clearing an override closed the drawer over any other pending changes without asking; it now asks first. Switching the role-or-member target used to repaint the permission matrix over unsaved override edits; it now asks, and declining keeps you on the target you were editing.
- **Desktop notifications no longer show raw markdown or spoilered text.** The popup body used to be the message verbatim, so `**bold**`, `> quotes`, code fences and — worse — hidden `||spoiler||` text appeared as-is, including on a lock screen. The body is now the message's visible words, with a spoiler shown as the word "Spoiler" until you open it.
- **Clicking a message notification now opens that message.** It used to just raise the window; the app now jumps to the channel, scrolls to the message and flashes it, the same as an `owncord://message/…` link. A mention notification opens its message too, and on Windows a click works whether the popup is still on screen or has already timed out into Action Center, where clicking it now opens the message rather than only bringing OwnCord forward. A notification from a server you have since switched away from only brings OwnCord forward, rather than opening an unrelated message on the server you are signed into now.
- The admin Dashboard got slower as the audit log grew, because listing the audit actions read every row (one per connection, never pruned) — an index now answers it without touching the log.

### Known issues

- **The Windows installers are not code-signed.** Windows shows "Windows protected your PC" on install and on Update Now; choose "More info", then "Run anyway". Code signing stays declined for the beta.
- **A certificate change that is not a public-CA renewal still prompts every member.** A rotated self-signed or private-CA certificate, or any certificate on an IP-address server, shows "Certificate Changed"; compare the new fingerprint with the server owner out of band before accepting.
- **There is no browser client yet.** The desktop app is the only supported client; the browser adapter is post-beta work.
- **ARM64 server upgrades are not rehearsed.** ARM64 assets are lifecycle-checked, but there is no published ARM64 beta to upgrade _from_ yet.
- **An owner locked out without a recovery kit still has no self-service fix.** The setup wizard now offers to generate a kit at first run, and one can be enrolled any time from the desktop client; without one, restore `data/` from your archive and re-run setup.

### Under the hood

- **CI now runs on every push to `dev`, not only on pull requests.** A squash merge combines two PRs into a tree no single PR head ever built, so a break that only appears in the combination — each PR green alone — used to land silently until something else went red. The `dev` push trigger runs the full suite (every capability, since the change selector only narrows a PR into `dev`), so a broken integration commit is now a red run on the commit itself. Cost: while a `dev` → `main` release PR is open, one push to `dev` runs the suite twice, because the push and the PR's synchronize event are separate runs.
- **The desktop no longer polls the signed-in-devices list on every window focus, and no longer logs a TOFU line per request.** A 12-minute test call made 46 `GET /users/me/sessions` calls — each a fresh REST call and TLS handshake through the tunnel — and wrote 63 "TOFU cert event" lines, so owners' access logs and every support bundle carried the churn. The session notice now lists at most once every 30 seconds after a successful listing (focus and visibility firing together collapse into one request), and the "trusted" certificate event is emitted and logged once per host until that host's status changes, instead of once per request. Trust decisions are unchanged: first-use and changed-certificate prompts are not throttled. No user-visible change.
- **The remote-server REST tunnel's per-request TLS cost is now measured and published.** `docs/architecture/http-tofu-proxy.md` records that a cold open against a remote server makes 14 REST calls, each on its own tunnel connection (`Connection: close` per request), and that each new connection adds a TCP handshake plus a TLS 1.3 handshake: two network round trips plus ~3-5 ms per call (measured 22.6 ms at 10 ms RTT up to 202 ms at 100 ms RTT; ~5 ms with no added delay). An uncached image fetch pays the same overhead once. `Client/tests/e2e/scripts/measure-tunnel-tls.mjs` reproduces the numbers. Connection reuse is deferred to a separate security review, not rejected as not worth it: summed over a cold open at 100 ms RTT the handshakes cost ~2.8 s against ~1.4 s of request time (three round trips per call instead of one), but a pooled keep-alive tunnel would change the invariants the `Host` rewrite and per-request TOFU rest on. No behaviour change.
- **The capacity load baseline now runs weekly on its own.** The published 250-user / 100-connection / 25-voice profile had only ever been produced by manual dispatch on measurement branches, so a server or harness regression was invisible until someone re-ran it. `load-baseline.yml` now also carries a weekly `schedule:` that, once the workflow reaches `main`, measures the workflow's own commit and uploads the artifacts, and is never part of the blocking CI matrix. RE-05's `dev` re-measurement published current figures for the capacity and operational profiles and refuted the once-observed operational upload-phase acknowledgement tail; the latency budgets are unchanged.
- **The startup bundle budget no longer moves when a UI change only adds CSS.** Because the build merged every stylesheet into one file linked from the entry, the startup budget counted all feature CSS and was raised almost every UI PR. The startup number now measures the JavaScript chain only, and every emitted stylesheet has its own budget line, so feature CSS moves the CSS number instead of the startup one. No user-visible change.
- **The local check is closer to the CI mirror the docs promise.** `npm run check:hygiene` now prettier-checks the tracked files rather than walking the filesystem (so a git-excluded scratch file or the ~23 GB `Client/src-tauri/target/` no longer turns it red), `check:server` runs the race suite with CI's `-timeout 20m` instead of Go's 10-minute default, and the client coverage floor lives in one place — `Client/coverage-floor.json` — instead of two that disagreed (90 in vitest, 93 in CI). The README, contributing guide and `ci-check` skill now state what `npm run check` actually covers.
- **The Linux native voice SDK moves from livekit 0.9.1 to 0.9.3** (not the 0.9.2 that was proposed): 0.9.2 splits its protobuf stack across two incompatible `prost` versions and does not compile, while 0.9.3 puts the whole family on `prost` 0.14.
- **The server now builds with Go 1.27**, up from 1.26, in all five coupled places: the `golang:1.27-bookworm` build image, the `go`/`toolchain` lines in `Server/go.mod`, every `actions/setup-go` in CI, the `golangci-lint` pin, which had to move to v2.13.2 because the old v2.11.3 (built with Go 1.26) refuses to lint a module declaring Go 1.27, and the `govulncheck` pin, which moves from v1.1.4 to v1.8.0 because the old one panics while analysing a Go 1.27 build. Builders and contributors need Go 1.27+.
- **The admin panel now has a type check.** `Server/admin/static/js` is Server-owned, so no client `tsconfig` covered it. `npm run check:admin-types` compiles it with `checkJs` and a shrink-only baseline: a new error fails CI, and a fixed one must be cleared from `Client/scripts/admin-types-baseline.json` with `--update`.
- **The client now checks the frozen wire fixtures too.** The epoch-1 transcripts under `protocol/fixtures/epoch-1/` gated only the server; each server→client frame is now replayed through the real client dispatcher and its store effect asserted, so a wire rename or retype fails a client test instead of breaking the client silently. No user-visible change.
- **The client's lower layers no longer reach up into its UI layer.** The shared preferences/theme helpers, the message timestamp/formatting helpers and the DM-to-channel mutator lived under `components/` and `pages/`, so transport and voice modules imported the UI (which also pulled those files into the startup bundle). They now live in `lib/` and `stores/`, and the last two exceptions are gone: the avatar DOM/fetch helper moved beside the attachments helper and the reaction-list cache moved into `features/messaging/`, so `lib/avatar.ts` and `features/messaging/wsHandlers.ts` import below the UI. A check in the unit suite fails any `lib/`, `stores/`, `features/` or `platform/` module that statically imports a `components/` or `pages/` module, and now has an empty allowlist. No user-visible change.
- **The single-writer lint rule now covers the feature-local domain stores.** A WebSocket handler outside the dispatcher that wrote one of the safety, message-requests or moderation stores used to lint clean; the rule now recognizes every `features/*/store` module and those stores' mutator names. Every custom lint rule also gained a canary test that fails if the rule's scope stops covering the production module it guards, or if the rule stops firing on its shape.
- **The pinned LiveKit SFU moves from 1.13.5 to 1.13.7**, as one bump in all three places that named the old release: the compose image an operator runs (`Server/docker-compose.yml`), the release the server auto-downloads (`ws.DefaultLiveKitVersion`) and the e2e/load harness that mirrors it. Patch release — no configuration change.
- Release notes are now written for users. The tag's `CHANGELOG.md` section opens with a one-paragraph intro, then Highlights / Added / Changed / Fixed / Known issues, with internal changes in a short Under-the-hood list. The release workflow copies it to the GitHub release page as-is, so a release no longer first publishes a wall of internal text.
- Server log lines for voice gained triage detail: a `voice join` line now carries the joining frame's `req_id`, and every `voice leave` line carries the reason it ran (`client`, `switch`, `disconnect`, `handshake`, `moderator`, `dm_leave`, `blocked`, `token_refresh`, `revoked`), so a "voice won't connect" report can be traced to the path that tore the session down.
- **Turning on `server.pprof_enabled` now also profiles blocking and mutex contention.** It was a CPU/heap profiler only, so seeing contention on the single SQLite writer needed a scratch build with `runtime.SetBlockProfileRate` and `runtime.SetMutexProfileFraction` called by hand. Enabling pprof now switches both samplers on at sensible rates — 100 µs between block samples and one in five mutex events — and `/debug/pprof/block` and `/debug/pprof/mutex` return real data. Either rate is overridable in the config or through `OWNCORD_SERVER_PPROF_BLOCK_PROFILE_RATE` / `OWNCORD_SERVER_PPROF_MUTEX_PROFILE_FRACTION`, and `0` disables it. A disabled profiler still adds nothing: the samplers are only touched when it is enabled.

## v2.0.0-beta.1

User-visible: the first public beta. You can now recover your own account
without an email server, two-factor sign-in survives a server restart, the
operator chooses who may register, messages can be set to expire, deleting an
account really deletes it, first-time DMs arrive as Message Requests, reports
and appeals flow through a permission-gated Moderation Center, adult content
and external links wait for your consent, and a zoomed desktop window can still
reach navigation. Not user-visible: the protocol carries a version number, the
server's internals were reorganised behind service boundaries, and the desktop
text was moved behind English catalogs ready for translation.

### Login & connection

- **The server now shows its certificate fingerprint so you can compare it.**
  The start-up banner, the admin Dashboard and the setup wizard's finish step
  print the served certificate's SHA-256 in the same format the desktop client
  shows before its trust prompt. Publish it out of band and compare — a
  mismatch is the one warning that means an interception attempt. Previously
  the disclosure told users to compare a fingerprint nothing printed.
- The client and server now agree on a protocol version ("epoch") when
  connecting. This release is epoch 1; clients from v1.2.0-alpha.4 and earlier
  still connect.
- **A server now says what it is before you connect.** `GET /api/v1/server-info`
  returns the server name, the protocol epoch it speaks, and whether the owner
  has switched on browser-client hosting — so a client can tell it is too old
  for a server without opening a connection and being turned away. The hosting
  switch exists and is off by default; the browser client itself is post-beta.
  No version number is included, on this or any other endpoint that does not
  require logging in.
- A client too old for its server is told "update the client" on the connect
  screen, with the usual Update Now button — instead of failing in confusing
  ways. The saved login is kept, so the updated client signs back in by
  itself.
- **Upgrade the server before the clients.** The server only offers client
  releases that speak its own protocol epoch, so a protocol-changing release
  reaches clients once the server runs it. Releases that do not change the
  protocol are offered as before.
- Signing in from a new device is flagged, so the client can tell you about a
  session you did not start.
- **The startup banner stopped calling a LAN address reachable.** It printed
  whatever address it found first — your `192.168.x` address on a home server,
  or the Docker bridge address on a container host — under the heading of an
  address the server can be reached at. Share that URL and it works for you and
  nobody else. It now prefers a public address when the machine has one, and
  says in one line what kind of address it printed and what that means for
  anyone outside the machine.
- **A failed HTTPS certificate is no longer silent.** With `tls.mode: acme`, a
  server that could not get a certificate logged nothing at all: it reported a
  healthy start and then failed every connection. It now logs the failure once,
  naming the usual cause — inbound port 80 has to be reachable from the
  internet.
- The error for `tls.mode: acme` with an IP address said Let's Encrypt does not
  issue certificates for IP addresses. It has since January 2026; the limit is
  OwnCord's certificate client. The message now says so, and names the two
  options that do work on a raw IP.

### Voice

- **Voice that joins and then carries no sound is now warned about at start-up.**
  If `voice.node_ip` is not a public address, remote callers connect and hear
  nothing, because it is the address LiveKit gives them to send audio to. The
  server says so at boot instead of leaving it to be discovered on a call. It
  warns, never refuses — a LAN-only or Tailscale-only server has a good reason
  to use a private address there.
- **Linux desktop voice now connects to remote servers.** It failed to join on
  any server not on the same machine; it now joins like Windows and macOS.

### Desktop UI

- **Every right-click menu is usable without a mouse.** The member, channel, DM
  and voice-participant menus open with **Shift+F10** (or the Menu key) on a
  focused row, move with the arrow keys and Home/End, open the Change Role and
  Move-to submenus with the right arrow, close with Escape, and return focus to
  the row you opened them from. Moderators could previously only ban, kick,
  change a role, server-mute or move a user — and members only block or mute —
  by right-clicking.
- The channel menu gains **Move Up** and **Move Down** for channel managers, so
  reordering no longer needs a drag.

### Accounts & admin

- **The backup schedule and retention window are now owner-only.** Any other
  administrator, including one holding MANAGE*SERVER or ADMINISTRATOR, is
  administrator, including one holding `MANAGE_SERVER` or `ADMINISTRATOR`, is
  refused when they try to change them, matching the owner-only backup and
  restore buttons they already could not use. The panel shows both fields
  read-only to a non-owner. Retention must be `0` (keep forever) or between 7
  and 3650 days, and the `pre_restore*\*` safety copies are never pruned.
- The connectivity diagnostics now name the kind of address a client connected
  from (`address_class`), so a Tailscale peer is no longer reported as coming
  from the public internet. Addresses in `100.64.0.0/10` were previously counted
  as public.
- New optional `server.reachability_report_enabled` adds a `reachability`
  section to the admin connectivity diagnostics: this host's addresses, the
  ports that need forwarding, and an explicit list of what the server **cannot**
  determine about its own reachability. Off by default. It makes no network
  request of any kind — see below.
- **[docs/port-forwarding.md](docs/port-forwarding.md) now covers what actually
  goes wrong**: blocked ISP ports, CGNAT, hairpin NAT, changing public IPs, and
  the LiveKit UDP range that causes most "voice connects but nobody can hear me"
  reports. It states plainly which cases OwnCord cannot detect for you, and how
  to check each one yourself. A server cannot test whether the outside world can
  reach it without asking the outside world, and OwnCord does not ask anyone —
  so it tells you what it does not know instead of guessing.
- Under heavy load the server now refuses expensive sign-in work with a "busy,
  try again" instead of queueing it until everything slows down.

### Accounts & sign-in

- **Two-factor sign-in survives a restart.** Used one-time codes, half-finished
  logins and pending enrolments are stored, so a restart can no longer let a
  code be replayed or drop you mid-enrolment.
- If the server cannot read its two-factor key it now refuses to start rather
  than quietly generating a new one — which would have locked out every
  account that had two-factor enabled.
- **Ten one-time recovery codes** can be generated for a two-factor account, so
  losing your phone is no longer the end of the account.
- **Recovery kit.** You can create a recovery secret, held only by you; the
  server keeps a verifier it cannot reverse. Redeeming it resets your password
  and signs out every session, without a second factor and without any email
  server. The kit is single-use and must be replaced after it is redeemed.
- **Owner-assisted recovery.** The server owner can issue a 15-minute,
  single-use recovery credential for an account, after recording how they
  verified the person — in person, voice call, video call, or trusted contact.
  There is no free-text field, so nothing about the conversation can end up in
  the audit log.
- **Recovery from the desktop client.** Settings > Account creates or replaces
  the recovery kit and regenerates the recovery codes, each shown once; the
  connect page's "Recover your account" redeems a kit or an owner-issued
  credential and signs you in.
- The desktop 2FA box would only take six digits, so a recovery code could not
  be typed at sign-in — it now accepts either.
- **Sign out everywhere** revokes every session including the one you are
  using, and drops the live connections immediately rather than waiting for
  the next sweep.
- Changing your password or two-factor settings now tells you when part of the
  change did not apply, instead of reporting success.
- Repeated failed logins for one username are counted against one lockout,
  however the name was capitalised.
- An API token can no longer be created with a negative lifetime, and a token
  whose label is a number can be revoked again.

### Installing & updating

- **A failed start-up no longer discards your rollback binary.** A
  self-updated server used to delete `chatserver.old` before it had proved it
  could boot, so a migration (or any later start-up failure) left no local
  rollback. It is now removed only after every start-up stage succeeds.
- **An older server refuses to start on a database a newer one has migrated,**
  naming the migrations it does not recognise, instead of serving on a schema
  it has never seen. Restoring a backup written by a newer server is refused
  the same way before the live database is touched.
- **The shipped systemd unit's comment now says off-disk directories need
  `ReadWritePaths` too.** With `ProtectSystem=strict`, a documented off-disk
  `backup.dir` (or `upload.storage_dir`) is read-only unless the unit allows
  it, so following the deployment guide exactly previously produced failing
  backups. Add a `ReadWritePaths=` line for each such path.
- **The connectivity report no longer tells you to forward `7880/TCP`.**
  Clients tunnel LiveKit signalling through `:8443/livekit`, so voice needs
  only `7881/TCP` and `50000-60000/UDP`; forwarding 7880 just exposed
  LiveKit's API.
- **First-run setup asks for a setup token.** The server prints a one-time
  token in its start-up output while setup is open, and the setup wizard asks
  for it before creating the Owner account. Restarting the server prints a
  fresh token, which is how you get one after reopening setup.
- **The `.env.example` placeholder LiveKit credentials are refused** like the
  `devkey` defaults: voice stays off until real values are set.
- **A start-up warning** names an admin allowlist that will see a proxy's or
  container relay's address because `server.trusted_proxies` is empty. It stays
  silent once the allowlist no longer admits loopback or the container's bridge
  gateway, so narrowing `server.admin_allowed_cidrs` is a real fix.
- **ARM64 server builds.** Releases now carry four server assets instead of
  two: `chatserver.exe` and `chatserver-windows-arm64.exe` for Windows,
  `chatserver-linux-amd64.tar.gz` and `chatserver-linux-arm64.tar.gz` for
  Linux. The existing x64 names are unchanged.
- **Self-update works on ARM64.** An ARM64 server previously reported no update
  available, forever, because no asset matched its architecture. It now
  downloads and verifies the asset built for it. Each Windows binary carries
  its own signature, so an ARM64 machine no longer checks its download against
  the x64 one.
- Every published server asset is now built on its own architecture and run
  through a full lifecycle check before release — it starts, migrates a fresh
  database, reports healthy, shuts down cleanly on a stop signal, and restarts
  on the same data directory. Previously a release asset was only checked as
  far as "it starts".
- **ARM64 Docker image.** `ghcr.io/j3vb/owncord-server` is now one tag covering
  `linux/amd64` and `linux/arm64`, so a Raspberry Pi, an Ampere or Graviton
  VPS and an x86-64 box all pull the same tag. Both are built and checked on
  their own hardware before the tag is pushed.
- The container is checked through the same full lifecycle as the standalone
  assets: it boots on an empty volume, migrates, reports healthy, drains
  cleanly on `docker stop`, and is then replaced by a new container that finds
  the old data intact. Previously only "it starts" was checked.
- **The image reports its own health.** `docker ps` shows a health state even
  without the compose file, so `docker run`, Podman and Kubernetes all see it.
- **The shipped compose file drops every Linux capability** and blocks
  privilege escalation. If you run the container by hand, pass
  `--cap-drop=ALL --security-opt=no-new-privileges:true`.
- **Upgrading and rolling back are rehearsed before a release ships.**
  Nothing previously checked that a new server takes over an install that is
  already in use, rather than an empty one. Every release now upgrades the
  previously published version to the one being shipped and rolls back out of
  it again, as standalone binaries and as containers, and is blocked unless a
  signed-in session, an uploaded file, the configuration, the credential keys
  and the backups all survive both directions intact.
- **Windows ARM64 desktop client.** Releases now carry a native Windows ARM64
  installer (`OwnCord_<version>_arm64-setup.exe`), and the server offers it
  updates, as it already did for Windows x64 and Linux x64/ARM64.
- **Every desktop build is used before a release ships, not just built.** The
  Windows x64/ARM64 installers and Linux x64/ARM64 AppImages are each
  installed on their own architecture, connected to a server, taken into a
  voice channel and through an account recovery, then updated from the
  previous release and rolled back to it; each .deb is installed and booted.
  A failure blocks the release.
- **Plugins are described by `plugin.json` only — the `plugin.toml` manifest is
  gone.** A plugin directory carrying only a `plugin.toml` no longer loads;
  convert it to `plugin.json`. A directory carrying both could previously leave
  the server honouring a different manifest than the one approved at install.
- **The Docker quick-start no longer crash-loops.** It now ships a
  `config.yaml.example` and tells you to copy it before `docker compose up -d`;
  previously the compose file bind-mounted a config nothing created, so Docker
  made a _directory_ at that path and the server failed to read its
  configuration. The same pages now say which files come from the release's
  source snapshot rather than its assets, and that `voice.livekit_url` must be
  set to the LiveKit container (`ws://livekit:7880`) because compose injects
  only the key and secret, with `voice.auto_download_livekit` set to `false`.
- **`chatserver --version` and `--help` print and exit.** Asking a build what
  it was no longer starts a server or writes a `config.yaml` into the working
  directory.
- **The Windows installer's SmartScreen warning is now explained.** The
  quick-start tells you what "Windows protected your PC" means on first install
  and on Update Now, and how to continue, since the installers are not
  code-signed.
- **The desktop app no longer reappears on the old version after starting an
  update.** Once the installer is launching, a launch handed to the still-running
  old process (shortcut, `owncord://` link, autostart) is ignored instead of
  bringing the old window back for the whole install. The update log now records
  the version and PID at startup and the timing around the installer launch.
- **A silent Windows update no longer relaunches the old version.** The
  installer could overwrite the app while the old copy was still exiting, skip
  the locked file and start the old build again. It now waits for the old
  executable to close before copying the new one.

### Configuration

- **A quoted number or boolean in `config.yaml` is now rejected at startup**,
  naming the line it sits on. `port: 8443` is a number; `port: "8443"` is a
  string and is no longer accepted.
- **List-valued `OWNCORD_*` overrides are comma-separated.** `OWNCORD_FOO=a,b`
  sets two entries, not one. A configuration file is unaffected.
- **A section left empty keeps its defaults.** `voice:` with nothing beneath it
  no longer discards everything that section would otherwise have supplied.

### Privacy & data

- **Deleting an account now really deletes it.** Every class of data the
  account owned — messages, files, reactions, DMs, sessions, tokens, voice
  state — is removed, not just hidden. The file half is journaled, so an
  interrupted deletion resumes on the next start instead of stranding files.
  Administrators can do this for an account from the admin panel.
- **A backup restore can no longer resurrect a deleted account.** Deletions are
  recorded outside the database file and re-applied whenever the server opens
  it, including after a restore of a backup taken before the deletion.
- Audit history about a deleted account keeps its integrity — what happened and
  when — without keeping who.
- **An account deletion now finishes its own disk-level cleanup.** If a reader
  is holding the database open while the deletion runs, the final compaction is
  retried at the next start and by the background maintenance pass, instead of
  waiting for an unrelated later write to happen along.
- **A server whose deletion history has gone missing now says so.** If the
  deletion markers are absent but the key that names them is still there — the
  shape a restore from a database-only backup leaves — start-up logs an error
  naming the absent history. It still starts, deliberately: losing one small
  file should not be a total outage.
- **Message retention.** Off by default: messages are kept forever unless you
  say otherwise. An operator can set a server-wide window and override it per
  channel in either direction. Pinned messages are exempt and DMs are never in
  scope. The admin panel previews what a policy would remove before you apply
  it. The sweep is bounded, restart-safe, and swept messages disappear from
  reconnect history too.
- The server no longer contacts a public DNS server on startup to work out its
  own address; it reads the interface table instead. A default install makes no
  outbound connection you did not configure.
- Per-user volume settings and DM notes saved by an older client are now
  carried across to this version instead of being left behind.

### Message Requests

- **First-time DMs arrive as Message Requests.** A stranger's first direct
  message no longer lands in your inbox: it waits in a Message Requests list as
  a text-only preview until you accept, ignore, delete or block it. Accepting is
  what creates the contact — ignoring keeps the sender out of your normal DMs,
  and blocking also files the request away. Only text is shown before you
  accept, so an unsolicited attachment is never fetched.
- You can mark a sender as trusted so their later messages skip the request
  queue, and the same sender is recognised across your devices.

### Moderation

- **A permission-gated Moderation Center** brings reports, evidence and
  decisions into one place. Members with the moderator role see the queue and
  the authorized evidence; everyone else sees nothing, and the server enforces
  that, not the panel.
- **Report a message, user or attachment to your own server's moderators.**
  Reporting is local to the server — nothing is sent anywhere central — and the
  evidence snapshot is taken at report time so a later edit or delete cannot
  change what the moderator reviews.
- **Issue a warning, timeout, kick or ban from a report**, with the role
  hierarchy enforced: you cannot act on someone at or above your own rank, on
  yourself, or on the owner. Every action and status change is written to an
  immutable audit history.
- **Appeals.** A user who was warned or restricted can file an appeal from their
  Safety tab, withdraw it, and follow its status; a moderator reviews and decides
  it, and the decision is recorded.

### Safety & consent

- **NSFW channels wait for your acknowledgement.** An adult channel's content,
  previews and attachments are not fetched or rendered until you acknowledge
  them; acknowledging is per user, survives a restart, and can be revoked.
- **External content is gated on consent before anything is requested.**
  Link previews, GIF search and embedded media make no third-party request
  until you consent for that server, and the desktop client fetches through a
  local broker that confines the destination — so nothing is contacted, and no
  destination leaked, before you agree.

### Translation-ready text

- **The desktop app's text now lives behind English catalogs**, with a
  shrink-only scan that fails CI when a user-visible string is written outside
  them. This is not a second language: it is the seam and the inventory a later
  translation can build on, plus date, number and plural formatting helpers.

### Desktop UI

- **A zoomed window can reach the sidebar again.** At 200 % zoom (or any
  window at most 800 px wide) the sidebar collapsed to nothing and channels,
  DMs, Message Requests, the Moderation Center and Settings became
  unreachable. A menu button in the header now opens it as a drawer that
  closes on Escape, on an outside click, and after choosing a destination.

### Admin panel

- **The admin panel now matches the app's look and is readable for everyone.**
  It uses the same dark neon palette as the desktop client, and every text,
  status badge, input edge and danger button meets WCAG contrast targets.
- **Keyboard focus is visible again** on the admin panel: tabbing shows a cyan
  ring on links, buttons and fields instead of nothing.
- Dialogs take focus when they open, keep Tab inside, hand focus back when they
  close, and announce their title; form fields, search boxes and file pickers
  have proper labels; toggles report their on/off state; icon buttons have names.
- **Error notifications now stay until you dismiss them**, so a failure can be
  read and acted on, and the panel honours your system's reduced-motion
  setting.
- On a narrow window the admin panel's navigation stays reachable and wide
  tables scroll instead of being cut off.
- Audit log, dashboard activity and pending registration times now show in
  your local time; hover one to see the exact UTC time.
- **Audit log search now covers the whole log**, not just the 50 entries on
  screen; the action filter does too. Server log lines, the Dashboard's
  Attention times, API tokens, plugins and support-bundle expiry also show
  local time with the UTC time on hover.
- The Server logs toolbar shows real icons instead of symbols that some
  systems drew as empty boxes, and its level buttons say whether they are on.
  The Diagnostics redaction report is laid out as a readable list.
- The admin panel's security policy now refuses any script that is not one of
  the panel's own files, so injected markup can no longer run code. The panel
  looks and works exactly as before.
- **The admin panel's navigation is regrouped** into Overview, Community,
  Moderation, Server, Operations and Integrations, with count badges for
  pending registrations and active warnings and a dot when an update is
  available. Existing `/admin#section` links still open the same pages.
- A top bar now names the server and its version, shows the signed-in account
  and role, and holds Sign out in its account menu.
- Below 900 px wide the navigation is a drawer behind a menu button: it takes
  keyboard focus when it opens and closes on Escape, an outside click or a
  chosen page.
- **Creating a role now warns when it would outrank Admin or Moderator.** A new
  role still defaults to the highest free rank below yours, which for the owner
  is above every built-in role; the dialog now says so before you create it,
  offers a one-click "place just above" the default role, and refuses a rank
  that is already taken.
- The Roles page is a rank ladder, highest first, with a line at your own rank,
  and every permission's description is shown under it instead of in a
  mouse-only tooltip.
- Channel access opens as a side drawer with Access, Overrides and Explain tabs
  instead of one long dialog.
- Deleting a channel or a role now asks you to type its name first.
- **Members has All, Pending and Banned tabs, a username search and a role
  filter**, and they search the whole server, not just the page on screen. Each
  row has one Manage button and a ⋮ menu instead of a row of unlabelled icons.
- Your own row, and anyone at or above your rank, no longer offers Ban, Force
  logout or any other action the server would refuse; a You, Outranks you or
  Same rank badge says why.
- **The setup wizard's security step now says what each TLS mode means for
  the desktop app**: Let's Encrypt needs port 80 as well as the server port and
  every renewal makes members accept a new fingerprint, and "off" means the
  desktop app cannot connect without an HTTPS reverse proxy in front.
- The setup wizard names each step ("Step 3 of 6 · Server"), and its finish
  screen shows the address members connect to beside the invite code and the
  certificate fingerprint. Sign-in and setup share one card layout, and Enter
  submits them.
- **Who may register is now a choice**: closed, invite only, approval, or open.
  Fresh installs default to invite only. Existing servers keep the behaviour
  they had — a server that required an invite still requires one, and
  registration is never opened by the upgrade. Switching mode is audited.
- The desktop sign-up form follows the server's registration mode: it asks for
  an invite code only when one is needed, says up front when an admin must
  approve the account, and disables Register on a closed server. If the mode
  cannot be read, it still asks for a code.
- **Approval mode** adds a queue: applicants can be listed, approved or denied,
  and cannot sign in until approved.
- Retention can be read, set and cleared per channel, with a server-wide
  default and an effect preview.
- **Settings are grouped** into General, Access & registration and Security,
  with a save bar that stays in view while there are unsaved changes.
- The upload limit and voice quality now show the values the server is running
  with from config.yaml, instead of disabled fields that could disagree with it.
- The backup schedule moved to Backups & restore, beside the backups it makes.
- **Restoring a backup asks you to type its file name**, then waits for the
  server to restart and reloads. It used to be one click and only suggested a
  restart.
- **Updating the server backs up the database first** unless you untick it,
  links the release notes and warns that database migrations only run forward;
  a failed backup stops the update.
- Creating or revoking an invite, and installing or uninstalling a plugin, now
  show up in the audit log. Invite entries name the invite by id, never by
  code.
- The owner check no longer costs a second database lookup on every request.
- **A refused `/admin` request now names the setting behind it.** The `403`
  body points at `server.admin_allowed_cidrs` (private networks by default), so
  a VPS operator can tell a firewall from the allowlist; the metrics and LiveKit
  webhook routes name their own allowlists the same way. The quick-start and
  deployment pages describe the SSH tunnel (`ssh -L 8443:localhost:8443`) and
  the allowlist entry for headless installs.

### Accessibility

- **The desktop client's login page is keyboard-operable.** The Register toggle
  and the "recover your account" link are now real buttons reachable with Tab;
  they were links without a destination, so a keyboard-only user could not
  sign up or start recovery.
- **The Appearance theme and accent pickers are one Tab stop each**, moved with
  the arrow keys, instead of one stop per tile and swatch.
- Focus rings are restored on channel mentions and message-link chips, and on
  the status text field.
- Composer refusals (message too long, uploads pending, a failed upload) now
  stay on screen until you edit or send again, and use a text colour that meets
  the contrast bar rather than vanishing after four seconds at about 3:1.
- Destructive and status labels — Delete Channel, Log Out, "Offline", a slow
  server's latency — use the accessible danger text colour instead of the raw
  red fill colour.
- The in-app **Reduce Motion** toggle now also stops the connect-page background
  pulse and the primary-button shimmer.
- **Voice and media controls are keyboard-reachable and meet contrast targets.**
  Mute, deafen, camera, screen-share and disconnect are operable with Tab and
  Enter, announce their state, and use the accessible text colours.
- **Message reading, composing and the overlays are keyboard- and
  screen-reader-friendlier:** the message list and composer expose their roles
  and labels, and dialogs keep focus inside and hand it back when they close.
- **Settings > Logs no longer scrolls sideways at 200 % zoom.** Its filter and
  level controls and its Copy All, Clear Logs and Refresh buttons wrap onto
  more than one row, and a log line with a long unbroken URL, token or hash
  wraps too, instead of pushing the pane into a horizontal scroll.

### Documentation

- `docs/trust-model.md` answers "who can read my messages?": the server
  operator can read text and files; voice, video and screen share are
  end-to-end encrypted; what beta does not claim. Every claim cites the code
  or test behind it.
- `docs/architecture/plugins.md`: plugins are experimental, off by default,
  compiled out of release binaries, and carry no API promise.
- `docs/architecture/data-lifecycle.md` models what happens to your data when a
  destructive operation is interrupted, runs out of disk, crashes, races
  another writer, or is undone by a restore.
- `docs/architecture/diagnostics.md` lists every diagnostic surface the server
  has and where its data goes, and states the support-bundle contract.
- `docs/architecture/server-boundaries.md` records which parts of the server
  may talk to the database directly.
- `docs/deployment.md` now covers upgrading and rolling back: stop the server,
  archive the install, swap the binary or image, and — because migrations only
  ever run forward — restore that archive first if you need the old version
  back.
- **`docs/deployment.md` says what a backup has to contain to be restorable.**
  The backup endpoint's file is the database only; the uploads and the key and
  marker files beside `data/` are what a restore needs with it, and restoring
  without the markers brings deleted accounts back. The same page describes the
  three stages a server passes through as its disk fills, and what an operator
  sees at each.
- **`docs/architecture/data-lifecycle.md` carries the failure and recovery
  drill results.** Every destructive operation is now measured against the
  failure axes that matter — interrupted, out of disk, racing a reader,
  crashed, undone by a restore — with each row naming the test or the drill run
  that produced it, and the byte-level erasure evidence under an active reader
  tabulated file by file.
- **`docs/capacity.md` says how much one server carries, and on what.** 250
  registered accounts, 100 connections held for three minutes, and 25 people in
  voice — measured on a 2 vCPU / 4 GB machine, with the exact commands to
  re-run it yourself, and with the things the numbers do not mean written down
  next to them.
- **Docs (not user-visible):** the beta product requirement for deleted-account
  audit history, the requirement-traceability row, and the repository-health
  register now describe the retained audit-token design as it was actually
  built and approved at HP-4 — one stable per-subject token, not an erased
  key — instead of the earlier, superseded wording. Those pages, and the
  trust-model and security pages carrying the same claim, now also name the
  two residues the token does not cover — the `erasure_jobs` row's bare user
  id and the free text an erased moderator authored — rather than claiming a
  deidentification the shipped code does not deliver.
- **`docs/deployment.md` now answers day-2 operation from the page itself.**
  Where logs actually land under journald, Docker, Task Scheduler and NSSM
  (with the two `nssm set` lines a Windows service needs or it has no logs at
  all); the support bundle — what it holds, what it never holds, and how to
  download it from the admin panel; the configurable capacity ceilings and what
  each returns when reached; what grows on disk and what is pruned, and the
  thirteen steps the background maintenance pass takes in order.
- **`docs/deployment.md` moves the backup set to where recovery is read.**
  Backup Strategy carries the full list of what a restorable backup must
  contain and what each file costs you to lose; Upgrade and Rollback keeps a
  one-line pointer, and Restore now describes the real sequence the server
  runs, including what a restore cannot bring back.
- **`docs/deployment.md` documents the certificate per mode, honestly.**
  Self-signed: two years, no expiry check, no reload — and the rotation
  procedure with what every desktop client sees afterwards. ACME: what it
  needs (inbound port 80 included) and what renews trigger on pinned desktop
  clients. Manual and plaintext: the restart and the trade-off, respectively.
- **`docs/deployment.md` gained "When it fails"** — a symptom-first section
  for the failures an owner actually hits: the health endpoint, a server that
  refuses to start, voice with no audio, voice that will not join, the
  certificate-mismatch modal, a 2FA lockout after a restore, upload refusals,
  an update that did not come back — and what to send when asking for help.
- `docs/deployment.md`'s update-failure procedure names the audit rows the
  updater writes, the two self-recovery shapes read from its verification and
  rotation code, the pre-checks that prevent the failures, and the port-80
  row for ACME moved into the canonical firewall table.

### Repository

- `protocol/schema.json` declares `protocol_epoch`; `npm run generate` emits it
  as `ws.ProtocolEpoch` and `PROTOCOL_EPOCH`. Rules for bumping it:
  `docs/protocol.md`, Compatibility.
- The server's route table, database tables and configuration keys are now
  generated into the docs and checked for drift in CI.
- CI gained a coverage floor, a nightly Docker smoke test of `dev`, seeded
  simulation and fuzz targets, and four static invariant rules covering lock
  discipline, database-import boundaries, permission chokepoints and outbound
  network sites.
- The load baseline now runs the server inside a 2-CPU, 4 GB cgroup with the
  load generators pinned outside it, and a second, unconstrained leg kept only
  as a headroom check. A voice harness drives 25 publishers and 25 subscribers
  through LiveKit's own load tester and checks the result, rather than trusting
  its exit status.
- The load baseline gained three operational profiles beside the capacity run:
  `operational` (reconnect storm, per-phase database-wait deltas, voice
  join/leave churn, upload admission through the quota, and the same run with
  TLS off for a cost delta), `restart` (the server is stopped and started under
  100 connections, with drain time, exit code and lost drain-window sends
  checked) and `ceiling-search` (connections stepped up to 500 to find where a
  capacity budget first breaks). `GET /api/v1/metrics` now reports the SQLite
  reader pool's wait count and seconds beside the writer's.
- All four of those profiles have now been run on the 2-CPU cgroup and the
  numbers published in `docs/capacity.md` — including the two budgets they
  miss, the restart that drained in six seconds losing nothing, and why the
  connection search stops telling you about the hardware past 100 connections
  in one channel.
- `upgrade-rehearsal.yml` now also runs the failure and recovery drills, on the
  nightly and on dispatch: backup and restore through the real admin endpoints
  with clients connected, the deletion-marker restore, disk pressure both as a
  process and inside the container image, corrupt operator input, and the SFU
  drill against a checksum-verified LiveKit release. A drill that cannot run
  reports `skipped`; none of them can report a pass they did not measure.
- Releases now carry a signed provenance attestation for every asset, an SBOM
  for each server asset, and an attestation on the container image. None of it
  requires trusting the download page — [Verifying a
  Download](docs/deployment.md#verifying-a-download) has the commands.
- The database-boundary guard now rejects handle **use**, not only imports: a
  file that reaches the handle through a package field is measured even when it
  imports nothing, every boundary file pins the exact calls and hand-offs it
  makes, and an adapter file that makes one fails the gate. Four previously
  unclassified websocket reads now go through the seam that owns them, and the
  replay purge's two deletes stay exactly where they are, pinned. No behaviour
  change.

## v1.2.0-alpha.4

**62 bug fixes**, all user-visible, plus repository work that changes nothing an
operator can see. Fixes first; the repository half is the short block at the end.

### Login & connection

- Connecting with a failed role lookup silently made you a plain **member** — it
  now fails closed instead of guessing.
- **Banned users could still connect.** Ban status is re-checked on connect.
- Reconnecting left a **phantom voice E2EE key holder** and a stale voice-channel
  marker behind.
- Typing indicators in DMs could **disconnect you** under load.

### Voice

- Moderator mute and deafen are **preserved across a channel move** — they were
  silently dropped.
- Voice E2EE keys **re-sync on reconnect**, and a departed peer's key is always
  retired so a replayed announce cannot overwrite a fresh one.
- A kicked client no longer receives frames.
- A rolled-back join now reaches everyone present, including people without
  permission to read the channel.
- A **failed microphone unmute now shows as failed** instead of quietly
  reporting you as unmuted.
- Noise suppression rebuilds correctly after a microphone restart.

### Mentions

- **`@here` no longer behaves like `@everyone`** — the two are distinguished.
- Mention badges are reversed on delete, purge and account deletion, and can no
  longer be reversed twice.

### Messages & files

- Deleting a message now **actually deletes its attachment files**.
- A failed avatar upload no longer deletes a committed file's reference.

### Accounts & admin

- The `require_2fa` enrollment gate misfired after a temporary ban lapsed, and
  applied its precondition to unrelated settings.
- A DM partner with no live connection now shows **offline everywhere** — it was
  inconsistent between views.
- Plugin installation rolls back properly when it fails.
- The diagnostics endpoint honours trusted proxies.

### Desktop app

- Fixed event-listener leaks in the message list, member list, emoji picker,
  quick switcher, sidebar popovers and drag-reorder.
- Recent emoji, channel mutes and custom status are now **per-server** instead of
  bleeding between servers.
- The DM sidebar filter survives updates, the call button cannot redial, the
  incoming-call banner uses nicknames, and Ctrl+I unwraps correctly on bold text.

### Repository — no runtime effect

Phases B0 and B1 of the
[repository-health roadmap](docs/archive/plans/repo-health-roadmap-2026-08-23.md).
Desktop behaviour, release asset names and the update contract are unchanged by
design. Three items affect anyone holding a working copy or a fork:

- **`Client/tauri-client/` is now `Client/`** (#1411). Rebase an in-flight
  branch rather than merging across the move.
- **The Go module is now `github.com/J3vb/OwnCord/Server`** (#1417), was
  `github.com/owncord/server`.
- **The protocol schema is now `protocol/schema.json`** (#1417), was
  `docs/protocol-schema.json`.

One command runs what CI gates on, Windows and Linux, no `make` needed:
`npm run bootstrap`, then `npm run check`. Go-only contributors still do not
need Node.

## v1.2.0-alpha.3

- **fix:** eight bug-hunt batches closed **199 verified defects** since
  `v1.2.0-alpha.2` — 30 in #1366/#1367, 110 in #1369–#1372, 34 in #1374 and
  25 in #1375 — each fixed test-first with the failing assertion watched red
  against the unpatched code. The behavioural consequences worth knowing
  about are listed below; the rest are one-line correctness fixes with no
  operator-visible change.
- **security(client): voice E2EE was never actually enabled** (#1370). The
  full ECDH/HKDF/AES-GCM key exchange completed, the room key was set, and
  the UI showed 🔒 Secured — but `createRoom` never called
  `room.setE2EEEnabled(true)`, so every audio and video frame reached the
  SFU in plaintext. It is enabled now, and a dead E2EE worker is no longer
  invisible to the Secured badge. Related voice-crypto fixes: a joining key
  holder sent its room-key offers _before_ its own announce, so existing
  participants dropped them as "unknown peer" (#1370, #1374); rotation
  offers exceeded the server rate limit in large channels and permanently
  starved the same peers; both rotation paths and the reconnect-to-Secured
  path now carry session-generation guards; a departing peer's ephemeral
  key is retired on leave so a replayed pre-leave announce cannot overwrite
  the fresh key they rejoined with (#1372, #1374). The client also refreshed
  its LiveKit token every 23 hours while the server mints it with a 5-minute
  TTL, so auto-reconnect failed for any voice session older than five
  minutes (#1370).
- **security(server):** access-control holes (#1369–#1372, #1374, #1375) —
  `voice_join` into a 1:1 DM had no block gate, so a blocked user could
  enter the blocker's DM voice room; the attachment-serve admin bypass let
  an ADMINISTRATOR download files from private DMs they were not in; the
  archived-channel read-only gate covered `SendMessage` only, so edit,
  reaction, pin, purge, delete and `channel_focus` still mutated or
  subscribed to archived channels (every write sink now routes through one
  `requireChannelWritable` gate); `EditMessage` and `handleReaction` DM
  detection failed _open_ on a `GetChannel` error, skipping the block gate;
  group-DM creation only block-checked the creator, letting a third party
  force two users who blocked each other into a shared room; an invisible
  user's real custom status leaked on both presence emitters; `PATCH
/users/{id}` with `banned` + `role_id` committed and broadcast the ban
  before authorizing the role change; admin API-token creation accepted a
  negative `expires_hours` and minted a token that never expires; upload
  rejections echoed raw storage errors (absolute server paths) to any
  authenticated user; the GIF proxy's log redaction missed the
  percent-encoded API key; `chat_command` was the only client message type
  without a rate limiter while each frame ran a WASM plugin invocation; and
  the login and typing rate limiters built their keys from _unvalidated_
  input, letting an unauthenticated caller pin unbounded heap for six hours.
- **fix(auth):** accounts whose username contains `'`, `"` or `&` were
  permanently unloggable — registration HTML-escaped the name but login did
  not — and a profile rename to such a name locked the user out (#1370). If
  you had users hit this, they can log in again with no action on your side.
  Also: message search returned 500 for any query containing a hyphen (the
  one FTS5 operator the sanitizer allowlisted); usernames with an uppercase
  non-ASCII letter could never be `@mentioned`; registration recorded the
  reverse-proxy address as the session IP.
- **server:** WS hub, reconnect and replay (#1369, #1371, #1372, #1374,
  #1375) — REST DM events never bumped the visibility watermark, while
  _every_ ordinary DM message re-emitted `dm_channel_open` and bumped the
  global watermark, forcing every other client's next reconnect into a full
  resync; the client's `lastSeq` was never reset by a full-ready resync and
  desynced permanently; cold-tier replay had no interior-gap detection, so
  events the persister dropped were skipped and presented as a complete
  resume; `buildReady` swallowed three DB errors and shipped an
  authoritative-looking empty snapshot (the client wiped its DM list, member
  list and unread badges) and dropped the user's own live voice room when
  not READ-visible; `channel_focus` could re-subscribe after a concurrent
  visibility revoke, and role demotion's live-subscription revocation was
  gated on a cosmetic role re-read; a failed reconnect handshake ran the
  full disconnect teardown twice; presence events from every source now
  share one ordered per-client FIFO.
- **server:** voice lifecycle (#1369, #1371, #1374) — a stale join's
  rollback deleted `voice_states` by user id alone, destroying a concurrent
  newer membership; deleting a voice channel raced a concurrent `voice_join`
  into a permanent hub/SFU ghost no sweep could heal; the stale-state sweep
  could delete a just-committed join's row, leaving the client in voice with
  no DB row; `handleVoiceJoin` handed out a live 5-minute LiveKit credential
  _after_ a concurrent kick/move/revocation had already torn the membership
  down (the token is now withheld); the `participant_left` webhook never
  told the leaver, and a transient DB read error on `participant_joined`
  ejected a legitimate participant mid-call; `voice_mod_move` lacked the
  archived-channel gate; `CleanupVoiceForChannel` resolved an empty
  `voice_leave` audience because both callers archive first. Camera and
  screenshare now draw from the same per-channel `voice_max_video` budget —
  screenshare had no cap check at all, and the camera gate did not count
  screensharing occupants.
- **server:** DM and message fan-out (#1369, #1371, #1372, #1375) — a DM
  send, edit, delete or reaction survived a transient participant lookup
  failure by silently dropping live fan-out to everyone including the
  sender; emoji create/delete and group-DM creation tied their broadcasts to
  the request context, so an aborted request committed the mutation and
  skipped the event; slow mode consumed its cooldown token before content
  validation, so a rejected send locked the composer for the full window; an
  attachment-metadata read failure broadcast the message with no
  attachments; `GET /channels/{id}/pins` had no LIMIT and failed permanently
  past ~32k pins; pinning a soft-deleted message returned 500;
  `LinkAttachmentsToMessage` no longer claims a user's live avatar as a
  message attachment; `PATCH /channels/{id}` now rejects a blank name.
- **server:** admin and plugins (#1369, #1370, #1372, #1375) — "Restore
  backup" wrote to a hardcoded `data/chatserver.db`, so it silently no-oped
  on any server with a configured `database.path`; the WAF inline engine
  rejected every request body ≥ 1 MiB, breaking plugin install and large
  avatar uploads when `waf_enabled` was on; self-account-deletion emitted no
  `member_ban`, so every other client kept the deleted user; the admin live
  log stream blanked every error attribute to `{}`; `CheckForUpdate` had no
  in-flight dedupe and stampeded GitHub on cache expiry; a failed self-update
  swap left every client counting down to a restart that never came (a
  corrective `update_aborted` is now broadcast, and deferred cleanup runs
  before the restart exits — on Windows that file-handle release is the
  reason the restart exists). Plugin enable/re-install left
  `plugins.enabled = 1` while the runtime instance was deactivated, and
  uninstall reported success while the on-disk directory survived and
  resurrected the plugin on the next start.
- **fix(client):** voice reliability (#1366, #1367, #1370–#1372, #1374,
  #1375) — a failed voice channel-switch left the user live in the call
  (mic hot, audio flowing) with the voice UI hidden and no way to leave;
  selecting the "Default" microphone (or losing the pinned one to a hot
  unplug) never changed the capture device; a camera or screenshare disable
  that completed while the enable's `publishTrack` was in flight left the
  server and every peer believing it was on (`leaveVoice` and reconnect
  teardown now bump the same generation guard); a `VIDEO_LIMIT` rollback
  assumed the camera and tore down a working camera while leaving refused
  screen tracks published — it now correlates by envelope id; auto-idle's
  return-to-online `presence_update` was always swallowed by the 1-per-10s
  limiter, so every user showed Idle to everyone else after their first idle
  period; connection-quality degradation was never reported; a group-DM
  decline silenced every other participant's ring and never reached the
  caller.
- **fix(client):** messaging and stores (#1366, #1367, #1369, #1372) —
  re-opening a channel visited earlier in the session rendered a permanently
  stale window (live broadcasts only cover the focused channel; the tail is
  now refetched); the virtual scroll window never followed the scroll
  position, so rows past the initial overscan rendered as blank space; a
  scroll-up page past the 500-row cap deleted the user's pending/failed
  rows, the only copy of their composed text; the scroll-to-bottom button
  and "Jump to Present" pill scrolled out of view exactly when they became
  visible; a user named exactly "System" had every message rendered as a
  server notice with no moderation controls; DM permalinks failed until the
  DM had been opened once; the reaction picker dropped the server's custom
  emoji; Ctrl+K was dead with CapsLock on; the composer's slow-mode cooldown
  was applied to whichever channel was mounted, not the one that sent.
- **fix(client):** settings, session and platform (#1367, #1370–#1372,
  #1375) — the built-in light theme overrode only 4 of ~45 tokens (composer
  and inputs near-invisible), the Font Size slider and High Contrast toggle
  were no-ops, and the tray Status menu bypassed the client's own status
  state so a tray-set Do Not Disturb silenced nothing; a failed TOTP verify
  tore down the overlay so the code could not be re-entered; channel
  create/edit/delete modals locked up permanently on an API failure; login
  to an IPv6-literal host was impossible; a host stored with an explicit
  `:443` lost its bearer token and cert-pinned proxy on attachment fetches;
  one malformed stored server profile discarded _all_ saved profiles; a
  banned/revoked token reconnected forever if the session ended before
  MainPage mounted; a previous server's block list, collapsed categories and
  DM notes bled into the next server; the Rust HTTP proxy tunnel's data
  phase had no deadline, so a remote that completed TLS then went silent
  parked the connection forever (bounded at 600s — loose on purpose, this
  path carries uploads); the autostart toggle raced its own write.
- **infra:** observability, backups, guardrails and deployment hardening
  (#1376). **`/health` now returns a real verdict** — hub dispatch-loop
  liveness, a bounded DB ping and a free-disk check, answering **503 with a
  subsystem reason** (`hub`, `database`, `disk`) when degraded; results are
  cached so the unauthenticated endpoint cannot amplify load. Point uptime
  monitors at it and treat any 503 as actionable. **The hub's panic breaker
  now exits the process** so a supervisor can restart it, instead of leaving
  broadcast delivery silently dead while clients still appear online — if
  you run the bare binary without a supervisor, use the new hardened
  `deploy/owncord.service` systemd unit (see "Running as a Linux Service").
  **Backups now actually run:** `backup_schedule` and `backup_retention`
  had existed in the admin panel since the initial schema but were never
  read by any code; the 15-minute maintenance loop now enforces them,
  verifies each backup with `PRAGMA integrity_check` (and again before a
  restore may overwrite the live DB), and prunes by age keeping the newest.
  Expect backup files to start appearing and pruning for the first time.
  `/api/v1/metrics` gains reconnect-tier, backpressure, DB-writer-wait,
  permission-cache, `ws_conn_rejects` and `disk_free_mb` signals, and the
  declared-but-never-recorded OTel instruments are wired. Upload storage
  failures return **507** instead of blaming the client with a 400. A
  single-process lock beside the SQLite file makes a second server process
  fail fast instead of silently fighting the first. **Unknown config keys
  now warn at startup** (a typo previously kept the default silently), and
  startup warns when `admin_allowed_cidrs` is customized while
  `trusted_proxies` is empty. Shutdown now joins the pruner and maintenance
  loop before the DB closes, drains HTTP handlers into a live hub, and skips
  the 5s client-notice window when nobody is connected. Write-path work:
  no-op read-state UPSERTs are skipped, boot-time `ANALYZE` runs only when a
  migration applied, role-scoped override changes evict only that role's
  members from the permission cache, and connect/disconnect presence passes
  through a 300ms latest-wins coalescer (wire format and seq ordering
  unchanged).
- **config:** new keys, all defaulting to current behaviour (#1376) —
  `server.max_ws_connections` (0 = unlimited; over the cap answers 503 +
  Retry-After), `server.metrics_allowed_cidrs` and
  `server.livekit_webhook_allowed_cidrs` (both fall back to
  `admin_allowed_cidrs`, so a central Prometheus scraper or an
  externally-hosted LiveKit no longer requires widening the admin
  perimeter), `database.max_readers` (0 = auto), `backup.dir`
  (`data/backups`), `security.auth_rate_limit_multiplier` (1.0; raise for
  shared-NAT communities), `event_persistence.replay_ring_size` (1000) and
  `event_persistence.replay_cold_limit` (5000 — watch `reconnect_tier_full`
  before raising). Three stored-but-inert admin settings (`server_icon`,
  `max_upload_bytes`, `voice_quality`) are now shown read-only with a
  pointer at the real `config.yaml` keys instead of pretending to apply.
  Documented in `docs/server-configuration.md`.
- **deploy:** new `chatserver healthcheck` subcommand probes `/health`
  pinning the server's own certificate from disk (WebPKI when none exists,
  i.e. ACME) and is now the docker-compose healthcheck — the distroless
  image has no shell; plain `docker compose` only _surfaces_ unhealthy, pair
  it with a watchdog for auto-restart. Compose gains json-file log rotation
  (`10m` × 3) on both services. `release.yml` now cold-boots the freshly
  built server binaries and Docker image and probes them healthy **before
  anything is signed or pushed** — the release feed drives signed
  self-updates, so a binary that compiled but died on boot would previously
  have shipped itself to every auto-updating instance. New "Reverse Proxy
  Topology" docs section (nginx snippet; only WebRTC media ports need to be
  directly reachable, `/livekit/*` is already proxied). Release binaries
  are built with Go 1.26.6 (stdlib CVE fixes flagged by govulncheck).
- **migrations:** **031** normalizes legacy `sessions.expires_at` values to
  RFC3339-UTC and adds `idx_sessions_expires_at`, so the 15-minute expired-
  session sweep is an index lookup instead of a full-table scan on the
  writer. Applies automatically on first start; no operator action needed.
- **protocol:** no wire changes — `docs/protocol-schema.json`,
  `message_types.go` and `protocolTypes.ts` are byte-identical to
  `v1.2.0-alpha.2`. Older clients and servers interoperate unchanged.
- **fix(ws):** the LiveKit health check shared the process-wide
  `http.DefaultTransport` pool with every other user in the server; it now
  owns a private transport (#1356).
- **chore:** bug-hunt tooling under `.claude/` (fix pipeline, findings
  ledger, circuit breaker, single-finder hunt with graph-fed targeting —
  #1361–#1365, #1373); dependency bumps (OTel 1.45.0, koanf, sqlite,
  eslint/oxlint/knip/typescript-eslint, tauri-plugin-updater, GitHub
  Actions; #1353–#1360). No runtime impact.

## v1.2.0-alpha.2

- **feat(client):** the login form has an **Auto connect** checkbox under
  Remember password. Ticking it makes that server connect automatically on
  launch — the same setting as the auto-login button on a server card, so
  the two stay in sync, and as before only one server can be auto-connect
  at a time.
  Ticking it also forces Remember password on and locks it: auto-connect
  replays the stored token, which is only written when the password is
  remembered, so the two cannot be set independently without producing a
  setting that silently does nothing.
- **fix(client):** Remember password works again. The password was saved to
  the OS keyring but never returned to the client over IPC, so the login
  form could not prefill it — the box appeared to work and did nothing.
- **fix:** three bug-hunt sweeps closed **233 verified defects** since
  `v1.2.0-alpha.1` — 26 in #1328, 107 in #1331, 100 in #1332 — each fixed
  test-first, with the failing assertion watched red against the unpatched
  code before the patch landed. The behavioural consequences worth knowing
  about are listed in the nine entries below.
- **server:** WS hub reconnect and replay hardening (#1328, #1331).
  Cold-tier replay used to truncate silently instead of forcing a full
  ready, and a retention-pruned event log was accepted outright as a
  complete resume — the highest-impact fix in #1331, since any client whose
  reconnect gap crossed the 24h retention default was permanently desynced.
  Resume also silently dropped the focused channel's topic subscription,
  stopping message delivery until the user manually switched channels; it
  is now restored during the handshake. `visibilityChangeSeq` can now only
  move forward across its three writers — it previously could regress and
  skip a required resync.
- **server:** voice/E2EE key-holder election and audience gating (#1328,
  #1331) — three key-holder desync bugs (no client demotion path, peer keys
  cleared on reconnect, missing re-election on the webhook and
  fresh-reconnect paths), plus re-election wired into the sweep and
  channel-cleanup paths. Voice events were READ-filtered while membership
  is CONNECT-only, so participants in that gap silently missed
  `voice_leave`, stalling key-holder election and forward-secrecy rotation.
  Deleting a channel now evicts its voice participants first — the cleanup
  function existed but had zero production callers, so the FK cascade used
  to strand them silently. Moderator mute/deafen now survives a
  voice-channel switch; joins to non-voice channels are rejected; archived
  channels are read-only and unjoinable.
- **security(server):** roles/permissions (#1328, #1331) — `UpdateRole`
  allowed position collisions that `CreateRole` already rejected, so tied
  positions could read as equal rank in every hierarchy comparison; it now
  matches `CreateRole`'s validation. `can_send` is now recomputed per client
  on every role/override change, so a permission change takes effect for
  connected clients immediately rather than waiting on a reconnect.
- **server:** attachments and admin data-safety (#1331) — migration **030**
  unlinks attachments on message delete instead of cascading, so a cascaded
  channel/DM delete no longer strands uploaded files on disk with no
  reclamation path. The 15-minute orphan-attachment sweep was deleting every
  avatar in the instance (avatars are, by design, attachments with no
  message link) on its first tick past the grace period, permanently 404ing
  every profile picture; a second bug in the same sweep collapsed the
  one-hour grace period to effectively zero, from a TEXT-comparison mismatch
  between an RFC3339 cutoff and SQLite's own timestamp format. A failed
  backup restore used to truncate the live database to zero bytes with no
  rollback, while the server kept answering requests against the now-closed
  DB and falsely claimed a restart was underway — it now restores the
  pre-restore safety copy on failure and requests the restart honestly.
  Also fixed: personal data is cleared on account deletion, banned users are
  excluded from owner lookup, the silent 1000-member roster cap is gone, and
  a sender's own read state now advances on send. Migration applies
  automatically on first start; no operator action needed.
- **protocol:** a new READ-gated `active_channel_id` auth field (#1331)
  restores the focused-channel subscription during the reconnect handshake
  itself, closing the window before the post-`auth_ok` `channel_focus` round
  trip lands. `protocol.md` also corrects the presence table, which had
  incorrectly documented all presence events as sequenced. Older
  clients/servers are unaffected — it is a new, ignorable field.
- **security(client):** identity/TOFU and transport (#1332) — an in-flight
  change to scope the identity keypair by host _and_ user id would have
  re-minted a fresh key on every existing install, firing the TOFU "verify
  out-of-band" re-pin warning at the entire alpha population simultaneously,
  exactly the pattern that teaches users to click through the one warning
  meant to matter. The legacy host-only key is now adopted into the scoped
  name instead, saving before deleting so a partial failure cannot strand a
  user with neither key. Switching hosts carried the previous server's
  bearer token forward into the next login request; `api.setConfig` now
  drops it when the host changes without a replacement. A hand-copied,
  un-lowercased host normalizer in `main.ts` meant an uppercase hostname's
  cert-mismatch _reject_ path skipped `disconnect()`/`clearAuth()`, leaving
  a user who refused a changed certificate still connected to that server —
  the single lowercased implementation in `ws.ts` is now shared everywhere.
- **fix(client):** voice mic/camera reliability (#1331, #1332) — six
  separate paths could republish the microphone without checking the user's
  mute state (the audio-device fallback, selecting "Default" input,
  un-deafening, `retryMicPermission`, a stale PTT ownership latch, and
  auto-reconnect's `restoreLocalVoiceState`), each producing a hot mic while
  every remote UI still showed the user muted; all now route through
  `isMicPolicyGated()`. Camera and screenshare kept publishing to the SFU
  after the user turned them off during the OS device picker. Enhanced Noise
  Suppression silently disabled the input-volume slider and VAD gate because
  `livekit-client`'s own `replaceTrack` call landed after ours. A key-holder
  promotion arriving mid voice-setup was clobbered, ejecting the joiner
  after a timeout only it could have resolved.
- **fix(client):** messaging and store reliability (#1328, #1331, #1332) —
  sequenced DMs could jump the FIFO ahead of `sendHigh`, permanently losing
  an event dropped before flush. A full-ready resync left every loaded
  channel with a permanent hole in its history, because that tier never
  replays `chat_message` frames; loaded windows are now invalidated and the
  active channel refetched. The WS error handler only bannered
  `RATE_LIMITED` and `FORBIDDEN`, so every other server error code — for
  example a rejected `chat_edit` — was dropped in silence while the
  optimistic "Message edited" toast still fired. A message whose
  `chat_send_ok` was lost to the same disconnect that forced a resync could
  render twice; the optimistic row's id-based dedup now shares the
  content-based match predicate `addMessage` already used. Replay detection
  compared the server's `created_at` against the client's own clock, so a
  self-hosted server without NTP made every live message after a reconnect
  look like a replay and silently killed its notification; both sides now
  use an estimated server-time skew.
- **fix(client):** UI defects (#1331, #1332) — the quick-switcher could
  mount a second overlay, orphaning a body-mounted backdrop that blocked all
  input until reload. The status-picker stylesheet targeted a root element
  the component never toggles; a same-branch repair then left the status dot
  itself 0×0 and unclickable, now fixed together with a test pinning the
  stylesheet to the classes the component actually emits. The attachment
  remove button and the failed-send Retry/Discard buttons did nothing;
  drag-reorder's phantom-drag latch and permission gate are fixed; keyboard
  Tab could escape every modal because hidden (`display: none`) controls
  were still counted as focusable.
- **fix(client):** the user profile popup is styled correctly again
  (`a308f81`).
- **fix(client):** Vite no longer watches `src-tauri/`, so a running dev
  server does not rebuild the frontend when Rust sources or build artifacts
  change (`cdcfc03`).
- **fix(release):** the stripped Linux AppImage is signed from the
  environment-provided key instead of a temporary key file (`9d75890`) —
  release-pipeline only, no operator action needed.
- **docs:** full documentation audit against `5630aa1` — reference docs,
  architecture pages, and UX specs corrected; plans and prior audits given
  verified statuses; see `docs/audit-2026-08-04-docs-and-coverage.md`.
- **security(server):** closed the three 2026-08-04 review findings — the
  channel role-override **DELETE** now enforces the same hierarchy guard as
  PUT (A-2026-08-01); the admin channel list/edit/delete surface no longer
  sees DM channels, answering 404 for their ids (A-2026-08-02); DM call
  rings respect blocks like every other DM interaction (A-2026-08-03).
  Behavioural note: deleting a channel override for a _nonexistent_ role now
  returns 404 (was 204), matching PUT.
- **server:** migration **029** drops the never-used `sounds` table (dead
  since the initial schema; A-2026-07-13). Applies automatically on first
  start; no operator action.
- **protocol:** the plugin command family (`chat_command`, `command_reply`,
  `plugin_broadcast`) is now part of `protocol-schema.json` and the
  generated constants (27 client→server / 39 server→client). Wire strings
  are unchanged — no client or plugin impact.
- **chore(client):** dead modules deleted (`ServerStrip`, `FileUpload`,
  `reconcile`, a stray worklet copy, orphan sounds API methods) and the
  unused tauri-typegen pipeline retired (`src/generated/**`, its CI steps,
  config block, and build-dependency).
- **ci:** knip is now blocking; Playwright specs are typechecked
  (`typecheck:e2e`); three orphaned native e2e specs run again;
  `claude.yml` actions are SHA-pinned; the PR template asks for docs
  updates per the architecture maintenance rule.
- **tests(client):** the TOFU certificate ceremony has e2e coverage
  (first-use + mismatch journeys), and `modalFactory` is fully covered.
- **security(client):** the voice-E2EE identity pin lookup fails **closed**
  on keyring errors (DC-08): a transient store failure used to read as
  "never pinned", silently sending a pinned peer down the first-sight path
  and re-pinning whatever key the server delivered. An unreadable pin store
  now rejects the peer's announce, writes nothing, and shows a distinct
  amber "could not check" badge until the store recovers.
- **feat(client):** accessibility pass over the modal/overlay stack
  (DC-13): every modal is a labelled `role="dialog"` with a focus trap and
  focus restore, Escape maps to each dialog's safe action, the settings
  sidebar is a keyboard-navigable tablist, the quick switcher and composer
  autocompletes are wired as combobox/listbox, the emoji/GIF pickers are
  keyboard-operable, and toasts/typing announce via polite live regions.
- **feat(client):** UX polish (DC-12): deleting the active channel now
  says so in a toast; reactions toggle optimistically with rollback on
  failure; the role-change menu can no longer double-fire; a document-level
  listener leak in channel drag-reorder is fixed.
- **feat(admin):** restoring a backup now writes a `backup_restore`
  audit-log row (DC-09). The row is written before the pre-restore safety
  copy, so it lives inside the `pre_restore_*.db` backup — the restored
  database itself cannot carry it (the restore replaces the file).
- **ci:** the `-tags wazero` / `-tags otel` Go tests now actually run in CI
  (DC-06) — previously those variants were only compiled, leaving ~600
  lines of plugin/telemetry tests permanently dark.
- **tests(client):** e2e journeys for voice-E2EE identity verification
  (badge states + mismatch modal, driven through the real crypto path) and
  the updater (banner → progress → auto-relaunch), plus an accessibility
  smoke; full web suite now 291 tests.

- **server/admin:** in-place self-update is refused in container
  deployments (503 `CONTAINER_DEPLOYMENT`; the shipped image sets
  `OWNCORD_CONTAINER=1`, bind-mount operators can set `0` to opt back in).
  Container upgrades are image pulls; `GET /admin/api/updates` now reports
  `can_apply` and the admin panel says so instead of offering the button.
- **ci:** the full client e2e suite now blocks merges (DC-07); a new
  non-blocking `admin-e2e` job drives the admin panel against a real server
  (first-run wizard, channel CRUD, audit log, re-login).
- **docs:** the dependency pinning/review policy is written down in
  `docs/contributing.md`, closing the last 2026-04 audit carryover that was
  still undecided.

## v1.2.0-alpha.1 — Discord feature parity

> **Project reset note:** OwnCord has re-entered alpha. The `v1.0.0` release is
> superseded; versioning continues forward from `v1.1.0-alpha.N` so deployed
> servers and clients keep receiving updates. This release bumps the minor to
> `v1.2.0-alpha.1` to mark a large feature drop. Releases are published to this
> repository's [Releases](https://github.com/J3vb/OwnCord/releases) page,
> including a full source snapshot with every release.

This release closes most of the feature gap against basic Discord (see
[docs/archive/plans/discord-parity.md](docs/archive/plans/discord-parity.md) for the full
gap analysis and per-item detail). The work landed as six phases plus a
pre-release security and performance review.

### Messaging & mentions

- **Real mentions.** `@username` is now resolved server-side against unique
  usernames (address-shaped text like `mail@example` is rejected), stored per
  message, and carried on the wire — so a mention notifies, highlights the
  message, and drives a red per-channel mention badge distinct from the plain
  unread count. `@everyone` / `@here` are gated on a new `MENTION_EVERYONE`
  permission (`@here` skips offline and invisible users). `#channel` names
  render as clickable navigation chips, and the composer gains an `@`
  autocomplete.
- **Markdown rendering.** Messages render Discord-flavoured markdown — bold,
  italic, underline, strikethrough, spoilers, block quotes, headings, lists,
  masked links (`http(s)` only), and fenced code blocks with a language tag
  and lightweight syntax highlighting. Rendering is a strict DOM builder with
  no `innerHTML`. `Ctrl+B/I/U` wrap the selection in the composer.
- **Custom emoji.** Server emoji can be uploaded and managed (admin panel,
  `MANAGE_SERVER`); `:shortcode:` renders inline in messages (jumbo when a
  message is emoji-only), appears in the picker and a `:`-autocomplete, and can
  be used as a reaction.
- **Message navigation.** Search results, pinned messages, reply previews, and
  message permalinks (`owncord://message/…`, copyable from the hover bar) all
  jump to the target — fetching a window around it when it is not loaded, with
  a "Jump to Present" affordance. Reactions show a who-reacted tooltip on
  hover, video and audio attachments get inline players, and a "NEW" divider
  plus explicit Mark as Read / Mark All as Read round out read state.
- **Bulk delete.** `POST /channels/{id}/messages/purge` soft-deletes the newest
  N messages (`MANAGE_MESSAGES`), broadcasting one `chat_bulk_deleted` event.

### Roles, permissions & moderation

- **Role management.** Roles are now first-class: create, edit, delete, reorder,
  and edit permission masks and colours from the admin panel, all gated on
  `MANAGE_ROLES` and bounded by the actor's own position (you cannot touch a
  role at or above your rank, nor grant a permission bit your own role lacks).
- **The permission bits are live.** The six previously-decorative bits
  (`MANAGE_CHANNELS`, `KICK_MEMBERS`, `MUTE_MEMBERS`, `MANAGE_ROLES`,
  `MANAGE_SERVER`, `VIEW_AUDIT_LOG`) are now enforced per admin route group, so
  a Moderator role can actually moderate without being a full Administrator.
- **Per-user channel overrides.** Channel permissions resolve in Discord's
  order — base role → role override → user override — with a tri-state override
  matrix editor (role or user) in the admin panel.
- **Voice moderation.** Holders of `MUTE_MEMBERS` can server-mute, server-deafen,
  move, or disconnect a lower-ranked user; a server mute is enforced at the SFU.
- **Channel management from the desktop client.** Topics render and are editable,
  plus slowmode, an NSFW flag (with a per-session age gate), and voice
  user/video limits. Categories are now free text (any type under any name).

### Social & profiles

- **Profiles.** Avatar uploads (replacing letter-initials everywhere), display
  names (with the `@username` handle preserved for mentions), an about/bio, and
  a custom status line.
- **Presence.** Invisible is now a real status that never leaks to other users
  and survives a reconnect (the previous flash-online-on-connect bug is fixed);
  a 10-minute auto-idle that never overrides a manual status.
- **Group DMs** (2–10 participants, name, leave), **DM calls** with ringing
  (Call button + incoming-call banner over the existing DM voice path), and
  **per-channel notification mutes** (mentions still notify; other noise is
  silenced).
- **Quick wins from phase 1.** Block/unblock from the member menu, temporary
  bans, server-driven role colours, a mounted profile popup, and archived
  channels that actually hide.

### Security & performance review (pre-release)

- Channel-override endpoints now enforce grantability: a `MANAGE_CHANNELS`
  holder cannot grant itself or a user a permission bit its own role lacks,
  closing a privilege-escalation path.
- DM voice events (`voice_state`/`voice_leave`) are delivered only to the DM's
  participants instead of every user with base `READ_MESSAGES`.
- Voice moderation cannot reach a private DM call the actor is not part of.
- Mention-count bookkeeping is batched (one writer exec per 500 readers instead
  of one per reader) and resolved against a set; the markdown parser's
  bracket matching is amortized-linear; video/audio attachment blobs are
  LRU-capped and revoked, and cleared on logout.

### Test hardening (pre-release)

The hostile-input surface is now covered by Go native fuzzers and
client-side property tests (mention/emoji parsing, FTS query sanitizing,
permission resolution, markdown tokenizing, filename/path sanitizing,
content sanitizing, credential validation, avatar URLs, LiveKit webhook
identities), which found and fixed two real bugs:

- **Zero-dimension images are rejected.** A GIF decoding to height 0, and a
  VP8 keyframe with an all-zero size field, both passed the image size guard
  as "small". `imageDimensions` now rejects non-positive dimensions centrally.
- **Upload filenames stay safe basenames.** `/` survived sanitizing verbatim
  (`filepath.Base("/")` is `"/"`), and over-length names were truncated
  mid-rune into invalid UTF-8. Both are fixed at the sanitizer.

Also added: a full migration-chain and pre-parity (019) upgrade round-trip
test, a protocol-schema/generated-constant drift test, a 200-client hub
load/soak test with `goleak` verification, and a blocking `@parity`
Playwright job covering the new parity features. Separately, a test-quality
audit rewired tests that asserted nothing (or a tautology) to assert their
claimed behaviour — no product code changed and no assertion weakened.

### Phase B — Acceleration

- **Event persistence layer (Step 7).** A new `events` table backs the
  WebSocket reconnect path. When a client's `last_seq` is too old for
  the in-memory ring buffer (~1000 events), the server now falls back to
  a SQLite query before forcing a full re-sync. The hub seeds its
  monotonic sequence counter from `MAX(events.seq)` at startup so row
  seqs and wrapped-payload seqs stay aligned across restarts. Configurable
  via the new `event_persistence` block; **enabled by default** (see
  "Behavioural changes" below).
- **Tiered reconnect telemetry.** `auth_ok` now includes a `replay_source`
  field (`"none" | "buffer" | "db"`) so clients can attribute reconnection
  behaviour. The same tier label is exported as the
  `ws_reconnect_tier_total{tier}` counter.
- **OpenTelemetry skeleton (Step 8).** Public API + no-op default
  provider in `Server/telemetry/`. Chi router middleware mounted
  unconditionally. Service-layer spans on `MessageService.SendMessage`,
  `PermissionService.HasChannelPerm`,
  `ChannelService.ListVisibleChannels`, `DMService.CreateDM`,
  `VoiceService.JoinChannel`, `InviteService.CreateInvite`,
  `ModerationService.BanUser`, `BlockService.BlockUser`,
  `UserService.UpdateProfile`. The real OTel SDK is gated behind
  `-tags otel` and is currently a placeholder; completing it is
  deferred until after the beta reset.
- **Solid.js proof of concept (Step 6).** Two leaf components migrated
  (`Badge`, `ChannelListItem`), Vite + JSX configured, store→signal
  adapter landed. The remaining vanilla components remain in place;
  migration is mechanical and tracked in the local TODO.

### Phase C — Differentiation

- **Plugin runtime skeleton (Step 9).** New `Server/plugin/` package
  with manifest parser, on-disk loader, registry, and host capability
  surfaces (`commands`, `events`, `storage`, `http`, `ui`). Manifest
  format is JSON (`plugin.json`); the design's TOML format is gated
  behind the `-tags wazero` build and tracked locally.
- **Plugin admin REST surface.** Lifecycle endpoints under
  `/api/v1/admin/plugins`: list, enable, disable, uninstall, and the
  new install path that accepts a multipart zip upload, validates it
  zip-slip safe with size + symlink rejection, and atomically installs
  it. Mounted under both `AdminIPRestrict` and the
  `admin.RequireAdminAuth` session/permission middleware.
- **Plugin admin client bridge.** `pluginBridge.ts` mounts plugin UI
  tabs in sandboxed iframes with origin-validated postMessage routing.

### Security

- **SSRF defense for `http` capability.** Plugin outbound HTTP requests
  are now validated through `net/url.Parse`, suffix-matched with a dot
  boundary (so `evil-api.example.com` does not match
  `api.example.com`), and rejected for empty allowlist entries. A custom
  `Transport.DialContext` re-resolves DNS on every dial and refuses any
  resolved address in loopback / RFC1918 / RFC4193 / RFC6598 (CGN) /
  link-local / multicast / unspecified ranges. Closes the DNS-rebinding
  TOCTOU window. Response body is capped at 5 MiB.
- **Plugin manifest hardening.** `Manifest.Name` must match
  `^[a-z0-9][a-z0-9_-]{0,63}$`. Entrypoint and UI tab asset paths are
  rejected if absolute, non-canonical, contain `..`, or contain NUL
  bytes / backslashes.
- **Plugin asset handler.** Defends against symlink escapes (rejected
  at install time via `filepath.Walk` + `Lstat`) and prefix-without-
  separator path traversal (via `filepath.Rel` check after join).
- **Plugin postMessage routing.** The host bridge looks up the trusted
  pluginId via `e.source -> contentWindow` instead of trusting the
  `pluginId` field in the message body. Spoofed messages from any
  non-iframe source are dropped.

### Behavioural changes operators must know about

- **Voice now works out of the box for clients that are not on the server
  machine.** The LiveKit proxy's origin gate rejected two legitimate
  client shapes with `/livekit/rtc/v1` 403s — chat worked, voice didn't:
  the desktop client's fixed webview origins
  (`http(s)://tauri.localhost`, `tauri://localhost`) and any UI served
  from the server's own origin, whose WebSocket handshakes always carry
  that origin even though same-origin fetches omit it. Both are now
  recognized: first-party webview origins are always allowed, and an
  `Origin` whose host equals the request's `Host` is treated as
  same-origin — mirroring the default policy the chat WebSocket already
  applied, with no change to the CSRF posture (a foreign origin still
  needs an explicit `allowed_origins` entry). Rejected origins are now
  logged (`livekit proxy: origin rejected`) so the next such failure is
  diagnosable from the server log.
- **API tokens can use the admin log stream.** `POST
/admin/api/logs/ticket` required a browser login session, so headless
  clients (the `mcp-introspect` dev tool, bots) could reach every other
  `/admin/api/*` route but not `server_logs`. Tickets are now bound to
  whichever credential authenticated the request; revoking a token cuts
  an in-flight stream, exactly as session revocation always has.
- **The desktop client now actually uses the OS credential store.** The
  `keyring` crate declares no `default` feature, so the previous
  `keyring = "3"` dependency compiled its in-memory _mock_ store on
  Windows, macOS and Linux alike: saves reported success and the next
  read in the same process returned nothing, and no credential was ever
  written to Credential Manager / Keychain / Secret Service. The visible
  symptom was the voice-E2EE identity keypair being regenerated, so the
  published identity key stopped matching the key that signed the voice
  announce and peers rejected it as a possible MITM. The platform
  backends are now enabled explicitly and every write is read back
  before it is reported as saved. See
  [docs/credential-storage.md](docs/credential-storage.md).
  - **Linux builds need a new system package, `libdbus-1-dev`**, for the
    Secret Service backend. CI and release workflows install it already.
  - Users on an affected machine are logged in again and re-verified by
    their peers once, then persist normally.
- **`event_persistence.enabled` defaults to `true`.** Every broadcast
  WebSocket event is written to the `events` table, retained for
  24 hours by default, and pruned by a background goroutine every hour.
  This is a new on-disk write path that did not exist before. Disable
  it by adding to `config.yaml`:
  ```yaml
  event_persistence:
    enabled: false
  ```
- **DM events are persisted under the same retention.** Operators with
  GDPR or compliance requirements should review the retention window
  and consider setting `event_persistence.enabled: false` until a
  per-channel-type opt-out lands.
- **Plugin admin endpoints require admin session auth in addition to
  the existing IP restriction.** A previous prerelease shipped with only
  the IP gate; that has been corrected.
- **The parity work adds nine database migrations (`020`–`028`) that apply
  automatically on first boot.** They add the `message_mentions`,
  `channel_user_overrides`, and emoji-supporting tables/columns, per-user
  profile fields (`display_name`, `about`, `custom_status`), channel flags
  (`nsfw`, `is_group`), and the `server_muted`/`server_deafened` voice-state
  columns; a migration also seeds the new `MENTION_EVERYONE` permission bit
  into the Owner/Admin/Moderator roles. No manual step is required, but take a
  backup before upgrading as usual. The release also introduces new WebSocket
  message types (`roles_update`, `emoji_update`, `chat_bulk_deleted`,
  `voice_mod_*`, `voice_moved`, `voice_disconnected`, `mark_read`,
  `call_ring`/`call_incoming`/`call_decline`); older clients ignore unknown
  types, and older servers omit the new fields (the client fails safe).

### Deferred work

The project is under a feature freeze until the beta reset completes.
Explicitly deferred (not abandoned unless noted): real OpenTelemetry SDK
wiring, the Postgres backend (scaffolding removed pending real demand),
and the slash-command dispatcher (`docs/plans/slash-commands.md`). The
Solid.js migration was abandoned and its experiment fully removed
(2026-07-19) in favor of the established vanilla component pattern.
