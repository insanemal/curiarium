"""What confirming a vocabulary name WOULD change: rows, moves and bytes per candidate.

The review queue's third question ("what does this change?") must be answerable
without paying for a pass. This module answers it from what the Curator ALREADY has:
the cached engine facts in `curator_measure` and the causal graph between them. No
document is read, no archive is opened, no directory is re-walked - a preview is a
pure function over cached facts, which is why it is safe to ask per keystroke.

Two rules that keep the preview honest:

* it decides every cached row TWICE - once with the vocabulary the operator has now,
  once with the candidate included - and reports the DIFF. A candidate that changes
  nothing reports zeros rather than a guess;
* `with_suggestions=True` is preview-only. The row is never persisted, never handed
  to a pass, and the wire marks the answer `hypothetical`. A suggestion that reached
  the pass would move a file the operator has not agreed to.

An archive-only row is deliberately out of scope here: its facts describe a
container's members, not a directory placement, and the preview must not invent a
walk of the library to compensate.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from typing import Dict, List, Optional, Sequence, Tuple

from sqlmodel import Session

import bundle_service
import curator_cache
import proposal_engine
import vocabulary_service

# What a cached row with no usable facts actually is. Four states, and only the
# last is a fault: a row inside its own bundle's tree is not a placement
# candidate at all, a row the pass never measured (or cut off at a budget) is
# waiting for a pass, and a stored payload this module cannot read - or an archive
# this host has no tool to open - is broken. `operations_service` owns every
# sentence; these names are the discriminator it branches on.
STATE_DECIDED = "decided"
STATE_NOT_CANDIDATE = "not-candidate"
STATE_NEVER_MEASURED = "never-measured"
STATE_UNREADABLE = "unreadable"

# The engine's readings for a row that is deliberately not a placement
# candidate: a member of a bundle's tree, a nested duplicate, a container rule
# row, the app's own drop zone, and the archive shapes whose zips are their own
# rows. `truncated` is NOT here (the pass stopped before measuring) and neither
# are the TWO readings that are real faults: `unreadable-archive` (a backend
# exists and the bytes will not open) and `no-backend` (an archive this library
# holds that no installed tool can extract).
NOT_CANDIDATE_READINGS = frozenset(
    {
        bundle_service.REFUSAL_MEMBER_OF_BUNDLE,
        bundle_service.REFUSAL_NESTED_MEMBER,
        bundle_service.REFUSAL_CONTAINER,
        bundle_service.REFUSAL_DUPLICATE,
        bundle_service.REFUSAL_TWIN_CONSUMED,
        bundle_service.REFUSAL_TWIN_UNVERIFIED,
        bundle_service.REFUSAL_LEAVE,
        bundle_service.REFUSAL_ARCHIVE_ONLY,
        bundle_service.REFUSAL_ARCHIVE_LEAVE,
        bundle_service.REFUSAL_IMPORT_AREA,
    }
)


def _fold(name: str) -> str:
    return proposal_engine.fold_name(name)


def cached_rows(session: Session, scope: str = "") -> List[dict]:
    """The cached rows under `scope` that carry a decision (raw columns)."""
    return [row for row in curator_cache.iter_measures(session, scope) if row.get("decision_json")]


def _decision(row: dict) -> Optional[dict]:
    """One cached decision, parsed; a malformed row is simply not part of an answer."""
    try:
        parsed = json.loads(row.get("decision_json") or "{}")
    except (TypeError, ValueError):
        return None
    return parsed if isinstance(parsed, dict) else None


def _levels_from_cache(rows: Sequence[Tuple[str, object]]) -> List[dict]:
    """A `scan_levels()`-shaped listing rebuilt from the cache, for `_sibling_run`.

    `placement()` reads the walk for ONE thing: how many entries beside a row share
    the row's token run. That is reconstructible from the cached rows themselves -
    every measured path is an entry of its parent's level - plus each row's own
    `children`, which is the listing the measure already took. Nothing is re-walked:
    a directory the cache has never seen simply cannot corroborate anything, which is
    the honest answer for a preview.
    """
    levels: Dict[str, Dict[str, dict]] = {".": {}}
    for rel, facts in rows:
        parent = proposal_engine._parent_of(rel) or "."
        name = os.path.basename(rel)
        levels.setdefault(parent, {})[name] = {
            "name": name, "kind": "dir", "ext": "",
        }
        levels.setdefault(rel, {})
        for child in getattr(facts, "children", None) or []:
            levels[rel].setdefault(child, {"name": child, "kind": "dir", "ext": ""})
    return [
        {"path": path, "entries": sorted(entries.values(), key=lambda item: item["name"].casefold())}
        for path, entries in sorted(levels.items())
    ]


def _decide_all(
    rows: Sequence[Tuple[str, object]],
    levels: Sequence[dict],
    library: proposal_engine.LibraryVocabulary,
    tunables: proposal_engine.PlacementTunables,
) -> Dict[str, dict]:
    """Decide every cached row under one vocabulary; the baseline or a preview."""
    walk = proposal_engine.maker_vocabulary(levels, library=library, tunables=tunables)
    variants = proposal_engine.placement_variants(levels, library=library)
    decisions: Dict[str, dict] = {}
    for rel, facts in rows:
        try:
            decisions[rel] = proposal_engine.placement(
                facts,
                levels=levels,
                current=rel,
                walk_vocabulary=walk,
                variants=variants,
                library=library,
                tunables=tunables,
            )
        except Exception:
            # One malformed cached fact must not blank the whole preview; the row is
            # simply not part of the impact answer.
            continue
    return decisions


def _diff(before: Dict[str, dict], after: Dict[str, dict]) -> Dict[str, int]:
    moves = 0
    rows = 0
    size = 0
    for rel, base in before.items():
        preview = after.get(rel)
        if preview is None:
            continue
        if preview.get("proposed") != base.get("proposed") or preview.get("rule") != base.get("rule"):
            rows += 1
        if preview.get("proposed") != base.get("proposed"):
            moves += int(preview.get("moves") or 0)
        if int(preview.get("moves") or 0):
            size += int(preview.get("bytes") or 0)
    return {"rows": rows, "moves": moves, "bytes": size}


def _prepared(session: Session, scope: str, with_suggestions: bool):
    """The cached rows, one reconstructed listing, the vocabulary and the tunables."""
    library = vocabulary_service.load(session, with_suggestions=with_suggestions)
    tunables = vocabulary_service.tunables(session)
    rows: List[Tuple[str, object]] = []
    for row in cached_rows(session, scope):
        decision = _decision(row)
        if decision is None:
            continue
        facts = curator_cache.facts_from_json(decision.get("facts"))
        if facts is None or not hasattr(facts, "children"):
            continue
        rows.append((_fold_path(row["path"], scope), facts))
    return rows, _levels_from_cache(rows), library, tunables


def _with_name(
    library: proposal_engine.LibraryVocabulary, kind: str, name: str
) -> proposal_engine.LibraryVocabulary:
    """The vocabulary plus ONE name, which is the preview this module exists for."""
    key = _fold(name)
    if kind == "maker":
        return proposal_engine.LibraryVocabulary(
            makers={**library.makers, key: name},
            aliases=library.aliases,
            rejected=library.rejected,
            systems=library.systems,
            system_makers=library.system_makers,
        )
    return proposal_engine.LibraryVocabulary(
        makers=library.makers,
        aliases=library.aliases,
        rejected=library.rejected,
        systems={**library.systems, key: name},
        system_makers=library.system_makers,
    )


def impact(
    session: Session,
    *,
    scope: str = "",
    kind: str = "maker",
    names: Sequence[str] = (),
    with_suggestions: bool = False,
) -> List[dict]:
    """What confirming each of `names` would change, computed from cached facts.

    `with_suggestions=True` decides the preview with the vocabulary that INCLUDES the
    suggested rows, which is what the "would change the most" sort is measured
    against. The answer is hypothetical and the caller must say so on the wire.
    """
    rows, levels, library, tunables = _prepared(session, scope, with_suggestions)
    if not rows:
        return [
            {"kind": kind, "name": name, "rows": 0, "moves": 0, "bytes": 0,
             "hypothetical": with_suggestions}
            for name in names
        ]
    baseline = _decide_all(rows, levels, library, tunables)
    answer: List[dict] = []
    for name in names:
        preview = _decide_all(rows, levels, _with_name(library, kind, name), tunables)
        answer.append({
            "kind": kind,
            "name": name,
            **_diff(baseline, preview),
            "hypothetical": with_suggestions,
        })
    return answer


def impact_map(
    session: Session,
    *,
    scope: str = "",
    kind: str = "maker",
    names: Sequence[str] = (),
) -> Dict[str, dict]:
    """`impact()` keyed by folded name, for a queue that has to sort by it.

    The queue's default order is by impact, so the number has to be ON the row before
    the row is sorted. The baseline is decided ONCE for the whole batch: a per-name
    call would re-decide the library N times, and this runs on every queue open.
    """
    return {
        _fold(item["name"]): item
        for item in impact(session, scope=scope, kind=kind, names=names)
    }


def _fold_path(path: str, scope: str) -> str:
    """A cache row's path as the walk would name it, relative to the scope root."""
    scope = (scope or "").strip("/")
    if scope and path.startswith(scope + "/"):
        return path[len(scope) + 1:]
    if scope and path == scope:
        return "."
    return path


@dataclass(frozen=True)
class CachedDecision:
    """One cached row's placement answer, in the shape a planner may act on.

    `decision` is the engine's own dict, unmodified, and `state` says what the row
    IS when it carries no usable facts:

    * `STATE_DECIDED` - the engine decided the row from stored facts;
    * `STATE_NOT_CANDIDATE` - deliberately not a placement candidate: inside its
      own bundle's tree, a container rule row, the import area, an archive;
    * `STATE_NEVER_MEASURED` - the pass stored no facts for the row, or stopped at
      a budget before measuring it;
    * `STATE_UNREADABLE` - a stored payload this module cannot read, or an archive
      this host has no tool to read.

    Only `STATE_UNREADABLE` sets `error`, and only it is a fault; `reading` is the
    pass's own word for the row, kept so a caller can tell the states apart
    without re-parsing the decision. A row that is in the cache is always in the
    answer, whatever its state - unlike `_decide_all`, which swallows a broken row
    because a preview must never blank. A planner has to REFUSE such a row by
    name, so silence is not an option here.
    """

    path: str
    decision: Optional[dict] = None
    error: Optional[str] = None
    maker: Optional[str] = None
    promoted: bool = False
    suggestion: Optional[str] = None
    in_place: bool = False
    state: str = STATE_DECIDED
    reading: Optional[str] = None


def _refused_state(decision: dict, reading: Optional[str]) -> Tuple[str, Optional[str]]:
    """NO usable facts: not a candidate, never measured, or genuinely unreadable.

    Two readings are FAULTS and each says its own sentence, because they are
    different facts and only one of them is the operator's to fix: `unreadable`
    when a backend exists and the bytes will not open, and `no-backend` when this
    LIBRARY holds an archive and this HOST has no tool to open it. The second is a
    fault and not a non-candidate on purpose - the row is an archive the library
    holds, so "install libarchive-tools/bsdtar" is actionable, while
    "not a candidate" would claim the library never meant to read it.
    """
    # The READING is checked before the archive kind: a `.zip` no reader could open
    # is stored as an archive row with `unreadable-archive` and no facts, and that
    # row is a genuine fault here - not an ordinary archive that is simply not a
    # placement candidate. `no-backend` sits beside it and BEFORE the archive-kind
    # arm for the same reason: without it an archive row is swallowed into
    # `STATE_NOT_CANDIDATE` and the missing tool is never named.
    if reading == bundle_service.REFUSAL_UNREADABLE_ARCHIVE:
        return STATE_UNREADABLE, "the archive could not be read"
    if reading == bundle_service.REFUSAL_NO_BACKEND:
        return STATE_UNREADABLE, "no installed archive backend can read this archive"
    if decision.get("archive_only") or decision.get("kind") == "archive":
        return STATE_NOT_CANDIDATE, None
    if reading in NOT_CANDIDATE_READINGS:
        return STATE_NOT_CANDIDATE, None
    # No facts were stored for this row, so "not measured" is the honest answer:
    # `truncated` is a pass that stopped early, and an absent or unknown reading is
    # a stub written before the row was ever decided.
    return STATE_NEVER_MEASURED, None


def _answer(
    path: str, decision: dict, walk: Dict[str, dict], *, reading: Optional[str]
) -> CachedDecision:
    """One decided row. `promoted` and `suggestion` are two DIFFERENT key spaces."""
    maker = decision.get("maker") or None
    promoted = bool(maker) and proposal_engine.fold_name(maker) in (walk.get("makers") or {})
    return CachedDecision(
        path=path,
        decision=decision,
        maker=maker,
        promoted=promoted,
        suggestion=vocabulary_service.vocab_key(maker) if maker else None,
        in_place=int(decision.get("moves") or 0) == 0,
        state=STATE_DECIDED,
        reading=reading,
    )


def _answers(session: Session, only: Optional[str] = None) -> Dict[str, CachedDecision]:
    """Every cached decision, or just one row's, over ONE reconstructed listing.

    The scope is ALWAYS "" - a placement destination is a top-level folder, so
    deciding inside a scope would propose `import/Pool/Artisan Guild/x`. A caller
    that wants a subtree SELECTS from this answer; it never re-scopes it.
    """
    library = vocabulary_service.load(session)
    tunables = vocabulary_service.tunables(session)
    pairs: List[Tuple[str, object]] = []
    readings: Dict[str, Optional[str]] = {}
    states: Dict[str, CachedDecision] = {}
    for row in cached_rows(session, ""):
        path = str(row.get("path") or "")
        decision = _decision(row)
        if decision is None:
            states[path] = CachedDecision(
                path=path,
                state=STATE_UNREADABLE,
                error="the cached decision is not a JSON object",
            )
            continue
        reading = decision.get("reading")
        payload = decision.get("facts")
        facts = None
        # An ABSENT payload is a refusal a pass wrote, not a fault: only a payload
        # that is present and cannot be read names an unreadable row.
        unreadable = False
        if payload is not None and not isinstance(payload, dict):
            unreadable = True
        elif payload is not None:
            try:
                facts = curator_cache.facts_from_json(payload)
            except (TypeError, ValueError):
                # Shaped like facts, but this build cannot build the bag back.
                unreadable = True
        if unreadable:
            states[path] = CachedDecision(
                path=path,
                state=STATE_UNREADABLE,
                error="the cached facts are unreadable",
                reading=reading,
            )
            continue
        if facts is None or not hasattr(facts, "children"):
            state, error = _refused_state(decision, reading)
            states[path] = CachedDecision(
                path=path, state=state, error=error, reading=reading
            )
            continue
        pairs.append((path, facts))
        readings[path] = reading
    # The listing is built from EVERY cached row even when one row is asked for:
    # `_sibling_run` corroborates a row against the entries beside it, and a
    # one-row listing would silently answer a different question.
    levels = _levels_from_cache(pairs)
    walk = proposal_engine.maker_vocabulary(levels, library=library, tunables=tunables)
    variants = proposal_engine.placement_variants(levels, library=library)
    answers: Dict[str, CachedDecision] = {}
    for path, facts in pairs:
        if only is not None and path != only:
            continue
        try:
            decision = proposal_engine.placement(
                facts,
                levels=levels,
                current=path,
                walk_vocabulary=walk,
                variants=variants,
                library=library,
                tunables=tunables,
            )
        except Exception as exc:  # noqa: BLE001 - the row is refused BY NAME below
            answers[path] = CachedDecision(
                path=path, state=STATE_UNREADABLE, error=f"{type(exc).__name__}: {exc}"
            )
            continue
        answers[path] = _answer(path, decision, walk, reading=readings[path])
    for path, answer in states.items():
        if only is not None and path != only:
            continue
        answers[path] = answer
    return answers


def decisions(session: Session) -> Dict[str, CachedDecision]:
    """Every cached row's placement answer, keyed by the row's own path.

    A path absent from this dict is absent from the CACHE - the caller's honest
    answer for it is "the Curator has not measured this", never "top level".
    """
    return _answers(session)


def decide(session: Session, path: str) -> Optional[CachedDecision]:
    """One row's cached answer, or None when no pass has measured it.

    One row's `placement()` call, but the whole listing's vocabulary: deciding a
    row alone would answer the sibling question from an empty level.
    """
    key = (path or "").strip().strip("/")
    return _answers(session, only=key).get(key)
