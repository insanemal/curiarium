#!/usr/bin/env python3
"""Suggest the makers a library demonstrates, and say why a name is or is not proposed.

An offline tight-loop tool for the maker SUGGESTER. It runs the engine's own
`maker_vocabulary()` over a real storage tree and prints the queue that comes out,
per name: the canonical spelling, the other spellings the collapse found, the
witness count, the evidence, and the record's own evidence sentence. The point is to
argue about the *suggestions* against real data without rebuilding the app.

In `--root` mode this module contains no write path at all - no rename, no link, no
unlink, no mkdir, no write-file - and it is safe to point at a live CephFS mount.
`--db` opens the source database read-only (`mode=ro`) and writes only to a temp COPY
in one `tempfile.TemporaryDirectory()` that is deleted on exit; `--db --rebuild` runs
the product's own whole-library rebuild (and its undo proof) against that COPY, never
the source, and proves the source bytes did not move by sha256.

    python3 curiarium/scripts/suggest_vocabulary.py --root /path/to/library --top 20
    python3 curiarium/scripts/suggest_vocabulary.py --root /path/to/library --top 20 --facts-limit 500
    python3 curiarium/scripts/suggest_vocabulary.py --root /path/to/library --explain "Some Maker"
    python3 curiarium/scripts/suggest_vocabulary.py --root /path/to/library --json > /tmp/sug.json
    python3 curiarium/scripts/suggest_vocabulary.py --json --diff /tmp/sug-before.json
    python3 curiarium/scripts/suggest_vocabulary.py --db --source /srv/curiarium/app.db
    python3 curiarium/scripts/suggest_vocabulary.py --db --source /srv/curiarium/app.db --rebuild --json

`--top N` bounds only what is PRINTED, so it can never decide which suggestions
EXIST; `--facts-limit N` is the one bound on MEASUREMENT and it says on stderr that
document evidence beyond N project scopes is not seen.

TWO MODES, and they answer the same question from two sides:

* `--root PATH` (default: `$CURIARIUM_STORAGE`) is
  OFFLINE and app-free. It imports `proposal_engine` and nothing else, walks the tree
  with `scan_levels()`, derives the project scopes from the engine's own
  `placement_rows()` report, measures a live `Facts` bag per project (document
  evidence), scores the CONTAINER map the way the queue does - `scan_model_paths()`
  then `container_counts()`, so a folder holding `container_min_children` drops (an
  immediate child folder holding registered models, or a direct registered managed
  archive - `Mf-o55s`) is a `container` for both doors - and prints
  `maker_vocabulary()`'s queue. No database, no FastAPI.
* `--db` is the LIVE READ-ONLY half. It copies the source database into a temp
  directory through SQLite's own `.backup()` - the source is opened `mode=ro` on the
  `as_uri()` form, which is load-bearing: a `#` or `?` in a path truncates an
  f-string URI and would open a READWRITE file at the truncated path - points
  `DB_URL` and `FILE_STORAGE` at that copy, imports the app against it, and runs
  `vocabulary_service.suggest()` there. Every write lands in the copy. The run then
  proves the source did not move: sha256 of the database and its `-wal` (never its
  `-shm`, which SQLite may touch on a read-only open) before and after, printed as
  `source unchanged: yes/no`, exit 1 when it changed.

The harness and the product must AGREE, and that is what makes this file worth
running: `--root` and `--db` are two doors onto one rule set, so a name the walk
proposes and the queue does not (or the reverse) is the bug the operator needs to
see, not a difference of opinion between two implementations.

`--diff PATH` loads a previous `--json` artefact and prints what APPEARED and what
DISAPPEARED, matched by name - it reads that file, never writes one. The ARTEFACT
carries the extent of MEASUREMENT: `scopes` is
`{"measured": N, "total": M}` and `truncated` is `measured < total`, so a
`--facts-limit` artefact declares itself a SAMPLE instead of passing for a full one;
`--diff` reads those numbers off both sides and warns on stderr when either was
bounded, because a truncated artefact's
gaps read as `disappeared` (or `appeared`) while nothing changed. An artefact written
before those keys existed says nothing about how far it measured, and `--diff` assumes
nothing about it. `--explain NAME`
dumps every stage for one name, proposed or absent, and EXITS 0 either way: the entry
names whose token runs produce it, every run of those entries, why each run was
refused (the pre-gate `_maker_token_ok` reasons, plus the queue-only gate ledger when
`proposal_engine.suggestion_refusal` exists in this build), and its rank in the final
list. Each entry prints the ADMISSION tier the engine gave it - `documented`,
`container`, `sibling`, `tree`, `name`, or `NONE` - and a `container` admission also
prints the drop count it was scored on (an immediate child folder holding registered
models, or a direct registered managed archive). The `ancestor` tier is RETIRED
(`Mf-y6hs`): a folder above the projects is a container at best, so nothing here
answers `ancestor` any more. A `container` entry with no surviving run is admitted
under its own folder name (whitespace trimmed) by the container-tier name gates, and
the stage (c) block prints that line.

A suggestion admitted at the `container` or `documented` tier takes its folder or
document name WHOLE (whitespace trimmed only), never a token window (`Mf-tysi`), so a
proposed canonical may carry packaging words (`of`, `the`, `print`) and
`proposal_engine.suggestion_refusal()` - the `name-shape verdict` line - can report
`packaging-word` for a name the queue legitimately proposes. That verdict is a claim
about the TOKEN SHAPE only; the admission tier is what admitted the name, and
`--explain` prints that note beside a refusal. The run-mined tiers (`tree`, `sibling`,
`name`) and handle-only documents keep the run canonical, which may be a sub-run.

One queue-only POST-PASS sits over that finished list (`Mf-qvn9`): a `container`-tier
suggestion whose name STARTS WITH a maker the vocabulary already knows is a DROP of
that maker, not a new one, so it is removed from the queue and recorded in the
engine's `drops` ledger (`{dropped canonical: maker display}`). The tier test is what
keeps it narrow - a `documented`, `sibling`, `tree` or `name` record is a document's
statement or a placement verdict and is never dropped. The candidate's `canonical`
splits into `_vendor_key()` tokens, which maps every run of non-alphanumerics
(` - `, `-`, `_`, `:`, `.`, `,`, `/`, brackets, whitespace) to ONE boundary, so NO
separator is enumerated and the rule never looks for a dash or a year. Both sides fold
with `_compact` (lowercase, non-alphanumerics removed) and compare only at the
candidate's whole-TOKEN boundaries, which is why `_compact` and not `vocab_key`:
compaction is the fold a document and a folder are already matched by, while
`vocab_key` leet-folds only tokens that contain a letter (`Wave5` -> `waves`, `Bot1`
-> `botl`, `3D` -> `ed`) and would turn a release number into a name fragment. The leet
limitation is deliberate and pinned: `V3LLM00R Forge` is NOT equated with `Vellmoor
Forge`, so it is proposed under its own spelling. The LONGEST proper token prefix wins
and a name is never a proper prefix of itself, so a maker folder is still proposed as
the container it is. The rule is QUEUE-ONLY - one pass over the finished map, no
placement input read or written, and one pass is the fixpoint. Its authority is Oracle
Option B: on `--db` the confirmed makers (and the aliases whose owner is one), the
rejected keys and this run's own PRE-FILTER proposals; on `--root` THIS RUN's
proposals only, because no `library` is passed to the engine here; a stored
`suggested` row confers NO prefix authority on either door. `--explain` prints the
drop-of line for a name that is absent for that reason, so the operator is not told
the name was never admitted.

`--db --rebuild --json` carries the whole-library rebuild report: `before_count` and
`after_count`, the `counts` census (its `by_tier` keys are the rebuild's own tier
order - `documented`, `container`, `sibling`, `tree`, `name`, `unjudged` - with
`ancestor` gone), `gone` and `surviving` (each capped at 20 rows for the report), the
`undo` proof, and the ADDITIVE `names` list: every surviving suggested maker name in
rank order, so an assertion about a name does not have to hope it landed inside the
20-row sample.

WHAT THIS FILE IS, since Mf-yitm: measurements and interpretations live in
`curiarium/api/proposal_engine.py`, an app-free module (no FastAPI, no database), so
the API can call the same rules a route needs without a subprocess or a second copy.
The engine is app-free, not stdlib-only: it uses `pypdf` for PDF text and document
info, so run this harness under the repo virtualenv (`.venv/bin/python`, which
installs `curiarium/api/requirements*.lock`). What is left here is argv, the sys.path
bootstrap that lets that interpreter find the engine, and the rendering - which is
why nothing below defines a rule, and why a `def suggest` in this file would be a fork
of the engine rather than a fix to it.
"""

import argparse
import dataclasses
import hashlib
import json
import os
import sqlite3
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path
from typing import Dict, List, Mapping, Optional, Sequence

ENGINE_DIR = Path(__file__).resolve().parents[1] / "api"
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

import curator_areas  # noqa: E402  (after the sys.path bootstrap, by construction)
import proposal_engine  # noqa: E402  (after the sys.path bootstrap, by construction)

# `scan_levels()` calls the library root `"."`; a row written before that was true can
# carry `""`. Neither is a place an operator has, so the root is labelled once.
ROOT_PLACES = ("", ".")
MAX_EVIDENCE_PLACES = 5

# The sha256 of zero bytes: the state of a `-wal` that holds nothing, whether it is
# absent or was created empty by a read-only open (see `source_digests`).
EMPTY_DIGEST = hashlib.sha256(b"").hexdigest()


# --- rendering the queue -----------------------------------------------------


def witness_places(record: dict) -> List[str]:
    """Where in the tree this name was witnessed, in the operator's words.

    `maker_vocabulary`'s `where` holds level PATHS from the walk, and the root is
    named once as `the library root` because a bare `.` says nothing in a report. A
    name seen at the root and in `import` came from both, and printing only one of
    them is a half-truth. The folder names are capped because one row is a row, not a
    listing. Rendering only: which paths are in `where` is the engine's answer.
    """
    paths = [path for path in (record.get("where") or []) if isinstance(path, str)]
    places: List[str] = []
    for path in paths:
        if path in ROOT_PLACES or path in places:
            continue
        places.append(path)
        if len(places) == MAX_EVIDENCE_PLACES:
            break
    if any(path in ROOT_PLACES for path in paths):
        places.insert(0, "the library root")
    return places


def suggestion_rows(vocabulary: dict) -> List[dict]:
    """`maker_vocabulary()`'s `suggestions` as queue rows, in the engine's rank order.

    Rendering only: the collapse, the spelling that wins, the rank and the evidence
    sentence are all the engine's. This reshapes them so one renderer reads a
    `--root` run and a `--db` run alike.
    """
    rows: List[dict] = []
    for key, record in (vocabulary.get("suggestions") or {}).items():
        name = str(record.get("canonical") or key)
        sentence = str(record.get("evidence") or "")
        rows.append({
            "name": name,
            "witness_rows": int(record.get("count") or 0),
            "spellings": [s for s in (record.get("spellings") or {}) if s != name],
            # The PRODUCT's evidence builder, not a second one: `--root` and `--db`
            # must agree on why a row is in the list, and a copy here is how the two
            # surfaces start disagreeing about it.
            "evidence": proposal_engine.suggestion_evidence(record),
            "sentence": sentence,
            "tier": str(record.get("tier") or ""),
            "source": str(record.get("source") or ""),
            "projects": int(record.get("projects") or 0),
        })
    return rows


def queue_rows(page: dict) -> List[dict]:
    """`vocabulary_service.list_rows()`' maker rows, in the same row shape.

    The evidence entries are the product's own (`kind`, `where`, `detail`), plus the
    ADDITIVE `source` and `projects` an entry carries when it has them, so the `--db`
    output is the same document as the `--root` output: the two doors agree on the
    admission fields (`tier`/`source`/`projects`, and `evidence[].{source,projects}`)
    as well as on `kind`/`where`/`detail`, and can be diffed name by name. `rank_points`
    is the STORED rank the queue sorts by.
    """
    rows: List[dict] = []
    for item in page.get("makers") or []:
        name = str(item.get("canonical_name") or item.get("name") or "")
        evidence: List[dict] = []
        for entry in item.get("evidence") or []:
            if not isinstance(entry, dict):
                continue
            witness = {
                "kind": str(entry.get("kind") or ""),
                "where": str(entry.get("where") or ""),
                "detail": str(entry.get("detail") or ""),
            }
            source = str(entry.get("source") or "")
            if source:
                witness["source"] = source
            if entry.get("projects") is not None:
                witness["projects"] = int(entry.get("projects") or 0)
            evidence.append(witness)
        # The row's own admission fields, read off its evidence: a row stored by an
        # older build carries no `source` and reads as `suggested`, which is what this
        # door always said.
        source = next(
            (entry["source"] for entry in evidence if entry.get("source")), ""
        )
        projects = max((int(entry.get("projects") or 0) for entry in evidence), default=0)
        rows.append({
            "name": name,
            "witness_rows": int(item.get("witness_rows") or 0),
            "spellings": [str(alias) for alias in item.get("aliases") or [] if str(alias) != name],
            "evidence": evidence,
            "sentence": evidence[0]["detail"] if evidence else "",
            "tier": source or "suggested",
            "source": source,
            "projects": projects,
            "rank_points": int(item.get("rank_points") or 0),
        })
    return rows


def render_suggestion(row: dict) -> str:
    """One suggestion: the name, its spellings, its witnesses, then its evidence.

    The record's own `evidence` sentence prints only when no evidence entry already
    carries it, because in this build the product writes that sentence as every
    entry's `detail` - reading it twice would make one fact look like two.
    """
    spellings = [row["name"]] + list(row["spellings"])
    head = row["name"] if len(row["name"]) <= 52 else "..." + row["name"][-49:]
    listing = f"spellings {len(spellings)}: {', '.join(spellings)}"
    out = [f"{head:<52} witnesses {row['witness_rows']:>4}   {listing}"]
    for item in row["evidence"]:
        out.append(f"  evidence  {item['kind']:<8} {item['where']}")
        out.append(f"            detail   {item['detail']}")
    details = {item["detail"] for item in row["evidence"]}
    if row["sentence"] and row["sentence"] not in details:
        out.append(f"  record    {row['sentence']}")
    return "\n".join(out)


def render_header(lines: Sequence[str], rows: Sequence[dict], total: int) -> str:
    """The run's statement of itself: what was read, and what it is about to print."""
    out = list(lines)
    out.append(f"proposing {len(rows)} of {total} suggestions")
    return "\n".join(out)


def scope_extent(scopes: Optional[dict]) -> Dict[str, int]:
    """An artefact's `scopes` claim as `{measured, total}`, or 0 of 0 when it made none.

    The two numbers are the document's OWN answer about how far measurement reached,
    so reading them is how a diff stays honest: 0 of 0 is not a claim that nothing was
    measured, it is the absence of a claim, and `measured < total` is false for it.
    """
    if not isinstance(scopes, dict):
        return {"measured": 0, "total": 0}
    try:
        measured = int(scopes.get("measured") or 0)
        total = int(scopes.get("total") or 0)
    except (TypeError, ValueError):
        return {"measured": 0, "total": 0}
    return {"measured": measured, "total": total}


def payload(source: str, rows: Sequence[dict], scopes: Optional[dict] = None) -> dict:
    """The `--json` document: `{source, count, rows[]}`, the shape a previous run has.

    `source` says WHICH door produced it (`suggest_vocabulary --root <path>` or the
    database URL), so two artefacts that disagree can be told apart before anyone
    argues about a name. Additive keys are allowed; `name`, `witness_rows`,
    `evidence[].{kind,where,detail}` and `spellings` are not optional. The row-level
    `tier`/`source`/`projects` and the `evidence[].{source,projects}` keys are additive
    admission fields (`Mf-o55s`) that BOTH doors emit alike, so a `--root` and a `--db`
    artefact can be compared name by name.

    `scopes` and `truncated` are the additive extent of MEASUREMENT, so a bounded run
    can never masquerade as a full one - diffing a sample against the whole tree
    otherwise reports every unmeasured name as a rule change. `scopes` is
    `{"measured": N, "total": M}`, the project scopes this run measured of the ones it
    could have:

    * `--root` measures the DIRECTORY scopes `placement_rows()` reported, so it is
      `len(facts)` of `len(dir_scopes)` - and `--facts-limit` below that count makes
      `truncated` true;
    * `--db` lists no directory, reads no document and applies no measurement bound,
      so it reports the project scopes the copy's own database describes, all of them
      read (measured == total). The number is a scope count, not a fact-bag count,
      and it says this door bounded nothing rather than how many PDFs exist.

    A `scopes` of None means the caller declared nothing, and the document says 0 of 0
    with `truncated` false rather than inventing a measurement. `truncated` is
    `measured < total` written out for a reader that does not want to compare numbers.
    """
    extent = scope_extent(scopes)
    return {
        "source": source,
        "count": len(rows),
        "rows": [
            {
                "name": row["name"],
                "witness_rows": row["witness_rows"],
                "spellings": list(row["spellings"]),
                "evidence": [_payload_evidence(item) for item in row["evidence"]],
                "tier": str(row.get("tier") or ""),
                "source": str(row.get("source") or ""),
                "projects": int(row.get("projects") or 0),
            }
            for row in rows
        ],
        "scopes": extent,
        "truncated": extent["measured"] < extent["total"],
    }


def render_summary(rows: Sequence[dict], total: int, tally: Counter,
                   gate_available: bool) -> str:
    """The two censuses: what evidence each row carries, and what the gate refused.

    The gate census is a count of RUNS, not of names - a refused run is a window of
    tokens the tree spelled and the suggester declined, and the pre-gate two
    (`numeric-token`, `packaging-word`) are the ones `maker_tokens()` discards without
    a ledger, so the harness names them by the engine's own labels rather than by a
    second opinion of its own.
    """
    out = ["summary"]
    witnesses = sum(row["witness_rows"] for row in rows)
    spellings = sum(len(row["spellings"]) for row in rows)
    out.append(
        f"  suggestions {len(rows)} of {total}   witnesses {witnesses}   "
        f"aliases {spellings}"
    )
    out.append("  evidence")
    if rows:
        for kind, count in sorted(Counter(
            item["kind"] for row in rows for item in row["evidence"]
        ).items()):
            out.append(f"    {kind or '(none)':<22} {count}")
    else:
        out.append("    (no suggestion to read evidence from)")
    out.append("  rejected at the gate")
    if tally:
        for reason, count in sorted(tally.items(), key=lambda item: (-item[1], item[0])):
            out.append(f"    {reason:<22} {count}")
    else:
        out.append("    (nothing was refused)")
    if not gate_available:
        out.append("  gate ledger unavailable in this build "
                   "(proposal_engine.suggestion_refusal)")
    return "\n".join(out)


def render_diff(diff: dict, limit: int = 0) -> str:
    """The `--diff` text: what appeared, what disappeared, and the count line.

    Rendering only - both lists are `diff_payload()`'s. `limit` caps each list the way
    `--top` caps the queue, so a thousand-name change is still one screen.
    """
    counts = (
        f"diff   before {diff['before']['count']}  after {diff['after']['count']}  "
        f"appeared {len(diff['appeared'])}  disappeared {len(diff['disappeared'])}  "
        f"unchanged {diff['unchanged']}"
    )
    out = [
        counts,
        f"  before source {diff['before']['source']}",
        f"  after  source {diff['after']['source']}",
        "",
        "appeared",
    ]
    for name in diff["appeared"][:limit or None]:
        out.append(f"  + {name}")
    if not diff["appeared"]:
        out.append("  (none)")
    out.append("")
    out.append("disappeared")
    for name in diff["disappeared"][:limit or None]:
        out.append(f"  - {name}")
    if not diff["disappeared"]:
        out.append("  (none)")
    shown = len(diff["appeared"][:limit or None]) + len(diff["disappeared"][:limit or None])
    hidden = len(diff["appeared"]) + len(diff["disappeared"]) - shown
    out.append("")
    out.append(
        f"  changed {len(diff['appeared']) + len(diff['disappeared'])} "
        f"(appeared {len(diff['appeared'])}, disappeared {len(diff['disappeared'])}, "
        f"unchanged {diff['unchanged']})"
        + (f"; {hidden} not printed (--top {limit})" if hidden else "")
    )
    return "\n".join(out)


def _payload_evidence(item: dict) -> dict:
    """One evidence entry as `--json` carries it: the required three plus the additive two.

    `source` and `projects` are emitted only when the entry has them, so an artefact from
    an older door keeps its shape while `--root` and `--db` agree on a current one.
    """
    entry = {"kind": item["kind"], "where": item["where"], "detail": item["detail"]}
    if item.get("source"):
        entry["source"] = str(item["source"])
    if item.get("projects") is not None:
        entry["projects"] = int(item["projects"] or 0)
    return entry


def diff_payload(previous: Optional[dict], source: str, rows: Sequence[dict]) -> dict:
    """What this run proposes that the previous artefact did not, and the reverse.

    Matched by `name`, which is the one field both artefacts must carry. An artefact
    written before the `--top` fix could be display-truncated: a run that printed
    `--top 5` declared `count 1283` and carried five rows, so the count line repeats
    each artefact's DECLARED count and the lists are what the rows themselves say - a
    truncated comparison stays visible rather than silently short. Current artefacts
    cannot be truncated this way.
    """
    earlier = previous if isinstance(previous, dict) else {}
    before = [
        str(item.get("name") or "")
        for item in earlier.get("rows") or []
        if isinstance(item, dict) and item.get("name")
    ]
    after = [row["name"] for row in rows]
    before_set, after_set = set(before), set(after)
    return {
        "before": {
            "source": earlier.get("source"),
            "count": int(earlier.get("count") or len(before)),
        },
        "after": {"source": source, "count": len(after)},
        "appeared": [name for name in after if name not in before_set],
        "disappeared": [name for name in before if name not in after_set],
        "unchanged": len(before_set & after_set),
    }


def truncation_warnings(previous: Optional[dict], scopes: Optional[dict]) -> List[str]:
    """What a `--diff` owes the operator when either side measured part of the tree.

    A truncated artefact is a SAMPLE: a name whose evidence lay beyond the measured
    scopes is missing from it, and a name-matched diff cannot tell that from a rule
    change. The DIRECTION is not cosmetic - a truncated PREVIOUS artefact makes its own
    gaps read as `appeared`, a truncated CURRENT run makes its gaps read as
    `disappeared` - so each side gets its own sentence with its own numbers. An
    artefact carrying no `scopes` (the owner's `suggestions-before.json`) is UNKNOWN,
    not truncated: unknown says nothing rather than guessing.

    Mutation: drop the warning, or compare against `total` where 0 means "declared
    nothing" and warn on an artefact that made no claim, and the operator either reads a
    before/after that is only the difference of two sampling sizes, or learns to scroll
    past a warning that fires on the owner's own before-file.
    """
    earlier = previous if isinstance(previous, dict) else {}
    out: List[str] = []
    before = scope_extent(earlier.get("scopes"))
    if before["measured"] < before["total"]:
        out.append(
            f"warning: the previous artefact measured {before['measured']} of "
            f"{before['total']} project scopes, so names beyond them read as appeared"
        )
    after = scope_extent(scopes)
    if after["measured"] < after["total"]:
        out.append(
            f"warning: this run measured {after['measured']} of {after['total']} "
            "project scopes, so names beyond them read as disappeared"
        )
    return out


# --- the gate, read one run at a time ---------------------------------------


def entry_text(entry: dict) -> str:
    """The text the engine mines a name from: a FILE's stem, a directory's whole name.

    `proposal_engine._entry_run_name` is the one implementation - including the rule
    that a file's EXTENSION is never mined, so `Chosen.zip` cannot become a maker
    called `Chosen Zip` - and this delegates to it. A copy here would search different
    names from the scan, which is how `--explain` starts answering about a name the
    queue never saw.
    """
    return proposal_engine._entry_run_name(entry)


def _windows(name: str) -> List[dict]:
    """Every 2..4 token window of `name`, WITH the engine's verdict on each.

    `proposal_engine._token_windows` is the ONE implementation and this is the door
    onto it. A copy here would answer a different question from the scan the day one
    of them changed - the plan's own round-1 veto - and `--explain` exists precisely
    because a name that cannot be explained is the next invisible bug.
    """
    return proposal_engine._token_windows(name)


def _pre_gate_reason(window: dict) -> Optional[str]:
    """Why the engine's own window record says this window never became a run.

    `_token_windows` keeps the verdict `_maker_token_ok` reached (`numeric-token` or
    `packaging-word`), so the answer is READ rather than re-derived: the engine's
    labels, decided by the engine's rules.
    """
    return window.get("refused")


def refusal_ledger(name: str) -> List[dict]:
    """Every token run of `name` with the engine's verdict: kept, or why not.

    The ACCEPTED set is `maker_tokens()`'s - the harness asks and does not decide -
    and a window missing from it is labelled with `_pre_gate_reason()`. A window that
    passes both pre-gates and still is not reported is labelled
    `already-reported-run`, which is what two overlapping spellings of one run look
    like (the engine de-duplicates by key and position).
    """
    accepted = {
        (run["key"], run["position"]) for run in proposal_engine.maker_tokens(name)
    }
    ledger: List[dict] = []
    for window in _windows(name):
        verdict: Optional[str] = None
        if (window["key"], window["position"]) not in accepted:
            verdict = _pre_gate_reason(window) or "already-reported-run"
        ledger.append({
            "display": window["display"],
            "key": window["key"],
            "position": window["position"],
            "verdict": verdict,
        })
    return ledger


def gate_verdict(name: str) -> Optional[str]:
    """The queue-only gate's answer for one run, or None when the build lacks it.

    `suggestion_refusal` is newer than this harness in some builds, so it is asked
    through `getattr` and a build without it says so instead of pretending the gate
    passed. `None` ALSO means the gate passed; `gate_available()` tells the two apart.
    The refusal is asked with its STRICT default (`tier=None`): `Mf-qfok`'s
    container-tier relaxation belongs to names container EVIDENCE admitted, and this
    harness answers for a run's NAME SHAPE.
    """
    refusal = getattr(proposal_engine, "suggestion_refusal", None)
    if refusal is None:
        return None
    return refusal(name)


def gate_available() -> bool:
    """Whether this build of the engine exposes the queue-only gate ledger."""
    return getattr(proposal_engine, "suggestion_refusal", None) is not None


def gate_tally(levels: Sequence[dict]) -> Counter:
    """Every run the walk produced, counted by the reason it was not proposed.

    A RUN, not a name: a refused run is one window of tokens the tree spelled and the
    suggester declined, and counting names would hide a drop that spelled three bad
    windows behind one row. The pre-gate refusals are the harness's reading (the
    engine discards those silently), and every kept run is then put to the queue gate
    when this build has one. Every reason here is the strict name-shape answer: no tier
    relaxation reaches the tally.
    """
    tally: Counter = Counter()
    for level in levels:
        for entry in level["entries"]:
            for item in refusal_ledger(entry_text(entry)):
                if item["verdict"]:
                    tally[item["verdict"]] += 1
                    continue
                reason = gate_verdict(item["display"])
                if reason:
                    tally[reason] += 1
    return tally


# --- `--explain` ------------------------------------------------------------


def explain_report(
    name: str,
    levels: Sequence[dict],
    vocabulary: dict,
    projects: Optional[frozenset] = None,
    statements: Sequence[dict] = (),
    containers: Optional[Mapping[str, int]] = None,
    scope: str = "",
    tunables: proposal_engine.PlacementTunables = proposal_engine.DEFAULT_TUNABLES,
) -> str:
    """Every stage for one name, proposed or absent. Always exit 0: an absent name
    that cannot be explained is the next invisible bug, not a usage error.

    (a) the entry names whose token runs yield this name; (b) each run of each such
    entry, with the ADMISSION verdict of the entry it came from - `documented`,
    `container`, `sibling`, `tree`, `name`, or `NONE`, which is the answer for a name
    that is only a folder inside a project (the `ancestor` answer is RETIRED by
    `Mf-y6hs`); (b) also carries each window's PRE-gate verdict, and (c) the runs
    `suggestion_gate()` refused after the pre-gates (`suggestion_refusal()`'s own
    verdicts print under "queue gate" in the same block, one stage further on). (d) is
    the tier that admitted it and its rank. Stage (a)-(c) is
    `proposal_engine.explain_suggestion()`'s own answer: the harness renders it and
    decides nothing.

    `containers`, `scope` and `tunables` are the SAME values the scan was given,
    passed straight through: an explanation computed against a different container map
    or import area than the queue would be a second opinion, not a diagnostic. The map
    is also what prints the drop count beside a `container` admission - the number the
    engine scored, read off the one map that was scored. A drop is an immediate child
    folder holding a registered model, or a registered managed archive sitting directly
    in the folder (`Mf-o55s`).

    A `container` entry with NO surviving token run (`Mf-qfok`: a single-token or
    short-trailing-number folder name) is admitted under its own whole name with a
    SYNTHESIZED `best`, so stage (b) prints `(no 2-4 token window at all)` and stage
    (c) prints `kept by the scan: 0` - and this renderer then prints one line saying
    so, naming `proposal_engine.suggestion_refusal(..., tier='container')`, because the
    admission is the reason the name is in (d) at all. The top-level `name-shape
    verdict` is the engine's TIER-AWARE answer: `passes every gate` for a container the
    relaxation admits, and the strict verdict for every name with no container evidence
    behind it (a below-floor folder, a three-digit tail, two numeric tokens, or an
    entry inside a project).

    A name that is absent from the queue because it is a DROP of a known maker
    (`Mf-qvn9`) is answered as that and not as "never admitted": `explain_suggestion()`
    reports the maker display as `drop_of`, and this renderer prints the drop-of line
    under (d) beside the suggestion count, in the words the operator reads the rule as
    (a container whose name starts with a maker the vocabulary already knows).
    """
    key = proposal_engine.vocab_key(name)
    folded = proposal_engine.fold_name(name)
    explained = proposal_engine.explain_suggestion(
        name, levels, projects=projects, statements=statements,
        containers=containers, scope=scope, tunables=tunables,
    )
    out = [
        f"explain {name}",
        f"  vocab key {key!r}   folded {folded!r}",
        f"  name-shape verdict {explained['refusal'] or 'passes every gate'}",
    ]
    if explained["refusal"]:
        # `Mf-tysi`: a refused name shape is not the whole answer - a `container` or
        # `documented` admission proposes a whole folder/document name, which may carry
        # a packaging word the verdict refuses. Say so beside the verdict.
        out.append(
            "  note the verdict above is about the TOKEN SHAPE only: a `container` or "
            "`documented` admission proposes its folder or document name WHOLE, so a "
            "proposed name may carry packaging words"
        )
    out.append("")
    container_floor = tunables.effective().container_min_children
    for entry in explained["entries"]:
        admitted = entry["admission"] or (
            "NONE (a component of a project, an app-owned area or legacy bucket, or a "
            "folder holding none)"
        )
        out.append(f"  admission {admitted}   entry {entry['entry']}")
        if entry["admission"] == "container":
            # The drop count the engine scored, read off the ONE map it was given -
            # a count derived again here could disagree with the admission above it.
            children = int((containers or {}).get(entry["entry"], 0) or 0)
            out.append(
                f"  container {children} drop(s) - folders or archives, the floor is "
                f"{container_floor} (`container_counts()`)"
            )
        out.append(
            f"  tier {entry['tier'] or '-'}   witnesses {entry['witnesses']}   "
            f"vendor prefix {entry['vendor_prefix'] or '-'}"
        )
        for item in entry["documents"]:
            out.append(f"  document {item['kind']:<8} {item['name']} at {item['where']}")
        out.append("")

    # (a)-(c) are `explain_suggestion()`'s OWN entries, rendered - never re-selected
    # here. The engine picks an entry by the window key PLUS a separator-blind compact
    # fallback (`VendorNameHere` documents `Vendor Name Here`), so a membership rule in
    # this file would disagree with the block above it on one screen. The engine
    # already reports every window, its pre-gate verdict and the gates' own verdicts,
    # so there is nothing left for the harness to decide.
    out.append(f"(a) entry names whose token runs yield this name: {len(explained['entries'])}")
    for entry in explained["entries"]:
        out.append(f"    {entry['entry']}")
    if not explained["entries"]:
        out.append("    (none: no entry in this walk spells this name)")

    for index, entry in enumerate(explained["entries"], 1):
        out.append("")
        out.append(f"  entry {index}: {entry['entry']}  ({entry['kind']})")
        out.append("  (b) windows of this entry, and the engine's verdict on each")
        if not entry["windows"]:
            out.append("      (no 2-4 token window at all)")
        for item in entry["windows"]:
            state = f"refused {item['refused']}" if item.get("refused") else "passes pre-gate"
            out.append(
                f"      {item['position']:<7} {item['display']:<38} "
                f"key {item['key']:<28} {state}"
            )
        # A window the pre-gates passed, the engine DISCARDED from the run list (two
        # overlapping spellings of one run de-duplicate by key and position), and the
        # queue-only gates then decide. This is the engine's `runs` list, so the
        # printed "kept" set is exactly the set the scan fed to `best_run`.
        out.append(
            f"  (c) kept by the scan: {len(entry['kept'])}   "
            f"refused by a gate AFTER the pre-gates: {len(entry['refused'])}"
        )
        for item in entry["refused"]:
            out.append(f"      refused {item['display']:<34} {item['reason']}")
        if not entry["refused"]:
            # "(none)" here means none was refused BY THIS STAGE - not that nothing was
            # refused at all: a window the pre-gates killed is reported in (b), one line
            # above, with its own reason. Saying which stage is silent is the whole
            # point of an explanation.
            out.append("      (none at this stage; see (b) for the pre-gate verdicts)")
        if entry["admission"] == "container" and not entry["kept"]:
            # `Mf-qfok`: the container is admitted under its own whole name with a
            # SYNTHESIZED best run, so an empty kept list is not a contradiction -
            # without this line stage (b)/(c) would read as "nothing survived" beside
            # an admission that says `container`.
            out.append(
                "      a container with no surviving run is admitted under its own name "
                "by the container name gates "
                "(proposal_engine.suggestion_refusal(..., tier='container'))"
            )
        if not gate_available():
            out.append(
                "      gate ledger unavailable in this build "
                "(proposal_engine.suggestion_refusal)"
            )
        else:
            out.append("      queue gate (proposal_engine.suggestion_refusal)")
            for display in entry["kept"]:
                out.append(
                    f"      {display:<38} {gate_verdict(display) or 'passes'}"
                )

        out.append("(d) in the final suggestions")
    suggestions = vocabulary.get("suggestions") or {}
    record: Optional[dict] = None
    position = 0
    for index, (suggest_key, item) in enumerate(suggestions.items(), 1):
        if suggest_key == key or proposal_engine.vocab_key(item.get("canonical") or "") == key:
            position, record = index, item
            break
    if record is None:
        out.append(f"    no: none of this build's {len(suggestions)} suggestions is this name")
        drop_of = explained.get("drop_of")
        if drop_of:
            out.append(
                f"    not proposed: it is a drop of {drop_of} - a container whose name "
                "starts with a maker the vocabulary already knows"
            )
        for candidate_key in (vocabulary.get("candidates") or {}):
            if candidate_key == folded or proposal_engine.vocab_key(candidate_key) == key:
                out.append(
                    f"    it IS a candidate in fold space ({candidate_key!r}), so the run "
                    "was mined and the collapsed list dropped or outranked it"
                )
                break
        else:
            out.append("    and no candidate carries it either")
    else:
        out.append(f"    yes: rank {position} of {len(suggestions)}   tier {record.get('tier')}")
        out.append(f"    canonical {record.get('canonical')}   witnesses {record.get('count')}")
        out.append(f"    spellings {json.dumps(record.get('spellings') or {}, sort_keys=True)}")
        out.append(f"    vendor keys {record.get('vendor_keys')}")
        out.append(f"    evidence {record.get('evidence')}")
    return "\n".join(out)


# --- `--db`: a temp copy, the product's own run, and a proof ---------------


def _digest(path: Path) -> Optional[str]:
    """sha256 of one file's bytes, or None when the file is not there.

    `None` is an answer, not a gap: the caller decides whether an absent sidecar is
    the same state as an empty one (`source_digests()` does, and says why).
    """
    if not path.exists():
        return None
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def source_digests(source: Path) -> Dict[str, Optional[str]]:
    """The source database and its `-wal`, and deliberately NOT its `-shm`.

    The `-shm` is a shared-memory index SQLite maps and may touch on a read-only open,
    so its bytes are not a claim about this run. The database and its write-ahead log
    are: if either moved, this harness wrote to the source and the run failed.

    A ZERO-LENGTH `-wal` reads as the same state as no `-wal` at all, and that is
    measured rather than assumed: SQLite creates an EMPTY `-wal` beside a WAL-mode
    database when a reader opens it with no `-shm` to reuse, so the file appearing is
    the lock protocol, not a write. An empty log holds no rows and the database's own
    digest still covers its content - while a `-wal` that HAD bytes and lost them is a
    checkpoint, which is a change and still fails.
    """
    return {"db": _digest(source), "wal": _digest(Path(f"{source}-wal")) or EMPTY_DIGEST}


def default_source() -> Optional[Path]:
    """The database `--db` measures when `--source` is not given.

    `$DB_URL` first (`sqlite:///<path>` is the app's own form), else the API's own
    file, which is where a dev boot leaves the queue it was looking at.
    """
    url = os.environ.get("DB_URL", "")
    prefix = "sqlite:///"
    if url.startswith(prefix) and url[len(prefix):]:
        return Path(url[len(prefix):])
    return ENGINE_DIR / "app.db"


def copy_database(source: Path, target: Path) -> None:
    """Back `source` up into `target` through SQLite, never through the filesystem.

    `mode=ro` on the URI is what makes the source genuinely read-only, and `as_uri()`
    is what makes the URI correct: a `#` or `?` in a path truncates a hand-built
    f-string URI, and the truncated path would be OPENED READWRITE. `.backup()` is
    used rather than a file copy because a WAL database's file alone is not the
    database - the log holds the rows the queue cares about.

    SQLite may leave an EMPTY `-wal` (and its `-shm`) beside a WAL-mode source when a
    reader opens it and there is no existing shared memory to reuse. Neither file
    holds a row, and the source database's own bytes are what the digest proof
    compares - `source_digests()` says so in the same words.
    """
    uri = Path(source).resolve().as_uri() + "?mode=ro"
    origin = sqlite3.connect(uri, uri=True)
    try:
        copy = sqlite3.connect(str(target))
        try:
            origin.backup(copy)
        finally:
            copy.close()
    finally:
        origin.close()


def export_environment(copy_path: Path, storage: Path) -> None:
    """Point the app at the COPY, and switch off everything that runs behind it.

    The same environment the suite boots with, for the same reasons: the published
    sample credentials are the break-glass admin while the users table is empty, and
    nothing optional (snapshots, mount import) may start a thread behind the answer.
    The dispatcher submits a whole-library curator pass on its first tick when none
    has ever run, and that pass PRUNES every measured path whose bytes are not on disk
    - zero is the documented "off", so this measures the queue and not a background
    walk.
    """
    os.environ["DB_URL"] = f"sqlite:///{copy_path}"
    os.environ["FILE_STORAGE"] = str(storage)
    os.environ["AUTH_MODE"] = "auto"
    os.environ["AUTH_ALLOW_INSECURE_DEFAULTS"] = "1"
    os.environ["AUTH_FIRST_RUN_SETUP"] = "false"
    os.environ["SNAPSHOT_SCHEDULE_ENABLED"] = "false"
    os.environ["IMPORT_MOUNT_ON_STARTUP"] = "false"
    os.environ["CURATOR_NIGHTLY_INTERVAL_SECONDS"] = "0"


def app_modules():
    """The API's own modules, imported only AFTER `export_environment()`.

    `db.engine` binds `DB_URL` at import time, so hoisting these to the module top
    would point the whole run at a database outside the temp directory - and would
    make `--help` import FastAPI. The block spans first-party modules from a directory
    the api's isort root does not know, which is what the ordering noqa is for.

    `models` and `select` ride along for one read: `--db` lists no directory, so the
    only honest count of project scopes is the copy's own `project` rows.
    """
    if str(ENGINE_DIR) not in sys.path:
        sys.path.insert(0, str(ENGINE_DIR))
    import models  # noqa: E402, I001
    import vocabulary_service  # noqa: E402
    from db import engine  # noqa: E402
    from migrations import run_migrations  # noqa: E402
    from sqlmodel import Session, select  # noqa: E402

    return engine, Session, run_migrations, vocabulary_service, models, select


def _table_dump(session, models, select) -> str:
    """A deterministic full-column sha256 dump of BOTH vocabulary tables.

    Ordered by id and serialised with sorted keys, so the hash is the whole row set
    (every column, the ten derived ones included) rather than a summary. Used to prove
    an undo restores the queue byte-for-byte.
    """
    records = []
    for name, model in (("maker", models.VocabularyMaker), ("system", models.VocabularySystem)):
        for row in session.exec(select(model).order_by(model.id)).all():
            records.append({"table": name, **row.model_dump()})
    canonical = json.dumps(records, sort_keys=True, default=str).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def _run_rebuild(session, vocabulary_service, models, select, label: str) -> dict:
    """Run the product's whole-library rebuild on the temp COPY and prove its undo."""
    import audit  # noqa: E402
    import operations_service  # noqa: E402

    ctx = audit.runner_context()
    before_page = vocabulary_service.list_rows(session, status="suggested", kind="maker")
    before_rows = queue_rows(before_page)
    before_dump = _table_dump(session, models, select)
    plan_started = time.monotonic()
    plan = operations_service.build_plan(session, "vocabulary-rebuild", "", {})
    plan_seconds = round(time.monotonic() - plan_started, 3)
    review = dict((plan.review or {}).get("rebuild") or {})
    rebuild_started = time.monotonic()
    result = vocabulary_service.rebuild(session, ctx, actor="system")
    rebuild_seconds = round(time.monotonic() - rebuild_started, 3)
    after_page = vocabulary_service.list_rows(session, status="suggested", kind="maker")
    after_rows = queue_rows(after_page)
    after_dump = _table_dump(session, models, select)
    after_name_set = {row["name"] for row in after_rows}
    gone_rows = [
        row for row in before_rows if row["name"] not in after_name_set
    ][:20]
    # `surviving` is the 20-row report sample; `names` is EVERY survivor in rank order
    # (`list_rows()`'s own ORDER BY), so an acceptance assertion about a name does not
    # have to hope the name landed inside the sample. The cap on `surviving` stays: it
    # feeds a 20-row report, not the acceptance.
    surviving_rows = after_rows[:20]
    names = [row["name"] for row in after_rows]
    undo_started = time.monotonic()
    undo_result = vocabulary_service.undo(session, ctx, result["batch"], actor="system")
    undo_seconds = round(time.monotonic() - undo_started, 3)
    undo_dump = _table_dump(session, models, select)
    counts = {
        "clear": result["clear"],
        "merge": result["merge"],
        "create": result["create"],
        "updated": result["updated"],
        "keep": result["keep"],
        "keep_makers": result["keep_makers"],
        "keep_systems": result["keep_systems"],
        "by_tier": result["by_tier"],
        "skipped_pointed_at": result["skipped_pointed_at"],
        "skipped_uncovered": result["skipped_uncovered"],
    }
    return {
        "source": label,
        "mode": "rebuild",
        "sentence": review.get("sentence") or "",
        "counts": counts,
        "before_count": len(before_rows),
        "after_count": len(after_rows),
        "gone": gone_rows,
        "surviving": surviving_rows,
        "names": names,
        "undo": {
            "batch": result["batch"],
            "restored": undo_result["restored"],
            "skipped": undo_result["skipped"],
            "seconds": undo_seconds,
            "before_sha256": before_dump,
            "after_rebuild_sha256": after_dump,
            "after_undo_sha256": undo_dump,
            "byte_identical": undo_dump == before_dump,
        },
        "timing": {
            "plan_seconds": plan_seconds,
            "rebuild_seconds": rebuild_seconds,
        },
    }


def _print_rebuild(report: dict, unchanged: bool, args) -> int:
    """Print the rebuild report as JSON or readable text; exit 1 if the source moved."""
    status = f"source unchanged: {'yes' if unchanged else 'NO'}"
    if args.json:
        report = dict(report, source_unchanged=unchanged)
        json.dump(report, sys.stdout, indent=1, sort_keys=True)
        sys.stdout.write("\n")
        print(status, file=sys.stderr)
        return 0 if unchanged else 1
    counts = report["counts"]
    undo = report["undo"]
    lines = [
        f"rebuilding suggestions in {report['source']}   (read-only: a temp COPY is "
        "written, the source is opened mode=ro)",
        f"sentence {report['sentence']}",
        (
            f"counts   clear={counts['clear']} merge={counts['merge']} create={counts['create']} "
            f"updated={counts['updated']} keep={counts['keep']} "
            f"keep_makers={counts['keep_makers']} keep_systems={counts['keep_systems']} "
            f"skipped_pointed_at={counts['skipped_pointed_at']} "
            f"skipped_uncovered={counts['skipped_uncovered']}"
        ),
        "by_tier  " + ", ".join(
            f"{key}={value}" for key, value in counts["by_tier"].items()
        ),
        f"queue    {report['before_count']} -> {report['after_count']} suggested maker(s)",
        "gone (first 20)",
        *[f"  - {row['name']} (witnesses {row['witness_rows']})" for row in report["gone"]],
        "surviving (first 20)",
        *[f"  + {row['name']} (witnesses {row['witness_rows']})" for row in report["surviving"]],
        (
            f"undo     restored={undo['restored']} skipped={len(undo['skipped'])} "
            f"byte-identical={'yes' if undo['byte_identical'] else 'NO'}"
        ),
        f"sha256   before={undo['before_sha256']}",
        f"         rebuild={undo['after_rebuild_sha256']}",
        f"         undo={undo['after_undo_sha256']}",
        (
            f"timing   plan={report['timing']['plan_seconds']}s "
            f"rebuild={report['timing']['rebuild_seconds']}s undo={undo['seconds']}s"
        ),
        status,
    ]
    print("\n".join(lines))
    return 0 if unchanged else 1


def run_db(args) -> int:
    """The live read-only half: copy, run the product's `suggest()`, prove, report."""
    source = Path(args.source).expanduser() if args.source else default_source()
    if source is None or not source.is_file():
        print(f"no such database: {source}", file=sys.stderr)
        return 2
    before = source_digests(source)
    label = f"sqlite:///{source.resolve()}"
    with tempfile.TemporaryDirectory(prefix="suggest-vocabulary-") as scratch:
        copy_path = Path(scratch) / "queue.db"
        copy_database(source, copy_path)
        export_environment(copy_path, Path(scratch) / "storage")
        engine, Session, run_migrations, vocabulary_service, models, select = app_modules()
        # The COPY is brought up to this build's schema, never the source: a dev box's
        # database can lag the checkout by several migrations and a stale schema would
        # read as "the queue is empty" rather than as "this file is old". This is the
        # only migration step in this file and it writes to the temp copy.
        schema = run_migrations(engine)
        session = Session(engine)
        rebuild_report = None
        try:
            if getattr(args, "import_area", None) is not None:
                # `get_import_area()` reads through its own session/connection, so an
                # explicit `--import-area` override must be COMMITTED on the copy
                # before `suggest()`/`_run_rebuild` can see it.
                import settings_service

                settings_service.set_import_area(args.import_area, session=session)
                session.commit()
            if getattr(args, "rebuild", False):
                rebuild_report = _run_rebuild(session, vocabulary_service, models, select, label)
                result = rebuild_report["counts"]
                rows = rebuild_report["surviving"]
            else:
                result = vocabulary_service.suggest(session)
                page = vocabulary_service.list_rows(session, status="suggested", kind="maker")
                rows = queue_rows(page)
            # `--db` walks no directory and `--facts-limit` does not reach this door: the
            # product reads EVERY cached scope the copy describes, so the extent it
            # declares is that count on both sides and the artefact is never truncated.
            scope_count = len(session.exec(select(models.Project)).all())
        finally:
            session.close()
            engine.dispose()
        unchanged = source_digests(source) == before
    if rebuild_report is not None:
        return _print_rebuild(rebuild_report, unchanged, args)
    note = (
        f"suggesting makers in {label}   (read-only: a temp COPY is written, the source "
        "is opened mode=ro)"
    )
    lines = [
        note,
        f"source {label}",
        (
            f"run    suggest() added {result.get('suggested')} row(s), "
            f"revision {result.get('revision')}   schema {schema}"
        ),
        f"queue  {len(rows)} suggested maker(s) read back from the copy",
    ]
    status = f"source unchanged: {'yes' if unchanged else 'NO'}"
    if args.json:
        print(status, file=sys.stderr)
    else:
        lines.append(status)
    scopes = {"measured": scope_count, "total": scope_count}
    code = emit(args, label, lines, rows, Counter(), scopes)
    if code != 0:
        return code
    return 0 if unchanged else 1


# --- `--root` ---------------------------------------------------------------


def _scope(only: Sequence[str], root: str) -> List[str]:
    """The `--only` prefixes as walk-relative paths, absolute ones made relative."""
    prefixes: List[str] = []
    for item in only:
        relative = os.path.relpath(item, root) if os.path.isabs(item) else item
        relative = relative.strip("/")
        prefixes.append("" if relative == "." else relative)
    return prefixes


def _under(rel: str, prefixes: Sequence[str]) -> bool:
    """Whether a walk-relative path sits in one of the `--only` subtrees."""
    if not prefixes:
        return True
    return any(rel == prefix or rel.startswith(prefix + "/") for prefix in prefixes)


def run_root(args) -> int:
    """The offline half: one walk, one vocabulary, one queue. Nothing is written."""
    if not args.root:
        print("give --root PATH, or set CURIARIUM_STORAGE", file=sys.stderr)
        return 2
    root = args.root
    if not os.path.isdir(root):
        print(f"root does not exist: {root}", file=sys.stderr)
        return 2
    missing = [
        item for item in args.only
        if not os.path.isdir(item if os.path.isabs(item) else os.path.join(root, item))
    ]
    if missing:
        # A path that does not exist must fail loudly: silently walking nothing
        # produced a confident report about a tree that was not where the caller said.
        for item in missing:
            print(f"no such folder: {item}", file=sys.stderr)
        return 2
    prefixes = _scope(args.only, root)

    levels = [
        level for level in proposal_engine.scan_levels(root)
        if _under("" if level["path"] in ROOT_PLACES else level["path"], prefixes)
    ]

    area = (
        args.import_area
        if args.import_area is not None
        else curator_areas.DEFAULT_IMPORT_AREA
    )
    tunables = dataclasses.replace(proposal_engine.DEFAULT_TUNABLES, import_area=area)

    projects: Optional[frozenset] = None
    if not args.no_projects:
        report = proposal_engine.placement_rows(root, tunables=tunables)
        projects = frozenset(
            row["current"] for row in report["rows"] if _under(row["current"], prefixes)
        )

    # Live Facts, one bag per project folder: the document evidence the engine gains
    # a keyword for. `--facts-limit` is the ONLY bound here, because a live mount
    # holds thousands of projects and reading a PDF per folder is minutes, not
    # seconds - but a bound on MEASUREMENT decides which names exist, so it is
    # spelled as one and says so on stderr. `--top` is a display bound and never
    # reaches this loop: a name must not vanish because someone asked for one screen.
    # The measurable scopes are the DIRECTORY rows: a project row that is a FILE - a
    # top-level archive, which `placement_rows()` reports as a scope - is never
    # measured by this walk, so counting it as a scope the limit hid would make the
    # warning lie about what it cost.
    dir_scopes = [
        rel for rel in sorted(projects) if os.path.isdir(os.path.join(root, rel))
    ] if projects else []
    facts = [
        proposal_engine.measure(os.path.join(root, rel), rel)
        for rel in dir_scopes[:args.facts_limit or None]
    ]
    limited = len(facts) < len(dir_scopes)
    if limited:
        print(
            f"--facts-limit {args.facts_limit}: {len(facts)} of {len(dir_scopes)} "
            "project scopes measured; document evidence beyond these is not seen",
            file=sys.stderr,
        )

    scope_count = len(projects) if projects is not None else 0

    # The two inputs the queue and this harness must agree about, read the same way
    # the product reads them: `projects` is what the engine's own placement decided a
    # project IS (the coupling the rework introduces, which is why the harness
    # exercises it), and `statements` is what the live fact bags say a document named.
    # `--no-projects` passes None, which turns SCOPE admission off and leaves the
    # token gates running - the two switches are separate on purpose.
    statements = proposal_engine.document_statements(facts)
    # The CONTAINER map, computed exactly the way the queue computes it: the visible
    # model paths of the tree (`scan_model_paths()`, no suffix filter, hidden and
    # `APP_OWNED` segments skipped) and then `container_counts()`'s drop arithmetic
    # (immediate child folders holding a registered model, or direct registered managed
    # archives sitting in the folder - no twin dedupe, `Mf-o55s`).
    # `vocabulary_service._derive()` feeds those same two functions the
    # model paths it read out of the cache, so `--root` and `--db` admit the same
    # folders at the `container` tier - a second count here is how the harness starts
    # disagreeing with the product it exists to check.
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(root)
    )
    # `scope=""`: this walk IS the library root, so its level paths are already full
    # library-relative paths (`--only` FILTERS levels, it does not re-root them), which
    # is also what the queue's whole-library run passes. The engine's queue-only place
    # refusal (`MAKER_APP_OWNED`/`MAKER_LEGACY_APP_BUCKETS`) therefore reads the full
    # path.
    scope = ""
    vocabulary = proposal_engine.maker_vocabulary(
        levels, projects=projects, statements=statements,
        containers=containers, scope=scope, tunables=tunables,
    )
    all_rows = suggestion_rows(vocabulary)

    label = f"suggest_vocabulary --root {root}"
    lines = [
        f"suggesting makers in {root}   (read-only: nothing is written, no folder is renamed)",
        f"source {label}",
        f"walk   {len(levels)} levels"
        + (f"   scope {', '.join(prefixes)} (witness counts are this subtree's only)"
           if prefixes else ""),
        f"scopes {scope_count} project folders"
        + (" (--no-projects: the engine sees a bare walk)" if projects is None else ""),
        f"facts  {len(facts)} project fact bags measured, {len(statements)} maker "
        f"statement(s) in them"
        + (f"   (--facts-limit {args.facts_limit} of {len(dir_scopes)} scopes)"
           if limited else ""),
        f"containers {len(containers)} folder(s) scored by drop count - folders or archives",
    ]
    if args.explain:
        print(explain_report(
            args.explain, levels, vocabulary, projects, statements,
            containers=containers, scope=scope, tunables=tunables,
        ))
        return 0
    # The measurement extent the artefact declares: the directory scopes the limit
    # left measured out of the ones the walk could have measured. `--no-projects`
    # measured none because it asked for none, so it is 0 of 0 and not truncated.
    scopes = {"measured": len(facts), "total": len(dir_scopes)}
    return emit(args, label, lines, all_rows, gate_tally(levels), scopes)


# --- the one door both modes print through ----------------------------------


def emit(args, source: str, lines: Sequence[str], all_rows: Sequence[dict],
         tally: Counter, scopes: Optional[dict] = None) -> int:
    """Print (or JSON-dump) one run, then its summary and optional diff.

    One door, because the two modes must be comparable: `--db` passes the rows the
    product stored and an empty tally (it walks no tree), `--root` passes the engine's
    own list and the gate census. A `--json` run IS the artefact - one object, the
    diff as an additive key - while the text run is the header, the rows, the summary.

    `scopes` is the measurement extent both modes declare (`{"measured", "total"}`), and
    it is also what `--diff` reads back off the previous artefact: a diff in which
    either side was bounded warns on STDERR - in both output forms, never on stdout - so
    a sample compared with a full run stays visible and the artefact stays clean.

    `--top` is applied HERE and nowhere else: `shown` is a slice of `all_rows`, so the
    artefact and the diff read the whole list while a screen holds a window of it. A
    display flag must not change which suggestions EXIST, or `--root --json --top 1`
    would disagree with `--db --json --top 1` about a library neither of them changed.
    """
    previous = None
    if args.diff:
        try:
            with open(args.diff, encoding="utf-8") as handle:
                previous = json.load(handle)
        except (OSError, ValueError) as error:
            print(f"cannot read {args.diff}: {error}", file=sys.stderr)
            return 2
    shown = list(all_rows)[:args.top or None]
    diff = diff_payload(previous, source, all_rows) if args.diff else None
    if diff is not None:
        for warning in truncation_warnings(previous, scopes):
            print(warning, file=sys.stderr)

    if args.json:
        document = payload(source, all_rows, scopes)
        if diff is not None:
            document["diff"] = diff
        json.dump(document, sys.stdout, indent=1)
        sys.stdout.write("\n")
        return 0

    print(render_header(lines, shown, len(all_rows)))
    print()
    if not shown:
        print("(no suggestion: the tree demonstrates no name this build may propose)")
    for row in shown:
        print(render_suggestion(row))
        print()
    print(render_summary(shown, len(all_rows), tally, gate_available()))
    if diff is not None:
        print()
        print(render_diff(diff, args.top))
    return 0


def main(argv: Sequence[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--root", default=os.environ.get("CURIARIUM_STORAGE"),
                        help="storage root to walk (offline mode)")
    parser.add_argument("--only", action="append", default=[],
                        help="relative (or absolute) folder; repeatable")
    # `--top` is a DISPLAY bound: it changes what is printed as text, never which
    # suggestions exist, in either mode. `--facts-limit` is the only measurement
    # bound, which is why it is a separate flag with its own stderr warning.
    parser.add_argument("--top", type=int, default=0,
                        help="limit how many suggestions and diff lines the TEXT output "
                             "prints; --json is never truncated. Every project scope is still "
                             "measured, so the names and their evidence do not change")
    parser.add_argument("--facts-limit", type=int, default=0, metavar="N",
                        help="cap how many project scopes are MEASURED (0 = every scope). The "
                             "placement walk has already read every scope's documents, so this "
                             "skips the second FACT measurement and halves the document work "
                             "at best; document evidence beyond the limit is then not seen "
                             "and it warns on stderr. --top never does this")
    parser.add_argument("--json", action="store_true",
                        help="machine-readable, for diffing. The document carries `scopes` "
                             "{measured,total} and `truncated`, so a --facts-limit artefact "
                             "declares itself a sample rather than passing for a full one")
    parser.add_argument("--diff", metavar="PATH",
                        help="compare with a previous --json artefact: names that appeared and "
                             "disappeared. Reads that file, never writes one, and warns on "
                             "stderr when either side measured only part of the tree")
    parser.add_argument("--explain", metavar="NAME",
                        help="dump every stage for one name (offline only): the entries, their "
                             "runs, why each was refused, the admission tier (documented, "
                             "container, sibling, tree, name) and its rank. A name absent "
                             "because it is a drop of a known maker is answered as that (the "
                             "drop-of line), not as never admitted. Exits 0 either way. A "
                             "container of drops with no surviving run is admitted under its "
                             "own name by the container name gates and the explanation prints "
                             "that line.")
    parser.add_argument("--no-projects", action="store_true",
                        help="skip the placement report, so the engine sees a bare walk with "
                             "no project scopes")
    parser.add_argument("--db", action="store_true",
                        help="live read-only: run the queue's own suggest() against a TEMP COPY "
                             "of a database and prove the source did not change")
    parser.add_argument("--source", metavar="PATH",
                        help="the database --db copies (default: $DB_URL's sqlite path, else "
                             "curiarium/api/app.db)")
    parser.add_argument("--rebuild", action="store_true",
                        help="with --db: run the product's whole-library vocabulary rebuild "
                             "on the TEMP COPY, report counts/by_tier/20 gone + 20 surviving "
                             "rows, and prove the undo restores the queue byte-for-byte. "
                             "--json also carries `names`, every surviving name in rank order")
    parser.add_argument("--import-area", metavar="NAME", default=None,
                        help="the configured import area folder name (one folder at the "
                             "library root; empty disables the concept; default: 'import' "
                             "in --root mode, else the stored setting in the --db copy)")
    args = parser.parse_args(list(argv))

    if args.import_area is not None:
        try:
            curator_areas.validate_import_area(
                args.import_area,
                proposal_engine.MAKER_APP_OWNED | proposal_engine.MAKER_LEGACY_APP_BUCKETS,
            )
        except ValueError as error:
            parser.error(str(error))
    if args.source and not args.db:
        parser.error("--source only means something with --db (offline mode reads --root)")
    if args.rebuild and not args.db:
        parser.error("--rebuild runs the product's rebuild against --db's temp copy: use it with "
                     "--db")
    if args.explain and args.db:
        parser.error("--explain walks a tree, so it is offline only: use it with --root, not "
                     "with --db")
    # A negative cap is a mistake, not a mode: `--top -1` silently hides the last row
    # and `--facts-limit -1` measures nothing, which turns every document-derived name
    # off. Both flags' contracts are written here, so the hole closes here.
    if args.top < 0:
        parser.error("--top must be 0 (no cap) or more")
    if args.facts_limit < 0:
        parser.error("--facts-limit must be 0 (every scope) or more")
    if args.db:
        return run_db(args)
    return run_root(args)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
