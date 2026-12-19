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
* `proposals()` shows the operator the pairs of SUGGESTED names that look like one
  name, and what a merge would move - computed from rows only, applied by nobody;
* `confirm`/`rename`/`merge`/`split`/`reject`/`add`/`add_list` are the seven row
  decisions, and `reject_pair` is the eighth: it records that two NAMES are not one
  name, in one settings row, and changes no row at all. `add_list` is the bulk door:
  many typed names in one paste, one batch, one audit event and one undo. Each one
  session, its rows, and an `audit.stage(...)` event carrying a `batch` id and the
  `before`/`after` state so `undo()` can replay it.

Three invariants that the tests pin, and that a change here must not break:

1. a REJECTED name is never proposed again - it is filtered at the SOURCE
   (`proposal_engine.maker_vocabulary` drops it), so it cannot appear in `suggest()`,
   in a placement candidate, or in an impact list;
2. a SUGGESTED name is never in `load().makers`, so nothing the operator has not
   agreed to can move a file;
3. TWO KEY SPACES, and neither is allowed to grow into the other. `fold()` is the
   PLACEMENT key (`LibraryVocabulary.makers`/`systems`/`rejected`/`aliases`,
   `placement()`, every rule that decides where a file goes) and a leet fold in it
   would collide `Bot 1` with `Bot L` inside product and part names. `vocab_key()` is
   the SUGGESTION key - the fold plus the leet fold - and it is used by four things:
   the engine's suggestions collapse, suggestion-row identity here (the duplicate
   checks and a refused pair's key included), the similarity keys, and the `signpost`
   annotation a row is read with (read-only: a row's identity is its vocab key, so its
   rank is a fact about the NAME, not about the spelling that won the witness count).
   A row is keyed by the second; a decision is made in the first.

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
from typing import AbstractSet, Dict, Iterable, List, Optional, Sequence, Tuple

from sqlalchemy import and_, func, text
from sqlmodel import Session, select

import audit
import curator_cache
import maker_signposts
import models
import proposal_engine
import settings_service

KINDS: Tuple[str, ...] = ("maker", "system")
STATUSES: Tuple[str, ...] = ("suggested", "confirmed", "rejected")
# The three orders the queue accepts, and the only ones `list_rows` will build a
# statement for. `rank` is the default because it is the queue's own question ("which
# name is most likely a maker, and the most evidenced of those first"); the other two
# exist because the operator sorts by the number they are staring at. The ROUTE refuses
# anything else with a 422; this module does not repeat that guard.
ORDERS: Tuple[str, ...] = ("rank", "impact", "name")

# One `add_list` paste is capped so a paste is one bounded write rather than an
# unbounded import: above the cap the request is REFUSED whole (422), never chunked.
# A name is capped too so one 10,000-character pasted line cannot become a row every
# queue open has to render.
ADD_LIST_MAX_LINES = 500
NAME_MAX_LENGTH = 200

# The pairs an operator has said are NOT the same name. ONE settings row, a JSON list
# of "kind|key_a|key_b" with the two vocab keys sorted, oldest first. It is a settings
# blob rather than a table because a refused pair changes no ROW: nothing about the
# library's makers moved, only what the queue is allowed to ask again.
#
# Capped rather than unbounded: a cap the operator can read beats a blob that grows for
# the life of the install. The cap is REAL TRUTH that contradicts "never proposed
# again" for its oldest entries - the list is FIFO-pruned, so on a library that
# accumulates more than a thousand refusals the very first ones can be asked about
# once more. Stated here, in the route's docstring and in the CHANGELOG, because the
# alternative is a promise this design cannot keep.
REJECTED_PAIRS_KEY = "curator.rejected_name_pairs"
REJECTED_PAIRS_MAX = 1000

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


def _systems_pointing_at(session: Session, maker_id: int) -> List[models.VocabularySystem]:
    """Every system row whose `maker_id` is this maker, in id order.

    `system.maker_id` is a FOREIGN KEY with no `ON DELETE`, so a maker one of these
    rows points at cannot be deleted at all: the statement reaches the commit and the
    connection (`PRAGMA foreign_keys=ON`) refuses it. A caller about to remove a maker
    asks here first, so the refusal becomes a report instead of a failed batch.
    """
    return list(session.exec(
        select(models.VocabularySystem)
        .where(models.VocabularySystem.maker_id == maker_id)
        .order_by(models.VocabularySystem.id)
    ).all())


def _points_at_the_maker(dependents: Sequence[models.VocabularySystem]) -> str:
    """Why a maker cannot be removed, naming the systems that still point at it.

    `VocabularyUndoSkipOut` carries exactly `id` and `reason`, so the dependent
    system's NAME has to live inside the reason: a field of its own would be dropped
    on the wire, and the operator would be told a row was skipped without being told
    which one holds it.
    """
    names = ", ".join(f"'{row.canonical_name}'" for row in dependents)
    if len(dependents) == 1:
        return f"the system {names} still points at it, so the maker cannot be removed"
    return f"the systems {names} still point at it, so the maker cannot be removed"


def fold(name: str) -> str:
    """The engine's ONE normaliser, so a key here and a key there cannot disagree.

    This is the PLACEMENT key and it stays exactly what it is: `LibraryVocabulary`
    (makers, systems, rejected, aliases) is built from it, `placement()` decides on
    it, and widening it here would move files. Mutation: fold a digit here and a
    `Bot 1` folder is filed under `bot l`, which is a different maker entirely.
    """
    return proposal_engine.fold_name(name)


def vocab_key(name: str) -> str:
    """The SUGGESTION key: the fold plus the leet fold, for suggestion rows only.

    Two key spaces live in this module and they are not interchangeable. `fold()`
    keys PLACEMENT; this keys the thing a person is asked to confirm. A row's
    identity is a suggestion question - the operator typing `V3LLM00R Forge` beside a
    row already called `Vellmoor Forge` is typing the same maker, and the fold alone
    would answer "two makers" and recreate the duplicate the queue is there to
    collapse.

    It is a thin re-export rather than a second implementation so the engine and the
    rows can never disagree about what one name is. Mutation: key rows on `fold()`
    again and a leet twin inserts a second `suggested` row for a name the operator
    has already been shown.
    """
    return proposal_engine.vocab_key(name)


def _spellings(row) -> List[str]:
    """Every spelling this row already covers: its canonical name and its aliases."""
    return [row.canonical_name, *_aliases(row)]


def load(session: Session, *, with_suggestions: bool = False) -> proposal_engine.LibraryVocabulary:
    """The engine's vocabulary argument: CONFIRMED rows, plus aliases and rejections.

    The alias map holds a trap worth saying out loud: `aliases` is filled for every
    ACCEPTED row, so it carries the aliases of `suggested` rows too, each pointing at
    that suggested row's folded key. A consumer that treats an alias KEY as authority
    therefore accepts a name the operator never confirmed. The rule is the owner value:
    an alias key may be read only when `aliases[alias]` is itself a key in `makers`.
    The queue's drop-prefix predicate (`proposal_engine._drop_known_names`, `Mf-qvn9`)
    does exactly that check, and the wider fact it defends is that a stored `suggested`
    row confers NO prefix authority anywhere.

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
    """The per-library tunables and import area as the engine's argument.

    Reads settings only: the five numbers plus the configured import area folder
    name (`""` when the concept is off).
    """
    values = settings_service.get_curator_tunables()
    return proposal_engine.PlacementTunables(
        min_siblings=int(values["placement_min_siblings"]),
        creator_corroboration=int(values["placement_creator_corroboration"]),
        dominance_threshold=float(values["proposal_dominance_threshold"]),
        maker_pdf_pages=int(values["placement_maker_pdf_pages"]),
        container_min_children=int(values["placement_container_min_children"]),
        import_area=settings_service.get_import_area(),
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
            # change that only the reader cares about. `container_min_children` is the
            # third kind (`Mf-y6hs`): it shapes the next suggest/rebuild queue and no
            # placement decision, so putting it here would throw away every cached
            # decision for a queue setting.
            "min_siblings": values["placement_min_siblings"],
            "creator_corroboration": values["placement_creator_corroboration"],
            "dominance_threshold": values["proposal_dominance_threshold"],
            # The import area is a per-library DECISION input (walk rows + placement
            # evidence/pile), NOT queue-only like `container_min_children`, so it
            # MUST move the revision when it changes.
            "import_area": settings_service.get_import_area(),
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


# --- the impact stamps -------------------------------------------------------
#
# A stored impact answer is a number plus the FOUR keys it was measured under. The four
# are the contract from the ticket's `invalidation` field, verbatim: a maker/tunables
# revision, a system revision, a rule/engine stamp, and a fingerprint of the cached
# facts the decision was made from. A read COMPARES them and never repairs them; the
# `vocabulary-impact` run is the only writer, and `IMPACT_STAMP_KEYS` is the ordered list
# it iterates to copy `current_stamps()` onto each row - one list, so a fifth key can
# never be added to the reader and forgotten by the writer. Mutation: add the signpost
# lexicon here and a cosmetic word edit throws away every measured number, which is the
# one thing `effective_signposts` deliberately keeps out of `revision()`.
IMPACT_STAMP_KEYS: Tuple[str, ...] = (
    "impact_vocab_revision",
    "impact_system_vocab_revision",
    "impact_rule_stamp",
    "impact_facts_fingerprint",
)


def current_stamps(session: Optional[Session] = None) -> dict:
    """The four keys a stored impact answer must carry to still hold for this library.

    One seam, because the reader and the writer have to ask the same question: the
    review queue compares a row's stamps against these, and the `vocabulary-impact`
    run writes these onto every row it refreshes. Two copies of the expression would
    be two chances to change one of them.

    The values are read through `curator_cache`, which memoises all three of the
    expensive halves per process, so asking per REQUEST (as the queue does) is cheap.
    """
    return {
        "impact_vocab_revision": int(curator_cache.vocab_revision(session)),
        "impact_system_vocab_revision": int(curator_cache.system_vocab_revision(session)),
        "impact_rule_stamp": f"{proposal_engine.CURATOR_VERSION}:{proposal_engine.PLACEMENT_RULE_SET_STAMP}",
        "impact_facts_fingerprint": str(curator_cache.facts_fingerprint(session)),
    }


def row_staleness(row, stamps: dict) -> Tuple[bool, List[str]]:
    """Whether one row's stored impact still holds, and WHY not - never a repair.

    The five reason codes are closed, because the wire carries them: `never-computed`
    (no `impact_as_of`, i.e. every row on the first read after migration 23),
    `vocabulary-changed`, `system-vocabulary-changed`, `rules-changed`,
    `facts-changed`. A never-computed row names ONLY `never-computed`: it was measured
    under no stamps at all, so listing four "changed" reasons beside it would describe
    a comparison nobody made and make the banner say five things when it means one.

    Reads attributes and compares integers. No query, no write, no call into
    `placement_service`: that is Oracle condition 6, and `list_rows` is proved against
    it by a test that makes every `placement_service.impact*` entry point raise.
    """
    if not row.impact_as_of:
        return True, ["never-computed"]
    reasons: List[str] = []
    if int(row.impact_vocab_revision or 0) != int(stamps["impact_vocab_revision"]):
        reasons.append("vocabulary-changed")
    if int(row.impact_system_vocab_revision or 0) != int(stamps["impact_system_vocab_revision"]):
        reasons.append("system-vocabulary-changed")
    if str(row.impact_rule_stamp or "") != str(stamps["impact_rule_stamp"]):
        reasons.append("rules-changed")
    if str(row.impact_facts_fingerprint or "") != str(stamps["impact_facts_fingerprint"]):
        reasons.append("facts-changed")
    return bool(reasons), reasons


def rank_points_for(
    canonical_name: str,
    signposts: Optional[maker_signposts.Signposts] = None,
) -> int:
    """One name's signpost score: the rank the queue SORTS by, from the name alone.

    The ONE expression for it. `row_out` renders it and `suggest()` stores it, so the
    `order=rank` page and the annotation beside it cannot disagree; a second copy is
    how `W0RKS Lantern` gets one number here and another there. The tokens are the
    SUGGESTION key's (`vocab_key`), which is the row's own identity - see `row_out`.
    """
    hints = effective_signposts() if signposts is None else signposts
    return int(proposal_engine.signpost_annotation(vocab_key(canonical_name).split(), hints)["points"])


def signpost_stamp(signposts: maker_signposts.Signposts) -> str:
    """A short stable digest of the EFFECTIVE lexicon (`rank_stamp`).

    A lexicon edit re-ranks at the next run, and that is exactly what this stamp says:
    the stored `rank_points` are current for this word list. It is deliberately NOT
    `revision()`: `effective_signposts`'s docstring states why a word list sits outside
    the decision revision (a cosmetic edit must not throw away cached DECISIONS), and a
    rank stamp taken from `revision()` would either drag the lexicon in with it or
    never move when a word was added.

    Sixteen hex characters: the collision margin of a sha256 prefix, and short enough
    to read in a diagnostic. Sorted on both sides, because a frozenset has no order and
    two processes must stamp the same lexicon the same way.
    """
    payload = {"positive": sorted(signposts.positive), "negative": sorted(signposts.negative)}
    return _digest(payload)[:16]


# --- the wire rows -----------------------------------------------------------


def row_out(
    kind: str,
    row,
    *,
    makers_by_id: Optional[Dict[int, str]] = None,
    signposts: Optional[maker_signposts.Signposts] = None,
    stamps: Optional[dict] = None,
) -> dict:
    """One review row, as the UI reads it.

    A system's `maker` is the maker's DISPLAY NAME, resolved from `maker_id` against
    the maker rows. The association is an operator decision, so it has to be readable
    back: a write-only field would let them record "this line belongs to that maker"
    and never see it again. `makers_by_id` is passed in by `list_rows` (one query per
    list) and omitted by the decision path, which re-reads nothing.

    `impact` is rebuilt FROM THE STORED SCALARS - `impact_rows`/`impact_moves`/
    `impact_bytes`/`impact_as_of` plus the row's staleness against `stamps` - and never
    from `placement_service`. The number is the LAST MEASUREMENT, `computed_at` is when
    it was taken, and `stale` says whether the four stamps still match; the route
    serves that sentence instead of computing a fresh one while the operator waits.
    `stamps` is passed in ONCE per list (never recomputed per row), because the whole
    point of a page is that it costs one stamp read, not one per name.

    `rank_points` is the STORED rank - the value `order=rank` was sorted by - while
    `signpost` stays LIVE: under the rank order the screen renders the stored number
    beside the live words, and a lexicon edit therefore reorders at the next run, not
    on the next read. `signpost` is computed here from the row's SUGGESTION key -
    `vocab_key(canonical_name)` - so there is no column, no migration and no walk; a
    word list change is visible on the next GET without touching a row. The key is the
    row's own IDENTITY (a suggestion row is keyed by `vocab_key`), and that is what
    keeps one name to one score: annotating in fold space instead gave `W0RKS Lantern`
    a `0` here while the engine ranked the very same name `starts_with: works`. A rank
    is a fact about the NAME, not about the spelling that won the witness count.
    """
    hints = effective_signposts() if signposts is None else signposts
    current = current_stamps() if stamps is None else stamps
    stale, _reasons = row_staleness(row, current)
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
        "rank_points": int(row.rank_points or 0),
        "maker": maker_name,
        "decided_by": row.decided_by,
        "decided_at": row.decided_at,
        "impact": {
            "kind": kind,
            "name": row.canonical_name,
            "rows": int(row.impact_rows or 0),
            "moves": int(row.impact_moves or 0),
            "bytes": int(row.impact_bytes or 0),
            "computed_at": row.impact_as_of,
            "stale": stale,
            "hypothetical": False,
        },
        "signpost": proposal_engine.signpost_annotation(
            vocab_key(row.canonical_name).split(), hints
        ),
    }
    if kind == "system" and row.maker_id:
        payload["maker_id"] = int(row.maker_id)
    return payload


def record_impact(
    session: Session,
    kind: str,
    name: str,
    entry: dict,
    stamps: dict,
    signposts: Optional[maker_signposts.Signposts] = None,
) -> bool:
    """Write ONE row's stored impact. The only writer of the `impact_*` columns.

    `suggest()` is the other writer of the rank (`rank_points`/`rank_stamp`), which it
    rewrites for every row by design; this function stamps the rank of the row whose
    impact it just stored.

    The read path only ever COMPARES these columns: `row_out` renders them,
    `row_staleness` names why one no longer holds, `list_rows` pages in SQL over them.
    Keeping the write in one function is what makes "the number and the stamp on it"
    a single fact - a second writer is how a row ends up carrying today's count under
    yesterday's revision, which reads as current and is wrong.

    It stamps the values it was given, never "now": `entry` is the preview the batch
    COMPUTED for this name and `stamps` are the four keys captured when the
    `vocabulary-impact` run STARTED, so a vocabulary or facts move mid-run is recorded
    as "this was measured under those" and the next read says stale instead of serving
    a number from two different worlds. `impact_as_of` is the write moment - the age of
    the measurement is the one thing that is genuinely about now.

    Does NOT commit: the run's chunk commit does, so a chunk is one transaction and a
    crash leaves whole chunks, never half a row's answer.

    Returns False when no row carries this name any more (a merge or a rename landed
    between the work list and the write). Nothing is invented for it: the next run
    measures whatever the row is now.
    """
    model = _model(kind)
    # The work list is read from these rows, so the exact spelling normally hits the
    # NOCASE unique index. The fold scan behind it is the honest fallback for the case
    # the index cannot answer - the same name spelled differently - and it is keyed in
    # VOCAB space, which is this module's row identity.
    row = session.exec(
        select(model).where(model.canonical_name.collate("NOCASE") == name)
    ).first()
    if row is None:
        key = vocab_key(name)
        row = next(
            (
                candidate
                for candidate in session.exec(select(model)).all()
                if vocab_key(candidate.canonical_name) == key
            ),
            None,
        )
    if row is None:
        return False
    hints = effective_signposts() if signposts is None else signposts
    row.impact_rows = int(entry.get("rows") or 0)
    row.impact_moves = int(entry.get("moves") or 0)
    row.impact_bytes = int(entry.get("bytes") or 0)
    row.impact_as_of = _now()
    for stamp_key in IMPACT_STAMP_KEYS:
        value = stamps[stamp_key]
        # Two of the four are integers and two are digests; the ints are cast because a
        # string in an INTEGER column compares as text and every row would read stale.
        setattr(row, stamp_key, int(value) if stamp_key.endswith("_revision") else str(value))
    row.rank_points = rank_points_for(row.canonical_name, hints)
    row.rank_stamp = signpost_stamp(hints)
    session.add(row)
    return True


def _status_counts(session: Session, kind: str) -> Dict[str, int]:
    """One table's rows per status, in SQL: `GROUP BY status`, one tiny query.

    Every count the queue shows comes from here, and none of them loads a row: the old
    shape counted a fully-materialised list, which on 1,283 rows is 1,283 objects to
    answer three integers. Unknown statuses are ignored rather than added to the shape:
    the wire model has three fields and a fourth key would be dropped silently anyway.
    """
    model = _MODEL[kind]
    counts = {state: 0 for state in STATUSES}
    for state, total in session.execute(
        select(model.status, func.count()).group_by(model.status)
    ).all():
        if state in counts:
            counts[state] += int(total)
    return counts


def _scoped_total(counts: Dict[str, int], status: Optional[str]) -> int:
    """How many rows of ONE kind the request's status filter pages through."""
    if status is None:
        return sum(counts.values())
    return counts.get(status, 0)


def _order_by(model, order: str, *, ranked: bool) -> tuple:
    """The ORDER BY for one table, one branch per `order`, every column indexed.

    `ranked=False` is the `order=rank` fallback Oracle condition 6 requires: while a
    table has no `rank_stamp` at all (every install immediately after migration 23) the
    order is the pre-existing documented suggestion sort, so a migrated install's
    default page is bit-identical to today's until the first suggestion run stamps it.

    The trailing `canonical_name COLLATE NOCASE` is also the tie-break that makes paging
    total: `canonical_name` carries a NOCASE unique index, so no two rows of one table
    can compare equal here and a page boundary can never drop or repeat a row.
    """
    name = model.canonical_name.collate("NOCASE")
    if order == "impact":
        return (
            model.status,
            model.impact_moves.desc(),
            model.impact_rows.desc(),
            model.witness_rows.desc(),
            name,
        )
    if order == "name":
        return (model.status, name)
    if ranked:
        return (model.status, model.rank_points.desc(), model.witness_rows.desc(), name)
    return (model.status, model.witness_rows.desc(), name)


def _has_rank_stamps(session: Session, model) -> bool:
    """Whether ANY row of this table has been ranked by a run (one `count(*)`)."""
    return bool(session.execute(
        select(func.count()).select_from(model).where(model.rank_stamp != "")
    ).scalar_one())


def _impact_reason_counts(session: Session, model, stamps: dict) -> Dict[str, int]:
    """How many rows of one table went stale for each reason - five aggregates.

    Never the rows themselves: the envelope names the reasons, and loading 1,283 rows
    to collect five words is exactly the read this ticket deletes. The four stamp
    predicates are guarded by `impact_as_of IS NOT NULL` so an envelope reason and a
    row's own `row_staleness` reason can never disagree: a never-computed row counts as
    `never-computed` and nothing else. Mutation: drop the guard and a fresh install
    reports five reasons for a queue that has simply never been measured.
    """
    present = model.impact_as_of.is_not(None)
    conditions = (
        ("never-computed", model.impact_as_of.is_(None)),
        ("vocabulary-changed",
         and_(present, model.impact_vocab_revision != int(stamps["impact_vocab_revision"]))),
        ("system-vocabulary-changed",
         and_(present, model.impact_system_vocab_revision != int(stamps["impact_system_vocab_revision"]))),
        ("rules-changed",
         and_(present, model.impact_rule_stamp != str(stamps["impact_rule_stamp"]))),
        ("facts-changed",
         and_(present, model.impact_facts_fingerprint != str(stamps["impact_facts_fingerprint"]))),
    )
    return {
        reason: int(session.execute(
            select(func.count()).select_from(model).where(condition)
        ).scalar_one())
        for reason, condition in conditions
    }


def _impact_envelope(session: Session, kinds: Sequence[str], stamps: dict, scope: dict) -> dict:
    """The queue's one impact sentence: how many rows are current, and as of when.

    `scope` is every row of the SERVED kind(s) whatever its STATUS - the refresh
    computes a rejected row like any other, and the `status` filter is the operator
    paging, not the run's work - and `computed` is how many of those carry all four
    current stamps. Mutation: take the status-filtered `totals` here and a filtered
    queue reports "current" for a library the run has never finished.

    `as_of` is the MINIMUM `impact_as_of` across the scope and is `null` while
    `computed < total`: a minimum over a mix of measurements describes none of them, so
    the sentence falls back to "not current" rather than quoting the newest or the
    oldest. It is deliberately the SCOPE's minimum and not the PAGE's: the envelope
    describes the queue, and an operator paging through it must not watch the date
    move.
    """
    total = sum(scope.values())
    computed = 0
    measured: List[str] = []
    reasons: List[str] = []
    for kind in kinds:
        model = _MODEL[kind]
        computed += int(session.execute(
            select(func.count()).select_from(model).where(
                model.impact_as_of.is_not(None),
                model.impact_vocab_revision == int(stamps["impact_vocab_revision"]),
                model.impact_system_vocab_revision == int(stamps["impact_system_vocab_revision"]),
                model.impact_rule_stamp == str(stamps["impact_rule_stamp"]),
                model.impact_facts_fingerprint == str(stamps["impact_facts_fingerprint"]),
            )
        ).scalar_one())
        earliest = session.execute(select(func.min(model.impact_as_of))).scalar()
        if earliest is not None:
            measured.append(str(earliest))
        for reason, hits in _impact_reason_counts(session, model, stamps).items():
            if hits and reason not in reasons:
                reasons.append(reason)
    pending = total - computed
    return {
        "as_of": min(measured) if measured and pending == 0 else None,
        "stale": pending > 0,
        "stale_reasons": reasons,
        "computed": computed,
        "total": total,
        "pending": pending,
    }


def _rank_envelope(session: Session, kinds: Sequence[str], stamp: str) -> dict:
    """The rank's one sentence: which lexicon the stored ranks belong to, how many have it.

    `computed` counts rows whose stored `rank_stamp` IS the current lexicon's, in SQL.
    A zero is what `order=rank` falls back from (per table, see `_order_by`), so the
    screen can say "the next suggestion run will re-rank this queue" honestly.
    """
    return {
        "stamp": stamp,
        "computed": sum(
            int(session.execute(
                select(func.count()).select_from(_MODEL[kind]).where(
                    _MODEL[kind].rank_stamp == stamp
                )
            ).scalar_one())
            for kind in kinds
        ),
    }


def list_rows(
    session: Session,
    *,
    status: Optional[str] = None,
    kind: Optional[str] = None,
    order: str = "rank",
    limit: Optional[int] = None,
    offset: int = 0,
) -> dict:
    """One page of the review queue, with the counts and the two sentences beside it.

    A PLAIN SQL READ. `status`, the ORDER BY and the LIMIT/OFFSET all happen in the
    database, over migration 23's three indexes, so the cost of opening the queue is
    the cost of one page and not of the library - and `curator_measure` is never
    touched, so no `placement_service` decision is made while the operator waits.

    `kind` restricts which array is filled (the other stays `[]`) and what `totals`
    counts. It is NOT validated here: the route refuses an unknown kind with a 422, and
    this function is also called by tests and by the impact run, which pass a real one.

    `limit=None` means NO WINDOW, so the service stays usable by callers that want the
    whole list (the existing tests do); the ROUTE always passes a bound. `offset` is
    only meaningful with a limit, and with none the answer starts at the first row.
    `limit`/`offset` are echoed as 0 in that case - "no window" - never as null.

    `counts` stays the KIND-BLIND by-status shape the tabs have always read
    (back-compat); `kind_counts` splits it per kind; `totals` is the pager's
    denominator - the rows the STATUS AND KIND filter pages through, so a pager built
    on it can never offer a page the filter emptied.
    """
    served = KINDS if kind is None else (kind,)
    stamps = current_stamps(session)
    hints = effective_signposts()
    rank_stamp = signpost_stamp(hints)
    kind_counts = {each: _status_counts(session, each) for each in KINDS}
    counts = {state: sum(kind_counts[each][state] for each in KINDS) for state in STATUSES}
    totals = {
        "makers": _scoped_total(kind_counts["maker"], status) if "maker" in served else 0,
        "systems": _scoped_total(kind_counts["system"], status) if "system" in served else 0,
    }
    # The STATUS-BLIND scope the two envelopes are about: the run computes every row of
    # the served kind(s), so a filtered page must not describe the run's progress.
    scope = {each: sum(kind_counts[each].values()) for each in served}
    # ONE query, and only when a system is served: a system row's `maker` is a display
    # name resolved from `maker_id`, and the makers being PAGED means the page cannot
    # be its source any more.
    makers_by_id: Optional[Dict[int, str]] = None
    if "system" in served:
        makers_by_id = {
            int(row.id or 0): row.canonical_name
            for row in session.exec(select(models.VocabularyMaker)).all()
        }
    page: Dict[str, list] = {}
    for each in served:
        model = _MODEL[each]
        statement = select(model)
        if status is not None:
            statement = statement.where(model.status == status)
        ranked = order != "rank" or _has_rank_stamps(session, model)
        statement = statement.order_by(*_order_by(model, order, ranked=ranked))
        if limit is not None:
            statement = statement.limit(int(limit)).offset(int(offset))
        page[each] = session.exec(statement).all()
    return {
        "revision": revision(session),
        "counts": counts,
        "suggestion_run": suggestion_run(session),
        "limit": int(limit) if limit is not None else 0,
        "offset": int(offset) if limit is not None else 0,
        "totals": totals,
        "kind_counts": kind_counts,
        "impact": _impact_envelope(session, served, stamps, scope),
        "rank": _rank_envelope(session, served, rank_stamp),
        "makers": [row_out("maker", row, signposts=hints, stamps=stamps)
                   for row in page.get("maker", ())],
        "systems": [row_out("system", row, makers_by_id=makers_by_id, signposts=hints, stamps=stamps)
                    for row in page.get("system", ())],
    }


def get_row(session: Session, kind: str, row_id: int):
    row = session.get(_model(kind), row_id)
    if row is None:
        raise VocabularyError(f"no {kind} with id {row_id}", "id")
    return row


# --- suggestion --------------------------------------------------------------


# The one settings row that says a WHOLE-LIBRARY suggestion run finished. It is not
# a lock and not a progress bar: it exists so the queue can tell "you have not asked
# yet" from "I asked and found nothing", which are the same empty list and two
# different sentences. It holds `{"completed_at": <iso8601>}` and nothing else, so a
# reader that finds anything else treats it as unrun rather than guessing.
SUGGESTION_RUN_KEY = "curator.suggestion_run"


def suggestion_run(session: Session) -> Optional[dict]:
    """The last completed whole-library suggestion run, or None before one.

    Malformed state reads as UNRUN. The marker is a single settings row holding one
    small JSON object, and a row that will not parse cannot mean "a run finished" -
    the honest answer is the one the queue already knows how to show ("not looked
    yet"), never a 500 on a read-only screen.
    """
    raw = settings_service.get_setting(SUGGESTION_RUN_KEY)
    if not raw:
        return None
    try:
        marker = json.loads(raw)
    except (TypeError, ValueError):
        return None
    if not isinstance(marker, dict) or not isinstance(marker.get("completed_at"), str):
        return None
    return {"completed_at": marker["completed_at"]}


# The three spellings a stored evidence PLACE may use for the library root.
_ROOT_COVERABLE_PLACES = ("", ".", "the library root")


def _ascii_nocase(name: str) -> str:
    """Fold exactly what SQLite's COLLATE NOCASE folds: the ASCII letters A-Z only.

    Not `str.casefold()` and not `str.lower()`: SQLite's NOCASE folds only the
    twenty-six ASCII letters, so a non-ASCII character that lowercases differently
    would make an undo guard disagree with the `idx_*_canonical_name ... COLLATE
    NOCASE` unique index it mirrors.
    """
    return "".join(
        chr(ord(char) + 32) if "A" <= char <= "Z" else char for char in (name or "")
    )


def _pointed_at_maker_ids(session: Session) -> set:
    """Every maker id a system row points at, read ONCE before a run's first write.

    `system.maker_id` is a FOREIGN KEY with no `ON DELETE`, so a maker row one of
    these points at cannot be deleted at all. Upserts run before the system delete
    pass, so the pre-run snapshot is the right one for both the upsert protect guard
    and the delete pass.
    """
    return {
        int(row.maker_id)
        for row in session.exec(select(models.VocabularySystem)).all()
        if row.maker_id
    }


def _place_visible(rel: str) -> bool:
    """Whether a walk-relative place is visible (no hidden/APP_OWNED segment)."""
    if not rel:
        return True
    return not any(
        part.startswith(".") or part in proposal_engine.APP_OWNED
        for part in rel.split("/")
    )


def _place_dropped(
    rel: str, max_depth: int = proposal_engine.PLACEMENT_SCAN_DEPTH
) -> bool:
    """Whether a walk-relative place is hidden or below the scan's depth bound.

    ONE helper holding the two rules `_cached_levels` applies at its level filter -
    the visibility test (`_place_visible`) and `rel.count('/') + 1 > max_depth` -
    shared with `_place_coverable` so the walk and the withdrawal/rebuild guard cannot
    disagree about what the walk covers.
    """
    if not _place_visible(rel):
        return True
    depth = 0 if not rel else rel.count("/") + 1
    return depth > max_depth


def _place_coverable(
    where: str, max_depth: int = proposal_engine.PLACEMENT_SCAN_DEPTH
) -> bool:
    """Whether a whole-library cached walk covers one stored evidence PLACE.

    Read-only and scope-less: the rebuild is whole-library, and `suggest()`'s
    withdrawal guard asks the same question of one row. The library root (in any of
    its three spellings) is covered; an absolute path or one that does not resolve
    inside the (whole-library) scope is not; anything else is covered exactly when
    the walk would NOT drop it (`_place_dropped`).
    """
    if where in _ROOT_COVERABLE_PLACES:
        return True
    if where.startswith("/"):
        return False
    cleaned = where.strip("/")
    if not cleaned:
        return False
    parts = cleaned.split("/")
    if any(part in ("", "..") for part in parts):
        return False
    return not _place_dropped(cleaned, max_depth)


def _cached_tree(session: Session, scope: str = "") -> dict:
    """The cached tree of a scope, BEFORE any depth bound: directories, files, models.

    The read `_cached_levels()` used to do alone, factored out because `Mf-y6hs` needs
    two answers from ONE read: the levels the walk covers (bounded by
    `PLACEMENT_SCAN_DEPTH`) and the MANAGED MODEL PATHS `container_counts()` scores
    containers over (bounded by nothing, because a container's children and models
    may lie below the walk). Reading twice would let the queue and the container
    count disagree about what the library holds.

    Returns `{"directories", "files", "children", "models"}`:

    * `directories` - every visible directory inside the scope, scope-relative and
      sorted (`""` is the library root);
    * `files` - parent path -> `[(name, ext)]`, the files the cached rows name;
    * `children` - parent path -> the sorted names of its immediate subdirectories;
    * `models` - every MANAGED asset path, sorted, scope-relative (no suffix filter).

    Who is a witness is the same rule `_cached_levels()` states: a row whose bytes
    this library MANAGES. An asset carrying a `source_path` is a mount reference
    pointing out of the library (migration 004's `is_reference`), so it demonstrates
    an external tree, not this one; a file that merely EXISTS on disk with no row is
    not cached and is therefore not evidence. Hidden names and `APP_OWNED` directories
    are skipped exactly as `read_dir` skips them. `curator_measure` rows arrive as
    archives (files) or measured folders (directories), which is why a cached archive
    counts once even when an Asset row names the same file.

    `models` is the SECOND query of this read and is deliberately narrower: a row in
    `asset` with `storage_path IS NOT NULL AND source_path IS NULL` - the walk's
    managed-content predicate, with NO suffix filter. It is not only models: a
    container is scored by its DROPS (`Mf-o55s`), so this list carries every managed
    asset, and `container_counts()` counts a drop as a registered model held in one of
    the folder's immediate child folders OR a registered managed archive asset sitting
    directly in the folder. Supporting files and `curator_measure` archive rows are
    not `asset` rows and never reach this list, and a reference asset (`source_path`
    set) points at a tree this library does not manage, so it is not a model either.
    """
    root = scope.strip("/")
    prefix = f"{root}/" if root else ""
    archive_exts = proposal_engine.ARCHIVE_EXTS

    def relative(path: str) -> Optional[str]:
        """This row's path inside the scope, or None when it is not inside it."""
        cleaned = (path or "").strip("/")
        if not cleaned:
            return None
        if not root:
            return cleaned
        if cleaned == root:
            return ""
        return cleaned[len(prefix):] if cleaned.startswith(prefix) else None

    directories: set[str] = {""}
    files: Dict[str, set] = {}
    models: set[str] = set()

    def add_directory(rel: str) -> None:
        while rel and rel not in directories:
            directories.add(rel)
            rel = rel.rpartition("/")[0]

    def add_file(rel: str) -> None:
        parent, _, name = rel.rpartition("/")
        add_directory(parent)
        files.setdefault(parent, set()).add((name, Path(name).suffix.lower()))

    def rows(sql: str) -> List[str]:
        return [path for (path,) in session.execute(text(sql)).fetchall() if path]

    for path in rows("SELECT storage_path FROM folder WHERE storage_path IS NOT NULL"):
        rel = relative(path)
        if rel is not None and _place_visible(rel):
            add_directory(rel)
    # `source_path IS NULL` is the managed-content predicate: a reference row points at
    # a tree this library does not own, and mount_import clears `source_path` in copy
    # mode for exactly that reason.
    for path in rows(
        "SELECT storage_path FROM asset "
        "WHERE storage_path IS NOT NULL AND source_path IS NULL"
    ):
        rel = relative(path)
        if rel and _place_visible(rel):
            add_file(rel)
            models.add(rel)
    for path in rows(
        "SELECT f.storage_path FROM assetfile f JOIN asset a ON a.id = f.asset_id "
        "WHERE f.storage_path IS NOT NULL AND a.source_path IS NULL"
    ):
        rel = relative(path)
        if rel and _place_visible(rel):
            add_file(rel)
    for path in rows("SELECT path FROM curator_measure"):
        rel = relative(path)
        if rel is None or not _place_visible(rel):
            continue
        if Path(rel).suffix.lower() in archive_exts:
            add_file(rel)
        else:
            add_directory(rel)

    children: Dict[str, List[str]] = {}
    for rel in sorted(directories):
        if rel:
            parent, _, name = rel.rpartition("/")
            children.setdefault(parent, []).append(name)

    return {
        "directories": sorted(directories),
        "files": {parent: sorted(entries) for parent, entries in files.items()},
        "children": children,
        "models": sorted(models),
    }


def _levels_from_tree(
    tree: dict, *, max_depth: int = proposal_engine.PLACEMENT_SCAN_DEPTH
) -> List[dict]:
    """`proposal_engine.scan_levels`' records, rebuilt from `_cached_tree()`.

    A directory deeper than `max_depth` is DROPPED, and that is a documented BOUND
    rather than a truncated run: every real library has one, so nothing may read it as
    "this run did not finish". The withdrawal `Mf-994l` adds does not: it asks, per
    row, whether every place the row's own stored evidence names is a level this walk
    covered - see `suggest()`.

    Levels are the directories at depth `max_depth` or less (`"."` is the root), each
    level's entries are its files plus its immediate subdirectories sorted by
    `(name.casefold(), name, kind)`, and levels are sorted by path. The shape, the
    bounds and the order are `scan_levels`' own, and they have to be:
    `maker_vocabulary` is fed one record set by the queue and by nothing else, so a
    different shape here would change what the operator is asked about.
    """
    levels: List[dict] = []
    for rel in tree["directories"]:
        if _place_dropped(rel, max_depth):
            continue
        entries = [
            {"name": name, "kind": "file", "ext": ext}
            for name, ext in tree["files"].get(rel, ())
        ]
        entries.extend(
            {"name": name, "kind": "dir", "ext": ""}
            for name in tree["children"].get(rel, ())
        )
        entries.sort(key=lambda item: (item["name"].casefold(), item["name"], item["kind"]))
        levels.append({"path": rel or ".", "entries": entries})
    return levels


def _cached_levels(
    session: Session,
    scope: str = "",
    *,
    max_depth: int = proposal_engine.PLACEMENT_SCAN_DEPTH,
) -> List[dict]:
    """`proposal_engine.scan_levels`' records, rebuilt from rows this library holds.

    A suggestion run is cheap because it reads CACHED FACTS: the folder tree, the
    managed asset and supporting-file paths, and the Curator's own measured rows.
    Nothing is `scandir`-ed, no document is read and no archive is opened, so a
    library on a spun-down mount answers as fast as one on local disk - and the run
    cannot fail because a file disappeared between the walk and the report.

    The tree itself is `_cached_tree()`'s - one read, shared with the container count -
    and this function is that tree with the depth bound applied, so the levels and the
    container scores can never disagree about what the library holds.
    """
    return _levels_from_tree(_cached_tree(session, scope), max_depth=max_depth)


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


def _match_record(row) -> dict:
    """One ORM row as the plain match record `_decide_upsert` reads (no session)."""
    return {
        "id": int(row.id or 0),
        "canonical_name": row.canonical_name,
        "spellings": _spellings(row),
        "witness_rows": int(row.witness_rows or 0),
        "evidence": _evidence(row),
        "status": row.status,
    }


def _match_snapshot(snapshot: dict) -> dict:
    """One snapshot as the same plain match record, so `_plan_rebuild` can simulate."""
    return {
        "id": int(snapshot["id"]),
        "canonical_name": snapshot["canonical_name"],
        "spellings": [snapshot["canonical_name"], *(snapshot.get("aliases") or [])],
        "witness_rows": int(snapshot.get("witness_rows") or 0),
        "evidence": list(snapshot.get("evidence") or []),
        "status": snapshot.get("status") or "suggested",
    }


def _decide_upsert(
    kind: str,
    name: str,
    evidence: List[dict],
    witness_rows: int,
    aliases: Optional[List[str]],
    matches: Sequence[dict],
    protect: Optional[AbstractSet[int]] = None,
) -> dict:
    """The ONE pure upsert decision: create, absorb, rename/refresh, decline or skip.

    No session, no ORM: `_upsert_suggestion` applies this to rows and `_plan_rebuild`
    applies it to plain records, so the queue a rebuild previews and the queue the run
    writes cannot disagree about who survives, who is absorbed or what the new
    canonical spelling is.

    The survivor is the PROTECTED match whose canonical name is NOCASE-equal to
    `name`, else the lowest-id protected match, else `matches[0]`. Only non-protected
    matches are absorbed (`deletes`), because a protected match is a maker a system
    points at and `system.maker_id` carries no `ON DELETE`. Renaming the survivor to
    `name` is refused only when another SURVIVING (protected) match already holds a
    canonical NOCASE-equal to `name` - unreachable under the NOCASE unique index, but
    stated so the guard is unit-pinnable rather than an accident.
    """
    protected = set(protect or ())
    base = {
        "empty": False,
        "decline": False,
        "survivor_id": None,
        "deletes": [],
        "rename": None,
        "aliases": [],
        "evidence": [],
        "witness_rows": int(witness_rows or 0),
    }
    if not vocab_key(name):
        return {**base, "empty": True}
    ordered = sorted(matches, key=lambda match: int(match["id"]))
    if any(match["status"] != "suggested" for match in ordered):
        return {**base, "decline": True}
    if not ordered:
        return {
            **base,
            "rename": name,
            "aliases": sorted(set(aliases or ())),
            "evidence": list(evidence or ()),
        }
    target_key = _ascii_nocase(name)
    protected_matches = [match for match in ordered if int(match["id"]) in protected]
    survivor = next(
        (
            match
            for match in protected_matches
            if _ascii_nocase(match["canonical_name"]) == target_key
        ),
        None,
    )
    if survivor is None and protected_matches:
        survivor = protected_matches[0]
    if survivor is None:
        survivor = ordered[0]
    survivor_id = int(survivor["id"])
    deletes = [
        int(match["id"])
        for match in ordered
        if int(match["id"]) != survivor_id and int(match["id"]) not in protected
    ]
    spellings = set(aliases or ())
    highest = int(witness_rows or 0)
    merged = list(survivor["evidence"])
    for match in ordered:
        spellings.update(match["spellings"])
        highest = max(highest, int(match["witness_rows"] or 0))
        merged = _merge_evidence(merged, match["evidence"])
    merged = _merge_evidence(merged, evidence or ())
    rename_refused = any(
        int(match["id"]) != survivor_id
        and int(match["id"]) in protected
        and _ascii_nocase(match["canonical_name"]) == target_key
        for match in ordered
    )
    if rename_refused:
        rename = survivor["canonical_name"]
        new_aliases = sorted((spellings - {survivor["canonical_name"]}) | {name})
    else:
        rename = name
        new_aliases = sorted(spellings - {name})
    return {
        "empty": False,
        "decline": False,
        "survivor_id": survivor_id,
        "deletes": deletes,
        "rename": rename,
        "aliases": new_aliases,
        "evidence": merged,
        "witness_rows": highest,
    }


def _upsert_suggestion(session: Session, kind: str, name: str, *, evidence: List[dict],
                       witness_rows: int, aliases: Optional[List[str]] = None,
                       protect: Optional[AbstractSet[int]] = None,
                       index: Optional[dict] = None) -> bool:
    """Create or refresh the ONE `suggested` row this name owns; never touch a decision.

    The identity is `vocab_key`, not `fold()` and not the exact spelling. A leet twin
    (`V3LLM00R Forge` beside `Vellmoor Forge`) is one name typed two ways, and the
    whole point of the collapse is that the operator is asked once; keying rows on
    the fold would insert a second row for a name already in the queue. Every spelling
    the existing rows cover - canonical names AND aliases - is compared, so an alias
    an earlier merge recorded cannot be asked about again either.

    Matching is deliberately EXHAUSTIVE rather than two queries: the old code looked
    the exact name up first and then scanned by fold, and those two paths disagree
    about a row whose spelling is in its `aliases_json`. One scan answers both.
    `index` is an optional pre-built `vocab_key -> {ids}` map over all spellings; when
    given the lookup is that map instead of the exhaustive scan, which is what keeps
    the rebuild linear. `protect` names maker ids a system points at, read once by the
    caller: a protected match is never absorbed (`_decide_upsert`), which closes the
    latent FK hole the unconditional `matches[1:]` delete used to leave in suggest().

    Absorbing: when the scan finds more than one row, the survivor (see
    `_decide_upsert`) absorbs the rest - their spellings become aliases, their witness
    counts a `max`, their evidence merged by equality - and the absorbed rows are
    deleted. That is the Mf-1j77 duplicate path: those rows were created before the
    collapse existed, they are all `suggested`, and the pass is the only place that
    can retire them. Mutation: keep them and the queue shows the same name twice for
    the life of the install.

    A row whose status is not `suggested` is NEVER absorbed, renamed, reset or
    deleted. That is not politeness: re-suggesting a confirmed name would flip a
    decision the operator made back to "unreviewed" on every pass, and re-suggesting
    a rejected one is the one thing the rejection list exists to prevent. If any match
    is decided, the whole upsert declines and touches nothing.

    `witness_rows` stays a MAX here. The SUM the operator sees on a collapsed row
    comes from the engine, which has already added the group's drops together
    (6 + 3 -> 9) and hands that number over; summing again in this loop would count
    each drop twice on the second pass.

    Returns True when a NEW suggestion was added.
    """
    key = vocab_key(name)
    if not key:
        return False
    model = _MODEL[kind]
    if index is not None:
        fetched = [session.get(model, int(row_id)) for row_id in sorted(index.get(key, set()))]
        matches = [row for row in fetched if row is not None]
    else:
        matches = [
            row
            for row in session.exec(select(model)).all()  # type: ignore[attr-defined]
            if any(vocab_key(spelling) == key for spelling in _spellings(row))
        ]
    matches.sort(key=lambda row: int(row.id or 0))
    decision = _decide_upsert(
        kind, name, evidence, witness_rows, aliases,
        [_match_record(row) for row in matches], protect,
    )
    if decision["empty"] or decision["decline"]:
        return False
    if decision["survivor_id"] is None:
        session.add(model(
            name=decision["rename"],
            canonical_name=decision["rename"],
            aliases_json=json.dumps(decision["aliases"], sort_keys=True),
            status="suggested",
            evidence_json=json.dumps(decision["evidence"], sort_keys=True),
            witness_rows=int(decision["witness_rows"]),
        ))
        return True
    survivor = session.get(model, int(decision["survivor_id"]))
    absorbed = set(decision["deletes"])
    # The absorbed rows go FIRST and are flushed: `canonical_name` carries a NOCASE
    # unique index, and the survivor is about to take the incoming spelling, which one
    # of the duplicates may still be holding. Flushing the deletes first is what keeps
    # that from being an IntegrityError on the update.
    for row in matches:
        if int(row.id or 0) in absorbed:
            session.delete(row)
    session.flush()
    survivor.name = decision["rename"]
    survivor.canonical_name = decision["rename"]
    survivor.aliases_json = json.dumps(decision["aliases"], sort_keys=True)
    survivor.evidence_json = json.dumps(decision["evidence"], sort_keys=True)
    survivor.witness_rows = int(decision["witness_rows"])
    session.add(survivor)
    return False


def _merge_evidence(existing: Iterable[dict], incoming: Iterable[dict]) -> List[dict]:
    """One entry per PLACE, merged on `(kind, where)`; never a second entry.

    The identity of a witness is the place it was seen, and `Mf-994l` added two keys
    to each entry - `source` (which rule admitted the name: a document, a container
    folder, a shared project run, the project itself) and `projects` (the count that
    tier stands on) - that describe WHY, not WHERE, it was seen. Merging on the
    whole dict, as this queue did before those keys existed, would append a duplicate
    of every place on the FIRST upgrade run, because the stored dict has no `source`
    and the incoming one does: each of the library's rows would then carry its
    evidence twice, and a second run would not repair it. So the key is
    `(kind, where)`, the newer run's `detail`/`source` OVERWRITE, and `projects` keeps
    the larger count - an upgrade refreshes the reason and adds no place.

    Order is preserved (a stored row's own order first), so a re-run cannot reshuffle
    the evidence the operator is reading.
    """
    merged: List[dict] = []
    index: Dict[Tuple[str, str], dict] = {}
    for entry in list(existing) + list(incoming):
        if not isinstance(entry, dict):
            continue
        key = (str(entry.get("kind") or ""), str(entry.get("where") or ""))
        current = index.get(key)
        if current is None:
            copy = dict(entry)
            index[key] = copy
            merged.append(copy)
            continue
        for field in ("detail", "source"):
            if entry.get(field):
                current[field] = entry[field]
        if entry.get("projects") is not None:
            current["projects"] = max(
                int(current.get("projects") or 0), int(entry["projects"] or 0)
            )
    return merged


def _suggestion_evidence(record: dict) -> List[dict]:
    """Where ONE suggestion came from, in the row's own words.

    A thin door onto `proposal_engine.suggestion_evidence`, kept here because this is
    the module the product calls: the rule lives in the engine so the CLI's `--root`
    mode - which may not import an app module - reads the SAME implementation, and
    the harness and the queue cannot drift about why a row is in the list.
    """
    return proposal_engine.suggestion_evidence(record)

def _project_roots(session: Session, scope: str = "") -> Optional[frozenset]:
    """The walk-relative subtree each PROJECT's bundle marker names, or `None`.

    `None` and the empty set mean different things and only one of them is safe:
    `None` is "this library names no project inside this scope, so the suggestion
    queue is not entitled to assume a project topology" and leaves PROJECT-SOURCE
    admission OFF, exactly as it was before `Mf-994l` - a fresh install, or a library
    whose projects were all made by hand, must not lose its whole queue to a rule
    about project scopes. An EMPTY set would refuse every entry.

    `bundle_service` is imported HERE, lazily, because it imports this module at
    module scope; the walk-root rule itself is `bundle_drift.walk_root`'s and the
    marker reader is `project_service.bundle_marker_of`'s, so the suggester cannot
    disagree with the drift notice about where a project's folder is.
    """
    import bundle_service  # imported here: bundle_service imports THIS module

    tree = bundle_service.project_walk_roots(session, scope)
    return frozenset(tree) if tree else None


def _cached_maker_statements(
    session: Session, scope: str = "", places: Optional[AbstractSet[str]] = None,
) -> List[dict]:
    """The maker statements the CACHED fact bags hold - never a document opened.

    The facts are `curator_measure.facts_json`, exactly the rows the Curator already
    measured, restored through `curator_cache.facts_from_json`; `document_statements`
    then reads `metadata`/`provenance` out of them. That is the whole contract: a
    suggestion run may not open a file, and the monkeypatched readers in
    `test_vocabulary_service.py` fail the run if one is touched.

    `places` is the set of level paths this walk will look at, and it is a RELEVANCE
    bound as much as a cost one: a statement from a folder the queue cannot propose is
    evidence about nothing, and parsing every `facts_json` in a large library to throw
    most of the answers away is a cost paid on every pass. `None` reads them all, which
    only a caller that wants the whole library (the CLI's own report) should ask for.
    """
    root = scope.strip("/")
    prefix = f"{root}/" if root else ""
    statements: List[dict] = []
    seen = set()
    rows = session.execute(text(
        "SELECT path, facts_json FROM curator_measure WHERE facts_json IS NOT NULL"
    )).fetchall()
    for path, facts_json in rows:
        cleaned = (path or "").strip("/")
        if not cleaned:
            continue
        if root and cleaned != root and not cleaned.startswith(prefix):
            continue
        if places is not None and cleaned not in places:
            continue
        try:
            payload = json.loads(facts_json or "null")
        except (TypeError, ValueError):
            continue
        facts = curator_cache.facts_from_json(payload)
        for item in proposal_engine.document_statements([facts]):
            key = (item["name"], item["where"], item["kind"])
            if key in seen:
                continue
            seen.add(key)
            statements.append(item)
    return statements


def _derive(session: Session, scope: str = "") -> dict:
    """Read-only extraction of `suggest()`'s inputs, shared with `_plan_rebuild`.

    One function so the queue `suggest()` upserts and the queue a rebuild keeps can
    never be derived from two different inputs: the walk, the container counts, the
    project scopes, the cached document statements, the engine's vocabulary, the
    rejected vocab keys and the two proposal lists all come from here.

    `maker_proposals` is `vocabulary["suggestions"]` minus the operator's rejected
    vocab keys, each `{name, record, tier, evidence, witness_rows, aliases}`.
    `system_proposals` is the project-recorded system names with `suggest()`'s exact
    conditions (`fold` against confirmed systems and aliases).

    The tree is read ONCE (`_cached_tree`) so the levels the walk covers and the model
    paths `container_counts()` scores containers over cannot disagree. `containers`
    and `scope` reach the engine's SUGGESTION half only - `groups`, `makers` and
    `candidates` are byte-identical with and without them.

    `library = load(session)` is also the vocabulary SOURCE the `Mf-qvn9` drop-prefix
    post-pass reads, which is why `--db` needs no code of its own for that rule: the DB
    door's known set is the CONFIRMED maker keys and their displays, the alias keys
    whose owner value is a confirmed maker key, the `library.rejected` keys, plus this
    run's own PRE-FILTER `suggestions` (every tier, straight out of
    `maker_vocabulary()`). A stored `suggested` row confers no authority - neither
    directly nor through the alias map - so a suggestion cannot drop a container of
    itself.
    """
    library = load(session)
    tree = _cached_tree(session, scope)
    walk = _levels_from_tree(tree)
    containers = proposal_engine.container_counts(tree["models"])
    hints = effective_signposts()
    projects = _project_roots(session, scope)
    statements = _cached_maker_statements(
        session, scope, places={level["path"] for level in walk},
    )
    vocabulary = proposal_engine.maker_vocabulary(
        walk, projects=projects, statements=statements,
        containers=containers, scope=scope,
        library=library, tunables=tunables(session), signposts=hints,
    )
    rejected_names = set()
    for row in session.exec(select(models.VocabularyMaker)).all():
        if row.status != "rejected":
            continue
        for spelling in _spellings(row):
            folded = vocab_key(spelling)
            if folded:
                rejected_names.add(folded)
    maker_proposals: List[dict] = []
    for key, record in vocabulary.get("suggestions", {}).items():
        canonical = record.get("canonical") or key
        # `Mf-tysi`: a whole-name suggestion's key is `_vendor_key(canonical)`, which
        # `vocab_key(key)` already folds - the canonical is checked too so a rejected
        # spelling cannot come back under a key that folds differently.
        if vocab_key(key) in rejected_names or vocab_key(canonical) in rejected_names:
            continue
        maker_proposals.append({
            "name": canonical,
            "record": record,
            "tier": str(record.get("tier") or "tree"),
            "evidence": _suggestion_evidence(record),
            "witness_rows": int(record.get("count") or 0),
            "aliases": [
                spelling
                for spelling in (record.get("spellings") or {})
                if spelling != canonical
            ],
        })
    confirmed_systems = set(library.systems)
    system_proposals: List[dict] = []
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
            system_proposals.append({
                "name": entry.strip(),
                "record": None,
                "tier": None,
                "evidence": [evidence],
                "witness_rows": 1,
                "aliases": [],
            })
    return {
        "library": library,
        "walk": walk,
        "hints": hints,
        "projects": projects,
        "statements": statements,
        "vocabulary": vocabulary,
        "rejected_names": rejected_names,
        "maker_proposals": maker_proposals,
        "system_proposals": system_proposals,
    }


def suggest(
    session: Session,
    ctx: Optional[audit.AuditContext] = None,
    *,
    scope: str = "",
    actor: str = "system",
) -> dict:
    """Propose what THIS tree demonstrates and nobody has decided yet.

    Makers come from the bounded NAME walk rebuilt from CACHED ROWS
    (`_cached_levels`): no directory is listed, no document is read and no archive is
    opened, so suggesting is cheap enough to run on every pass and cannot fail on a
    mount that went away. A run that already failed promotion is a candidate with its
    evidence and witness count - that IS the suggestion - and a name the operator
    rejected is filtered inside `maker_vocabulary()`, so it cannot reappear here.

    Systems come from the rows that already record one: a project carrying a system
    this library has not confirmed is real evidence ("a project already says this"),
    and it is the only place a system name can come from without guessing at
    capitalised words. Everything else is the operator's own `add`.

    `suggest()` is UPSERT-ONLY for every name the gates still ADMIT: a name the
    collapsed list stops proposing keeps its existing `suggested` row until the
    operator rejects it, so a rule change that merely ranks a name lower never
    silently shrinks the queue - and that is why this door is safe to run on every
    pass. `Mf-994l` adds the ONE exception, stated rather than hidden: a stored
    `suggested` row whose own NAME the current gates REFUSE is WITHDRAWN: on a
    whole-library run, only if every place the row's stored evidence names is a level
    that run covered, never if a system points at it, and reversibly (the audit entry
    is an ordinary `before` snapshot, so `undo()` puts it back). The queue the owner sees WILL shrink the first time this build runs; that
    is the ticket's purpose, not a side effect.

    What `suggest()` does NOT do is WITHDRAW a row its rules no longer PROPOSE. A name
    whose every run still survives the gates keeps its stored row however low it now
    ranks, so a stale row an older build stored (`source: "ancestor"` - a tier
    `Mf-y6hs` retired) is left exactly where it is by this door: only the
    whole-library `rebuild()` deletes the rows the rules stopped proposing. That is
    the upsert-only contract this door has always had, stated here because the rebuild
    is where an operator sees the difference.

    Two rejection spaces meet here and they are deliberately different:

    * `LibraryVocabulary.rejected` is FOLD space and stays that way. It filters the
      engine's per-vendor-key records at the source, and widening it to the leet fold
      would let a rejected `Vell 5` drop a confirmed `Vell S` out of PLACEMENT - a
      rejection is a name question, and placement is where a wrong answer moves files;
    * the set built below is VOCAB space and lives only on this suggestion surface.
      The engine's `suggestions` are keyed by `vocab_key`, so comparing a vocab key
      against fold-space rejections would never match; re-reading the rejected ROWS
      and folding their spellings is what makes "a rejected spelling suppresses its
      folded twin" true without touching the placement key.

    THE UPGRADE CAVEAT, stated precisely, because `Mf-qvn9`'s drop-prefix rule changes
    what is PROPOSED and nothing about what is STORED: the rule stops PROPOSING a
    `container`-tier suggestion that is a drop of a maker the vocabulary already knows,
    and it adds NO deletion path here. An already-stored drop-shaped `suggested` row
    whose stored evidence `source` is `container` or `documented` is NOT withdrawn by
    `suggest()` - that evidence is what the `Mf-994l` exemption protects from the
    withdrawal pass, which would otherwise refuse the row's token shape as
    `numeric-token`. Clearing such a row is `rebuild()`'s job (its delete pass is
    unchanged: suggested, not proposed, not declined_kept, coverable, not pointed-at),
    so the operator runs `vocabulary-rebuild`. Legacy rows whose stored evidence carries
    no such `source` are still withdrawn by the existing `Mf-994l` rules.
    """
    derived = _derive(session, scope)
    # Read ONCE: `maker_vocabulary` ranked with it and the rank pass below stamps
    # with it, so two reads could disagree about the lexicon one run used.
    hints = derived["hints"]
    protect = _pointed_at_maker_ids(session)
    added = 0
    # `suggestions`, not `candidates`: the collapsed, signpost-ranked list. `candidates`
    # still reports every honest run, but proposing all of them is the noise this
    # ticket exists to remove, and a name whose every run is generic vocabulary is a
    # CATEGORY (`Studio Miniatures`) and is not proposed at all.
    for proposal in derived["maker_proposals"]:
        if _upsert_suggestion(
            session, "maker", proposal["name"],
            evidence=proposal["evidence"], witness_rows=proposal["witness_rows"],
            aliases=proposal["aliases"], protect=protect,
        ):
            added += 1
    for proposal in derived["system_proposals"]:
        if _upsert_suggestion(
            session, "system", proposal["name"],
            evidence=proposal["evidence"], witness_rows=proposal["witness_rows"],
            aliases=proposal["aliases"],
        ):
            added += 1

    # The queue's DEFAULT order is the STORED `rank_points`, so this run stamps EVERY
    # row of BOTH kinds - not only the ones it just upserted. The stored rank IS the
    # `order=rank` order, so a row left unranked is a row the queue cannot sort: the
    # route only falls back to the witness sort while a whole table has no stamp at
    # all, and one stale row would pin the rest of that table to the wrong date. One
    # pass over two tables, inside this run's transaction, so no reader sees half a
    # ranking; assigning an unchanged value is free (SQLAlchemy only writes the dirty
    # ones) and a lexicon edit therefore re-ranks at THIS run, as documented.
    rank_stamp = signpost_stamp(hints)
    for each in KINDS:
        for row in session.exec(select(_MODEL[each])).all():  # type: ignore[attr-defined]
            row.rank_points = rank_points_for(row.canonical_name, hints)
            row.rank_stamp = rank_stamp
            session.add(row)

    # The queue's SECOND answer, and the one `Mf-994l` adds: a stored `suggested` row
    # whose NAME the current gates refuse is withdrawn. Four guards, and each one is a
    # different question:
    #
    # 1. WHOLE-LIBRARY - "no token window survives" is a claim about every level, so a
    #    scoped run makes no such claim;
    # 2. THE ROW WAS SEEN - every FOLDER its own stored evidence names must be a level
    #    this walk covered. A document or a handle names a file or an identity, not a
    #    place the scan visits, so it neither qualifies nor disqualifies the row. `PLACEMENT_SCAN_DEPTH` drops a deeper directory from every
    #    real library, so this is asked PER ROW rather than as one "was the walk
    #    complete" flag: a depth bound is a documented bound, and a guard on it would
    #    mean the withdrawal never fires at all;
    # 3. NEVER A DECIDED ROW - only `status == "suggested"`;
    # 4. NEVER ONE A SYSTEM POINTS AT - `system.maker_id` has no `ON DELETE`, so a
    #    refused deletion would fail the whole batch.
    #
    # It is journalled as ordinary `before` snapshots, so the existing `undo()` replays
    # it with no change at all - the reprieve is a real reprieve, and the next run
    # withdraws again, which the CHANGELOG states.
    withdrawn: List[int] = []
    withdrawal_batch = ""
    if not scope.strip("/"):
        # Guard 2 compares a STORED label against a WALK path, and the two spell the
        # library root differently: `_witness_places` and `suggestion_evidence` write
        # "the library root", a walk level writes "." or "". Both spellings are
        # accepted in both directions, because a row witnessed at the root is the most
        # ordinary row there is and silently exempting all of them would be a hole
        # from the first post-upgrade run onward.
        journal: List[dict] = []
        for row in session.exec(select(models.VocabularyMaker)).all():
            if row.status != "suggested":
                continue
            if proposal_engine.suggestion_refusal(row.canonical_name, hints) is None:
                continue
            # `Mf-qfok`: the refusal above is asked with its STRICT default
            # (`tier=None`) on purpose. The container tier's name relaxation belongs to
            # a name CONTAINER evidence admitted, and a stored row's own evidence
            # already carries that (`source: "container"` / `"documented"`, the
            # exemption below) - so a legacy or run-mined single-token row is still
            # noise and is still withdrawn.
            # `Mf-tysi`: a row whose stored evidence says a CONTAINER or a DOCUMENT
            # admitted it carries a whole folder/document name, and a real name may
            # carry a packaging word (`of`, `the`, `print`). The refusal above is a
            # claim about the TOKEN SHAPE, not about the evidence, so it must not
            # delete a name the evidence itself admitted: skip a row whose stored
            # evidence has any entry with a `container` or `documented` source. A
            # legacy row (no `source`) and a document-only or handle-only row are
            # unchanged.
            if any(
                str(entry.get("source") or "") in {"container", "documented"}
                for entry in _evidence(row)
            ):
                continue
            # Only a row this run actually SAW: every place its stored evidence names
            # must be a level the walk covered. `PLACEMENT_SCAN_DEPTH` is a documented
            # bound, not a truncated run, so a library with a deep path must still lose
            # its noise - but a row whose evidence sits BELOW the bound is one the run
            # cannot speak for, and a refusal it cannot justify is not performed.
            # Only FOLDER witnesses are PLACES in this walk, and a row that names NO
            # folder is not disqualified by that: a document's `where` is a file
            # (`flyer.pdf p2`) and a handle's is `@name`, neither of which is a level
            # the scan visits, so counting them would exempt every document-witnessed
            # row for ever. "Every folder it names was covered" is VACUOUSLY true for a
            # row that names none, which is the right answer: the refusal is a claim
            # about the NAME, and the walk question is only ever "is there a place I
            # did not look at that might change this". An empty `evidence_json` is the
            # same case - no place claims, no place to check.
            places = [
                str(entry.get("where") or "")
                for entry in _evidence(row)
                if isinstance(entry, dict) and str(entry.get("kind") or "") == "folder"
            ]
            if not all(_place_coverable(place) for place in places):
                continue
            if _systems_pointing_at(session, int(row.id or 0)):
                continue
            journal.append({"action": "delete", "before": _snapshot("maker", row)})
            session.delete(row)
            withdrawn.append(int(row.id or 0))
        if journal:
            withdrawal_batch = uuid.uuid4().hex
            audit.stage(
                session,
                ctx,
                audit.Event(
                    audit.VOCABULARY_DECISION,
                    "withdraw:.",
                    {"batch": withdrawal_batch, "action": "withdraw", "kind": "maker",
                     "actor": actor, "scope": scope, "rows": journal},
                ),
            )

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
             "scope": scope, "suggested": added, "withdrawn": len(withdrawn)},
        ),
    )
    if not scope.strip("/"):
        # Only a WHOLE-LIBRARY run has finished the question "is there anything to
        # suggest in this library?". A scoped run answers about one folder, so it
        # must not silence the unrun sentence everywhere else - and a run that raised
        # never reaches this line, so a failed pass reads as unrun too.
        settings_service.set_setting(
            SUGGESTION_RUN_KEY,
            json.dumps({"completed_at": _now()}, sort_keys=True),
            session=session,
        )
    session.commit()
    invalidate_current()
    curator_cache.invalidate_vocab_revision()
    return {
        "suggested": added,
        "revision": revision(session),
        "withdrawn": len(withdrawn),
        "withdrawn_batch": withdrawal_batch,
    }


# --- rebuilding the queue under the current rules ----------------------------

_REBUILD_TIER_ORDER: Tuple[str, ...] = (
    "documented", "container", "sibling", "tree", "name", "unjudged",
)


def _rebuild_record(kind: str, snapshot: dict) -> dict:
    """A snapshot as a mutable plain record the rebuild simulation can carry."""
    record = dict(snapshot)
    record["kind"] = kind
    record["aliases"] = list(snapshot.get("aliases") or [])
    record["evidence"] = list(snapshot.get("evidence") or [])
    return record


def _record_spellings(record: dict) -> List[str]:
    """Every spelling a plain record covers: canonical name and aliases."""
    return [record["canonical_name"], *(record.get("aliases") or [])]


def _index_add(index: dict, row_id: int, spellings: Sequence[str]) -> None:
    for spelling in spellings:
        key = vocab_key(spelling)
        if key:
            index.setdefault(key, set()).add(int(row_id))


def _index_remove(index: dict, row_id: int, spellings: Sequence[str]) -> None:
    for spelling in spellings:
        key = vocab_key(spelling)
        ids = index.get(key)
        if ids is not None:
            ids.discard(int(row_id))
            if not ids:
                index.pop(key, None)


def _plan_rebuild(session: Session) -> dict:
    """The ONE read-only rebuild decision: simulate the whole-library re-derivation.

    Returns `{"counts": ..., "decisions": [...]}`. Every decision here is what
    `rebuild()` executes, and `_plan_vocabulary_rebuild` reports these counts, so the
    sentence the operator confirms is about the run that will happen rather than a
    parallel estimate.

    The simulation runs on plain records built from `_snapshot` and uses the same
    `_decide_upsert` the upsert path uses. It mirrors `suggest()`: the all-spellings
    `vocab_key` index is the match, the maker upsert protects `system.maker_id`
    targets, and the two delete passes clear only `suggested` rows the current rules
    no longer propose. Nothing decided is ever deleted, renamed or reset.
    """
    derived = _derive(session, "")
    hints = derived["hints"]
    rank_stamp = signpost_stamp(hints)
    pointed_at = _pointed_at_maker_ids(session)

    state: Dict[str, Dict[int, dict]] = {}
    before: Dict[str, Dict[int, dict]] = {}
    for kind in KINDS:
        model = _MODEL[kind]
        state[kind] = {}
        before[kind] = {}
        for row in session.exec(select(model)).all():  # type: ignore[attr-defined]
            snapshot = _snapshot(kind, row)
            row_id = int(snapshot["id"])
            before[kind][row_id] = snapshot
            state[kind][row_id] = _rebuild_record(kind, snapshot)

    index: Dict[str, Dict[str, set]] = {kind: {} for kind in KINDS}
    for kind in KINDS:
        for row_id, record in state[kind].items():
            _index_add(index[kind], row_id, _record_spellings(record))

    decisions: List[dict] = []
    proposed: Dict[str, set] = {kind: set() for kind in KINDS}
    declined_kept: Dict[str, set] = {kind: set() for kind in KINDS}
    tier_by_id: Dict[int, str] = {}
    creates = 0
    merges = 0
    clears = 0
    next_temp = -1

    def upsert(kind: str, proposal: dict) -> None:
        nonlocal creates, merges, next_temp
        name = proposal["name"]
        key = vocab_key(name)
        if not key:
            return
        match_ids = sorted(index[kind].get(key, set()))
        matches = [
            _match_snapshot(state[kind][row_id])
            for row_id in match_ids
            if row_id in state[kind]
        ]
        decision = _decide_upsert(
            kind, name, proposal["evidence"], proposal["witness_rows"],
            proposal.get("aliases"), matches,
            pointed_at if kind == "maker" else set(),
        )
        if decision["empty"]:
            return
        if decision["decline"]:
            for row_id in match_ids:
                record = state[kind].get(row_id)
                if record is not None and record["status"] == "suggested":
                    declined_kept[kind].add(row_id)
            return
        if decision["survivor_id"] is None:
            temp = next_temp
            next_temp -= 1
            record = {
                "kind": kind,
                "id": temp,
                "name": decision["rename"],
                "canonical_name": decision["rename"],
                "aliases": list(decision["aliases"]),
                "status": "suggested",
                "evidence": list(decision["evidence"]),
                "witness_rows": int(decision["witness_rows"]),
                "decided_by": None,
                "decided_at": None,
                "maker_id": None,
                "impact_rows": 0,
                "impact_moves": 0,
                "impact_bytes": 0,
                "impact_as_of": None,
                "impact_vocab_revision": 0,
                "impact_system_vocab_revision": 0,
                "impact_rule_stamp": "",
                "impact_facts_fingerprint": "",
                "rank_points": 0,
                "rank_stamp": "",
            }
            state[kind][temp] = record
            _index_add(index[kind], temp, _record_spellings(record))
            decisions.append({
                "op": "create", "kind": kind, "id": temp,
                "name": decision["rename"],
                "aliases": list(decision["aliases"]),
                "evidence": list(decision["evidence"]),
                "witness_rows": int(decision["witness_rows"]),
            })
            proposed[kind].add(temp)
            if kind == "maker":
                tier_by_id[temp] = proposal.get("tier") or "tree"
            creates += 1
            return
        survivor_id = int(decision["survivor_id"])
        survivor = state[kind][survivor_id]
        _index_remove(index[kind], survivor_id, _record_spellings(survivor))
        for deleted_id in decision["deletes"]:
            deleted_id = int(deleted_id)
            record = state[kind].pop(deleted_id, None)
            if record is not None:
                _index_remove(index[kind], deleted_id, _record_spellings(record))
            merges += 1
        survivor["name"] = decision["rename"]
        survivor["canonical_name"] = decision["rename"]
        survivor["aliases"] = list(decision["aliases"])
        survivor["evidence"] = list(decision["evidence"])
        survivor["witness_rows"] = int(decision["witness_rows"])
        _index_add(index[kind], survivor_id, _record_spellings(survivor))
        decisions.append({
            "op": "upsert", "kind": kind, "id": survivor_id,
            "deletes": [int(value) for value in decision["deletes"]],
            "rename": decision["rename"],
            "aliases": list(decision["aliases"]),
            "evidence": list(decision["evidence"]),
            "witness_rows": int(decision["witness_rows"]),
        })
        proposed[kind].add(survivor_id)
        if kind == "maker":
            tier_by_id[survivor_id] = proposal.get("tier") or "tree"

    for proposal in derived["maker_proposals"]:
        upsert("maker", proposal)
    for proposal in derived["system_proposals"]:
        upsert("system", proposal)

    # The system delete pass: suggested systems the current rules no longer propose.
    for system_id in list(state["system"].keys()):
        record = state["system"][system_id]
        if record["status"] != "suggested":
            continue
        if system_id in proposed["system"] or system_id in declined_kept["system"]:
            continue
        _index_remove(index["system"], system_id, _record_spellings(record))
        del state["system"][system_id]
        decisions.append({"op": "delete", "kind": "system", "id": system_id})
        clears += 1

    # The maker delete pass, with the three guards: never a decided row (the loop
    # skips any non-suggested row), never a maker a system points at, never a row
    # whose stored folder evidence the walk cannot cover.
    skipped_pointed_at = 0
    skipped_uncovered = 0
    for maker_id in list(state["maker"].keys()):
        record = state["maker"][maker_id]
        if record["status"] != "suggested":
            continue
        if maker_id in proposed["maker"] or maker_id in declined_kept["maker"]:
            continue
        if maker_id in pointed_at:
            skipped_pointed_at += 1
            continue
        places = [
            str(entry.get("where") or "")
            for entry in record.get("evidence") or []
            if isinstance(entry, dict) and str(entry.get("kind") or "") == "folder"
        ]
        if not all(_place_coverable(place) for place in places):
            skipped_uncovered += 1
            continue
        _index_remove(index["maker"], maker_id, _record_spellings(record))
        del state["maker"][maker_id]
        decisions.append({"op": "delete", "kind": "maker", "id": maker_id})
        clears += 1

    # The rank pass over both tables, as `suggest()` does.
    for kind in KINDS:
        for record in state[kind].values():
            record["rank_points"] = rank_points_for(record["canonical_name"], hints)
            record["rank_stamp"] = rank_stamp

    keep_makers = sum(
        1 for record in state["maker"].values() if record["status"] == "suggested"
    )
    keep_systems = sum(
        1 for record in state["system"].values() if record["status"] == "suggested"
    )
    keep = keep_makers + keep_systems
    by_tier = {bucket: 0 for bucket in _REBUILD_TIER_ORDER}
    for row_id, record in state["maker"].items():
        if record["status"] != "suggested":
            continue
        if row_id in proposed["maker"] and row_id in tier_by_id:
            tier = tier_by_id[row_id]
        else:
            tier = "unjudged"
        by_tier[tier if tier in by_tier else "name"] += 1
    updated = 0
    for kind in KINDS:
        for row_id, record in state[kind].items():
            if row_id in before[kind] and before[kind][row_id] != record:
                updated += 1
    counts = {
        "clear": clears,
        "merge": merges,
        "create": creates,
        "updated": updated,
        "keep": keep,
        "keep_makers": keep_makers,
        "keep_systems": keep_systems,
        "by_tier": by_tier,
        "skipped_pointed_at": skipped_pointed_at,
        "skipped_uncovered": skipped_uncovered,
    }
    return {"counts": counts, "decisions": decisions}


def rebuild(
    session: Session,
    ctx: Optional[audit.AuditContext],
    *,
    actor: str,
    operation_id: str = "",
    should_stop=None,
) -> dict:
    """Re-derive the whole suggestion queue under the current rules, undoably.

    Executes `_plan_rebuild`'s decisions in ONE transaction: capture the snapshots,
    apply upserts (makers then systems), rank both tables, delete non-proposed
    suggested systems, then makers with the three guards, diff the journal, stage ONE
    `vocabulary.decision` event carrying the batch and the full before/after journal,
    write the completion marker and commit.

    Cancel is honest: `should_stop` is checked after the derivation and before the
    journal/marker/commit. On stop the session is rolled back and the result says
    `cancelled: True` with an empty batch - no journal, no marker, no commit - so an
    operation that was cancelled never advertises an undo it cannot honour.

    The completion marker `curator.suggestion_run` is written on every whole-library
    rebuild, including a no-op, so the queue's empty state can say the run happened.
    """
    plan = _plan_rebuild(session)
    counts = plan["counts"]
    if should_stop is not None and should_stop():
        session.rollback()
        return {**counts, "batch": "", "revision": revision(session), "cancelled": True}

    before: Dict[str, Dict[int, dict]] = {kind: {} for kind in KINDS}
    for kind in KINDS:
        model = _MODEL[kind]
        for row in session.exec(select(model)).all():  # type: ignore[attr-defined]
            before[kind][int(row.id or 0)] = _snapshot(kind, row)

    id_map: Dict[int, int] = {}
    for decision in plan["decisions"]:
        kind = decision["kind"]
        model = _MODEL[kind]

        def real_id(value: int) -> int:
            return int(id_map.get(int(value), int(value)))

        if decision["op"] == "create":
            created = model(
                name=decision["name"],
                canonical_name=decision["name"],
                aliases_json=json.dumps(decision["aliases"], sort_keys=True),
                status="suggested",
                evidence_json=json.dumps(decision["evidence"], sort_keys=True),
                witness_rows=int(decision["witness_rows"]),
            )
            session.add(created)
            session.flush()
            id_map[int(decision["id"])] = int(created.id or 0)
        elif decision["op"] == "upsert":
            survivor = session.get(model, real_id(decision["id"]))
            for deleted_id in decision["deletes"]:
                row = session.get(model, real_id(deleted_id))
                if row is not None:
                    session.delete(row)
            session.flush()
            if survivor is not None:
                survivor.name = decision["rename"]
                survivor.canonical_name = decision["rename"]
                survivor.aliases_json = json.dumps(decision["aliases"], sort_keys=True)
                survivor.evidence_json = json.dumps(decision["evidence"], sort_keys=True)
                survivor.witness_rows = int(decision["witness_rows"])
                session.add(survivor)
        elif decision["op"] == "delete":
            row = session.get(model, real_id(decision["id"]))
            if row is not None:
                session.delete(row)
    session.flush()

    hints = effective_signposts()
    rank_stamp = signpost_stamp(hints)
    for kind in KINDS:
        model = _MODEL[kind]
        for row in session.exec(select(model)).all():  # type: ignore[attr-defined]
            row.rank_points = rank_points_for(row.canonical_name, hints)
            row.rank_stamp = rank_stamp
            session.add(row)
    session.flush()

    after: Dict[str, Dict[int, dict]] = {kind: {} for kind in KINDS}
    for kind in KINDS:
        model = _MODEL[kind]
        for row in session.exec(select(model)).all():  # type: ignore[attr-defined]
            after[kind][int(row.id or 0)] = _snapshot(kind, row)

    if should_stop is not None and should_stop():
        session.rollback()
        return {**counts, "batch": "", "revision": revision(session), "cancelled": True}

    journal: List[dict] = []
    for kind in ("system", "maker"):
        for row_id in sorted(before[kind]):
            if row_id not in after[kind]:
                journal.append({"action": "delete", "before": before[kind][row_id]})
    for kind in KINDS:
        for row_id in sorted(before[kind]):
            if row_id in after[kind] and before[kind][row_id] != after[kind][row_id]:
                journal.append({"action": "update", "before": before[kind][row_id]})
    for kind in KINDS:
        for row_id in sorted(after[kind]):
            if row_id not in before[kind]:
                journal.append({"action": "create", "before": None, "after": after[kind][row_id]})

    batch = uuid.uuid4().hex
    audit.stage(
        session,
        ctx,
        audit.Event(
            audit.VOCABULARY_DECISION,
            "rebuild:.",
            {
                "batch": batch,
                "action": "rebuild",
                "kind": "maker",
                "actor": actor,
                "scope": "",
                "operation_id": operation_id,
                "rows": journal,
                "clear": counts["clear"],
                "merge": counts["merge"],
                "create": counts["create"],
                "updated": counts["updated"],
                "keep": counts["keep"],
                "keep_makers": counts["keep_makers"],
                "keep_systems": counts["keep_systems"],
                "by_tier": counts["by_tier"],
                "skipped_pointed_at": counts["skipped_pointed_at"],
                "skipped_uncovered": counts["skipped_uncovered"],
            },
        ),
    )
    settings_service.set_setting(
        SUGGESTION_RUN_KEY,
        json.dumps({"completed_at": _now()}, sort_keys=True),
        session=session,
    )
    session.commit()
    invalidate_current()
    curator_cache.invalidate_vocab_revision()
    return {**counts, "batch": batch, "revision": revision(session), "cancelled": False}


# --- decisions ---------------------------------------------------------------

_DECISIONS = ("confirm", "rename", "merge", "split", "reject", "add", "add_list",
              "reject_pair")


def name_problem(name: str) -> Optional[str]:
    """Why one typed name cannot become a row, or None when it can.

    The two tokens are the wire reasons `add_list` reports per refused line, and the
    order is fixed: length first, then control characters. A 201-character line that
    also carries a tab is reported once, as `too_long`, and the refusal never echoes
    the name back.
    """
    if len(name) > NAME_MAX_LENGTH:
        return "too_long"
    if any(ord(character) < 32 or ord(character) == 127 for character in name):
        return "control_character"
    return None


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _snapshot(kind: str, row) -> dict:
    """One row's full state, for the audit `before`/`after` and for undo to replay.

    The ten DERIVED columns travel with the snapshot so a deleted row recreated by
    `_apply_snapshot` comes back byte-for-byte, not with its `impact_*`/`rank_*`
    columns reset to defaults. An older snapshot (recorded before these keys existed)
    omits them, and `_apply_snapshot` writes each one only when it is present.
    """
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
        "impact_rows": int(row.impact_rows or 0),
        "impact_moves": int(row.impact_moves or 0),
        "impact_bytes": int(row.impact_bytes or 0),
        "impact_as_of": row.impact_as_of,
        "impact_vocab_revision": int(row.impact_vocab_revision or 0),
        "impact_system_vocab_revision": int(row.impact_system_vocab_revision or 0),
        "impact_rule_stamp": str(row.impact_rule_stamp or ""),
        "impact_facts_fingerprint": str(row.impact_facts_fingerprint or ""),
        "rank_points": int(row.rank_points or 0),
        "rank_stamp": str(row.rank_stamp or ""),
    }


def _apply_snapshot(session: Session, snapshot: dict) -> None:
    """Write one snapshot back onto its row, creating it when it was deleted.

    The ten DERIVED columns are written ONLY when the snapshot carries them, so every
    older audit event still replays: a missing key leaves the column at its default
    rather than zeroing it from an absent field.
    """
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
    if "impact_rows" in snapshot:
        row.impact_rows = int(snapshot["impact_rows"] or 0)
    if "impact_moves" in snapshot:
        row.impact_moves = int(snapshot["impact_moves"] or 0)
    if "impact_bytes" in snapshot:
        row.impact_bytes = int(snapshot["impact_bytes"] or 0)
    if "impact_as_of" in snapshot:
        row.impact_as_of = snapshot["impact_as_of"]
    if "impact_vocab_revision" in snapshot:
        row.impact_vocab_revision = int(snapshot["impact_vocab_revision"] or 0)
    if "impact_system_vocab_revision" in snapshot:
        row.impact_system_vocab_revision = int(snapshot["impact_system_vocab_revision"] or 0)
    if "impact_rule_stamp" in snapshot:
        row.impact_rule_stamp = str(snapshot["impact_rule_stamp"] or "")
    if "impact_facts_fingerprint" in snapshot:
        row.impact_facts_fingerprint = str(snapshot["impact_facts_fingerprint"] or "")
    if "rank_points" in snapshot:
        row.rank_points = int(snapshot["rank_points"] or 0)
    if "rank_stamp" in snapshot:
        row.rank_stamp = str(snapshot["rank_stamp"] or "")
    session.add(row)


def _canonical_taken(
    session: Session,
    kind: str,
    canonical: str,
    *,
    ignore: Iterable[int],
    with_aliases: bool = False,
) -> bool:
    """Whether this spelling is already a row of this kind; `ignore` names the caller's own.

    The comparison is in VOCAB space, always. Two spellings of one name are one name
    on this screen, so an operator retyping `V3LLM00R Forge` beside `Vellmoor Forge`
    is refused and pointed at the row that already exists - refusing in fold space
    would accept the twin and create exactly the duplicate the collapse removed.

    `with_aliases` widens the question by one row: a spelling that only appears in
    somebody's `aliases_json` is taken too, so `rename` and `add` cannot mint a row
    whose name is another row's recorded spelling.

    `undo()` MUST keep the default. Restoring a merged-away loser while the winner
    still carries that spelling as an alias is precisely the state an undo is there to
    create; an alias-aware check would refuse every merge undo and report the loser as
    "taken" by the row it was merged into. Mutation: pass `with_aliases=True` from
    `undo()` and merge becomes the one decision this app cannot take back.
    """
    skip = set(ignore)
    wanted = vocab_key(canonical)
    for row in session.exec(select(_MODEL[kind])).all():  # type: ignore[attr-defined]
        if int(row.id or 0) in skip:
            continue
        if vocab_key(row.canonical_name) == wanted:
            return True
        if with_aliases and any(vocab_key(alias) == wanted for alias in _aliases(row)):
            return True
    return False


def _canonical_keys(session: Session, kind: str) -> set[str]:
    """Every spelling already taken by a row of this kind, in VOCAB key space.

    The same question `_canonical_taken(..., with_aliases=True)` asks one name at a
    time, answered for every name in one scan so a 500-line paste reads the table
    once. It adds `canonical_name` and every alias, and NOT `row.name`: the per-name
    check compares those two columns only, and a scan that widened the question would
    refuse a spelling the single `add` accepts.
    """
    keys: set[str] = set()
    for row in session.exec(select(_MODEL[kind])).all():  # type: ignore[attr-defined]
        keys.add(vocab_key(row.canonical_name))
        for alias in _aliases(row):
            keys.add(vocab_key(alias))
    return keys


def _pair_id(kind: str, left: str, right: str) -> str:
    """One refused pair, in the ONE spelling the settings row stores.

    The two keys are sorted, so the pair reads the same whichever order the operator
    clicked them in and the list cannot hold both orderings of one refusal. The keys
    are VOCAB keys: a refusal is a statement about the names a person was shown.
    """
    first, second = sorted((vocab_key(left), vocab_key(right)))
    return f"{kind}|{first}|{second}"


def rejected_pairs() -> List[str]:
    """The stored pair ids, oldest first; a malformed row reads as none.

    A settings value nobody can parse is not an error worth a 500 on a read: the
    questions come back, which is a smaller problem than a queue that will not open.
    Entries are filtered by shape so a hand-edited blob cannot smuggle a comparison
    this module does not understand into the filter.
    """
    raw = settings_service.get_setting(REJECTED_PAIRS_KEY)
    try:
        parsed = json.loads(raw or "[]")
    except (TypeError, ValueError):
        return []
    if not isinstance(parsed, list):
        return []
    return [entry for entry in parsed if isinstance(entry, str) and entry.count("|") == 2]


def _write_rejected_pairs(session: Session, pairs: Sequence[str]) -> List[str]:
    """Store the list, FIFO-pruning the oldest past the cap; returns what was stored.

    The write joins the CALLER's transaction on purpose: the settings change and the
    audit row that records it must land together, or an undo has a journal entry for a
    list nobody wrote.
    """
    kept = list(dict.fromkeys(pairs))[-REJECTED_PAIRS_MAX:]
    settings_service.set_setting(REJECTED_PAIRS_KEY, json.dumps(kept), session=session)
    return kept


# --- proposals ---------------------------------------------------------------


def _shared_word(left: str, right: str) -> str:
    """The first token two vocab keys have in common, for the operator-voice sentence.

    Evidence order, not alphabetical: the sentence exists to name the part a person
    would point at (`grimhollow` / `grim hollow forge` share nothing, but
    `vellmoor studio` / `vellmoor studios` share `vellmoor`).
    """
    for token in left.split():
        if token in set(right.split()):
            return token
    return ""


def _why(verdict: dict, left_name: str, right_name: str) -> str:
    """One sentence a person would say to a colleague, with no mechanism in it.

    Two shapes because the two branches reach a pair for different reasons: a prefix
    pair is one name plus words, and a near-score pair is the same words spelled
    differently. Wording that names a rule (`the distance is 0.98`) would answer a
    question nobody asked; the operator wants to know whether these are one company.
    """
    extras = verdict.get("extra_tokens") or []
    if verdict.get("prefix") and extras:
        return f"{left_name} is the same name as {right_name} with {' and '.join(extras)} added."
    shared = _shared_word(verdict["left"], verdict["right"])
    if shared:
        return f"{left_name} and {right_name} are spelled almost the same and share {shared}."
    return f"{left_name} and {right_name} are spelled almost the same."


def _witnesses_disjoint(left_row, right_row) -> bool:
    """True when each side was witnessed in its own places and nowhere in common.

    This is the guard rail's flag, and the pair it flags is the one that must be
    PROPOSED and never applied on its own: two spellings each carrying their own
    folders are two names a person should look at, not a machine's merge. A row with
    no witnesses at all does not clear the bar - "one side has nothing" is not
    evidence of two names.
    """
    if int(left_row.witness_rows or 0) <= 0 or int(right_row.witness_rows or 0) <= 0:
        return False
    left_places = {entry.get("where") for entry in _evidence(left_row)}
    right_places = {entry.get("where") for entry in _evidence(right_row)}
    return not (left_places & right_places)


def proposals(session: Session) -> dict:
    """The pairs of SUGGESTED names a person should be shown, and why.

    Computed from ROWS ONLY: one read per kind, one pure pair walk over the keys the
    rows carry, one settings list. Nothing here reads a document, opens an archive or
    walks the library, so opening the panel costs the same on a library of ten drops
    and one of a hundred thousand.

    Both kinds are asked SEPARATELY, so a maker is never proposed against a system:
    what a name IS has to be decided before two names can be asked whether they are
    one, and a merge across kinds is not a decision this app offers.

    Only `suggested` rows take part. A confirmed or rejected row is a decision the
    operator already made, and asking again is the behaviour the review queue exists
    to avoid. A row whose key is empty is skipped rather than proposed as the empty
    name.

    `would_move`/`would_move_rows` are the two rows' STORED impact scalars summed, which
    is equivalent BY CONSTRUCTION to the preview the panel used to compute:
    `operations_runner._vocabulary_impact` calls
    `prepare_impact(session, yield_hook=_yield_to_the_loop)` - the SAME defaults the
    route used (`scope=""`, `with_suggestions=False`), the hook being only the
    interpreter-yield that keeps `/health` answering, not a different measurement -
    and then `batch.impact(kind, names)`, then `record_impact` per name, so the stored
    scalar IS the route's number. Both rows of a pair are `suggested`, both are in that
    operation's work list, and the fold is injective over distinct `vocab_key`s, so the
    two rows can never collapse into one.
    Nothing is recomputed here and nothing is nulled: the integers stay the last stored
    sum, and the two fields beside them say how much to trust it. `would_move_as_of` is
    the CONSERVATIVE MINIMUM of the two rows' `impact_as_of`, because a sum is only as
    current as its oldest half, and it is null while either row is unmeasured: a sum
    containing a placeholder zero cannot be dated. `would_move_stale` is true when
    either row's four stamps no longer hold.

    A proposal is a QUESTION. Accepting one posts a `merge`, refusing one posts
    `reject_pair`, and neither happens here.
    """
    hints = effective_signposts()
    rejected = set(rejected_pairs())
    # Read ONCE for the whole panel, like `list_rows` does: every pair's staleness is
    # compared against this one era, so two pairs cannot be dated against two worlds.
    stamps = current_stamps(session)
    pairs: List[dict] = []
    for kind in KINDS:
        rows = session.exec(
            select(_MODEL[kind]).order_by(_MODEL[kind].id)  # type: ignore[attr-defined]
        ).all()
        by_key: Dict[str, object] = {}
        for row in rows:
            if row.status != "suggested":
                continue
            key = vocab_key(row.canonical_name)
            if not key:
                continue
            # Defensive `setdefault` on the lowest id: the fold means two rows cannot
            # share a key any more, but a library written before it did is not an
            # error worth a 500 on a read.
            by_key.setdefault(key, row)
        for verdict in proposal_engine.name_pair_proposals(sorted(by_key), hints):
            left, right = verdict["left"], verdict["right"]
            if _pair_id(kind, left, right) in rejected:
                continue
            left_row = by_key[left]
            right_row = by_key[right]
            measured = [row.impact_as_of for row in (left_row, right_row) if row.impact_as_of]
            pairs.append({
                "kind": kind,
                "ids": [int(left_row.id or 0), int(right_row.id or 0)],
                "names": [left_row.canonical_name, right_row.canonical_name],
                "keys": [left, right],
                "witnesses": [int(left_row.witness_rows or 0), int(right_row.witness_rows or 0)],
                "score": verdict["score"],
                "prefix": bool(verdict["prefix"]),
                "extra_tokens": list(verdict.get("extra_tokens") or []),
                "both_witnessed_disjoint": _witnesses_disjoint(left_row, right_row),
                "would_move": int(left_row.impact_moves or 0) + int(right_row.impact_moves or 0),
                "would_move_rows": int(left_row.impact_rows or 0) + int(right_row.impact_rows or 0),
                "would_move_as_of": min(measured) if len(measured) == 2 else None,
                "would_move_stale": (
                    row_staleness(left_row, stamps)[0]
                    or row_staleness(right_row, stamps)[0]
                ),
                "why": _why(verdict, left_row.canonical_name, right_row.canonical_name),
            })
    # Witnesses before names: the pair standing on the most evidence is the one worth
    # reading first, and the router does not re-sort - every number on a pair is read
    # from its two rows here, so the order a caller sees is the order computed here.
    pairs.sort(key=lambda pair: (pair["kind"], -sum(pair["witnesses"]),
                                 pair["names"][0].casefold()))
    return {"revision": revision(session), "pairs": pairs}


def _maker_index(session: Session) -> Tuple[Dict[str, int], Dict[int, str]]:
    """The maker table read ONCE: folded name -> first id, and id -> display name.

    `by_fold` resolves a system's `maker` with `setdefault`, the same first-match-wins
    the single `add` scan had when it broke on the first maker whose folded name
    matched. `by_id` is what `row_out` renders the association from. One scan serves
    both on an `add_list` paste so 500 systems are linked and rendered without 500
    maker reads.
    """
    by_fold: Dict[str, int] = {}
    by_id: Dict[int, str] = {}
    for maker in session.exec(select(models.VocabularyMaker)).all():
        maker_id = int(maker.id or 0)
        by_id[maker_id] = maker.canonical_name
        by_fold.setdefault(fold(maker.canonical_name), maker_id)
    return by_fold, by_id


def _create_added(
    session: Session,
    kind: str,
    model,
    *,
    canonical: str,
    aliases: Iterable[str],
    maker: Optional[str],
    actor: str,
    stamp: str,
    makers_by_key: Optional[Dict[str, int]] = None,
) -> object:
    """Build and add one operator-typed row; the caller flushes and journals it.

    One shape for `add` and every created line of `add_list`: `confirmed`, the same
    operator evidence entry, aliases stripped, deduped and sorted, and (for a system)
    the maker association resolved against `makers_by_key` - one maker read per paste,
    not one per line. The row is added but NOT flushed: `add_list` flushes the whole
    paste once after its loop, and the journal snapshot is taken once the id exists.
    """
    cleaned = [str(alias).strip() for alias in aliases if str(alias).strip()]
    evidence = {
        "kind": "operator",
        "where": actor,
        "detail": "you typed this name; the engine never proposed it",
    }
    created = model(
        name=canonical, canonical_name=canonical,
        aliases_json=json.dumps(sorted(set(cleaned)), sort_keys=True),
        status="confirmed", evidence_json=json.dumps([evidence], sort_keys=True),
        witness_rows=0, decided_by=actor, decided_at=stamp,
    )
    if kind == "system" and maker:
        if makers_by_key is None:
            makers_by_key, _ = _maker_index(session)
        maker_id = makers_by_key.get(fold(str(maker)))
        if maker_id is not None:
            created.maker_id = maker_id
    session.add(created)
    return created


def _journal_created(kind: str, created, before: List[dict],
                     changed: List[object]) -> None:
    """Record one created row: the undo journal entry and the decision answer."""
    before.append({
        "action": "create",
        "before": None,
        "after": _snapshot(kind, created),
    })
    changed.append(created)


def apply_decision(
    session: Session,
    ctx: Optional[audit.AuditContext],
    decision: dict,
    *,
    actor: str,
) -> dict:
    """Apply one decision, in the caller's transaction, as an audited batch.

    Eight decisions now. Seven of them move ROWS - `confirm`, `rename`, `merge`,
    `split`, `reject`, `add` and `add_list` - and each one journals every row it
    touched so undo can replay it. `add_list` is the bulk door: one paste of typed
    names creates the new ones under one batch, one commit and one undo, and reports
    per line why the rest were skipped. The eighth, `reject_pair`, moves no row at
    all: it records that two names are NOT the same name, which is a fact about a
    QUESTION, and it is stored in the one settings row `REJECTED_PAIRS_KEY` names.
    That list is capped and FIFO-pruned, so the oldest refusals can be asked about
    again; the CHANGELOG and the proposals route say so rather than promising
    "never".

    Returns `{"batch", "changed", "add_list"}`: `add_list` is the per-line report
    for the bulk door and None for the other actions. `changed` is empty for
    `reject_pair`: a pair is not a row, and rendering a settings list as one would be
    a lie on the wire. The caller stages nothing else: every row this touches is
    emitted as one `vocabulary.decision` event carrying the batch id and the row's
    `before`/`after`, which is both the audit trail and the undo journal.
    """
    action = str(decision.get("action") or "")
    if action not in _DECISIONS:
        raise VocabularyError(f"action must be one of {', '.join(_DECISIONS)}", "action")
    kind = str(decision.get("kind") or "maker")
    model = _model(kind)
    batch = uuid.uuid4().hex
    before: List[dict] = []
    changed: List[object] = []
    report: Optional[dict] = None
    makers_by_id: Optional[Dict[int, str]] = None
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
        if _canonical_taken(session, kind, canonical, ignore=[int(row.id or 0)],
                            with_aliases=True):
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
        for row in rows:
            if row is target:
                continue
            if kind == "maker":
                # `system.maker_id REFERENCES maker(id)` carries NO `ON DELETE` and the
                # connection runs with `PRAGMA foreign_keys=ON`, so deleting a maker
                # that a confirmed system points at fails the whole batch with
                # `FOREIGN KEY constraint failed` - measured, on this tree. Re-point
                # every such system at the winner first, one journal entry each, INSIDE
                # this batch: an undo then puts the association back exactly where it
                # was instead of leaving it pointing at a maker the undo re-created.
                #
                # These entries are NOT added to `changed`: the response answers the
                # decision that was asked for, and a system rendered as a maker row
                # would be a lie on the wire.
                for system in session.exec(
                    select(models.VocabularySystem).where(
                        models.VocabularySystem.maker_id == int(row.id or 0)
                    )
                ).all():
                    before.append({"action": "update", "before": _snapshot("system", system)})
                    system.maker_id = int(target.id or 0)
                    session.add(system)
            before.append({"action": "delete", "before": _snapshot(kind, row)})
            session.delete(row)
        # The winner takes its new spelling only AFTER the rows that still hold it are
        # deleted, and the flush pins that order. `canonical_name` carries a UNIQUE
        # index, so an operator who chooses the LOSER's spelling as the surviving name
        # (`merge ids=[1, 2] canonical_name="MOTH Studios"` where row 2 owns it) would
        # otherwise get `UNIQUE constraint failed: maker.canonical_name`: the target's
        # UPDATE and the loser's DELETE land in one flush, and SQLAlchemy emits every
        # UPDATE before every DELETE. Measured on this tree, and reachable from the
        # queue's own merge dialog; the delete-then-assign order costs nothing.
        session.flush()
        target.aliases_json = json.dumps(sorted(set(aliases)), sort_keys=True)
        target.canonical_name = canonical
        target.status = "confirmed"
        target.decided_by = actor
        target.decided_at = stamp
        session.add(target)
        changed.append(target)

    elif action == "reject_pair":
        # A pair is a SETTINGS fact, not a row: nothing about this library's names
        # changed, so there is nothing to create, rename or delete. It lives in its own
        # bounded settings row and is pruned FIFO at the cap.
        names = [str(name).strip() for name in decision.get("names") or []
                 if str(name).strip()]
        if len(names) != 2:
            raise VocabularyError("reject_pair needs exactly two names", "names")
        pair = _pair_id(kind, names[0], names[1])
        stored = rejected_pairs()
        # A COPY, not the live list: the append below mutates `stored`, and the journal
        # has to hold the list as it was BEFORE this decision or undo would "restore"
        # the very refusal it is undoing.
        before.append({"action": "rejected_pair", "before": {"pairs": list(stored)}})
        if pair not in stored:
            stored.append(pair)
        _write_rejected_pairs(session, stored)
        # `changed` stays empty: what moved is the settings list, recorded in `before`
        # and in the audit entry staged below.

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

    elif action == "add_list":
        names = [str(name) for name in decision.get("names") or []]
        lines = len(names)
        if lines == 0:
            raise VocabularyError("names must name at least one line", "names")
        if lines > ADD_LIST_MAX_LINES:
            raise VocabularyError(
                f"one paste can name at most {ADD_LIST_MAX_LINES} lines; "
                f"this one named {lines}",
                "names",
            )
        keys = _canonical_keys(session, kind)
        maker = decision.get("maker")
        makers_by_key: Optional[Dict[str, int]] = None
        if kind == "system":
            makers_by_key, makers_by_id = _maker_index(session)
        seen: set[str] = set()
        added = 0
        already_exist = 0
        duplicates_in_paste = 0
        blanks = 0
        invalid: List[dict] = []
        created_rows: List[object] = []
        for index, raw in enumerate(names, start=1):
            # One element is ONE line: the client splits lines, the server only
            # trims this element (so a per-element trailing `\r` is gone). An invalid
            # line is reported before `seen`, so a repeated invalid line is reported
            # twice as invalid rather than once as a duplicate.
            line = raw.strip()
            if not line:
                blanks += 1
                continue
            problem = name_problem(line)
            if problem is not None:
                invalid.append({"line": index, "reason": problem})
                continue
            key = vocab_key(line)
            if key in seen:
                duplicates_in_paste += 1
                continue
            seen.add(key)
            if key in keys:
                already_exist += 1
                continue
            # `add_list` takes `names` and optional `maker` only: any `aliases` on
            # the request are unused per action, so a paste must not stamp the same
            # alias list onto every row or let a supplied alias enter the taken set.
            created = _create_added(
                session, kind, model, canonical=line,
                aliases=[],
                maker=maker, actor=actor, stamp=stamp,
                makers_by_key=makers_by_key,
            )
            created_rows.append(created)
            keys.add(key)
            added += 1
        # One flush for the whole paste: the journal snapshots below need the ids,
        # and `changed` stays in paste order.
        session.flush()
        for created in created_rows:
            _journal_created(kind, created, before, changed)
        report = {
            "lines": lines,
            "added": added,
            "already_exist": already_exist,
            "duplicates_in_paste": duplicates_in_paste,
            "blanks": blanks,
            "invalid": invalid,
        }

    elif action == "add":
        canonical = str(decision.get("canonical_name") or "").strip()
        if not canonical:
            raise VocabularyError("canonical_name is required", "canonical_name")
        problem = name_problem(canonical)
        if problem == "too_long":
            raise VocabularyError(
                f"a name can be at most {NAME_MAX_LENGTH} characters",
                "canonical_name",
            )
        if problem == "control_character":
            raise VocabularyError(
                "a name cannot contain control characters", "canonical_name"
            )
        if _canonical_taken(session, kind, canonical, ignore=[], with_aliases=True):
            raise VocabularyError(f"'{canonical}' is already a {kind} in this library",
                                  "canonical_name")
        created = _create_added(
            session, kind, model, canonical=canonical,
            aliases=decision.get("aliases") or [],
            maker=decision.get("maker"), actor=actor, stamp=stamp,
        )
        session.flush()
        _journal_created(kind, created, before, changed)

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
    if kind == "system" and makers_by_id is None:
        makers_by_id = {
            int(maker.id or 0): maker.canonical_name
            for maker in session.exec(select(models.VocabularyMaker)).all()
        }
    # The stamps are read ONCE for the batch, and the impact served here is whatever is
    # STORED: a decision moves names, not files, so it neither computes an impact nor
    # repairs a stamp - the next `vocabulary-impact` run does both.
    stamps = current_stamps(session)
    signposts = effective_signposts()
    return {
        "batch": batch,
        "changed": [
            row_out(kind, row, makers_by_id=makers_by_id, signposts=signposts,
                    stamps=stamps)
            for row in changed if getattr(row, "id", None) is not None
        ],
        "add_list": report,
    }


def undo(session: Session, ctx: Optional[audit.AuditContext], batch: str, *,
         actor: str) -> dict:
    """Replay one batch's `before` state; report every row that could NOT be restored.

    The journal is the audit log, which is APPEND-ONLY and never pruned
    (`migrations.py` installs triggers that refuse UPDATE and DELETE on
    `audit_events`), so a batch's rows stay replayable for the life of the install.
    A row is skipped, never guessed at: a name that another decision has since taken
    is reported with the reason.

    Two things replay here that are not row edits. A `rejected_pair` entry restores
    the whole stored pair list, so the refused question is asked again on the next
    read. And a maker merge journals the SYSTEMS it re-pointed in the same batch, so
    one batch id undoes both the merge and the associations it moved - which is why
    each entry is restored under ITS OWN kind rather than the event's.

    A re-pointed system is the one entry that DEPENDS on another: it may only name a
    maker this undo actually put back. Restoring a merged-away loser is refused when
    its spelling has since become another row's name, and a system aimed back at the
    maker that was never re-created would be a dangling `maker_id` - `PRAGMA
    foreign_keys=ON` then fails the whole undo at the commit, outside this loop's
    guard, and the operator gets a 500 instead of an answer. So an association whose
    maker is missing is SKIPPED AND REPORTED like every other unrestorable entry, and
    the system keeps pointing at the winner that still exists.

    A CREATED row carries the mirror constraint: a maker this batch created cannot be
    removed while a system outside the batch points at it, so that too is a skip that
    names the system holding it rather than a delete that fails the whole undo.

    REBUILD batches are guarded in `_ascii_nocase` space - the real UNIQUE index
    constraint (`COLLATE NOCASE`) - where every other batch keeps the `vocab_key`
    rule. Both per-kind indexes are built ONCE before the events loop and kept in
    lockstep as rows are restored or created-then-removed, so a 1,283-row replay is
    linear rather than a table scan per entry. A rebuild batch already undone through
    either door refuses a second replay instead of half-restoring it.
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
            f"no vocabulary decision with batch '{batch}': the audit log has no "
            "retention window, so a batch that is absent was never recorded",
            "batch",
        )
    details: List[dict] = []
    for (detail_json,) in events:
        try:
            detail = json.loads(detail_json or "{}")
        except (TypeError, ValueError):
            continue
        if isinstance(detail, dict):
            details.append(detail)
    is_rebuild = any(detail.get("action") == "rebuild" for detail in details)
    if is_rebuild:
        already = session.execute(
            text(
                "SELECT 1 FROM audit_events WHERE action = :action "
                "AND json_extract(detail_json, '$.batch') = :batch LIMIT 1"
            ),
            {"action": audit.VOCABULARY_UNDO, "batch": batch},
        ).first()
        if already is not None:
            raise VocabularyError("this rebuild has already been undone", "batch")

    by_vocab_key: Dict[str, Dict[str, set]] = {}
    by_nocase: Dict[str, Dict[str, set]] = {}
    for kind in KINDS:
        model = _MODEL[kind]
        vocab_index: Dict[str, set] = {}
        nocase_index: Dict[str, set] = {}
        for row in session.exec(select(model)).all():  # type: ignore[attr-defined]
            row_id = int(row.id or 0)
            vocab_index.setdefault(vocab_key(row.canonical_name), set()).add(row_id)
            nocase_index.setdefault(_ascii_nocase(row.canonical_name), set()).add(row_id)
        by_vocab_key[kind] = vocab_index
        by_nocase[kind] = nocase_index

    def index_add(entry_kind: str, row_id: int, canonical: str) -> None:
        by_vocab_key[entry_kind].setdefault(vocab_key(canonical), set()).add(row_id)
        by_nocase[entry_kind].setdefault(_ascii_nocase(canonical), set()).add(row_id)

    def index_discard(entry_kind: str, row_id: int, canonical: str) -> None:
        for index, key in (
            (by_vocab_key, vocab_key(canonical)),
            (by_nocase, _ascii_nocase(canonical)),
        ):
            ids = index[entry_kind].get(key)
            if ids is not None:
                ids.discard(row_id)
                if not ids:
                    index[entry_kind].pop(key, None)

    restored = 0
    skipped: List[dict] = []
    for detail in details:
        kind = detail.get("kind") or "maker"
        use_nocase = detail.get("action") == "rebuild"
        for entry in reversed(detail.get("rows") or []):
            if entry.get("action") == "rejected_pair":
                # A pair has no row to replay: what it moved was a settings list, and
                # putting the whole previous list back is the only faithful undo. This
                # is checked before the `snapshot is None` guard because a pair entry
                # deliberately carries no snapshot of a row.
                previous = (entry.get("before") or {}).get("pairs") or []
                _write_rejected_pairs(session, previous)
                restored += 1
                continue
            if entry.get("action") == "create":
                # A row this batch CREATED is undone by removing it again. There is
                # no `before` state to replay, so the created snapshot is what names
                # the row - and a row that has since been edited by another decision
                # is left alone and reported.
                #
                # The kind comes from the SNAPSHOT when it carries one: a maker merge
                # now journals system rows in the same batch, and the event's kind
                # would address the wrong table. Every historical snapshot already
                # carries `kind`, so the fallback only serves a journalled entry from
                # before that was true.
                created = entry.get("after") or {}
                created_kind = created.get("kind") or kind
                row = session.get(_model(created_kind), created.get("id")) if created else None
                if row is None:
                    continue
                # The MIRROR of the re-point guard below: a row this batch CREATED
                # may not be removed while a row OUTSIDE the batch points at it.
                # `system.maker_id REFERENCES maker(id)` carries no `ON DELETE` and
                # this connection runs with `PRAGMA foreign_keys=ON`, so deleting a
                # maker a system still names fails the WHOLE undo - measured at this
                # tree's final `session.commit()`, outside this loop's per-entry guard,
                # with `IntegrityError: FOREIGN KEY constraint failed` on `DELETE FROM
                # maker`, which is the 500 this skip report exists to replace. A
                # created SYSTEM row stays unguarded: nothing in the schema references
                # `system.id`.
                if created_kind == "maker":
                    dependents = _systems_pointing_at(session, int(row.id or 0))
                    if dependents:
                        skipped.append({
                            "id": int(created.get("id") or 0),
                            "reason": _points_at_the_maker(dependents),
                        })
                        continue
                if row.status == created.get("status") and _aliases(row) == list(
                    created.get("aliases") or []
                ):
                    index_discard(created_kind, int(row.id or 0), row.canonical_name)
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
            # Per-ENTRY kind, for the same reason: a merge batch holds maker and system
            # snapshots side by side, and forcing the event's kind would restore a
            # system's state onto a maker row (or fail to find one).
            entry_kind = snapshot.get("kind") or kind
            snapshot = dict(snapshot, kind=entry_kind)
            maker_ref = snapshot.get("maker_id") if entry_kind == "system" else None
            if maker_ref is not None and session.get(
                models.VocabularyMaker, int(maker_ref)
            ) is None:
                skipped.append({
                    "id": snapshot["id"],
                    "reason": (
                        f"the maker this {entry_kind} belonged to ({int(maker_ref)}) could "
                        "not be restored, so the association is left where the batch put it"
                    ),
                })
                continue
            current = session.get(_model(entry_kind), int(snapshot["id"]))
            try:
                # No `with_aliases` here, deliberately: restoring a merged-away loser
                # while the winner still carries its spelling as an alias is the state
                # undo exists to create. A rebuild batch is guarded in the real
                # DB constraint's own space (`_ascii_nocase` == COLLATE NOCASE); every
                # other batch keeps the `vocab_key` rule.
                taken_index = by_nocase if use_nocase else by_vocab_key
                wanted = (
                    _ascii_nocase(snapshot["canonical_name"])
                    if use_nocase
                    else vocab_key(snapshot["canonical_name"])
                )
                if any(
                    other_id != int(snapshot["id"])
                    for other_id in taken_index[entry_kind].get(wanted, set())
                ):
                    skipped.append({
                        "id": snapshot["id"],
                        "reason": (
                            f"'{snapshot['canonical_name']}' now belongs to another {entry_kind}, "
                            "so the old row cannot be restored"
                        ),
                    })
                    continue
                if current is not None:
                    index_discard(entry_kind, int(snapshot["id"]), current.canonical_name)
                _apply_snapshot(session, snapshot)
                index_add(entry_kind, int(snapshot["id"]), snapshot["canonical_name"])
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
