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

