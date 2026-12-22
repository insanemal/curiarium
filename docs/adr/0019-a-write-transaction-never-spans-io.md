# ADR 0019: A write transaction never spans filesystem I/O

**Status:** Accepted

**Accepted:** 2026-12-11

**Implementation:** ticket `Mf-znzp`

## Context

The Curator's measurement pass held its single SQLite write transaction open for
the whole pass, and the pass does filesystem I/O: it stats rows, reads zip
central directories, and opens archives to harvest their documents. Every other
writer on the database - a login, `POST /operations`, an audit append - therefore
spent `busy_timeout=10000` waiting for a transaction that was not waiting for
anything, and then failed with `OperationalError: database is locked`.

The symptoms looked unrelated. `POST /operations` answered 500. A login that had
just written its session row and returned 200 made the very next request say the
session had expired, because the request that would have read it was the one
holding the lock. Two complaints, one lock.

6.17.0 made it worse without meaning to. Teaching the reader `.7z` and `.rar`
widened `proposal_engine.harvest_documents` from "a zip's central directory" to
"parse every document inside the archive with pypdf", so the one transaction now
stayed open for seconds to minutes per archive row instead of milliseconds. The
lock window was always there; that release made it long enough to lose a race
that a human notices.

Verified facts at the time of this decision:

- Ten sites in the pass touch the filesystem, not one: the scope walk's
  directory listings (`curator_cache.TreeStat`), `_decide_directory`'s listing of
  a directory row, `_measure`'s read of a row's documents, `_prepare_archives`'
  stat of every archive, `_zip_identity`'s central-directory read,
  `_finish_archives`' `harvest_documents`, `_peek`'s `harvest_documents`,
  `_project_keys`' `_marker_keys` (which opens its OWN connection, so an open
  pass transaction is a second writer to the same file), `prune_vanished`'s stat
  of the tree, and `curator_scratch`'s sweep and spill.
- `curator_cache` writes with Core `INSERT`/`UPDATE` through `session.execute`,
  so SQLAlchemy's ORM dirtiness is empty even for work that has not been
  committed. The only record of uncommitted work in the pass is its own
  `_pending` counter, which is why a commit point cannot be inferred from the
  session.
- The first commit was at the end of the directory walk, which left
  `_prepare_archives` and `_stamp_archive_versions` with no commit point at all:
  their writes stayed open across the entire archive survey and the harvest that
  follows it.
- A `database is locked` is raised at the flush. Measured: after the failed
  `Session.commit()`, `session.new` is empty. A helper that retries the bare
  `commit()` therefore persists nothing and reports success, losing the batch
  silently.
- `busy_timeout=10000` is set on every connection by `db.py`, and it was the
  first defence already. It is a wait, not a guarantee: it expires.

## Decision

1. **Checkpoint before every I/O boundary and never across one.**
   `_Pass._checkpoint` is the only place a transaction ends. Every write path
   bumps `curator_pass`'s `_pending`; a checkpoint commits that batch, resets the
   counter, and is called immediately before each of the ten sites above, so no
   transaction is open while the pass touches the filesystem. A checkpoint that
   collides with another writer costs one batch, and the next pass re-measures
   it - never a decision made on a row whose writes were dropped. The batch also
   commits at `BATCH_SIZE = 25` writes, so a pass that only writes cannot grow one
   unbounded transaction either.

2. **`_checkpoint` commits through `db_retry` and rebuilds the mirrors after a
   rollback.** It calls `db_retry.commit(session, db_retry.BACKGROUND)`, bumps
   `stats.batches`, and when that returns `True` (the commit was rolled back and
   retried, so its rows are gone) calls `_resync` to rebuild `_cache` and
   `_archives` from committed rows. The in-memory mirrors are still truthful
   because nothing in the pass reads back a value it wrote in the same
   transaction.

3. **Two retry profiles, both bounded, and a spent budget is a 503.**
   `db_retry.retry(profile, unit)` re-runs the whole unit of work, which can
   rebuild its own writes; it never retries a bare `commit()` on a path where the
   write must land. `REQUEST` is 2 attempts and 0.25 s of sleep for a browser
   request, `BACKGROUND` is 7 attempts and 3.15 s for a worker that no user is
   waiting on. An exhausted budget raises `DatabaseBusy`, and `main.py` answers
   it - and any lock that escapes a retry site - with `503` and
   `Retry-After: 2`. Never a 500 with a traceback: a busy database means "please
   retry".

## Consequences

- The worst case of a lock at a checkpoint is one lost batch that the next pass
  re-measures. Because a measure writes its row and its assessment together and
  the pass re-reads only committed rows, the loss is a repeat, never a wrong
  decision.
- More of the pass is durable sooner: the first commit now happens at the first
  I/O boundary rather than at the end of the walk, so a pass killed for budget or
  a deploy leaves committed rows behind instead of losing the whole run.
- `sessions.py` still never commits: a session row is written by the request that
  owns it, and the fix here is that the pass stops holding the lock - not a
  second writer introduced into the session lifecycle.
- `db.py`'s pragma is untouched. `journal_mode=WAL` and `busy_timeout=10000` are
  still the first defence; they are no longer the only one.
- A writer that was never wrapped still answers 503 instead of 500, because the
  backstop handler in `main.py` recognises a real lock by type and message. A
  `RuntimeError("database is locked")` is not retried - `db_retry.is_locked` is
  deliberately narrow, because a look-alike message is a bug, not contention.

## Alternatives considered

**Rely on `busy_timeout` alone.** Rejected: it was already set to 10 s and it
still failed, because the pass's lock outlives any bounded wait once an archive's
documents are parsed. The timeout is a wait, and the pass needs a transaction
that ends.

**Inspect ORM dirtiness to decide when to commit.** Rejected: `curator_cache`
writes through Core statements, so `session.new`/`session.dirty` are empty
whether or not the pass has uncommitted rows. A commit driven by that inspection
would fire blanks. `_pending` is the pass's own count for exactly this reason.

**Wrap only `commit()` in a retry.** Rejected: measured, a lock at the flush
leaves `session.new` empty, so a retried bare commit persists nothing and reports
success. The unit of work has to be re-run, which is why the API takes a callable
rather than a session.

**Retry on the client.** Rejected: the API's bare 500 for a lock carried no CORS
headers, so the browser could not read the status and saw a network error. A
client cannot distinguish "busy" from "offline" from that; the fix has to
originate server-side. The client now distinguishes 503 (tokens kept, one
automatic retry) from 401 (tokens cleared, "Your session has expired."), but it
is answering a truthful server, not guessing.

**Unify `library_scan.py`'s writer with the pass.** Rejected: the scan is broad
on purpose - it must report a row it could not write - and it already never leaks
a lock as a 5xx. Unifying them would trade a proven failure mode for an untested
one to save an abstraction nobody asked for.

## Migration and rollback

No schema change and no migration: schema stays 22, and `curator_pass` is cache
and state only. A 6.18.0 binary reads a 6.19.0 database unchanged. Rollback
reverts the release commit: the checkpoints disappear, the pass returns to one
transaction per pass, and the lock returns with it. Nothing written during the
6.19.0 window is lost by going back - the cache is re-derivable, and the pass
re-measures whatever it cannot trust.

## Verification

- `curiarium/api/tests/test_write_retry.py` pins the profiles attempt for attempt
  and sleep for sleep, asserts a retried unit actually lands its row, that a
  retried bare commit does not, that a non-lock is never retried, and that an
  exhausted budget is a 503 with `Retry-After`.
- `make verify-version` is green four ways and
  `curiarium/api/tests/test_openapi_contract.py` pins the served document, so the
  release carries one version, not two.
- The pass's own suite (`curiarium/api/tests/test_curator_pass.py`) still passes
  with the checkpoints in place, including the budget, resume and archive-reuse
  paths, which are the paths a new commit point can break.

## Superseding conditions

Revisit this decision before adding any filesystem call to the pass without a
preceding checkpoint, before widening `db_retry.is_locked` beyond an
`OperationalError` carrying a locked marker, before changing either retry budget
(a longer request budget is a browser waiting longer, not a fix), and before
giving `sessions.py` a write transaction of its own.
