#!/usr/bin/env python3
"""The Mf-hzk7 acceptance bench: the review queue at library scale, over HTTP.

This is how the ticket is judged, so it measures only what an operator would feel:
every number below is one request (or one operation's wall clock) against a REAL
single-worker API process, holding a REAL SQLite database, at the size of the live
box the ticket was filed against. No Docker, no rig, no in-process TestClient: a
`TestClient` call skips the server, the thread pool and the GIL, which are exactly
where the regression lived.

    .venv/bin/python curiarium/scripts/queue_bench.py            # report
    .venv/bin/python curiarium/scripts/queue_bench.py --budget   # the gate
    .venv/bin/python curiarium/scripts/queue_bench.py --rows 200 # a cheap smoke run

Stdout is one `name<TAB>seconds` line per measurement, then a fixture block and a
budget block; stderr is progress, so a note can quote stdout verbatim. Exit 0 when
nothing is breached, 1 when `--budget` was asked for and something was.

What the numbers mean
---------------------
`cold_open` is `GET /curator/vocabulary` with an EMPTY impact cache - every row
`impact_as_of IS NULL`, i.e. the first open after an upgrade. It must be a page of
SQL: a route that computes one `placement` preview per name is the regression this
ticket deletes (it measured ~297 s).

`health_max_cold` / `health_max_refresh` are the MAXIMUM latency a 50 ms `/health`
poller thread saw while that work ran. The poller IS the evidence: "the GIL is only
held per chunk" is not a claim this bench accepts without a number, because the API
is one uvicorn worker and a `def` route runs on a thread pool. 2 s is the budget.

`refresh_total` is the wall clock of `POST /curator/vocabulary/suggest` (the
suggestion run itself) plus every `vocabulary-impact` operation it chains, until the
last one is terminal: what confirming each of the 1,283 suggested names would move,
for every maker row. It is REPORTED, not budgeted - the plan's expectation is 15-20 s
and the note records what it actually is. It is printed beside its two halves
`suggest_total` and `impact_chain`, because they have different costs and different
knobs: the suggest run mines the listing, the chain builds one impact batch per
invocation and previews every name.

`warm_open` is the same `GET /curator/vocabulary` after that refresh, with the
stored numbers present and current (`impact.as_of` non-null, `stale: false`).

`proposals_open` is `GET /curator/vocabulary/proposals` on that same current library -
the panel an operator opens after a refresh, not before one. Before this change the
route built ONE `placement_service.prepare_impact` batch inside the request to answer
"what would a confirm move", which is ~13 s at live scale; the change this bench gates
deleted that batch and lets the answer ride in the rows. 1 s is the budget, which is
~10 ms of real work plus every allowance; the budget is the half that enforces the
fix, because the before/after numbers only describe it. The pair count is recorded
beside the clock (`state.proposals_pairs`) and the probe RAISES when it is zero: a
timing over zero pairs is not a measurement, so it fails the run instead of quoting
one. `state.proposals_dated_pairs` counts the pairs whose `would_move_as_of` is dated,
read with `.get()` so the same probe works against the UNFIXED route, which answers
neither field; `state.proposals_moving_pairs` counts the pairs whose `would_move` is
non-zero, likewise `.get()`-read, because the unfixed route does answer `would_move`.
It reports 0 here, and that is the fixture's SHAPE rather than a defect: every maker in
this bench lives in its own `<Maker>/` folder with its parts beneath it, so confirming
the name proposes rows and moves no FILE (measured: `rows: 5, moves: 0`, where a
drop-family under `import/` answers `rows: 4, moves: 4`). The pair is still measured,
stamped and dated; the probe needs PAIRS to measure, not big numbers, so the zero is
printed rather than elided.

`bundles_detect` is `GET /bundles/detect?limit=200` at 808 candidates / 55,178
assets / 7,323 folders - the report that used to be O(candidates x assets).

`unfiltered_open` is the queue page with NO status filter: the one sort the
migration-23 indexes cannot serve, because each index leads with `status`.

The fixture
-----------
Everything is seeded through the production writers (`run_migrations`,
`curator_cache.upsert_measure`, `curator_cache.facts_to_json`/`decision_digest`,
`proposal_engine.propose`, `curator_cache.set_pass_state`) at the live box's own
numbers: 1,283 `suggested` makers, 50 confirmed ones, 8,600 `curator_measure` rows
carrying real decisions, 55,178 `asset` rows, 7,323 `folder` rows and 808 archive
candidates (a tiny `.zip` beside its twin folder). The 8,600 measured paths are laid
out `<Maker>/<part>/model.stl` so placement has work to do, and the 808 candidates
live under `import/`.

The MAKER NAMES are the one variable that decides how much work `refresh_total`
measures, so the default is the live box's shape and not a friendly one:

* DEFAULT (shared house words): every name is `<unique word> <house word>` drawn from
a pool of eight real words (`Studios`, `Forge`, `Works`, `Miniatures`, ...), so ~160
names carry each word and hundreds of rows CONTAIN it in an ancestor folder. This is
what a real library looks like. It is the default because a fixture whose every token
is unique cannot see an affected-row set that grows with the number of names, and
that shape is exactly what the 887 s / 11-operation refresh was made of.
* `--distinct-tokens`: every GENERATED token unique across the whole fixture. This is
the EARLIER, flattering iteration, kept as an isolation control: the difference between
the two runs is the cost of the shared words and nothing else.

NEITHER name generator can produce a PAIR, which is why `PROPOSAL_CLUSTER` exists.
Every generated spelling is distinct by construction - the suggestion run has nothing to
mine, that is the point - so `/curator/vocabulary/proposals` would answer zero pairs on
this fixture, and a timing over zero pairs is not a measurement. Four names are seeded
instead of four generated ones: two prefix/plural pairs, the shape
`curiarium/api/tests/test_vocabulary_routes.py` pins (`Aardenmoor Studio` /
`AARDENMOOR Studios`, the case-and-plural respelling, and `Aarwold Forge` /
`Aarwold Forges`, the plural one). They REPLACE four generated names rather than being
appended, so `makers_suggested` is still 1,283 and the live-scale claim above stays
honest, and they ride the ordinary suggested loop, so each gets its own
`<Maker>/<part>/model.stl` rows and therefore a real stored impact: a pair of zeros is
as uninformative as no pair. Both fixture arms carry the same four overrides, so
`--distinct-tokens` still differs from the default in the shared house words and
nothing else.

The spellings start with `Aar` for a MEASURED reason, not for flavour:
`name_similarity.PAIR_CAP` stops the pair walk after 5,000 comparisons, this fixture's
1,279 generated names fill that cap before the bucket `glim`, and a cluster that sorts
after it is never compared at all - `Moth Studio` / `Grimhollow Forge`, the live box's
shapes, propose exactly zero pairs on this library. `Aard` and `Aarw` are the first
buckets, and `Aardenmoor`/`Aarwold` are as invented as every other name here.

The measurement budget forbids a real 55k-file library: the ASSET ROWS are what the
report scans, so their `storage_path` values are plausible paths whose bytes were
never written. Only the 808 candidate folders and their twin archives exist on disk,
because `/bundles/detect` derives their twin provenance from the tree. The whole run
lives under one `/tmp` directory that is deleted on exit, including on failure.
"""

import argparse
import atexit
import contextlib
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
import zipfile
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
API_ROOT = ROOT / "curiarium" / "api"

# The run's one temp directory. Everything this bench writes lives here - database,
# storage root, zip files, the server's log - and is deleted on exit, so the 91%-full
# root filesystem is never asked for a byte. Named per pid, so two runs coexist.
WORK_DIR = Path(tempfile.gettempdir()) / f"curiarium-queue-bench-{os.getpid()}"
LOG_PATH = WORK_DIR / "uvicorn.log"

sys.path.insert(0, str(API_ROOT))
os.environ["DB_URL"] = f"sqlite:///{WORK_DIR / 'bench.db'}"
os.environ["FILE_STORAGE"] = str(WORK_DIR / "storage")
# The same environment the suite boots with, for the same reasons: the published
# sample credentials are the break-glass admin while the users table is empty, and
# nothing optional (snapshots, mount import) may start a thread behind the numbers.
os.environ["AUTH_MODE"] = "auto"
os.environ["AUTH_ALLOW_INSECURE_DEFAULTS"] = "1"
os.environ["AUTH_FIRST_RUN_SETUP"] = "false"
os.environ["SNAPSHOT_SCHEDULE_ENABLED"] = "false"
os.environ["IMPORT_MOUNT_ON_STARTUP"] = "false"
# The dispatcher submits a whole-library curator pass on its first tick when none has
# ever run (`_maybe_submit_nightly_curator`), and that pass PRUNES every measured path
# whose bytes are not on disk - i.e. the fixture - and rewrites the cache the impact
# stamps are keyed on. Zero is the documented "off" (`interval <= 0`), so the bench
# measures the queue and not a background walk.
os.environ["CURATOR_NIGHTLY_INTERVAL_SECONDS"] = "0"

# Imported AFTER the environment above, on purpose: `db.engine` is bound to `DB_URL`
# at import time, so hoisting these would point the whole run at a database outside
# the temp directory. The block also spans first-party modules from a directory the
# api's isort root does not know, which is what the ordering noqa is for.
import bundle_service  # noqa: E402, I001
import curator_cache  # noqa: E402
import curator_pass  # noqa: E402
import models  # noqa: E402
import proposal_engine  # noqa: E402
from db import engine  # noqa: E402
from migrations import run_migrations  # noqa: E402
from sqlmodel import Session  # noqa: E402

# The live box, named once. `--rows` scales the whole fixture proportionally, so at
# the default every one of these is that box's number exactly.
LIVE_SUGGESTED = 1_283
LIVE_CONFIRMED = 50
LIVE_MEASURE_ROWS = 8_600
LIVE_ASSETS = 55_178
LIVE_FOLDERS = 7_323
LIVE_CANDIDATES = 808

SEEDED_FROM = "the live box Mf-hzk7 was filed against"

# The ticket's declared budgets, in seconds. `suggest_total`, `impact_chain`,
# `refresh_total` and `unfiltered_open` carry no budget: the plan predicts the refresh
# (~15-20 s) and asks for the rest's numbers, and none of them is a pass/fail line.
BUDGETS: dict[str, float] = {
    "cold_open": 30.0,
    "health_max_cold": 2.0,
    "suggest_total": 0.0,  # reported only
    "impact_chain": 0.0,  # reported only
    "refresh_total": 0.0,  # reported only
    "health_max_refresh": 2.0,
    "warm_open": 1.0,
    "proposals_open": 1.0,
    "bundles_detect": 5.0,
    "unfiltered_open": 0.0,  # reported only
}

# The route's own default page, used for every vocabulary measurement so the three
# opens are comparable: `?status=suggested&limit=100` is what the review view asks.
PAGE_SIZE = 100

POLL_INTERVAL_SECONDS = 0.05
TERMINAL_STATUSES = frozenset({"cancelled", "done", "failed"})
CANDIDATE_MODEL_FILES = 20
PART_MODEL_FILES = 6

# Fixture name material. The DEFAULT fixture draws names from a realistic pool WITH
# shared house words - `Studios`, `Forge`, `Works` - because that is what the live box
# carries (``Loot Studios``, ``Titan Forge``, ``CA3d Studios``) and because the cost of
# one name's impact preview is decided by how many ROWS carry its words. `--distinct-
# tokens` reproduces the earlier, flattering all-unique fixture as an isolation
# control: every token below is unique, so no two names share a word.
ONSETS = (
    "Aur", "Bral", "Cind", "Dorn", "Elm", "Fynt", "Garr", "Hollow", "Ith", "Jor",
    "Kest", "Lorn", "Morr", "Nyx", "Orin", "Pell", "Quor", "Ravn", "Syl", "Tor",
    "Ulm", "Vex", "Wynd", "Xan", "Yarr", "Zeph", "Ash", "Brann", "Corv", "Dus",
    "Ember", "Frost", "Glim", "Hask", "Iron", "Jad", "Kel", "Lith", "Moss", "Night",
)
TAILS = (
    "a", "en", "is", "or", "ix", "ul", "ar", "eth", "yn", "ok",
    "us", "ai", "el", "im", "os", "ane", "ere", "ia", "on", "um",
    "ace", "ade", "ell", "ine", "ion", "ore", "une", "ath", "ick", "old",
    "olt", "urn", "ask", "est", "ill", "ond", "arp", "ent", "irt", "usk",
)
HOMES = ("vale", "moor", "wick", "dale", "holm", "ridge", "crest", "glen")
# Eight real house words, so at the live box's 1,283 names ~160 names carry each one
# and hundreds of rows contain it in an ancestor folder. That is the shape the 887 s
# refresh was made of, and the default fixture must reproduce it.
HOUSE_WORDS = (
    "Studios", "Forge", "Works", "Miniatures", "Foundry", "Designs", "Collective", "Printing",
)
PART_NAMES = ("Base", "Arms", "Torso", "Legs", "Head", "Gear", "Mount", "Wings")

# The two spelling-variant PAIRS the fixture seeds, mirroring the live box's two.
#
# A pair is prefix/plural spellings of ONE name - the shape the vocabulary tests pin -
# so `proposal_engine.name_pair_proposals` proposes it through its structural branch
# and not by accident of a score. Four names, seeded INSTEAD OF four generated ones so
# the fixture's 1,283 suggested makers stay 1,283.
#
# They start with `Aar` because the pair walk is CAPPED: `name_similarity.PAIR_CAP`
# stops after 5,000 comparisons, the generated names fill that cap before the bucket
# `glim`, and the live box's own shapes (`Moth Studio` / `Grimhollow Forge`) sit after
# it - they propose nothing here. Mutation: move these spellings later in the alphabet
# and the proposals probe measures zero pairs and refuses the run, which is the honest
# answer but not a measurement.
PROPOSAL_CLUSTER = (
    ("Aardenmoor Studio", "AARDENMOOR Studios"),
    ("Aarwold Forge", "Aarwold Forges"),
)

# Word-index namespaces, so no two spellings ever collide.
MAKER_SECOND_WORD_BASE = 3_000
CANDIDATE_WORD_BASE = 6_000
CANDIDATE_PRODUCT_BASE = 9_000
# 40 onsets x 40 tails x 8 homes is the whole spelling space; the guard in `main`
# keeps `--rows` inside it.
WORD_SPACE = len(ONSETS) * len(TAILS) * len(HOMES)


# --- fixture shape ------------------------------------------------------------


def _word(index: int) -> str:
    """One invented spelling, unique for every index below `WORD_SPACE`."""
    onset = ONSETS[index % len(ONSETS)]
    tail = TAILS[(index // len(ONSETS)) % len(TAILS)]
    home = HOMES[index // (len(ONSETS) * len(TAILS)) % len(HOMES)]
    return f"{onset}{tail}{home}"


def _maker_names(total: int, start: int = 0, *, distinct_tokens: bool = False) -> list[str]:
    """`total` maker spellings, in the fixture's chosen shape.

    DEFAULT (shared house words): `<unique word> <unique word> <house word>`. Every
    spelling is distinct - the suggestion run still has nothing to mine INTO the seeded
    counts - but ~160 names share each house word and every drop under them carries it
    in its ancestor path. That is the live box, and the impact refresh is measured on
    it: a fixture of unique tokens would hide an affected set that grows with the
    number of names.

    TWO unique words, not one: the pair scan groups top-level names that are one or two
    EDITS apart, and a generator that only varies one token against a shared house word
    makes a hundred near-identical spellings per group (`Ashacevale Works` beside
    `Ashadevale Works`) - 11,238 "variant pairs" on a library the live box measures at
    THREE. That would be a fixture-induced storm in the other direction, so each name
    gets two independent words and the house words are the only thing shared.

    `distinct_tokens=True` reproduces the earlier all-unique fixture: no two names
    share a token, so no row carries another name's word. Kept as the isolation
    control for `--distinct-tokens`, never as the default.
    """
    if distinct_tokens:
        return [
            f"{_word(start + index)} {_word(MAKER_SECOND_WORD_BASE + start + index)}"
            for index in range(total)
        ]
    return [
        f"{_word(start + index)} {_word(MAKER_SECOND_WORD_BASE + start + index)} "
        f"{HOUSE_WORDS[(start + index) % len(HOUSE_WORDS)]}"
        for index in range(total)
    ]
    if distinct_tokens:
        return [
            f"{_word(start + index)} {_word(MAKER_SECOND_WORD_BASE + start + index)}"
            for index in range(total)
        ]
    return [
        f"{_word(start + index)} {HOUSE_WORDS[(start + index) % len(HOUSE_WORDS)]}"
        for index in range(total)
    ]


def _candidate_names(total: int) -> list[str]:
    """`total` distinct drop names under `import/`, each with its twin archive."""
    return [
        f"{_word(CANDIDATE_WORD_BASE + index)} Studio - {_word(CANDIDATE_PRODUCT_BASE + index)} Gate"
        for index in range(total)
    ]


def _part_name(index: int) -> str:
    """A vendor-shaped part folder: `01 Base`, `02 Arms`, ... (a numeric run)."""
    return f"{index + 1:02d} {PART_NAMES[index % len(PART_NAMES)]}"


def _split(total: int, buckets: int) -> list[int]:
    """`total` spread over `buckets` as evenly as possible; the remainder goes first."""
    if buckets <= 0:
        return []
    base, extra = divmod(max(int(total), 0), buckets)
    return [base + (1 if index < extra else 0) for index in range(buckets)]


def _target_counts(rows: int) -> dict[str, int]:
    """The fixture the run will seed: the live box's numbers at `--rows` 1283.

    `--rows` scales every count by the same factor so a smoke run is cheap, and the
    structural relation the report and the impact pass need is preserved: every
    measured path is a maker container, a part of one, or a bundle candidate.
    """
    scale = rows / LIVE_SUGGESTED
    makers = rows + LIVE_CONFIRMED
    candidates = max(round(LIVE_CANDIDATES * scale), 1)
    measure_rows = max(round(LIVE_MEASURE_ROWS * scale), makers + candidates + 1)
    return {
        "suggested": rows,
        "confirmed": LIVE_CONFIRMED,
        "makers": makers,
        "candidates": candidates,
        "measure_rows": measure_rows,
        "part_rows": max(measure_rows - makers - candidates, makers),
        "assets": max(round(LIVE_ASSETS * scale), 1),
        "folders": max(round(LIVE_FOLDERS * scale), makers + candidates),
    }


# --- seeding ------------------------------------------------------------------


def _facts(rel: str, *, models_count: int, children: Sequence[str], child_models: dict[str, int],
           model_dirs: dict[str, int], entries: int) -> object:
    """One `proposal_engine.Facts`, shaped like a measured folder."""
    facts = proposal_engine.Facts(rel.rpartition("/")[2], str(Path(os.environ["FILE_STORAGE"]) / rel), rel)
    facts.models = models_count
    facts.bytes = models_count * 4096
    facts.entries = entries
    facts.children = list(children)
    facts.child_models = dict(child_models)
    facts.model_dirs = dict(model_dirs)
    return facts


def _decision(facts: object) -> dict:
    """The decision the pass writes for a folder that is not itself a bundle.

    `facts` is the engine's own serialiser, and `candidate` is absent: the pass
    descends through a container or a part folder and offers it as nothing, which is
    also how a row written before the bundle payload reads. `curator_measure`'s
    other columns are filled by the writer below, exactly as `_record_decision` does.
    """
    return {"kind": "directory", "facts": curator_cache.facts_to_json(facts), "options": []}


def _candidate_decision(rel: str, facts: object, files: Sequence[tuple[str, int]]) -> dict:
    """The decision the pass writes for a folder the engine offers as one project."""
    options, _reasons, _repo = proposal_engine.propose(facts, project_keys=(), probe_git=False)
    candidate = bundle_service.BundleCandidate(
        key=rel, rel=rel, facts=facts, options=tuple(options), is_archive=False, files=tuple(files),
    )
    return {
        "kind": "directory",
        "reading": options[0].shape if options else "leave",
        "facts": curator_cache.facts_to_json(facts),
        "options": [curator_cache.option_to_json(option) for option in options],
        # The report's read half builds its candidate back from THIS payload, so a
        # fixture that hand-rolled the shape would measure a report nobody runs.
        "candidate": curator_pass._candidate_payload(candidate, twin_verified=None),
    }


def _write_candidates(storage: Path, total: int) -> list[tuple[str, tuple[tuple[str, int], ...]]]:
    """The 808 candidates on disk: a tiny product folder, and its twin `.zip` beside it.

    The archive is what `Facts.twin_archives()` finds (provenance, not a second
    product) and what makes each row a twin-aware candidate rather than a bare
    folder. It is one 12-byte member, so 808 of them cost well under a megabyte.
    """
    files = tuple((f"model-{index}.stl", 4096) for index in range(CANDIDATE_MODEL_FILES))
    written: list[tuple[str, tuple[tuple[str, int], ...]]] = []
    for name in _candidate_names(total):
        rel = f"import/{name}"
        (storage / rel).mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(storage / "import" / f"{name}.zip", "w") as bundle:
            bundle.writestr("model-0.stl", "solid bench\n")
        written.append((rel, files))
    return written


def _insert_rows(session: Session, table: object, rows: Sequence[dict], chunk: int = 2_000) -> None:
    """One chunked executemany: 55k ORM objects would be slower and no more honest."""
    for start in range(0, len(rows), chunk):
        session.execute(table.__table__.insert(), list(rows[start:start + chunk]))
    session.commit()


def _seed(target: dict[str, int], *, distinct_tokens: bool = False) -> dict[str, object]:
    """Fill the temp database and storage at library scale, through production doors."""
    storage = Path(os.environ["FILE_STORAGE"])
    storage.mkdir(parents=True, exist_ok=True)
    run_migrations(engine)
    now = datetime.now(UTC).isoformat()
    # The pair cluster is part of the SUGGESTED list, replacing four generated names
    # rather than being appended: 1,283 stays 1,283, and the cluster rides the same
    # loop below, so each of its names is measured and stamped like any other row.
    # Its stored `would_move` is 0 while `impact_rows` is not - these makers already
    # sit in their own folder, so a confirm proposes rows and moves no file - which
    # `state.proposals_moving_pairs` reports instead of hiding: the probe needs PAIRS
    # to measure, not big numbers.
    cluster = [name for pair in PROPOSAL_CLUSTER for name in pair]
    suggested = _maker_names(target["suggested"] - len(cluster), distinct_tokens=distinct_tokens)
    suggested.extend(cluster)
    confirmed = _maker_names(
        target["confirmed"], start=target["suggested"], distinct_tokens=distinct_tokens
    )
    seeded: dict[str, object] = {}
    seeded["name_fixture"] = "distinct-tokens" if distinct_tokens else "shared-house-words"
    seeded["proposal_pairs_seeded"] = len(PROPOSAL_CLUSTER)

    with Session(engine) as session:
        session.add_all([
            models.VocabularyMaker(
                name=name, canonical_name=name, aliases_json="[]", status="suggested",
                evidence_json=json.dumps([{"kind": "folder", "where": "the library root",
                                           "detail": "one drop in this library's names"}]),
                witness_rows=4,
            )
            for name in suggested
        ])
        session.add_all([
            models.VocabularyMaker(
                name=name, canonical_name=name, aliases_json="[]", status="confirmed",
                evidence_json="[]", witness_rows=4, decided_by="operator", decided_at=now,
            )
            for name in confirmed
        ])
        session.commit()
        curator_cache.invalidate_vocab_revision()
        seeded["makers_suggested"] = len(suggested)
        seeded["makers_confirmed"] = len(confirmed)
        print(f"seeded {len(suggested) + len(confirmed)} maker rows", file=sys.stderr)

        # The facts fingerprint and the vocabulary revisions this run's rows were
        # measured under, read the way the impact run reads them.
        stamps = {
            "curator_version": int(proposal_engine.CURATOR_VERSION),
            "doc_reader_version": int(proposal_engine.DOC_READER_VERSION),
            "rule_set_stamp": str(proposal_engine.RULE_SET_STAMP),
            "vocab_revision": int(curator_cache.vocab_revision(session)),
            "system_vocab_revision": int(curator_cache.system_vocab_revision(session)),
        }
        options_json = curator_cache.options_json(bundle_service.MAX_SCAN_ENTRIES)

        def store(rel: str, decision: dict, entries: int) -> None:
            """One `curator_measure` row, through the cache's own upsert."""
            curator_cache.upsert_measure(
                session,
                path=rel,
                facts_json=json.dumps(decision.get("facts"), sort_keys=True),
                options_json=options_json,
                mtime_ns=0,
                entries=int(entries),
                measured_at=now,
                seconds=0.01,
                source="measure",
                decision_json=json.dumps(decision, sort_keys=True, separators=(",", ":")),
                decision_digest=curator_cache.decision_digest(decision),
                decided_at=now,
                **stamps,
            )

        candidates = _write_candidates(storage, target["candidates"])
        for rel, files in candidates:
            facts = _facts(rel, models_count=len(files), children=(), child_models={},
                           model_dirs={".": len(files)}, entries=len(files))
            store(rel, _candidate_decision(rel, facts, files), facts.entries)
        seeded["bundle_candidate_rows"] = len(candidates)
        print(f"seeded {len(candidates)} bundle candidates", file=sys.stderr)

        # `<Maker>/<part>/model.stl`: the container row carries the children the
        # walk listed, and each part row is a drop the report decided through.
        #
        # An asset belongs to a folder row (`COALESCE(folder_id, '') + name` is the
        # asset table's unique index), so the parts that hold files are exactly the
        # parts that get a folder row: the folder budget decides how many of them a
        # library of this size has, and the remaining parts are empty directories the
        # pass measured and never filed.
        parts = _split(target["part_rows"], len(suggested) + len(confirmed))
        filed_parts = min(target["part_rows"], max(target["folders"] - target["makers"] - len(candidates), 1))
        assets_per_part = _split(max(target["assets"] - len(candidates) * CANDIDATE_MODEL_FILES, 0), filed_parts)
        folder_rows: list[dict] = []
        asset_rows: list[dict] = []
        measure_rows = 0
        part_cursor = 0

        def add_folder(rel: str, with_folder_row: bool) -> str | None:
            if not with_folder_row:
                return None
            folder_id = uuid.uuid4().hex
            folder_rows.append({"id": folder_id, "name": rel.rpartition("/")[2], "tags_json": "[]",
                                "parent_id": None, "storage_path": rel})
            return folder_id

        def add_assets(rel: str, names: Sequence[str], folder_id: str | None) -> None:
            for name in names:
                asset_rows.append({
                    "id": uuid.uuid4().hex, "name": Path(name).stem, "filename": name,
                    "mime": "model/stl", "size": 4096, "tags_json": "[]", "folder_id": folder_id,
                    "storage_path": f"{rel}/{name}", "supporting_file_count": 0,
                    "is_reference": 0, "thumb_version": 0, "created_via": "scan",
                })

        for index, maker in enumerate(list(suggested) + list(confirmed)):
            part_names = [_part_name(step) for step in range(parts[index])]
            own_files = parts[index] * PART_MODEL_FILES
            child_models = {name: PART_MODEL_FILES for name in part_names}
            container = _facts(maker, models_count=own_files, children=part_names,
                               child_models=child_models, model_dirs=child_models, entries=len(part_names))
            add_folder(maker, True)
            store(maker, _decision(container), container.entries)
            measure_rows += 1
            for part in part_names:
                rel = f"{maker}/{part}"
                part_facts = _facts(rel, models_count=PART_MODEL_FILES, children=(), child_models={},
                                    model_dirs={".": PART_MODEL_FILES}, entries=PART_MODEL_FILES)
                filed = part_cursor < filed_parts
                part_folder = add_folder(rel, filed)
                store(rel, _decision(part_facts), part_facts.entries)
                if filed:
                    add_assets(rel, [f"model-{number}.stl" for number in range(assets_per_part[part_cursor])],
                               part_folder)
                part_cursor += 1
                measure_rows += 1
            if index % 200 == 0:
                session.commit()
                print(f"  {measure_rows + len(candidates)} curator_measure rows", file=sys.stderr)

        for rel, files in candidates:
            folder_id = add_folder(rel, True)
            add_assets(rel, [name for name, _size in files], folder_id)

        session.commit()
        seeded["curator_measure_rows"] = measure_rows + len(candidates)
        seeded["folder_rows"] = len(folder_rows)
        seeded["asset_rows"] = len(asset_rows)
        print(f"seeded {measure_rows + len(candidates)} curator_measure rows, {len(folder_rows)} folders, "
              f"{len(asset_rows)} assets", file=sys.stderr)
        _insert_rows(session, models.Folder, folder_rows)
        _insert_rows(session, models.Asset, asset_rows)

        # The coverage a finished pass leaves behind: the report reads it for its
        # banner, and without it the door answers "not measured yet".
        curator_cache.set_pass_state(
            session,
            "",
            resume_token=None,
            backlog=[],
            coverage={
                "archives_total": len(candidates),
                "opened": len(candidates),
                "skipped_budget": 0,
                "not_yet_visited": 0,
                "unpeekable": 0,
                "paths_total": measure_rows + len(candidates),
                "paths_measured": measure_rows + len(candidates),
                "as_of": now,
                "in_flight": False,
                "message": "measured by the acceptance bench",
            },
            updated_at=now,
        )
        session.commit()
    engine.dispose()
    return seeded


# --- serving and measuring ----------------------------------------------------


def _call(base: str, path: str, *, token: str | None = None, method: str = "GET",
          body: dict | None = None, timeout: float = 900.0) -> tuple[int, dict]:
    """One HTTP request, JSON in and out; a non-2xx answer is returned, not raised."""
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(base + path, data=data, method=method)
    if data is not None:
        request.add_header("Content-Type", "application/json")
    if token is not None:
        request.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as answer:
            status, raw = int(answer.status), answer.read()
    except urllib.error.HTTPError as error:
        status, raw = int(error.code), error.read()
    try:
        payload = json.loads(raw) if raw else {}
    except ValueError:
        payload = {"raw": raw[:400].decode("utf-8", "replace")}
    return status, payload if isinstance(payload, dict) else {"rows": payload}


def _checked(base: str, path: str, *, token: str | None = None, method: str = "GET",
             body: dict | None = None, timeout: float = 900.0) -> dict:
    status, payload = _call(base, path, token=token, method=method, body=body, timeout=timeout)
    if status != 200:
        raise RuntimeError(f"{method} {path} answered {status}: {json.dumps(payload)[:400]}")
    return payload


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def _start_server() -> tuple[subprocess.Popen, str, object]:
    """One uvicorn worker, the way the image runs it, on a free loopback port."""
    port = _free_port()
    environment = dict(os.environ)
    environment["PYTHONPATH"] = os.pathsep.join(filter(None, [str(API_ROOT), environment.get("PYTHONPATH", "")]))
    environment["PYTHONUNBUFFERED"] = "1"
    LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    log = LOG_PATH.open("w", encoding="utf-8")
    process = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "main:app", "--workers", "1",
         "--host", "127.0.0.1", "--port", str(port), "--log-level", "warning"],
        cwd=str(API_ROOT), env=environment, stdout=log, stderr=subprocess.STDOUT,
    )
    return process, f"http://127.0.0.1:{port}", log


def _server_log_tail(lines: int = 40) -> str:
    if not LOG_PATH.exists():
        return "(no server log)"
    return "\n".join(LOG_PATH.read_text(encoding="utf-8", errors="replace").splitlines()[-lines:])


def _wait_ready(process: subprocess.Popen, base: str, timeout: float = 600.0) -> None:
    """Block until `/health` answers 200 - the readiness gate, not the socket."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"uvicorn exited with {process.returncode}\n{_server_log_tail()}")
        try:
            status, _payload = _call(base, "/health", timeout=10.0)
        except (urllib.error.URLError, OSError):
            status = 0
        if status == 200:
            return
        time.sleep(0.1)
    raise RuntimeError(f"the API did not become ready in {timeout:.0f}s\n{_server_log_tail()}")


def _login(base: str) -> str:
    """The break-glass admin the suite logs in with, over the real `/login`."""
    status, payload = _call(base, "/login", method="POST",
                            body={"username": "admin", "password": "super-secret"})
    if status != 200 or not payload.get("token"):
        raise RuntimeError(f"login answered {status}: {json.dumps(payload)[:400]}")
    return str(payload["token"])


class HealthPoller(threading.Thread):
    """A 50 ms `/health` poll whose WORST latency is the GIL evidence.

    The request is timed around the socket call only, so the number is the time the
    single worker took to answer while other work ran - which is what an operator's
    browser feels. The cadence is a fixed grid (`start + n * interval`), not a sleep
    after each answer, so a stalled server is sampled DURING the stall instead of
    once per completed round trip. `failures` counts non-200s (a 503 means the API
    was not ready, which must never happen after `_wait_ready`).
    """

    def __init__(self, base: str, interval: float = POLL_INTERVAL_SECONDS) -> None:
        super().__init__(name="health-poller", daemon=True)
        self._base = base
        self._interval = interval
        self._done = threading.Event()
        self.max_seconds = 0.0
        self.samples = 0
        self.failures = 0

    def run(self) -> None:
        next_tick = time.monotonic()
        while not self._done.is_set():
            started = time.monotonic()
            try:
                status, _payload = _call(self._base, "/health", timeout=60.0)
            except (urllib.error.URLError, OSError):
                self.failures += 1
                status = 0
            else:
                self.samples += 1
                if status != 200:
                    self.failures += 1
                self.max_seconds = max(self.max_seconds, time.monotonic() - started)
            next_tick += self._interval
            self._done.wait(max(0.0, next_tick - time.monotonic()))

    def stop(self) -> None:
        self._done.set()
        self.join(timeout=120.0)


def _operation_ids(base: str, token: str, workflow: str) -> list[str]:
    status, payload = _call(base, f"/operations?workflow={workflow}&limit=200", token=token)
    if status != 200:
        raise RuntimeError(f"GET /operations answered {status}: {json.dumps(payload)[:400]}")
    return [str(row["id"]) for row in payload.get("rows", [])]


def _await_impact(base: str, token: str, known: Sequence[str], timeout: float = 900.0) -> tuple[float, list[dict]]:
    """Poll the ledger until every `vocabulary-impact` row this run created is terminal.

    The chain is submitted AFTER the finishing row is committed (`_finish` commits,
    then `_curator_after_finish` submits), so "nothing is running" is only conclusive
    after a second quiet poll: without that, a chained cursor would be missed and the
    refresh would be reported as finished one invocation early.
    """
    started = time.monotonic()
    deadline = started + timeout
    seen: dict[str, dict] = {}
    quiet = 0
    while time.monotonic() < deadline:
        status, payload = _call(base, "/operations?workflow=vocabulary-impact&limit=200", token=token)
        if status != 200:
            raise RuntimeError(f"GET /operations answered {status}: {json.dumps(payload)[:400]}")
        for row in payload.get("rows", []):
            if str(row["id"]) not in known:
                seen[str(row["id"])] = row
        busy = [row for row in seen.values() if row.get("status") not in TERMINAL_STATUSES]
        if seen and not busy:
            quiet += 1
            if quiet >= 2:
                return time.monotonic() - started, list(seen.values())
        else:
            quiet = 0
        time.sleep(POLL_INTERVAL_SECONDS)
    raise RuntimeError(f"the vocabulary-impact chain was still running after {timeout:.0f}s")


def _measure(base: str, token: str, limit: int) -> tuple[list[tuple[str, float]], dict[str, object]]:
    """Every measurement, in report order, plus the envelope facts beside them."""
    results: list[tuple[str, float]] = []
    facts: dict[str, object] = {}

    poller = HealthPoller(base)
    poller.start()
    started = time.monotonic()
    cold = _checked(base, f"/curator/vocabulary?status=suggested&limit={limit}", token=token)
    results.append(("cold_open", time.monotonic() - started))
    poller.stop()
    results.append(("health_max_cold", poller.max_seconds))
    facts["health_samples_cold"] = poller.samples
    facts["health_failures_cold"] = poller.failures
    facts["cold_impact_computed"] = (cold.get("impact") or {}).get("computed")
    facts["cold_impact_total"] = (cold.get("impact") or {}).get("total")
    facts["cold_impact_as_of"] = (cold.get("impact") or {}).get("as_of")
    facts["cold_rows"] = len(cold.get("makers") or [])

    before = _operation_ids(base, token, "vocabulary-impact")
    poller = HealthPoller(base)
    poller.start()
    started = time.monotonic()
    _checked(base, "/curator/vocabulary/suggest", token=token, method="POST", body={"path": ""})
    # The two halves are reported apart: `refresh_total` is what an operator waits for,
    # but the suggestion run and the impact chain are different costs with different
    # knobs, and a single lumped number cannot say which one moved.
    suggested = time.monotonic() - started
    _waited, operations = _await_impact(base, token, before)
    total = time.monotonic() - started
    results.append(("suggest_total", suggested))
    results.append(("impact_chain", total - suggested))
    results.append(("refresh_total", total))
    poller.stop()
    results.append(("health_max_refresh", poller.max_seconds))
    facts["health_samples_refresh"] = poller.samples
    facts["health_failures_refresh"] = poller.failures
    facts["impact_operations"] = len(operations)
    facts["impact_computed"] = sum(
        int((step.get("result") or {}).get("computed") or 0)
        for operation in operations
        for step in operation.get("steps") or []
    )
    facts["impact_statuses"] = ",".join(sorted(str(operation.get("status")) for operation in operations))

    started = time.monotonic()
    warm = _checked(base, f"/curator/vocabulary?status=suggested&limit={limit}", token=token)
    results.append(("warm_open", time.monotonic() - started))
    envelope = warm.get("impact") or {}
    facts["warm_impact_as_of"] = envelope.get("as_of")
    facts["warm_impact_stale"] = envelope.get("stale")
    facts["warm_impact_computed"] = envelope.get("computed")
    facts["warm_impact_total"] = envelope.get("total")
    facts["warm_impact_pending"] = envelope.get("pending")
    facts["warm_impact_stale_reasons"] = ",".join(envelope.get("stale_reasons") or [])

    # The proposals panel, on the library the refresh just left current - the state an
    # operator opens it in. It answers about PAIRS, and the count is recorded because a
    # timing over zero pairs is not a measurement: the route still pays its
    # `prepare_impact` batch for a question with no subject, and the run fails rather
    # than quote that number. `would_move_as_of` is the fix's own field and is read with
    # `.get()`, so the same probe measures the UNFIXED route, which does not answer it.
    started = time.monotonic()
    proposals = _checked(base, "/curator/vocabulary/proposals", token=token)
    results.append(("proposals_open", time.monotonic() - started))
    pairs = proposals.get("pairs") or []
    facts["proposals_pairs"] = len(pairs)
    facts["proposals_dated_pairs"] = sum(
        1 for pair in pairs if (pair or {}).get("would_move_as_of") is not None
    )
    facts["proposals_moving_pairs"] = sum(
        1 for pair in pairs if int((pair or {}).get("would_move") or 0) > 0
    )
    if not pairs:
        raise RuntimeError(
            "the proposals probe measured nothing: the fixture seeded no pair, and a "
            "timing over zero pairs is not a measurement"
        )

    started = time.monotonic()
    report = _checked(base, "/bundles/detect?limit=200", token=token)
    results.append(("bundles_detect", time.monotonic() - started))
    facts["detect_counts"] = json.dumps((report.get("counts") or {}), sort_keys=True)
    facts["detect_offered"] = len(report.get("bundles") or [])
    facts["detect_refused"] = len(report.get("refused") or [])

    started = time.monotonic()
    unfiltered = _checked(base, f"/curator/vocabulary?limit={limit}", token=token)
    results.append(("unfiltered_open", time.monotonic() - started))
    facts["unfiltered_rows"] = len(unfiltered.get("makers") or [])
    facts["unfiltered_rank_stamp"] = json.dumps((unfiltered.get("rank") or {}).get("stamp"))
    return results, facts


# --- reporting ----------------------------------------------------------------


def _report(results: Sequence[tuple[str, float]], seeded: dict[str, object], facts: dict[str, object],
            enforce: bool) -> int:
    """Print the measurement block, the fixture block and the verdict; return the exit code."""
    breaches: list[tuple[str, float, float]] = []
    for name, seconds in results:
        print(f"{name}\t{seconds:.3f}")
    print()
    print(f"fixture.source\t{SEEDED_FROM}")
    for key, value in seeded.items():
        print(f"fixture.{key}\t{value}")
    for key, value in facts.items():
        print(f"state.{key}\t{value}")
    print()
    for name, seconds in results:
        budget = BUDGETS.get(name, 0.0)
        if not budget:
            print(f"budget.{name}\tnot budgeted\t{seconds:.3f}s")
            continue
        if seconds > budget:
            breaches.append((name, seconds, budget))
            print(f"budget.{name}\tBREACH\t{seconds:.3f}s of {budget:.3f}s (+{seconds - budget:.3f}s over)")
        else:
            print(f"budget.{name}\tok\t{seconds:.3f}s of {budget:.3f}s")
    # The warm open's acceptance is a state, not only a clock: a fast page of stale
    # numbers is the regression wearing a different hat.
    if facts.get("warm_impact_as_of") is None or facts.get("warm_impact_stale") is not False:
        breaches.append(("warm_state", float("nan"), 0.0))
        print(f"budget.warm_state\tBREACH\timpact.as_of={facts.get('warm_impact_as_of')!r} "
              f"stale={facts.get('warm_impact_stale')!r}")
    else:
        print(f"budget.warm_state\tok\tcomputed={facts.get('warm_impact_computed')} "
              f"total={facts.get('warm_impact_total')} stale={facts.get('warm_impact_stale')}")
    print()
    if breaches and enforce:
        print(f"verdict\tBREACH\t{', '.join(name for name, _seconds, _budget in breaches)}")
        return 1
    print("verdict\tPASS" if not breaches else "verdict\tPASS (budgets not enforced: pass --budget)")
    return 0


# --- lifecycle ----------------------------------------------------------------


def _remove_work_dir() -> None:
    """Delete the run's one temp directory; idempotent, so every exit path may call it."""
    shutil.rmtree(WORK_DIR, ignore_errors=True)


# Registered at import, not only in `main`: importing this module creates the work
# directory (the API modules mkdir their storage on import), so a caller - or a
# crash before `main` - still leaves nothing behind. `--keep` unregisters it.
atexit.register(_remove_work_dir)


def _install_signal_handlers() -> None:
    """Turn SIGINT/SIGTERM into an exception, so `finally` and `atexit` both run."""
    def stop(signum: int, _frame: object) -> None:
        raise SystemExit(128 + signum)

    for name in ("SIGINT", "SIGTERM", "SIGHUP"):
        number = getattr(signal, name, None)
        if number is not None:
            signal.signal(number, stop)


def _stop_server(process: subprocess.Popen | None, log: object | None) -> None:
    if process is not None and process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=30.0)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=30.0)
    if log is not None:
        log.close()


def main(argv: Sequence[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--rows", type=int, default=LIVE_SUGGESTED,
                        help=f"suggested makers to seed (default {LIVE_SUGGESTED}; every other count scales with it)")
    parser.add_argument("--distinct-tokens", action="store_true",
                        help="seed the all-unique-token control fixture instead of the default shared-house-word one")
    parser.add_argument("--keep", action="store_true", help="keep the temp database and storage for debugging")
    parser.add_argument("--budget", action="store_true", help="exit non-zero when a budget is breached")
    args = parser.parse_args(list(argv))
    if args.rows < 10 or args.rows > 3_000:
        raise SystemExit("--rows must be between 10 and 3000 (the fixture's spelling space and the live box's scale)")

    _install_signal_handlers()
    process: subprocess.Popen | None = None
    log: object | None = None
    try:
        target = _target_counts(args.rows)
        print(f"work dir {WORK_DIR}", file=sys.stderr)
        # The migrations narrate themselves with `print`, and stdout is the report:
        # the seeding half talks on stderr only.
        with contextlib.redirect_stdout(sys.stderr):
            seeded = _seed(target, distinct_tokens=args.distinct_tokens)
        process, base, log = _start_server()
        _wait_ready(process, base)
        print(f"server ready on {base}", file=sys.stderr)
        token = _login(base)
        results, facts = _measure(base, token, PAGE_SIZE)
        return _report(results, seeded, facts, args.budget)
    except (RuntimeError, OSError) as error:
        print(f"queue_bench failed: {error}", file=sys.stderr)
        print(_server_log_tail(), file=sys.stderr)
        return 2
    finally:
        _stop_server(process, log)
        if args.keep:
            print(f"kept {WORK_DIR} (--keep)", file=sys.stderr)
            atexit.unregister(_remove_work_dir)
        else:
            _remove_work_dir()


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
