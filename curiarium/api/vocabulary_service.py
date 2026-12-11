"""This library's makers and systems as ROWS: load, revision, suggest, decide, undo.

The engine (`proposal_engine`) knows how to LOOK; it never knows what THIS library
holds. Which makers and which catalogue systems a library has is data its operator
confirms, and this module is where that data lives:

* `load()` builds the `proposal_engine.LibraryVocabulary` the engine takes as an
  argument - CONFIRMED rows only, so a suggestion can never invent a folder;
* `revision()` is the cache's fifth freshness key: a sha256 over every
  decision-affecting row plus the three decide-time tunables, so a vocabulary edit is
  a re-DECIDE (`STALE_VOCAB`) that opens no archive and re-reads no document;
* `suggest()` proposes names the tree demonstrates and the operator has not decided,
  with the evidence and the witness count beside each one;
* `confirm`/`rename`/`merge`/`split`/`reject`/`add` are the six decisions, each one
  session, its rows, and an `audit.stage(...)` event carrying a `batch` id and the
  `before`/`after` state so `undo()` can replay it.

Two invariants that the tests pin, and that a change here must not break:

1. a REJECTED name is never proposed again - it is filtered at the SOURCE
   (`proposal_engine.maker_vocabulary` drops it), so it cannot appear in `suggest()`,
   in a placement candidate, or in an impact list;
2. a SUGGESTED name is never in `load().makers`, so nothing the operator has not
   agreed to can move a file.

A fresh database has zero makers and zero systems. Nothing here seeds one: the
operator's own names are ordinary rows, added by them.
"""

from __future__ import annotations

import hashlib
import json
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

from sqlalchemy import text
from sqlmodel import Session, select

import audit
import curator_cache
import maker_signposts
import models
import proposal_engine
import settings_service

KINDS: Tuple[str, ...] = ("maker", "system")
STATUSES: Tuple[str, ...] = ("suggested", "confirmed", "rejected")

_MODEL = {"maker": models.VocabularyMaker, "system": models.VocabularySystem}


class VocabularyError(ValueError):
    """A decision that cannot be applied; `field` names what the caller got wrong."""

    def __init__(self, message: str, field: str = ""):
        self.field = field
        super().__init__(message)


# --- reading -----------------------------------------------------------------


def _model(kind: str):
    if kind not in _MODEL:
        raise VocabularyError(f"kind must be one of {', '.join(KINDS)}", "kind")
    return _MODEL[kind]


def _aliases(row) -> List[str]:
    try:
        parsed = json.loads(row.aliases_json or "[]")
    except (TypeError, ValueError):
        return []
    return [entry for entry in parsed if isinstance(entry, str) and entry.strip()]


def _evidence(row) -> List[dict]:
    try:
        parsed = json.loads(row.evidence_json or "[]")
    except (TypeError, ValueError):
        return []
    if not isinstance(parsed, list):
        return []
    return [entry for entry in parsed if isinstance(entry, dict)]


def fold(name: str) -> str:
    """The engine's ONE normaliser, so a key here and a key there cannot disagree."""
    return proposal_engine.fold_name(name)


def load(session: Session, *, with_suggestions: bool = False) -> proposal_engine.LibraryVocabulary:
    """The engine's vocabulary argument: CONFIRMED rows, plus aliases and rejections.

    `with_suggestions` exists for the PREVIEW path only. It returns a vocabulary in
    which `suggested` rows are also present, so `placement_service` can show the
    operator what confirming one WOULD do. Nothing else may pass it: a preview that
    reached the pass would move files on a suggestion, which is the one thing this
    whole design exists to prevent. The route marks the answer `hypothetical`.
    """
    accepted_statuses = ("confirmed", "suggested") if with_suggestions else ("confirmed",)
    makers: Dict[str, str] = {}
    systems: Dict[str, str] = {}
    aliases: Dict[str, str] = {}
    system_makers: Dict[str, str] = {}
    rejected = set()
    maker_keys: Dict[int, str] = {}

    for kind, target in (("maker", makers), ("system", systems)):
        rows = session.exec(
            select(_MODEL[kind]).order_by(_MODEL[kind].id)  # type: ignore[attr-defined]
        ).all()
        for row in rows:
            key = fold(row.canonical_name)
            if not key:
                continue
            if kind == "maker":
                maker_keys[int(row.id or 0)] = key
            if row.status == "rejected":
                rejected.add(key)
                for alias in _aliases(row):
                    rejected.add(fold(alias))
                continue
            if row.status in accepted_statuses:
                target[key] = row.canonical_name
            for alias in _aliases(row):
                folded_alias = fold(alias)
                if folded_alias:
                    aliases[folded_alias] = key
        if kind == "system":
            for row in rows:
                if row.status != "confirmed" or not row.maker_id:
                    continue
                maker_key = maker_keys.get(int(row.maker_id))
                if maker_key:
                    system_makers[fold(row.canonical_name)] = maker_key

    return proposal_engine.LibraryVocabulary(
        makers=makers,
        aliases=aliases,
        rejected=frozenset(rejected),
        systems=systems,
        system_makers=system_makers,
    )


# The app-side callers that have no session in hand (`bundle_service._measure_row`
# is called per row) read the vocabulary through this short-lived memo instead of
# opening a session per row. Five seconds is a UI-latency number, not a correctness
# knob: every writer clears it, and the worst case for a writer that forgot is that a
# measure already in flight decides under the previous vocabulary - never that a
# DECISION is served under one. Stated, not hidden.
_CURRENT: dict = {"until": 0.0, "library": proposal_engine.EMPTY_VOCABULARY,
                  "tunables": proposal_engine.DEFAULT_TUNABLES}
CURRENT_TTL_SECONDS = 5.0


def invalidate_current() -> None:
    """Forget the app-side memo; called by every writer beside the revision clear."""
    _CURRENT["until"] = 0.0


def current() -> tuple:
    """`(LibraryVocabulary, PlacementTunables)` for a caller with no session.

    This is the ONLY place app code should take the engine's arguments from when it
    has no session of its own: it keeps one memo for the whole process instead of a
    query per row, and it rebuilds the pair when the TTL expires.
    """
    now = time.monotonic()
    if _CURRENT["until"] > now:
        return _CURRENT["library"], _CURRENT["tunables"]
    from db import engine

    with Session(engine) as session:
        library = load(session)
    tunables_value = tunables()
    _CURRENT.update(until=now + CURRENT_TTL_SECONDS, library=library,
                    tunables=tunables_value)
    return library, tunables_value


def effective_signposts() -> maker_signposts.Signposts:
    """The built-in lexicon plus THIS operator's words, as the engine's argument.

    Read on every list rather than memoised with `current()`: a word list is two small
    settings rows, and the annotation is recomputed per row anyway (it is a pure
    function of the name), so caching it would buy nothing and add a fifth thing to
    invalidate. It is deliberately NOT part of `revision()`: a signpost edit re-ranks
    and re-annotates, it never re-DECIDES a row, and putting it in the revision would
    make a cosmetic change throw away every cached decision.
    """
    values = settings_service.get_curator_signposts()
    return maker_signposts.Signposts(
        extra_positive=values["words"], extra_negative=values["anti_words"]
    )


def tunables(session: Optional[Session] = None) -> proposal_engine.PlacementTunables:
    """The operator's four numbers as the engine's argument; reads settings only."""
    values = settings_service.get_curator_tunables()
    return proposal_engine.PlacementTunables(
        min_siblings=int(values["placement_min_siblings"]),
        creator_corroboration=int(values["placement_creator_corroboration"]),
        dominance_threshold=float(values["proposal_dominance_threshold"]),
        maker_pdf_pages=int(values["placement_maker_pdf_pages"]),
    )


def _digest(payload: object) -> str:
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _row_payload(kind: str, row) -> list:
    """One decision-affecting row, in a stable shape.

    `decided_at`/`decided_by` are deliberately NOT here: when an operator confirmed a
    name changes no decision, so including the timestamp would re-decide every cached
    row on every restart. `evidence_json` is not here either - it is the audit trail a
    human reads, never an input to `placement()`.
    """
    return [
        kind,
        int(row.id or 0),
        row.canonical_name,
        sorted(_aliases(row)),
        row.status,
        int(row.witness_rows or 0),
        int(row.maker_id) if kind == "system" and row.maker_id else None,
    ]


def _revision_payload(session: Session, kinds: Sequence[str], with_tunables: bool) -> dict:
    rows = []
    for kind in kinds:
        for row in session.exec(select(_MODEL[kind]).order_by(_MODEL[kind].id)).all():  # type: ignore[attr-defined]
            rows.append(_row_payload(kind, row))
    payload: dict = {"rows": rows}
    if with_tunables:
        values = settings_service.get_curator_tunables()
        payload["tunables"] = {
            # The three DECIDE-time numbers only. The page cap is evidence-time and
            # rides the peek axis, so putting it here would re-decide every row for a
            # change that only the reader cares about.
            "min_siblings": values["placement_min_siblings"],
            "creator_corroboration": values["placement_creator_corroboration"],
            "dominance_threshold": values["proposal_dominance_threshold"],
        }
    return payload


def revision(session: Session) -> str:
    """The sha256 over every decision-affecting row, plus the decide-time tunables."""
    return _digest(_revision_payload(session, KINDS, with_tunables=True))


def _number(digest: str) -> int:
    """A revision the cache can store: 60 bits of the digest, never negative."""
    return int(digest[:15], 16)


def maker_revision_number(session: Session) -> int:
    """The MAKER-and-tunables half: what a `vocab_revision` bump compares."""
    return _number(_digest(_revision_payload(session, ("maker",), with_tunables=True)))


def system_revision_number(session: Session) -> int:
    """The SYSTEM half: a change here re-reads documents and peeks no archive."""
    return _number(_digest(_revision_payload(session, ("system",), with_tunables=True)))


# --- the wire rows -----------------------------------------------------------


def row_out(
    kind: str,
    row,
    impact: Optional[dict] = None,
    *,
    makers_by_id: Optional[Dict[int, str]] = None,
    signposts: Optional[maker_signposts.Signposts] = None,
) -> dict:
    """One review row, as the UI reads it.

    A system's `maker` is the maker's DISPLAY NAME, resolved from `maker_id` against
    the maker rows. The association is an operator decision, so it has to be readable
    back: a write-only field would let them record "this line belongs to that maker"
    and never see it again. `makers_by_id` is passed in by `list_rows` (one query per
    list) and omitted by the decision path, which re-reads nothing.

    The `signpost` annotation is computed ON READ from the canonical name and the
    EFFECTIVE lexicon, so there is no column, no migration and no walk; a word list
    change is visible on the next GET without touching a row.
    """
    hints = effective_signposts() if signposts is None else signposts
    maker_name: Optional[str] = None
    if kind == "system" and row.maker_id and makers_by_id:
        maker_name = makers_by_id.get(int(row.maker_id))
    payload = {
        "id": int(row.id or 0),
        "kind": kind,
        "name": row.name,
        "canonical_name": row.canonical_name,
        "aliases": _aliases(row),
        "status": row.status,
        "evidence": _evidence(row),
        "witness_rows": int(row.witness_rows or 0),
        "maker": maker_name,
        "decided_by": row.decided_by,
        "decided_at": row.decided_at,
        "impact": impact or {"kind": kind, "name": row.canonical_name,
                             "rows": 0, "moves": 0, "bytes": 0},
        "signpost": proposal_engine.signpost_annotation(
            fold(row.canonical_name).split(), hints
        ),
    }
    if kind == "system" and row.maker_id:
        payload["maker_id"] = int(row.maker_id)
    return payload


def list_rows(session: Session, *, status: Optional[str] = None) -> dict:
    """Every row, grouped by kind, with the counts the queue's tabs show."""
    makers = session.exec(select(models.VocabularyMaker).order_by(models.VocabularyMaker.id)).all()
    systems = session.exec(select(models.VocabularySystem).order_by(models.VocabularySystem.id)).all()
    counts = {state: sum(1 for row in (*makers, *systems) if row.status == state)
              for state in STATUSES}
    makers_by_id = {int(row.id or 0): row.canonical_name for row in makers}
    # Resolved ONCE for the list: the annotation is per row, the lexicon is not.
    hints = effective_signposts()
    return {
        "revision": revision(session),
        "counts": counts,
        "makers": [row_out("maker", row, signposts=hints) for row in makers
                   if status is None or row.status == status],
        "systems": [row_out("system", row, makers_by_id=makers_by_id, signposts=hints)
                    for row in systems if status is None or row.status == status],
    }


def get_row(session: Session, kind: str, row_id: int):
    row = session.get(_model(kind), row_id)
    if row is None:
        raise VocabularyError(f"no {kind} with id {row_id}", "id")
    return row


# --- suggestion --------------------------------------------------------------


def _storage_root(scope: str = "") -> Path:
    """The library root a suggestion run walks.

    `db.STORAGE` is read at CALL time, not imported once: the storage root is a module
    global every door resolves against, and a suggestion that walked the process's
    import-time root would read the wrong tree in a test and in a moved deployment.
    """
    import db

    root = Path(db.STORAGE)
    return root / scope.strip("/") if scope.strip("/") else root


# The walk's own name for the library root, and the empty string a row written
# before that was true can carry. Neither is a place an operator has.
_ROOT_PLACES = ("", ".")
# A name seen in a dozen folders is still one name: the evidence says where it
# came from without turning one row into a wall.
_MAX_EVIDENCE_PLACES = 3


def _witness_places(record: dict) -> List[str]:
    """Where in the tree this name was witnessed, in the operator's words.

    `maker_vocabulary`'s `where` holds level PATHS from the walk, and the walk calls
    the library root `"."` (a row written before that was true can carry `""`).
    Neither is a place an operator has, so the root is named once as `the library
    root` and the folders follow it. The evidence exists to answer "where did this
    come from": a name seen at the root and in `import` came from both, and saying
    only one of them is a half-truth. Only `where[0]` is worse than that - it is how
    an empty `where` reached the review screen as "a folder name: " with nothing
    after it. Mutation: keep the first path and a root witness is blank again.

    The folder names are capped because one row is a row, not a listing; the root
    label is prepended once, outside that cap, since it replaces no folder.
    """
    paths = [path for path in (record.get("where") or []) if isinstance(path, str)]
    places: List[str] = []
    for path in paths:
        if path in _ROOT_PLACES or path in places:
            continue
        places.append(path)
        if len(places) == _MAX_EVIDENCE_PLACES:
            break
    if any(path in _ROOT_PLACES for path in paths):
        places.insert(0, "the library root")
    return places


def _upsert_suggestion(session: Session, kind: str, name: str, *, evidence: List[dict],
                       witness_rows: int) -> bool:
    """Create or refresh one `suggested` row; a decided row is never touched.

    Returns True when a NEW suggestion was added. A row the operator confirmed or
    rejected keeps its decision: re-suggesting a confirmed name would reset it to
    "unreviewed" on every pass, and re-suggesting a rejected one is exactly what the
    ticket forbids.
    """
    key = fold(name)
    if not key:
        return False
    existing = session.exec(
        select(_MODEL[kind]).where(_MODEL[kind].canonical_name == name)  # type: ignore[attr-defined]
    ).first()
    if existing is None:
        # The unique index is NOCASE, so a second casing of the same name is the same
        # row; look it up by fold before inserting.
        for row in session.exec(select(_MODEL[kind])).all():  # type: ignore[attr-defined]
            if fold(row.canonical_name) == key:
                existing = row
                break
    if existing is not None:
        if existing.status != "suggested":
            return False
        merged = _evidence(existing)
        for entry in evidence:
            if entry not in merged:
                merged.append(entry)
        existing.evidence_json = json.dumps(merged, sort_keys=True)
        existing.witness_rows = max(int(existing.witness_rows or 0), witness_rows)
        session.add(existing)
        return False
    session.add(_MODEL[kind](
        name=name,
        canonical_name=name,
        aliases_json="[]",
        status="suggested",
        evidence_json=json.dumps(evidence, sort_keys=True),
        witness_rows=witness_rows,
    ))
    return True


def suggest(
    session: Session,
    ctx: Optional[audit.AuditContext] = None,
    *,
    scope: str = "",
    actor: str = "system",
) -> dict:
    """Propose what THIS tree demonstrates and nobody has decided yet.

    Makers come from the bounded NAME walk (`proposal_engine.scan_levels`): no
    document is read and no archive is opened, so suggesting is cheap enough to run
    on every pass. A run that already failed promotion is a candidate with its
    evidence and witness count - that IS the suggestion - and a name the operator
    rejected is filtered inside `maker_vocabulary()`, so it cannot reappear here.

    Systems come from the rows that already record one: a project carrying a system
    this library has not confirmed is real evidence ("a project already says this"),
    and it is the only place a system name can come from without guessing at
    capitalised words. Everything else is the operator's own `add`.

    `suggest()` is UPSERT-ONLY: a name the collapsed list stops proposing keeps its
    existing `suggested` row until the operator rejects it, so an upgrade never
    silently shrinks the queue - and that is why this door is safe to run on every
    pass.
    """
    library = load(session)
    walk = proposal_engine.scan_levels(str(_storage_root(scope)))
    vocabulary = proposal_engine.maker_vocabulary(
        walk, library=library, tunables=tunables(session), signposts=effective_signposts()
    )
    added = 0
    # `suggestions`, not `candidates`: the collapsed, signpost-ranked list. `candidates`
    # still reports every honest run, but proposing all of them is the noise this
    # ticket exists to remove, and a name whose every run is generic vocabulary is a
    # CATEGORY (`Studio Miniatures`) and is not proposed at all.
    for key, record in vocabulary.get("suggestions", {}).items():
        if key in library.rejected:
            continue
        detail = record.get("evidence") or (
            f"{record.get('count', 0)} distinct drop(s) share this name"
        )
        evidence = [
            {"kind": "folder", "where": place, "detail": detail}
            for place in _witness_places(record)
        ]
        if _upsert_suggestion(
            session, "maker", record.get("canonical") or key,
            evidence=evidence, witness_rows=int(record.get("count") or 0),
        ):
            added += 1

    confirmed_systems = set(library.systems)
    rows = session.execute(
        text("SELECT name, systems_json FROM project ORDER BY name COLLATE NOCASE")
    ).fetchall()
    for name, systems_json in rows:
        try:
            recorded = json.loads(systems_json or "[]")
        except (TypeError, ValueError):
            continue
        for entry in recorded if isinstance(recorded, list) else []:
            if not isinstance(entry, str) or fold(entry) in confirmed_systems:
                continue
            if fold(entry) in library.aliases:
                continue
            evidence = {
                "kind": "name",
                "where": name,
                "detail": f"the project '{name}' already records this system",
            }
            if _upsert_suggestion(session, "system", entry.strip(),
                                  evidence=[evidence], witness_rows=1):
                added += 1

    # A suggestion run is a mutation of the review queue (it can add rows), and the
    # audit sweep requires every mutating route to write one of its actions. The
    # event names how many candidates it added, so "where did this row come from" is
    # answerable from the log.
    audit.stage(
        session,
        ctx,
        audit.Event(
            audit.VOCABULARY_DECISION,
            f"suggest:{scope or '.'}",
            {"batch": "", "action": "suggest", "kind": "maker", "actor": actor,
             "scope": scope, "suggested": added},
        ),
    )
    session.commit()
    invalidate_current()
    curator_cache.invalidate_vocab_revision()
    return {"suggested": added, "revision": revision(session)}


# --- decisions ---------------------------------------------------------------

_DECISIONS = ("confirm", "rename", "merge", "split", "reject", "add")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _snapshot(kind: str, row) -> dict:
    """One row's full state, for the audit `before`/`after` and for undo to replay."""
    return {
        "kind": kind,
        "id": int(row.id or 0),
        "name": row.name,
        "canonical_name": row.canonical_name,
        "aliases": _aliases(row),
        "status": row.status,
        "evidence": _evidence(row),
        "witness_rows": int(row.witness_rows or 0),
        "decided_by": row.decided_by,
        "decided_at": row.decided_at,
        "maker_id": int(row.maker_id) if kind == "system" and row.maker_id else None,
    }


def _apply_snapshot(session: Session, snapshot: dict) -> None:
    """Write one snapshot back onto its row, creating it when it was deleted."""
    kind = snapshot["kind"]
    row = session.get(_model(kind), snapshot["id"])
    if row is None:
        row = _model(kind)(id=snapshot["id"])
    row.name = snapshot["name"]
    row.canonical_name = snapshot["canonical_name"]
    row.aliases_json = json.dumps(snapshot.get("aliases") or [], sort_keys=True)
    row.status = snapshot["status"]
    row.evidence_json = json.dumps(snapshot.get("evidence") or [], sort_keys=True)
    row.witness_rows = int(snapshot.get("witness_rows") or 0)
    row.decided_by = snapshot.get("decided_by")
    row.decided_at = snapshot.get("decided_at")
    if kind == "system":
        row.maker_id = snapshot.get("maker_id")
    session.add(row)


def _canonical_taken(session: Session, kind: str, canonical: str, *, ignore: Iterable[int]) -> bool:
    skip = set(ignore)
    for row in session.exec(select(_MODEL[kind])).all():  # type: ignore[attr-defined]
        if int(row.id or 0) in skip:
            continue
        if fold(row.canonical_name) == fold(canonical):
            return True
    return False


def apply_decision(
    session: Session,
    ctx: Optional[audit.AuditContext],
    decision: dict,
    *,
    actor: str,
) -> dict:
    """Apply one decision, in the caller's transaction, as an audited batch.

    Returns `{"batch", "changed"}`. The caller stages nothing else: every row this
    touches is emitted as one `vocabulary.decision` event carrying the batch id and
    the row's `before`/`after`, which is both the audit trail and the undo journal.
    """
    action = str(decision.get("action") or "")
    if action not in _DECISIONS:
        raise VocabularyError(f"action must be one of {', '.join(_DECISIONS)}", "action")
    kind = str(decision.get("kind") or "maker")
    model = _model(kind)
    batch = uuid.uuid4().hex
    before: List[dict] = []
    changed: List[object] = []
    stamp = _now()

    def take(kind_name: str, row) -> None:
        before.append({"action": "update", "before": _snapshot(kind_name, row)})

    if action in ("confirm", "reject"):
        ids = [int(value) for value in decision.get("ids") or []]
        if not ids:
            raise VocabularyError("ids must name at least one row", "ids")
        for row_id in ids:
            row = get_row(session, kind, row_id)
            take(kind, row)
            row.status = "confirmed" if action == "confirm" else "rejected"
            row.decided_by = actor
            row.decided_at = stamp
            session.add(row)
            changed.append(row)

    elif action == "rename":
        row = get_row(session, kind, int(decision.get("id") or 0))
        canonical = str(decision.get("canonical_name") or "").strip()
        if not canonical:
            raise VocabularyError("canonical_name is required", "canonical_name")
        if _canonical_taken(session, kind, canonical, ignore=[int(row.id or 0)]):
            raise VocabularyError(f"'{canonical}' is already a {kind} in this library",
                                  "canonical_name")
        take(kind, row)
        aliases = _aliases(row)
        if row.canonical_name != canonical:
            aliases.append(row.canonical_name)
        row.aliases_json = json.dumps(sorted(set(aliases)), sort_keys=True)
        row.canonical_name = canonical
        row.name = canonical if not row.name else row.name
        # A rename on an undecided name IS a decision: the operator typed a spelling,
        # which is the definition of confirming it.
        row.status = "confirmed"
        row.decided_by = actor
        row.decided_at = stamp
        session.add(row)
        changed.append(row)

    elif action == "merge":
        ids = [int(value) for value in decision.get("ids") or []]
        if len(ids) < 2:
            raise VocabularyError("merge needs at least two rows", "ids")
        canonical = str(decision.get("canonical_name") or "").strip()
        rows = [get_row(session, kind, row_id) for row_id in ids]
        target = next((row for row in rows if row.status == "confirmed"), rows[0])
        if not canonical:
            canonical = target.canonical_name
        aliases: List[str] = []
        for row in rows:
            take(kind, row)
            aliases.extend(_aliases(row))
            if row.canonical_name != canonical:
                aliases.append(row.canonical_name)
        target.aliases_json = json.dumps(sorted(set(aliases)), sort_keys=True)
        target.canonical_name = canonical
        target.status = "confirmed"
        target.decided_by = actor
        target.decided_at = stamp
        session.add(target)
        changed.append(target)
        for row in rows:
            if row is target:
                continue
            before.append({"action": "delete", "before": _snapshot(kind, row)})
            session.delete(row)

    elif action == "split":
        row = get_row(session, kind, int(decision.get("id") or 0))
        names = [str(name).strip() for name in decision.get("names") or [] if str(name).strip()]
        if len(names) < 2:
            raise VocabularyError("split needs at least two names", "names")
        take(kind, row)
        row.name = names[0]
        row.canonical_name = names[0]
        remaining = [alias for alias in _aliases(row) if alias not in names]
        row.aliases_json = json.dumps(sorted(set(remaining)), sort_keys=True)
        row.status = "confirmed"
        row.decided_by = actor
        row.decided_at = stamp
        session.add(row)
        changed.append(row)
        for name in names[1:]:
            created = model(name=name, canonical_name=name, aliases_json="[]",
                            status="confirmed", evidence_json="[]",
                            witness_rows=0, decided_by=actor, decided_at=stamp)
            session.add(created)
            session.flush()
            before.append({"action": "create", "before": None,
                           "after": _snapshot(kind, created)})
            changed.append(created)

    else:  # add
        canonical = str(decision.get("canonical_name") or "").strip()
        if not canonical:
            raise VocabularyError("canonical_name is required", "canonical_name")
        if _canonical_taken(session, kind, canonical, ignore=[]):
            raise VocabularyError(f"'{canonical}' is already a {kind} in this library",
                                  "canonical_name")
        aliases = [str(alias).strip() for alias in decision.get("aliases") or []
                   if str(alias).strip()]
        evidence = {
            "kind": "operator",
            "where": actor,
            "detail": "you typed this name; the engine never proposed it",
        }
        created = model(
            name=canonical, canonical_name=canonical,
            aliases_json=json.dumps(sorted(set(aliases)), sort_keys=True),
            status="confirmed", evidence_json=json.dumps([evidence], sort_keys=True),
            witness_rows=0, decided_by=actor, decided_at=stamp,
        )
        if kind == "system" and decision.get("maker"):
            maker_key = fold(str(decision["maker"]))
            for maker in session.exec(select(models.VocabularyMaker)).all():
                if fold(maker.canonical_name) == maker_key:
                    created.maker_id = int(maker.id or 0)
                    break
        session.add(created)
        session.flush()
        before.append({"action": "create", "before": None,
                       "after": _snapshot(kind, created)})
        changed.append(created)

    audit.stage(
        session,
        ctx,
        audit.Event(
            audit.VOCABULARY_DECISION,
            f"{kind}:{batch}",
            {
                "batch": batch,
                "action": action,
                "kind": kind,
                "actor": actor,
                "rows": before,
                "after": [_snapshot(kind, row) for row in changed
                          if getattr(row, "id", None) is not None],
            },
        ),
    )
    session.commit()
    invalidate_current()
    curator_cache.invalidate_vocab_revision()
    # A system's `maker` is resolved here too: the decision response is what the UI
    # re-renders the row from, so an association the operator just recorded has to be
    # visible in the answer that recorded it.
    makers_by_id = None
    if kind == "system":
        makers_by_id = {
            int(maker.id or 0): maker.canonical_name
            for maker in session.exec(select(models.VocabularyMaker)).all()
        }
    return {
        "batch": batch,
        "changed": [
            row_out(kind, row, makers_by_id=makers_by_id)
            for row in changed if getattr(row, "id", None) is not None
        ],
    }


def undo(session: Session, ctx: Optional[audit.AuditContext], batch: str, *,
         actor: str) -> dict:
    """Replay one batch's `before` state; report every row that could NOT be restored.

    The journal is the audit log, so the undo window is the audit log's retention
    window (200 rows / 30 days, pruned by the settings screen's own rule) - stated in
    the route's docstring and in the CHANGELOG rather than discovered. A row is
    skipped, never guessed at: a name that another decision has since taken, or a
    batch whose events have been pruned, is reported with the reason.
    """
    events = session.execute(
        text(
            "SELECT detail_json FROM audit_events WHERE action = :action "
            "AND json_extract(detail_json, '$.batch') = :batch ORDER BY created_at DESC, id DESC"
        ),
        {"action": audit.VOCABULARY_DECISION, "batch": batch},
    ).fetchall()
    if not events:
        raise VocabularyError(
            f"no vocabulary decision with batch '{batch}': it may be older than the "
            "audit log's retention window", "batch"
        )
    restored = 0
    skipped: List[dict] = []
    for (detail_json,) in events:
        try:
            detail = json.loads(detail_json or "{}")
        except (TypeError, ValueError):
            continue
        kind = detail.get("kind") or "maker"
        for entry in reversed(detail.get("rows") or []):
            if entry.get("action") == "create":
                # A row this batch CREATED is undone by removing it again. There is
                # no `before` state to replay, so the created snapshot is what names
                # the row - and a row that has since been edited by another decision
                # is left alone and reported.
                created = entry.get("after") or {}
                row = session.get(_model(kind), created.get("id")) if created else None
                if row is None:
                    continue
                if row.status == created.get("status") and _aliases(row) == list(
                    created.get("aliases") or []
                ):
                    session.delete(row)
                    restored += 1
                else:
                    skipped.append({
                        "id": int(created.get("id") or 0),
                        "reason": "the row this batch created has been decided again since",
                    })
                continue
            snapshot = entry.get("before")
            if snapshot is None:
                continue
            snapshot = dict(snapshot, kind=kind)
            try:
                if _canonical_taken(session, kind, snapshot["canonical_name"],
                                    ignore=[snapshot["id"]]):
                    skipped.append({
                        "id": snapshot["id"],
                        "reason": (
                            f"'{snapshot['canonical_name']}' now belongs to another {kind}, "
                            "so the old row cannot be restored"
                        ),
                    })
                    continue
                _apply_snapshot(session, snapshot)
                restored += 1
            except Exception as error:  # defensive: report, never half-restore silently
                skipped.append({"id": snapshot["id"], "reason": str(error)})
    audit.stage(
        session,
        ctx,
        audit.Event(
            audit.VOCABULARY_UNDO,
            f"batch:{batch}",
            {"batch": batch, "actor": actor, "restored": restored, "skipped": skipped},
        ),
    )
    session.commit()
    invalidate_current()
    curator_cache.invalidate_vocab_revision()
    return {"restored": restored, "skipped": skipped}
