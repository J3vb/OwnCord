# TLS and reverse proxies

TLS is the encryption between the apps and your server. The server handles it
itself by default, so you can skip this page unless you want your own domain or
already run a web server in front.

## Pick a mode

Set `tls.mode` in `config.yaml`:

| Mode          | Use it when                                                 |
| ------------- | ----------------------------------------------------------- |
| `self_signed` | The default. Works anywhere, even on a bare IP address.     |
| `acme`        | You have a domain and want the server to get Let's Encrypt. |
| `manual`      | You already have certificate files.                         |
| `off`         | Only behind a reverse proxy that does HTTPS for you.        |

**For a public domain, a reverse proxy is the recommended setup.** Caddy, nginx
or Traefik renew certificates and support Let's Encrypt's renewal hints (ARI),
which OwnCord does not. The built-in `acme` mode is tested through issuance,
renewal and restarts against a test certificate authority, not against Let's
Encrypt itself.

What each mode means for the people who connect: [trust-model.md](../trust-model.md).

## How the apps trust your server

The desktop app remembers your server's certificate the first time it connects
(this is called pinning). If the certificate changes later, the app shows a
**Certificate Changed** warning.

- A normal Let's Encrypt renewal does **not** warn, as long as the first
  certificate was a public one for your domain.
- A new self-signed certificate, or any change on a server reached by IP
  address, **does** warn.

## Self-signed (the default)

```yaml
tls:
  mode: "self_signed"
```

The server makes a certificate on first start, valid for two years. It never
renews it. An expired one keeps working, because the app trusts the
fingerprint, not the dates. Still, replace it before two years are up. The
admin Dashboard warns you three weeks ahead.

### Replacing the self-signed certificate

1. Stop the server.
2. Move `data/cert.pem` and `data/key.pem` somewhere else. Do not delete them
   yet.
3. Start the server. It makes a new pair.
4. Copy the new fingerprint from the admin Dashboard.
5. Tell every member. Each app shows the certificate warning once. Ask people
   to compare the fingerprint **character for character** before they accept.

Post the fingerprint somewhere members already trust, such as another chat app
or a call. Not inside OwnCord: they cannot read it until they have accepted.

## Let's Encrypt (acme)

```yaml
tls:
  mode: "acme"
  domain: "chat.example.com"
```

You need a domain that points at the server, and port `80` open to the
internet. An IP address does not work. On Linux under systemd, also allow port
80 (see [Linux service](../deployment.md#running-as-a-linux-service-systemd)).

How it behaves:

- **First connection:** the certificate is requested then and saved in
  `tls.acme_cache_dir`. A restart reuses it and asks for nothing.
- **Renewal:** automatic, in the background, a third of the certificate's
  lifetime before it expires (at most 30 days before). The next connection
  gets the new certificate. No restart, and open connections stay up.
- **If renewal fails,** the current certificate stays in use and the server
  tries again every 30 to 60 minutes. Within about two hours the log warns
  ("Let's Encrypt certificate renewal is failing", repeated every 6 hours while
  it lasts), and the admin panel's attention list warns well before the
  certificate expires. Keep port 80 open: renewal uses it too.
- **If the certificate expired anyway,** fixing the cause is not enough on its
  own: the next try can take up to an hour. Restart the server to try at once.
- **If the first request fails,** the log says so (at most every 10 minutes).
  The next connection a minute later tries again.
- **Port 80 busy at start-up:** the server retries for about 10 seconds, then
  logs an error. Renewal over port 80 then fails until the next restart.
- **On a port other than 443,** each request first tries a check on port 443,
  which fails unless port 443 reaches this server, and then passes over port 80.
  That is expected.

## Your own files (manual)

```yaml
tls:
  mode: "manual"
  cert_file: "path/to/cert.pem"
  key_file: "path/to/key.pem"
```

The files are read once at start. Restart after you replace them. Keep the key
private (file mode `0600`).

## Behind a reverse proxy (off)

Set `tls.mode: "off"` and let the proxy do HTTPS. Then three things:

1. **Keep port 8443 private.** With TLS off, 8443 is plain, unencrypted HTTP.
   Only the proxy may reach it.
   - Docker: publish it as `127.0.0.1:8443:8443`. The shipped compose file
     publishes it to everyone, so change it.
   - Without Docker, proxy on the same machine: set
     `server.bind_address: "127.0.0.1"`, so only this machine can connect.
   - Without Docker, proxy elsewhere: allow 8443 only from the proxy in your
     firewall, and do not forward it on your router.
   - Check from another machine: `curl --max-time 5 http://<host>:8443/api/v1/health`
     must fail.
2. **Tell OwnCord where the proxy is.** Set `server.trusted_proxies` to the
   proxy's address, for example `["127.0.0.1/32", "::1/128"]` for a proxy on
   the same machine. Without it, every visitor looks like the proxy: rate
   limits hit everyone at once, and the address lists for the admin panel and
   the metrics pages (`server.admin_allowed_cidrs`,
   `server.metrics_allowed_cidrs`), whose default includes the local machine
   and private networks, let every visitor through. The admin panel still
   needs a staff sign-in; the metrics pages need none. List only proxies, never
   client networks.
   From a listed proxy OwnCord reads `X-Forwarded-For` (the recipes below set
   it), and only when that header is missing falls back to `X-Real-IP`. A proxy
   or tunnel that does not set `X-Forwarded-For` must set `X-Real-IP` itself or
   strip it, so a visitor cannot choose their own address.
3. **Voice does not go through the proxy.** Chat, the admin panel, uploads and
   voice sign-in all go over 8443. The voice media ports (`7881/TCP` and the UDP
   port or range) must still reach the server directly.

A working nginx example:

```nginx
server {
    listen 443 ssl;
    server_name chat.example.com;
    # ssl_certificate / ssl_certificate_key ...

    location / {
        proxy_pass http://127.0.0.1:8443;    # https:// if OwnCord keeps its own TLS
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 300s;             # chat connections stay open
        proxy_send_timeout 300s;
        client_max_body_size 101m;           # your upload limit plus 1 MB
    }
}
```

To get the fingerprint members need when the proxy holds the certificate:

```sh
openssl s_client -connect chat.example.com:443 -servername chat.example.com </dev/null 2>/dev/null \
  | openssl x509 -noout -fingerprint -sha256 | cut -d= -f2 | tr 'A-F' 'a-f'
```

## Cloudflare or another CDN in front

Now there are two hops, and OwnCord must know both. Pick one:

- **List the CDN too.** Add Cloudflare's published ranges
  ([cloudflare.com/ips](https://www.cloudflare.com/ips/)) to
  `server.trusted_proxies`, next to your proxy. Update them when Cloudflare
  changes its list.
- **Let the proxy fix the address.** In nginx (or Nginx Proxy Manager's
  Advanced tab), and keep `trusted_proxies` at your proxy alone:

  ```nginx
  real_ip_header CF-Connecting-IP;
  set_real_ip_from 173.245.48.0/20;   # one line per Cloudflare range
  ```

Without either, many users share one CDN address and rate limits lock them out
together.

Never turn on "cache everything" (or an edge cache TTL override) for `/api/`.
Files there are private to the people who may see them.

Keep a proxy's asset cache (for example "Cache Assets" in Nginx Proxy Manager)
off for the OwnCord host. Files are private to the people who may see them.
OwnCord marks its replies so a cache that follows the rules skips them.

## CrowdSec and other request filters

A filter such as CrowdSec watches your proxy's log and blocks addresses that
look like crawlers. When it blocks someone it answers with its own web page: a
captcha or a "blocked" page. The OwnCord app cannot show or solve that page, so
for that person messages, pictures and settings stop loading until the block
lifts (4 hours with CrowdSec's default ban). The app tells them a filter is in
the way and waits instead of retrying.

CrowdSec's default crawl rule counts requests to paths without a file
extension. OwnCord's media links end in a file extension (`.webp`, `.mp4`, ...),
so pictures and videos do not count. A very busy session can still add up, and
several people behind one home or office address share one count.

To see which rule fired, on the CrowdSec machine:

```sh
cscli alerts list -l 5                        # Docker: docker exec crowdsec cscli alerts list -l 5
cscli decisions delete --ip <blocked address>  # lift a block now
```

The fix is to let OwnCord's API through. OwnCord already rate-limits its own
API, sign-in included. Put this file in
`/etc/crowdsec/parsers/s02-enrich/owncord-whitelist.yaml` (in Docker, the
container's `/etc/crowdsec/parsers/s02-enrich/`), with your own host name:

```yaml
name: owncord/api-whitelist
description: "Do not count the OwnCord app's API calls as crawling"
whitelist:
  reason: "OwnCord API"
  expression:
    - evt.Meta.target_fqdn == 'chat.example.com' && evt.Parsed.request startsWith '/api/v1/'
```

Then reload CrowdSec (`sudo systemctl reload crowdsec`, or restart the
container). Other filters work the same way: allow `/api/v1/` on the OwnCord
host, or at least never answer it with a captcha.

## Known gaps

- No HTTPS with a public certificate on a bare IP address.
- No guided way to trust a certificate on a LAN or offline device.

Details: [what this build does not do](../port-forwarding.md#what-this-build-does-not-do).
