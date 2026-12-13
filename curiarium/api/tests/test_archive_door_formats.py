"""The archive door's formats: every declared suffix this host can stream (Mf-cme8).

`archive_service` used to open with `zipfile.ZipFile`, so `.zip` was the only
container the library door could extract even though the engine read six. The door
now opens through `proposal_engine.open_archive_stream`, so these tests drive it
directly - `plan_extraction` and `extract_out`, a temp storage root, no app and no
HTTP - and pin what the widening is worth:

* a `.tar` and a `.rar` each get a door: the plan is produced and the bytes land
  under the twin, read one member at a time through the streaming seam;
* `.zip` is unchanged by construction - the same plan, the same bytes, and a
  corrupt one still answers the byte-identical `400 "Invalid zip file"`;
* the two 415s name what was actually checked (the declared vocabulary) and what
  this host is missing (the backend), and neither writes a file or starts a scan;
* an engine refusal mid-stream publishes NOTHING: no file, no staging residue, no
  audit row;
* the caps still bite on the bytes, not on a declaration a container can lie about.
"""

import io
import shutil
import tarfile
import zipfile
from pathlib import Path
from typing import Iterator, List

import pytest
from fastapi import HTTPException

import archive_service
import audit
import db
import entry_policy
import proposal_engine
import seams

FIXTURES = Path(__file__).parent / "fixtures" / "archives"
RAR_FIXTURE = FIXTURES / "sample-rar5.rar"
SEVEN_ZIP_FIXTURE = FIXTURES / "sample-7z.7z"

STL_BYTES = b"solid part\nendsolid part\n"

#: These tests need the one non-stdlib backend the door can have; a host without it
#: is an environment gap, and the no-backend tests below cover that host on purpose.
bsdtar_required = pytest.mark.skipif(
    proposal_engine._bsdtar_binary() is None,
    reason="bsdtar is not installed on this host",
)


@pytest.fixture(autouse=True)
def _forget_the_backend_probe() -> Iterator[None]:
    """Forget the cached `which` answer, so a monkeypatched host cannot leak out."""
    yield
    proposal_engine.reset_backend_probe()


@pytest.fixture()
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A temp storage root: every library path resolves inside it, nothing else."""
    root = tmp_path / "storage"
    root.mkdir()
    monkeypatch.setattr(db, "STORAGE", root)
    return root


@pytest.fixture()
def scans(monkeypatch: pytest.MonkeyPatch) -> List[bool]:
    """Record every scan kick instead of starting a walk over the temp root."""
    calls: List[bool] = []

    def _start_scan() -> bool:
        calls.append(True)
        return True

    monkeypatch.setattr(seams, "start_scan", _start_scan)
    return calls


@pytest.fixture(autouse=True)
def audit_rows(monkeypatch: pytest.MonkeyPatch) -> List[audit.Event]:
    """Record every audit row instead of writing one to a ledger no test migrated."""
    rows: List[audit.Event] = []
    monkeypatch.setattr(audit, "record", lambda *events, ctx: rows.extend(events))
    return rows


# A stand-in request context: `audit.record` is a recorder here, and a non-None
# context is what proves "this request recorded nothing" rather than "it asked not to".
CTX = object()


def write_tar(path: Path, members: List[tuple[str, bytes]]) -> Path:
    """A real uncompressed tar holding exactly these members, in order."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(path, "w") as archive:
        for name, data in members:
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return path


def write_zip(path: Path, members: List[tuple[str, bytes]]) -> Path:
    """A real zip holding exactly these members, in order."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as archive:
        for name, data in members:
            archive.writestr(name, data)
    return path


def files_under(root: Path) -> List[str]:
    """Every file under `root`, relative and sorted, for an exact-tree assertion."""
    return sorted(path.relative_to(root).as_posix() for path in root.rglob("*") if path.is_file())


def refusal(entry) -> tuple:
    """The `(status, detail)` one door call answered with."""
    with pytest.raises(HTTPException) as caught:
        entry()
    return caught.value.status_code, caught.value.detail


# --- 1. a `.tar` gets a door, end to end -----------------------------------


def test_a_tar_is_planned_and_extracted_into_its_twin(storage: Path, scans: List[bool]) -> None:
    """The seam reads a tar's listing and its members: the plan, the bytes, the no-op.

    Mutation: keep `zipfile.ZipFile` in `extract_out` and this door answers 400 for a
    format the engine has read since `Mf-s1e4`.
    """
    write_tar(storage / "Bundle.tar", [("models/part.stl", STL_BYTES), ("README.txt", b"notes\n")])

    plan = archive_service.plan_extraction("Bundle.tar", None)
    assert plan.twin == "Bundle"
    assert [entry.entry for entry in plan.planned] == ["models/part.stl", "README.txt"]
    assert [entry.rel_path for entry in plan.planned] == ["Bundle/models/part.stl", "Bundle/README.txt"]

    outcome = archive_service.extract_out("Bundle.tar", None, ctx=CTX)

    assert (outcome.files, outcome.bytes, outcome.already_present) == (2, len(STL_BYTES) + 6, False)
    assert files_under(storage) == ["Bundle.tar", "Bundle/README.txt", "Bundle/models/part.stl"]
    assert (storage / "Bundle/models/part.stl").read_bytes() == STL_BYTES
    assert (storage / "Bundle/README.txt").read_bytes() == b"notes\n"

    again = archive_service.extract_out("Bundle.tar", None, ctx=CTX)
    assert (again.files, again.bytes, again.already_present, again.scan_started) == (0, 0, True, False)


# --- 2. a `.rar` gets a door, through bsdtar -------------------------------


@bsdtar_required
def test_a_rar_is_planned_and_extracted_with_its_own_bytes(storage: Path, scans: List[bool]) -> None:
    """A RAR5 only `bsdtar` can read is planned and written, byte for byte.

    Mutation: route the extract through `_ArchiveHandle.read()` and the member is a
    whole-member allocation; route it through nothing and this door has no `.rar`.
    """
    shutil.copyfile(RAR_FIXTURE, storage / "Parts.rar")

    plan = archive_service.plan_extraction("Parts.rar", None)
    assert sorted(entry.entry for entry in plan.planned) == ["README.txt", "models/part.stl"]

    outcome = archive_service.extract_out("Parts.rar", None, ctx=CTX)

    assert outcome.files == 2
    written = (storage / "Parts/models/part.stl").read_bytes()
    assert written.startswith(b"solid p"), written
    assert (storage / "Parts/README.txt").read_bytes() == b"Created by Fixture Maker.\n"


# --- 3. `.zip` is unchanged by construction --------------------------------


def test_a_zip_plans_and_extracts_exactly_as_before(storage: Path, scans: List[bool]) -> None:
    """The zip door's plan and bytes did not move when the door widened."""
    write_zip(storage / "Bundle.zip", [("models/part.stl", STL_BYTES), ("README.txt", b"notes\n")])

    plan = archive_service.plan_extraction("Bundle.zip", None)
    assert [entry.entry for entry in plan.planned] == ["models/part.stl", "README.txt"]

    outcome = archive_service.extract_out("Bundle.zip", None, ctx=CTX)

    assert (outcome.files, outcome.bytes) == (2, len(STL_BYTES) + 6)
    assert (storage / "Bundle/models/part.stl").read_bytes() == STL_BYTES
    assert files_under(storage) == ["Bundle.zip", "Bundle/README.txt", "Bundle/models/part.stl"]


def test_a_corrupt_zip_is_the_byte_identical_400_from_both_halves(storage: Path, scans: List[bool]) -> None:
    """`BadZipFile` is not translated: both halves say `400 "Invalid zip file"`.

    Mutation: catch it as an `ArchiveReadError` and the string the zip-import route
    has always answered with becomes ".zip archive could not be read: unreadable".
    """
    (storage / "Broken.zip").write_bytes(b"not a zip at all")

    assert refusal(lambda: archive_service.plan_extraction("Broken.zip", None)) == (400, "Invalid zip file")
    assert refusal(lambda: archive_service.extract_out("Broken.zip", None, ctx=CTX)) == (400, "Invalid zip file")
    assert not (storage / "Broken").exists()
    assert scans == []


# --- 4. a suffix outside the declared vocabulary ---------------------------


def test_a_non_archive_suffix_is_refused_by_the_declared_vocabulary(storage: Path) -> None:
    """The 415 names the check it makes - the declared formats - not "a zip".

    Mutation: keep the old sentence and it claims this door checked for a zip, which
    it has not done since `.7z`/`.rar`/`.tar` arrived.
    """
    (storage / "README.md").write_text("not an archive", encoding="utf-8")

    assert refusal(lambda: archive_service.plan_extraction("README.md", None)) == (
        415,
        "Library file is not an archive this door extracts: .md is not one of the 6 declared archive formats",
    )
    assert refusal(lambda: archive_service.extract_out("README.md", None, ctx=CTX)) == (
        415,
        "Library file is not an archive this door extracts: .md is not one of the 6 declared archive formats",
    )


# --- 5. a declared format this host cannot stream --------------------------


def test_a_declared_suffix_without_a_streaming_backend_names_the_missing_tool(
    storage: Path, monkeypatch: pytest.MonkeyPatch, scans: List[bool], audit_rows: List[audit.Event]
) -> None:
    """A host without `bsdtar` refuses a `.rar` with a 415 naming the format AND the tool.

    The sentence names what is genuinely ABSENT, per declared backend: a `.rar`
    declares only `bsdtar`, and a `.7z` on a host with `py7zr` names `bsdtar` alone
    - `py7zr` is installed and merely cannot stream, so calling it missing would
    send the operator to reinstall a package they already have.

    Mutation: report "not a zip" (or a bare 415) for a declared-but-unstreamable
    format and an operator has nothing to install; report the whole declared list
    and the one name that would help is buried among ones that are already there.
    """
    (storage / "Parts.rar").write_bytes(RAR_FIXTURE.read_bytes())
    monkeypatch.setattr(proposal_engine, "_bsdtar_binary", lambda: None)
    proposal_engine.reset_backend_probe()

    expected = (
        ".rar archives cannot be extracted on this host: no installed backend can stream one "
        "(declared backends: bsdtar; missing: bsdtar)"
    )

    assert refusal(lambda: archive_service.plan_extraction("Parts.rar", None)) == (415, expected)
    assert refusal(lambda: archive_service.extract_out("Parts.rar", None, ctx=CTX)) == (415, expected)
    assert not (storage / "Parts").exists()
    assert scans == []
    assert audit_rows == []

    # The other half: `py7zr` is PRESENT, so it is not the thing to install.
    monkeypatch.setattr(proposal_engine, "_py7zr_available", lambda: True)
    shutil.copyfile(SEVEN_ZIP_FIXTURE, storage / "Parts.7z")

    assert proposal_engine.archive_peekable(".7z") is True, (
        "py7zr lists the container, which is why it is not missing"
    )
    seven_zip_expected = (
        ".7z archives cannot be extracted on this host: no installed backend can stream one "
        "(declared backends: bsdtar, py7zr; missing: bsdtar)"
    )
    assert refusal(lambda: archive_service.plan_extraction("Parts.7z", None)) == (
        415,
        seven_zip_expected,
    )
    assert refusal(lambda: archive_service.extract_out("Parts.7z", None, ctx=CTX)) == (
        415,
        seven_zip_expected,
    )
    assert not (storage / "Parts").exists()
    assert scans == []
    assert audit_rows == []


def _raise_no_backend(path: str) -> None:
    """What `open_archive_stream` raises when this host has no streaming reader."""
    raise proposal_engine.ArchiveReadError("no-backend", f"no streaming reader for {Path(path).suffix}")


def test_a_backend_that_vanished_before_the_open_is_a_400_naming_the_tool(
    storage: Path, monkeypatch: pytest.MonkeyPatch, scans: List[bool]
) -> None:
    """The `no-backend` mapping: the format, the engine's reason word, and the tool.

    A host can lose a package between `source_archive`'s probe and the open, so the
    engine's refusal has to be a 400 an operator can act on rather than a 500.
    Mutation: map `ArchiveReadError` to 500, or drop the backend names, and the one
    thing to install is missing from the only sentence that mentions it.
    """
    (storage / "Parts.rar").write_bytes(RAR_FIXTURE.read_bytes())
    monkeypatch.setattr(proposal_engine, "_bsdtar_binary", lambda: None)
    proposal_engine.reset_backend_probe()
    # The door's own probe says yes; the engine's open says the backend is gone.
    monkeypatch.setattr(proposal_engine, "archive_extractable", lambda ext: True)
    monkeypatch.setattr(
        proposal_engine, "open_archive_stream", lambda path, deadline=None: _raise_no_backend(path)
    )

    expected = (
        ".rar archive could not be read: no-backend (no streaming reader for .rar)"
        "; this host has no backend that can stream one (declared backends: bsdtar; missing: bsdtar)"
    )
    assert refusal(lambda: archive_service.plan_extraction("Parts.rar", None)) == (400, expected)
    assert refusal(lambda: archive_service.extract_out("Parts.rar", None, ctx=CTX)) == (400, expected)
    assert not (storage / "Parts").exists()
    assert scans == []


# --- 6. a junk-only selection writes nothing -------------------------------


def test_a_junk_only_tar_plans_nothing_and_writes_nothing(
    storage: Path, scans: List[bool], audit_rows: List[audit.Event]
) -> None:
    """Junk is classified before a byte moves, whatever container it arrived in."""
    write_tar(storage / "Junk.tar", [("__MACOSX/._x.stl", b"junk"), (".DS_Store", b"junk")])

    plan = archive_service.plan_extraction("Junk.tar", None)
    assert plan.planned == ()
    assert {entry["path"] for entry in plan.excluded} == {"__MACOSX/._x.stl", ".DS_Store"}

    outcome = archive_service.extract_out("Junk.tar", None, ctx=CTX)

    assert (outcome.files, outcome.bytes, outcome.already_present, outcome.scan_started) == (0, 0, False, False)
    assert not (storage / "Junk").exists()
    assert scans == []
    assert audit_rows == []


# --- 7. a mid-stream engine failure publishes nothing ----------------------


class _FakeMember:
    """One member, shaped exactly as `entry_policy.ArchiveMember` asks."""

    def __init__(self, filename: str, file_size: int) -> None:
        self.filename = filename
        self.file_size = file_size

    def is_dir(self) -> bool:
        return False


class _FailingStream:
    """A member stream that prints a few bytes and then dies, as a killed child does."""

    def __init__(self) -> None:
        self.reads = 0

    def read(self, _size: int) -> bytes:
        self.reads += 1
        if self.reads == 1:
            return b"solid p\n"
        raise proposal_engine.ArchiveReadError("unreadable", "the bsdtar child was killed")

    def __enter__(self) -> "_FailingStream":
        return self

    def __exit__(self, exc_type, exc, traceback) -> bool:
        return False


class _FailingReader:
    """A reader whose listing is plausible and whose second read never comes."""

    def __init__(self) -> None:
        self.member = _FakeMember("models/part.stl", len(b"solid p\n") * 4)

    def infolist(self) -> List[_FakeMember]:
        return [self.member]

    def open(self, member: _FakeMember) -> _FailingStream:
        return _FailingStream()

    def close(self) -> None:
        return None

    def __enter__(self) -> "_FailingReader":
        return self

    def __exit__(self, exc_type, exc, traceback) -> bool:
        return False


def test_an_engine_failure_mid_stream_publishes_nothing(
    storage: Path, monkeypatch: pytest.MonkeyPatch, scans: List[bool], audit_rows: List[audit.Event]
) -> None:
    """A killed backend after the first chunk is a 400 with no file, no residue, no row.

    Mutation: catch `ArchiveReadError` around the listing only, and a half-written
    twin is published by a request that failed.
    """
    (storage / "Doomed.tar").write_bytes(b"tar bytes the fake reader never parses")
    monkeypatch.setattr(
        proposal_engine, "open_archive_stream", lambda path, deadline=None: _FailingReader()
    )

    assert refusal(lambda: archive_service.extract_out("Doomed.tar", None, ctx=CTX)) == (
        400,
        ".tar archive could not be read: unreadable (the bsdtar child was killed)",
    )
    assert not (storage / "Doomed").exists()
    assert [path.name for path in storage.iterdir() if path.name.startswith(".")] == [], "no staging residue"
    assert scans == []
    assert audit_rows == []


# --- 8. the caps still bite on the streamed bytes --------------------------


def test_a_declared_oversize_tar_member_is_refused_by_the_preflight(
    storage: Path, monkeypatch: pytest.MonkeyPatch, scans: List[bool]
) -> None:
    """A member that DECLARES more than the per-file limit never reaches staging.

    The limit is shrunk here because the live one is 512 MiB; the preflight that
    reads it is the production one.
    """
    monkeypatch.setattr(entry_policy, "IMPORT_MAX_BYTES", 64)
    write_tar(storage / "Huge.tar", [("models/part.stl", b"x" * 65)])

    expected = (
        "Selected archive entries declare more than the per-file limit of 64 bytes (IMPORT_MAX_MB): "
        "models/part.stl"
    )
    assert refusal(lambda: archive_service.plan_extraction("Huge.tar", None)) == (413, expected)
    assert refusal(lambda: archive_service.extract_out("Huge.tar", None, ctx=CTX)) == (413, expected)
    assert not (storage / "Huge").exists()
    assert scans == []


class _LyingStream:
    """A stream that emits what it was given, whatever the member declared."""

    def __init__(self, chunks: List[bytes]) -> None:
        self.chunks = list(chunks)

    def read(self, _size: int) -> bytes:
        return self.chunks.pop(0) if self.chunks else b""

    def __enter__(self) -> "_LyingStream":
        return self

    def __exit__(self, exc_type, exc, traceback) -> bool:
        return False


class _LyingReader:
    """A reader whose member declares `declared` bytes and streams `chunks` instead."""

    def __init__(self, declared: int, chunks: List[bytes]) -> None:
        self.member = _FakeMember("models/part.stl", declared)
        self.chunks = chunks

    def infolist(self) -> List[_FakeMember]:
        return [self.member]

    def open(self, member: _FakeMember) -> _LyingStream:
        return _LyingStream(self.chunks)

    def close(self) -> None:
        return None

    def __enter__(self) -> "_LyingReader":
        return self

    def __exit__(self, exc_type, exc, traceback) -> bool:
        return False


def test_the_caps_bite_on_a_lying_declaration(
    storage: Path, monkeypatch: pytest.MonkeyPatch, scans: List[bool], audit_rows: List[audit.Event]
) -> None:
    """A member that declares four bytes and streams sixty-four is still refused.

    The declaration is metadata a crafted container can lie about, so both caps are
    re-checked against the bytes as they arrive - and a refusal publishes nothing.
    """
    (storage / "Liar.tar").write_bytes(b"bytes the fake reader never parses")
    monkeypatch.setattr(entry_policy, "IMPORT_MAX_BYTES", 32)

    monkeypatch.setattr(
        proposal_engine, "open_archive_stream", lambda path, deadline=None: _LyingReader(4, [b"y" * 40])
    )
    assert refusal(lambda: archive_service.extract_out("Liar.tar", None, ctx=CTX)) == (
        413,
        "'models/part.stl' expands beyond the per-file limit of 32 bytes (IMPORT_MAX_MB)",
    )
    assert not (storage / "Liar").exists()
    assert [path.name for path in storage.iterdir() if path.name.startswith(".")] == []
    assert scans == []

    monkeypatch.setattr(entry_policy, "IMPORT_MAX_BYTES", 64)
    monkeypatch.setattr(entry_policy, "IMPORT_ZIP_MAX_BYTES", 32)
    monkeypatch.setattr(
        proposal_engine, "open_archive_stream", lambda path, deadline=None: _LyingReader(4, [b"y" * 40])
    )
    assert refusal(lambda: archive_service.extract_out("Liar.tar", None, ctx=CTX)) == (
        413,
        "Selected archive entries expand beyond 40 bytes; the limit is 32 bytes (IMPORT_ZIP_MAX_MB)",
    )
    assert not (storage / "Liar").exists()
    assert scans == []
    assert audit_rows == []


# --- the module's own constants -------------------------------------------


def test_the_door_extracts_the_declared_archive_vocabulary() -> None:
    """The door's suffix set is the engine's projection, not a second `.zip` literal."""
    assert archive_service.ARCHIVE_SUFFIXES == proposal_engine.ARCHIVE_EXTS
    assert ".zip" in archive_service.ARCHIVE_SUFFIXES
    assert {".7z", ".gz", ".rar", ".tar", ".tgz"} <= archive_service.ARCHIVE_SUFFIXES
