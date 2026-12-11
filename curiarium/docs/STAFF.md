# The staff

Curiarium is written as a place, and a place is staffed. Six members keep this
one: each has a job, each has code that does it, and each has exactly one thing
it will not do.

| Member | The job | In the code | Will not |
|---|---|---|---|
| The Curator | decides what belongs together | `curiarium/api/proposal_engine.py`, `curiarium/api/operations_service.py` | write anything at all |
| The Registrar | the scan: records what is on the shelf, notices what has gone missing | `curiarium/api/library_scan.py` | purge, move or rename anything |
| The Porter | intake: uploads, links, mounts, drops | `curiarium/api/multipart_stream.py`, `curiarium/api/import_service.py`, `curiarium/api/mount_import.py`, `curiarium/api/routers/uploads.py` | move anything it brings in |
| The Archivist | opens packages, and keeps restorable copies before anything destructive | `curiarium/api/archive_service.py`, `curiarium/api/snapshots.py`, `curiarium/api/trash_service.py` | overwrite, or unwrap over an existing twin |
| The Conservator | previews: renders thumbnails, repairs drift, and says so when there is nothing to show | `curiarium/api/thumb_regenerate.py`, `curiarium/web/src/ui/PreviewThumb.tsx`, `curiarium/web/src/ui/primitives/TypeTile.tsx` | show a broken image or an empty hole |
| The Auditor | the record: every action, who, when, why | `curiarium/api/audit.py`, `curiarium/api/migrations.py` | change or delete an entry |

## The Curator

The Curator reads the shelf, works out the evidence for what belongs together,
proposes the structure, and asks before anything happens. In the code that is
`curiarium/api/proposal_engine.py`, and the operations model that enacts what it
proposes is `curiarium/api/operations_service.py`: everything it suggests becomes
an operation an operator approves, with an undo. It has **no write path at all** —
no rename, no link, no unlink, no mkdir, no write-file — which is why the same
engine can serve the API and a host run. That is a module-level rule and it is
also audited by a test rather than trusted. The detail page is
[THE_CURATOR.md](THE_CURATOR.md).

## The Registrar

The Registrar runs the scan: it records what is on the shelf, and notices what
has gone missing. The work is `curiarium/api/library_scan.py`. A scan **flags
missing files and never purges them**: it sets `missing_since` the first time it
notices a file is gone and clears it when the file reappears, and rows and files
are never deleted, moved or renamed by a scan, because losing a row when a
network mount hiccuped would be worse than showing a stale entry.

## The Porter

The Porter handles intake — uploads, links, mounts and drops — so what arrives,
arrives through here. The code is `curiarium/api/multipart_stream.py`,
`curiarium/api/import_service.py`, `curiarium/api/mount_import.py` and
`curiarium/api/routers/uploads.py`. It **copies rather than moves**: a mount
import reads its source and writes a copy into the library, and the source stays
where it was (the only thing removed is its own failed temp file). An upload is
written to a staging path chunk by chunk as it arrives, in 1 MiB writes, then
renamed into place once the destination is known, so nothing large is held in
memory whole. It refuses a mount that contains or sits inside the storage root,
because importing the library into itself would re-mirror it on every run, and a
remote import refuses any scheme but http(s) and any private or non-routable
address.

## The Archivist

The Archivist opens packages, and keeps restorable copies before anything
destructive. The code is `curiarium/api/archive_service.py`,
`curiarium/api/snapshots.py` and the trash in `curiarium/api/trash_service.py`.
An extract **never overwrites** — occupied paths are refused with a named list,
and it never deletes the archive it opens: the twin is written beside it,
`<parent>/<stem>/` next to `<parent>/<stem>.zip`. A delete never unlinks blind
either; bytes are renamed into `<STORAGE>/.trash/<UTC timestamp>-<label>/` and
only then are rows removed. Nothing is destroyed until somebody asks for a purge,
which is an explicit admin route (`POST /trash/purge`) preceded by a snapshot
guard.

## The Conservator

The Conservator renders thumbnails, repairs drift, and says "not rendered yet"
rather than showing a hole. The work is `curiarium/api/thumb_regenerate.py`,
`curiarium/web/src/ui/PreviewThumb.tsx` and
`curiarium/web/src/ui/primitives/TypeTile.tsx`, plus the document render. It
**does not show a broken image or an empty hole**: a tile with no usable
thumbnail renders `TypeTile` with the line "Not rendered yet" (or "No preview for
<EXT>" for kinds that never render), and `thumbIsUsable()` re-checks that the
served bytes actually load — the browser's `error` event is what answers that, so
a thumb that 404s degrades to the placeholder instead of a broken image. Its two
operations are `fill-gaps` and `regenerate-stale`, and `fill-gaps` writes only
where there is no thumbnail file at all: a thumb that exists is never re-encoded
by that mode. Documents render in the browser's own PDF viewer through an
`<iframe>` on a signed same-origin URL, and HTML, XHTML and SVG are refused
server-side.

## The Auditor

The Auditor keeps the record: every action, who, when, why. It lives in
`curiarium/api/audit.py`. It **cannot change or delete an entry** — append-only
is enforced by SQLite and not by convention: two database triggers refuse every
`UPDATE` and every `DELETE` on `audit_events`, and they live in
`curiarium/api/migrations.py`. A row-mutating action that fails writes no row at
all, because its transaction rolls back with it: the audit row is committed with
the mutation it records. Only named failure events are recorded — a failed login,
MFA verification or refresh replay, a failed operation, a failed snapshot
schedule. A boot guard refuses to start the app when a mutating route is neither
audited nor explicitly exempt. For which actions are audited, see
[../../docs/AUDIT.md](../../docs/AUDIT.md).

Other pages may refer to staff by name — "the Registrar's settings", "the
Archivist's snapshots" — but this file is the canonical description. If a job or
a refusal changes, it changes here first; the definition is not forked elsewhere.
