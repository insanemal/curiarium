"""The dev-only serializer and its diff, over a real temp corpus (Mf-9ygi).

The artifact is the deliverable: a row-level JSON snapshot of one report with the
rule-set stamp that produced it and a rule for every path that was NOT offered.
These tests build one corpus that exercises every kind of refusal the scan can
make, serialise it, and then prove the three properties the ticket asks for:

* the artifact is deterministic and a superset of the hand-taken baseline;
* every archive is either offered or refused with a named rule;
* a rule change produces a diff that names each changed, added and removed row,
  and the stamp marks the two runs as not comparable - the confusion the 114 ->
  112 delta caused.

Provenance is a FIELD, not a precondition. The API image flattens this module to
``/app/bundle_serialize.py``, where a fixed ``parents[2]`` is an ``IndexError``:
the last three tests below copy the module to a directory with no ``.git`` above
it, on the host and in the image alike, and prove a measurement is still taken -
with a null build sha, never a fabricated one.
"""

import importlib.util
import json
import os
import re
import zipfile
from copy import deepcopy
from pathlib import Path
from typing import Dict, Mapping

import pytest
from sqlalchemy import text
from sqlmodel import Session

import bundle_serialize
import bundle_service
import curator_cache
import curator_pass
import main
import proposal_engine
import routers
import settings_service
import vocabulary_service
from db import engine
from migrations import run_migrations

THING_URL = "https://www.thingiverse.com/thing:2493386"
MOAI_README = "Moai statue -No overhang\nCreated by Thingiverse user moai_maker\nLicensed under CC BY-NC\n"
MOAI_LICENSE = f"Moai statue -No overhang by moai_maker on Thingiverse: {THING_URL}\n"
NO_MARKERS = "just some notes about printing\n"
SERIES_DROP = "import/01_Mireglass - Wizard Tower"
DRAGON = "import/5390184_DRAGON"
PILE = "import/pile"
TRIO = "import/Trio"
DUPLICATE_SUPPRESSED = "import/dupes/B.zip"
COLLECTION = "import/Collection"


def write_file(path: Path, payload: bytes = b"x") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)


def write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def write_zip(path: Path, entries: Mapping[str, bytes]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as archive:
        for name, payload in entries.items():
            archive.writestr(name, payload)


def trio() -> Dict[str, bytes]:
    """The R3 shape: one model, one image, one text."""
    return {"a.stl": b"solid a\n", "b.png": b"png", "c.txt": b"notes\n"}


@pytest.fixture(autouse=True)
def clear_import_area():
    """Keep `curator.import_area` out of every other test's corpus."""

    def _delete() -> None:
        with Session(engine) as session:
            session.execute(
                text("DELETE FROM appconfig WHERE key = :key"),
                {"key": settings_service.CURATOR_IMPORT_AREA_KEY},
            )
            session.commit()
        curator_cache.invalidate_vocab_revision()
        vocabulary_service.invalidate_current()

    run_migrations(engine)
    _delete()
    yield
    _delete()


@pytest.fixture
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """One corpus with a witness for every refusal the scan can produce."""
    root = tmp_path / "storage"
    area = root / "import"
    area.mkdir(parents=True)

    # R5 only: twelve models and two previews, no text at all.
    fates = area / "01_Mireglass - Wizard Tower"
    for index in range(1, 13):
        write_file(fates / f"a{index:02d}.stl", b"solid\n")
    write_file(fates / "p1.jpg", b"j" * 20)
    write_file(fates / "p2.jpg", b"j" * 20)

    # R1: the real Thingiverse document pair.
    moai = area / "Moai"
    write_file(moai / "model.stl", b"solid moai\n")
    write_text(moai / "README.txt", MOAI_README)
    write_text(moai / "LICENSE.txt", MOAI_LICENSE)

    # R3, R4 and R5 in three shapes.
    write_file(area / "Trio" / "a.stl", b"solid\n")
    write_file(area / "Trio" / "b.png", b"png")
    write_text(area / "Trio" / "c.txt", "notes\n")
    write_file(area / "5390184_DRAGON" / "a.stl", b"solid\n")
    write_file(area / "5390184_DRAGON" / "b.png", b"png")
    write_text(area / "5390184_DRAGON" / "c.txt", "notes\n")
    write_file(area / "Clockwork" / "a.stl", b"solid\n")
    write_file(area / "Clockwork" / "b.png", b"png")
    write_zip(area / "Clockwork" / "inner.zip", {"x.stl": b"solid\n"})

    # A twin directory and its archive: the directory is the bundle.
    write_file(area / "Twin" / "a.stl", b"solid\n")
    write_file(area / "Twin" / "b.png", b"png")
    write_text(area / "Twin" / "c.txt", "notes\n")
    write_zip(area / "Twin.zip", trio())

    # Archive-only shapes, one per reason.
    write_zip(area / "model-only.zip", {"a.stl": b"solid\n"})
    # No image on purpose: with a full trio R3 would offer this archive as a
    # generic bundle and the marker-less README would never be the reason. The
    # refusal only exists when NO rule fires.
    write_zip(area / "readme.zip", {"README.txt": NO_MARKERS.encode(), "a.stl": b"solid\n"})
    write_zip(
        area / "All Pokemon.zip",
        {f"root{index}/a.stl": b"solid\n" for index in range(60)}
        | {f"root{index}/b.png": b"png" for index in range(60)},
    )
    write_file(area / "broken.zip", b"not a zip")

    # Byte-identical duplicates: one row, one `duplicate` refusal.
    duel = area / "dupes"
    # Distinct bytes from Twin.zip on purpose: identical bytes would make this a
    # duplicate of the twin and the corpus would lose its surviving-copy row.
    write_zip(duel / "A.zip", {"d.stl": b"solid d\n", "e.png": b"png e", "f.txt": b"notes f\n"})
    write_file(duel / "B.zip", (duel / "A.zip").read_bytes())

    # Three products in one folder (Mf-1agz): each child ships its own README, so
    # the engine reads this as a split and the alternative is one project.
    collection = area / "Collection"
    for name in ("Widget One", "Widget Two", "Widget Three"):
        write_text(collection / name / "README.md", f"# {name}\n")
        for index in range(2):
            write_file(collection / name / f"part{index}.stl", b"solid\n")

    # A plain archive row, a pile, and two directories with nothing to offer.
    # Deliberately different bytes from the dupes pair: same bytes would make it a
    # duplicate and the corpus would lose its only plain archive row.
    write_zip(area / "offered.zip", {"solo.stl": b"solid solo\n", "solo.png": b"png2", "solo.txt": b"txt2\n"})
    write_file(area / "pile" / "stl" / "a.stl", b"solid\n")
    write_file(area / "pile" / "models" / "b.stl", b"solid\n")
    write_file(area / "pile" / "b.png", b"png")
    write_text(area / "pile" / "c.txt", "notes\n")
    write_file(area / "loose" / "notes.gcode", b"G1\n")
    # Not title-shaped on purpose: a hyphen would make R5 offer it and the
    # marker-less README would never be the reason for the absence.
    write_text(area / "markerless" / "README.txt", NO_MARKERS)
    write_file(area / "markerless" / "a.stl", b"solid\n")

    monkeypatch.setattr(bundle_service, "STORAGE", root)
    run_migrations(engine)
    # The service report is a cache read now (Mf-nogz); the corpus is measured
    # once here. A test that changes the tree measures it again where it matters.
    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    return root


def jsonable(artifact: dict) -> dict:
    """The artifact without its timestamp: everything else must be reproducible."""
    return {key: value for key, value in artifact.items() if key != "taken_at"}


def fresh_decision(root: Path, candidate: bundle_service.BundleCandidate):
    """The engine's own ranking for one candidate, asked again from its facts.

    The row's ``matches`` must BE this list: one measurement, one ranking, and the
    report is not allowed a second opinion (Mf-1agz).
    """
    if candidate.is_archive:
        options, _reasons = proposal_engine.propose_archive(candidate.facts)
        return options
    options, _reasons, _repo = proposal_engine.propose(
        candidate.facts, frozenset(), git_timeout=bundle_service.GIT_PROBE_TIMEOUT
    )
    return options


def rows_by_path(artifact: dict) -> Dict[str, dict]:
    return {row["rel_path"]: row for row in artifact["rows"]}


def refused_by_path(artifact: dict) -> Dict[str, dict]:
    return {item["rel_path"]: item for item in artifact["refused"]}


def test_the_artifact_is_deterministic_and_a_superset_of_the_baseline_schema(storage: Path) -> None:
    """Two runs of one corpus differ only by ``taken_at``, and keep every baseline key.

    Mutation: let set iteration or walk order leak into the artifact and this
    reds; a measurement that cannot be reproduced is not evidence.
    """
    first = bundle_serialize.serialise_report(storage)
    second = bundle_serialize.serialise_report(storage)

    assert json.dumps(jsonable(first), sort_keys=True) == json.dumps(jsonable(second), sort_keys=True)

    # A superset of the hand-taken baseline: every one of its keys, same meaning.
    for key in ("taken_at", "image_sha", "library", "counts", "duplicates", "rows", "offered_keys", "dirs_not_offered"):
        assert key in first, f"the artifact dropped the baseline key {key}"
    assert first["artifact_schema"] == bundle_serialize.ARTIFACT_SCHEMA
    assert first["library"]["assets"]["total"] is not None or first["database"]["note"]
    assert first["duplicates"]["bytes"] >= 0

    rows = first["rows"]
    assert rows, "the corpus must offer something"
    for row in rows:
        for key in bundle_serialize.BASELINE_ROW_KEYS:
            assert key in row, f"row {row['rel_path']} lost the baseline key {key}"
        assert row["rule_set"] == first["rule_set"]["stamp"]
        assert row["rule_set"] == proposal_engine.RULE_SET_STAMP
    assert [row["rel_path"] for row in rows] == sorted(row["rel_path"] for row in rows)
    assert [item["rel_path"] for item in first["refused"]] == sorted(
        item["rel_path"] for item in first["refused"]
    )

    assert first["dirs_not_offered"], "a corpus with refused directories must name them"
    for entry in first["dirs_not_offered"]:
        assert entry["rule"] and entry["rule"] != "unclassified", entry
        assert entry["rel_path"] not in first["offered_keys"]

    assert first["offered_keys"] == [row["rel_path"] for row in rows]
    assert first["counts"]["total"] == len(rows)
    assert first["counts"]["high"] + first["counts"]["medium"] + first["counts"]["low"] == len(rows)


def test_every_archive_is_either_offered_or_refused_with_a_rule(storage: Path) -> None:
    """The 46 invisible archives of Mf-9ygi cannot happen again: an archive has a row or a rule.

    Mutation: drop any ``_refuse`` call from an archive pass and this reds on the
    partition, which is exactly the absence the owner could not see.
    """
    artifact = bundle_serialize.serialise_report(storage)
    every_zip = {
        str(path.relative_to(storage)) for path in storage.rglob("*.zip") if path.is_file()
    }
    offered = {row["rel_path"] for row in artifact["rows"] if row["rel_path"].endswith(".zip")}
    refused = refused_by_path(artifact)
    refused_archives = {path for path, item in refused.items() if item["kind"] == "archive"}

    assert offered & refused_archives == set(), "an archive cannot be both offered and refused"
    assert offered | refused_archives == every_zip, sorted(every_zip - (offered | refused_archives))
    # Five archive rows: the four the archive engine reads as "one project from
    # this archive" plus the surviving copy of the duplicate pair. An archive is
    # only refused when the engine reads nothing to unpack inside it, or when the
    # scan itself refuses it (member, twin, duplicate, unreadable).
    assert len(offered) == 5, sorted(offered)

    for path, item in refused.items():
        assert item["rule"] in bundle_service.REFUSAL_RULES, (path, item["rule"])

    expected = {
        "import/Twin.zip": bundle_service.REFUSAL_TWIN_CONSUMED,
        "import/Clockwork/inner.zip": bundle_service.REFUSAL_NESTED_MEMBER,
        DUPLICATE_SUPPRESSED: bundle_service.REFUSAL_DUPLICATE,
        "import/broken.zip": bundle_service.REFUSAL_UNREADABLE_ARCHIVE,
    }
    for path, rule in expected.items():
        assert refused[path]["rule"] == rule, (path, refused[path]["rule"])


def test_a_rule_change_diff_names_every_changed_row(
    storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A coverage test over one corpus: the diff names every row the rules moved.

    This is the acceptance criterion of the ticket, and the mutation is the ticket
    itself - change the rules and the tool has to say which rows moved, rather than
    leaving an operator to compare two counts from memory.

    The rule table is the ENGINE's now (Mf-1agz), and it is read at call time, so
    patching `PRODUCT_DOC` to match nothing is a real rule change: a child folder
    that ships a README no longer claims to be a product, so `import/Collection`
    stops being a split and becomes one project. Rows are neither added nor
    removed by that edit, which is what makes the row-for-row answer the thing
    being asserted.
    """
    before = bundle_serialize.serialise_report(storage)
    assert rows_by_path(before)[COLLECTION]["shape"] == "split-top-folders"

    with monkeypatch.context() as patched:
        patched.setattr(proposal_engine, "PRODUCT_DOC", re.compile(r"(?!)"))
        after = bundle_serialize.serialise_report(storage)

    old_rows = rows_by_path(before)
    new_rows = rows_by_path(after)
    added = sorted(set(new_rows) - set(old_rows))
    removed = sorted(set(old_rows) - set(new_rows))
    common = sorted(set(old_rows) & set(new_rows))
    detector_changed = [path for path in common if old_rows[path]["detector"] != new_rows[path]["detector"]]
    confidence_changed = [path for path in common if old_rows[path]["confidence"] != new_rows[path]["confidence"]]

    assert not added, f"a rule that reads documents can never ADD a row: {added}"
    assert not removed, f"a rule that reads documents can never REMOVE a row: {removed}"
    assert detector_changed == [COLLECTION], detector_changed
    assert new_rows[COLLECTION]["shape"] == "one-project"
    assert confidence_changed, "the collection's band moves with its reading"

    diff = bundle_serialize.diff_artifacts(before, after)

    assert diff["comparable"] is False
    assert "rule set" in diff["reason"]
    assert diff["added"] == added
    assert diff["removed"] == removed
    assert [item["rel_path"] for item in diff["detector_changed"]] == detector_changed
    assert [item["rel_path"] for item in diff["confidence_changed"]] == confidence_changed

    text = bundle_serialize.format_diff(diff)
    assert "comparable: NO" in text
    for name in (*added, *removed, *detector_changed, *confidence_changed):
        assert name in text, f"{name} missing from the printed diff"


def test_a_row_carries_its_counts_so_a_rule_change_is_visible(storage: Path) -> None:
    """A row records the role counts it was decided from, so 96 -> 48 is VISIBLE.

    The baseline row carries no count at all, which is why the Rocket's 96 -> 48
    could not be shown in the artifact that recorded the change (Mf-94od). Every
    serialised row is the service row's own counts, groups and shape, so the two
    readings cannot disagree. Mutation: drop ``counts`` and the diff below cannot
    name a count change.
    """
    artifact = bundle_serialize.serialise_report(storage)
    assert artifact["artifact_schema"] == "bundle-report/3"

    previous = bundle_service.STORAGE
    bundle_service.STORAGE = storage
    try:
        report = bundle_service.build_report(limit=bundle_service.MAX_SCAN_ENTRIES)
    finally:
        bundle_service.STORAGE = previous
    service = {row["key"]: row for row in report["bundles"]}

    assert artifact["rows"], "the corpus must offer rows"
    for row in artifact["rows"]:
        source = service[row["rel_path"]]
        assert row["counts"] == {field[: -len("_count")]: source[field] for field in bundle_serialize.COUNT_FIELDS}
        assert row["shape"] == source["metadata_shape"]
        assert row["groups"] == source["groups"]

    trio = rows_by_path(artifact)[TRIO]
    assert trio["counts"] == {"model": 1, "image": 1, "text": 1, "other": 0}


def test_the_diff_names_a_count_change_and_admits_an_old_artifact_without_one(
    storage: Path,
) -> None:
    """A count-only rule change is named, and a schema-2 artifact is not invented.

    The count delta is the whole point of Mf-94od, and an artifact taken before
    rows carried counts (schema 2) cannot be compared on them. Mutation: assume
    ``counts`` exists and an old artifact produces a fabricated delta instead of
    the honest ``not recorded``.
    """
    before = bundle_serialize.serialise_report(storage)
    after = deepcopy(before)
    changed = rows_by_path(after)[TRIO]
    changed["counts"] = dict(changed["counts"], model=changed["counts"]["model"] + 1)

    diff = bundle_serialize.diff_artifacts(before, after)
    assert diff["counts_recorded"] is True
    assert [item["rel_path"] for item in diff["counts_changed"]] == [TRIO]
    assert diff["counts_changed"][0]["old"]["model"] == 1
    assert diff["counts_changed"][0]["new"]["model"] == 2
    text = bundle_serialize.format_diff(diff)
    assert "counts changed (1)" in text
    assert TRIO in text

    old = deepcopy(before)
    for item in old["rows"]:
        item.pop("counts")
    diff = bundle_serialize.diff_artifacts(old, after)
    assert diff["counts_recorded"] is False
    assert diff["counts_changed"] == []
    text = bundle_serialize.format_diff(diff)
    assert "counts: not recorded" in text
    assert "counts changed (0)" not in text, "an unavailable comparison must not read as a verified non-change"


def test_one_schema_2_row_does_not_suppress_the_deltas_the_others_prove(
    storage: Path,
) -> None:
    """A single row without counts must not hide every delta the rest can prove.

    The first shape of this code asked "does EVERY common row carry counts?" and
    then dropped the whole block, which is the invisible-count-movement failure
    the ticket exists to prevent - one stale row and the Rocket's 96 -> 48 goes
    unmentioned. Mutation: go back to one global flag and the delta below vanishes
    while ``counts_unavailable`` stays empty.
    """
    before = bundle_serialize.serialise_report(storage)
    after = deepcopy(before)
    rows = rows_by_path(after)
    moved = rows[TRIO]
    moved["counts"] = dict(moved["counts"], model=moved["counts"]["model"] + 1)
    rows[DRAGON].pop("counts")

    diff = bundle_serialize.diff_artifacts(before, after)

    assert diff["counts_recorded"] is True, "the other rows CAN be compared"
    assert [item["rel_path"] for item in diff["counts_changed"]] == [TRIO]
    assert diff["counts_unavailable"] == [DRAGON]
    text = bundle_serialize.format_diff(diff)
    assert "counts changed (1)" in text
    assert TRIO in text.split("counts changed (1):", 1)[1]
    assert "counts: not recorded for 1 of the common rows" in text
    assert DRAGON in text

    # An incomplete comparison is not an unchanged pair: the missing row is named,
    # so the summary must not also say nothing changed. Mutation: drop
    # `counts_unavailable` from the `unchanged` computation and both lines print.
    stripped_only = deepcopy(before)
    rows_by_path(stripped_only)[DRAGON].pop("counts")
    unavailable = bundle_serialize.diff_artifacts(before, stripped_only)
    unavailable_text = bundle_serialize.format_diff(unavailable)
    assert "counts: not recorded for 1 of the common rows" in unavailable_text
    assert "no row or refusal changed" not in unavailable_text


def test_a_diff_with_no_common_row_does_not_invent_a_counts_verdict(storage: Path) -> None:
    """Disjoint row sets are not "an old artifact": there is nothing to compare.

    Mutation: collapse the empty-``common`` case into ``counts_recorded = False``
    and the printed diff claims a schema-2 artifact, a fabricated reason for a
    pair where every delta is already named as added/removed.
    """
    before = bundle_serialize.serialise_report(storage)
    old = deepcopy(before)
    old["rows"] = [item for item in old["rows"] if item["rel_path"] != TRIO]
    new = deepcopy(before)
    new["rows"] = [item for item in new["rows"] if item["rel_path"] == TRIO]

    diff = bundle_serialize.diff_artifacts(old, new)

    assert diff["added"] == [TRIO]
    assert diff["removed"]
    assert diff["counts_recorded"] is None
    assert diff["counts_changed"] == []
    assert diff["counts_unavailable"] == []
    text = bundle_serialize.format_diff(diff)
    assert "not recorded" not in text
    assert "counts changed" not in text


def test_the_unchanged_summary_does_not_survive_a_count_change(storage: Path) -> None:
    """A count-only change is a change, and the summary must not say otherwise.

    Mutation: drop ``counts_changed`` from the ``unchanged`` computation and a
    diff whose ONLY movement is a count prints "no row or refusal changed".
    """
    before = bundle_serialize.serialise_report(storage)
    assert "no row or refusal changed" in bundle_serialize.format_diff(
        bundle_serialize.diff_artifacts(before, before)
    )

    after = deepcopy(before)
    changed = rows_by_path(after)[TRIO]
    changed["counts"] = dict(changed["counts"], model=changed["counts"]["model"] + 1)

    text = bundle_serialize.format_diff(bundle_serialize.diff_artifacts(before, after))
    assert "counts changed (1)" in text
    assert "no row or refusal changed" not in text


def test_refusals_are_additive_and_do_not_change_the_offered_rows(storage: Path) -> None:
    """The ledger is derived from the candidate set, never an input to it.

    Mutation: let a refusal influence candidate selection and the scan's keys and
    the report's rows stop agreeing - the one thing a measurement cannot afford.
    """
    previous = bundle_service.STORAGE
    bundle_service.STORAGE = storage
    try:
        scan = bundle_service.scan_bundles(storage)
        report = bundle_service.build_report(limit=bundle_service.MAX_SCAN_ENTRIES)
    finally:
        bundle_service.STORAGE = previous

    offered = {row["rel_path"] for row in report["bundles"]}
    assert offered == {candidate.key for candidate in scan.candidates}

    rows = {row["rel_path"]: row for row in report["bundles"]}
    for candidate in scan.candidates:
        options = fresh_decision(storage, candidate)
        # The report's whole offer IS the engine's, in the engine's order, and the
        # row's own fields are `matches[0]` - the invariant Mf-1agz exists for.
        assert [match["shape"] for match in rows[candidate.key]["matches"]] == [
            option.shape for option in options
        ], candidate.key
        assert rows[candidate.key]["detector"] == rows[candidate.key]["matches"][0]["rule"]
        assert rows[candidate.key]["confidence"] == options[0].confidence

    assert report["refused"], "the corpus must have refused paths"
    # No row is also a ledger entry any more: every refused path is a path the walk
    # did not offer (the manual scope that used to be both is gone, Mf-1agz).
    for item in report["refused"]:
        assert item["rel_path"] not in offered, item
    assert scan.refusals, "the scan itself must carry the ledger"
    assert {item.rel_path for item in scan.refusals} == {item["rel_path"] for item in report["refused"]}


def test_the_diff_marks_a_pre_mf9ygi_artifact_not_comparable(storage: Path) -> None:
    """An artifact with no stamp is a new baseline, never a like-for-like comparison.

    Mutation: fall back to comparing stamps-less artifacts and the tool invites
    exactly the "one run and my memory" comparison this ticket exists to stop.
    """
    before = bundle_serialize.serialise_report(storage)
    after = bundle_serialize.serialise_report(storage)
    unstamped = deepcopy(before)
    unstamped.pop("rule_set")

    diff = bundle_serialize.diff_artifacts(unstamped, after)

    assert diff["comparable"] is False
    assert "no rule-set stamp" in diff["reason"]
    assert "comparable: NO" in bundle_serialize.format_diff(diff)


def test_the_cli_module_is_unreachable_over_http(storage: Path) -> None:
    """The serializer is a CLI, not a surface: no router, no route, no import from main.

    Mutation: import it from a router and this reds before it ships - a dev tool
    inside the app would add a permission and audit surface nobody classified.
    """
    assert not hasattr(bundle_serialize, "APIRouter")
    assert routers.__path__, "the routers package is the surface this tool must stay out of"
    api_root = Path(__file__).resolve().parents[1]
    source = (api_root / "bundle_serialize.py").read_text(encoding="utf-8")
    import_lines = [line for line in source.splitlines() if line.startswith(("import ", "from "))]
    assert not any("fastapi" in line for line in import_lines), import_lines
    assert not any("router" in line for line in import_lines), import_lines

    assert "bundle_serialize" not in Path(main.__file__).read_text(encoding="utf-8")
    for path in (api_root / "routers").glob("*.py"):
        assert "bundle_serialize" not in path.read_text(encoding="utf-8"), path


def load_serializer_without_a_checkout(target_dir: Path):
    """A real copy of the module, at a path with no `.git` above it.

    The image's defect is path-shaped: at `/app/bundle_serialize.py` a fixed
    `parents[2]` is an IndexError. A copy in tmp_path reproduces that shape for
    real - on the host and in the image - so this is the condition, not a mock.
    """
    target_dir.mkdir(parents=True, exist_ok=True)
    source = Path(bundle_serialize.__file__).resolve()
    copy_path = target_dir / "bundle_serialize_no_repo.py"
    copy_path.write_text(source.read_text(encoding="utf-8"), encoding="utf-8")
    spec = importlib.util.spec_from_file_location("bundle_serialize_no_repo", copy_path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# The environment `main()` binds for the app it is about to import. It mutates the
# real process environment, so a test that calls it hands the values back.
BOUND_BY_MAIN = ("FILE_STORAGE", "DB_URL", "AUTH_MODE", "IMPORT_MOUNT_ON_STARTUP")


def preserve_environment(patched: pytest.MonkeyPatch) -> None:
    """Register the variables `main()` binds, so `patched`'s undo puts them back."""
    for name in BOUND_BY_MAIN:
        if name in os.environ:
            patched.setenv(name, os.environ[name])
        else:
            patched.delenv(name, raising=False)


def test_repo_root_finds_a_checkout_and_never_indexes_past_the_filesystem_root(tmp_path: Path) -> None:
    """`_repo_root` walks to `.git` and answers None, never an IndexError.

    Mutation: remove the helper and this reds on the missing answer; answer with a
    fixed index instead of a walk and it reds wherever the module is shallow - the
    image's `/app/bundle_serialize.py`, whose `parents` is `['/app', '/']`, which
    is the IndexError the image gate hit. A copy deeper in tmp_path cannot show
    that shape (index 2 is a real ancestor there), which is why the depth is
    asserted by the host-only half below rather than pretended here.
    """
    no_checkout = tmp_path / "no-checkout"
    copy = load_serializer_without_a_checkout(no_checkout)

    assert copy._repo_root() is None, "a directory with no .git above it has no repository root"
    module_copy = no_checkout / "bundle_serialize_no_repo.py"
    assert copy._repo_root(module_copy) is None
    assert copy._repo_root(module_copy.parent) is None

    # A real checkout is found, from a file and from a directory inside it.
    fake = tmp_path / "fake"
    (fake / "sub").mkdir(parents=True)
    write_text(fake / "sub" / "file.py", "# a module in a checkout\n")
    (fake / ".git").mkdir()
    assert copy._repo_root(fake / "sub") == fake.resolve()
    assert copy._repo_root(fake / "sub" / "file.py") == fake.resolve()

    # A linked worktree keeps `.git` as a FILE, so existence is the test, not is_dir().
    linked = tmp_path / "linked"
    (linked / "nested").mkdir(parents=True)
    write_text(linked / ".git", f"gitdir: {tmp_path / 'fake' / '.git' / 'worktrees' / 'linked'}\n")
    assert copy._repo_root(linked / "nested") == linked.resolve()

    # The host-only half: this module's own answer against the real checkout. In
    # the image there is no checkout above /app, which is the same condition as
    # the copy above; asserting a path that does not exist there would be a lie.
    module_path = Path(bundle_serialize.__file__).resolve()
    checkout = module_path.parents[2] if len(module_path.parents) > 2 else None
    if checkout is None:
        assert bundle_serialize._repo_root() is None
        pytest.skip(f"{module_path} has no checkout above it (the image's /app shape)")
    assert bundle_serialize._repo_root() == checkout
    assert (checkout / ".git").exists()
    assert (checkout / "curiarium" / "api" / "bundle_serialize.py").exists()


class GitMustNotBeCalled:
    """A stand-in for the copy's `subprocess` that reds if git is asked anything.

    Without a repository root there is nothing to ask git about: a measurement
    with no checkout takes its null provenance and moves on.
    """

    def run(self, *args, **kwargs):
        raise AssertionError(
            "subprocess.run was reached although there is no repository root above this module"
        )


def test_a_report_still_measures_when_there_is_no_repository(
    tmp_path: Path, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A measurement without provenance is still a measurement: null sha, full artifact.

    Mutation: drop the `repo_root is None` guard in `_build_sha` and, with no
    checkout anywhere above, it still asks `git -C` whichever ancestor it picked -
    an IndexError where the module sits shallow (the image's `/app`), a pointless
    git call where it does not - so the `GitMustNotBeCalled` stand-in below reds;
    let `_build_sha` invent a sha and the artifact lies about where it came from.
    """
    copy = load_serializer_without_a_checkout(tmp_path / "no-checkout")
    monkeypatch.setattr(copy, "subprocess", GitMustNotBeCalled())

    artifact = copy.serialise_report(storage)

    assert artifact["build_sha"] is None, "provenance is a field, not a precondition"
    assert artifact["build_dirty"] is False, "a null sha must not claim a dirty checkout"

    # Complete, not a stub: the numbers the artifact exists for are all still here.
    assert artifact["artifact_schema"] == copy.ARTIFACT_SCHEMA
    assert artifact["rows"], "the corpus must still offer rows without a repository"
    assert artifact["refused"], "the corpus must still record refusals without a repository"
    for item in artifact["refused"]:
        assert item["rule"] in bundle_service.REFUSAL_RULES, item
    assert artifact["offered_keys"] == [row["rel_path"] for row in artifact["rows"]]
    assert artifact["counts"]["total"] == len(artifact["rows"])
    assert artifact["rule_set"]["stamp"] == proposal_engine.RULE_SET_STAMP
    for row in artifact["rows"]:
        for key in copy.BASELINE_ROW_KEYS:
            assert key in row, f"row {row['rel_path']} lost the baseline key {key}"

    # And it is writable and round-trips through the same module's loader.
    out = tmp_path / "out" / "report.json"
    copy.write_artifact(artifact, out)
    assert copy.load_artifact(out) == json.loads(json.dumps(artifact))


def test_the_cli_needs_no_repository_root_to_serialise_or_diff(
    tmp_path: Path, storage: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Both `main()` paths work with no checkout above the module, or refuse cleanly.

    Mutation: restore the fixed index at the top of `main()` and the no-db run below
    raises IndexError where the module sits shallow (the image's `/app`) and
    FileNotFoundError on a `curiarium.db` that is not there where it does not;
    drop the `--db` guard and the no-db run crashes instead of exiting 2 with
    usage. A crash is not an argparse refusal, and neither is actionable.
    """
    copy = load_serializer_without_a_checkout(tmp_path / "no-checkout")
    first = copy.serialise_report(storage)

    old_path = tmp_path / "old.json"
    new_path = tmp_path / "new.json"
    copy.write_artifact(first, old_path)
    changed = deepcopy(first)
    changed["rows"][0]["status"] = "not-a-real-status"
    copy.write_artifact(changed, new_path)

    with pytest.MonkeyPatch.context() as patched:
        preserve_environment(patched)

        # 1. The module-level `_repo_root()` call cannot raise on the diff path.
        assert copy.main(["--diff", str(old_path), str(new_path)]) == 0
        out = capsys.readouterr().out
        assert "comparable:" in out, out
        assert "status changed (1)" in out, out

        # 2. Without --db there is no default database to find: refuse, do not crash.
        with pytest.raises(SystemExit) as exit_info:
            copy.main(["--root", str(storage), "--out", str(tmp_path / "x.json")])
        assert exit_info.value.code == 2
        assert "--db" in capsys.readouterr().err
        assert not (tmp_path / "x.json").exists(), "a refused run must not write an artifact"

        # 3. With --db supplied the artifact is complete, with null provenance.
        db_file = tmp_path / "empty.sqlite"
        db_file.write_bytes(b"")
        out_path = tmp_path / "report.json"
        assert copy.main(["--root", str(storage), "--out", str(out_path), "--db", str(db_file)]) == 0

    written = copy.load_artifact(out_path)
    assert written["build_sha"] is None
    assert written["build_dirty"] is False
    assert written["rows"], "the CLI must still serialise a corpus without a repository"
    assert written["offered_keys"] == [row["rel_path"] for row in written["rows"]]


# --- Mf-10ov: the per-library import area, in the artifact ------------------

def add_inbox_area(root: Path) -> None:
    """An on-disk `inbox/` area holding one offered bundle and one refused folder."""
    write_file(root / "inbox" / "Trio" / "a.stl", b"solid\n")
    write_file(root / "inbox" / "Trio" / "b.png", b"png")
    write_text(root / "inbox" / "Trio" / "c.txt", "notes\n")
    write_file(root / "inbox" / "loose" / "notes.gcode", b"G1\n")


def _store_area(value: str) -> None:
    settings_service.set_import_area(value)
    curator_cache.invalidate_vocab_revision()
    vocabulary_service.invalidate_current()


def test_the_stored_import_area_renames_the_walk_and_the_report(storage: Path) -> None:
    """Setting `inbox`: library.import_area, the inbox prefix and the rows all follow.

    Mutation: report the setting without threading it into `build_report_live` and the
    artifact's own field says `inbox` while the rows are still the `import` walk.
    """
    add_inbox_area(storage)
    _store_area("inbox")

    artifact = bundle_serialize.serialise_report(storage)
    assert artifact["library"]["import_area"] == "inbox"
    rows = {row["rel_path"] for row in artifact["rows"]}
    refused = {item["rel_path"]: item["rule"] for item in artifact["refused"]}
    assert "inbox" not in rows, "the transparent area is never a row"
    assert "inbox/Trio" in rows, "its children are read normally"
    assert "inbox" in refused and refused["inbox"] == bundle_service.REFUSAL_CONTAINER
    assert "import" in rows | set(refused), "import/ is now an ordinary folder"
    assert refused.get("import") != bundle_service.REFUSAL_IMPORT_AREA
    assert artifact["dirs_not_offered"], "the refused area child must be listed"
    assert all(
        item["rel_path"].startswith("inbox/") for item in artifact["dirs_not_offered"]
    ), artifact["dirs_not_offered"]
    assert any(item["rel_path"] == "inbox/loose" for item in artifact["dirs_not_offered"])


def test_an_empty_stored_import_area_turns_the_report_off(storage: Path) -> None:
    """Setting `""`: no on-disk match, `library.import_area` is None, inbox is ordinary.

    Mutation: treat `""` as unset and fall back to `import`, or let an empty key match
    a whitespace folder.
    """
    add_inbox_area(storage)
    _store_area("")

    artifact = bundle_serialize.serialise_report(storage)
    assert artifact["library"]["import_area"] is None
    rows = {row["rel_path"] for row in artifact["rows"]}
    refused = {item["rel_path"]: item["rule"] for item in artifact["refused"]}
    assert "inbox" in rows | set(refused), "inbox/ is ordinary when the concept is off"
    assert refused.get("inbox") != bundle_service.REFUSAL_IMPORT_AREA
    assert "import" in rows | set(refused), "import/ is ordinary too"
    assert refused.get("import") != bundle_service.REFUSAL_IMPORT_AREA
    assert not any(
        item["rel_path"].startswith("inbox/") for item in artifact["dirs_not_offered"]
    ), "with the concept off there is no area prefix"


def test_an_explicit_import_area_override_changes_the_walk_too(storage: Path) -> None:
    """`serialise_report(..., import_area="inbox")` changes rows/refusals, not just a field.

    Mutation: resolve the override only for `library.import_area` and pass `None`
    into the walk, so the report claims one area while the rows are another's.
    """
    add_inbox_area(storage)
    artifact = bundle_serialize.serialise_report(storage, import_area="inbox")
    assert artifact["library"]["import_area"] == "inbox"
    rows = {row["rel_path"] for row in artifact["rows"]}
    assert "inbox" not in rows
    assert "inbox/Trio" in rows
    assert all(
        item["rel_path"].startswith("inbox/") for item in artifact["dirs_not_offered"]
    )


def test_a_capitalised_setting_reports_the_on_disk_spelling(storage: Path) -> None:
    """Setting `"Inbox"` matches on-disk `inbox/` and reports the on-disk spelling.

    Mutation: compare the folder name case-sensitively and nothing matches, so the
    report says `None` and no prefix; report the setting instead of the folder and the
    prefix is `Inbox/` although the folder on disk is `inbox/`.
    """
    add_inbox_area(storage)
    _store_area("Inbox")

    artifact = bundle_serialize.serialise_report(storage)
    assert artifact["library"]["import_area"] == "inbox"
    rows = {row["rel_path"] for row in artifact["rows"]}
    assert "inbox/Trio" in rows
    assert any(
        item["rel_path"].startswith("inbox/") for item in artifact["dirs_not_offered"]
    )


def test_the_cli_import_area_flag_changes_the_artifact_and_invalid_exits_two(
    tmp_path: Path,
    storage: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """`--import-area` is threaded into the artifact; a bad name is a usage error.

    Mutation: validate nothing and `a/b` walks/copies before failing; ignore the flag
    and the artifact still reports the default area.
    """
    add_inbox_area(storage)
    db_file = tmp_path / "empty.sqlite"
    db_file.write_bytes(b"")
    out_path = tmp_path / "inbox.json"
    bad_path = tmp_path / "bad.json"

    with pytest.MonkeyPatch.context() as patched:
        preserve_environment(patched)
        assert bundle_serialize.main([
            "--root", str(storage),
            "--out", str(out_path),
            "--db", str(db_file),
            "--import-area", "inbox",
        ]) == 0
        written = bundle_serialize.load_artifact(out_path)
        assert written["library"]["import_area"] == "inbox"
        assert "inbox/Trio" in {row["rel_path"] for row in written["rows"]}

        with pytest.raises(SystemExit) as exit_info:
            bundle_serialize.main([
                "--root", str(storage),
                "--out", str(bad_path),
                "--db", str(db_file),
                "--import-area", "a/b",
            ])
        assert exit_info.value.code == 2
        assert not bad_path.exists(), "a refused run writes no artifact"
        err = capsys.readouterr().err
        assert "import area" in err
        assert "single folder name" in err
