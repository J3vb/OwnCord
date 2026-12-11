# Incoming webhooks

A webhook lets another program post a message into one text channel by sending a
request to a secret address. The message shows under the webhook's name and
picture with a **BOT** tag. Nobody can open a profile for it, message it or
mention it.

## Create one

1. Open the admin panel and choose **Integrations, Webhooks** (you need the
   Manage Server permission).
2. Choose **Create webhook**, give it a name, pick the channel and optionally a
   picture. Leave **Allow @everyone and @here** off unless the sender really
   needs it.
3. Copy the address that appears. **It is shown only once.** The server keeps
   a hash, so it cannot show it again. If it leaks or is lost, use **Rotate
   token**: the new address works at once and the old one stops.

Deleting a webhook keeps the messages it already posted.

## The address

```
https://chat.example.com/api/webhooks/<id>/<token>
```

`/api/v1/webhooks/<id>/<token>` works too. A wrong token and an unknown webhook
both answer `404`.

The token is part of the address, so a reverse proxy's access log records it
with every post. Keep those logs private, and rotate the webhook's token if
they leak.

With the optional WAF on (`server.waf_enabled`), webhook message bodies are not
scanned, like chat messages; the address and headers still are.

## Send a message

Plain text:

```sh
curl -H "Content-Type: text/plain" --data "Backup finished" \
  https://chat.example.com/api/webhooks/7/TOKEN
```

JSON (Discord's shape; `text` works as a Slack-style alias of `content`):

```sh
curl -H "Content-Type: application/json" \
  -d '{"content":"Deploy done","username":"CI","embeds":[{"title":"Build 42","url":"https://ci.example.com/42","description":"All tests passed","fields":[{"name":"Branch","value":"main"}],"footer":{"text":"ci-01"}}]}' \
  https://chat.example.com/api/webhooks/7/TOKEN
```

Forms work too, the way Discord takes them: `application/x-www-form-urlencoded`
with `content` and `username` fields, and `multipart/form-data` with either
those fields or a `payload_json` field holding the JSON above.

- `username` replaces the name for that one message (cut to 32 characters).
- Embeds become formatted text: the author (linked when it has an http or https
  address), a bold title (linked the same way), the description, one
  `**name**: value` line per field, the image and thumbnail addresses as links,
  and the footer in small text. At most 10 embeds and 25 fields each are used.
- `allowed_mentions` works as on Discord, but it can only turn pings off:
  `{"parse": []}` sends a message that pings nobody. `@everyone` and `@here`
  still need **Allow @everyone and @here** on the webhook.
- Files in a multipart post are not attached. The message gets a small
  "Not attached" line with their names instead. The whole post may be up to
  10 MiB, and its text up to 64 KiB.
- Add `?wait=true` to get `200` with the created message instead of `204`. The
  answer has Discord's message fields (`id`, `channel_id`, `author`, `content`,
  `timestamp`, `embeds`...), so Discord libraries can read it.
- Picture addresses (`avatar_url`, `author.icon_url`) sent by tools are ignored;
  the picture is the one set in the admin panel.
- `@everyone` and `@here` are plain text unless the webhook allows them.

## Slack and GitHub

Add `/slack` or `/github` to the end of the address, as with Discord:

- `https://chat.example.com/api/webhooks/7/TOKEN/slack` takes Slack's format:
  `text`, `username`, `attachments` (pretext, author, title, text, fields,
  image, footer) and the text of `header` and `section` blocks. Slack's
  `<https://link|label>`, `<!here>` and `<!channel>` markup is understood. It
  answers `200` with `ok`, as Slack does.
- `https://chat.example.com/api/webhooks/7/TOKEN/github` takes GitHub's own
  events. In the repository's **Settings, Webhooks, Add webhook**, paste this
  address as the Payload URL; either content type works. Pushes, pull requests
  (opened, closed, merged, reopened), issues, comments, reviews, published
  releases, new and deleted branches and tags, forks and stars each post a
  short message. Other events are accepted and skipped. GitHub messages never
  ping anyone.

## Check, edit and delete

These need the same address, so only the sender holding the token can use
them:

| Request                                    | What it does                                                      |
| ------------------------------------------ | ----------------------------------------------------------------- |
| `GET /api/webhooks/<id>/<token>`           | Shows the webhook: `id`, `name`, `channel_id`, `avatar`, `token`. |
| `GET .../<token>/messages/<message id>`    | Shows a message this webhook posted.                              |
| `PATCH .../<token>/messages/<message id>`  | Replaces the message's text; takes the same body as a post.       |
| `DELETE .../<token>/messages/<message id>` | Deletes the message (`204`).                                      |

An edit replaces the whole text with what the new `content` and `embeds` make,
so send both if the message had both. A webhook can only see, edit and delete
its own messages, and only while they are in the channel it posts to now and that
channel is not archived; anything else answers `404`. Edits and deletes count toward
the 30 a minute.

## Limits and answers

| Status | Meaning                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------ |
| 204    | Posted.                                                                                                |
| 200    | Posted (with `?wait=true`).                                                                            |
| 400    | Empty or invalid body, or the channel cannot take it.                                                  |
| 404    | Unknown webhook or wrong token.                                                                        |
| 413    | Body over 64 KiB (10 MiB for a multipart post, 2 MiB for a GitHub event).                              |
| 429    | More than 30 posts a minute, or 120 requests a minute from one IP address; wait `Retry-After` seconds. |
| 503    | The webhook was changed while the post was in flight; retry after `Retry-After` seconds.               |

Long messages are cut to the normal message length.

## From other tools

These tools speak Discord's webhook format, so paste the address as the Discord
webhook URL. Anything else that posts to Discord or Slack webhooks should work
the same way; for GitHub, see [Slack and GitHub](#slack-and-github).

- **Unraid**: Settings, Notifications, add the **Discord** agent and paste the
  address.
- **Uptime Kuma**: add a notification of type **Discord** and paste the address
  as the webhook URL.
- **GitLab**: project Settings, Integrations, **Discord Notifications**; paste
  the address as the webhook URL.
- **Home Assistant**: use a `rest_command`:

  ```yaml
  rest_command:
    owncord_notify:
      url: "https://chat.example.com/api/webhooks/7/TOKEN"
      method: post
      content_type: "application/json"
      payload: '{"content": "{{ message }}"}'
  ```

  Then call `rest_command.owncord_notify` with a `message` in an automation.
