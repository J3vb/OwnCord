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

- `username` replaces the name for that one message (cut to 32 characters).
- Embeds become formatted text: a bold title (linked when the address is
  http or https), the description, one `**name**: value` line per field, and
  the footer in small text. At most 10 embeds and 25 fields each are used.
- Add `?wait=true` to get `200` with the created message instead of `204`.
- Picture addresses (`avatar_url`, embed images) sent by tools are ignored; the
  picture is the one set in the admin panel.
- `@everyone` and `@here` are plain text unless the webhook allows them.

## Limits and answers

| Status | Meaning                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------ |
| 204    | Posted.                                                                                                |
| 200    | Posted (with `?wait=true`).                                                                            |
| 400    | Empty or invalid body, or the channel cannot take it.                                                  |
| 404    | Unknown webhook or wrong token.                                                                        |
| 413    | Body over 64 KiB.                                                                                      |
| 429    | More than 30 posts a minute, or 120 requests a minute from one IP address; wait `Retry-After` seconds. |
| 503    | The webhook was changed while the post was in flight; retry after `Retry-After` seconds.               |

Long messages are cut to the normal message length.

## From other tools

These tools speak Discord's webhook format, so paste the address as the Discord
webhook URL.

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
