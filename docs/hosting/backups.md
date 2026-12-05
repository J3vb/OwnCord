# Backups and restore

## The one rule

**Turn on Everything, and keep your backups on another disk.** Both are
settings on the **Backups & restore** page. Then the server saves the database
and a full archive for you, and one broken disk cannot take both the server and
its backups.

Without Everything, the automatic backup is the **database only**. It does not
include uploads or the key files, and some of those cannot be replaced (see
[Files you cannot lose](#files-you-cannot-lose)). You can still copy the whole
`data/` folder plus `config.yaml` yourself, or press **Download full archive**.

## Automatic backups

In the admin panel, open **Backups & restore**. Who sees it:

- The Owner, and roles with **Restore Backups**, see **Backups & restore**.
- Roles with **Manage Backups** (or **Administrator**) see **Backups**: they
  can make, list and download database backups, but not restore or delete them.
- Only the Owner can change the schedule and how long backups are kept.

- **Automatic backups:** off, daily or weekly.
- **What to back up:** **Database only**, or **Everything** (database, uploads,
  keys and settings).
- **Keep backups for (days):** `0` keeps them forever, or 7 to 3650 days. The
  newest backup is always kept.

New servers start on **Everything**. A server that was already running before
this setting existed keeps taking the database only, and shows a hint until the
Owner picks one. Pick either choice and the hint goes away.

The server also takes a database backup **before every upgrade** that changes
the database, and before every restore. It keeps the newest three of each.

### What Everything does

Each time a backup is due, the server saves two files in the backup folder:

- `scheduled_<time>.db` is the database copy. **Restore** in the panel works
  with this one.
- `scheduled_<time>.zip` is the full archive. It is your copy if the whole disk
  is lost. It is not restored from the panel (see
  [Restore from a full archive](#restore-from-a-full-archive)).

Good to know:

- The archive is built in the background and kept as one file once it is
  complete. If the disk fills or the build fails, no half file is left, the
  last good archive stays, and the server tries again an hour later.
- It needs free space of about the data folder's size, plus
  `server.min_free_disk_mb`, plus 10 percent. A build that would not leave that
  much is refused.
- **At most 3 archives are kept**, newest first, even when **Keep backups for**
  is `0`. Uploads can be big. The days setting also applies: older archives go,
  but the newest always stays.
- The newest archive is never removed by the server, also after you turn
  automatic backups off or switch to **Database only**. It still holds the
  uploads it was made with, including those of members erased since. Delete it
  from the list when you no longer need it.
- If a manual **Download full archive** is running when the archive is due, the
  scheduled one waits for the next round.
- The Dashboard warns when the archive is out of date, and says why when it
  knows.
- **Create backup now** takes the database only. It is the quick one.
- The archive holds password hashes and keys. The file is private to the
  server's user. Only the Owner, or a member with **Restore Backups**, can
  download or delete one.

### Keep them off the server's disk

Backups land in `data/backups/` by default, on the same disk as everything
else. One broken disk would then take both. Point them somewhere else:

```yaml
backup:
  dir: "/mnt/backup-disk/owncord"
```

On a Linux service, also add that folder to `ReadWritePaths`
([how](../deployment.md#running-as-a-linux-service-systemd)), or every backup
fails.

The Dashboard warns **"Your backups may be on the same disk as your server"**
when the backup folder looks to be on the same disk as the data folder, the
database folder or the uploads folder. This is a guess, not proof:

- It can miss a shared disk. A Docker overlay, a btrfs or ZFS share on one pool,
  or a network mount can look separate and still sit on the same disk.
- It can warn when the disks are different. Unraid's `/mnt/user` is one
  example. If you know the folder is on another disk, press **This is another
  disk** on the Backups page. The server remembers it for that folder. If you
  change `backup.dir`, it asks again.
- No warning does **not** mean your backups are safe. Check it yourself.

In Docker and Unraid, mount a second volume or share from another disk, and set
`backup.dir` to a path on it.

## The full archive

**Download full archive** on the **Backups & restore** page gives one zip
with the database, the whole data folder (uploads and key files) and
`config.yaml`. Keep it off the server.

- It needs free space on the backup disk of about the data folder's size.
- Only the Owner, or a member with **Restore Backups**, can download it,
  because it holds password hashes and keys.
- The download link works once and only for a minute; the download itself
  must finish within 2 hours.

The database part is always consistent. Other files are copied while chat keeps
running, so for a perfect copy stop the server and copy the folder yourself, as
in [Upgrades](upgrades.md#before-you-upgrade-take-a-copy).

## Files you cannot lose

All of these live in `data/`, which is why copying `data/` whole covers them.

| File                            | Without it                                                                        |
| ------------------------------- | --------------------------------------------------------------------------------- |
| `totp.key`                      | **Every user with two-factor sign-in is locked out for good.** Nothing resets it. |
| `erasure.key`                   | The server refuses to start after a restore.                                      |
| `erasure/markers.sqlite`        | Deleted accounts can come back after a restore.                                   |
| `push_vapid.key`                | Push notifications stop; every device has to sign up again.                       |
| `uploads/`                      | Messages still show their files, but downloads fail.                              |
| `config-overrides.json`         | Settings you changed in the admin panel go back to `config.yaml`.                 |
| `config.yaml` (next to `data/`) | The server starts on defaults, with new voice keys, so voice breaks.              |

**Never copy the database file while the server runs.** Use a backup, or stop
the server first. A live copy can be broken.

## Backups from cron

You can start a backup from your own scheduler. First make an API token on the
server. It is shown once, so store it:

```bash
./chatserver token create --label backup
```

In Docker (more in [Commands in a container](docker.md#commands-in-a-container)):

```bash
docker compose run --rm --no-deps owncord token create --label backup
# one container:
docker run --rm -v owncord-data:/app/data ghcr.io/j3vb/owncord-server:<same tag> token create --label backup
```

Then, nightly at 03:00 (Linux cron):

```bash
0 3 * * * curl -sk -X POST -H "Authorization: Bearer $OWNCORD_TOKEN" https://localhost:8443/admin/api/backup
```

On Windows (PowerShell, from Task Scheduler):

```powershell
$headers = @{ "Authorization" = "Bearer $env:OWNCORD_TOKEN" }
Invoke-RestMethod -Uri "https://localhost:8443/admin/api/backup" -Method POST -Headers $headers -SkipCertificateCheck
```

List or remove tokens with `./chatserver token list` and
`./chatserver token revoke <id or label>` (in Docker, the same arguments after
the image name, as above).

## Restore

### From the admin panel

On **Backups & restore**, click **Restore** and type the backup's name. The
server checks the backup, takes a safety copy of the current database,
restarts, and swaps them. If the swap fails, it keeps the old database. The
Dashboard tells you how it went.

Good to know:

- Everything after the backup is gone: new messages, accounts and settings.
- Uploads are never in a backup, so they stay as they are. The server's
  clean-up of files no message uses stands down for 7 days after a restore, so
  going back to the safety copy still finds the files it names. After that,
  files uploaded since the backup that the restored database does not name are
  removed.
- A restore is **not** going back a version. The running version opens the
  restored database. To go back a version, see
  [Upgrades](upgrades.md#going-back-a-version).
- The server needs something to start it again (a service, or Docker's restart
  policy). Otherwise the restore waits until you start it yourself.

### When the server will not start

Stop the server, then put a backup back from the command line:

```bash
./chatserver restore /path/to/chatserver_20260101_030000.db          # shows what it would do
./chatserver restore --force /path/to/chatserver_20260101_030000.db  # does it
```

In Docker:

```bash
docker compose down
docker compose run --rm --no-deps owncord restore --force data/backups/chatserver_20260101_030000.db
docker compose up -d
```

With one container:

```bash
docker stop owncord
docker run --rm -v owncord-data:/app/data ghcr.io/j3vb/owncord-server:<same tag> \
  restore --force data/backups/chatserver_20260101_030000.db
docker start owncord
```

The path is inside the container, where `data/` is the volume.

It takes a safety copy first and refuses a backup made by a newer version.

If uploads, keys or `config.yaml` changed too, restore your **archive** as
below. The same command takes it.

### Locked out of the owner account

Lost the owner password and the recovery kit? You do not need a backup. On the
server's host, stop the server and ask for a one-time recovery credential:

```bash
./chatserver owner-recovery                  # the owner account
./chatserver owner-recovery --user <name>    # a named account with the Owner role
```

Run it from the server's folder, as the user the server runs as, with the same
`OWNCORD_*` environment, so it finds the same database. It prints the database
it wrote to. With the Linux service from [deployment](../deployment.md):

```bash
sudo systemctl stop owncord
cd /var/lib/owncord && sudo -u owncord /opt/owncord/chatserver owner-recovery
sudo systemctl start owncord
```

In Docker:

```bash
docker compose down
docker compose run --rm --no-deps owncord owner-recovery
docker compose up -d
```

With one container:

```bash
docker stop owncord
docker run --rm -v owncord-data:/app/data ghcr.io/j3vb/owncord-server:<same tag> owner-recovery
docker start owncord
```

Docker passes what the command prints to its log driver. If your host keeps
container output (journald, syslog or a log collector), use the credential
straight away: once used, it is spent.

Then start the server. In the OwnCord app, on the sign-in screen, choose
**Lost your password or 2FA device? Recover your account**, and enter your
username, the credential and a new password.

- The credential is printed once, works once and expires after an hour. Run
  the command again for a new one; it replaces the old one. It stays valid for
  that hour even if you remember your password, so use it or let it expire.
- Only its hash is stored. The audit log records that it was issued.
- It refuses while the server runs, and while a restore is waiting to finish.
- Using it signs you in without two-factor sign-in, signs out every device and
  revokes every API token. If you lost your authenticator app, turn two-factor
  sign-in off and on again in **Settings**. If the server requires two-factor
  sign-in for everyone, turn that off first, then back on.

### Restore from a full archive

The panel does not restore a `.zip`. Stop the server and use the same command:

```bash
./chatserver restore /path/to/scheduled_20260101_030000.zip          # shows what it would do
./chatserver restore --force /path/to/scheduled_20260101_030000.zip  # does it
```

Download the archive from the **Backups & restore** page, or take it from the
backup folder. Do not unpack it yourself.

With `--force` the command:

1. Checks the whole archive and its database first, and refuses a database
   made by a newer version. Nothing changes when a check fails.
2. Saves the current files as `pre_restore_<time>.zip` in the backup folder.
   To undo the restore, restore that file the same way.
3. Keeps every account deletion and message clean-up done since the archive was
   taken. Going back to an older archive does not bring erased data back.
4. Keeps a key file the archive lacks (`totp.key`, `erasure.key`,
   `push_vapid.key`) from the current folder.
5. Swaps the data folder in one go. The backup folder stays where it is.

Good to know:

- `config.yaml` stays as it is. Add `--with-config` to put the archive's back
  too. The command says when the two differ.
- The archive must sit outside the data folder, or in the backup folder.
- If the archive's deletion records were made with another `erasure.key`, the
  command refuses. Put the matching `erasure.key` (or `OWNCORD_ERASURE_KEY`)
  back first.
- If the command stops part way (power loss, a full disk), the server will not
  start. Run the same `restore --force` again: it first puts the old files
  back, then restores.
- It needs free space for the unpacked archive, and in the backup folder for
  the `pre_restore_` archive.
- Run it as the user the server runs as, from the server's folder. The restored
  files belong to whoever runs the command. For the Linux service:
  `cd /var/lib/owncord && sudo -u owncord /opt/owncord/chatserver restore --force <archive.zip>`.
- A link in the data folder to another disk (for the database, uploads or
  backups) stays; what it points at is restored.
- If the database, uploads or backup folder was moved in the admin panel after
  the archive was taken, the command refuses. Set it back to where the archive
  had it first.

In Docker, an archive in the backup folder is already in the container:

```bash
docker compose down
docker compose run --rm --no-deps owncord restore --force data/backups/scheduled_20260101_030000.zip
docker compose up -d
```

For an archive on the host, mount it for that one run:

```bash
docker compose run --rm --no-deps -v /path/on/host/archive.zip:/restore.zip:ro owncord restore --force /restore.zip
```

Leave out `--with-config` in Docker: `config.yaml` is mounted read-only. Copy
the archive's `config.yaml` to the host yourself if you need it.

What happens step by step during a restore, and the edge cases, is in the
[reference](reference.md#how-a-restore-works).
