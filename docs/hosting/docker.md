# Docker in detail

The short Docker steps are in [Run your server](../deployment.md#docker-linux).
This page explains the choices and the details.

## Two ways to run it

- **The compose stack** (`Server/docker-compose.yml`). Runs the chat server and
  LiveKit as two containers. Use it when you want to restart or upgrade voice
  on its own. This is what the quick steps use.
- **One container.** The image has LiveKit built in, so one container does chat
  and voice:

  ```bash
  docker run -d --name owncord -v owncord-data:/app/data \
    -p 8443:8443 -p 7881:7881 -p 7882:7882/udp \
    --restart unless-stopped --cap-drop=ALL --security-opt=no-new-privileges:true \
    ghcr.io/j3vb/owncord-server:latest
  ```

Both use the same ports: `8443/TCP`, `7881/TCP` and `7882/UDP`.

## About the image

- One tag works on both x64 and ARM64 (a Raspberry Pi 4 or 5 too).
- `latest` moves to each new release, so every `docker compose pull` (or a
  fresh `docker run`) can update the server. To choose when you upgrade, use a
  version tag such as `ghcr.io/j3vb/owncord-server:2.10.0` instead, and change
  it when you upgrade ([Upgrades](upgrades.md)).
- If the server sees a relay's address instead of each visitor's (a reverse
  proxy, or a container setup that does not keep the visitor's address), the
  admin panel's address list lets every visitor through. The server logs a
  warning at start-up when it detects this. See
  [TLS and reverse proxies](tls-and-proxy.md).
- It has no shell and no extra tools, which keeps it small and hard to attack.
  For anything that needs a shell, use a throwaway `alpine` container on the
  same volume.
- It runs as a normal user (ID `65532`), not as root.
- It has its own health check, so `docker ps` shows `healthy` or `unhealthy`.
  Docker only reports this. It does not restart a hung container by itself.

## Settings in a container

The compose file already sets the voice settings for you: the LiveKit key and
secret (from `.env`), the LiveKit address and the UDP port. These win over
anything in `config.yaml`, so:

- **do not** put `voice.livekit_api_key` or `voice.livekit_api_secret` in
  `config.yaml`. Keeping secrets out of it is what `.env` is for.
- **do not** set `voice.livekit_binary`.
- set everything else in `config.yaml` as normal.

**`config.yaml` is read-only inside the container.** When you change a setting
in the admin panel or the setup wizard, the server saves it in the data volume
instead (`config-overrides.json`). Only the settings you changed are saved
there. The panel's **Reset** button goes back to what `config.yaml` says.

To change the port, change the port mapping in your compose file. To change
anything else from the file, edit `config.yaml` on the host and recreate the
container.

Locked yourself out with a panel setting? Stop the server and run:

```bash
docker compose run --rm --no-deps owncord config reset-overrides
```

Lost the owner password and the recovery kit? Stop the server and run
`docker compose run --rm --no-deps owncord owner-recovery`. See
[Locked out of the owner account](backups.md#locked-out-of-the-owner-account).

## Your data

The volume `owncord-data` holds the database, certificates, uploads and
backups. It survives restarts and upgrades. Backups from the admin panel land
inside the same volume, so also keep a copy elsewhere. See
[Backups and restore](backups.md).

To put a full archive back, stop the stack and run
`docker compose run --rm --no-deps owncord restore --force <archive.zip>`. It
swaps what is inside the volume and keeps the backup folder. Leave out
`--with-config`, because `config.yaml` is read-only in the container. The steps
are in [Restore from a full archive](backups.md#restore-from-a-full-archive).

## Commands in a container

The image's entrypoint is `chatserver` itself, so a `chatserver` command is the
arguments after the image name. Run it in a throwaway container on the same
volume. With the compose stack, from the folder that holds
`docker-compose.yml` (`--no-deps` keeps LiveKit from starting with it):

```bash
docker compose run --rm --no-deps owncord token create --label backup
docker compose run --rm --no-deps owncord token list
docker compose run --rm --no-deps owncord token revoke backup
```

With one container, pass the same volume and image tag as your server:

```bash
docker run --rm -v owncord-data:/app/data ghcr.io/j3vb/owncord-server:<same tag> token list
```

`restore`, `config reset-overrides` and `owner-recovery` change the database
or the saved settings, so they refuse while the server runs. Stop it first:

```bash
docker compose stop owncord
docker compose run --rm --no-deps owncord restore --force data/backups/chatserver_20260101_030000.db
docker compose start owncord
```

```bash
docker stop owncord
docker run --rm -v owncord-data:/app/data ghcr.io/j3vb/owncord-server:<same tag> \
  restore --force data/backups/chatserver_20260101_030000.db
docker start owncord
```

A path such as `data/backups/...` is inside the container: `data/` is the
volume.

These commands read their settings the way the server does: `config.yaml` (the
compose file mounts yours), the settings saved from the admin panel (in the
volume), then the `OWNCORD_*` environment. `docker compose run` passes the
service's own `environment:` block. With `docker run`, pass with `-e` any
`OWNCORD_*` variable your server container sets that moves files, such as
`OWNCORD_DATABASE_PATH` or `OWNCORD_SERVER_DATA_DIR`. Without a `config.yaml`
they use the defaults and write none, so `--read-only` is fine for them. To
read a `config.yaml` kept somewhere else, mount it and name it with `--config`:

```bash
docker run --rm -v owncord-data:/app/data -v "$PWD/config.yaml:/etc/owncord.yaml:ro" \
  ghcr.io/j3vb/owncord-server:<same tag> --config /etc/owncord.yaml token list
```

## Upgrading

```bash
docker compose pull
docker compose up -d
```

This is the only way to upgrade in Docker. The admin panel's **Update** button
is turned off in a container, because the program is part of the image. Take an
archive first: [Upgrades](upgrades.md).

**Keep `restart: unless-stopped`.** The shipped compose file has it. A restore,
a **Restart server** click or a setup-wizard restart stops the server and
expects Docker to start it again. Without the restart policy it stays stopped.

## Voice in Docker

- **One container:** the built-in LiveKit starts by itself and uses UDP port
  `7882` for all voice. Its keys are saved in the data volume after the setup
  wizard runs.
- **Compose stack:** LiveKit runs in its own container, with the key and secret
  from `.env`. Leave `use_external_ip: true` in `livekit.yaml` so LiveKit finds
  your public address. Only on a Tailscale-only host do you replace it with
  `node_ip`.

More in [LiveKit setup](../livekit-setup.md#docker).

## Unraid

There is a template at `deploy/unraid/owncord.xml`. It runs one container, with
the built-in LiveKit.

1. Add the template's raw URL under **Docker > Template repositories**, or copy
   the file into `/boot/config/plugins/dockerMan/templates-user/`.
2. Choose **Add Container > OwnCord** and start it.
3. Read the setup token from the container log.
4. Open `https://<unraid-ip>:8443/admin` and create the Owner account.

Forward `7881/tcp` and `7882/udp` on your router for voice from outside your
home ([Port forwarding](../port-forwarding.md)).

Good to know:

- **File owner.** Unraid folders belong to `99:100`, so the template runs the
  container as that user. When you move an install between Unraid and plain
  Docker, run `chown -R` on the folder for the new owner.
- **Where `config.yaml` is.** The template mounts the whole folder
  (`/mnt/user/appdata/owncord` by default). The server writes `config.yaml`
  there on first start. Edit it, then restart the container.
- **Data** is a second mount, for the database and uploads.

## Privileges

The compose file drops every Linux capability and blocks privilege escalation.
When you run the container by hand, pass the same:
`--cap-drop=ALL --security-opt=no-new-privileges:true`.

A read-only root filesystem is not supported for the server: it writes its
default `config.yaml` on first start. The
[commands](#commands-in-a-container) write nothing outside the data volume, so
they run with `--read-only`.
