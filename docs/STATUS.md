# Project status

The one place that says where OwnCord is now. It is short on purpose: details
live in the [changelog](../CHANGELOG.md) and the linked pages.

**A release cannot be tagged until its version has a row in the
[Releases](#releases) table below.** `release.yml` checks this before anything
builds (`scripts/release/verify-release-status.mjs`), so add the row in the release PR,
together with the changelog section.

_Last updated 2026-12-05._

## Current release

**v3.1.1**, published 2026-12-27. A stable release, and still a hobby
project with no support promise: Windows and Linux desktop (x64 and ARM64), plus
a sideloaded Android app (arm64). From 3.0.0 on, the previous release's app
keeps working with a newer server; 2.12 and older upgrade together with their
server. What stable means is in the [README](../README.md).

## Releases

Newest first, one line each. The full notes are the matching section of
[CHANGELOG.md](../CHANGELOG.md).

<!-- prettier-ignore -->
| Version | Date | What it brought |
| --- | --- | --- |
| v3.1.1 | 2026-12-27 | Fixes only: one title bar again after updating from 3.0 or older, no call sound in a shared Windows screen, and a long last message no longer stretches its chat tab in Command Deck. |
| v3.1.0 | 2026-12-26 | Sign in with a QR code both ways, invites as one link that opens a page on your server, Command Deck's direct messages, calls and video in a small chat window, one-step screen sharing on Windows with text and game presets, repair of lost video packets, lockdown, a join alarm, a new-member wait and a mention budget, webhooks for Slack and GitHub payloads, and one title bar on Windows and Linux. |
| v3.0.0 | 2026-12-11 | The first stable release: one protocol version for app and server, owner recovery and full-archive restore from the command line, a bind address and connection cap, Let's Encrypt tested through renewals, Android call screens over the lock screen, less memory and idle CPU, and the fixes of a security review, adversarial bug hunts, a Linux parity review, a user-journey audit and a performance pass. |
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

Checked against workflow runs on 2026-12-05.

- **Release gate**: `release.yml` refuses a release unless the latest
  upgrade rehearsal and the latest Nightly Test Depth run are both green and
  under 72 hours old (`scripts/release/verify-nightly-drills.mjs`). For Nightly
  Test Depth a run started by hand on `dev` counts as well as the scheduled
  one, since both test the same pinned `dev` revision. Its full-surface
  mutation score must also have run and passed, in a run under 72 hours old
  that started after the `dev` commit being released. A small patch release may
  use the run of the X.Y.0 it patches
  ([rules](maintainers.md#patch-release-from-main)). The newest supply-chain
  scan (`weekly-supply-chain.yml`, the Monday run on `main` or a run started
  on `dev`) must be green as well, and under eight days old.
- **Upgrade rehearsal and drills** (`upgrade-rehearsal.yml`): the scheduled
  runs on `main` passed every night from 2026-11-29 to 2026-12-04.
- **Test depth** (`nightly-test-depth.yml`): red every night from 2026-11-22
  to 2026-12-05, for several causes at once. The long-session soak saw 16
  extra retained nodes on some pages: a closed Settings panel kept its Account
  page alive through its unsaved-changes checks (fixed in #3739). One mutation
  shard failed its dry run every night since 2026-11-25: the web build test
  read the sandbox's instrumented build (fixed in #3739). The 2026-12-05 run
  also caught a file briefly over its size cap on `dev` (fixed by #3725), and
  Rust fuzzing on 2026-12-01 and 2026-12-02 tripped the pin fuzz target's own
  check (fixed by #3677). The first run after #3739 merges is the proof; until
  it is green the release gate refuses.
- **Supply chain** (`weekly-supply-chain.yml`): a pull request scan covers only
  the manifests it changes; the weekly scan re-scans everything. A full scan
  on `dev` was green on 2026-12-05
  ([47479991082](https://github.com/J3vb/OwnCord/actions/runs/47479991082)).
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
