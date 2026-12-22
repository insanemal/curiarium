"""The Curator's budgeted, resumable measurement pass.

A pass walks a scope with STAT ONLY, reuses every fresh cached row, measures the
rows whose facts moved, re-decides the rows only a version key moved, and peeks the
archives the report has not seen yet. It stops cleanly at a row boundary when its
budget is spent, writing the resume point, backlog and coverage sentence into
``curator_pass_state``.

The pass commits at every filesystem boundary and never across one: before a
measure, a stat/central-directory survey, a directory listing, an archive open or a
harvest can block for seconds, so whatever cache writes are pending are committed
first and a second writer never waits on this pass's open transaction. The one
transaction ends in ``_Pass._checkpoint``; a lock that outlasts the retry budget is
lost as a batch and re-measured, never hidden.

The unit of archive work is the ROW's atomic ``harvest_documents`` call, narrowed to
the archives whose own evidence is stale (``only``): a row either commits its pending
peeks or not, so a crash cannot leave half a row's evidence behind. The harvest is
then split into per-archive ``curator_archive`` rows by each document's own
``archive``/``member`` fields.

This module is the only writer of the cache. The report is the only reader.
"""

from __future__ import annotations

import hashlib
import json
import os
import time
import zipfile
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import AbstractSet, Dict, List, Optional, Sequence, Tuple

from sqlmodel import Session

import bundle_service
import curator_cache
import curator_scratch
import db_retry
import library_scan
import proposal_engine
import vocabulary_service
from config import (
    CURATOR_PASS_ARCHIVES,
    CURATOR_PASS_PEEK_BYTES,
    CURATOR_PASS_SECONDS,
)
from db import engine

BATCH_SIZE = 25

# The one key of an archive's identity that is MEMORY-ONLY. It is folded into the
# fingerprint, so a door appearing or vanishing marks that archive changed, but
# `curator_archive` has no column for it: the fingerprint is the only thing that
# reads it, and it is recomputed from the host on every pass rather than stored.
STREAM_BACKEND_KEY = "stream_backend"


@dataclass
class Budget:
    """What one pass may spend. ``None`` means "unbounded" for tests and the CLI."""

    seconds: Optional[float] = CURATOR_PASS_SECONDS
    archives: Optional[int] = CURATOR_PASS_ARCHIVES
    peek_bytes: Optional[int] = CURATOR_PASS_PEEK_BYTES
    # A test/CLI seam for a deterministic "stop after N measured rows". The
    # operator-facing budgets are the three above; this one makes a killed-and-
    # resumed run reproducible without sleep-based races.
    max_rows: Optional[int] = None

    @classmethod
    def unbounded(cls) -> "Budget":
        return cls(seconds=None, archives=None, peek_bytes=None, max_rows=None)

    def spent_rows(self, measured: int) -> bool:
        return self.max_rows is not None and measured >= self.max_rows

    def spent_seconds(self, started: float) -> bool:
        return self.seconds is not None and (time.monotonic() - started) >= self.seconds

    def spent_archives(self, opened: int) -> bool:
        return self.archives is not None and opened >= self.archives

    def spent_bytes(self, read: int) -> bool:
        return self.peek_bytes is not None and read >= self.peek_bytes


@dataclass
class PassStats:
    """What the pass cost, and how far it got. The coverage sentence reads this."""

    scope: str = ""
    paths_walked: int = 0
    cache_hits: int = 0
    measured: int = 0
    redecided: int = 0
    archives_total: int = 0
    archives_opened: int = 0
    bytes_read: int = 0
    # Archive ROWS given a fresh peek this pass, as opposed to `archives_opened`,
    # which counts the archives a harvest actually opened.
    repeeked: int = 0
    # Archives skipped because this host has no backend for the format at all.
    backend_missing: int = 0
    scratch_bytes_written: int = 0
    scratch_peak_bytes: int = 0
    seconds: float = 0.0
    batches: int = 0
    exhausted: bool = False
    entries_seen: int = 0
    skipped_budget: int = 0
    not_yet_visited: int = 0
    unpeekable: int = 0
    resumed_from: Optional[str] = None
    start_ns: int = field(default_factory=time.monotonic_ns)

    def as_dict(self) -> dict:
        return {
            "scope": self.scope,
            "paths_walked": self.paths_walked,
            "cache_hits": self.cache_hits,
            "measured": self.measured,
            "redecided": self.redecided,
            "archives_total": self.archives_total,
            "archives_opened": self.archives_opened,
            "bytes_read": self.bytes_read,
            "repeeked": self.repeeked,
            "backend_missing": self.backend_missing,
            "scratch_bytes_written": self.scratch_bytes_written,
            "scratch_peak_bytes": self.scratch_peak_bytes,
            "seconds": round(self.seconds, 3),
            "batches": self.batches,
            "exhausted": self.exhausted,
            "entries_seen": self.entries_seen,
            "skipped_budget": self.skipped_budget,
            "not_yet_visited": self.not_yet_visited,
            "unpeekable": self.unpeekable,
            "resumed_from": self.resumed_from,
        }


def _qualify(scope: str, rel: str) -> str:
    return f"{scope}/{rel}" if scope else rel


def _unqualify(scope: str, storage: str) -> str:
    if not scope:
        return storage
    if storage == scope:
        return ""
    if storage.startswith(scope + "/"):
        return storage[len(scope) + 1 :]
    return storage


def _reader_stamp(tunables) -> str:
    """The reader surface an archive's evidence was read under, as one digest.

    `proposal_engine.doc_reader_surface()` captures the shipped reader tables; this
    replaces the maker page cap with the operator's EFFECTIVE value, because that is
    the one reader cap a library may move. Every other key is the build's.
    """
    surface = proposal_engine.doc_reader_surface()
    surface["PLACEMENT_MAKER_PDF_PAGES"] = int(tunables.maker_pdf_pages)
    canonical = json.dumps(surface, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _zip_identity(path: Path) -> Tuple[int, int, str]:
    """(size, mtime_ns, central-directory digest) for one archive, or ("",0,"").

    The digest is over the archive's OWN central directory (name, declared size and
    CRC), which is exactly what two byte-identical copies share. It is stored for
    duplicate identity and NEVER gates freshness: size + mtime_ns is the
    fingerprint, because re-hashing a 4.7 GB archive every pass is not affordable.
    """
    try:
        stat = path.stat()
    except OSError:
        return 0, 0, ""
    digest = ""
    if path.suffix.lower() == ".zip":
        try:
            with zipfile.ZipFile(path) as archive:
                central = [
                    [info.filename, int(info.file_size), int(info.CRC)]
                    for info in archive.infolist()
                ]
            digest = hashlib.sha256(
                json.dumps(central, sort_keys=True, separators=(",", ":")).encode("utf-8")
            ).hexdigest()
        except (OSError, zipfile.BadZipFile):
            digest = ""
    return int(stat.st_size), int(stat.st_mtime_ns), digest


def _archive_fingerprint(identity: dict) -> str:
    """The archive fingerprint: size + mtime_ns + CD digest + streaming backend.

    size and mtime_ns are the gate the ticket chose; the CD digest is folded in
    because it is already computed and makes an exact copy stable. It never causes
    a re-read on its own. ``stream_backend`` is folded in because the DOOR an
    archive row needs is a fact about the host: installing `bsdtar` beside an
    installed `py7zr` changes nothing about the bytes or the `peekable` bit (both
    read `.7z`) and yet makes an extract possible, so the fingerprint is where that
    transition becomes visible (`_finish_archives`' door gate, `_reuse_archives`).
    """
    canonical = json.dumps(
        [
            identity.get("size", 0),
            identity.get("mtime_ns", 0),
            identity.get("central_directory_digest", ""),
            identity.get("stream_backend", ""),
        ],
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _previous_summary(row: Optional[dict]) -> Optional[dict]:
    if not row or not row.get("decision_json"):
        return None
    try:
        decision = json.loads(row["decision_json"])
    except (TypeError, ValueError):
        return None
    return {
        "decision_digest": row.get("decision_digest"),
        "reading": decision.get("reading"),
        "curator_version": row.get("curator_version"),
        "doc_reader_version": row.get("doc_reader_version"),
        "rule_set_stamp": row.get("rule_set_stamp"),
        "vocab_revision": row.get("vocab_revision"),
        "decided_at": row.get("decided_at"),
        "options": [
            {"shape": option.get("shape"), "confidence": option.get("confidence")}
            for option in decision.get("options") or []
        ],
    }


def _candidate_payload(candidate: bundle_service.BundleCandidate, *, twin_verified: Optional[bool]) -> dict:
    return {
        "key": candidate.key,
        "rel": candidate.rel,
        "is_archive": bool(candidate.is_archive),
        "files": [list(item) for item in candidate.files],
        "archive_path": candidate.archive_path,
        "entry_root": candidate.entry_root,
        "twin_verified": twin_verified,
    }


def candidate_from_decision(decision: dict) -> Optional[bundle_service.BundleCandidate]:
    """The report's read half: a candidate from a cached decision, never the disk.

    ``is_archive`` is derived from the decision itself, because a row written before
    the payload carried that key is still an archive row (``kind == "archive"``) and
    reading it as a directory would put an archive through the folder door. Every
    other field keeps its plain default; a missing ``key``/``rel`` is a broken row,
    not a guess this function is allowed to make.
    """
    payload = (decision or {}).get("candidate")
    if not payload:
        return None
    facts = curator_cache.facts_from_json(decision.get("facts"))
    if facts is None:
        return None
    options = tuple(curator_cache.option_from_json(item) for item in decision.get("options") or [])
    return bundle_service.BundleCandidate(
        key=str(payload.get("key") or ""),
        rel=str(payload.get("rel") or ""),
        facts=facts,
        options=options,
        is_archive=bool(payload.get("is_archive")) or (decision or {}).get("kind") == "archive",
        files=tuple(tuple(item) for item in payload.get("files") or ()),
        archive_path=payload.get("archive_path"),
        entry_root=payload.get("entry_root"),
        twin_verified=payload.get("twin_verified"),
    )


class _Pass:
    def __init__(
        self,
        scope: str,
        *,
        budget: Budget,
        run_id: Optional[str],
        max_entries: Optional[int],
        now: str,
    ):
        self.scope = scope
        self.budget = budget
        self.run_id = run_id
        self.max_entries = max_entries
        self.now = now
        self.stats = PassStats(scope=scope)
        # Every pass re-probes: a rebuilt image must not inherit a cached "absent"
        # from a process that started before the backend package arrived.
        proposal_engine.reset_backend_probe()
        # One spill space for the whole pass; `run()` sweeps it at start and closes
        # it in a `finally`, so a parser that forgot a release cannot leak a file.
        self.scratch = curator_scratch.Scratch()
        self.stamps = {
            "curator_version": int(proposal_engine.CURATOR_VERSION),
            "doc_reader_version": int(proposal_engine.DOC_READER_VERSION),
            "rule_set_stamp": str(proposal_engine.RULE_SET_STAMP),
            # Two axes, not one: a MAKER edit re-decides from cached facts (zero
            # peeks), while a SYSTEM edit re-reads local documents (zero archive
            # opens). Both are revisions of the operator's vocabulary, which is why
            # the engine reads neither - the pass builds the arguments below.
            "vocab_revision": int(curator_cache.vocab_revision()),
            "system_vocab_revision": int(curator_cache.system_vocab_revision()),
        }
        # The engine's two ARGUMENTS for the whole pass, loaded ONCE: which makers and
        # systems THIS library confirmed, and the four numbers its operator set.
        # Nothing library-specific is read from the engine's source.
        with self._session_for_vocabulary() as vocabulary_session:
            self.library = vocabulary_service.load(vocabulary_session)
        self.tunables = vocabulary_service.tunables()
        # The whole reader surface, as one digest, WITH the operator's effective cap
        # in place of the shipped default: a cap move is not a version move but it IS
        # a different answer to "what can a peek find", so an archive row carries the
        # surface it was read under and a mismatch re-peeks. The module's own surface
        # digest cannot do this job - the maker page cap is a SETTING now, so that
        # digest would never move and a raised cap would silently do nothing.
        self.reader_stamp = _reader_stamp(self.tunables)
        self._pending = 0
        self._cache: Dict[str, dict] = {}
        self._archives: Dict[str, dict] = {}
        self._started = time.monotonic()
        self._rows: List[bundle_service.BundleCandidate] = []
        self._readings: Dict[str, str] = {}
        self._refusals: Dict[str, str] = {}
        self._archive_rows: Dict[str, dict] = {}
        self._suppressed: set = set()
        self._row_by_key: Dict[str, bundle_service.BundleCandidate] = {}
        self._harvest_cache: dict = {}
        # Rows whose peeks must be redone whole: a moved fingerprint. A reader bump
        # is refined PER ARCHIVE by `_archive_needs_peek`, and a MAX_ENTRIES change
        # re-measures but REUSES the peeks, exactly the invalidation matrix's
        # re-measure-only row.
        self._peek_required: set = set()
        # Archive paths whose identity or reader moved, so their pairing/decision
        # cannot be reused. Empty is the normal nightly case.
        self._archive_changed: set = set()

    def _session_for_vocabulary(self) -> Session:
        """A short read session for the vocabulary, never the pass's own.

        The pass opens its session inside `run()`; the vocabulary is read before that
        so an unreadable or empty vocabulary cannot leave a half-open transaction
        behind. One query per table, then closed.
        """
        return Session(engine)

    # -- cache helpers -----------------------------------------------------
    def _load_cache(self, session: Session) -> None:
        for row in curator_cache.iter_measures(session, self.scope):
            self._cache[row["path"]] = row
        for row in curator_cache.iter_archives(session, self.scope):
            self._archives[row["path"]] = row

    def _freshness(self, storage_path: str, fp: str) -> curator_cache.Freshness:
        return curator_cache.freshness(
            self._cache.get(storage_path),
            fingerprint_value=fp,
            max_entries=self.max_entries,
            stamps=self.stamps,
        )

    def _checkpoint(self, session: Session, *, force: bool = False) -> None:
        """Commit the pending cache writes before the pass touches the filesystem.

        This is the ONLY place a transaction ends. Every write path in this class
        bumps `self._pending`, so a zero counter means no write transaction is open
        and there is nothing to release; `force` commits even with nothing pending,
        for the callers that write through `curator_cache.set_pass_state` (which
        cannot bump the counter).

        `db_retry.commit` returns True after a lock: the failed flush had ALREADY
        discarded the pending batch, so the mirror is rebuilt from committed rows and
        the next pass re-measures what was lost. The counter is cleared FIRST, so a
        `DatabaseBusy` that aborts the pass cannot leave it stale.
        """
        if not self._pending and not force:
            return
        self._pending = 0
        rolled_back = db_retry.commit(session, db_retry.BACKGROUND)
        self.stats.batches += 1
        if rolled_back:
            self._resync(session)

    def _resync(self, session: Session) -> None:
        """Rebuild both mirrors from COMMITTED rows after a checkpoint rolled back.

        A mirror rebuilt from committed rows is still truthful here because nothing
        in the pass reads a value back from the database that it wrote earlier in the
        SAME transaction: `_freshness` and every decision read these in-memory
        mirrors. The one genuine in-transaction readback is the SELECT inside
        `upsert_measure` / `upsert_archive`, and it is answered correctly either way -
        it finds a committed row from before this pass, or the row is absent because
        the rolled-back batch was lost, in which case the next write INSERTs it.

        The consequence is bounded and explicit: the lost batch is not persisted, so
        the next pass sees those paths as never measured and re-measures them. The
        worst outcome is a re-measure, never a wrong decision. `_load_cache` appends
        without clearing, hence the two clear() calls.
        """
        self._cache.clear()
        self._archives.clear()
        self._load_cache(session)

    @staticmethod
    def _cached_reading(row: Optional[dict]) -> Optional[str]:
        try:
            return json.loads((row or {}).get("decision_json") or "{}").get("reading")
        except (TypeError, ValueError):
            return None

    # -- directory decisions ----------------------------------------------
    def _decide_directory(
        self, session: Session, *, rel: str, absolute: Path, stat: curator_cache.TreeStat
    ) -> Tuple[str, Optional[bundle_service.BundleCandidate]]:
        storage_path = _qualify(self.scope, rel)
        fp = stat.fingerprint(rel)
        row = self._cache.get(storage_path)
        status = self._freshness(storage_path, fp)
        self.stats.paths_walked += 1
        if rel in self._excluded.released and self._cached_reading(row) == bundle_service.REFUSAL_MEMBER_OF_BUNDLE:
            # The cache still says "part of the project" for a group since left out.
            status = curator_cache.Freshness.NEVER_MEASURED

        if status is curator_cache.Freshness.FRESH:
            self.stats.cache_hits += 1
            decision = json.loads(row["decision_json"])
            reading = decision.get("reading") or "leave"
            # `_reconcile` reads this ledger; a fresh leave/refusal row must be
            # present here or it gets mistaken for an UNVISITED directory and
            # rewritten as `truncated` (destroying its facts on every warm pass).
            self._readings[rel] = reading
            self._store_stub(session, storage_path, rel, fp, stat, row, changed=False)
            candidate = candidate_from_decision(decision)
            if candidate is not None:
                candidate = replace(candidate, key=rel, rel=_qualify(self.scope, rel))
                # A cached decision may have been written by a pass at another
                # scope; its key is walk-relative to THIS walk.
                candidate = replace(candidate, key=rel, rel=_qualify(self.scope, rel))
            return reading, candidate

        if status.needs_decide:
            # Re-decide ONLY when the facts are cached: that costs one JSON load and
            # one in-memory decision. Zero file reads, zero archive opens. A stub row
            # (`facts` is None - a cached import-area reading or a leaf stub) has
            # nothing to re-decide from, so it FALLS THROUGH to the measure branch
            # below rather than keeping its stale reading forever.
            try:
                decision = json.loads(row["decision_json"])
            except (TypeError, ValueError):
                decision = {}
            facts = curator_cache.facts_from_json(decision.get("facts"))
            if facts is not None:
                self.stats.redecided += 1
                options = tuple(curator_cache.option_from_json(item) for item in decision.get("options") or [])
                if decision.get("kind") == "archive":
                    options, _ = proposal_engine.propose_archive(facts)
                else:
                    options, _reasons, _repo = proposal_engine.propose(
                        facts,
                        bundle_service._keys_around(storage_path, self._project_keys),
                        git_timeout=bundle_service.GIT_PROBE_TIMEOUT,
                        tunables=self.tunables,
                    )
                candidate = self._candidate_from_facts(decision, facts, options)
                if candidate is not None:
                    candidate = replace(candidate, key=rel, rel=_qualify(self.scope, rel))
                reading = self._reading_of(options) if options or decision.get("candidate") else decision.get("reading") or "leave"
                written = dict(decision)
                written["reading"] = reading
                written["options"] = [curator_cache.option_to_json(option) for option in options]
                self._readings[rel] = reading
                self._record_decision(
                    session, storage_path=storage_path, rel=rel, fp=fp, stat=stat,
                    decision=written, seconds=0.0,
                )
                return reading, candidate

        # Measure: a new path, a moved fingerprint, a new reader or a new
        # options_json. This is the ONLY path that reads the filesystem.
        if self.budget.spent_seconds(self._started) or self.budget.spent_rows(self.stats.measured):
            self.stats.exhausted = True
            self.stats.not_yet_visited += 1
            return "__budget__", None
        # A reader bump is refined PER ARCHIVE by `_archive_needs_peek`, so a
        # directory row's `.zip` is not re-peeked for new formats; a bytes change
        # still re-peeks the whole row.
        if status in {curator_cache.Freshness.NEVER_MEASURED, curator_cache.Freshness.STALE_FINGERPRINT}:
            self._peek_required.add(rel)
        self._checkpoint(session)
        started = time.monotonic()
        facts = proposal_engine.measure(
            str(absolute), _qualify(self.scope, rel), max_entries=self.max_entries,
            library=self.library,
        )
        elapsed = time.monotonic() - started
        self.stats.measured += 1
        self.stats.entries_seen += int(getattr(facts, "entries", 0) or 0)
        if facts.truncated:
            self._refusals[rel] = bundle_service.REFUSAL_TRUNCATED
            self._readings[rel] = bundle_service.REFUSAL_TRUNCATED
            self._write_stub(session, storage_path, rel, fp, stat, facts=None, reading=bundle_service.REFUSAL_TRUNCATED, seconds=elapsed)
            return bundle_service.REFUSAL_TRUNCATED, None
        options, _reasons, _repo = proposal_engine.propose(
            facts, bundle_service._keys_around(storage_path, self._project_keys),
            git_timeout=bundle_service.GIT_PROBE_TIMEOUT,
            tunables=self.tunables,
        )
        reading = self._reading_of(options)
        self._readings[rel] = reading
        if reading in bundle_service.DESCEND_SHAPES:
            self._write_stub(session, storage_path, rel, fp, stat, facts=facts, reading=reading, options=options, seconds=elapsed)
            return reading, None
        if not options:
            self._refusals[rel] = bundle_service.REFUSAL_LEAVE
            self._write_stub(session, storage_path, rel, fp, stat, facts=facts, reading=bundle_service.REFUSAL_LEAVE, seconds=elapsed)
            return bundle_service.REFUSAL_LEAVE, None
        candidate = bundle_service.BundleCandidate(
            key=rel, rel=rel, facts=facts, options=tuple(options), is_archive=False,
            files=tuple(self._folded.get(rel, ())),
        )
        self._write_stub(
            session, storage_path, rel, fp, stat, facts=facts, reading=reading,
            options=options, candidate=candidate, seconds=elapsed,
        )
        return reading, candidate

    def _reading_of(self, options: Sequence) -> str:
        top = options[0] if options else None
        return top.shape if top is not None else bundle_service.REFUSAL_LEAVE

    def _candidate_from_facts(self, decision: dict, facts, options) -> Optional[bundle_service.BundleCandidate]:
        if facts is None or not decision.get("candidate"):
            return None
        payload = decision["candidate"]
        return bundle_service.BundleCandidate(
            key=payload["key"],
            rel=payload["rel"],
            facts=facts,
            options=tuple(options),
            is_archive=bool(payload.get("is_archive")),
            files=tuple(tuple(item) for item in payload.get("files") or ()),
            archive_path=payload.get("archive_path"),
            entry_root=payload.get("entry_root"),
            twin_verified=payload.get("twin_verified"),
        )

    def _write_stub(
        self,
        session: Session,
        storage_path: str,
        rel: str,
        fp: str,
        stat: curator_cache.TreeStat,
        *,
        facts,
        reading: str,
        options: Sequence = (),
        candidate: Optional[bundle_service.BundleCandidate] = None,
        seconds: float = 0.0,
    ) -> None:
        decision = {
            "kind": "directory",
            "reading": reading,
            "facts": curator_cache.facts_to_json(facts) if facts is not None else None,
            "options": [curator_cache.option_to_json(option) for option in options],
            "candidate": _candidate_payload(candidate, twin_verified=None) if candidate is not None else None,
        }
        self._record_decision(
            session,
            storage_path=storage_path,
            rel=rel,
            fp=fp,
            stat=stat,
            decision=decision,
            seconds=seconds,
        )

    def _store_stub(self, session, storage_path, rel, fp, stat, row, *, changed: bool) -> None:
        # A FRESH row's metadata is already right; only the pass bookkeeping moves.
        curator_cache.upsert_measure(
            session,
            path=storage_path,
            fingerprint=fp,
            mtime_ns=stat.mtime_ns.get(rel, 0),
            entries=stat.entries.get(rel, 0),
        )
        self._pending += 1

    def _record_decision(
        self,
        session: Session,
        *,
        storage_path: str,
        rel: str,
        fp: str,
        stat: curator_cache.TreeStat,
        decision: dict,
        seconds: float,
        candidate: Optional[bundle_service.BundleCandidate] = None,
        archive_fields: Optional[dict] = None,
    ) -> None:
        previous = self._cache.get(storage_path)
        digest = curator_cache.decision_digest(decision)
        changed = bool(previous and previous.get("decision_digest") and previous["decision_digest"] != digest)
        changed_from = json.dumps(_previous_summary(previous), sort_keys=True) if changed else None
        fields = dict(
            facts_json=json.dumps(decision.get("facts"), sort_keys=True) if decision.get("facts") is not None else None,
            options_json=curator_cache.options_json(self.max_entries),
            curator_version=self.stamps["curator_version"],
            doc_reader_version=self.stamps["doc_reader_version"],
            rule_set_stamp=self.stamps["rule_set_stamp"],
            vocab_revision=self.stamps["vocab_revision"],
            system_vocab_revision=self.stamps["system_vocab_revision"],
            fingerprint=fp,
            mtime_ns=stat.mtime_ns.get(rel, 0),
            entries=stat.entries.get(rel, 0),
            measured_at=self.now,
            seconds=round(seconds, 4),
            source="measure" if self.stats.measured else "redecide",
            decision_json=json.dumps(decision, sort_keys=True, separators=(",", ":")),
            decision_digest=digest,
            decided_at=self.now,
            changed_from_json=changed_from if changed else (previous or {}).get("changed_from_json"),
            changed_since_last_pass=1 if changed else 0,
        )
        if archive_fields:
            fields.update(archive_fields)
        curator_cache.upsert_measure(session, path=storage_path, **fields)
        if changed:
            curator_cache.append_assessment(
                session,
                path=storage_path,
                stamps=self.stamps,
                fingerprint_value=fp,
                decision=decision,
                digest=digest,
                decided_at=self.now,
                run_id=self.run_id,
            )
        self._cache[storage_path] = {**fields, "path": storage_path}
        self._pending += 1
        if self._pending >= BATCH_SIZE:
            self._checkpoint(session)

    # -- archives ----------------------------------------------------------
    def _prepare_archives(self, session: Session, stat: curator_cache.TreeStat) -> None:
        """One row per archive file seen, with its cheap identity and peekability.

        SURVEY first, then write: the survey stats every archive and, for one whose
        size/mtime moved, reads its whole central directory - seconds on a cold
        cache - so no write transaction may be open across it. The identity dicts and
        the memory-only state are computed in the same order as before, and the
        writes that follow cannot change any of it.

        The identity carries the STREAMING backend this host would use
        (``stream_backend``), not just ``peekable``, because a row's door is
        extract-based and `peekable` cannot see the py7zr-only -> bsdtar-installed
        transition: both hosts read a `.7z`, only one can extract it. Folding it
        into the fingerprint means every archive re-decides ONCE after this build is
        deployed (its fingerprint gains a key). That is the price of never serving a
        door this host cannot run; the alternative - a sixth row state - would change
        the queue's arithmetic and is out of scope for this slice.
        """
        self._checkpoint(session)
        surveyed: List[Tuple[str, dict]] = []
        for rel_dir, files in stat.files.items():
            for name, size in files:
                ext = os.path.splitext(name)[1].lower()
                if ext not in proposal_engine.ARCHIVE_EXTS:
                    continue
                rel = f"{rel_dir}/{name}" if rel_dir else name
                if bundle_service._strictly_inside_any(rel, getattr(self, "_excluded", frozenset())):
                    continue
                storage_path = _qualify(self.scope, rel)
                absolute = Path(bundle_service.STORAGE) / storage_path
                cached_archive = self._archives.get(storage_path) or {}
                try:
                    stat_now = absolute.stat()
                    current_size = int(stat_now.st_size)
                    current_mtime = int(stat_now.st_mtime_ns)
                except OSError:
                    current_size, current_mtime = int(size), 0
                if (
                    cached_archive
                    and int(cached_archive.get("size") or 0) == current_size
                    and int(cached_archive.get("mtime_ns") or 0) == current_mtime
                ):
                    digest = str(cached_archive.get("central_directory_digest") or "")
                else:
                    _size, _mtime, digest = _zip_identity(absolute)
                identity = {
                    "row_path": _qualify(self.scope, rel_dir),
                    "ext": ext,
                    "size": current_size or int(size),
                    "mtime_ns": current_mtime,
                    "central_directory_digest": digest,
                    "peekable": 1 if proposal_engine.archive_peekable(ext) else 0,
                    # The door, named. `peekable` answers "can this host LIST it" and
                    # is unchanged by a `bsdtar` install beside an installed `py7zr`;
                    # this answers "can this host EXTRACT it", which is what an
                    # archive ROW needs. Empty string, never None: it goes into a JSON
                    # fingerprint.
                    "stream_backend": proposal_engine.archive_stream_backend_for(ext) or "",
                }
                self._archive_rows[storage_path] = identity
                cached = self._cache.get(storage_path)
                if (
                    not cached
                    or not cached.get("decision_json")
                    or cached.get("fingerprint") != _archive_fingerprint(identity)
                ):
                    self._archive_changed.add(storage_path)
                elif ext in proposal_engine.reader_upgrade_exts(
                    int(cached.get("doc_reader_version") or 0), self.stamps["doc_reader_version"]
                ):
                    # A `.zip` is unchanged by the reader bump and must NOT be
                    # re-measured; only a format whose readability changed is.
                    self._archive_changed.add(storage_path)
                self.stats.archives_total += 1
                if not proposal_engine.archive_peekable(ext):
                    self.stats.unpeekable += 1
                surveyed.append((storage_path, identity))
        for storage_path, identity in surveyed:
            curator_cache.upsert_archive(
                session,
                path=storage_path,
                **{key: value for key, value in identity.items() if key != STREAM_BACKEND_KEY},
            )
            self._pending += 1

    def _stamp_archive_versions(self, session: Session) -> None:
        """Write ONLY the reader-version stamp on archives whose capability did not move.

        A `DOC_READER_VERSION` bump makes every archive row look stale. Re-opening
        all of them to learn they read the same way is the cost this avoids: an
        archive whose format is NOT in `reader_upgrade_exts(recorded, current)` (a
        `.zip`, on reader 2) keeps its docs, its skips and its `read_at`, and only
        its stamp moves. That is what makes a `.zip` re-peek exactly zero on a
        reader bump, while a format the reader just learned stays unstamped and is
        re-peeked by `_archive_needs_peek`.

        Nothing but the stamp is written: no docs, no skipped tally, no `read_at`.
        This is not a peek, and an archive that never had one stays without one.
        """
        current = self.stamps["doc_reader_version"]
        for storage_path, row in self._archives.items():
            if not row.get("read_at"):
                continue
            recorded = int(row.get("doc_reader_version") or 0)
            if recorded == current:
                continue
            ext = str(row.get("ext") or os.path.splitext(storage_path)[1].lower())
            if ext in proposal_engine.reader_upgrade_exts(recorded, current):
                continue
            # The version moves without a peek ONLY when the reader SURFACE it was
            # peeked under is the current one. A cap move is not a version move but it
            # still makes the evidence stale, and stamping it here would silence the
            # re-peek `_archive_needs_peek` is about to ask for.
            if str(row.get("reader_stamp") or "") != self.reader_stamp:
                continue
            curator_cache.upsert_archive(session, path=storage_path, doc_reader_version=current)
            self._pending += 1
            self._archives[storage_path] = {**row, "doc_reader_version": current, "path": storage_path}

    def _duplicate_groups(self, nested: AbstractSet[str] = frozenset()) -> Tuple[Dict[str, str], List[dict]]:
        """Group archives by (size, central-directory digest), head is the shortest name.

        A member of a live bundle is excluded BEFORE the head is chosen: a member is
        never offered for deletion, and letting it be the head would make the
        group's surviving copy depend on a name it must not compete for.

        ZIP-ONLY on purpose, on BOTH paths in this slice (paired with
        `bundle_service.duplicate_archives`): the cached identity here is a
        central-directory digest, and a non-zip equivalent would be a second digest
        design. So a `.7z` is an archive ROW and is never grouped as a duplicate.
        """
        buckets: Dict[Tuple[int, str], List[str]] = {}
        for path, payload in self._archive_rows.items():
            rel = _unqualify(self.scope, path)
            if rel in nested:
                continue
            if payload["ext"] != ".zip" or not payload["central_directory_digest"]:
                continue
            buckets.setdefault((payload["size"], payload["central_directory_digest"]), []).append(path)
        suppressed: Dict[str, str] = {}
        groups: List[dict] = []
        for (size, digest), paths in sorted(buckets.items()):
            if len(paths) < 2:
                continue
            paths.sort(key=lambda item: (len(item), item.casefold(), item))
            head = paths[0]
            for path in paths[1:]:
                suppressed[path] = head
            groups.append(
                {
                    "sha256": digest,
                    "size": size,
                    "paths": paths,
                    "reclaimable_bytes": size * (len(paths) - 1),
                }
            )
        return suppressed, groups

    def _archive_decision(self, session, *, rel: str, stat, reading: str, candidate=None,
                          facts=None, options=(), twin_verified=None) -> None:
        storage_path = _qualify(self.scope, rel)
        identity = self._archive_rows.get(storage_path, {})
        fp = _archive_fingerprint(identity)
        decision = {
            "kind": "archive",
            "reading": reading,
            "facts": curator_cache.facts_to_json(facts) if facts is not None else None,
            "options": [curator_cache.option_to_json(option) for option in options],
            "candidate": _candidate_payload(candidate, twin_verified=twin_verified) if candidate is not None else None,
            "size": identity.get("size", 0),
            "central_directory_digest": identity.get("central_directory_digest", ""),
        }
        self._record_decision(
            session,
            storage_path=storage_path,
            rel=rel,
            fp=fp,
            stat=stat,
            decision=decision,
            seconds=0.0,
            archive_fields={
                "fingerprint": fp,
                "mtime_ns": identity.get("mtime_ns", 0),
                "entries": 0,
            },
        )

    # -- project keys ------------------------------------------------------
    @property
    def _project_keys(self):
        if not hasattr(self, "__project_keys"):
            # `_marker_keys` opens its OWN connection, so a write transaction left
            # open here would be a second writer to the same database. The pass
            # session is stored in `_run_pass`; before `run()` there is nothing
            # pending, and `getattr` keeps that path working.
            pass_session = getattr(self, "_pass_session", None)
            if pass_session is not None:
                self._checkpoint(pass_session)
            with Session(engine):
                self.__project_keys = bundle_service._marker_keys()
        return self.__project_keys

    # -- the pass ----------------------------------------------------------
    def run(self) -> PassStats:
        root = Path(bundle_service.STORAGE)
        absolute_root = root / self.scope if self.scope else root
        if not absolute_root.is_dir():
            raise FileNotFoundError(f"curator scope {self.scope!r} is not a directory")
        # Pass-start sweep, before the first spill of this pass can be written: a
        # run killed mid-parse leaves at most one pass's worth of scratch behind.
        self.scratch.sweep()
        try:
            return self._run_pass(root, absolute_root)
        finally:
            # Recorded in a `finally` so a pass that RAISES still states its scratch
            # cost, and `close()` releases any spill a parser forgot.
            self.stats.scratch_bytes_written = self.scratch.bytes_written
            self.stats.scratch_peak_bytes = self.scratch.peak_bytes
            self.scratch.close()

    def _run_pass(self, root: Path, absolute_root: Path) -> PassStats:
        stat = curator_cache.TreeStat(absolute_root, rel_root="")
        self._folded = bundle_service._subtree(stat.files)

        with Session(engine) as session:
            self._pass_session = session
            self._load_cache(session)
            # Existing project keys own their subtree: except for a group the
            # project left out, nothing inside one is a
            # row or a refusal. The KEY itself stays (its own row can report
            # `already-created`); only strict descendants are pruned. A scoped
            # pass INTO a project key has no exclusion, exactly like a scoped
            # live scan.
            self._excluded = bundle_service._excluded_keys(
                self.scope, known=bundle_service._marker_keys()
            )
            if "" in self._excluded:
                # The scope IS a project key: everything in it is owned, exactly
                # like the live scan's `_without_owned_subtrees` empty walk.
                self.stats.seconds = time.monotonic() - self._started
                coverage = self._coverage(exhausted=False)
                coverage["owned_scope"] = True
                coverage["message"] = (
                    "This scope is an existing project key; everything inside it is owned, "
                    "so the report offers no rows here."
                )
                curator_cache.set_pass_state(
                    session, self.scope, resume_token=None, backlog=[],
                    coverage=coverage, updated_at=self.now,
                )
                self._checkpoint(session, force=True)
                return self.stats
            # Amendment 7: every directory the stat walk saw gets a STUB row
            # (path + fingerprint, no decision) before any measuring. A first pass
            # that stops on budget therefore leaves honest NEVER_MEASURED rows
            # behind, and a never-measured scope renders as a banner rather than
            # as "no projects here".
            for rel, fp in stat.fingerprints.items():
                storage_path = _qualify(self.scope, rel)
                if rel and bundle_service._strictly_inside_any(rel, self._excluded):
                    continue
                if storage_path in self._cache:
                    continue
                curator_cache.upsert_measure(
                    session,
                    path=storage_path,
                    fingerprint=fp,
                    mtime_ns=stat.mtime_ns.get(rel, 0),
                    entries=stat.entries.get(rel, 0),
                    options_json=curator_cache.options_json(self.max_entries),
                    curator_version=self.stamps["curator_version"],
                    doc_reader_version=self.stamps["doc_reader_version"],
                    rule_set_stamp=self.stamps["rule_set_stamp"],
                    vocab_revision=self.stamps["vocab_revision"],
                    source="stat",
                )
                self._pending += 1
            self._checkpoint(session, force=True)
            state = curator_cache.get_pass_state(session, self.scope)
            self.stats.resumed_from = (state or {}).get("resume_token")

            # 1. the directory walk, top-down, exactly the engine's own rule:
            #    a claiming/split reading is a row and descent stops; a leave or
            #    archive-only reading descends.
            #    A group a project left out is visited by name, because descent
            #    stops at the project's own row.
            seen: set = set()
            stack: List[List[str]] = [
                [rel for rel in self._excluded.released if rel in stat.fingerprints],
                bundle_service._child_dirs("", stat.dirs),
            ]
            while stack:
                for rel in sorted(stack.pop(), key=lambda item: (item.casefold(), item)):
                    if rel in seen:
                        continue
                    seen.add(rel)
                    self._checkpoint(session)
                    name = bundle_service._basename(rel)
                    if name.startswith(".") or name in proposal_engine.APP_OWNED:
                        continue
                    if bundle_service._strictly_inside_any(rel, self._excluded):
                        continue
                    if proposal_engine.is_import_area(
                        _qualify(self.scope, rel), self.tunables.import_area
                    ):
                        self._readings[rel] = bundle_service.REFUSAL_IMPORT_AREA
                        stack.append(bundle_service._child_dirs(rel, stat.dirs))
                        continue
                    reading, candidate = self._decide_directory(
                        session, rel=rel, absolute=absolute_root / rel, stat=stat
                    )
                    if reading == "__budget__":
                        self.stats.exhausted = True
                        break
                    if reading in bundle_service.DESCEND_SHAPES:
                        stack.append(bundle_service._child_dirs(rel, stat.dirs))
                        continue
                    if candidate is not None:
                        self._rows.append(candidate)
                        self._row_by_key[rel] = candidate
                if self.stats.exhausted:
                    break

            if not self.stats.exhausted:
                self._prepare_archives(session, stat)
                self._stamp_archive_versions(session)
                self._finish_archives(session, stat)
            self._reconcile(session, stat, complete=not self.stats.exhausted)
            self._peek(session, stat)
            self._checkpoint(session, force=True)

            coverage = self._coverage(exhausted=self.stats.exhausted)
            curator_cache.set_pass_state(
                session,
                self.scope,
                resume_token=self.stats.resumed_from if self.stats.exhausted else None,
                backlog=self._backlog(stat) if self.stats.exhausted else [],
                coverage=coverage,
                updated_at=self.now,
            )
            # `set_pass_state` is the one write that cannot bump `_pending`; commit
            # it before `prune_vanished` stats the tree.
            self._checkpoint(session, force=True)
            curator_cache.prune_vanished(session, root)
            curator_cache.prune_assessments(session, now=self.now)
            self._checkpoint(session, force=True)

        self.stats.seconds = time.monotonic() - self._started
        return self.stats

    def _row_is_extractable(self, storage_path: str) -> bool:
        """Whether THIS host has a streaming backend - a door - for one archive row.

        Read from the row's own surveyed suffix, falling back to the path, so a row
        the survey did not see cannot inherit another format's answer.
        """
        payload = self._archive_rows.get(storage_path) or {}
        ext = str(payload.get("ext") or os.path.splitext(storage_path)[1].lower())
        return proposal_engine.archive_extractable(ext)

    def _reuse_archives(self, session: Session, stat: curator_cache.TreeStat) -> bool:
        """Reuse every archive decision when nothing about an archive moved.

        This is what makes a nightly pass cheap: an unchanged `.zip` is one stat,
        no open, and the cached pairing/candidate/refusal is reused. A version-only
        change re-decides an archive ROW from its cached facts (no bytes read).

        Two transitions are NOT nothing, because they are facts about this HOST and
        a replay would serve a door it cannot run: a cached candidate whose
        streaming backend is gone, and a cached `no-backend` refusal whose backend
        arrived. The first is refused here by name (a fingerprint written by an
        older build carries no `stream_backend` key at all, so the belt is checked
        even when the braces did not move); both are marks in `_archive_changed`,
        because `stream_backend` is part of the archive's identity and therefore of
        its fingerprint (`_prepare_archives`). The installed-backend case is the one
        `peekable` cannot see - `py7zr` and `bsdtar` both LIST a `.7z`, only the
        second can extract one - which is why the fingerprint grew the key.

        The price is stated once, here and in `_prepare_archives`: every archive
        re-decides ONCE after this build is deployed, because its fingerprint gains
        a key. The alternative - a sixth row state for "the door is gone" - would
        change the queue's arithmetic and is out of scope for this slice.
        """
        vanished = set()
        for path, row in self._cache.items():
            if not row.get("decision_json"):
                continue
            try:
                kind = json.loads(row["decision_json"]).get("kind")
            except (TypeError, ValueError):
                kind = None
            if kind == "archive" and path not in self._archive_rows:
                vanished.add(path)
        if vanished:
            # An archive disappeared. Even when the parent directory is not a row
            # (so `measured` stays 0), the suppression groups must be recomputed:
            # the deleted head may have been the only reason its twin was refused.
            return False
        if self._archive_changed or self.stats.measured:
            # A measured directory means the tree moved (a new/removed twin,
            # duplicate head or project boundary), and this pass's own duplicate
            # groups are the authority. Reusing a cached refusal there is how a
            # deleted duplicate head left its twin refused forever.
            return False
        offered_dirs = frozenset(self._row_by_key)
        nested = {
            _unqualify(self.scope, path)
            for path in self._archive_rows
            if bundle_service.file_utils.is_bundle_member(_unqualify(self.scope, path), offered_dirs)
        }
        suppressed, _groups = self._duplicate_groups(nested)
        self._suppressed = set(suppressed)
        for storage_path in self._archive_rows:
            rel = _unqualify(self.scope, storage_path)
            if rel in nested:
                self._refusals[rel] = bundle_service.REFUSAL_NESTED_MEMBER
                continue
            row = self._cache.get(storage_path)
            if not row or not row.get("decision_json"):
                return False
            rel = _unqualify(self.scope, storage_path)
            try:
                decision = json.loads(row["decision_json"])
            except (TypeError, ValueError):
                return False
            candidate = candidate_from_decision(decision)
            if candidate is not None and not self._row_is_extractable(storage_path):
                # A candidate whose door this host can no longer run must not be
                # replayed: the row is an archive this library holds, and offering
                # it offers an Extract that cannot happen. Mark it changed (the
                # fingerprint already did, when this build wrote it) and let the
                # full re-decide below record `no-backend` instead.
                self._archive_changed.add(storage_path)
                return False
            if candidate is not None:
                # Mf-53i2: `key=rel` ONLY. The MEASURE path (`_finish_archives`)
                # stores `rel` walk-relative, so qualifying it here wrote the SAME
                # archive under two shapes depending on which path reached it: a
                # scoped curator-only bump then changed `/candidate/rel` - and only
                # that - in every archive's decision JSON, churning every
                # `decision_digest` and appending a spurious assessment row per
                # archive. An unscoped pass never showed it because
                # `_qualify("", rel) == rel`.
                candidate = replace(candidate, key=rel, rel=rel)
                # A curator/rule/vocab change re-decides the archive's options from
                # its cached facts; it still opens nothing.
                if curator_cache.freshness(
                    row,
                    fingerprint_value=row.get("fingerprint"),
                    max_entries=self.max_entries,
                    stamps=self.stamps,
                ).needs_decide:
                    facts = curator_cache.facts_from_json(decision.get("facts"))
                    if facts is not None:
                        options, _ = proposal_engine.propose_archive(facts)
                        self.stats.redecided += 1
                        decision = dict(decision)
                        decision["options"] = [curator_cache.option_to_json(item) for item in options]
                        if options:
                            decision["reading"] = options[0].shape
                        self._archive_decision(
                            session, rel=rel, stat=stat, reading=decision.get("reading") or "archive-leave",
                            candidate=candidate, facts=facts, options=options,
                        )
                self._rows.append(candidate)
                self._row_by_key[rel] = candidate
            elif decision.get("reading"):
                self._refusals[rel] = decision["reading"]
        return True

    def _finish_archives(self, session: Session, stat: curator_cache.TreeStat) -> None:
        if self._reuse_archives(session, stat):
            return
        offered_dirs = frozenset(self._row_by_key)
        # An archive of any declared suffix strictly below a row is a member,
        # never a second row.
        nested = {
            _unqualify(self.scope, path) for path in self._archive_rows
            if bundle_service.file_utils.is_bundle_member(_unqualify(self.scope, path), offered_dirs)
        }
        suppressed, groups = self._duplicate_groups(nested)
        self._suppressed = set(suppressed)
        for storage_path in sorted(self._archive_rows, key=lambda item: (item.casefold(), item)):
            self._checkpoint(session)
            rel = _unqualify(self.scope, storage_path)
            if bundle_service._strictly_inside_any(rel, self._excluded):
                continue
            if rel in nested:
                self._refusals[rel] = bundle_service.REFUSAL_NESTED_MEMBER
                self._archive_decision(session, rel=rel, stat=stat, reading=bundle_service.REFUSAL_NESTED_MEMBER)
                continue
            if storage_path in suppressed:
                self._refusals[rel] = bundle_service.REFUSAL_DUPLICATE
                self._archive_decision(session, rel=rel, stat=stat, reading=bundle_service.REFUSAL_DUPLICATE)
                continue
            twin = bundle_service._twin_directory(rel, stat.dirs)
            if twin is not None and twin in self._row_by_key:
                folder_rel = twin
                candidate = self._row_by_key[folder_rel]
                # The twin check opens the archive, so it runs in the pass and its
                # answer is cached; the report never re-opens it.
                verified = bundle_service.twin_verified(
                    Path(bundle_service.STORAGE) / storage_path, candidate.files
                )
                updated = bundle_service._attach_archive(candidate, rel, entry_root=None)
                self._row_by_key[folder_rel] = updated
                self._rows = [updated if item.key == folder_rel else item for item in self._rows]
                self._refusals[rel] = bundle_service.REFUSAL_TWIN_CONSUMED
                self._archive_decision(session, rel=rel, stat=stat, reading=bundle_service.REFUSAL_TWIN_CONSUMED)
                self._rewrite_candidate(session, stat, folder_rel, updated, verified)
                continue
            if twin is not None and not bundle_service._stem_pair_verified(
                Path(bundle_service.STORAGE) / storage_path, self._folded.get(twin, ())
            ):
                self._refusals[rel] = bundle_service.REFUSAL_TWIN_UNVERIFIED
                self._archive_decision(session, rel=rel, stat=stat, reading=bundle_service.REFUSAL_TWIN_UNVERIFIED)
                continue
            paired = bundle_service._entry_root_pair(
                Path(bundle_service.STORAGE) / self.scope if self.scope else Path(bundle_service.STORAGE),
                rel, stat.dirs, self._row_by_key,
            )
            if paired is not None:
                folder_rel, entry_root = paired
                candidate = self._row_by_key[folder_rel]
                updated = bundle_service._attach_archive(candidate, rel, entry_root=entry_root)
                verified = bundle_service.entry_root_verified(
                    Path(bundle_service.STORAGE) / storage_path, entry_root, candidate.files
                )
                self._row_by_key[folder_rel] = updated
                self._rows = [updated if item.key == folder_rel else item for item in self._rows]
                self._refusals[rel] = bundle_service.REFUSAL_TWIN_CONSUMED
                self._archive_decision(session, rel=rel, stat=stat, reading=bundle_service.REFUSAL_TWIN_CONSUMED)
                self._rewrite_candidate(session, stat, folder_rel, updated, verified)
                continue
            absolute = Path(bundle_service.STORAGE) / storage_path
            # The DOOR gate, before the opener probe: an archive row's only doors are
            # extract-based, so a format this host can only LIST (`py7zr`, no
            # `bsdtar`) gets `no-backend` rather than a candidate whose Extract can
            # never run. This is a fact about the HOST, and it is recorded as its own
            # word - never as `unreadable-archive`, which is a fact about the bytes.
            if not self._row_is_extractable(storage_path):
                rule = bundle_service.REFUSAL_NO_BACKEND
                self._refusals[rel] = rule
                self._archive_decision(session, rel=rel, stat=stat, reading=rule)
                continue
            # The unreadability gate goes through the SAME opener the census and
            # harvest use (`Mf-s1e4`). A `.7z`/`.rar` this host can read is a real
            # candidate now; only a container the backend REFUSES is `unreadable`.
            # `open_archive` warms the listing, so this is one open, not a probe and
            # then a parse of the same central directory.
            try:
                probe = proposal_engine.open_archive(str(absolute))
                probe.close()
            except proposal_engine.ArchiveReadError as error:
                # The reason is PRESERVED, not flattened: `no-backend` out of the
                # opener is still a fact about this host (a backend vanished between
                # the gate above and this open), and only anything else is
                # `unreadable-archive`. Collapsing both into `unreadable-archive`
                # told the operator their archive was broken when their host was.
                rule = (
                    bundle_service.REFUSAL_NO_BACKEND
                    if error.reason == "no-backend"
                    else bundle_service.REFUSAL_UNREADABLE_ARCHIVE
                )
                self._refusals[rel] = rule
                self._archive_decision(session, rel=rel, stat=stat, reading=rule)
                continue
            facts = proposal_engine.measure_archive(
                str(absolute), _qualify(self.scope, rel), library=self.library
            )
            options, _reasons = proposal_engine.propose_archive(facts)
            top = options[0] if options else None
            if top is None or top.shape not in bundle_service.ARCHIVE_CREATABLE_SHAPES:
                self._refusals[rel] = bundle_service.REFUSAL_ARCHIVE_LEAVE
                self._archive_decision(
                    session, rel=rel, stat=stat, reading=bundle_service.REFUSAL_ARCHIVE_LEAVE,
                    facts=facts, options=options,
                )
                continue
            candidate = bundle_service.BundleCandidate(
                key=rel, rel=rel, facts=facts, options=tuple(options), is_archive=True
            )
            self._rows.append(candidate)
            self._row_by_key[rel] = candidate
            self._archive_decision(
                session, rel=rel, stat=stat, reading=top.shape, candidate=candidate,
                facts=facts, options=options,
            )

    def _rewrite_candidate(self, session, stat, rel: str, candidate, verified: Optional[bool]) -> None:
        storage_path = _qualify(self.scope, rel)
        row = self._cache.get(storage_path)
        if not row or not row.get("decision_json"):
            return
        decision = json.loads(row["decision_json"])
        decision["candidate"] = _candidate_payload(candidate, twin_verified=verified)
        self._record_decision(
            session, storage_path=storage_path, rel=rel, fp=stat.fingerprints.get(rel, ""),
            stat=stat, decision=decision, seconds=0.0,
        )

    def _reconcile(self, session: Session, stat: curator_cache.TreeStat, *, complete: bool) -> None:
        """One reason per path the pass saw, settled from the final row set."""
        offered = {candidate.key for candidate in self._rows}
        offered_dirs = {candidate.key for candidate in self._rows if not candidate.is_archive}
        attached = {candidate.archive_path for candidate in self._rows if candidate.archive_path}
        all_archives = {
            _unqualify(self.scope, path)
            for path, payload in self._archive_rows.items()
            if payload["ext"] in proposal_engine.ARCHIVE_EXTS
        }
        ancestors: set = set()
        for key in offered:
            parent = bundle_service._parent(key)
            while parent:
                ancestors.add(parent)
                parent = bundle_service._parent(parent)
        for rel in all_archives:
            if rel in offered:
                self._refusals.pop(rel, None)
            elif rel in self._suppressed:
                self._refusals[rel] = bundle_service.REFUSAL_DUPLICATE
            elif rel in attached:
                self._refusals[rel] = bundle_service.REFUSAL_TWIN_CONSUMED
        for rel in sorted(stat.files, key=lambda item: (item.casefold(), item)):
            if not rel or rel in all_archives:
                continue
            if bundle_service._strictly_inside_any(rel, self._excluded):
                continue
            if rel in offered:
                self._refusals.pop(rel, None)
            elif bundle_service._strictly_inside_any(rel, offered_dirs):
                self._refusals[rel] = bundle_service.REFUSAL_MEMBER_OF_BUNDLE
            elif rel in ancestors:
                self._refusals[rel] = bundle_service.REFUSAL_CONTAINER
            elif rel in self._readings:
                self._refusals[rel] = self._readings[rel]
            elif complete:
                self._refusals.setdefault(rel, bundle_service.REFUSAL_TRUNCATED)
            else:
                # A budget stop leaves the rest of the tree UNVISITED, never
                # "truncated": the next pass must measure it, not serve a refusal.
                continue
        for rel, rule in self._refusals.items():
            storage_path = _qualify(self.scope, rel)
            row = self._cache.get(storage_path)
            if row and row.get("decision_json"):
                try:
                    existing = json.loads(row["decision_json"])
                except (TypeError, ValueError):
                    existing = {}
                if existing.get("reading") == rule:
                    # Same reading means the cached decision is already the right
                    # refusal; rewriting it would drop facts. A candidate that
                    # failed to deserialise is the one case where re-measuring is
                    # kinder than clobbering, so leave it for the next pass.
                    continue
            if storage_path in self._archive_rows:
                self._archive_decision(session, rel=rel, stat=stat, reading=rule)
            else:
                self._write_stub(
                    session, storage_path, rel, stat.fingerprints.get(rel, ""), stat,
                    facts=None, reading=rule,
                )

    # -- peeking -----------------------------------------------------------
    def _row_archive_files(self, candidate: bundle_service.BundleCandidate) -> List[str]:
        storage_key = candidate.key if not self.scope else _qualify(self.scope, candidate.key)
        if candidate.is_archive:
            # An archive ROW's own evidence is the archive itself; `read_dir` on a
            # file answers nothing, and a peek that skipped it would leave the
            # dominant row type in this library unpeeked.
            return [storage_key]
        folder = Path(bundle_service.STORAGE) / storage_key
        try:
            files, _dirs = proposal_engine.read_dir(str(folder))
        except OSError:
            return []
        return [f"{storage_key}/{entry.name}" if storage_key else entry.name
                for entry in files if entry.ext in proposal_engine.ARCHIVE_EXTS]

    def _archive_needs_peek(self, storage_path: str) -> bool:
        """Whether THIS archive's evidence is stale, judged by its own capability.

        A row-wide answer would re-peek 40 unchanged `.zip`s because one `.7z` became
        readable, so the gate is per archive: never peeked, moved (fingerprint or
        owning row), or a reader bump whose `reader_upgrade_exts` names this format.
        """
        row = self._archives.get(storage_path)
        if not row or not row.get("read_at"):
            return True
        if storage_path in self._archive_changed:
            return True
        if _unqualify(self.scope, str(row.get("row_path") or "")) in self._peek_required:
            return True
        recorded = int(row.get("doc_reader_version") or 0)
        current = self.stamps["doc_reader_version"]
        if recorded != current:
            ext = str(row.get("ext") or os.path.splitext(storage_path)[1].lower())
            return ext in proposal_engine.reader_upgrade_exts(recorded, current)
        # The CAP axis: a reader cap (the maker document page count) changes what a
        # peek can find without changing what a FORMAT is, so the version alone would
        # let a raised page cap do nothing. The stamp is the whole reader surface,
        # and it is empty for every pre-022 row - which re-peeks exactly once.
        return str(row.get("reader_stamp") or "") != self.reader_stamp

    def _peek(self, session: Session, stat: curator_cache.TreeStat) -> None:
        """Peek exactly the archives whose own evidence is stale, one row at a time.

        `pending` is per archive, and `only` narrows the harvest to it, so the bytes
        this pass does not need are not opened: a reader bump re-reads a row's `.7z`
        and leaves its 40 `.zip`s alone, while a moved directory re-reads them all.
        """
        for candidate in self._rows:
            self._checkpoint(session)
            archives = self._row_archive_files(candidate)
            if not archives:
                continue
            pending = [path for path in archives if self._archive_needs_peek(path)]
            if not pending:
                continue
            if (
                self.budget.spent_seconds(self._started)
                or self.budget.spent_archives(self.stats.archives_opened)
                or self.budget.spent_bytes(self.stats.bytes_read)
            ):
                self.stats.exhausted = True
                self.stats.skipped_budget += len(pending)
                continue
            storage_key = candidate.key if not self.scope else _qualify(self.scope, candidate.key)
            target = str(Path(bundle_service.STORAGE) / storage_key)
            only = frozenset(str(Path(bundle_service.STORAGE) / path) for path in pending)
            started = time.monotonic()
            harvest = proposal_engine.harvest_documents(
                target, self._harvest_cache, only=only, scratch=self.scratch,
                library=self.library, tunables=self.tunables,
            )
            elapsed = round(time.monotonic() - started, 4)
            self.stats.archives_opened += int(harvest.get("opened") or 0)
            self.stats.bytes_read += sum(
                int(doc.get("bytes") or 0) for doc in harvest.get("documents") or [] if doc.get("read")
            )
            self.stats.backend_missing += int(harvest.get("backend_missing") or 0)
            per_archive = harvest.get("per_archive") or {}
            for rel_archive in pending:
                name = os.path.basename(rel_archive)
                block = per_archive.get(name)
                if block is None:
                    continue
                ext = os.path.splitext(name)[1].lower()
                docs = [
                    doc for doc in harvest.get("documents") or []
                    if str(doc.get("archive") or "") == name and doc.get("read")
                ]
                payload = {
                    "row_path": storage_key,
                    "backend": block.get("backend"),
                    "docs_json": json.dumps(docs, sort_keys=True),
                    "skipped_json": json.dumps(block.get("skipped") or {}, sort_keys=True),
                    "counts_json": json.dumps(
                        {key: int(block.get(key) or 0) for key in ("members", "models", "docs", "images", "others")},
                        sort_keys=True,
                    ),
                    "peekable": 1 if proposal_engine.archive_peekable(ext) else 0,
                    "seconds": elapsed,
                }
                if block.get("stamped"):
                    payload["read_at"] = self.now
                    payload["doc_reader_version"] = self.stamps["doc_reader_version"]
                    # The reader SURFACE this evidence was read under, so a later cap
                    # move (the maker page count) is visible to `_archive_needs_peek`
                    # even though no version number moved.
                    payload["reader_stamp"] = self.reader_stamp
                # Not stamped means this host has no backend for the format: no
                # `read_at`, no version, so the next pass retries at ~zero cost.
                self.stats.repeeked += 1
                curator_cache.upsert_archive(session, path=rel_archive, **payload)
                # One bump per ROW WRITE, not per peeking row: a row with forty
                # stale archives is forty upserts, and the batch counter has to see
                # all of them or `BATCH_SIZE` stops bounding the transaction.
                self._pending += 1
                self._archives[rel_archive] = {
                    **self._archives.get(rel_archive, {}),
                    **self._archive_rows.get(rel_archive, {}),
                    **payload,
                    "path": rel_archive,
                }
            if self._pending >= BATCH_SIZE:
                self._checkpoint(session)
        self._checkpoint(session)

    def _backlog(self, stat: curator_cache.TreeStat) -> List[str]:
        decided = {candidate.key for candidate in self._rows}
        return [rel for rel in stat.files if rel not in decided][:500]

    def _coverage(self, *, exhausted: bool) -> dict:
        opened = 0
        not_yet = 0
        unpeekable = 0
        # Only archives a ROW owns count: its own level, or an archive that is a
        # row itself. An archive deeper inside a row's subtree is payload, not the
        # row's evidence, and `harvest_documents` deliberately never reads it.
        row_keys = {candidate.key if not self.scope else _qualify(self.scope, candidate.key)
                    for candidate in self._rows}
        considered = {
            path: payload for path, payload in self._archive_rows.items()
            if path in row_keys or os.path.dirname(path) in row_keys
        }
        for path, payload in considered.items():
            row = self._archives.get(path) or {}
            if not proposal_engine.archive_peekable(payload["ext"]):
                unpeekable += 1
            elif row.get("read_at"):
                opened += 1
            else:
                not_yet += 1
        total = len(considered)
        have = sum(1 for candidate in self._rows)
        sentence = (
            f"{opened} of {total} archive(s) peeked"
            + (f", {not_yet} not yet visited" if not_yet else "")
            + (f", {unpeekable} have no reader available" if unpeekable else "")
            + ("; a pass is still working through the backlog" if exhausted else "")
        )
        return {
            "archives_total": total,
            "opened": opened,
            "skipped_budget": self.stats.skipped_budget,
            "not_yet_visited": not_yet,
            "unpeekable": unpeekable,
            "paths_total": len(self._rows) + len(self._refusals),
            "paths_measured": have,
            "as_of": self.now,
            "in_flight": bool(exhausted),
            "message": sentence,
        }


def run_scope(
    scope: str = "",
    *,
    budget: Optional[Budget] = None,
    run_id: Optional[str] = None,
    max_entries: Optional[int] = None,
    now: Optional[str] = None,
) -> dict:
    """Run one pass over ``scope`` and return its cost report."""
    try:
        scope = library_scan.normalise_scope(scope or "")
    except library_scan.ScanScopeError as error:
        raise ValueError(str(error)) from error
    if now is None:
        from operations_service import now as operation_now

        now = operation_now()
    stats = _Pass(
        scope,
        budget=budget or Budget(),
        run_id=run_id,
        max_entries=max_entries if max_entries is not None else bundle_service.MAX_SCAN_ENTRIES,
        now=now,
    ).run()
    return stats.as_dict()
