# Architecture

How Curiarium is put together now. For why it is this way, read the
[decision records](adr/); for what it is for, read [DIRECTION.md](DIRECTION.md).

## The pieces

```
browser ──► web container (nginx) ──/api, /auth──► api container (FastAPI)
                  │                                      │            │
             static React app                     SQLite database   storage folder
                                                  (/app/data)       (/app/storage)

browser ──curiarium-slicer://──► slicer bridge (Go, on your own computer) ──► slicer
```

| Piece | Code | Job |
|---|---|---|
| API | `curiarium/api` | Everything that reads or changes the library |
| Web | `curiarium/web` | The interface. It draws 3D previews in the browser and holds no library data |
| Slicer bridge | `curiarium/slicer-bridge` | Opens a file in the slicer on your computer |
| Snapshot sidecar | `curiarium/snapshot-sidecar` | Optional helper, needed only for BTRFS snapshots |

It is one application and one database on purpose. The API can run several worker processes
(`API_WORKERS`); one of them is elected leader and runs the startup and background work
(`leader.py`).

## Where things are kept

| Place | Holds | If you lose it |
|---|---|---|
| Storage folder | Your files, as ordinary folders | You lose your files |
| `.trash` in storage | Deleted files, until purged | You cannot undo deletes |
| `thumbs` in storage | Preview images | They can be made again |
| `.incoming` in storage | Uploads in progress | Nothing |
| Database | Projects, tags, makers, systems, users, history | The files survive; everything you recorded about them is gone |

The folder tree is the truth about **where** a file is. The database is the truth about
**what it is**. Files changed behind the app's back are picked up by a scan, and a missing
file is marked missing rather than forgotten.

There is no single transaction across the two, so code that changes both goes through
`move_service.py` (relocations) or `trash_service.py` (deletes). They record what they are
about to do, so that a failure can be recovered and an undo can be replayed. A database
write never stays open while files are being read or moved
([ADR 0019](adr/0019-a-write-transaction-never-spans-io.md)).

## The data

| Tables | Meaning |
|---|---|
| `folder`, `asset`, `assetfile` | The tree, each file in it, and files attached to a file |
| `project`, `project_asset` | A project and which files belong to it |
| `maker`, `system` | The vocabulary: each entry is suggested, confirmed or rejected |
| `operation`, `operation_step`, `operation_lock`, `move_ledger` | Work that was planned, what ran, and how to undo it |
| `users`, `sessions`, `mfa_recovery_codes`, `oidc_identities` | Accounts and sign-in |
| `audit_events` | Who changed what. The database refuses edits and deletes |
| `appconfig` | Settings changed in the app |

The schema only moves forward, by numbered migrations that are never edited once shipped
([ADR 0002](adr/0002-versioned-sqlite-migrations.md)). An older version of the app refuses
to open a newer database.

## From a messy folder to a tidy one

1. **Scan** (`library_scan.py`) registers files where they lie.
2. **Measure** (`curator_pass.py`) follows each scan and also runs on a schedule. It reads
   names, structure, documents and archive listings, and caches the result. It works in
   time-limited slices and picks up where it stopped.
3. **Propose** (`proposal_engine.py`) turns measurements into "this is a project, by this
   maker, with these groups". The engine reads and never writes.
4. **Review** shows the proposals. Nothing has changed on disk yet.
5. **Plan and run.** Your decision becomes an *operation*, described next.

What the engine looks for is described in [THE_CURATOR.md](THE_CURATOR.md).

## Operations

Work that can take a while or move many files is an operation
(`operations_service.py` plans it, `operations_runner.py` runs it).

```
plan ──► you review it ──► submit ──► queued ──► running ──► done ──► undo, if it has one
                                         │           │
                                         └── cancel ─┴──► failed or cancelled
```

- The server computes the plan, and refuses to run it if the library changed since.
- Operations that touch the same folders wait for each other.
- After a restart, interrupted work is repaired or marked failed, never left "running".
- Not everything can be undone. A scan or a thumbnail refresh has nothing to put back.

| Kind | Operations |
|---|---|
| Making projects | `create-project`, `split-and-create`, `extract-and-create`, `adopt` |
| Moving | `relocate` |
| Bringing files in | `import-link`, `import-zip`, `mount-import`, `extract`, `library-scan` |
| Describing | `enrich`, `curator-measure`, `regenerate-thumbs` |
| Makers and systems | `vocabulary-suggest`, `vocabulary-impact`, `vocabulary-rebuild` |

## Inside the API

- `main.py` is wiring only. Routes live in `routers/`, the work in `*_service.py`.
- **Two checks stop the app from starting:** a route with no permission level
  (`permissions.py`), and a route that changes something with no audit rule (`audit.py`).
- While the database is being prepared, every route but `/health` answers "starting"
  (`readiness.py`).
- Anything fetched from the internet goes through `safe_http.py`, which refuses private
  addresses and checks every redirect.
- File types are declared once, in `extension_policy.py`
  ([ADR 0018](adr/0018-one-suffix-vocabulary.md)).

## Inside the web app

- Pages are real addresses, handled by a small router in `src/lib/route.ts`
  ([ADR 0012](adr/0012-client-routes-for-destinations.md)).
- `src/lib/api/` is the only place that talks to the API.
- `src/ui/` has one folder per area: `library`, `asset-grid`, `asset-page`, `projects`,
  `project-page`, `review`, `operations`, `settings`, `audit`.
- `src/ui/primitives/` holds the shared buttons, tables and dialogs.

## Background work

| Work | When |
|---|---|
| Operations runner | Always |
| Curator measurement | After a scan, and every `CURATOR_NIGHTLY_INTERVAL_SECONDS` |
| Session clean-up | Always |
| Thumbnail and print-metadata backfill | At startup |
| Mount import | At startup, if a mount is configured |
| Library snapshots | On a timer, if turned on |

### Scheduled library snapshots

Set `SNAPSHOT_SCHEDULE_ENABLED=true` to take one every `SNAPSHOT_SCHEDULE_HOURS`. The
settings are in [CONFIGURATION.md](architecture/CONFIGURATION.md).

- `GET /snapshots/schedule` (admin) shows the last attempt, what exists and any warnings.
- The audit log records `snapshot.schedule.skipped` when the volume cannot snapshot, and
  `snapshot.schedule.failed` when an attempt broke. Repeats of one cause are written once.
- "Last attempt" is forgotten on restart. The snapshots are not.
- A snapshot does not cover the SQLite database. See
  [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md).

## Signing in

There are three ways in, and the first administrator has to come from one of the first two:

1. **First-run setup:** with `AUTH_FIRST_RUN_SETUP=1`, the browser offers to create the
   administrator. It closes once one exists.
2. **Break-glass:** `AUTH_USERNAME` and `AUTH_PASSWORD`. It stops working as soon as any
   account exists.
3. **Single sign-on:** creates accounts at `OIDC_DEFAULT_ROLE`, never as an administrator.
   With no administrator yet it answers 409 and says so. Create one, then start the sign-in
   again from the beginning.

The app must also work with sign-in turned off, for people who put it behind their own
login. Roles are in [PERMISSIONS.md](PERMISSIONS.md).
