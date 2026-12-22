#!/usr/bin/env python3
"""Propose what each folder in a library SHOULD become. Writes nothing, ever.

An offline tight-loop tool. It walks a real storage tree and prints, per folder,
the competing interpretations the app could offer ("one project", "one project
per part folder", "add these parts to an existing project"), each with the counts
it would produce and the arrangement it would need. The point is to argue about
the *proposals* against real data without rebuilding the app for every idea.

This module contains no write path at all - no rename, no link, no unlink, no
mkdir, no write-file. It opens directories for reading and files only to parse a
README. That is why it is safe to point at a live CephFS mount.

    python3 curiarium/scripts/propose_import.py --root /path/to/library --top 20
    python3 curiarium/scripts/propose_import.py --only Vault --only import/Stagetop
    python3 curiarium/scripts/propose_import.py --json > /tmp/proposals.json
    python3 curiarium/scripts/propose_import.py --root /path/to/library --placement --split import

`--placement` is a read-only dry run that prints where each project's folder would
live (maker folder, site folder, or the top level) and writes nothing - the engine
has no write path. The report is a local artefact under `.plans/measurements/`
(gitignored), so a row-level placement report is never committed.

`--diff PATH` LOADS a previous placement JSON artefact and prints the row-level diff
between it and this run; it is invalid without `--placement` and reads the file, it
never writes one. Every rule, every threshold and every destination lives in the
engine: this module is argv and rendering, and `render_placement_diff()` renders the
engine's diff rather than re-deriving one, so it invents no rule either.

Since Mf-1agz the app does NOT keep a second opinion: `GET /bundles/detect` asks
this same engine about every row and serves its ranking as `matches`, so what this
harness prints is what the operator is offered (the report bounds the git probe at
5 s per row; the CLI uses the engine's own default). The arranging half (rename,
move, hard-link) is still a separate, approval-gated step, and what it enacts is
`proposal_engine.arrange_moves`.

WHAT THIS FILE IS, since Mf-yitm: measurements and interpretations live in
`curiarium/api/proposal_engine.py`, an app-free module (no FastAPI, no database),
so the API can call the same rules a route needs without a subprocess or a second
copy. The engine is app-free, not stdlib-only: it uses `pypdf` for PDF text and
document info, so run this harness under the repo virtualenv
(`.venv/bin/python`, which installs `curiarium/api/requirements*.lock`). What is
left here is argv, the sys.path bootstrap that lets that interpreter find the
engine, and the rendering - which is why nothing below defines a rule, and why a
`def propose` in this file would be a fork of the engine rather than a fix to it.
"""

import argparse
import dataclasses
import json
import os
import sys
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

ENGINE_DIR = Path(__file__).resolve().parents[1] / "api"
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

import curator_areas  # noqa: E402  (after the sys.path bootstrap, by construction)
import proposal_engine  # noqa: E402  (after the sys.path bootstrap, by construction)


def render_archive(rel: str, facts: proposal_engine.ArchiveFacts,
                   options: List[proposal_engine.Option],
                   reasons: List[str], arrange: List[str]) -> str:
    out = [f"{rel:<58} {(options[0].label.upper() if options else 'NOTHING')}"]
    out.append(
        f"  members   {facts.models} models · {facts.images} images · {facts.docs} docs · "
        f"{facts.others} other · {len(facts.entries)} entries"
    )
    for reason in reasons[:4]:
        out.append(f"  why       {reason}")
    out.append("  options   (ranked)")
    for option in options[:3]:
        out.append(f"    {option.score:>3}  {option.label}  [{option.confidence}]")
        out.append(f"         {option.detail}")
    out.append("  arrange   " + arrange[0])
    for extra in arrange[1:]:
        out.append("            " + extra)
    return "\n".join(out)


def expand_candidates(root: str, only: Sequence[str], max_children: int = 12,
                      depth_left: int = 3) -> List[Tuple[str, str]]:
    """Candidate folders: the content top level, not a container of products."""
    out: List[Tuple[str, str]] = []
    if only:
        targets = []
        for item in only:
            path = item if os.path.isabs(item) else os.path.join(root, item)
            targets.append((path, item.strip("/")))
    else:
        targets = []
        for name in sorted(os.listdir(root), key=str.casefold):
            path = os.path.join(root, name)
            if name.startswith(".") or name in proposal_engine.APP_OWNED or not os.path.isdir(path):
                continue
            targets.append((path, name))

    def consider(path: str, rel: str, depth_left: int) -> None:
        facts = proposal_engine.measure(path, rel)
        with_models = [n for n, c in facts.top_children_with_models()]
        if facts.models == 0 and facts.archives == 0:
            out.append((path, rel))
            return
        if len(with_models) > max_children and depth_left > 0:
            for name in sorted(with_models, key=str.casefold):
                consider(os.path.join(path, name), f"{rel}/{name}", depth_left - 1)
            return
        out.append((path, rel))

    for path, rel in targets:
        consider(path, rel, depth_left)
    return out


def render(rel: str, options: List[proposal_engine.Option], reasons: List[str],
           facts: proposal_engine.Facts, chosen: str, arrange: List[str],
           repo: Optional[dict] = None, peel: Optional[List[dict]] = None) -> str:
    width = 58
    head = rel if len(rel) <= width else "..." + rel[-(width - 3):]
    out = [f"{head:<{width}} {options[0].label.upper() if options else 'NOTHING'}"]
    out.append(
        "  members   "
        f"{facts.models} models · {facts.images} images · {facts.docs} docs · "
        f"{facts.others} other · {facts.archives} archives"
    )
    tops = facts.top_children_with_models()
    if tops:
        out.append(
            f"  parts     {len(tops)} top folders · {len(facts.model_dirs)} model-bearing dirs · "
            f"depth {facts.depth}"
        )
        for name, count in tops[:8]:
            out.append(f"              {name[:44]:<44} {count:>4} models")
        if len(tops) > 8:
            out.append(f"              ... {len(tops) - 8} more")
    for reason in reasons[:5]:
        out.append(f"  why       {reason}")
    out.append("  options   (ranked)")
    for option in options[:4]:
        out.append(f"    {option.score:>3}  {option.label}  [{option.confidence}]")
        out.append(f"         {option.detail}")
        if option is not options[0]:
            out.append(f"         -> {option.consequence}")
    if repo is not None:
        if repo.get("git_error"):
            # The probe could not read the boundary. Printing "0 tracked · 0 untracked"
            # here would be the lie that nothing is tracked, so name the cause instead.
            out.append(
                f"  git       checkout detected, git could not read it ({repo['git_error']}) "
                f"· boundary unknown, so no tracked/untracked counts are claimed"
            )
        else:
            out.append(
                f"  git       {(repo.get('branch') or ('detached at ' + (repo.get('sha') or '?')))} "
                f"@ {(repo['head'].split() or ['?'])[0]} · "
                f"{len(repo['tracked'])} tracked · {len(repo['untracked'])} untracked"
                + (" · truncated" if repo.get('truncated') else "")
            )
            for item in (peel or []):
                mark = "twin  " if item["twin"] else "      "
                vid = f" id={item['vendor_id']}" if item["vendor_id"] else ""
                out.append(
                    f"            {mark}{item['name'][:40]:<40} {item['kind']:<11}"
                    f"{vid} -> {item['labels'][0]}"
                )
    out.append("  arrange   " + arrange[0])
    for extra in arrange[1:]:
        out.append("            " + extra)
    return "\n".join(out)


def render_validation(report: dict) -> str:
    """The `--validate` text, the same characters the tool printed before Mf-yitm.

    The scoring is `proposal_engine.validate`'s: this only decides how it reads. A
    MISSING label keeps its old shape - the bare `MISSING` row, with no `OK `/`BAD `
    marker - because the marker means "a shape was measured", and nothing was.
    """
    out: List[str] = []
    agree, disagree = report["agree"], report["disagree"]
    archives, missing = report["archives"], report["missing"]
    total = len(agree) + len(disagree)
    out.append(
        f"labelled projects: {report['labelled']}   folder-keyed on disk: {total}   "
        f"archive-keyed: {len(archives)}   missing folders: {len(missing)}"
    )
    if total:
        out.append(f"agree  (one project): {len(agree)} ({len(agree) / total:.1%})")
    out.append(f"disagree (would split): {len(disagree)}")
    if disagree:
        out.append("")
        out.append("the rules would fragment these confirmed projects:")
        for item in disagree:
            out.append(f"  {item['key']:<52} -> {item['label']} ({item['score']})")
            if item["runner_up"]:
                out.append(f"       runner-up: {item['runner_up'][0]} ({item['runner_up'][1]})")
            for reason in item["reasons"][:3]:
                out.append(f"       why: {reason}")
    if archives:
        present = sum(1 for item in archives if item["exists"])
        out.append("")
        out.append(
            f"archive-keyed projects (the tool has NO archive mode): {len(archives)}, "
            f"{present} of their zips still on disk"
        )
        for item in archives[:4]:
            out.append(f"  {item['key'][:70]}  {'present' if item['exists'] else 'GONE'}")
    if missing:
        out.append("")
        out.append("labelled but not on disk (renamed/moved since?):")
        for item in missing[:10]:
            out.append(f"  {item['key']}")
        if len(missing) > 10:
            out.append(f"  ... {len(missing) - 10} more")
    if report["archive_scored"]:
        scored = report["archive_scored"]
        agree_archive = [item for item in scored if item["chosen"] == "archive-project"]
        out.append("")
        out.append(
            f"archive-keyed vs the rules: {len(agree_archive)} of {len(scored)} "
            f"recommend 'one project from this archive'"
        )
        for item in scored:
            if item["chosen"] != "archive-project":
                out.append(
                    f"  {item['key'][:60]:<60} -> {item['chosen']} "
                    f"({item['models']} models, {item['entries']} entries)"
                )
    # Confirmed SPLIT labels: the rule this library has no other evidence for.
    if report["labels"]:
        out.append("")
        out.append("confirmed split labels:")
        for row in report["labels"]:
            if row["shape"] is None:
                out.append(f"  {row['key']:<44} {row['detail']}")
            else:
                out.append(f"  {'OK ' if row['ok'] else 'BAD'} {row['key']:<44} {row['detail']}")
    return "\n".join(out) + "\n"


def folder_facts_json(facts: proposal_engine.Facts) -> dict:
    """The WHOLE fact sheet, with every section marked fact or suggestion.

    Rendering only: the values are the engine's. `kind: fact` means a measured count,
    structure or result; `kind: suggestion` means a value the operator may confirm,
    and every such entry carries its own `where` and `confidence`.
    """
    return {
        "kind": "folder",
        "rel": facts.rel,
        "counts": {
            "kind": "fact", "models": facts.models, "images": facts.images,
            "docs": facts.docs, "others": facts.others, "archives": facts.archives,
            "bytes": facts.bytes,
        },
        "structure": {
            "kind": "fact",
            "model_dirs": len(facts.model_dirs),
            "depth": facts.depth,
            "dominance": round(facts.dominance(), 3),
            "top_children": facts.top_children_with_models(),
            "root_meta": facts.root_meta,
            "children_with_product_document": facts.children_with_own_meta(),
            "truncated": facts.truncated,
        },
        "groups": {"kind": "fact", "tree": facts.groups},
        "twin": {"kind": "fact", **facts.twin, "archives": facts.twin_archives()},
        "cover": {"kind": "fact", **facts.cover},
        "documents": {"kind": "fact", "items": facts.documents},
        "metadata": {"kind": "suggestion", "fields": facts.metadata},
        "provenance": {
            "kind": "suggestion",
            "candidates": facts.provenance["candidates"],
            "unresolved": facts.provenance["unresolved"],
            "confidence": facts.provenance["confidence"],
        },
    }


def archive_facts_json(facts: proposal_engine.ArchiveFacts, rel: str) -> dict:
    """An archive's fact sheet: it has counts and a payload, not a metadata tree."""
    return {
        "kind": "archive",
        "rel": rel,
        "entries": {"kind": "fact", "count": len(facts.entries)},
        "counts": {
            "kind": "fact", "models": facts.models, "images": facts.images,
            "docs": facts.docs, "others": facts.others,
        },
        "common_root": {"kind": "fact", "value": facts.common_root()},
        "nested": {"kind": "fact", "items": facts.nested},
        "groups": {"kind": "fact", "tree": []},
        "twin": {"kind": "fact", "verified": False, "pairs": [], "unverified": []},
        "cover": {"kind": "fact", "reason": "none", "chosen": None, "candidates": []},
        "documents": {"kind": "fact", "items": []},
        "metadata": {"kind": "suggestion", "fields": {}},
        "provenance": {
            "kind": "suggestion", "candidates": [], "unresolved": [],
            "confidence": "suggested",
        },
    }


def _bracket(items: Sequence[str]) -> str:
    """A census format list as `[.zip]` / `[.7z format-unread]` / `[]`."""
    return "[" + ", ".join(items) + "]"


def _unread_items(census: Optional[dict]) -> List[str]:
    """A census's unread formats as `[".7z format-unread"]`-shaped items."""
    if not census:
        return []
    return [f"{item['format']} {item['reason']}" for item in census["unread"]]


def _unread_note(census: Optional[dict]) -> str:
    """What a census could NOT read, as one clause; empty when it read everything."""
    return ", ".join(_unread_items(census))


def render_placement(report: dict) -> str:
    """The `--placement` text: one line per row, then the containers and the summary.

    Rendering only - every number and every destination is `placement_rows`'s. A row
    that does not move prints `0 moves -> same path`, so the report's claim and the
    disk's state are one sentence; marking an undecided row with its class is what
    keeps "stays put" from reading as "decided".

    The rule column is 16 wide because the longest id the ordered cascade emits is
    `ambiguous-vendor`; the maker, the system and the document count sit beside it so
    a row's evidence and its destination are read in one line. The header names BOTH
    engine versions, because a placement report is only comparable to another one
    taken by the same Curator and the same reader.
    """
    versions = report["versions"]
    placement_set = report["placement_rule_set"]
    detect_set = report["rule_set"]
    detect_line = (
        f"detect rule set {detect_set['version']} {detect_set['stamp']} "
        f"(unchanged: placement does not consult it)"
    )
    out: List[str] = [
        f"placement dry run: {report['root']}   (read-only: nothing moves, nothing is written)",
        f"placement rule set {placement_set['version']} {placement_set['stamp']}",
        f"computed by Curator {versions['curator']} / reader {versions['doc_reader']}",
        detect_line,
        "",
    ]
    for row in report["rows"]:
        current = row["current"]
        head = current if len(current) <= 62 else "..." + current[-(62 - 3):]
        destination = "same path" if row["moves"] == 0 else row["proposed"]
        line = (
            f"{head:<62} {row['rule']:<16} {row['maker'] or '-':<22} "
            f"{row['system'] or '-':<13} docs {len(row['documents']):>2}  "
            f"{row['moves']} moves -> {destination}"
        )
        if row["kind"] == "undecided":
            line += f"  [undecided: {row['undecided']}]"
        out.append(line)
    out.append("")
    out.append("containers")
    for container in report["containers"]:
        note = ""
        census = container.get("content")
        unread = _unread_note(census)
        if container["models"] == 0 and unread:
            # A zero beside an unread container is a MEASUREMENT GAP, never emptiness.
            note = f"  (0 models is unread: {unread}; not measured emptiness)"
        out.append(
            f"  {container['path']:<40} {container['role']:<17} "
            f"{container['vendor'] or '-':<20} rows {container['rows']:>4}  "
            f"{container['moves']:>3} moves  {container['bytes']} bytes  "
            f"{container['models']} models{note}"
        )
        if census is None:
            out.append(
                f"  {'':<40} content   (no archive at this level: nothing to census)"
            )
            continue
        members = census["members"]
        out.append(
            f"  {'':<40} content   models {members['models']} · docs {members['docs']} · "
            f"images {members['images']} · others {members['others']}   "
            f"read {_bracket(census['read'])}   unread {_bracket(_unread_items(census))}"
        )
    if not report["containers"]:
        out.append("  (none)")
    out.append("")
    out.append("summary")
    totals = report["totals"]
    out.append(
        f"  rows {totals['rows']}  moves {totals['moves']}  zero_moves {totals['zero_moves']}  "
        f"archive_only {totals['archive_only']}  harvested {totals['harvested']}  "
        f"cache_hits {totals['cache_hits']}"
    )
    out.append(
        f"  bytes {totals['bytes']}  models {totals['models']}  archives {totals['archives']}"
    )
    reads = report["archive_reads"]
    skipped = ", ".join(f"{fmt} {count}" for fmt, count in sorted(reads["skipped"].items()))
    out.append(
        f"  archive_reads cached {reads['cached']}  read {reads['read']}  "
        f"skipped {_bracket([skipped] if skipped else [])}"
    )
    out.append(f"  versions curator {versions['curator']}  doc_reader {versions['doc_reader']}")
    for rule, count in sorted(report["by_rule"].items()):
        out.append(f"  rule {rule:<16} {count}")
    for kind, count in sorted(report["by_kind"].items()):
        out.append(f"  kind {kind:<16} {count}")
    makers = report["makers"]
    names = ", ".join(
        makers[key]["canonical"] for key in sorted(makers, key=lambda item: makers[item]["canonical"])
    )
    out.append(f"  makers {len(makers)}: {names}")
    out.append(f"  candidates {len(report['candidates'])}")
    if report["unlisted_makers"]:
        out.append(
            "  unlisted_makers "
            + ", ".join(item["name"] for item in report["unlisted_makers"])
        )
    else:
        out.append("  unlisted_makers (none)")
    out.append("  system_unresolved")
    for path in report["system_unresolved"]:
        out.append(f"    {path}")
    if not report["system_unresolved"]:
        out.append("    (none)")
    out.append("  undecided")
    for item in report["undecided"]:
        out.append(f"    {item['class']:<17} {item['count']}")
        for member in item["members"][:8]:
            out.append(f"      {member}")
    return "\n".join(out) + "\n\n"


def _recorded(value) -> str:
    """A header field, or the honest note that this run did not record it."""
    return "(not recorded by that run)" if value is None else str(value)


def render_placement_diff(diff: dict) -> str:
    """The `--diff` text: a header that makes two runs comparable, then five sections.

    Rendering only - every bucket is `placement_diff()`'s. The header repeats each
    run's `snapshot`, `row_source`, `versions` and BOTH stamps and states the live-
    mount caveat, because two runs over a live mount are two observations and a
    difference can be the library moving rather than a rule moving. It then prints
    the OLD -> NEW rule-id map from the engine's `LEGACY_PLACEMENT_RULES`, so a rule
    change in the body means a DIFFERENT DECISION and not a renamed id.
    """
    header = diff["header"]
    out: List[str] = [
        "placement diff",
        f"  {header['snapshot_note']}",
    ]
    for label, run in (("before", header["before"]), ("after", header["after"])):
        snapshot = run.get("snapshot") or {}
        source = run.get("row_source") or {}
        placement_set = run.get("placement_rule_set") or {}
        detect_set = run.get("rule_set") or {}
        versions = run.get("versions") or {}
        # An artefact taken before this ticket records no `snapshot` and no
        # `versions` at all, so the honest header says so instead of printing
        # `None`: a field that run did not record cannot be compared with one
        # this run did, and a bare `None` would read as "known to be empty".
        out.append(
            f"  {label:<6} taken_at {_recorded(snapshot.get('taken_at'))}  "
            f"root {_recorded(snapshot.get('root'))}"
        )
        out.append(
            f"         directories_scanned {_recorded(source.get('directories_scanned'))}  "
            f"entries_seen {_recorded(source.get('entries_seen'))}"
        )
        out.append(
            f"         versions curator {_recorded(versions.get('curator'))} / "
            f"reader {_recorded(versions.get('doc_reader'))}"
        )
        out.append(
            f"         placement rule set {_recorded(placement_set.get('version'))} "
            f"{_recorded(placement_set.get('stamp'))}"
        )
        out.append(
            f"         detect rule set {detect_set.get('version')} {detect_set.get('stamp')}"
        )
    out.append("  old -> new rule id map (a rule change in the body is a DIFFERENT")
    out.append("  DECISION, not a renamed id):")
    for (old, kind), new in sorted(proposal_engine.LEGACY_PLACEMENT_RULES.items()):
        out.append(f"    {old:<16} ({kind:<9}) -> {new}")
    out.append("")
    out.append("added rows")
    for current in diff["added"]:
        out.append(f"  {current}")
    if not diff["added"]:
        out.append("  (none)")
    out.append("")
    out.append("removed rows")
    for current in diff["removed"]:
        out.append(f"  {current}")
    if not diff["removed"]:
        out.append("  (none)")
    sections = (
        ("destination changed", "destination"),
        ("rule changed", "rule"),
        ("evidence changed", "evidence"),
    )
    for title, key in sections:
        out.append("")
        out.append(title)
        printed = False
        for change in diff["changed"]:
            detail = change.get(key)
            if detail is None:
                continue
            printed = True
            if key == "evidence":
                out.append(f"  {change['current']}")
                for item in detail["gained"]:
                    out.append(f"    + {item}")
                for item in detail["lost"]:
                    out.append(f"    - {item}")
                continue
            out.append(f"  {change['current']}  {detail['from']} -> {detail['to']}")
        if not printed:
            out.append("  (none)")
    return "\n".join(out) + "\n"


def load_vocabulary_file(path: Optional[str]) -> "proposal_engine.LibraryVocabulary":
    """This library's confirmed vocabulary, from a JSON file the operator owns.

    The engine ships no maker or system names (`Mf-im8f`): which names a library has
    is its operator's data. A CLI run reads them from here, so the same wheel answers
    correctly for two libraries with two vocabularies, and a run WITHOUT the file is
    the honest fresh-install answer - nothing is declared.
    """
    if not path:
        return proposal_engine.EMPTY_VOCABULARY
    with open(path, encoding="utf-8") as handle:
        payload = json.load(handle)
    if not isinstance(payload, dict):
        raise SystemExit(f"{path}: expected a JSON object")
    makers = {
        proposal_engine.fold_name(str(name)): str(name)
        for name in payload.get("makers") or [] if str(name).strip()
    }
    systems = {
        proposal_engine.fold_name(str(name)): str(name)
        for name in payload.get("systems") or [] if str(name).strip()
    }
    aliases = {
        proposal_engine.fold_name(str(alias)): proposal_engine.fold_name(str(target))
        for alias, target in (payload.get("aliases") or {}).items()
    }
    system_makers = {
        proposal_engine.fold_name(str(system)): proposal_engine.fold_name(str(maker))
        for system, maker in (payload.get("system_makers") or {}).items()
    }
    return proposal_engine.LibraryVocabulary(
        makers=makers,
        aliases=aliases,
        rejected=frozenset(
            proposal_engine.fold_name(str(name)) for name in payload.get("rejected") or []
        ),
        systems=systems,
        system_makers=system_makers,
    )


def main(argv: Sequence[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--root", default=os.environ.get("CURIARIUM_STORAGE"))
    parser.add_argument("--only", action="append", default=[],
                        help="relative (or absolute) folder; repeatable")
    parser.add_argument("--top", type=int, default=0, help="limit how many folders print")
    parser.add_argument("--json", action="store_true", help="machine-readable, for diffing")
    parser.add_argument("--facts", metavar="KEY",
                        help="dump every fact the engine measured for one path, as JSON")
    parser.add_argument("--explain", metavar="KEY",
                        help="print the facts, every option with its score, and the reasons")
    parser.add_argument(
        "--projects",
        help="JSON list of {key, project} - the operator's own labelled projects, used as "
             "ground truth and as 'this path is already a project'",
    )
    parser.add_argument(
        "--archives", action="store_true",
        help="also propose on every .zip under the root (read-only: nothing is extracted)",
    )
    parser.add_argument(
        "--labels",
        help="JSON list of confirmed split labels: {key, expect: split|one, count}",
    )
    parser.add_argument(
        "--validate", action="store_true",
        help="score the rules against --projects: every labelled key must be recommended as "
             "one project, never split",
    )
    parser.add_argument("--max-children", type=int, default=12,
                        help="a folder with more model-bearing children is a container")
    parser.add_argument(
        "--placement", action="store_true",
        help="read-only placement dry run: where each project's folder should live. Writes nothing",
    )
    parser.add_argument(
        "--diff", metavar="PATH",
        help="compare this placement run with a previous placement JSON artefact: row-level "
             "added/removed/destination/rule/evidence. Requires --placement; reads, never writes",
    )
    parser.add_argument(
        "--split", action="append", default=None, metavar="CONTAINER",
        help="a container whose children are projects (default: the configured import area)",
    )
    parser.add_argument(
        "--import-area", metavar="NAME", default=None,
        help="the configured import area folder name (one folder at the library root; "
             "empty disables the concept; default: 'import')",
    )
    parser.add_argument(
        "--vocabulary", metavar="PATH",
        help="JSON file of THIS library's confirmed vocabulary: "
             '{"makers": ["Name"], "systems": ["Name"], "aliases": {"spelling": "Name"}, '
             '"system_makers": {"System": "Name"}}. The engine ships NO names of its own, '
             "so without this file nothing is a declared maker or system",
    )
    args = parser.parse_args(list(argv))

    if args.import_area is not None:
        try:
            curator_areas.validate_import_area(
                args.import_area,
                proposal_engine.MAKER_APP_OWNED | proposal_engine.MAKER_LEGACY_APP_BUCKETS,
            )
        except ValueError as error:
            parser.error(str(error))

    if args.diff and not args.placement:
        # A diff is BETWEEN placement runs: without --placement there is no run to compare.
        parser.error("--diff requires --placement (it compares a previous placement artefact "
                     "with this run)")

    if not args.root:
        print("give --root PATH, or set CURIARIUM_STORAGE", file=sys.stderr)
        return 2
    if not os.path.isdir(args.root):
        print(f"root does not exist: {args.root}", file=sys.stderr)
        return 2

    library = load_vocabulary_file(args.vocabulary)

    if args.placement:
        # Its own report, before every other mode: placement answers a question the
        # validate/facts/only branches do not, and it consults no labelled keys.
        area = (
            args.import_area
            if args.import_area is not None
            else curator_areas.DEFAULT_IMPORT_AREA
        )
        split = tuple(args.split) if args.split else curator_areas.split_containers(area)
        tunables = dataclasses.replace(proposal_engine.DEFAULT_TUNABLES, import_area=area)
        report = proposal_engine.placement_rows(
            args.root,
            split_containers=split,
            library=library,
            tunables=tunables,
        )
        previous = None
        if args.diff:
            with open(args.diff, encoding="utf-8") as handle:
                previous = json.load(handle)
            diff = proposal_engine.placement_diff(before=previous, after=report)
        if args.json:
            # One JSON object per run: with --diff the object IS the diff.
            json.dump(diff if args.diff else report, sys.stdout, indent=1)
            sys.stdout.write("\n")
        else:
            sys.stdout.write(render_placement(report))
            if args.diff:
                sys.stdout.write(render_placement_diff(diff))
        return 0

    labelled = []
    if args.projects:
        with open(args.projects, encoding="utf-8") as fh:
            labelled = json.load(fh)
    project_keys = [
        item["key"] for item in labelled
        if item.get("key") and not item["key"].startswith("archive:")
    ]

    labels = []
    if args.labels:
        with open(args.labels, encoding="utf-8") as fh:
            labels = json.load(fh)

    if args.validate:
        report = proposal_engine.validate(args.root, labelled, project_keys, labels)
        sys.stdout.write(render_validation(report))
        return 0 if not report["disagree"] and not report["failures"] else 1

    if args.facts or args.explain:
        key = args.facts or args.explain
        path = key if os.path.isabs(key) else os.path.join(args.root, key)
        if not os.path.exists(path):
            print(f"no such folder or archive: {key}", file=sys.stderr)
            return 2
        if os.path.isfile(path) and path.lower().endswith(".zip"):
            afacts = proposal_engine.measure_archive(path, key, library=library)
            options, reasons = proposal_engine.propose_archive(afacts)
            facts_json = archive_facts_json(afacts, key)
        else:
            facts = proposal_engine.measure(path, key)
            options, reasons, _repo = proposal_engine.propose(facts, project_keys)
            facts_json = folder_facts_json(facts)
        if args.facts:
            print(json.dumps(facts_json, indent=1))
            return 0
        print(json.dumps(facts_json, indent=1))
        print("options:")
        for index, option in enumerate(options):
            print(f"  [{option.score:>3}] {option.label}"
                  f"  confidence={option.confidence}"
                  f"  ({'recommended' if index == 0 else 'alternative'})")
            print(f"        shape: {option.shape}")
            print(f"        {option.detail}")
            print(f"        -> {option.consequence}")
        print("reasons:")
        for reason in reasons:
            print("  -", reason)
        return 0

    if args.only:
        # A path that does not exist must fail loudly: silently measuring nothing
        # produced a confident "one project" proposal for a folder that was not
        # where the caller said it was.
        missing_paths = [
            item for item in args.only
            if not os.path.exists(item if os.path.isabs(item) else os.path.join(args.root, item))
        ]
        if missing_paths:
            for item in missing_paths:
                print(f"no such folder or archive: {item}", file=sys.stderr)
            return 2

    candidates = expand_candidates(args.root, args.only, args.max_children)
    if args.top:
        candidates = candidates[: args.top]

    payload = []
    for path, rel in candidates:
        if os.path.isfile(path) and path.lower().endswith(".zip"):
            afacts = proposal_engine.measure_archive(path, rel, library=library)
            aopts, areasons = proposal_engine.propose_archive(afacts)
            achosen = aopts[0].shape if aopts else "leave"
            aarrange = proposal_engine.arrange_archive(afacts, achosen)
            payload.append({
                "rel": rel, "kind": "archive", "recommended": achosen,
                "options": [o.as_dict() for o in aopts], "reasons": areasons,
                "arrange": aarrange,
                "facts": {"models": afacts.models, "images": afacts.images,
                          "docs": afacts.docs, "others": afacts.others,
                          "entries": len(afacts.entries),
                          "common_root": afacts.common_root()},
            })
            if not args.json:
                print(render_archive(rel, afacts, aopts, areasons, aarrange))
                print()
            continue
        facts = proposal_engine.measure(path, rel)
        options, reasons, repo = proposal_engine.propose(facts, project_keys=project_keys)
        chosen = options[0].shape if options else "leave"
        arrange = proposal_engine.arrange_proposal(facts, chosen)
        peel = proposal_engine.peel_proposals(facts, repo) if repo else []
        payload.append({
            "rel": rel,
            "recommended": chosen,
            "options": [o.as_dict() for o in options],
            "reasons": reasons,
            "git": repo,
            "peel": peel,
            "arrange": arrange,
            "facts": {
                "models": facts.models, "images": facts.images, "docs": facts.docs,
                "others": facts.others, "archives": facts.archives,
                "model_dirs": len(facts.model_dirs), "depth": facts.depth,
                "top_folders": facts.top_children_with_models(),
                "twins": facts.twin_archives(),
                "root_meta": facts.root_meta,
                "bytes": facts.bytes,
            },
        })

        if not args.json:
            print(render(rel, options, reasons, facts, chosen, arrange, repo, peel))
            print()

    if args.json:
        json.dump(payload, sys.stdout, indent=1)
        sys.stdout.write("\n")
        return 0

    # A one-screen summary so a loop over 158 folders is still readable.
    by_shape: Dict[str, int] = {}
    for item in payload:
        by_shape[item["recommended"]] = by_shape.get(item["recommended"], 0) + 1
    print("summary")
    for shape, count in sorted(by_shape.items(), key=lambda kv: -kv[1]):
        print(f"  {shape:<22} {count}")
    contested = [i for i in payload if len(i["options"]) > 1
                 and i["options"][0]["score"] - i["options"][1]["score"] < 15]
    if contested:
        print()
        print("close calls (worth an argument):")
        for item in contested:
            top, second = item["options"][0], item["options"][1]
            print(f"  {item['rel']:<44} {top['label']} ({top['score']}) vs "
                  f"{second['label']} ({second['score']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
