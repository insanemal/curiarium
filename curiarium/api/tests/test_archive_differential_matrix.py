"""The archive differential matrix, in executable form (Mf-cme8 scope 4).

`.plans/archive/plans-before-2026-12-23/batch-117/differential-matrix.md` states, format by format, what the archive
path did BEFORE the door widened and what it does now. This module is that document
executed: every test is one CELL of the matrix - a format x a candidate -> the door
that is offered -> the plan -> the attempt - driven on REAL fixture archives through
the harness the neighbour files use: a temp storage root, `bundle_service`'s walk
(`iter_bundle_candidates`/`scan_bundles`), the door
(`archive_service.plan_extraction`/`extract_out`) and the listing
(`zip_service.list_archive_entries`).

The OLD behaviour is recorded in the document, which describes a build that is no
longer here; the NEW behaviour is pinned HERE, and each difference is named by the
test that pins it:

* a bare archive of ANY declared suffix is one archive row, `blocked`/`archive_only`,
  and its door plans and writes the archive's own bytes (cell 1, four tests);
* a directory of the archive's stem holding the same names AND sizes is its
  provenance for every suffix, not only `.zip` (cell 2, four tests);
* the entry-root route pairs an archive whose members share one wrapper with a
  folder named after that wrapper, and refuses a PARTIAL wrapper for `.7z` and
  `.rar` (cell 3, three tests);
* a directory row is untouched by the widening - never `archive_only` (cell 4);
* a junk-only archive is `archive-leave` and writes nothing, and a junk-only
  SELECTION of a real archive writes nothing either (cells 5 and 6);
* a format this host cannot STREAM is `no-backend`, not `unreadable-archive`, and
  both door halves answer the 415 that names the format and the missing backend
  (cell 7);
* a nested archive of any suffix is a member of the row that holds it, never a
  second row (cell 8);
* a member whose name is an fnmatch pattern or looks like an option keeps its own
  bytes / is refused by name (cell 9);
* a CACHED candidate whose streaming backend is gone does not grant a door
  (cell 10);
* `.tgz` is the `tarfile` driver, and a plain single-file `.gz` is `unreadable`
  rather than an empty archive (cell 11);
* every readable format reports a member's real byte size, because unknown sizes
  would falsify the review's sizes (cell 12).

The `.7z` fixture's own members are `README.txt`, `models/part.stl` and the
AppleDouble cruft `__MACOSX/._part.stl`; every assertion below reads them from the
archive rather than from a shape a helper invented. `sample-rar5.rar` carries the
same loose `README.txt` beside `models/part.stl`, so both wrapper-shaped cells note
that loose member: their entry-root case is a REFUSAL to pair a partial wrapper
rather than a positive pairing.
"""

from __future__ import annotations

import gzip
import io
import json
import tarfile
import time
import zipfile
from pathlib import Path
from typing import Callable, List, Sequence, Tuple

import pytest
from fastapi import HTTPException
from sqlalchemy import text
from sqlmodel import Session

import archive_service
import audit
import bundle_service
import curator_cache
import db
import proposal_engine
import seams
import zip_service
from db import engine
from migrations import run_migrations

FIXTURES = Path(__file__).parent / "fixtures" / "archives"
SEVEN_ZIP_FIXTURE = FIXTURES / "sample-7z.7z"
RAR_FIXTURE = FIXTURES / "sample-rar5.rar"

STL_BYTES = b"solid part\nendsolid part\n"
README_BYTES = b"Curiarium archive fixture.\nProvenance: see README.md in this directory.\n"
RAR_README_BYTES = b"Created by Fixture Maker.\n"
RAR_STL_BYTES = b"solid p\nendsolid p\n"

#: A non-None context: `audit.record` is a recorder here, so a recorded row proves
#: a request WOULD have audited rather than that it asked not to.
CTX = object()

Members = Sequence[Tuple[str, bytes]]


# --- harness ----------------------------------------------------------------


@pytest.fixture(autouse=True)
def _forget_the_backend_probe():
    """Never inherit a probed `bsdtar` answer, before or after a test."""
    proposal_engine.reset_backend_probe()
    yield
    proposal_engine.reset_backend_probe()


@pytest.fixture()
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A temp storage root: the walk, the door and the report all resolve inside it."""
    root = tmp_path / "storage"
    root.mkdir()
    monkeypatch.setattr(db, "STORAGE", root)
    monkeypatch.setattr(bundle_service, "STORAGE", root)
    run_migrations(engine)
    yield root


@pytest.fixture(autouse=True)
def scan_kicks(monkeypatch: pytest.MonkeyPatch) -> List[bool]:
    """Record every scan kick instead of starting a walk over the temp root."""
    calls: List[bool] = []
    monkeypatch.setattr(seams, "start_scan", lambda: calls.append(True) or True)
    return calls


@pytest.fixture(autouse=True)
def recorded_audit(monkeypatch: pytest.MonkeyPatch) -> List[audit.Event]:
    """Record every audit row instead of writing one to a ledger no cell needs."""
    rows: List[audit.Event] = []
    monkeypatch.setattr(audit, "record", lambda *events, ctx: rows.extend(events))
    return rows


def door_required(*suffixes: str):
    """Skip a cell when this host cannot EXTRACT one of these formats, naming it."""
    missing = [suffix for suffix in suffixes if not proposal_engine.archive_extractable(suffix)]
    return pytest.mark.skipif(
        bool(missing),
        reason=f"this host has no streaming backend for {missing} (Mf-cme8)",
    )


seven_zip_door = door_required(".7z")
rar_door = door_required(".rar")

bsdtar_required = pytest.mark.skipif(
    proposal_engine._bsdtar_binary() is None,
    reason="bsdtar is not installed on this host (Mf-cme8)",
)


# --- fixtures, built honestly ----------------------------------------------


def write_zip(path: Path, members: Members) -> Path:
    """A real zip holding exactly these members, in order."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as archive:
        for name, data in members:
            archive.writestr(name, data)
    return path


def write_tar(path: Path, members: Members, mode: str = "w") -> Path:
    """A real tar (or tar.gz with ``mode="w:gz"``) holding exactly these members."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(path, mode) as archive:
        for name, data in members:
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return path


def write_twin(path: Path, members: Sequence[Tuple[str, int]]) -> None:
    """A directory beside an archive holding the same member names AND sizes."""
    for rel_path, size in members:
        target = path / rel_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"x" * size)


def write_fixture(source: Path, target: Path) -> None:
    """Copy one committed archive fixture, skipping when the fixture is missing."""
    target.parent.mkdir(parents=True, exist_ok=True)
    if not source.exists():
        pytest.skip(f"missing {source} (Mf-cme8 chunk 6)")
    target.write_bytes(source.read_bytes())


def archive_members(path: Path) -> List[Tuple[str, int]]:
    """This archive's own listing as ``(path, size)``, through the streaming seam."""
    return [(entry["path"], int(entry["size"])) for entry in zip_service.list_archive_entries(path)]


def seam_member_bytes(path: Path, member: str) -> bytes:
    """One member's bytes, read directly through the extract seam."""
    with proposal_engine.open_archive_stream(str(path)) as reader:
        info = next(item for item in reader.infolist() if item.filename == member)
        with reader.open(info) as stream:
            data = bytearray()
            while chunk := stream.read(4096):
                data.extend(chunk)
            return bytes(data)


def refuse(call: Callable[[], object]) -> Tuple[int, str]:
    """The `(status, detail)` one door call answered with."""
    with pytest.raises(HTTPException) as caught:
        call()
    return caught.value.status_code, caught.value.detail


def files_under(root: Path) -> List[str]:
    """Every file under ``root``, relative and sorted, for an exact-tree assertion."""
    return sorted(path.relative_to(root).as_posix() for path in root.rglob("*") if path.is_file())


def refusal_rules(scan: bundle_service.BundleScan) -> dict:
    """The walk's ledger as ``{path: rule}``."""
    return {refusal.rel_path: refusal.rule for refusal in scan.refusals}


def served_row(key: str) -> dict:
    """The row the detect door would show for this key, from one live walk."""
    report = bundle_service.build_report_live()
    matches = [row for row in report["bundles"] if row["key"] == key]
    assert len(matches) == 1, f"expected exactly one served row for {key}: {report['bundles']}"
    return matches[0]


# --- 1. a bare archive of each format: row, door, plan, bytes, no-op -------


def assert_door_and_extract(root: Path, archive_rel: str, twin: str, expected: dict) -> None:
    """Cell 1: one archive row, one Extract door, the plan, the bytes, the no-op."""
    candidates, truncated = bundle_service.iter_bundle_candidates(root)
    assert truncated is False
    assert [candidate.key for candidate in candidates] == [archive_rel], (
        f"a bare archive is the only row here: {[c.key for c in candidates]}"
    )
    candidate = candidates[0]
    assert candidate.is_archive is True, "the archive class is what routes it to the extract door"
    assert candidate.key == candidate.rel == archive_rel, "an archive's key IS its path"

    row = served_row(archive_rel)
    assert row["status"] == "blocked"
    assert row["blocked_reason"] == "archive_only", (
        "an archive's only door is Extract, never a folder scan"
    )

    plan = archive_service.plan_extraction(archive_rel, None)
    assert plan.twin == twin
    assert plan.planned, "a model-bearing archive must plan at least one file"
    assert all(entry.rel_path.startswith(f"{twin}/") for entry in plan.planned)
    assert {entry.entry for entry in plan.planned} == set(expected)

    outcome = archive_service.extract_out(archive_rel, None, ctx=CTX)
    assert (outcome.files, outcome.bytes, outcome.already_present) == (
        len(expected),
        sum(len(data) for data in expected.values()),
        False,
    )
    assert outcome.destination == twin
    for member, data in expected.items():
        assert (root / twin / member).read_bytes() == data, member

    again = archive_service.extract_out(archive_rel, None, ctx=CTX)
    assert (again.files, again.bytes, again.already_present, again.scan_started) == (
        0,
        0,
        True,
        False,
    ), "a second extract is the already_present no-op"


def test_a_bare_zip_is_an_archive_row_whose_door_writes_its_own_bytes(storage: Path) -> None:
    """Cell 1, `.zip`: the baseline the widening must not have moved.

    Mutation: route an archive row's door through the folder scan and the row says
    `not_scanned`, whose only door is a folder walk of a file.
    """
    members = {"README.txt": b"read me\n", "models/part.stl": STL_BYTES}
    write_zip(storage / "Bundle.zip", list(members.items()))

    assert_door_and_extract(storage, "Bundle.zip", "Bundle", members)


def test_a_bare_tar_is_an_archive_row_whose_door_writes_its_own_bytes(storage: Path) -> None:
    """Cell 1, `.tar`: a format `zipfile` cannot open is a row with a working door.

    Mutation: classify archives by the `.zip` literal and this tar is never a
    candidate - the operator sees an unresolved directory with a scan door.
    """
    members = {"README.txt": b"read me\n", "models/part.stl": STL_BYTES}
    write_tar(storage / "Bundle.tar", list(members.items()))

    assert_door_and_extract(storage, "Bundle.tar", "Bundle", members)


@seven_zip_door
def test_a_bare_7z_is_an_archive_row_whose_door_writes_its_own_bytes(storage: Path) -> None:
    """Cell 1, `.7z`: the committed fixture, read through the seam and extracted.

    Mutation: gate the archive class on `.zip`/`.tar` and the one format the old
    census could not even open is the one that silently loses its row.
    """
    archive = storage / "Bundle.7z"
    write_fixture(SEVEN_ZIP_FIXTURE, archive)
    part = seam_member_bytes(archive, "models/part.stl")
    assert len(part) == 126 and part.startswith(b"solid part"), part[:16]

    assert_door_and_extract(
        storage,
        "Bundle.7z",
        "Bundle",
        {"README.txt": README_BYTES, "models/part.stl": part},
    )


@rar_door
def test_a_bare_rar_is_an_archive_row_whose_door_writes_its_own_bytes(storage: Path) -> None:
    """Cell 1, `.rar`: a RAR5 only `bsdtar` reads is a row with a door.

    Mutation: keep `zipfile.ZipFile` in the extract path and this archive's Extract
    answers 400 for a format the engine has read since `Mf-s1e4`.
    """
    write_fixture(RAR_FIXTURE, storage / "Bundle.rar")

    assert_door_and_extract(
        storage,
        "Bundle.rar",
        "Bundle",
        {"README.txt": RAR_README_BYTES, "models/part.stl": RAR_STL_BYTES},
    )


# --- 2. a sized stem twin, for every format --------------------------------


def assert_stem_twin(root: Path, archive_rel: str) -> None:
    """Cell 2: the archive is provenance for its stem folder, and not a row."""
    scan = bundle_service.scan_bundles(root)
    stem = archive_service.twin_rel_for(archive_rel)
    keys = {candidate.key for candidate in scan.candidates}
    assert keys == {stem}, f"the archive is provenance, not a second row: {keys}"
    folder = scan.by_key[stem]
    assert folder.is_archive is False
    assert folder.archive_path == archive_rel
    assert refusal_rules(scan)[archive_rel] == bundle_service.REFUSAL_TWIN_CONSUMED


def test_a_sized_zip_stem_twin_is_twin_consumed(storage: Path) -> None:
    """Cell 2, `.zip`: the pairing the widening must keep, on the old container.

    Mutation: drop the size comparison and a folder whose files merely share names
    with the archive becomes its provenance.
    """
    archive = write_zip(
        storage / "Lantern.zip",
        [("README.txt", b"read me\n"), ("models/part.stl", STL_BYTES)],
    )
    write_twin(storage / "Lantern", archive_members(archive))

    assert_stem_twin(storage, "Lantern.zip")


@seven_zip_door
def test_a_sized_7z_stem_twin_is_twin_consumed(storage: Path) -> None:
    """Cell 2, `.7z`: a `.zip`-only twin filter would offer two rows for one thing.

    Mutation: keep the `.zip`-only twin filter and this folder and its archive both
    become rows, each with its own create.
    """
    archive = storage / "Lantern.7z"
    write_fixture(SEVEN_ZIP_FIXTURE, archive)
    write_twin(storage / "Lantern", archive_members(archive))

    assert_stem_twin(storage, "Lantern.7z")


@rar_door
def test_a_sized_rar_stem_twin_is_twin_consumed(storage: Path) -> None:
    """Cell 2, `.rar`: the stem route is the suffix vocabulary, not `.zip`'s.

    Mutation: compare a RAR archive against a folder by name alone and an unrelated
    folder that happens to share the stem consumes a provenance it never had.
    """
    archive = storage / "Lantern.rar"
    write_fixture(RAR_FIXTURE, archive)
    write_twin(storage / "Lantern", archive_members(archive))

    assert_stem_twin(storage, "Lantern.rar")


def test_a_sized_tar_stem_twin_is_twin_consumed(storage: Path) -> None:
    """Cell 2, `.tar`: a tar with no common wrapper root still pairs by its stem.

    Mutation: rely on the entry-root route alone and this tar (whose members are
    loose) becomes a row of its own beside its own extraction.
    """
    archive = write_tar(
        storage / "Lantern.tar",
        [("part.stl", STL_BYTES), ("preview.jpg", b"j" * 50)],
    )
    write_twin(storage / "Lantern", archive_members(archive))

    assert_stem_twin(storage, "Lantern.tar")


# --- 3. the entry-root route ------------------------------------------------


def test_a_tar_pairs_by_its_entry_root_and_the_folder_carries_the_wrapper(storage: Path) -> None:
    """Cell 3, `.tar`: one wrapper root pairs the archive with the folder NAMED after it.

    The archive is `Thing.tar`, its members all sit under `Wrapper/`, and a sibling
    directory `Wrapper` holds those members: the entry-root route pairs them even
    though no folder is named after the archive's stem.

    Mutation: pair per ENTRY instead of once for the whole archive and this archive
    attaches to anything holding `models/part.stl`.
    """
    write_tar(
        storage / "Thing.tar",
        [("Wrapper/README.txt", b"read me\n"), ("Wrapper/models/part.stl", STL_BYTES)],
    )
    write_twin(
        storage / "Wrapper",
        [("README.txt", 8), ("models/part.stl", len(STL_BYTES))],
    )

    scan = bundle_service.scan_bundles(storage)

    assert "Thing.tar" not in {candidate.key for candidate in scan.candidates}
    folder = scan.by_key["Wrapper"]
    assert folder.archive_path == "Thing.tar"
    assert folder.entry_root == "Wrapper"
    assert bundle_service.entry_root_verified(
        storage / "Thing.tar", "Wrapper", folder.files
    ) is True, "the pairing is verified against the row's own listing"
    assert refusal_rules(scan)["Thing.tar"] == bundle_service.REFUSAL_TWIN_CONSUMED


@seven_zip_door
def test_a_7z_with_a_loose_member_is_not_paired_by_a_partial_wrapper(storage: Path) -> None:
    """Cell 3, `.7z`: the fixture carries a loose `README.txt`, so no single wrapper.

    `common_entry_root` is None for this archive, and a directory named after its
    only directory member (`models`) must NOT become its provenance: a partial
    wrapper is not the archive's root. The archive stays a row.

    Mutation: derive the wrapper per entry (or from the first member) and this
    archive attaches to a folder holding one of its members while the rest of it
    lives nowhere.
    """
    archive = storage / "Thing.7z"
    write_fixture(SEVEN_ZIP_FIXTURE, archive)
    members = archive_members(archive)
    assert {path for path, _size in members} == {
        "README.txt",
        "__MACOSX/._part.stl",
        "models/part.stl",
    }
    assert proposal_engine.common_entry_root([path for path, _size in members]) is None, (
        "the fixture's loose README.txt is what makes the entry-root route decline"
    )
    write_twin(storage / "models", [("part.stl", 126)])

    scan = bundle_service.scan_bundles(storage)

    assert "Thing.7z" in {candidate.key for candidate in scan.candidates}, (
        "with no wrapper to pair, the archive is a row of its own"
    )
    assert all(
        candidate.archive_path != "Thing.7z" for candidate in scan.candidates
    ), "a partial wrapper must never be attached as this archive's twin"


@rar_door
def test_a_rar_with_a_loose_member_is_not_paired_by_a_partial_wrapper(storage: Path) -> None:
    """Cell 3, `.rar`: the same loose `README.txt`, so the same refusal to pair.

    `sample-rar5.rar` carries `README.txt` beside `models/part.stl`, so its
    `common_entry_root` is None exactly as the `.7z` fixture's is, and a directory
    named after its only directory member (`models`) must NOT become its provenance:
    a partial wrapper is not the archive's root. The archive stays a row.

    Mutation: accept a partial wrapper on the entry-root route and this `.rar`
    attaches to a folder holding one of its members while its README lives nowhere.
    """
    archive = storage / "Thing.rar"
    write_fixture(RAR_FIXTURE, archive)
    members = archive_members(archive)
    assert {path for path, _size in members} == {"README.txt", "models/part.stl"}
    assert proposal_engine.common_entry_root([path for path, _size in members]) is None, (
        "the fixture's loose README.txt is what makes the entry-root route decline"
    )
    write_twin(storage / "models", [("part.stl", len(RAR_STL_BYTES))])

    scan = bundle_service.scan_bundles(storage)

    assert "Thing.rar" in {candidate.key for candidate in scan.candidates}, (
        "with no wrapper to pair, the archive is a row of its own"
    )
    assert all(
        candidate.archive_path != "Thing.rar" for candidate in scan.candidates
    ), "a partial wrapper must never be attached as this archive's twin"


# --- 4. a directory row is untouched by the widening ----------------------


def test_a_directory_of_loose_models_is_a_normal_row_never_archive_only(storage: Path) -> None:
    """Cell 4: widening the archive class must not widen what a DIRECTORY row is.

    Mutation: classify a row by "holds a model" alone and this folder is offered an
    Extract door for a file that does not exist.
    """
    bundle = storage / "Whistle"
    (bundle / "models").mkdir(parents=True)
    (bundle / "README.txt").write_text("Whistle\n", encoding="utf-8")
    (bundle / "models" / "part.stl").write_bytes(STL_BYTES)
    (bundle / "models" / "spare.stl").write_bytes(STL_BYTES)

    candidates, _truncated = bundle_service.iter_bundle_candidates(storage)

    assert [candidate.key for candidate in candidates] == ["Whistle"]
    candidate = candidates[0]
    assert candidate.is_archive is False
    assert candidate.archive_path is None
    row = served_row("Whistle")
    assert row["blocked_reason"] != "archive_only", "a directory has no Extract door"
    assert row["status"] in {"blocked", "ready"}


# --- 5. a junk-only archive writes nothing ---------------------------------


def test_a_junk_only_zip_is_archive_leave_and_its_door_writes_nothing(
    storage: Path, scan_kicks: List[bool], recorded_audit: List[audit.Event]
) -> None:
    """Cell 5: an archive of OS metadata only is refused, never offered empty.

    Mutation: treat a junk-only archive as an empty one and the walk offers a row
    whose Extract writes nothing forever.
    """
    write_zip(
        storage / "Junk.zip",
        [("__MACOSX/._x.stl", b"junk"), (".DS_Store", b"junk")],
    )

    scan = bundle_service.scan_bundles(storage)
    assert "Junk.zip" not in {candidate.key for candidate in scan.candidates}
    assert refusal_rules(scan)["Junk.zip"] == bundle_service.REFUSAL_ARCHIVE_LEAVE

    plan = archive_service.plan_extraction("Junk.zip", None)
    assert plan.planned == ()
    assert {entry["path"] for entry in plan.excluded} == {"__MACOSX/._x.stl", ".DS_Store"}

    outcome = archive_service.extract_out("Junk.zip", None, ctx=CTX)
    assert (outcome.files, outcome.bytes, outcome.already_present, outcome.scan_started) == (
        0,
        0,
        False,
        False,
    )
    assert not (storage / "Junk").exists()
    assert files_under(storage) == ["Junk.zip"]
    assert scan_kicks == []
    assert recorded_audit == []


# --- 6. a junk-only SELECTION of a model-bearing archive -------------------


@seven_zip_door
def test_a_junk_only_selection_of_a_model_bearing_7z_writes_nothing(
    storage: Path, scan_kicks: List[bool], recorded_audit: List[audit.Event]
) -> None:
    """Cell 6: junk is classified before a byte moves, whatever was selected.

    Mutation: select what was asked and the single cruft member is extracted into a
    twin directory that holds nothing the library will register.
    """
    write_fixture(SEVEN_ZIP_FIXTURE, storage / "Bundle.7z")

    outcome = archive_service.extract_out("Bundle.7z", ["__MACOSX/._part.stl"], ctx=CTX)

    assert (outcome.files, outcome.bytes, outcome.already_present, outcome.scan_started) == (
        0,
        0,
        False,
        False,
    )
    assert not (storage / "Bundle").exists()
    assert files_under(storage) == ["Bundle.7z"]
    assert scan_kicks == []
    assert recorded_audit == []


# --- 7. no-backend is a fact about the HOST -------------------------------


def test_a_rar_without_its_only_backend_is_no_backend_and_the_door_names_bsdtar(
    storage: Path,
    monkeypatch: pytest.MonkeyPatch,
    scan_kicks: List[bool],
    recorded_audit: List[audit.Event],
) -> None:
    """Cell 7: a missing tool is `no-backend`, never `unreadable-archive`.

    Mutation: withhold the row as `unreadable-archive` and the operator is told the
    archive is broken when the truth is that this box lacks `bsdtar`.
    """
    write_fixture(RAR_FIXTURE, storage / "Bracket.rar")
    monkeypatch.setattr(proposal_engine, "_bsdtar_binary", lambda: None)
    proposal_engine.reset_backend_probe()

    scan = bundle_service.scan_bundles(storage)
    assert "Bracket.rar" not in {candidate.key for candidate in scan.candidates}
    rules = refusal_rules(scan)
    assert rules["Bracket.rar"] == bundle_service.REFUSAL_NO_BACKEND
    assert rules["Bracket.rar"] != bundle_service.REFUSAL_UNREADABLE_ARCHIVE

    expected = (
        ".rar archives cannot be extracted on this host: no installed backend can stream one "
        "(declared backends: bsdtar; missing: bsdtar)"
    )
    assert refuse(lambda: archive_service.plan_extraction("Bracket.rar", None)) == (415, expected)
    assert refuse(lambda: archive_service.extract_out("Bracket.rar", None, ctx=CTX)) == (
        415,
        expected,
    )
    assert files_under(storage) == ["Bracket.rar"]
    assert scan_kicks == []
    assert recorded_audit == []


# --- 8. a nested archive inside a folder row ------------------------------


def test_a_nested_tar_and_7z_inside_a_folder_row_are_members_never_rows(storage: Path) -> None:
    """Cell 8: an archive below a row is payload, whatever container it is.

    Mutation: scan nested archives through a `.zip`-only filter and these two become
    rows of their own while also being files of the bundle that holds them.
    """
    bundle = storage / "Clockwork"
    (bundle / "models").mkdir(parents=True)
    (bundle / "README.txt").write_text("Clockwork\n", encoding="utf-8")
    (bundle / "models" / "part.stl").write_bytes(STL_BYTES)
    write_tar(bundle / "Clockwork_v1.tar", [("inner/part.stl", STL_BYTES)])
    write_fixture(SEVEN_ZIP_FIXTURE, bundle / "Clockwork_v1.7z")

    scan = bundle_service.scan_bundles(storage)

    keys = {candidate.key for candidate in scan.candidates}
    assert keys == {"Clockwork"}, keys
    rules = refusal_rules(scan)
    for nested in ("Clockwork/Clockwork_v1.tar", "Clockwork/Clockwork_v1.7z"):
        assert rules[nested] == bundle_service.REFUSAL_NESTED_MEMBER, nested
        assert nested not in keys
        assert not [group for group in scan.duplicates if nested in group.paths], (
            "a nested member never forms a duplicate group"
        )


# --- 9. literal member names, through the door ----------------------------


@bsdtar_required
def test_literal_member_names_list_and_stream_their_own_bytes(storage: Path) -> None:
    """Cell 9: `a[1].stl` and `star*.txt` are names, not patterns.

    A tar holds all four members and the listing reports each real size; the bsdtar
    stream reader (driven directly, as `tests/test_archive_extract_seam.py` does)
    returns each member's OWN bytes.

    Mutation: pass the name straight after `--` and `a[1].stl` reads `a1.stl`'s
    bytes while every byte count still agrees.
    """
    write_tar(
        storage / "escape.tar",
        [
            ("a[1].stl", b"BRACKET"),
            ("a1.stl", b"PLAIN"),
            ("star*.txt", b"STAR"),
            ("starlight.txt", b"LIGHT"),
        ],
    )

    listed = {entry["path"]: entry["size"] for entry in zip_service.list_archive_entries(
        storage / "escape.tar"
    )}
    assert listed == {"a[1].stl": 7, "a1.stl": 5, "star*.txt": 4, "starlight.txt": 5}

    with proposal_engine._BsdtarStreamReader(
        str(storage / "escape.tar"), deadline=time.monotonic() + 120
    ) as reader:
        for name, expected in (
            ("a[1].stl", b"BRACKET"),
            ("a1.stl", b"PLAIN"),
            ("star*.txt", b"STAR"),
            ("starlight.txt", b"LIGHT"),
        ):
            member = next(item for item in reader.infolist() if item.filename == name)
            with reader.open(member) as stream:
                data = bytearray()
                while chunk := stream.read(4096):
                    data.extend(chunk)
            assert bytes(data) == expected, name


@bsdtar_required
def test_an_option_looking_member_is_refused_by_the_door_and_writes_no_twin(
    storage: Path, scan_kicks: List[bool], recorded_audit: List[audit.Event]
) -> None:
    """Cell 9, the other half: a member starting `-` is refused, by name, with nothing written.

    `.rar` is the container that streams through `bsdtar` here (a `.tar` reads
    through `tarfile`, where a leading dash is just a name), so the option rule is
    driven through the door that actually runs it.

    Mutation: hand the escaped name to the child anyway and `-rf.stl` is parsed as
    options, or accepted as a member that no listing ever promised.
    """
    from test_archive_readers import rar4_bytes

    (storage / "Bracket.rar").write_bytes(
        rar4_bytes([("README.txt", b"read me\n"), ("-rf.stl", STL_BYTES)])
    )

    status, detail = refuse(lambda: archive_service.extract_out("Bracket.rar", None, ctx=CTX))

    assert status == 400
    assert "-rf.stl" in detail, detail
    assert "looks like an option" in detail, detail
    assert not (storage / "Bracket").exists()
    assert files_under(storage) == ["Bracket.rar"]
    assert scan_kicks == []
    assert recorded_audit == []


# --- 10. the stale-cache witness -----------------------------------------


@rar_door
def test_a_cached_rar_candidate_is_not_a_door_once_the_backend_is_gone(
    storage: Path,
    monkeypatch: pytest.MonkeyPatch,
    scan_kicks: List[bool],
    recorded_audit: List[audit.Event],
) -> None:
    """Cell 10: a cached candidate is not a door; the door asks THIS host.

    The row was cached on a host that could stream a `.rar`. The streaming backend
    then disappears while the cache row stays visible, which is exactly the state
    the pass's fingerprint exists to catch. Both door halves must refuse, naming the
    format and the tool, and neither writes a file, records an audit row or starts
    a scan.

    Mutation: let the cache row authorize the extract and the operator gets a door
    that can never run, for as long as nobody re-runs the pass.
    """
    write_fixture(RAR_FIXTURE, storage / "Bracket.rar")
    assert proposal_engine.archive_extractable(".rar") is True, (
        "the cache row is written by a host that HAS the door"
    )
    decision = {
        "kind": "archive",
        "reading": "archive-project",
        "facts": None,
        "options": [],
        "candidate": {"key": "Bracket.rar", "rel": "Bracket.rar", "is_archive": True, "files": []},
    }
    with Session(engine) as session:
        curator_cache.upsert_measure(
            session, path="Bracket.rar", decision_json=json.dumps(decision)
        )
        session.commit()

    monkeypatch.setattr(proposal_engine, "_bsdtar_binary", lambda: None)
    proposal_engine.reset_backend_probe()

    expected = (
        ".rar archives cannot be extracted on this host: no installed backend can stream one "
        "(declared backends: bsdtar; missing: bsdtar)"
    )
    assert refuse(lambda: archive_service.plan_extraction("Bracket.rar", None)) == (415, expected)
    assert refuse(lambda: archive_service.extract_out("Bracket.rar", None, ctx=CTX)) == (
        415,
        expected,
    )
    with Session(engine) as session:
        cached = curator_cache.get_measure(session, "Bracket.rar")
        assert cached is not None and cached["decision_json"], "the cached row may remain visible"
        session.execute(text("DELETE FROM curator_measure WHERE path = 'Bracket.rar'"))
        session.commit()

    assert files_under(storage) == ["Bracket.rar"]
    assert scan_kicks == []
    assert recorded_audit == []


# --- 11. the alias controls ------------------------------------------------


def test_a_tgz_alias_plans_and_extracts_through_tarfile(storage: Path) -> None:
    """Cell 11: `.tgz` is the `tarfile` driver, not a second implementation.

    Mutation: dispatch `.tgz` by suffix with `r:gz` and a `.tar.bz2` named `.tgz`
    stops being readable by a driver that says it reads tar.
    """
    members = {"README.txt": b"read me\n", "models/part.stl": STL_BYTES}
    write_tar(storage / "Bundle.tgz", list(members.items()), mode="w:gz")

    plan = archive_service.plan_extraction("Bundle.tgz", None)
    assert plan.twin == "Bundle"
    assert {entry.entry for entry in plan.planned} == set(members)

    outcome = archive_service.extract_out("Bundle.tgz", None, ctx=CTX)
    assert outcome.files == 2
    for member, data in members.items():
        assert (storage / "Bundle" / member).read_bytes() == data


def test_a_plain_gz_is_unreadable_at_the_walk_and_both_door_halves(storage: Path) -> None:
    """Cell 11, the control: a single-file `.gz` is not an empty archive.

    Mutation: fall back to `gzip.open` (or read a `tarfile` failure as "no members")
    and this file becomes a row whose Extract promises nothing.
    """
    (storage / "notes.txt.gz").write_bytes(gzip.compress(b"just some text\n"))

    scan = bundle_service.scan_bundles(storage)
    assert "notes.txt.gz" not in {candidate.key for candidate in scan.candidates}
    assert refusal_rules(scan)["notes.txt.gz"] == bundle_service.REFUSAL_UNREADABLE_ARCHIVE

    plan_status, plan_detail = refuse(
        lambda: archive_service.plan_extraction("notes.txt.gz", None)
    )
    extract_status, extract_detail = refuse(
        lambda: archive_service.extract_out("notes.txt.gz", None, ctx=CTX)
    )
    assert (plan_status, extract_status) == (400, 400)
    for detail in (plan_detail, extract_detail):
        assert detail.startswith(".gz archive could not be read: unreadable"), detail
    assert not (storage / "notes.txt").exists()
    assert files_under(storage) == ["notes.txt.gz"]


# --- 12. sizes are real for every format ----------------------------------


def test_every_readable_format_reports_a_members_real_byte_size(storage: Path) -> None:
    """Cell 12: unknown sizes would falsify the review's sizes.

    For each format this host can read, the listing reports the true byte size of a
    known member - pinned against the bytes this test wrote (or against the fixture's
    documented member). A listing that says 0 or a compressed size is a red here.

    Mutation: parse `-tf` names alone and every `.7z`/`.rar` member's size is 0.
    """
    cases: dict = {}

    cases[".zip"] = (
        write_zip(storage / "sizes.zip", [("models/part.stl", STL_BYTES)]),
        "models/part.stl",
        len(STL_BYTES),
    )
    cases[".tar"] = (
        write_tar(storage / "sizes.tar", [("models/part.stl", STL_BYTES)]),
        "models/part.stl",
        len(STL_BYTES),
    )
    cases[".tgz"] = (
        write_tar(storage / "sizes.tgz", [("models/part.stl", STL_BYTES)], mode="w:gz"),
        "models/part.stl",
        len(STL_BYTES),
    )
    cases[".gz"] = (
        write_tar(storage / "sizes.gz", [("models/part.stl", STL_BYTES)], mode="w:gz"),
        "models/part.stl",
        len(STL_BYTES),
    )
    if proposal_engine.archive_extractable(".7z"):
        seven_zip = storage / "sizes.7z"
        write_fixture(SEVEN_ZIP_FIXTURE, seven_zip)
        cases[".7z"] = (seven_zip, "models/part.stl", 126)
    if proposal_engine.archive_extractable(".rar"):
        rar = storage / "sizes.rar"
        write_fixture(RAR_FIXTURE, rar)
        cases[".rar"] = (rar, "models/part.stl", len(RAR_STL_BYTES))

    assert {".zip", ".tar", ".tgz", ".gz"} <= set(cases)
    for suffix, (path, member, size) in cases.items():
        listed = {entry["path"]: entry["size"] for entry in zip_service.list_archive_entries(path)}
        assert listed[member] == size, f"{suffix}: {listed[member]} != {size}"
        assert len(seam_member_bytes(path, member)) == size, suffix
