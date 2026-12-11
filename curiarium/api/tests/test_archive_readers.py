"""One reader seam for every archive format the engine can name (Mf-s1e4).

Before this ticket the engine could open a `.zip` and nothing else: a `.7z`, `.rar` or
`.tar` row reported `models: 0` and `format-unread`. These tests build each container
from bytes we control and assert the ENGINE's answers against it - the census, the
measurement and the harvest all derive from `open_archive()`, so a regression in one
backend is visible through the same three doors.

The RAR fixtures are synthesised here. `unrar`, WinRAR and 7-Zip are never invoked,
and the checked-in `fixtures/archives/sample-rar5.rar` is the output of the helper in
this module (see that directory's README). A 7z is built at test time with `py7zr`
when it is installed.
"""

import struct
import tarfile
import time
import zipfile
import zlib
from pathlib import Path

import pytest

import proposal_engine as engine

FIXTURES = Path(__file__).parent / "fixtures" / "archives"
RAR5_FIXTURE = FIXTURES / "sample-rar5.rar"

#: THIS library's vocabulary, as the engine takes it (`Mf-im8f`). The engine knows
#: how to look; which makers a library has is its operator's data, so a document
#: can only name a `declared` maker when the caller hands the confirmed rows in.
LIBRARY = engine.LibraryVocabulary(makers={"grimhollow forge": "Grimhollow Forge"})

#: These tests read through `bsdtar`; a host without it is an environment gap, not a
#: bug, and the no-backend test below covers the honest answer for that host.
bsdtar_required = pytest.mark.skipif(
    engine._bsdtar_binary() is None,
    reason="these archives are read through bsdtar, which this host does not ship (Mf-s1e4)",
)


# --- our own RAR encoders (proved against bsdtar 3.8.11) --------------------


def vint(n: int) -> bytes:
    """A RAR5 variable-length integer."""
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)


def _rar5_block(body: bytes) -> bytes:
    size = vint(len(body))
    return struct.pack("<I", zlib.crc32(size + body) & 0xFFFFFFFF) + size + body


def rar5_bytes(files: list[tuple[str, bytes]]) -> bytes:
    """A stored (uncompressed) RAR5 container holding `files`."""
    out = bytearray(b"Rar!\x1a\x07\x01\x00")
    out += _rar5_block(vint(1) + vint(0) + vint(0))  # main header
    for name, data in files:
        name_bytes = name.encode()
        body = (
            vint(2) + vint(0x02) + vint(len(data))  # file header, data present, size
            + vint(0x04) + vint(len(data)) + vint(0o100644)  # CRC32 flag, unp size, attrs
            + struct.pack("<I", zlib.crc32(data) & 0xFFFFFFFF)
            + vint(0) + vint(1) + vint(len(name_bytes)) + name_bytes
        )
        out += _rar5_block(body) + data
    out += _rar5_block(vint(5) + vint(0) + vint(0))  # end of archive
    return bytes(out)


def rar4_bytes(files: list[tuple[str, bytes]]) -> bytes:
    """A stored (uncompressed) RAR4 container holding `files`."""
    out = bytearray(b"Rar!\x1a\x07\x00")
    main = struct.pack("<BHHHI", 0x73, 0x0000, 13, 0, 0)
    out += struct.pack("<H", zlib.crc32(main) & 0xFFFF) + main
    for name, data in files:
        name_bytes = name.encode()
        head_size = 2 + 1 + 2 + 2 + (4 + 4 + 1 + 4 + 4 + 1 + 1 + 2 + 4) + len(name_bytes)
        header = (
            struct.pack("<BHH", 0x74, 0x0000, head_size)
            + struct.pack("<IIB", len(data), len(data), 2)  # unp size, size, host_os=Unix
            + struct.pack("<I", zlib.crc32(data) & 0xFFFFFFFF)
            + struct.pack("<I", 0)
            + struct.pack("<BBH", 20, 0x30, len(name_bytes))
            + struct.pack("<I", 0o100644)
            + name_bytes
        )
        out += struct.pack("<H", zlib.crc32(header) & 0xFFFF) + header + data
    end = struct.pack("<BHH", 0x7B, 0x4000, 7)
    out += struct.pack("<H", zlib.crc32(end) & 0xFFFF) + end
    return bytes(out)


RAR4_FILES = [
    ("README.txt", b"Created by Fixture Maker.\n"),
    ("models/part.stl", b"solid p\nendsolid p\n"),
]
RAR5_FILES = [
    ("README.txt", b"Created by Fixture Maker.\n"),
    ("models/part.stl", b"solid p\nendsolid p\n"),
]


# --- fixture builders ------------------------------------------------------


def make_7z(path: Path, files: list[tuple[str, bytes]]) -> Path:
    """Build a real `.7z` with py7zr, or skip the calling test."""
    py7zr = pytest.importorskip("py7zr", reason="building a .7z needs py7zr")
    path.parent.mkdir(parents=True, exist_ok=True)
    with py7zr.SevenZipFile(str(path), "w") as archive:
        for name, data in files:
            archive.writestr(data, name)
    return path


def make_zip(path: Path, files: list[tuple[str, bytes]]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as archive:
        for name, data in files:
            archive.writestr(name, data)
    return path


# --- the four containers the engine can open -------------------------------


@bsdtar_required
def test_a_7z_yields_documents_and_models(tmp_path: Path) -> None:
    """A `.7z` is counted, measured and harvested through the one reader seam.

    Mutation: gate the census on a `.zip` suffix and a 7z row reports `models: 0`
    without ever asking the host whether it has a reader for it.
    """
    path = make_7z(tmp_path / "x.7z", [
        ("README.txt", b"Created by Test Maker.\nA Grimhollow Forge kit.\n"),
        ("one.stl", b"solid one\n"),
        ("two.stl", b"solid two\n"),
        ("three.stl", b"solid three\n"),
    ])

    facts = engine.measure_archive(str(path), "x.7z")
    assert facts.models == 3
    assert len(facts.entries) >= 4

    census = engine.archive_census(str(path))
    assert census is not None
    assert census["members"]["models"] == 3
    assert census["read"] == [".7z"]
    assert census["unread"] == []

    harvest = engine.harvest_documents(str(path), {}, library=LIBRARY)
    block = harvest["per_archive"]["x.7z"]
    assert block["backend"] == "bsdtar"
    assert block["models"] == 3
    assert block["read"]
    read = [doc for doc in harvest["documents"] if doc["read"]]
    assert len(read) == 1
    assert read[0]["member"] == "README.txt"
    # "Test Maker" is not a CONFIRMED maker for this library, so it appears in
    # `unlisted`; the document also names the confirmed one, which is what the
    # `declared` list must carry.
    assert harvest["makers"]["declared"], harvest["makers"]
    assert "Grimhollow Forge" in [item["maker"] for item in harvest["makers"]["declared"]]
    assert "Test Maker" in [item["name"] for item in harvest["makers"]["unlisted"]]


@bsdtar_required
def test_a_rar4_fixture_yields_documents_and_models(tmp_path: Path) -> None:
    """A synthesised RAR4 (main header + file header with CRC32s) reads as an archive.

    Mutation: drop `.rar` from `READER_CAPABILITY` and a RAR row is `format-unread`
    again even though the host's bsdtar opens it.
    """
    path = tmp_path / "sample-rar4.rar"
    path.write_bytes(rar4_bytes(RAR4_FILES))

    handle = engine.open_archive(str(path))
    try:
        assert handle.backend == "bsdtar"
        assert {member.filename for member in handle.members()} == {"README.txt", "models/part.stl"}
    finally:
        handle.close()

    facts = engine.measure_archive(str(path), path.name)
    assert facts.models >= 1

    harvest = engine.harvest_documents(str(path), {})
    block = harvest["per_archive"][path.name]
    assert block["status"] == "ok"
    assert block["models"] == 1
    assert any(doc["read"] and doc["member"] == "README.txt" for doc in harvest["documents"])


@bsdtar_required
def test_a_rar5_fixture_yields_documents_and_models() -> None:
    """The checked-in RAR5 binary reads in place: it is ours, and bsdtar accepts it.

    Mutation: check in an extractor-produced RAR (a licence question and an opaque
    blob) or let the RAR5 path rot and this fixture stops being evidence.
    """
    assert RAR5_FIXTURE.is_file(), f"the RAR5 fixture is missing from {FIXTURES}"

    handle = engine.open_archive(str(RAR5_FIXTURE))
    try:
        assert handle.backend == "bsdtar"
        assert {member.filename for member in handle.members()} == {"README.txt", "models/part.stl"}
    finally:
        handle.close()

    facts = engine.measure_archive(str(RAR5_FIXTURE), RAR5_FIXTURE.name)
    assert facts.models >= 1

    harvest = engine.harvest_documents(str(RAR5_FIXTURE), {})
    block = harvest["per_archive"][RAR5_FIXTURE.name]
    assert block["status"] == "ok"
    assert block["models"] == 1
    assert any(doc["read"] and doc["member"] == "README.txt" for doc in harvest["documents"])


def test_a_tar_yields_documents_and_models(tmp_path: Path) -> None:
    """`tarfile` is the tar backend, and it reads the listing and a member with no binary.

    Mutation: route `.tar` through bsdtar and a host without it loses a format the
    stdlib could always have read.
    """
    source = tmp_path / "src"

    def write(rel: str, data: bytes) -> None:
        (source / rel).parent.mkdir(parents=True, exist_ok=True)
        (source / rel).write_bytes(data)

    write("README.txt", b"Created by Test Maker.\nA Grimhollow Forge kit.\n")
    write("one.stl", b"solid one\n")
    write("two.stl", b"solid two\n")
    path = tmp_path / "x.tar"
    with tarfile.open(path, "w") as archive:
        for name in ("README.txt", "one.stl", "two.stl"):
            archive.add(source / name, arcname=name)

    facts = engine.measure_archive(str(path), "x.tar")
    assert facts.models == 2

    census = engine.archive_census(str(path))
    assert census is not None
    assert census["read"] == [".tar"]
    assert census["unread"] == []
    assert census["members"]["models"] == 2

    harvest = engine.harvest_documents(str(path), {})
    assert harvest["per_archive"]["x.tar"]["backend"] == "tarfile"
    assert harvest["per_archive"]["x.tar"]["models"] == 2
    assert any(doc["read"] and doc["member"] == "README.txt" for doc in harvest["documents"])


# --- failure is recorded, never hidden as emptiness ------------------------


def test_a_truncated_archive_is_recorded_unreadable_not_empty(tmp_path: Path) -> None:
    """A corrupt container keeps its archive count and states why it could not be read.

    Mutation: drop the `unread` list and a 160 GB download that failed halfway reads
    as an archive holding nothing - the census's most dangerous lie.
    """
    path = make_7z(tmp_path / "broken.7z", [("README.txt", b"Created by Test Maker.\n")])
    path.write_bytes(path.read_bytes()[:40])

    census = engine.archive_census(str(path))
    assert census is not None
    assert all(count == 0 for count in census["members"].values())
    assert census["unread"], "an unreadable archive must never be reported as empty"
    assert census["unread"][0]["reason"] in {"unreadable", "time-budget"}

    harvest = engine.harvest_documents(str(path), {})
    block = harvest["per_archive"]["broken.7z"]
    assert block["status"] in {"unreadable", "time-budget"}
    assert block["stamped"] is True
    assert not [doc for doc in harvest["documents"] if doc["read"]]


def test_an_encrypted_7z_records_encrypted(tmp_path: Path) -> None:
    """A password failure is its own reason, and it never raises out of a harvest.

    bsdtar lists the names of an AES 7z but refuses the bytes; py7zr (the fallback)
    raises `PasswordRequired`. Either way the member is `skipped: "encrypted"`.

    Mutation: map every failure to `unreadable` and an operator cannot tell a corrupt
    download from one that needs a password.
    """
    py7zr = pytest.importorskip("py7zr", reason="building an encrypted .7z needs py7zr")
    path = tmp_path / "secret.7z"
    with py7zr.SevenZipFile(str(path), "w", password="secret") as archive:
        archive.writestr(b"Created by Secret Maker.\n", "README.txt")

    harvest = engine.harvest_documents(str(path), {})
    block = harvest["per_archive"]["secret.7z"]
    documents = [doc for doc in harvest["documents"] if doc["member"] == "README.txt"]
    member_skipped = documents[0]["skipped"] if documents else None
    assert member_skipped == "encrypted" or block["skipped"]["encrypted"] >= 1, (
        "an encrypted member must be recorded as encrypted, never read as text"
    )
    assert not [doc for doc in harvest["documents"] if doc["read"]]


def test_no_backend_is_not_stamped_and_counted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A host with no reader for a format records `no-backend` and retries next pass.

    Mutation: stamp `read_at` for an archive nobody could open and the next pass
    treats the absence of a reader as a completed peek.

    The 7z is built BEFORE the patch, because building it needs the reader the patch
    removes.
    """
    path = make_7z(tmp_path / "x.7z", [("README.txt", b"Created by Test Maker.\n")])
    monkeypatch.setattr(engine, "_bsdtar_binary", lambda: None)
    monkeypatch.setattr(engine, "_py7zr_available", lambda: False)

    harvest = engine.harvest_documents(str(tmp_path), {})
    block = harvest["per_archive"]["x.7z"]
    assert block["status"] == "no-backend"
    assert block["stamped"] is False
    assert harvest["backend_missing"] == 1

    census = engine.archive_census(str(path))
    assert census is not None
    assert census["read"] == []
    assert census["unread"] == [{"format": ".7z", "archives": 1, "reason": "no-backend"}]


# --- only the name set is opened, and the cache key knows it ---------------


def test_only_opens_the_named_archives(tmp_path: Path) -> None:
    """`only` narrows the harvest to exactly the archives a caller names.

    Mutation: ignore `only` and a reader bump that should re-read one `.7z` re-reads
    the row's forty unchanged `.zip`s too.
    """
    folder = tmp_path / "drop"
    make_zip(folder / "a.zip", [("README.txt", b"Created by Zip Maker.\n")])
    b7z = make_7z(folder / "b.7z", [("README.txt", b"Created by Seven Maker.\n")])

    harvest = engine.harvest_documents(str(folder), {}, only=frozenset({str(b7z)}))
    assert set(harvest["per_archive"]) == {"b.7z"}
    assert harvest["archives"] == 1
    assert not [doc for doc in harvest["documents"] if doc["archive"] == "a.zip"]


def test_the_cache_key_includes_only(tmp_path: Path) -> None:
    """A partial harvest is a different question, so it cannot reuse a full answer.

    Mutation: key only on the path and a cached full harvest is served for a
    one-archive question, reporting every archive it never opened as empty.
    """
    folder = tmp_path / "drop"
    make_zip(folder / "a.zip", [("README.txt", b"x\n")])
    b7z = make_7z(folder / "b.7z", [("README.txt", b"y\n")])

    assert engine._cache_key(str(folder), None) != engine._cache_key(
        str(folder), frozenset({str(b7z)})
    )


# --- the answers a backend actually gives ----------------------------------


@bsdtar_required
def test_a_bsdtar_member_size_is_reported(tmp_path: Path) -> None:
    """`bsdtar -tf` states no size, so the record carries the bytes actually read.

    Mutation: keep the declared 0 for a bsdtar member and the pass's byte budget
    believes it read nothing while holding the document in memory.
    """
    text = b"Created by Fixture Maker.\n"
    path = tmp_path / "sample.rar"
    path.write_bytes(rar4_bytes([("README.txt", text)]))

    harvest = engine.harvest_documents(str(path), {})
    read = [doc for doc in harvest["documents"] if doc["read"]]
    assert len(read) == 1
    assert read[0]["bytes"] == len(text) > 0


def test_nested_inspection_stays_zip_only(tmp_path: Path) -> None:
    """A nested zip is inspected; a nested 7z is opaque `others`, by design.

    Mutation: recurse into a nested `.7z` and the outer read needs a second deadline,
    a second byte budget and a second spill decision inside a member read.
    """
    inner_zip = make_zip(tmp_path / "inner.zip", [("one.stl", b"solid\n"), ("two.stl", b"solid\n")])
    outer_zip = tmp_path / "outer.zip"
    with zipfile.ZipFile(outer_zip, "w") as archive:
        archive.writestr("inner.zip", inner_zip.read_bytes())

    facts = engine.measure_archive(str(outer_zip), "outer.zip")
    assert facts.models == 2, "one level of zip-of-zip is still ONE product"

    inner_7z = make_7z(tmp_path / "inner.7z", [("one.stl", b"solid\n"), ("two.stl", b"solid\n")])
    outer_7z_zip = tmp_path / "outer-7z.zip"
    with zipfile.ZipFile(outer_7z_zip, "w") as archive:
        archive.writestr("inner.7z", inner_7z.read_bytes())

    facts = engine.measure_archive(str(outer_7z_zip), "outer-7z.zip")
    assert facts.models == 0, "a nested 7z is opaque, deliberately not inspected"
    assert facts.others >= 1


@bsdtar_required
def test_a_bsdtar_deadline_is_killable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A backend that hangs is killed at the deadline instead of pinning a pass.

    The fake binary sleeps forever and prints nothing, so the kill has to be driven by
    readiness (the select over stdout), not by the loop's next iteration.

    Mutation: `subprocess.run(..., capture_output=True)` with no timeout and one
    crafted container stops the whole nightly pass.
    """
    script = tmp_path / "bsdtar"
    script.write_text("#!/bin/sh\nsleep 60\n")
    script.chmod(0o755)
    monkeypatch.setattr(engine, "_bsdtar_binary", lambda: str(script))
    monkeypatch.setattr(engine, "PLACEMENT_ARCHIVE_TIME_SECONDS", 0.3)

    target = tmp_path / "anything.7z"
    target.write_bytes(b"not really a 7z")
    started = time.monotonic()
    with pytest.raises(engine.ArchiveReadError) as caught:
        engine.open_archive(str(target))
    elapsed = time.monotonic() - started

    assert caught.value.reason == "time-budget"
    assert elapsed < 10, "the deadline must kill the child, not wait for it"


def test_a_member_name_with_spaces_is_read(tmp_path: Path) -> None:
    """A member with spaces in its path is a path to bsdtar, not two arguments.

    Mutation: drop the `--` and a member named `-rf` (or one with a space) becomes an
    option or a truncated name.
    """
    path = make_7z(tmp_path / "spaces.7z", [
        ("a b/read me.txt", b"Created by Grimhollow Forge.\n"),
    ])

    harvest = engine.harvest_documents(str(path), {})
    read = [doc for doc in harvest["documents"] if doc["read"]]
    assert len(read) == 1
    assert read[0]["member"] == "a b/read me.txt"
