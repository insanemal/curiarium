# ADR 0020: An archive format declares a driver and its ordered backends

**Status:** Accepted

**Accepted:** 2026-12-14

**Implementation:** ticket `Mf-cme8`

## Context

The one suffix vocabulary declared **one** archive suffix — `.zip` — while the
engine could read six. Every other place that needed to ask "is this an archive"
answered it with its own `.zip` literal, and this ticket found five of them:
`bundle_service`'s archive passes, `library_scan.classify_entry`,
`proposal_engine.twin_key` and `_zip_payload`, `curator_pass._reconcile`, and
`archive_service`'s door. That is the third time the same vocabulary was forked,
after the import allow-list, the role census and the bundle rows, and the fork was
visible: a `.7z` reached the review queue as a folder carrying a "Scan this
folder" door that could not plan, because the server shipped
`blocked_reason: "archive_only"` and the web's `bundleRows.isArchivePath()` was
`endsWith(".zip")`. A cache row re-decided from scratch rendered the same way,
which is what proved the defect was the wire mapping and not a stale cache.

The registry review (`.plans/archive/plans-before-2026-12-23/design-registry-and-handlers.md`, "Review outcome")
rejected the obvious shape, "exactly one handler per suffix", on three measured
grounds. `.7z` has two runtime backends, `bsdtar` first and `py7zr` second.
`.tar`, `.tgz` and `.gz` are one reader, exactly as `.step` and `.stp` are one
loader. And an optional host dependency must yield a recorded state rather than a
boot failure: `bsdtar` is a system package and `py7zr` an optional import, so a
host may legitimately have neither.

Three forks of the same vocabulary had already shipped. A fourth was the
predictable outcome of leaving "is this an archive" outside the table.

## Decision

**A format declares a logical DRIVER and an ORDERED backend list.**
`extension_policy` gains two trailing columns. `archive_driver` is the stable ID of
the reader that opens the container — `zipfile` for `.zip`, `sevenzip` for `.7z`,
`rar` for `.rar`, `tar` for `.tar`/`.tgz`/`.gz`. `archive_backends` is the ordered
tuple of backend IDs that driver may run, highest priority first, because an order
is what a fallback means: a backend that ran second when the first was present
would be a different reader. The three tar suffixes share one driver and one
backend list for the same reason `.step`/`.stp` share `step`; the repetition is
the ID naming a driver rather than an extension.

**Capability is strings in the zero-import table.**
`ARCHIVE_BACKEND_CAPABILITIES` declares which backends can `list` and which can
`stream`. `py7zr` can list and decrypt one member into memory but cannot stream an
extract, which is why `.7z` EXTRACTION depends on `bsdtar` at runtime while `.7z`
READING does not. `extension_policy` imports nothing, so a backend is a name here
and an implementation in `proposal_engine`; the names are the contract between
them and the guard refuses a name the table does not know.

**Build-time registration and runtime availability are separate facts.** Whether
this tree can open a format is what the table declares. Whether this HOST can is
what `proposal_engine.archive_backend_for` probes at call time, and
`archive_extractable` asks the second question for the extract door.

**`no-backend` is a runtime state, never a boot failure.** A host with no backend
boots, still declares `.7z`, and records `no-backend` — never `unreadable`, never
absent.

**An archive row exists only when a door this host can run exists.** An archive
row's only doors are extract-based, so the row is offered only for a format this
host can extract. A readable-but-not-extractable archive is a `no-backend` ledger
refusal - the ledger carries a rule, not prose - and the door answers 415 naming
the format and the backend an operator would install. Both candidate paths are gated — the live walk and the Curator pass —
and a cached candidate whose streaming backend has disappeared is invalidated
rather than replayed.

**The extract door is widened to every format this host can extract.** It was
zip-only, and the ticket's evidence is a `.7z`, a `.rar` and a `.tar` row each
needing a door whose plan is produced. Widening the seam rather than the door's
vocabulary is what keeps `.zip` unchanged by construction — the seam hands the
existing `zipfile.ZipFile` object to the same caller.

**The extract seam streams and never materialises.** `open_archive_stream` hands
out a handle whose members are read in bounded chunks. `_ArchiveHandle.read()` is
deliberately not the seam's vehicle: it is bounded in memory for the 16 MiB census
cap, so routing a 512 MiB `IMPORT_MAX_MB` member through it would be a 512 MiB
allocation with the caps checked afterwards.

## Consequences

- `proposal_engine.ARCHIVE_EXTS` and `READER_CAPABILITY` became projections rather
  than their own copies. `sorted(ARCHIVE_EXTS)` is byte-identical to the six it
  returned before and `rule_set_tables()` does not move, so no digest moved.
- `IMPORTABLE_SUFFIXES` is still 25 (15 model, 9 image and `.zip`). The upload,
  mount and URL doors unpack exactly a zip and were deliberately not widened; the
  six archive rows are read by the detector and the extract door without any door
  accepting them as a payload.
- `.zip` behaviour is unchanged BY CONSTRUCTION. The seam hands the existing
  `zipfile.ZipFile` object itself to the caller: same `infolist()`, same `open()`,
  same `400 "Invalid zip file"`, and zero subprocesses.
- `.tar`/`.tgz`/`.gz` go through one `tarfile` adapter.
- `.7z`/`.rar` cost one `bsdtar` child per member (`-x -O -f <archive> --
  <member>`) and one `-tvf` per listing, in 1 MiB chunks, with the child killed on
  close, on any exception and when a byte cap trips, and with the member accepted
  only on exit 0 AND exactly the declared byte count.
- Duplicate detection stays deliberately zip-only on both paths: the cached
  identity is a central-directory digest, and a non-zip equivalent would be a
  second digest design. An identical `.7z` twice is therefore offered twice.
- The gaps this decision does not close, named as gaps: a plain single-file `.gz`
  that is not a tar remains `unreadable`, because it was never a container this
  library could unpack and guessing would be a new format; `.7z`/`.rar` extraction
  needs `bsdtar`, so a py7zr-only host can read a `.7z` and has no door for it; a
  cache row written on a host that could extract, then served where the backend is
  gone, still shows the door and then refuses with a 415 naming the format and the
  missing backend; text extraction (`.rtf`, `.doc`, `.docx`) is a separate gap;
  and `ui/archive/archivePlan.ts` still counts only zips as nested archives,
  because that is a displayed count this slice did not measure.

## Alternatives considered

**Exactly one handler per suffix.** Rejected by the registry review: `.7z` has two
runtime backends, `.tar`/`.tgz`/`.gz` share one reader, and an optional host
dependency would have to become a boot failure to keep the mapping one-to-one.

**Keep the extract door zip-only and word the refusal.** Tested against the
ticket's evidence and rejected: the evidence requires a `.7z`, a `.rar` and a
`.tar` row each to have a door whose plan is produced, and a well-worded refusal
is still no door.

**Route the extract through `_ArchiveHandle.read()`.** Rejected: that path is
bounded for the 16 MiB census cap, so a 512 MiB `IMPORT_MAX_MB` member becomes a
512 MiB allocation with the caps checked afterwards.

**Reject glob-bearing member names instead of escaping them.** Workable, but it
refuses legitimate archives. `bsdtar` member operands are fnmatch PATTERNS —
measured on bsdtar 3.8.11, an unescaped `star*.txt` concatenated two members and
an unescaped `a[1].stl` returned a1.stl's bytes — and backslash-escaping makes them
literal. Escaping, a refusal of an option-looking name, and the
streamed-length-equals-declared-size check are the three defences that were kept
instead.

**A sixth row state for a lost backend.** Rejected: it changes the queue's
arithmetic, and the door's 415 already names the format and the missing backend.

## Rollback

Revert the commit. The change adds data to the vocabulary and a seam behind it: no
schema change (22 stays 22), no migration, no route and no permission change, so a
6.29.0 binary reads a 6.30.0 database unchanged. A reverted build re-reads the
cache it wrote, and the archive fingerprint may re-decide rows once in either
direction; that is a re-measurement, not a repair.

## Verification

- `curiarium/api/tests/test_extension_vocabulary.py` — each of the six
  `archive_driver_errors` clauses has its own red-then-green, plus the projections
  and their counts.
- `curiarium/api/tests/test_archive_extract_seam.py` — the streaming seam, the
  pattern-operand escaping, the option-looking refusal, and the chunk and deadline
  caps.
- `curiarium/api/tests/test_archive_door_formats.py` — a `.7z`, a `.rar` and a
  `.tar` row each get a produced plan, and the 415 names the format and the
  backend.
- `curiarium/api/tests/test_archive_differential_matrix.py` — the same member read
  through each backend that this host has agrees on the bytes.
- `curiarium/api/tests/test_curator_pass.py` and
  `curiarium/api/tests/test_bundle_service.py` — the two candidate paths, and a
  cached candidate invalidated when its backend disappears.
- `curiarium/web/src/ui/review/bundleRows.test.ts` and
  `bundleSegments.test.ts` — the web's `.zip` literal is gone and every declared
  archive suffix reaches the archive row.
- `gen_extension_table.py` refuses in both its write and `--check` modes and
  `check_model_table.py` exits 1 on `archive_driver_errors`, so `make
  verify-version` is where a lie reds.

## Superseding conditions

Revisit this decision when a second streaming backend for `.rar` appears; when
`py7zr` gains a streaming extract API; when duplicate identity stops being a zip
central-directory digest; and when the bundle wire grows a file/directory
discriminator, because that would let an archive row be told apart from a folder
row without consulting the suffix at all.
