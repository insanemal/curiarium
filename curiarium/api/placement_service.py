"""What confirming a vocabulary name WOULD change: rows, moves and bytes per candidate.

The review queue's third question ("what does this change?") must be answerable
without paying for a pass. This module answers it from what the Curator ALREADY has:
the cached engine facts in `curator_measure` and the causal graph between them. No
document is read, no archive is opened, no directory is re-walked - a preview is a
pure function over cached facts, which is why it is safe to ask per keystroke.

Two rules that keep the preview honest:

* the BASELINE decides every cached row once, and a candidate re-decides only the
  rows it can reach - its name's token runs, its ancestors, its provider handles, and
  every row under a casing-variant pair whose record it changes - then reports the
  DIFF. That reachable set is a superset by construction, so a candidate that changes
  nothing reports zeros rather than a guess; `_impact_reference()` keeps the old
  decide-everything-twice implementation as the test oracle that proves it;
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
from typing import Callable, Dict, List, Optional, Sequence, Tuple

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
# row, the configured import area, and the archive shapes whose zips are their own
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

# How often `ImpactBatch`'s own loops hand the GIL back when a caller asks for it. 64
# rows is a few milliseconds of work: often enough that `/health` never waits behind a
# whole baseline pass, rare enough that the hook itself costs nothing.
YIELD_EVERY_ROWS = 64


def proposed_under_maker(proposed: str, maker: Optional[str]) -> bool:
    """True when any ANCESTOR component of `proposed` folds to the maker's name.

    Never the basename: a top-level lift `import/Foo -> Foo` is not "under Foo",
    which is what keeps an unconfirmed own-name proposal from reading as a move
    into the suggestion's folder.
    """
    if not proposed or not maker:
        return False
    target = proposal_engine.fold_name(maker)
    if not target:
        return False
    parts = [part for part in proposed.strip("/").split("/") if part]
    return any(proposal_engine.fold_name(component) == target for component in parts[:-1])


def inside_import_area(path: str, area: str) -> bool:
    """True when `path` sits strictly inside the configured import area folder."""
    if not area or "/" not in path:
        return False
    return proposal_engine._split_name_match(path.split("/", 1)[0], (area,))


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


def _creator_value(facts: object) -> Optional[str]:
    """A row's measured creator name, or None when it has none."""
    metadata = getattr(facts, "metadata", None) or {}
    creator = metadata.get("creator") or {}
    value = creator.get("value") if isinstance(creator, dict) else None
    return value or None


def _creator_groups(rows: Sequence[Tuple[str, object]]) -> Dict[Tuple[str, str], int]:
    """How many rows share each `(parent, vendor)` creator group.

    The EXACT grouping `placement_rows()` uses - `(_parent_of(rel) or ".",
    _vendor_key(creator))` over every measured row - so a corroborated creator is
    real evidence here too: the `creator` rule fires on >= `creator_corroboration`
    rows in the group, and without this count every preview and planner answer
    silently disagreed with the pass.
    """
    groups: Dict[Tuple[str, str], int] = {}
    for rel, facts in rows:
        value = _creator_value(facts)
        if not value:
            continue
        key = (proposal_engine._parent_of(rel) or ".", proposal_engine._vendor_key(value))
        groups[key] = groups.get(key, 0) + 1
    return groups


def _creator_rows(rel: str, facts: object, groups: Dict[Tuple[str, str], int]) -> int:
    """This row's corroborating creator count, from its own `(parent, vendor)` group."""
    value = _creator_value(facts)
    if not value:
        return 0
    key = (proposal_engine._parent_of(rel) or ".", proposal_engine._vendor_key(value))
    return groups.get(key, 0)


def _decide_all(
    rows: Sequence[Tuple[str, object]],
    levels: Sequence[dict],
    library: proposal_engine.LibraryVocabulary,
    tunables: proposal_engine.PlacementTunables,
) -> Dict[str, dict]:
    """Decide every cached row under one vocabulary; the baseline or a preview.

    `creator_rows` carries the same grouping `placement_rows()` uses, so a
    corroborated creator is real evidence here as well.
    """
    walk = proposal_engine.maker_vocabulary(levels, library=library, tunables=tunables)
    variants = proposal_engine.placement_variants(levels, library=library)
    groups = _creator_groups(rows)
    decisions: Dict[str, dict] = {}
    for rel, facts in rows:
        try:
            decisions[rel] = proposal_engine.placement(
                facts,
                levels=levels,
                current=rel,
                walk_vocabulary=walk,
                variants=variants,
                creator_rows=_creator_rows(rel, facts, groups),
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


def _token_runs(folded: str) -> set:
    """Every CONTIGUOUS token run of a folded name, at every length, unfiltered.

    This is the shape `_key_in()` matches: a whole-token run at any offset, and
    `_run_position()` asks the same question about the row's own name. It is
    deliberately NOT `maker_tokens()`: that drops numeric-only tokens and packaging
    words and caps a run at four, so it is a strict SUBSET of what a placement rule
    can match. Using it here would silently skip rows whose only witness is `Voron`
    or `Print City` - the short and the stopword-bearing names are exactly the ones a
    filtered set loses.
    """
    parts = folded.split()
    return {
        " ".join(parts[start:start + size])
        for size in range(1, len(parts) + 1)
        for start in range(len(parts) - size + 1)
    }


def _display_keys(library: proposal_engine.LibraryVocabulary, own_key: str) -> frozenset:
    """Every spelled key whose `maker_display` resolves to `own_key`, plus `own_key`.

    `maker_display`, `system_key` and `_handle_key` all resolve ALIASES FIRST, so a
    name can re-spell - or suppress - a pair whose member is spelled as its alias,
    without that member's raw fold being the added key at all. Derived from the
    library's OWN alias map (never from a maker-key scan), because the alias map is
    the thing the rules actually read; the preview library keeps that map IDENTICAL,
    which is what makes this one lookup answer both vocabularies.
    """
    if not own_key:
        return frozenset()
    aliases = {
        key for key, target in library.aliases.items() if library.maker_key(key) == own_key
    }
    return frozenset(aliases | {own_key})


def _name_channel_keys(library: proposal_engine.LibraryVocabulary, own_key: str) -> set:
    """The channel keys a NAME can reach a row through - the mirror of `_row_channel_keys`.

    CONTAINMENT DIRECTION, which is the whole reason this set is not expanded: every rule
    that reads a maker key against a row's text calls `_key_in(row_text, maker_key)` -
    the MAKER KEY must be the run and the row's text is the CONTAINER (`_run_position`,
    `_sibling_run` and `_named_vendors` all ask it exactly that way, and `_handle_key`
    is an exact-equality fold of the handle). So when the vocabulary gains exactly ONE
    key K, a row can only change if its own basename, an ancestor component or a
    provider handle CONTAINS K as a whole-token run - and `_row_channel_keys` already
    registers every contiguous run of exactly those three texts. A name therefore
    reaches a row through the KEYS it can add, never through their sub-runs.

    Mutation this set exists to prevent, measured: expand each key to
    `_token_runs()` on the NAME side too and every row that merely carries a shared
    house word (`Studios`, `Forge`, `Works`) is re-decided for every name carrying that
    word - ~1,000 rows per name on the live box's shape, which took the 1,283-name
    refresh from 37 s to 887 s across 11 chained operations, worse than the 297 s this
    batch was built to delete. The ROW-side runs stay unfiltered and are REQUIRED (a row
    must match a maker key at any offset, and `maker_tokens` is a strict subset of what
    `_key_in` can match, so filtering there would silently under-report); only the name
    side is filtered to the keys the vocabulary can actually gain.

    Those keys are the alias closure in BOTH directions, because
    `maker_vocabulary_resolve` renders one hop and `maker_display` takes another:

    * REVERSE (`_display_keys`): every key K whose `maker_key(K)` is the added key.
      Its `maker_display`/`system_key` re-spells to the added name, so rows keyed K
      (`_ancestor_maker`, `_nearest_system`, `_sibling_run`, `_variant_record`) change;
    * FORWARD: `maker_key(own_key)` itself. The walk's `declared_keys` is a set of
      `maker_key(key)` values, so adding a maker K contributes `maker_key(K)` - and if
      that resolves to a DIFFERENT key (K is spelled as an alias of a confirmed name),
      the key it lands on gains a record and saw nothing added under its own spelling.
      Mutation: key the walk on `own_key` alone and a confirmed alias never reaches the
      rows of the name it resolves to, which is a silent zero;
    * the COMPACT fold of each: `_handle_key` compares provider handles with the
      separators removed, so a handle `FatesEnd` must meet `fates end`.

    A row that lands here and does not actually change contributes zeros to `_diff`,
    which is cheap; under-inclusion ships wrong numbers, which is not.
    """
    roots = set(_display_keys(library, own_key))
    roots.add(library.maker_key(own_key))
    return roots | {key.replace(" ", "") for key in roots}


def _row_channel_keys(rel: str, facts: object, library: proposal_engine.LibraryVocabulary) -> set:
    """Every channel key a cached row can be reached by, built ONCE per batch.

    Five channels, exactly the ways `placement()` can read a name without walking:

    (a) every unfiltered token run of the folded BASENAME - the row's own name, which
        `_sibling_run`, `_named_vendors` and the `own_record` branch read;
    (b) the same for EVERY ancestor component - `_ancestor_maker` and
        `_nearest_system` read the folders above the row;
    (c) each provider HANDLE text in `facts.provenance["unresolved"]`, under both its
        compact fold and its alias-resolved key - `_handle_key` compares compacts and
        resolves aliases before either;
    (d) the basename's own fold, as a run of length N (named separately because
        `own_record = maker_map.get(own_key)` is an exact key read, not a run match);
    (e) the metadata CREATOR name, folded: its token runs, its compact fold and its
        alias-resolved key. Confirming a creator changes an import-area row's
        destination - unconfirmed it lifts to the top level with a confirm-maker
        note, confirmed it files under `Creator/<name>` (Mf-snso) - so without this
        channel the impact preview under-reports a creator confirmation.

    Mutation: use `maker_tokens()` for (a)/(b) and a row whose only witness is a
    numeric or stopword-bearing run is never re-decided, so the preview silently
    under-reports exactly the names the queue was asked about.
    """
    keys: set = set()
    base = _fold(os.path.basename(rel))
    keys |= _token_runs(base)
    parts = [part for part in rel.strip("/").split("/") if part]
    for component in parts[:-1]:
        keys |= _token_runs(_fold(component))
    provenance = getattr(facts, "provenance", None)
    if isinstance(provenance, dict):
        for item in provenance.get("unresolved") or []:
            # The HANDLE, not the URL: `_declared_handle` runs the engine's own
            # `_HANDLE_PATH` over the text and keys the handle it captured, so folding
            # the whole URL here would produce a compact that only matches a maker
            # named after the whole URL. A handle-only row whose basename carries no
            # token of the maker (the normal case: `Lantern Keep` with a `FatesEnd`
            # profile link) is reachable by this channel and nothing else.
            for match in proposal_engine._HANDLE_PATH.finditer(item.get("text") or ""):
                handle = _fold(match.group("handle"))
                if not handle:
                    continue
                keys.add(handle.replace(" ", ""))
                keys.add(library.maker_key(handle))
    metadata = getattr(facts, "metadata", None) or {}
    creator_entry = metadata.get("creator") or {}
    creator = creator_entry.get("value") if isinstance(creator_entry, dict) else None
    if creator:
        creator_fold = _fold(creator)
        if creator_fold:
            keys |= _token_runs(creator_fold)
            keys.add(creator_fold.replace(" ", ""))
            resolved = library.maker_key(creator_fold)
            keys.add(resolved)
            keys.add(resolved.replace(" ", ""))
    keys.add(base)
    return keys


def _pair_fingerprint(pair: dict) -> tuple:
    """A pair's FULL record, so "changed" means changed, not merely re-spelled."""
    return (tuple(pair["members"]), pair["canonical"], pair["also"], pair["why"])


def _changed_pair_members(base: Sequence[dict], preview: Sequence[dict]) -> List[Tuple[str, ...]]:
    """The member paths of every pair whose record differs between base and preview.

    Compared in BOTH directions on the whole record `(members, canonical, also, why)`:
    a canonical flip re-decides BOTH members' rows even when only one spelling won,
    and a pair the new vocabulary SUPPRESSES disappears from the preview list
    entirely, which is a change too (that is what a confirmed system does to a casing
    pair). Mutating this to "members only" would miss every re-spelling, which is the
    case the review queue is asked about most often.
    """
    base_by_members = {tuple(pair["members"]): _pair_fingerprint(pair) for pair in base}
    preview_by_members = {tuple(pair["members"]): _pair_fingerprint(pair) for pair in preview}
    changed: List[Tuple[str, ...]] = [
        members for members, record in preview_by_members.items()
        if base_by_members.get(members) != record
    ]
    changed.extend(members for members in base_by_members if members not in preview_by_members)
    return changed


def placement_variants_with(
    base: Sequence[dict],
    sizes: proposal_engine.VariantSizes,
    by_raw: Dict[str, List[dict]],
    by_resolved: Dict[str, List[dict]],
    library: proposal_engine.LibraryVocabulary,
    kind: str,
    name: str,
) -> List[dict]:
    """The preview `variants` list for adding ONE name, without rescanning the tree.

    `placement_variants()` is O(n²) over the top level (measured 5.83 s at 1,333
    directories) and `impact()` used to pay it once PER NAME. The pairs that can
    possibly move are the ones INCIDENT to the added name's alias closure: a member
    whose raw fold is `own_key`, and - the alias channel - a member whose raw fold
    resolves to `own_key` through `library.aliases`, because `_system_key` and
    `maker_display` resolve aliases FIRST. Those come out of the batch's incidence
    index keyed on BOTH forms, and each candidate's record is then recomputed against
    the PREVIEW library by the ONE rule builder (`proposal_engine._variant_record`),
    so no rule is duplicated here.

    A `system` addition SUPPRESSES a pair whose member folds (or alias-resolves) to
    it: the rebuilt record is None, so the pair is absent from the preview list rather
    than "changed", and the rows under it move back to whatever the remaining rules
    say - which is what the pass would do.

    `sizes.names` carries the top-level spellings so a caller can answer "is this name
    already a folder?". It is deliberately NOT used to mint pairs between the added
    name and its neighbours: `placement_variants()` pairs MEMBERS of the listing, and
    confirming a name adds no member to that listing, so a pair invented here would be
    a preview the pass never produces. The equality test against
    `placement_variants(levels, library=library_with(name))` is what pins that.

    Returns the list sorted EXACTLY as `placement_variants()` sorts it.
    """
    own_key = _fold(name)
    if not own_key:
        return list(base)
    preview = _with_name(library, kind, name)
    candidates: List[dict] = []
    seen: set = set()
    for key in sorted(_display_keys(preview, own_key)):
        for record in (*by_raw.get(key, ()), *by_resolved.get(key, ())):
            if id(record) in seen:
                continue
            seen.add(id(record))
            candidates.append(record)
    rebuilt: Dict[int, Optional[dict]] = {}
    for record in candidates:
        members = record["members"]
        rebuilt[id(record)] = proposal_engine._variant_record(
            record["level"],
            os.path.basename(members[0]),
            os.path.basename(members[1]),
            sizes,
            preview,
        )
    answer: List[dict] = []
    for record in base:
        if id(record) in rebuilt:
            replacement = rebuilt[id(record)]
            if replacement is None:
                continue
            answer.append(replacement)
            continue
        answer.append(record)
    answer.sort(key=lambda pair: (pair["level"], pair["members"][0].casefold(), pair["members"][1].casefold()))
    return answer


class ImpactBatch:
    """One library's impact answer, prepared ONCE for many names and BOTH kinds.

    `impact()` used to call `_decide_all()` per name, and `_decide_all` rebuilt the
    vocabulary walk AND the pair scan AND re-decided every cached row: ~0.23 s of
    marginal cost per name, so 1,283 names cost ~297 s and starved the API. The
    expensive facts are per BATCH, not per name:

    * the cached rows, the reconstructed listing, the vocabulary and the tunables;
    * `entry_token_index()` for that listing, so the sibling corroboration a decide
      makes is paid ONCE for the whole batch instead of once per row. This is the
      whole per-name gap: a top-level row corroborates its name against all ~1,300
      siblings, and re-tokenising them for every previewed name was 36 of a pass's 37
      seconds (3.6M `maker_tokens()` calls for 1,283 names, measured);
    * the `maker_vocabulary_groups()` accumulator - the ONLY part that reads the
      listing - so a preview is a cheap `maker_vocabulary_resolve()` against the
      preview library;
    * the baseline decisions, from one `placement()` pass over every row;
    * the pair index, from ONE top-level scan;
    * the AFFECTED-ROW KEY SET per row, and a path->rows bucket, so "which rows can
      this name reach" is a set intersection instead of a re-decide.

    Only the affected rows are re-decided against the preview and diffed with the same
    `_diff()`; every other row is identical BY CONSTRUCTION, and
    `_impact_reference()` - today's per-name rebuild, kept verbatim - is the oracle the
    equality test compares against item for item. One batch is reusable across many
    `impact()` calls and both kinds, which is what the `vocabulary-impact` workflow
    needs: one build, many cursors.
    """

    def __init__(
        self,
        rows: Sequence[Tuple[str, object]],
        levels: Sequence[dict],
        library: proposal_engine.LibraryVocabulary,
        tunables: proposal_engine.PlacementTunables,
        with_suggestions: bool,
        yield_hook: Optional[Callable[[], None]] = None,
    ) -> None:
        self.rows = list(rows)
        # The GIL hand-off the `vocabulary-impact` workflow passes: a batch build is a
        # solid stretch of pure Python (the baseline decides every cached row), and a
        # single-worker API must keep answering `/health` while it runs. Called every
        # `YIELD_EVERY_ROWS` rows; every other caller passes nothing and behaves exactly
        # as today. Mutation: drop the hook and the refresh holds the interpreter for
        # the length of the baseline pass, so one refresh is one app-wide stall.
        self.yield_hook = yield_hook
        self.levels = levels
        self.library = library
        self.tunables = tunables
        self.with_suggestions = with_suggestions
        self.facts: Dict[str, object] = {rel: facts for rel, facts in self.rows}
        # ONE creator grouping for the baseline and every preview, keyed exactly as
        # `placement_rows()` keys it: the `creator` rule needs the row's own group
        # count, and recomputing it per preview would be a per-name scan of every row.
        self.creator_groups = _creator_groups(self.rows)
        # ONE listing, one index, for the baseline pass and every preview: `levels` is
        # a per-batch fact and `_sibling_run` reads nothing else per row.
        self.tokens = proposal_engine.entry_token_index(levels)
        self.groups = proposal_engine.maker_vocabulary_groups(levels, tunables=tunables)
        self.walk = proposal_engine.maker_vocabulary_resolve(
            self.groups, library=library, tunables=tunables,
        )
        self.variants, self.sizes, self.by_raw, self.by_resolved = (
            proposal_engine.placement_variants_index(levels, library=library)
        )
        self.baseline: Dict[str, dict] = {}
        # The bytes of every row whose BASELINE decision moves. `_diff()` counts bytes
        # for every row that moves in the PREVIEW, changed or not, so the batch has to
        # start from this number and correct it for the affected rows only; summing
        # the affected subset alone would under-report a library with any other
        # pending move.
        self.move_bytes = 0
        for index, (rel, facts) in enumerate(self.rows):
            if self.yield_hook is not None and index % YIELD_EVERY_ROWS == 0:
                self.yield_hook()
            try:
                decision = proposal_engine.placement(
                    facts,
                    levels=levels,
                    current=rel,
                    walk_vocabulary=self.walk,
                    variants=self.variants,
                    creator_rows=_creator_rows(rel, facts, self.creator_groups),
                    library=library,
                    tunables=tunables,
                    token_index=self.tokens,
                )
            except Exception:
                # One malformed cached fact must not blank the whole preview; the row is
                # simply not part of the impact answer. `_decide_all` swallows it for the
                # same reason, and the reference path must stay the reference path.
                continue
            self.baseline[rel] = decision
            if int(decision.get("moves") or 0):
                self.move_bytes += int(decision.get("bytes") or 0)
        self.keys: Dict[str, set] = {}
        for index, (rel, facts) in enumerate(self.rows):
            if self.yield_hook is not None and index % YIELD_EVERY_ROWS == 0:
                self.yield_hook()
            self.keys[rel] = _row_channel_keys(rel, facts, library)
        # The same set inverted, so "which rows carry this key" is a bucket read rather
        # than a scan of 8,600 key sets per name. Mutation: scan the per-row sets and a
        # 1,283-name refresh pays 11M intersections of nothing in particular.
        self.by_key: Dict[str, List[str]] = {}
        for rel, row_keys in self.keys.items():
            for key in row_keys:
                self.by_key.setdefault(key, []).append(rel)
        # path -> every row at or under it, so "every row under BOTH member paths and
        # their descendants" is a bucket read. Mutation: match the path only and a
        # pair's own subtree rows are never re-decided.
        self.under: Dict[str, List[str]] = {}
        for rel, _facts in self.rows:
            parts = [part for part in rel.strip("/").split("/") if part]
            for size in range(1, len(parts) + 1):
                self.under.setdefault("/".join(parts[:size]), []).append(rel)

    def affected(self, kind: str, name: str, preview_variants: Sequence[dict]) -> set:
        """The rows a preview of `name` can possibly re-decide, from two channels.

        The KEY channel reaches rows whose basename, ancestor or handle carries a
        spelling of the name; the PAIR channel reaches every row under both members of
        every pair whose record changed - independent of any key match, because a
        canonical flip or a suppression re-decides those rows whatever their own names
        are (Oracle condition 1). Over-inclusion costs one `placement()` call whose diff
        is zeros; under-inclusion is a wrong number.
        """
        own_key = _fold(name)
        preview_library = _with_name(self.library, kind, name)
        rows: set = set()
        for key in _name_channel_keys(preview_library, own_key):
            rows.update(self.by_key.get(key, ()))
        for members in _changed_pair_members(self.variants, preview_variants):
            for member in members:
                rows.update(self.under.get(member, ()))
        return rows

    def _delta(self, kind: str, name: str) -> Dict[str, int]:
        """The three numbers for one name, from the affected rows only.

        The preview passes the SAME `creator_rows` grouping `placement_rows()` uses,
        so a corroborated creator is real evidence in every preview as well.
        """
        preview_library = _with_name(self.library, kind, name)
        preview_walk = proposal_engine.maker_vocabulary_resolve(
            self.groups, library=preview_library, tunables=self.tunables,
        )
        preview_variants = placement_variants_with(
            self.variants, self.sizes, self.by_raw, self.by_resolved,
            self.library, kind, name,
        )
        rows = 0
        moves = 0
        delta = 0
        for rel in self.affected(kind, name, preview_variants):
            base = self.baseline.get(rel)
            if base is None:
                # The baseline could not decide this row, so today's `_diff()` never
                # sees it in either direction - matching that is the exactness claim.
                continue
            if int(base.get("moves") or 0):
                delta -= int(base.get("bytes") or 0)
            try:
                preview = proposal_engine.placement(
                    self.facts[rel],
                    levels=self.levels,
                    current=rel,
                    walk_vocabulary=preview_walk,
                    variants=preview_variants,
                    creator_rows=_creator_rows(rel, self.facts[rel], self.creator_groups),
                    library=preview_library,
                    tunables=self.tunables,
                    token_index=self.tokens,
                )
            except Exception:
                continue
            if int(preview.get("moves") or 0):
                delta += int(preview.get("bytes") or 0)
            if preview.get("proposed") != base.get("proposed") or preview.get("rule") != base.get("rule"):
                rows += 1
            if preview.get("proposed") != base.get("proposed"):
                moves += int(preview.get("moves") or 0)
        return {"rows": rows, "moves": moves, "bytes": self.move_bytes + delta}

    def impact(self, kind: str, names: Sequence[str]) -> List[dict]:
        """What confirming each of `names` would change, from ONE prepared batch."""
        if not self.rows:
            return [
                {"kind": kind, "name": name, "rows": 0, "moves": 0, "bytes": 0,
                 "hypothetical": self.with_suggestions}
                for name in names
            ]
        answer: List[dict] = []
        for name in names:
            answer.append({
                "kind": kind,
                "name": name,
                **self._delta(kind, name),
                "hypothetical": self.with_suggestions,
            })
        return answer


def prepare_impact(
    session: Session,
    *,
    scope: str = "",
    with_suggestions: bool = False,
    yield_hook: Optional[Callable[[], None]] = None,
) -> ImpactBatch:
    """Build the per-batch facts ONCE: rows, walk accumulator, entry tokens, baseline and pair index.

    This is the door the `vocabulary-impact` workflow uses: one build, then many
    `ImpactBatch.impact()` calls across cursors and BOTH kinds. `impact()` keeps its
    old signature by being this plus one call, so no caller has to change, and
    `_impact_reference()` stays the per-name rebuild the equality test proves the batch
    against.

    `archive_evidence` is never passed on either path: an impact preview is a pure
    function over cached facts and must not open a document or an archive, which is a
    test-pinned invariant of `_decide_all`, not an accident of this builder.

    `yield_hook` is the workflow's GIL hand-off (`time.sleep(0)`, a yield and not a
    delay); the read path passes nothing. See `ImpactBatch.__init__`.

    The PAIR INDEX is built by one call into `proposal_engine.placement_variants_index`
    and is NOT interrupted: that scan measured 5.83 s at 1,333 top-level directories,
    and threading a hook through the engine is a change to a module this phase does
    not own. CPython releases the interpreter between bytecodes (a 5 ms switch
    interval), so `/health` is still scheduled during it; the bench record says which
    shape shipped and what `/health` measured.
    """
    rows, levels, library, tunables = _prepared(session, scope, with_suggestions)
    return ImpactBatch(
        rows, levels, library, tunables, with_suggestions, yield_hook=yield_hook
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
    return prepare_impact(
        session, scope=scope, with_suggestions=with_suggestions
    ).impact(kind, names)


def _impact_reference(
    session: Session,
    *,
    scope: str = "",
    kind: str = "maker",
    names: Sequence[str] = (),
    with_suggestions: bool = False,
) -> List[dict]:
    """TODAY's `impact()`, retained verbatim as the exactness oracle.

    `_decide_all()` per name, with a full vocabulary rebuild and a full pair scan per
    name: the O(names) shape this ticket deletes. It is deliberately kept, not
    rewritten, because it is the thing the batch is proved against - the equality test
    compares it ITEM FOR ITEM with `impact()`, so a future "optimisation" that changes
    one number is a red rather than a quiet wrong answer in the queue.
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
    the row is sorted. The batch is built ONCE for the whole read (one baseline, one
    walk, one pair scan); a per-name call would re-decide the library N times, and
    this runs on every queue open.
    """
    return {
        _fold(item["name"]): item
        for item in prepare_impact(session, scope=scope).impact(kind, names)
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
      own bundle's tree, a container rule row, the configured import area, an
      archive;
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

    `promoted` and `confirmed` are two DIFFERENT facts about `maker`: `promoted` is
    membership in the walk's makers (mined names included), while `confirmed` is the
    library's own vocabulary (`maker_display`, aliases resolved). A mined maker inside
    the import area is promoted but not confirmed, which is why the import-area lift
    must read `confirmed`.
    """

    path: str
    decision: Optional[dict] = None
    error: Optional[str] = None
    maker: Optional[str] = None
    promoted: bool = False
    confirmed: bool = False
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
    path: str,
    decision: dict,
    walk: Dict[str, dict],
    *,
    library: proposal_engine.LibraryVocabulary,
    reading: Optional[str],
) -> CachedDecision:
    """One decided row. `promoted` and `confirmed` are two different key spaces.

    `promoted` is the walk's makers membership (mined included, what the planner's
    consent rules always consulted); `confirmed` is the library's confirmed
    vocabulary (`maker_display`, aliases resolved), which the engine's import-area
    lift reads to tell a confirmed maker folder from a suggestion. Do not substitute
    either for the other.
    """
    maker = decision.get("maker") or None
    promoted = bool(maker) and proposal_engine.fold_name(maker) in (walk.get("makers") or {})
    confirmed = bool(maker) and library.maker_display(_fold(maker)) is not None
    return CachedDecision(
        path=path,
        decision=decision,
        maker=maker,
        promoted=promoted,
        confirmed=confirmed,
        suggestion=vocabulary_service.vocab_key(maker) if maker else None,
        in_place=int(decision.get("moves") or 0) == 0,
        state=STATE_DECIDED,
        reading=reading,
    )


def unconfirmed_maker_blocker(answer: Optional[CachedDecision]) -> Optional[dict]:
    """The consent refusal when a row's ONLY obstacle is an unconfirmed maker, else None.

    THE one place the rule is spelled: the relocate planner's refusal, the bundle
    create's refusal and the placement queue's `blocked` flag all read this, so the
    queue can never offer a row the planner would refuse (or hide one it would
    move). It holds only for a row that would MOVE (`not answer.in_place`) into a
    destination actually UNDER the suggestion (`proposed_under_maker`): a row the
    engine leaves where it is has nothing to refuse, and a top-level lift out of
    the import area is not a move under the maker.
    """
    if answer is None or answer.state != STATE_DECIDED:
        return None
    if not answer.maker or answer.promoted or answer.in_place:
        return None
    proposed = str((answer.decision or {}).get("proposed") or "")
    if not proposed_under_maker(proposed, answer.maker):
        return None
    return {"maker": answer.maker, "href": "/review/vocabulary"}


def _answers_with_area(
    session: Session, only: Optional[str] = None
) -> Tuple[Dict[str, CachedDecision], str]:
    """Every cached decision, or just one row's, over ONE reconstructed listing.

    The scope is ALWAYS "" - a placement destination is a top-level folder, so
    deciding inside a scope would propose `<area>/<container>/x`. A caller
    that wants a subtree SELECTS from this answer; it never re-scopes it.

    `creator_rows` is the same grouping `placement_rows()` uses, over EVERY measured
    row (not just the one asked for), so a corroborated creator is real evidence in
    every planner answer.

    The effective import area rides the ONE `vocabulary_service.tunables` call the
    answers already make, so a reader that needs both pays no extra statement.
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
    groups = _creator_groups(pairs)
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
                creator_rows=_creator_rows(path, facts, groups),
                library=library,
                tunables=tunables,
            )
        except Exception as exc:  # noqa: BLE001 - the row is refused BY NAME below
            answers[path] = CachedDecision(
                path=path, state=STATE_UNREADABLE, error=f"{type(exc).__name__}: {exc}"
            )
            continue
        answers[path] = _answer(path, decision, walk, library=library, reading=readings[path])
    for path, answer in states.items():
        if only is not None and path != only:
            continue
        answers[path] = answer
    return answers, tunables.import_area


def _answers(session: Session, only: Optional[str] = None) -> Dict[str, CachedDecision]:
    """`_answers_with_area`, the answers alone."""
    return _answers_with_area(session, only)[0]


def decisions(session: Session) -> Dict[str, CachedDecision]:
    """Every cached row's placement answer, keyed by the row's own path.

    A path absent from this dict is absent from the CACHE - the caller's honest
    answer for it is "the Curator has not measured this", never "top level".
    """
    return _answers(session)


def decisions_with_area(session: Session) -> Tuple[Dict[str, CachedDecision], str]:
    """`decisions(session)` plus the effective import area, for one tunables read."""
    return _answers_with_area(session)


def decide(session: Session, path: str) -> Optional[CachedDecision]:
    """One row's cached answer, or None when no pass has measured it.

    One row's `placement()` call, but the whole listing's vocabulary: deciding a
    row alone would answer the sibling question from an empty level.
    """
    key = (path or "").strip().strip("/")
    return _answers(session, only=key).get(key)


def decide_with_area(session: Session, path: str) -> Tuple[Optional[CachedDecision], str]:
    """`decide(session, path)` plus the effective import area, for one tunables read."""
    key = (path or "").strip().strip("/")
    answers, area = _answers_with_area(session, only=key)
    return answers.get(key), area
