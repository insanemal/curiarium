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
from typing import Dict, List, Optional, Sequence, Tuple

from sqlmodel import Session

import curator_cache
import proposal_engine
import vocabulary_service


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
