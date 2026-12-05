# Project status

The one place that says where OwnCord is now. It is short on purpose: details
live in the [changelog](../CHANGELOG.md) and the linked pages.

**A release cannot be tagged until its version has a row in the
[Releases](#releases) table below.** `release.yml` checks this before anything
builds (`scripts/release/verify-release-status.mjs`), so add the row in the release PR,
together with the changelog section.

_Last updated 2026-12-01._

## Current release

**v2.12.0**, published 2026-12-01. It is still a beta and a hobby project:
Windows and Linux desktop (x64 and ARM64), plus a sideloaded Android app (arm64). Update the server and the
desktop app together. From 2.5 on, version numbers drop the `-beta.N` suffix.

## Releases

Newest first, one line each. The full notes are the matching section of
[CHANGELOG.md](../CHANGELOG.md).

<!-- prettier-ignore -->
| Version | Date | What it brought |
| --- | --- | --- |
| v2.12.0 | 2026-12-01 | Command Deck on every desktop screen (Settings window, People list, grouped search, menus with keys, sign-in page, forum table), the denser Log chat look, a new call view with a Stage layout, and fixes for sign-in, voice access and trusted keys. |
| v2.11.0 | 2026-11-28 | Command Deck, OwnCord's own layout, on every device with Classic one setting away, the Gunmetal theme, automatic backups of everything (uploads, keys and settings), music you choose to listen to, a speaking ring others see as the speaker does, and the fixes of a Windows and a Linux bug hunt, a full security review and a controls review. |
| v2.10.0 | 2026-11-17 | A new look for Settings, dialogs, menus and avatars, new app sounds with a Classic style, Android message and call notifications through UnifiedPush, music sharing in voice, link previews built by the server, theme background pictures, a server icon, emoji drawn as images, soft speech through Enhanced Noise Suppression, and search in threads and forum posts. |
| v2.9.0 | 2026-11-12 | A faster start and smoother chat and member lists, lighter screen shares, the Silero VAD speech model for Enhanced Noise Suppression, a call layout with tile shapes, a participant strip and pinned tiles, steadier voice switching, and an admin video cap. |
| v2.8.0 | 2026-11-04 | Share to OwnCord and notifications in the Android app, a People page with Active now, a "+" tile menu, image viewer swipes, calls that no longer freeze on a key change, an admin System health page and LiveKit card, and support bundles that remove private details. |
| v2.7.0 | 2026-10-31 | The first Android app (an APK that updates itself), a phone layout with a drawer, call bar, call screen and Push to Talk, a phone status dot, My uploads, an admin Storage page and health row, saved server logs and a voice gate in decibels. |
| v2.6.0 | 2026-10-30 | A server rail, a Media panel per channel, Discord channel import, voice channel passwords, custom CSS themes, smoother screen shares and a web client on par with desktop. |
| v2.5.0 | 2026-10-29 | Several devices at once, voice messages, stickers, videos that stream in chat, iPhone photos, animated avatars, game and music activity, zoom on streams and new role permissions. |
| v2.4.0-beta.1 | 2026-10-23 | Threads, forum channels, polls, forwarding, several roles per member, nicknames, real categories, an AFK channel, fuller group DMs, Discord-style chat and Linux on par with Windows. |
| v2.3.0-beta.1 | 2026-10-14 | A call view with tiles and pop-out, Input Mode and Push to Talk on modifier keys, a stream card with Change source, What's new after an update, faster channel switching. |
| v2.2.0-beta.3 | 2026-10-11 | Click-to-watch streams, GIF favorites, inline video, member actions behind a reverse proxy, steadier scrolling and speaking rings. |
| v2.2.0-beta.2 | 2026-10-10 | Clearer voice, steadier DM calls, a pop-out window for streams and cameras, a screen-share source picker, Linux voice fixes. |
| v2.2.0-beta.1 | 2026-10-07 | Channels open at the unread line, a Linux camera that survives a hidden window, call sounds, a fuller admin panel, one Docker container for chat and voice. |
| v2.1.0-beta.2 | 2026-10-02 | The full emoji set, server-wide search, unread count on the taskbar and tray, incoming calls noticed while hidden, a faster message list. (`v2.1.0-beta.1` was tagged but never published.) |
| v2.0.1-beta.1 | 2026-09-30 | Updates, restores and restarts no longer sign you out; voice recovers instead of dropping; rebindable global mute and deafen. |
| v2.0.0-beta.1 | 2026-09-26 | The first public beta. |

## Nightly health

Checked against workflow runs on 2026-11-25.

- **Upgrade rehearsal and drills** (`upgrade-rehearsal.yml`): red every night
  from 2026-10-02 to 2026-10-11 in the restore drill, fixed on `dev` by #2290
  (historical). Since #2307 every drill phase runs and a release is refused
  while the latest nightly is red or older than 72 hours. The scheduled runs
  on `main` passed every night from 2026-11-20 to 2026-11-25. The container
  leg's disk-full phase used to skip; since #3577 (merged 2026-11-25) it fills
  a real tmpfs volume, and it passed in two manual runs on 2026-11-25
  ([45667252808](https://github.com/J3vb/OwnCord/actions/runs/45667252808),
  [45672802673](https://github.com/J3vb/OwnCord/actions/runs/45672802673)).
  The scheduled runs have not yet run that phase.
- **Test depth** (`nightly-test-depth.yml`): fuzzing, the hub simulation, the
  long-session soak and permission mutation testing pass when the run is
  green. The run was red on 2026-11-23, 2026-11-24 and 2026-11-25: a stale
  fuzz check and the mutation dry run read files that the app had since
  reprinted. #3572 fixed both on 2026-11-25. No run after the fix has finished
  yet, so the nightly is not yet shown green. The full-client mutation
  baseline does not complete yet; its `lib-rest` shard is marked informational
  until it is fixed.
- **Supply chain** (`weekly-supply-chain.yml`): a pull request scan covers only
  the manifests it changes; the weekly scan re-scans everything. A full scan
  on `dev` was green on 2026-11-25
  ([45548533772](https://github.com/J3vb/OwnCord/actions/runs/45548533772)).
  The scheduled weekly run on `main` on 2026-11-23 was red on published advisories in two Rust crates (`cookie`, `url`) that `dev` already carries fixed versions of; `main` picks them up with the next release.
- **Web portal end-to-end lane**: blocking since 2026-12-05. It is a required
  check on `dev` and part of the release gate, and it joins a voice channel
  against a real LiveKit server.

## Roadmap

Work follows a phased roadmap set on 2026-10-10. In plain words:

| Phase | Goal                                                            | State                                            |
| ----- | --------------------------------------------------------------- | ------------------------------------------------ |
| 0     | Releases gated on real signals; small defects cleared           | Done (v2.4.0-beta.1)                             |
| 1     | Voice that feels like Discord, without state bugs               | Done (v2.3.0-beta.1)                             |
| 2     | Nothing disappears without an error; notifications that work    | Done (v2.4.0-beta.1)                             |
| 3     | Chat, DMs, members, navigation and settings on par with Discord | Done (v2.4.0-beta.1)                             |
| 4     | Larger servers and sturdier self-hosting                        | Done (v2.4.0-beta.1)                             |
| 5     | One owner for each piece of shared state                        | Done (v2.4.0-beta.1)                             |
| 6     | New features                                                    | Done (browser client v2.6.0, Android app v2.7.0) |
| 7     | Docs that cannot drift; safe protocol changes                   | Ongoing                                          |

The older B0–B10 phase plans in [plans/](plans/README.md) are history: B9 was
the last of them, and the betas above shipped after it.
