# Capacity

How many people one OwnCord server can carry, and on what hardware. Every
number here was measured, except where it says "estimate".

People who change the code, or want to repeat a run, want the
[capacity measurements](architecture/capacity-measurements.md) page. It has
the method, the commands and every run in full.

## The short answer

| People online at once  | Hardware            | Status                                                  |
| ---------------------- | ------------------- | ------------------------------------------------------- |
| Up to 100, 25 in voice | 2 vCPU / 4 GB / SSD | Measured, every target met with room                    |
| About 1,000            | 2 vCPU / 4 GB / SSD | Measured, every target met; big login rushes are slow   |
| About 2,000            | 2 vCPU / 4 GB / SSD | Measured, every target met; login rushes near the limit |
| 2,000 with big rushes  | 4 vCPU / 8 GB / SSD | Estimate: more room for sign-in rushes                  |

Buy more CPU, not more memory. Memory is not the limit at any of these sizes.

## The profile

The first promise OwnCord makes, on the cheapest machine an owner is likely to
buy:

| Target                         | Result                                     |
| ------------------------------ | ------------------------------------------ |
| 250 registered accounts        | Met                                        |
| 100 people connected at once   | Met, held for 3 minutes                    |
| 25 people in one voice channel | Met: every stream arrived, no lost packets |

During that run each of the 100 people sent a message every 2 seconds, much
busier than a real community. Even so, the server used about a seventh of its
two cores.

## Reference hardware

**2 vCPU, 4 GB RAM, SSD, Linux x64.** That is a small VPS or a single-board
computer.

The test runs the server inside a container held to exactly that budget, so
anyone with Docker can repeat it. The load generators run outside that budget,
so they do not steal the server's CPU.

The test runs on one machine with no router or proxy in between. On a real
network, add your own network delay to every number here.

## How fast it feels

These are the limits the server must stay under for 95 out of 100 actions.
They are only ever made stricter, never looser.

| Action                               | Limit  | Measured at 100 online |
| ------------------------------------ | ------ | ---------------------- |
| Signing in                           | 600 ms | 264 ms                 |
| Connecting to chat                   | 200 ms | 17 ms                  |
| Sending a message (until it is sent) | 150 ms | 35 ms                  |
| A message reaching everyone else     | 200 ms | 36 ms                  |
| Joining voice (OwnCord's part)       | 250 ms | 4 ms                   |

Signing in is the slowest on purpose. The password check is made expensive so
stolen password files are hard to crack.

## Sizing for 1,000–2,000 online

**1,000 and 2,000 online, on 2 vCPU / 4 GB, measured (2026-12-10):**

- Normal chat is fast: at 2,000 online a message reaches everyone in about
  16 ms, and the server uses less than a fifth of its CPU.
- A burst of four times the normal chat rate is still well inside every limit.
- **A rush of 500 sign-ins in 10 seconds is slow, but everyone gets in.**
  Checking a password is expensive on purpose, and 2 vCPU check about 8 a
  second, so the last of the 500 is in after about a minute. The app keeps
  retrying while the server is busy, so nobody has to try again by hand. At
  2,000 online this is close to the 70-second limit: one test run had 39 of
  500 give up.
- **When everyone reconnects at once** (for example after a restart), 99 in
  100 people are back within 0.2 seconds of reconnecting, at 1,000 and at
  2,000.

**For 2,000 with big sign-in rushes, plan on 4 vCPU / 8 GB.** That roughly
doubles how fast sign-ins go, the one limit that runs close at 2,000.

**How far it stretches.** In a stress test where everyone chats nonstop, one
2 vCPU server held every limit up to 300 people, and missed the sign-in limit
at 400. Real communities chat far less than that, which is why 2,000 works.

Above 2,000, the database (SQLite writes one thing at a time) and sending each
message to everyone are the next limits.

### Open-file limit

Each connected person uses one open file on the server. The server raises its
own limit at start-up, but it cannot go above the limit your system sets. A
limit of 1,024 (an old default) runs out at a few hundred people, and 2,000
online needs about 2,100. How to raise it for systemd, Docker or a plain
program: [Open-file limit](hosting/reference.md#open-file-limit-file-descriptors).

## Scale profile

The scale profile is the test for 1,000 to 2,000 people online. It models a
real community instead of a stress test:

- People are spread over 20 text channels, about 100 per channel at 2,000.
- One person in ten is chatting, each sending a message about every 8 seconds.
- People change their status about once every 10 minutes.
- The test also checks a burst of four times that chat rate, a rush of 500
  sign-ins, and everyone reconnecting at once.

The results are in [Sizing for 1,000–2,000 online](#sizing-for-10002000-online).
The full tables, run by run, are in
[Scale profile](architecture/capacity-measurements.md#scale-profile) on the
measurements page.

## Big voice rooms

Voice was measured on the same 2 vCPU / 4 GB budget, in rooms from 25 to 500
people with 10 of them talking at once. The voice relay (LiveKit) and
OwnCord run inside the budget; the simulated people run outside it.

| Room                           | Relay CPU (of 2 cores) | Relay memory | Delay the relay adds, 99 of 100 packets | Status                     |
| ------------------------------ | ---------------------- | ------------ | --------------------------------------- | -------------------------- |
| 25 people                      | 0.19                   | 158 MB       | 2 ms                                    | Measured                   |
| 50 people                      | 0.37                   | 282 MB       | 3 ms                                    | Measured                   |
| 100 people                     | 0.74                   | 522 MB       | 6 ms                                    | Measured                   |
| 200 people                     | 1.5                    | about 1 GB   | about 90 ms                             | Close to full, lower bound |
| 400 people                     | 1.9 (full)             | about 2 GB   | over a second                           | Too big for 2 cores        |
| 500 people                     | 1.9 (full)             | about 2.3 GB | over a second                           | Too big for 2 cores        |
| 20 rooms of 15 at once         | 1.0                    | 812 MB       | 8 ms                                    | Measured                   |
| One screen share, 200 watching | 0.61                   | 714 MB       | 5 ms                                    | Measured                   |
| Five cameras in a room of 50   | 0.30                   | 354 MB       | 2 ms                                    | Measured                   |

OwnCord's own part (joining voice, voice tokens, who-is-talking updates) was
measured on its own with 500 people joining one voice channel: 0.41 of the
2 cores, and a join took 21 ms or less for 95 of 100 people.

What it means for an owner:

- **Up to 100 in one room is easy** on the smallest server: well under half
  the CPU, no lost packets, and the relay adds a few milliseconds.
- **Around 200 in one room the 2 vCPU budget is close to full.** The relay
  uses 1.5 cores and its delay starts to climb. For rooms of 200 or more, use
  4 cores or more. At 400 and 500 the two cores are full and sound would
  break up, so rooms above 200 are not a recommended size on a small server.
- **The relay's memory grows about 5 MB per person**: about 1 GB at 200 and
  2 GB at 400.
- **Many small rooms are cheaper than one big one.** 300 people in 20 rooms
  used 1 core, less than 200 people in one room.
- **Screen sharing is limited by upload, not CPU.** One full-quality share to
  200 watchers needed about 280 Mbit/s out of the server in this test. A real
  share at OwnCord's default quality is several times heavier per watcher.
  Watchers only cost bandwidth after they click Watch.

The full run and the method are in
[Voice scale](architecture/capacity-measurements.md#voice-scale) on the
measurements page.

### The room limit

These numbers set the default: **one voice room holds at most 200 people**.
The owner changes it in the admin panel under Settings, Voice, "Largest voice
room": 0 is no limit, and up to 1,000 can be set. The panel shows the
measured sizes beside the field and warns when the value goes past 200. A
channel's own user limit can only make a room smaller, and voice moderators
can still join a full room.

When a room reaches 80% of the limit (160 people by default), everyone with
the Administrator permission who is online gets a warning in the app, at most
once per room every 30 minutes. The server log records it as
`voice_room_nearing_limit`. On 2 vCPU, keep it at 200 or lower. A bigger
server can raise it, but rooms past 200 have not been measured on more than
2 vCPU yet.

## Limits you can set

The settings that cap connections, uploads and disk use, and what happens
when you hit each one, are in
[Limits you can set](hosting/monitoring.md#limits-you-can-set).

## What these numbers do not promise

- **They come from one machine on shared CI runners.** Compare them with other
  runs of the same test, not with numbers from other software.
- **Nothing blocks a release on them.** The test runs each week on the
  release branch, so a slowdown shows up in its history.
- **A miss is published, never hidden.** The hardware was chosen before the
  first run. A missed target is recorded and never re-run on a bigger machine
  to make it pass.
