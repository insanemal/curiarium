# Backup, restore and upgrade

Two things need backing up, and they need each other:

| | Holds | Size |
|---|---|---|
| **Database** (`/app/data`) | Everything you recorded: projects, makers, tags, users, history | Small |
| **Storage** (`/app/storage`) | Your files, including the trash | Huge |

**Keep a copy of your `.env` too, somewhere safe.** `AUTH_SECRET` unlocks the stored
two-factor sign-ins. If you lose it, every two-factor setup has to be removed and made
again.

**Library snapshots taken by Curiarium cover storage only, never the database.**

Run these commands in the folder that holds your compose file and `.env`. They assume the
file is called `docker-compose.yml` and the services are `api` and `web`; otherwise add
`-f your-file.yml`. They work for named volumes and for folders on the host.

If you do not start the app with compose (some platforms manage it for you), use the
platform's console in the API container, or copy the same two folders with the app stopped.

## Every day: copy the database

This is safe while the app is running. Do not copy the live `.db` file with `cp`: recent
changes may still be in a second file beside it.

```bash
mkdir -p backups
docker compose exec -T api python -c '
import sqlite3
source = sqlite3.connect("file:/app/data/curiarium.db?mode=ro", uri=True)
target = sqlite3.connect("/app/data/backup.db")
source.backup(target)
target.close()'
docker compose cp api:/app/data/backup.db "backups/curiarium-$(date +%F).db"
docker compose exec -T api rm /app/data/backup.db
```

Keep some copies on a different machine. The file contains account details, so treat it as
private.

## Storage

Use whatever already protects large folders on your server: scheduled ZFS, BTRFS or Ceph
snapshots, plus a copy elsewhere (`zfs send`, `rsync`, `restic`). A snapshot on the same
disks does not protect you from losing those disks.

Take the database copy at about the same time. If the two are a little apart, run **Scan
library** after a restore: files the database does not know are added, and files it cannot
find are marked missing.

## Before every upgrade

1. Stop the app, so both halves are from the same moment:

   ```bash
   docker compose stop
   ```

2. Back up. For a small library, put everything in one file:

   ```bash
   mkdir -p backups && chmod 777 backups
   docker compose run --rm --no-deps -T --user 0 --entrypoint tar \
     -v "$PWD/backups:/backup" api -C /app -cf /backup/full.tar data storage
   ```

   For a large library, take a filesystem snapshot of storage and archive only the
   database, by leaving `storage` off the end of that command.

3. Write down the version you are leaving. `/health` shows it.
4. Set the new version in `.env` (`API_IMAGE`, `WEB_IMAGE`), then:

   ```bash
   docker compose pull && docker compose up -d
   ```

5. Check `/health` says `"ok":true` with the new version. The first start updates the
   database, so it can take a moment.

Pin a version number rather than `edge` if you want to be able to go back to it.

## Going back to the old version

An old version **refuses to start** on a database a newer one has updated. Changing the
image back is not enough: you also have to restore the database from before the upgrade.
Anything recorded since then is lost.

1. `docker compose down` (without `-v`).
2. Set the old version in `.env`.
3. Restore, as below, then start.

## Restoring

> These commands overwrite what is there. If the current data might still be useful, copy
> it somewhere first.

**The database only**, when your files are fine:

```bash
docker compose stop
docker compose run --rm --no-deps -T --user 0 --entrypoint sh \
  -v "$PWD/backups:/backup" api -c '
    rm -f /app/data/curiarium.db /app/data/curiarium.db-wal /app/data/curiarium.db-shm
    cp /backup/curiarium-2026-01-31.db /app/data/curiarium.db
    chown --reference=/app/data /app/data/curiarium.db'
docker compose up -d
```

**Everything**, onto an empty server with your compose file and `.env` in place:

```bash
docker compose run --rm --no-deps -T --user 0 --entrypoint tar \
  -v "$PWD/backups:/backup" api -C /app -xpf /backup/full.tar
docker compose up -d
```

If your storage came back by another route, put it in place first, restore the database
only, then run **Scan library**.

Use the same `AUTH_SECRET` as before. With a different one everybody has to sign in again
and nobody's two-factor codes will work.

## Check it worked

- `/health` answers `"ok":true`.
- The library shows the number of files you expect.
- Open a project and a file in it.
- **Review → Missing files** is empty, or lists only what you expect.

A backup you have never restored is a guess. Try it on a spare machine once.

## What has been tested

On 2026-12-23, with the production compose file, throwaway volumes and a tiny library:
5.2.0 (schema 14) was backed up both ways and upgraded to 6.22.0 (schema 22). The old
version refused the new database. The full backup was then restored into empty volumes, with
every file identical, upgraded again, and the database-only restore was run.

Not tested: a multi-terabyte library, restoring from filesystem snapshots, two-factor
accounts, or platforms that manage the containers for you.
