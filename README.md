[![CI](https://github.com/J3vb/OwnCord/actions/workflows/ci.yml/badge.svg)](https://github.com/J3vb/OwnCord/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/J3vb/OwnCord?label=release)](https://github.com/J3vb/OwnCord/releases/latest)
![Status](https://img.shields.io/badge/status-stable-brightgreen)
![Go](https://img.shields.io/badge/go-1.27%2B-00ADD8?logo=go&logoColor=white)
![Tauri](https://img.shields.io/badge/tauri-v2-24C8DB?logo=tauri&logoColor=white)
![Platforms](https://img.shields.io/badge/platforms-Windows%20x64%20%7C%20Windows%20ARM64%20%7C%20Linux%20x64%20%7C%20Linux%20ARM64%20%7C%20Android-informational)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)

# OwnCord

**Your own Discord-style chat server: one small program, end-to-end encrypted
calls, and no ads, no paywall and no ID checks.**

OwnCord is a self-hosted chat app I build for me and my friends. It has text
channels, voice and video, and a server you own.

## Why OwnCord

- **Calls only your friends can hear.** Voice, video and screen share are
  end-to-end encrypted, so not even the server owner can listen in. Text is
  stored on your server, which you control
  ([what the owner can read](docs/security.md#what-you-the-owner-can-read)).
- **Light to run.** One Go program with a SQLite file, plus LiveKit for voice,
  which the server can download and run for you. A 2 vCPU / 4 GB machine
  carries about 2,000 people online ([capacity](docs/capacity.md)).
- **Nothing to pay, nobody to ask.** No ads, no paid tier, no age or ID
  checks, and phone notifications without Google services.
- **Easy to move in.** It looks and feels like what your friends already use,
  and the admin panel imports a Discord channel export with its history.

> **Stable, and still a hobby project.**
> I build this for fun and run it for a small group of friends. It is not a
> product, and there is no support promise. What stable means:
>
> - Only the newest release gets fixes.
> - The previous release's app keeps working with a newer server.
> - Upgrades only go forward: going back to an older version means restoring
>   a backup.
> - Your data and settings carry over when you upgrade.
>
> **Coming from 2.12 or older?** 3.0.0 changes how the app and server talk, so
> they upgrade together: update the server to 3.0.0 first, and its apps then
> offer the 3.0.0 update by themselves. Until then, 2.12 apps keep working
> with it. The promise that the previous release's app works with a newer
> server starts at 3.0.0.

OwnCord has two parts:

- a **Go server**, which you run on a spare computer or a VPS
- a **desktop app**, built with Tauri, which your friends install. There is
  also an experimental **Android app**, and the server can host a **browser
  client** for people who do not want to install anything.

You start the server, give your friends an invite code, and that is it.

<p align="center">
  <img src=".github/images/Client.png" alt="OwnCord client in the Command Deck layout" width="700">
  <br><em>Command Deck, the layout a new install starts with</em>
</p>

<p align="center">
  <img src=".github/images/Client-classic.png" alt="OwnCord client in the Classic layout" width="700">
  <br><em>Classic, one switch away in Settings</em>
</p>

<p align="center">
  <img src=".github/images/loginpage.png" alt="Sign-in page with the server list" width="340">
  <img src=".github/images/Admin_Panel.png" alt="Admin panel dashboard" width="340">
</p>

## Start here

| I want to…                              | Read                                                         |
| --------------------------------------- | ------------------------------------------------------------ |
| Get a server running quickly            | [docs/quick-start.md](docs/quick-start.md)                   |
| Run the server on Linux with Docker     | [docs/deployment.md](docs/deployment.md#docker-linux)        |
| Let friends connect without router work | [docs/tailscale.md](docs/tailscale.md)                       |
| Open ports on my router myself          | [docs/port-forwarding.md](docs/port-forwarding.md)           |
| Install the desktop app on Linux        | [docs/linux-install.md](docs/linux-install.md)               |
| Use OwnCord on my Android phone         | [docs/android.md](docs/android.md)                           |
| Change a server setting                 | [docs/server-configuration.md](docs/server-configuration.md) |
| Keep my server and members safe         | [docs/security.md](docs/security.md)                         |
| Know how many people one server holds   | [docs/capacity.md](docs/capacity.md)                         |
| Know what OwnCord does not do           | [docs/known-limitations.md](docs/known-limitations.md)       |
| Build it myself or contribute           | [docs/contributing.md](docs/contributing.md)                 |
| See how it is built                     | [docs/architecture/](docs/architecture/README.md)            |
| Find any other document                 | [docs/README.md](docs/README.md)                             |

## What works today

| Area                            | Status             |
| ------------------------------- | ------------------ |
| Text chat                       | Stable             |
| Voice and video                 | Stable             |
| Admin panel                     | Stable             |
| Windows app (x64)               | Stable             |
| Linux app (x64)                 | Stable             |
| Browser client (off by default) | Stable             |
| ARM64 builds                    | Works, less tested |
| Android app                     | Experimental       |
| Plugins                         | Experimental       |

Security is reviewed in regular passes. Each review is a dated audit, listed in
[docs/README.md](docs/README.md#audits).

## Features

- **Chat.** Channels, direct messages, forums with threads, polls, stickers,
  custom emoji and voice messages. Search covers threads and forum posts too.
  History is saved, with retention per channel.
- **Messages.** Forward, pin, and mark unread. `||spoiler||` text, GIF
  favourites, and slash commands such as `/shrug`, `/tableflip`, `/unflip`,
  `/spoiler` and `/me`. Mute a channel for a set time.
- **People.** Profile banners, private notes on members, custom statuses that
  clear themselves, and the game or music you are playing. Command Deck's
  **Buddies** list shows who is online, in a game or in voice.
- **Voice and video.** Runs on [LiveKit](https://livekit.io), which the server
  can download and run for you. Calls are end-to-end encrypted. Screen
  sharing, music sharing from one app, a call layout you can pin and resize,
  noise suppression, and optional passwords on voice channels.
- **Several servers.** Server tabs across the top in Command Deck, or a server rail with Home for your direct messages in Classic.
- **Bring your Discord history.** The admin panel imports a Discord channel
  export, with the original authors on each message.
- **Webhooks.** Incoming webhooks take Discord's format, forms and file posts
  included, plus Slack's and GitHub's, so a tool that posts to a Discord or
  Slack webhook can post here instead. Senders can also edit and delete what
  they posted. See [docs/webhooks.md](docs/webhooks.md).
- **Files and links.** Uploads with inline images and video, a Media panel per
  channel and a My uploads page. Link previews are built by your server, so
  your members' computers never contact the linked site.
- **Your look.** Themes with background pictures, your own CSS, animated
  avatars and a choice of app sounds.
- **On your phone.** The Android app gets messages and calls while it is
  closed, through UnifiedPush (no Google services), and you can share photos
  and files to OwnCord from other apps. **Data saver** loads images only when
  you tap them.
- **Who can join.** Closed, invite, approval or open registration, with
  invite codes and role permissions.
- **Moderation and admin.** Reports, appeals, warnings and timeouts, and a web
  admin panel for system health, logs, storage, backups, retention, the audit
  log and updates.
- **Accounts.** Two-factor sign-in, a recovery kit, several devices, and
  saved credentials in the system keyring.
- **Updates.** The desktop and Android apps update themselves and check each
  update's signature first. **What's new** shows the release notes after an
  update.

Optional extras (GIF picker, experimental WASM plugins) are in
[docs/server-configuration.md](docs/server-configuration.md).

## Platform support

| Part          | Windows x64     | Windows ARM64   | Linux x64            | Linux ARM64          |
| ------------- | --------------- | --------------- | -------------------- | -------------------- |
| Server        | Yes             | Yes             | Yes                  | Yes                  |
| Desktop app   | Yes (installer) | Yes (installer) | Yes (AppImage, .deb) | Yes (AppImage, .deb) |
| Docker server | No              | No              | Yes                  | Yes                  |

- **Windows warns on install, and that is expected:** the installers are not
  code-signed, so SmartScreen shows "Windows protected your PC" the first
  time and again on each update. Click **More info**, check it says "Unknown
  publisher", then **Run anyway**. The app checks each update's signature
  itself; to check a download by hand, see
  [Verifying a download](docs/hosting/reference.md#verifying-a-download).
- **Android (experimental):** each release has an arm64 APK for Android 9 and
  newer. Android asks once to allow installs from OwnCord; after that the app
  offers updates itself. See [docs/android.md](docs/android.md).
- **Browser client:** the server can host the client itself. Turn on **Host a
  browser client** in the admin panel (Server configuration). It is off by
  default.
- **Docker:** the image is `ghcr.io/j3vb/owncord-server`, one tag for both
  `amd64` and `arm64`.

## Quick start

1. Download the server for your system from
   [Releases](https://github.com/J3vb/OwnCord/releases) and start it.
2. Open `https://localhost:8443/admin` and follow the setup wizard. It asks
   for the **setup token** the server printed when it started.
3. Make an invite code on the admin panel's **Invites** page and send it to
   your friends.

The desktop app asks once to trust the server's own certificate, then
remembers it. Docker, ports, voice and every other step:
[docs/quick-start.md](docs/quick-start.md).

## How it is built

A Go server (REST, WebSocket and LiveKit, over SQLite) and a Tauri desktop app
with a TypeScript front end. Most of the code is written with AI tools; quality
comes from automated checks and from daily use by me and my friends.
[docs/ai-workflow.md](docs/ai-workflow.md) says who does what, and
[docs/architecture/](docs/architecture/README.md) shows how it fits together.

## Getting help

There is no support promise (see the note at the top). But each kind of
message has a right place:

| What you have                 | Where it goes                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------- |
| A bug you can reproduce       | [Issues](https://github.com/J3vb/OwnCord/issues/new/choose)                                 |
| A question about setup or use | [Discussions → Q&A](https://github.com/J3vb/OwnCord/discussions/categories/q-a)             |
| An idea or feature request    | [Discussions → Ideas](https://github.com/J3vb/OwnCord/discussions/categories/ideas)         |
| A security problem            | [Private advisory](https://github.com/J3vb/OwnCord/security/advisories/new), never an issue |

Security policy: [SECURITY.md](SECURITY.md) and [docs/security.md](docs/security.md).

## Contributing

Branch from `dev` and open a pull request into `dev`. Setup, building from
source and running the checks are in [docs/contributing.md](docs/contributing.md).
Cutting a release is in [docs/maintainers.md](docs/maintainers.md).

## License

AGPL-3.0. The apps (Settings > About) and the admin panel (What's new) link
the source of the running version and list the third-party software they ship
with and its licences.
