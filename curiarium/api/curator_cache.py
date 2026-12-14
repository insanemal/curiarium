"""The Curator's measurement cache: freshness, fingerprints, decisions and history.

The engine (`proposal_engine`) answers WHAT one row is and what it recommends. That
answer is expensive: a folder measure walks its subtree and reads documents, and a
row's archives are opened for the evidence behind a maker, a licence or a system.
This module owns WHERE and WHEN that answer is kept, never WHAT it says.

Four tables (migration 20) hold the cache:

* ``curator_measure`` - one row per storage path the pass visited. A directory row
  carries the engine's decision (its facts, its option list and the reading that
  made it a row or made it descend); a path that was refused carries the refusal
  word instead. A stat-walk stub is a row with a fingerprint and no decision, which
  is how a never-measured scope renders as "not measured yet" rather than empty.
* ``curator_archive`` - one row per archive the pass peeked, split from the row's
  atomic harvest by the document's own ``archive``/``member`` fields.
* ``curator_assessment`` - append-only history, one row per DECISION THAT CHANGED.
* ``curator_pass_state`` - the resume point, the backlog and the coverage sentence
  for one scope. It lives here, not in a step result, because operation rows prune
  at 200 rows / 30 days and a first full pass may take several nights.

Freshness is answered from a row itself, never from a log, and every key is stored
beside the fingerprint:

    fingerprint changed        -> re-measure + re-peek
    CURATOR_VERSION changed    -> re-decide only
    DOC_READER_VERSION changed -> re-peek + re-decide
    RULE_SET_STAMP changed     -> re-decide only
    VOCAB_REVISION changed     -> re-decide only (archives re-peeked = 0)
    MAX_ENTRIES changed        -> re-measure only (peeks reused)
    nothing changed            -> stat only, serve the cached row

``vocab_revision()`` is the fifth key, and it is REAL as of Mf-im8f: it delegates to
``vocabulary_service``, which hashes this library's decision-affecting rows plus the
three decide-time tunables. A MAKER edit therefore re-decides every row from its
cached facts and opens nothing - a decision is a pure function over ``facts_json``
and costs zero file reads - while a SYSTEM edit re-reads local DOCUMENTS (a system
is named by document text, so the facts have to be re-derived) and still peeks zero
archives. Two revisions, two axes, one row: ``vocab_revision`` is the makers-and-
tunables half and ``system_vocab_revision`` is the systems half.

The accessor is memoised per process and invalidated by every vocabulary and
tunables writer (``invalidate_vocab_revision()``). The single-process assumption is
stated rather than hidden: a second worker process picks the change up on its next
pass, because the value it caches is read from the same database table the writer
just committed.
"""

from __future__ import annotations

import hashlib
import json
import os
from enum import Enum
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Sequence, Tuple

from sqlalchemy import text
from sqlmodel import Session

import proposal_engine

# The two freshness keys Mf-im8f made real. Both are integers (the cache columns are
# INTEGER), derived from a sha256 of the decision-affecting rows, so a row written
# under one vocabulary can never read as fresh under another.
_VOCAB_CACHE: dict = {"makers": None, "systems": None}

# The FOURTH invalidation key of a stored impact answer (Mf-hzk7): a digest of the
# facts the engine decided from, i.e. every `curator_measure` row with a decision.
# Memoised for the same reason as the revisions - the review queue asks once per read
# and the impact refresh asks once per invocation - and cleared by every writer of the
# table, because a fingerprint naming facts that have since been re-measured would
# read a stale answer as fresh.
_FACTS_CACHE: dict = {"fingerprint": None}


def invalidate_vocab_revision() -> None:
    """Forget the memoised revisions. Every vocabulary and tunables writer calls this.

    The memo exists because a pass asks the same question once per row and hashing a
    table per row on a 100k-row library is the kind of cost this cache exists to
    remove. The invalidation is explicit rather than time-based: a writer that forgot
    it would leave the process deciding under a vocabulary it has already replaced,
    which is why `tests/test_curator_cache.py` asserts the writer invalidates.
    """
    _VOCAB_CACHE["makers"] = None
    _VOCAB_CACHE["systems"] = None


def invalidate_facts_fingerprint() -> None:
    """Forget the memoised facts fingerprint. Every `curator_measure` writer calls this.

    Three statements write that table - `upsert_measure`'s INSERT, its UPDATE and
    `prune_vanished`'s DELETE (plus the journal append that always travels with an
    upsert, `append_assessment`) - and each one clears here, in the same call that
    issues the write, so a caller cannot commit a measure and keep serving the
    fingerprint of the table as it was. Mutation: forget one and the review queue
    reports "computed, current" for an answer measured from facts that no longer
    exist; `tests/test_curator_cache.py` asserts every writer clears it.
    """
    _FACTS_CACHE["fingerprint"] = None


def facts_fingerprint(session: Optional[Session] = None) -> str:
    """The sha256 that says WHICH facts a stored impact answer was measured from.

    One query, one pass: the sorted ``(path, decision_digest)`` pairs of every
    `curator_measure` row that carries a decision (``decision_json NOT NULL``), which
    is exactly the set the impact pass reads - `_levels_from_cache` is built from the
    same rows, so adding, re-measuring or removing one is the event this key names.
    A NULL or empty ``decision_digest`` falls back to hashing the row's
    ``decision_json`` text, because a row whose digest was never stored still holds a
    decision the engine will read; skipping it would leave a real fact change
    invisible. Deliberately NOT part of the digest: ``measured_at``, ``seconds`` and
    ``source`` - when a fact was measured changes no decision.

    Memoised per process like `vocab_revision()`, and for the same stated reason: a
    second worker process picks a writer's change up on its next read, because the
    value it caches came from the table the writer committed.
    """
    cached = _FACTS_CACHE["fingerprint"]
    if cached is not None:
        return str(cached)
    if session is None:
        from db import engine

        with Session(engine) as own:
            value = _facts_fingerprint(own)
    else:
        value = _facts_fingerprint(session)
    _FACTS_CACHE["fingerprint"] = value
    return value


def _facts_fingerprint(session: Session) -> str:
    rows = session.execute(
        text(
            "SELECT path, decision_digest, decision_json FROM curator_measure "
            "WHERE decision_json IS NOT NULL"
        )
    ).fetchall()
    pairs = []
    for path, digest, decision_json in rows:
        # The fallback is a SECOND hash rather than the JSON text itself: the text of
        # one decision can be megabytes, and folding it into the payload verbatim
        # would make this key as large as the table it summarises.
        pairs.append([
            str(path),
            str(digest) if digest else hashlib.sha256(
                str(decision_json).encode("utf-8")
            ).hexdigest(),
        ])
    pairs.sort()
    canonical = json.dumps(pairs, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _revision_of(session: Optional[Session], which: str) -> int:
    key = "makers" if which == "makers" else "systems"
    if _VOCAB_CACHE[key] is not None:
        return int(_VOCAB_CACHE[key])
    # Imported HERE, not at module scope: `vocabulary_service` imports this module (it
    # owns the table helpers), so a top-level import would be a cycle.
    import vocabulary_service

    reader = (
        vocabulary_service.maker_revision_number
        if key == "makers" else vocabulary_service.system_revision_number
    )
    if session is not None:
        value = reader(session)
    else:
        from db import engine

        with Session(engine) as own:
            value = reader(own)
    _VOCAB_CACHE[key] = int(value)
    return int(value)


def vocab_revision(session: Optional[Session] = None) -> int:
    """The MAKER-and-tunables revision the cached decisions were written against.

    With a `session` the caller's transaction is read; without one this opens its
    own, which is what `curator_pass`'s constructor does before the pass has a
    session of its own.
    """
    return _revision_of(session, "makers")


def system_vocab_revision(session: Optional[Session] = None) -> int:
    """The SYSTEM revision: a system edit re-reads documents, never an archive."""
    return _revision_of(session, "systems")


# A directory larger than this is fingerprinted by its own entries plus each child's
# DIGEST, never by re-listing a child the walk already visited. The number is a
# recursion guard, not a correctness knob: a cycle through a symlink is impossible
# because symlinked directories are not followed.
FINGERPRINT_MAX_ENTRIES = 500_000


class Freshness(str, Enum):
    """Why one cached row may or may not be served, from the row itself."""

    FRESH = "fresh"
    STALE_FINGERPRINT = "stale-fingerprint"
    STALE_READER = "stale-reader"
    STALE_OPTIONS = "stale-options"
    STALE_CURATOR = "stale-curator"
    STALE_RULES = "stale-rules"
    STALE_VOCAB = "stale-vocab"
    STALE_SYSTEM_VOCAB = "stale-system-vocab"
    NEVER_MEASURED = "never-measured"

    @property
    def needs_measure(self) -> bool:
        """Whether the row's facts must be re-derived from disk."""
        return self in {
            Freshness.NEVER_MEASURED,
            Freshness.STALE_FINGERPRINT,
            Freshness.STALE_READER,
            Freshness.STALE_OPTIONS,
            # A SYSTEM edit changes which document text is a system name, so the
            # facts must be re-derived - but a document read is not an archive peek,
            # which is why this is here and NOT in `needs_peek`.
            Freshness.STALE_SYSTEM_VOCAB,
        }

    @property
    def needs_peek(self) -> bool:
        """Whether the row's archives must be peeked again."""
        return self in {
            Freshness.NEVER_MEASURED,
            Freshness.STALE_FINGERPRINT,
            Freshness.STALE_READER,
        }

    @property
    def needs_decide(self) -> bool:
        """Whether the engine's decision must be re-derived from the facts."""
        return not self.needs_measure and self not in {Freshness.FRESH, Freshness.NEVER_MEASURED}


def _stamps() -> dict:
    return {
        "curator_version": int(proposal_engine.CURATOR_VERSION),
        "doc_reader_version": int(proposal_engine.DOC_READER_VERSION),
        "rule_set_stamp": str(proposal_engine.RULE_SET_STAMP),
        "vocab_revision": int(vocab_revision()),
        "system_vocab_revision": int(system_vocab_revision()),
    }


def options_json(max_entries: Optional[int]) -> str:
    """The walk options a cache row was produced with; a mismatch is re-measure-only."""
    return json.dumps({"max_entries": max_entries}, sort_keys=True, separators=(",", ":"))


def max_entries_of(row: Optional[dict]) -> Optional[int]:
    if not row:
        return None
    try:
        return json.loads(row.get("options_json") or "{}").get("max_entries")
    except (TypeError, ValueError):
        return None


# --- fingerprints -------------------------------------------------------------
#
# A directory's mtime does not move when a file inside a nested subdirectory
# changes, so freshness is a BOTTOM-UP digest: each directory folds its own entries
# and each child directory's digest into one value. A deep file therefore moves its
# own directory, then its parent, ... and ONLY those ancestors. A new `.git` moves
# its parent because the entry list changed (the directory itself is not descended
# into - its contents cannot affect a decision).
#
# The digest includes: name, kind (dir/file/symlink/other), file size and mtime_ns,
# and a symlink's readlink TARGET. It deliberately EXCLUDES xattrs, ownership and
# permission bits: the Curator decides from names, sizes and document content, and a
# chmod must not schedule a re-read of 3 TB.
#
# mtime_ns is used everywhere (never float st_mtime). The residual is the
# filesystem's own timestamp granularity: two writes inside one coarse timestamp
# tick, with no size change, are indistinguishable. That is the same residual the
# archive fingerprint accepts, and it is stated rather than discovered later.

_APP_OWNED = frozenset(getattr(proposal_engine, "APP_OWNED", ()))


def _entry_record(entry: os.DirEntry) -> Optional[dict]:
    try:
        if entry.is_symlink():
            return {
                "name": entry.name,
                "kind": "symlink",
                "target": os.readlink(entry.path),
            }
        if entry.is_dir(follow_symlinks=False):
            return {"name": entry.name, "kind": "dir", "mtime_ns": entry.stat(follow_symlinks=False).st_mtime_ns}
        if entry.is_file(follow_symlinks=False):
            stat = entry.stat(follow_symlinks=False)
            return {
                "name": entry.name,
                "kind": "file",
                "size": int(stat.st_size),
                "mtime_ns": int(stat.st_mtime_ns),
            }
        return {"name": entry.name, "kind": "other"}
    except OSError:
        return None


def _digest(records: Sequence[dict]) -> str:
    canonical = json.dumps(list(records), sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


class TreeStat:
    """One stat-only walk of a subtree: per-directory listings and fingerprints."""

    def __init__(self, root: Path, rel_root: str = ""):
        self.root = Path(root)
        self.rel_root = rel_root
        self.files: Dict[str, List[Tuple[str, int]]] = {}
        self.dirs: Dict[str, set] = {rel_root: set()}
        self.fingerprints: Dict[str, str] = {}
        self.entries: Dict[str, int] = {}
        self.mtime_ns: Dict[str, int] = {}
        self._visit(self.rel_root, self.root)

    def _visit(self, rel: str, absolute: Path) -> str:
        try:
            with os.scandir(absolute) as it:
                raw = list(it)
        except OSError:
            self.files[rel] = []
            self.dirs.setdefault(rel, set())
            self.fingerprints[rel] = _digest([{"name": rel, "kind": "unreadable"}])
            self.entries[rel] = 0
            self.mtime_ns[rel] = 0
            return self.fingerprints[rel]

        records: List[dict] = []
        files: List[Tuple[str, int]] = []
        children: set = set()
        for entry in raw:
            record = _entry_record(entry)
            if record is None:
                continue
            records.append(record)
            if record["kind"] == "dir":
                children.add(entry.name)
            elif record["kind"] == "file":
                files.append((entry.name, int(record["size"])))
        self.files[rel] = files
        self.dirs[rel] = children

        for name in sorted(children):
            if name.startswith(".") or name in _APP_OWNED:
                # Listed (so adding a `.git` moves its parent) but never descended:
                # its contents cannot change a decision, and a repository can be
                # arbitrarily large.
                continue
            child_rel = f"{rel}/{name}" if rel else name
            child_digest = self._visit(child_rel, absolute / name)
            for record in records:
                if record["name"] == name:
                    record["digest"] = child_digest
                    break

        records.sort(key=lambda item: item["name"])
        try:
            directory_mtime = os.stat(absolute, follow_symlinks=False).st_mtime_ns
        except OSError:
            directory_mtime = 0
        payload = {"mtime_ns": int(directory_mtime), "entries": records}
        self.fingerprints[rel] = _digest([payload])
        self.entries[rel] = sum(1 for entry in raw)
        self.mtime_ns[rel] = int(directory_mtime)
        return self.fingerprints[rel]

    def fingerprint(self, rel: str) -> str:
        return self.fingerprints.get(rel, "")

    def rel_paths(self) -> List[str]:
        return list(self.fingerprints)


def fingerprint(path: Path) -> str:
    """The bottom-up digest of one directory subtree (own entries + child digests)."""
    return TreeStat(Path(path)).fingerprints.get("", "")


# --- row shapes ---------------------------------------------------------------


def freshness(
    row: Optional[dict],
    *,
    fingerprint_value: Optional[str],
    max_entries: Optional[int],
    stamps: Optional[dict] = None,
) -> Freshness:
    """Why this row is not fresh, most specific first. Answerable from the row."""
    if not row or not row.get("decision_json"):
        return Freshness.NEVER_MEASURED
    current = stamps or _stamps()
    if fingerprint_value is not None and row.get("fingerprint") != fingerprint_value:
        return Freshness.STALE_FINGERPRINT
    if int(row.get("doc_reader_version") or 0) != current["doc_reader_version"]:
        return Freshness.STALE_READER
    if max_entries_of(row) != max_entries:
        return Freshness.STALE_OPTIONS
    if int(row.get("curator_version") or 0) != current["curator_version"]:
        return Freshness.STALE_CURATOR
    if str(row.get("rule_set_stamp") or "") != current["rule_set_stamp"]:
        return Freshness.STALE_RULES
    if int(row.get("vocab_revision") or 0) != current["vocab_revision"]:
        return Freshness.STALE_VOCAB
    if int(row.get("system_vocab_revision") or 0) != current["system_vocab_revision"]:
        return Freshness.STALE_SYSTEM_VOCAB
    return Freshness.FRESH


def decision_digest(decision: dict) -> str:
    """The canonical digest of one decision: sorted keys, no whitespace."""
    canonical = json.dumps(decision, sort_keys=True, separators=(",", ":"), ensure_ascii=True, default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


# --- facts and options, to and from JSON --------------------------------------
#
# The engine's `Facts`/`ArchiveFacts` are plain attribute bags, so the cache can
# round-trip them without touching the engine module. The round-trip contract is
# DECISION equality, not byte equality: `Facts -> facts_json -> Facts` must re-decide
# to the same canonical decision. `_images`/`_previews` are List[Tuple[str, int]] in
# memory and JSON restores lists, which is why equality is asserted on the decision.

_FACTS_ATTRS = (
    "name", "path", "rel", "models", "images", "docs", "others", "archives", "bytes",
    "entries", "truncated", "model_dirs", "meta", "dir_product_docs", "children",
    "child_models", "child_meta", "metadata", "provenance", "groups", "twin", "cover",
    "documents", "systems", "systems_unresolved", "_images", "_previews",
    "_entry_system_claims",
)
_ARCHIVE_ATTRS = (
    "name", "path", "rel", "models", "images", "docs", "others", "top", "top_meta",
    "nested", "systems", "systems_unresolved",
)


def facts_to_json(facts: Any) -> dict:
    """One engine fact bag in a JSON-safe envelope, typed so a restore is exact."""
    is_archive = not hasattr(facts, "children") and hasattr(facts, "top")
    attrs = _ARCHIVE_ATTRS if is_archive else _FACTS_ATTRS
    payload = {"type": "archive" if is_archive else "facts"}
    for name in attrs:
        value = getattr(facts, name, None)
        if isinstance(value, tuple):
            value = list(value)
        payload[name] = value
    if is_archive:
        payload["entries"] = [list(item) for item in getattr(facts, "entries", [])]
    else:
        # A decision is a PURE function over the facts, but `twin_archives()` used
        # to re-list the root. Store its answer at measure time so a re-decide-only
        # pass reads no directory at all.
        try:
            payload["_twin_archives"] = list(facts.twin_archives())
        except Exception:
            payload["_twin_archives"] = []
    return payload


class CachedFacts:
    """The engine's `Facts` read back from JSON, with the same derived answers.

    It is NOT a second decision: every method here is a pure derivation over the
    stored facts, copied in behaviour from `proposal_engine.Facts` so a re-decide
    can call `propose()` without a filesystem. The one computed-by-measure value is
    `twin_archives()`, stored as `_twin_archives` because it used to re-list the root.
    """

    def __init__(self, **values: Any):
        for name in _FACTS_ATTRS:
            setattr(self, name, values.get(name))
        self.truncated = bool(values.get("truncated"))
        self._twin_archives = list(values.get("_twin_archives") or [])
        self.archive_cache = None

    @property
    def payload(self) -> int:
        return int(self.models or 0) + int(self.images or 0) + int(self.docs or 0) + int(self.archives or 0)

    @property
    def depth(self) -> int:
        if not self.model_dirs:
            return 0
        return max(0 if d == "." else d.count(os.sep) + 1 for d in self.model_dirs)

    @property
    def root_meta(self) -> List[str]:
        return (self.meta or {}).get(".", [])

    def meta_dirs(self) -> int:
        return sum(1 for files in (self.meta or {}).values() if files)

    def twin_archives(self) -> List[str]:
        return list(self._twin_archives)

    def top_children_with_models(self) -> List[Tuple[str, int]]:
        return sorted(
            ((("(root files)" if k == "." else k), v) for k, v in (self.child_models or {}).items() if v),
            key=lambda kv: (-kv[1], kv[0].casefold()),
        )

    def part_like_children(self) -> List[str]:
        return [name for name, _ in self.top_children_with_models() if proposal_engine.PART_NAME.match(name)]

    def children_with_own_meta(self) -> List[str]:
        return [
            name
            for name, _ in self.top_children_with_models()
            if any(
                os.path.splitext(f)[1].lower() in {".json", ".pdf", ".html", ".htm"}
                or proposal_engine.PRODUCT_DOC.search(os.path.splitext(f)[0])
                for f in (self.child_meta or {}).get(name, [])
            )
        ]

    def children_with_vendor_id(self) -> List[str]:
        return [
            name
            for name, _ in self.top_children_with_models()
            if proposal_engine.vendor_id(name)
        ]

    def dominance(self) -> float:
        tops = self.top_children_with_models()
        models = int(self.models or 0)
        if not tops or not models:
            return 1.0
        return tops[0][1] / models


class CachedArchiveFacts:
    """`ArchiveFacts` read back from JSON; the same three derived answers."""

    def __init__(self, **values: Any):
        for name in _ARCHIVE_ATTRS:
            setattr(self, name, values.get(name))
        self.entries = [tuple(item) for item in values.get("entries") or []]
        self.nested = list(self.nested or [])

    @property
    def stem(self) -> str:
        return os.path.splitext(self.name or "")[0]

    def common_root(self) -> Optional[str]:
        tops = {rel.split("/", 1)[0] for rel, _ in self.entries}
        if len(tops) == 1:
            only = next(iter(tops))
            if all("/" in rel for rel, _ in self.entries):
                return only
        return None

    def top_with_models(self) -> List[Tuple[str, int]]:
        return sorted(
            ((k, v) for k, v in (self.top or {}).items() if v),
            key=lambda kv: (-kv[1], kv[0].casefold()),
        )


def facts_from_json(payload: Optional[dict]) -> Any:
    """The engine's fact bag from JSON, ready for `propose()` with no disk access."""
    if not payload:
        return None
    kind = payload.get("type")
    values = {}
    for name in (_ARCHIVE_ATTRS if kind == "archive" else _FACTS_ATTRS):
        value = payload.get(name)
        if name in {"_images", "_previews"} and isinstance(value, list):
            value = [tuple(item) for item in value]
        values[name] = value
    if kind == "archive":
        values["entries"] = payload.get("entries") or []
        values.setdefault("nested", [])
        return CachedArchiveFacts(**values)
    values["_twin_archives"] = payload.get("_twin_archives") or []
    values.setdefault("truncated", False)
    return CachedFacts(**values)


def option_to_json(option: Any) -> dict:
    return {
        "shape": option.shape,
        "label": option.label,
        "detail": option.detail,
        "consequence": option.consequence,
        "score": option.score,
        "confidence": option.confidence,
        "note": option.note,
    }


def option_from_json(payload: dict) -> Any:
    return proposal_engine.Option(
        payload["shape"],
        payload.get("label", ""),
        payload.get("detail", ""),
        payload.get("consequence", ""),
        int(payload.get("score", 0)),
        confidence=payload.get("confidence", "low"),
        note=payload.get("note"),
    )


# --- the tables ---------------------------------------------------------------


def _row_dict(row: Any) -> Optional[dict]:
    if row is None:
        return None
    mapping = dict(row._mapping) if hasattr(row, "_mapping") else dict(row)
    return {key: mapping[key] for key in mapping}


def get_measure(session: Session, path: str) -> Optional[dict]:
    row = session.execute(
        text("SELECT * FROM curator_measure WHERE path = :path"), {"path": path}
    ).first()
    return _row_dict(row)


def upsert_measure(session: Session, *, path: str, **fields: Any) -> None:
    """Insert or update one cache row; absent fields keep their current value.

    Clears the facts fingerprint on BOTH branches: this is the writer that adds,
    re-measures and re-decides a row, and each of those changes what the impact pass
    will read. Mutation: clear only on the INSERT branch and a re-measured row keeps
    an impact answer measured from its predecessor's facts.
    """
    invalidate_facts_fingerprint()
    current = get_measure(session, path)
    values = dict(fields)
    if current is None:
        columns = ["path", *values]
        placeholders = ", ".join(f":{column}" for column in columns)
        session.execute(
            text(f"INSERT INTO curator_measure ({', '.join(columns)}) VALUES ({placeholders})"),
            {"path": path, **values},
        )
        return
    if not values:
        return
    assignments = ", ".join(f"{column} = :{column}" for column in values)
    session.execute(
        text(f"UPDATE curator_measure SET {assignments} WHERE path = :path"),
        {"path": path, **values},
    )


def iter_measures(session: Session, scope: str = "") -> Iterator[dict]:
    """Every cache row at or below ``scope``, in path order."""
    if scope:
        rows = session.execute(
            text(
                "SELECT * FROM curator_measure "
                "WHERE path = :scope OR path LIKE :prefix ORDER BY path"
            ),
            {"scope": scope, "prefix": f"{scope}/%"},
        )
    else:
        rows = session.execute(text("SELECT * FROM curator_measure ORDER BY path"))
    for row in rows:
        yield _row_dict(row)


def scope_bounds(scope: str) -> Tuple[str, str]:
    return scope, f"{scope}/%"


def upsert_archive(session: Session, *, path: str, **fields: Any) -> None:
    current = session.execute(
        text("SELECT path FROM curator_archive WHERE path = :path"), {"path": path}
    ).first()
    if current is None:
        columns = ["path", *fields]
        placeholders = ", ".join(f":{column}" for column in columns)
        session.execute(
            text(f"INSERT INTO curator_archive ({', '.join(columns)}) VALUES ({placeholders})"),
            {"path": path, **fields},
        )
        return
    if not fields:
        return
    assignments = ", ".join(f"{column} = :{column}" for column in fields)
    session.execute(
        text(f"UPDATE curator_archive SET {assignments} WHERE path = :path"),
        {"path": path, **fields},
    )


def get_archive(session: Session, path: str) -> Optional[dict]:
    row = session.execute(
        text("SELECT * FROM curator_archive WHERE path = :path"), {"path": path}
    ).first()
    return _row_dict(row)


def iter_archives(session: Session, scope: str = "") -> Iterator[dict]:
    if scope:
        rows = session.execute(
            text(
                "SELECT * FROM curator_archive "
                "WHERE path = :scope OR path LIKE :prefix ORDER BY path"
            ),
            {"scope": scope, "prefix": f"{scope}/%"},
        )
    else:
        rows = session.execute(text("SELECT * FROM curator_archive ORDER BY path"))
    for row in rows:
        yield _row_dict(row)


def append_assessment(
    session: Session,
    *,
    path: str,
    stamps: dict,
    fingerprint_value: str,
    decision: dict,
    digest: str,
    decided_at: str,
    run_id: Optional[str],
) -> None:
    """Append one history row; the caller has already proven the digest changed.

    It writes `curator_assessment`, not `curator_measure`, and it is still listed as
    a facts writer because `curator_pass` writes it BESIDE the measure in one
    transaction: the guarantee is "one commit, one fingerprint", and a caller that
    journals a decision on its own must not keep serving a fingerprint computed
    before the batch. Clearing a memo costs one attribute write.
    """
    invalidate_facts_fingerprint()
    session.execute(
        text(
            "INSERT INTO curator_assessment "
            "(path, curator_version, doc_reader_version, rule_set_stamp, vocab_revision, "
            " fingerprint, decision_json, decision_digest, decided_at, run_id) "
            "VALUES (:path, :curator_version, :doc_reader_version, :rule_set_stamp, "
            ":vocab_revision, :fingerprint, :decision_json, :decision_digest, :decided_at, :run_id)"
        ),
        {
            "path": path,
            "curator_version": int(stamps["curator_version"]),
            "doc_reader_version": int(stamps["doc_reader_version"]),
            "rule_set_stamp": stamps["rule_set_stamp"],
            "vocab_revision": int(stamps["vocab_revision"]),
            "fingerprint": fingerprint_value,
            "decision_json": json.dumps(decision, sort_keys=True, separators=(",", ":")),
            "decision_digest": digest,
            "decided_at": decided_at,
            "run_id": run_id or "",
        },
    )


def get_pass_state(session: Session, scope: str) -> Optional[dict]:
    row = session.execute(
        text("SELECT * FROM curator_pass_state WHERE scope = :scope"), {"scope": scope}
    ).first()
    return _row_dict(row)


def set_pass_state(
    session: Session,
    scope: str,
    *,
    resume_token: Optional[str],
    backlog: Sequence[str],
    coverage: dict,
    updated_at: str,
) -> None:
    session.execute(
        text(
            "INSERT INTO curator_pass_state (scope, resume_token, backlog_json, coverage_json, updated_at) "
            "VALUES (:scope, :resume_token, :backlog_json, :coverage_json, :updated_at) "
            "ON CONFLICT(scope) DO UPDATE SET resume_token = excluded.resume_token, "
            "backlog_json = excluded.backlog_json, coverage_json = excluded.coverage_json, "
            "updated_at = excluded.updated_at"
        ),
        {
            "scope": scope,
            "resume_token": resume_token,
            "backlog_json": json.dumps(list(backlog), sort_keys=True),
            "coverage_json": json.dumps(coverage, sort_keys=True),
            "updated_at": updated_at,
        },
    )


def measured_scopes(session: Session) -> List[str]:
    rows = session.execute(text("SELECT scope FROM curator_pass_state ORDER BY length(scope) DESC")).fetchall()
    return [str(row[0]) for row in rows]


def covering_scope(session: Session, scope: str) -> Optional[str]:
    """The longest measured scope that contains ``scope`` (or is it)."""
    best = None
    for candidate in measured_scopes(session):
        if candidate == "" or scope == candidate or scope.startswith(candidate + "/"):
            if best is None or len(candidate) > len(best):
                best = candidate
    return best


# --- retention ----------------------------------------------------------------

ASSESSMENT_KEEP_NEWEST = 20
ASSESSMENT_MAX_AGE_DAYS = 30


def prune_assessments(session: Session, now: Optional[str] = None) -> int:
    """Per-path newest-20 OR 30 days, whichever keeps MORE. Returns rows removed."""
    paths = [str(row[0]) for row in session.execute(text("SELECT DISTINCT path FROM curator_assessment"))]
    removed = 0
    for path in paths:
        rows = session.execute(
            text(
                "SELECT id, decided_at FROM curator_assessment WHERE path = :path "
                "ORDER BY decided_at DESC, id DESC"
            ),
            {"path": path},
        ).fetchall()
        cutoff = None
        if now:
            from datetime import datetime, timedelta

            try:
                anchor = datetime.fromisoformat(now)
                cutoff = (anchor - timedelta(days=ASSESSMENT_MAX_AGE_DAYS)).isoformat()
            except ValueError:
                cutoff = None
        keep_ids = [int(row[0]) for row in rows[:ASSESSMENT_KEEP_NEWEST]]
        if cutoff is not None:
            for row in rows:
                if str(row[1]) >= cutoff:
                    keep_ids.append(int(row[0]))
        keep = set(keep_ids)
        for row in rows:
            if int(row[0]) not in keep:
                session.execute(text("DELETE FROM curator_assessment WHERE id = :id"), {"id": int(row[0])})
                removed += 1
    return removed


def prune_vanished(session: Session, root: Path) -> int:
    """Drop cache/archive rows whose path no longer exists, in the same pass.

    SURVEY first, delete second: `exists()` is filesystem I/O, so every path is
    checked before the first DELETE opens a write transaction. `removed` is what it
    always was - the number of rows dropped, measures and archives together.
    """
    vanished_measures = [
        str(row["path"])
        for row in list(iter_measures(session))
        if not (Path(root) / row["path"]).exists()
    ]
    vanished_archives = [
        str(row["path"])
        for row in list(iter_archives(session))
        if not (Path(root) / row["path"]).exists()
    ]
    invalidate_facts_fingerprint()
    for path in vanished_measures:
        session.execute(text("DELETE FROM curator_measure WHERE path = :path"), {"path": path})
    for path in vanished_archives:
        session.execute(text("DELETE FROM curator_archive WHERE path = :path"), {"path": path})
    return len(vanished_measures) + len(vanished_archives)
