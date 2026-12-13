---
name: protocol-change
description: Add or change a WebSocket message type in OwnCord. Use before editing protocol/schema.json, Server/ws/message_types.go, or Client/src/lib/protocolTypes.ts.
---

# protocol-change

`protocol/schema.json` is the source of truth. All three constant files
(`Server/ws/message_types.go`, `Server/httperr/codes.go`,
`Client/src/lib/protocolTypes.ts`) are generated from it by
`Server/cmd/genprotocol/`.

**The schema holds message-type NAMES and a few closed value sets (`enums`,
e.g. `server_restart.reason`) only.** Route by what you are changing —
most payload work never touches it, and sending a field change through the
regenerate cycle below is wasted work:

| Change                                                   | What to edit                                                                                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| New message type                                         | schema + regenerate (steps below)                                                                                                                |
| New or changed value of a schema `enums` field           | schema `enums` + regenerate (steps below)                                                                                                        |
| New REST or WebSocket error code                         | schema `error_codes.rest` / `.ws` + regenerate; reply with `httperr.CodeX` / `ws.ErrCodeX`, never the string                                     |
| New or changed payload **field** on an existing type     | `Server/ws/command.go`/`messages.go`, `Client/src/lib/wire*.ts`, `docs/protocol.md`; then run `cd Client && npm run gen:wire` — no schema change |
| Content inside an opaque blob the server relays verbatim | `docs/protocol.md` only; often zero Go change                                                                                                    |

Before assuming a field needs server work, read the relay handler: if the server
forwards the message raw, there is nothing to add. If it **re-serialises**, an
older server drops unknown JSON fields — so a field the server must forward is
NOT backward compatible with older servers.

1. Edit `protocol/schema.json`.
2. Regenerate: `cd Server && go run ./cmd/genprotocol` (what
   `make protocol-generate` runs; no `make` needed).
3. Commit **all three** outputs — `Server/ws/message_types.go`,
   `Server/httperr/codes.go` and `Client/src/lib/protocolTypes.ts`. One run
   regenerates them; committing only the Go side is the usual mistake. CI
   fails on any being stale, and the `ci-check` skill's verify script runs the
   same drift check.

A new `client_to_server` entry also declares its facts: `deadline` (`bound`,
`exempt` with a `deadline_reason`, or `handshake` for a frame the auth handshake
reads) and, when a ready capability gates it, `capability`. The generator
rejects an entry without them; see `protocol/README.md`.

A new `server_to_client` entry declares `content` (`true` for a frame the NSFW
gate narrows, with a `content_reason`; `false` for metadata) and, when a
retention purge removes it with its message, `message_family`. The generator
rejects an entry without `content`; see `protocol/README.md`.

Document the semantics in `docs/protocol.md` — the schema carries names and
shapes, not behaviour.

Adding a message type is not enough to make it work: a server handler must be
registered in the `ws` V1/V2 dispatch tables, and the client needs a
`ws.on(...)` subscription in `Client/src/app/dispatcher.ts`.
