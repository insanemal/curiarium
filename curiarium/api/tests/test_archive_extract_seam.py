"""The extract seam: one archive, listed and STREAMED, for every declared format.

`open_archive()` answers a CENSUS - a member listing and one member read bounded in
memory by `PLACEMENT_ARCHIVE_MEMBER_MAX`. The extract door answers a different
question, "write this member to disk", and a 512 MiB `IMPORT_MAX_MB` member read
through that seam would be a 512 MiB allocation with the caps checked afterwards.
`open_archive_stream()` is the second seam: a listing plus one member at a time as a
byte stream, with the caps enforced by the caller on the chunks as they arrive.

This module guards the four things that seam can get wrong:

* the ARCHIVE vocabulary is a PROJECTION (`ARCHIVE_EXTS`, `READER_CAPABILITY`), so
  the digest and the priority order cannot drift from `extension_policy`;
* READ vs EXTRACT is two questions. `.7z` on a host with `py7zr` and no `bsdtar` is
  peekable and not extractable, and the no-backend host still declares the format;
* `.zip` is the `zipfile.ZipFile` ITSELF, so a corrupt zip raises `BadZipFile` and
  the library door's `400 "Invalid zip file"` stays byte-identical to the zip
  import door's;
* member operands are fnmatch PATTERNS. An unescaped `star*.txt` concatenated two
  members and an unescaped `a[1].stl` returned `a1.stl`'s bytes (measured on bsdtar
  3.8.11), so the escaping is load-bearing and the read refuses what it cannot
  bound: a child that failed, a short member, a duplicate name.

No database, no app, no HTTP: these are the engine's own names - except the one
BOOT guard at the end, which imports and SERVES the app on a no-backend host.
"""

import gzip
import io
import os
import tarfile
import time
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import extension_policy as policy
import main
import proposal_engine as engine

FIXTURES = Path(__file__).parent / "fixtures" / "archives"
SEVEN_ZIP_FIXTURE = FIXTURES / "sample-7z.7z"

#: The `.7z` fixture AND a backend that can STREAM it: the test below drives the
#: extract seam, so a host holding the fixture but no streaming backend has nothing
#: to stream. It names both conditions because a host skipping on one of them alone
#: is a host whose failure would be an environment gap, not a defect.
seven_zip_stream_required = pytest.mark.skipif(
    not SEVEN_ZIP_FIXTURE.exists() or not engine.archive_extractable(".7z"),
    reason="needs the committed .7z fixture and a backend that can stream it (Mf-cme8)",
)

#: These tests drive the bsdtar backend; a host without it is an environment gap.
bsdtar_required = pytest.mark.skipif(
    engine._bsdtar_binary() is None,
    reason="bsdtar is not installed on this host (Mf-cme8)",
)


@pytest.fixture(autouse=True)
def _forget_the_backend_probe():
    """Forget the cached `which` answer, so a monkeypatched host cannot leak out."""
    yield
    engine.reset_backend_probe()


def drain(stream) -> bytes:
    """Read one member's stream to EOF in small chunks, as the door does."""
    out = bytearray()
    while True:
        chunk = stream.read(4096)
        if not chunk:
            return bytes(out)
        out.extend(chunk)


def write_tar(path: Path, members: list[tuple[str, bytes]]) -> Path:
    """A real uncompressed tar holding exactly these members, in order."""
    with tarfile.open(path, "w") as archive:
        for name, data in members:
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return path


def write_zip(path: Path, members: list[tuple[str, bytes]]) -> Path:
    """A real zip holding exactly these members, in order."""
    with zipfile.ZipFile(path, "w") as archive:
        for name, data in members:
            archive.writestr(name, data)
    return path


# --- 1. the vocabulary is a projection, and the digest is pinned ------------


def test_archive_exts_is_a_projection_and_the_digest_did_not_move() -> None:
    """`ARCHIVE_EXTS` is derived, and `sorted()` of it is what the stamp digests.

    Mutation: hand-write the set again and the six archive suffixes can drift from
    the declared rows without a red - the digest would move, but nothing says why.
    """
    assert engine.ARCHIVE_EXTS == set(policy.ARCHIVE_SUFFIXES)
    assert sorted(engine.ARCHIVE_EXTS) == [".7z", ".gz", ".rar", ".tar", ".tgz", ".zip"]
    assert engine.rule_set_tables()["ARCHIVE_EXTS"] == [
        ".7z", ".gz", ".rar", ".tar", ".tgz", ".zip",
    ]


# --- 2. the static capability table is a projection ------------------------


def test_reader_capability_is_projected_from_the_archive_rows() -> None:
    """The backends per suffix ARE the declared rows, in the declared order.

    Mutation: keep a second hand-written `READER_CAPABILITY` and a format gains or
    loses a fallback without touching the one table that declares it.
    """
    declared = {
        row[policy.ROW_FIELDS.index("suffix")]: tuple(
            row[policy.ROW_FIELDS.index("archive_backends")]
        )
        for row in policy.SUFFIX_ROWS
        if row[policy.ROW_FIELDS.index("role")] == policy.ARCHIVE
    }
    assert engine.READER_CAPABILITY == declared
    assert engine.reader_capability(".zip") == ("zipfile",)
    assert engine.reader_capability(".tar") == ("tarfile",)
    assert engine.reader_capability(".tgz") == ("tarfile",)
    assert engine.reader_capability(".gz") == ("tarfile",)
    assert engine.reader_capability(".7z") == ("bsdtar", "py7zr")
    assert engine.reader_capability(".rar") == ("bsdtar",)
    assert engine.READER_UPGRADES == {2: frozenset({".7z", ".rar", ".tar", ".gz", ".tgz"})}


# --- 3. reading is not extracting ------------------------------------------


@bsdtar_required
def test_this_host_reads_and_extracts_every_declared_archive() -> None:
    """The host table: which backend answers, and whether a door can exist.

    Mutation: let `archive_extractable` ask `archive_backend_for` and a host whose
    only `.7z` reader cannot stream advertises a door that would allocate the member.
    """
    assert engine.archive_backend_for(".zip") == "zipfile"
    assert engine.archive_backend_for(".tar") == "tarfile"
    assert engine.archive_backend_for(".tgz") == "tarfile"
    assert engine.archive_backend_for(".gz") == "tarfile"
    assert engine.archive_backend_for(".rar") == "bsdtar"
    assert engine.archive_backend_for(".7z") == "bsdtar"
    for ext in sorted(engine.ARCHIVE_EXTS):
        assert engine.archive_stream_backend_for(ext) is not None, ext
        assert engine.archive_extractable(ext) is True, ext


def test_a_py7zr_only_host_reads_7z_and_cannot_extract_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`py7zr` lists and decrypts into memory; it cannot stream a member's bytes.

    Mutation: derive the streaming answer from `archive_backend_for` and this host
    advertises a `.7z` door whose every member is a whole-member allocation.
    """
    monkeypatch.setattr(engine, "_bsdtar_binary", lambda: None)
    monkeypatch.setattr(engine, "_py7zr_available", lambda: True)

    assert engine.archive_backend_for(".7z") == "py7zr"
    assert engine.archive_peekable(".7z") is True
    assert engine.archive_stream_backend_for(".7z") is None
    assert engine.archive_extractable(".7z") is False


def test_a_host_with_no_backend_still_declares_the_format(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Absence is a fact about the host and never a boot failure.

    Mutation: make a missing backend an import error and this module cannot load on
    an offline host, so the recorded reason cannot be `no-backend`.
    """
    monkeypatch.setattr(engine, "_bsdtar_binary", lambda: None)
    monkeypatch.setattr(engine, "_py7zr_available", lambda: False)

    assert engine.archive_backend_for(".7z") is None
    assert engine.archive_peekable(".7z") is False
    assert engine.archive_stream_backend_for(".7z") is None
    assert engine.archive_extractable(".7z") is False
    assert ".7z" in policy.ARCHIVE_SUFFIXES
    assert engine.reader_capability(".7z") == ("bsdtar", "py7zr")


def auth_header(client: TestClient) -> dict:
    """Bearer token, or empty when the app is running with auth disabled."""
    health = client.get("/health").json()
    if not health.get("auth_required"):
        return {}
    token = client.post("/login", json={"username": "admin", "password": "super-secret"}).json()["token"]
    return {"Authorization": f"Bearer {token}"}


def test_a_host_with_no_backend_boots_serves_and_still_declares_seven_zip(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The recorded claim, exercised: a host with no backends IMPORTS and SERVES.

    The tests above check declarations and probes on a module that is already
    imported. This one boots the real app with `bsdtar` absent and `py7zr`
    unimportable, then asks HTTP for health and for the route that renders the
    archive vocabulary, so "a host with no backends boots and still declares `.7z`"
    is a served fact rather than an inferred constant - which is what has to be
    true BEFORE any pass can record `no-backend` instead of crashing on a tool it
    does not have.

    Mutation: probe a backend at import time, or let a probe raise into the module,
    and this host's app is unimportable - nothing can record `no-backend` at all.
    """
    monkeypatch.setattr(engine, "_bsdtar_binary", lambda: None)
    monkeypatch.setattr(engine, "_py7zr_available", lambda: False)
    engine.reset_backend_probe()
    try:
        with TestClient(main.app) as client:
            assert client.get("/health").status_code == 200, "a no-backend host still boots"
            report = client.get("/bundles/detect", headers=auth_header(client))
            assert report.status_code == 200, report.text

        assert ".7z" in policy.ARCHIVE_SUFFIXES, "the vocabulary is static, not a host fact"
        assert engine.reader_capability(".7z") == ("bsdtar", "py7zr")
        assert engine.archive_backend_for(".7z") is None
        assert engine.archive_extractable(".7z") is False
    finally:
        engine.reset_backend_probe()


# --- 4. `.zip` is the library object itself --------------------------------


def test_zip_is_the_zipfile_object_itself(tmp_path: Path) -> None:
    """`.zip` is unchanged by construction: same listing, same bytes, no wrapper.

    Mutation: wrap the `ZipFile` in a seam object and the library door gains a
    translation layer between it and `entry_policy`'s `ZipInfo` contract.
    """
    path = write_zip(tmp_path / "sample.zip", [
        ("models/part.stl", b"solid part\n"),
        ("README.txt", b"read me\n"),
    ])

    reader = engine.open_archive_stream(str(path))
    try:
        assert isinstance(reader, zipfile.ZipFile)
        bare = zipfile.ZipFile(path)
        try:
            # `ZipInfo` has no `__eq__`, so the listing is compared by value.
            assert [(i.filename, i.file_size, i.CRC) for i in reader.infolist()] == [
                (i.filename, i.file_size, i.CRC) for i in bare.infolist()
            ]
        finally:
            bare.close()
        member = next(info for info in reader.infolist() if info.filename == "models/part.stl")
        with reader.open(member) as stream:
            assert stream.read() == b"solid part\n"
    finally:
        reader.close()


def test_a_corrupt_zip_raises_badzipfile_not_an_archive_reason(tmp_path: Path) -> None:
    """The door's `.zip` refusal must stay byte-identical to the zip-import door's.

    `entry_policy` answers a `BadZipFile` with `400 "Invalid zip file"`; translating
    it into an `ArchiveReadError` here would change the string the route answers.

    Mutation: catch `BadZipFile` in `open_archive_stream` and the library door says
    "unreadable" where the import door says "Invalid zip file".
    """
    path = tmp_path / "broken.zip"
    path.write_bytes(b"PK\x03\x04not really a zip")

    with pytest.raises(zipfile.BadZipFile):
        engine.open_archive_stream(str(path))


# --- 5. tar, tar.gz and the bare `.gz` refusal -----------------------------


def test_tar_and_tgz_read_through_tarfile(tmp_path: Path) -> None:
    """`r:*` decides from the bytes, so `.tgz` is the same driver as `.tar`.

    Mutation: dispatch `.tgz` by suffix with `"r:gz"` and a `.tar.bz2` named `.tgz`
    stops being readable by a driver that says it reads tar.
    """
    members = [("models/part.stl", b"solid part\n"), ("README.txt", b"read me\n")]
    for suffix in (".tar", ".tgz"):
        path = write_tar(tmp_path / f"sample{suffix}", members)
        with engine.open_archive_stream(str(path)) as reader:
            assert [m.filename for m in reader.infolist()] == [name for name, _ in members]
            member = next(m for m in reader.infolist() if m.filename == "models/part.stl")
            with reader.open(member) as stream:
                assert stream.read() == b"solid part\n"
            assert reader.infolist()[0].file_size == len(b"solid part\n")


def test_a_plain_gz_is_refused_rather_than_guessed_at(tmp_path: Path) -> None:
    """A single-file `.gz` is not a tar; `tarfile` refuses it and so does the seam.

    Mutation: fall back to `gzip.open` for a bare `.gz` and the seam hands out a
    member that no listing ever named.
    """
    path = tmp_path / "notes.txt.gz"
    path.write_bytes(gzip.compress(b"just some text\n"))

    reader = engine.open_archive_stream(str(path))
    with pytest.raises(engine.ArchiveReadError) as caught:
        reader.infolist()
    assert caught.value.reason == "unreadable"
    reader.close()


# --- 6. the measured bsdtar escaping ---------------------------------------


def test_member_operands_are_escaped_patterns() -> None:
    """Each fnmatch metacharacter is backslash-escaped, and a dash is refused.

    Measured on bsdtar 3.8.11: `-- 'star*.txt'` concatenated two members and
    `-- 'a[1].stl'` returned `a1.stl`'s bytes, while `-- 'star\\*.txt'` and
    `-- 'a\\[1\\].stl'` each returned exactly one member.

    Mutation: drop the escaping and a member whose name contains a wildcard reads a
    DIFFERENT member's bytes - silently, because the child still exits 0.
    """
    assert engine._bsdtar_member_pattern("plain.txt") == "plain.txt"
    assert engine._bsdtar_member_pattern("a[1].stl") == "a\\[1].stl"
    assert engine._bsdtar_member_pattern("star*.txt") == "star\\*.txt"
    assert engine._bsdtar_member_pattern("what?.stl") == "what\\?.stl"
    assert engine._bsdtar_member_pattern("back\\slash.txt") == "back\\\\slash.txt"

    with pytest.raises(engine.ArchiveReadError) as caught:
        engine._bsdtar_member_pattern("-rf")
    assert caught.value.reason == "unreadable"
    assert "looks like an option" in caught.value.detail


@bsdtar_required
def test_the_stream_reader_reads_the_member_the_name_names(tmp_path: Path) -> None:
    """`_BsdtarStreamReader` IS the class under test: its operand must be literal.

    A tar is driven directly through the bsdtar reader (the class reads a container
    by bytes, not by suffix), holding the two shapes a bare operand gets wrong:
    `a[1].stl` versus `a1.stl`, and `star*.txt` versus `starlight.txt`.

    Mutation: pass `member.filename` straight after `--` and this test reads the
    wrong member's bytes while every byte count still agrees.
    """
    path = write_tar(tmp_path / "escape.tar", [
        ("a[1].stl", b"BRACKET"),
        ("a1.stl", b"PLAIN"),
        ("star*.txt", b"STAR"),
        ("starlight.txt", b"LIGHT"),
    ])

    with engine._BsdtarStreamReader(str(path), deadline=time.monotonic() + 120) as reader:
        listed = {member.filename: member.file_size for member in reader.infolist()}
        assert listed == {
            "a[1].stl": 7, "a1.stl": 5, "star*.txt": 4, "starlight.txt": 5,
        }
        for name, expected in (
            ("a[1].stl", b"BRACKET"),
            ("a1.stl", b"PLAIN"),
            ("star*.txt", b"STAR"),
            ("starlight.txt", b"LIGHT"),
        ):
            member = next(m for m in reader.infolist() if m.filename == name)
            with reader.open(member) as stream:
                assert drain(stream) == expected, name


# --- 7. a duplicate name cannot be extracted -------------------------------


@bsdtar_required
def test_a_duplicate_member_name_is_refused_rather_than_concatenated(
    tmp_path: Path,
) -> None:
    """Two members with one name: the pattern matches both, so no answer is "the" one.

    Mutation: hand the pattern to bsdtar and a duplicate name yields whichever bytes
    the installed bsdtar happens to emit - or both concatenated, which the
    declared-size bound then reports as an unreadable member.
    """
    path = write_tar(tmp_path / "duplicate.tar", [
        ("same.txt", b"AAAA"),
        ("same.txt", b"BBBB"),
    ])

    with engine._BsdtarStreamReader(str(path), deadline=time.monotonic() + 120) as reader:
        members = reader.infolist()
        assert [member.filename for member in members] == ["same.txt"]
        with pytest.raises(engine.ArchiveReadError) as caught:
            reader.open(members[0])
    assert caught.value.reason == "unreadable"
    assert "listed more than once" in caught.value.detail


# --- 8. a child is not trusted merely because it printed bytes -------------


class _FakeStdout:
    """A stdout pipe: a real readable fd for `select`, scripted chunks for `read1`."""

    def __init__(self, chunks: list[bytes]):
        self._chunks = list(chunks)
        self._read_fd, self._write_fd = os.pipe()
        os.write(self._write_fd, b"!")

    def fileno(self) -> int:
        return self._read_fd

    def read1(self, _size: int) -> bytes:
        return self._chunks.pop(0) if self._chunks else b""

    def close(self) -> None:
        for fd in (self._read_fd, self._write_fd):
            try:
                os.close(fd)
            except OSError:
                pass


class _FakeStderr:
    """A stderr pipe holding fixed bytes."""

    def __init__(self, data: bytes):
        self._data = data

    def read(self) -> bytes:
        return self._data

    def close(self) -> None:
        pass


class _FakeProcess:
    """A child that printed some bytes and then exited with a chosen code."""

    def __init__(self, chunks: list[bytes], code: int, stderr: bytes = b"bsdtar: Seek error"):
        self.stdout = _FakeStdout(chunks)
        self.stderr = _FakeStderr(stderr)
        self._code = code
        self.killed = False

    def wait(self, timeout=None) -> int:
        return self._code

    def poll(self):
        return self._code

    def kill(self) -> None:
        self.killed = True


def _install_fake_child(monkeypatch: pytest.MonkeyPatch, process: _FakeProcess) -> None:
    """Patch the one Popen this module runs; `_bsdtar_binary` is faked present."""
    monkeypatch.setattr(engine, "_bsdtar_binary", lambda: "/usr/bin/bsdtar")
    monkeypatch.setattr(engine.subprocess, "Popen", lambda *args, **kwargs: process)


def test_a_child_that_fails_after_printing_bytes_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """stdout EOF is not success: the exit code decides, and it is read.

    A truncated archive exits 1 with bytes already on stdout; accepting those bytes
    writes a short member to disk and calls it extracted.

    Mutation: `_finish()` that only waits for the child and never reads the code.
    """
    process = _FakeProcess([b"solid ", b""], code=1)
    _install_fake_child(monkeypatch, process)
    member = engine._StreamMember("models/part.stl", 100)

    with engine._BsdtarStream("/tmp/anything.7z", member, time.monotonic() + 30) as stream:
        assert stream.read(4096) == b"solid "
        with pytest.raises(engine.ArchiveReadError) as caught:
            stream.read(4096)
    assert caught.value.reason == "unreadable"
    assert "Seek error" in caught.value.detail


def test_a_short_member_raises_even_when_the_child_exits_zero(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Exit 0 with fewer bytes than the listing declared is still a refusal.

    Mutation: trust the exit code alone and a member truncated mid-way is written
    out as if it were whole.
    """
    process = _FakeProcess([b"abc", b""], code=0)
    _install_fake_child(monkeypatch, process)
    member = engine._StreamMember("models/part.stl", 10)

    with engine._BsdtarStream("/tmp/anything.7z", member, time.monotonic() + 30) as stream:
        assert stream.read(4096) == b"abc"
        with pytest.raises(engine.ArchiveReadError) as caught:
            stream.read(4096)
    assert caught.value.reason == "unreadable"
    assert "3 bytes" in caught.value.detail


# --- 9. the real `.7z`, when a later chunk has authored it -----------------


@seven_zip_stream_required
def test_the_real_7z_fixture_lists_and_streams() -> None:
    """A real 7z through the seam: names, real sizes, and a member's first bytes.

    Mutation: parse `-tf` names alone and every member's size is 0, which the door
    then reads as "unknown" for a format whose sizes libarchive does state.
    """
    reader = engine.open_archive_stream(str(SEVEN_ZIP_FIXTURE))
    try:
        listed = {member.filename: member.file_size for member in reader.infolist()}
        assert set(listed) == {"README.txt", "models/part.stl", "__MACOSX/._part.stl"}
        for name, size in listed.items():
            assert size > 0, name
        member = next(m for m in reader.infolist() if m.filename == "models/part.stl")
        with reader.open(member) as stream:
            assert stream.read(10).startswith(b"solid part")
    finally:
        reader.close()


# --- 10. `twin_key` strips every declared archive suffix -------------------


def test_twin_key_strips_any_declared_archive_suffix() -> None:
    """A folder pairs with its archive whatever container that archive is.

    One suffix comes off, longest first, so `Foo.tar.gz` pairs with `Foo.tar` and
    `Foo.tgz` pairs with `Foo`. A non-archive keeps its whole name.

    Mutation: strip only `.zip` and a `.7z` twin is proposed as two separate
    products while its `.zip` sibling pairs.
    """
    assert engine.twin_key("Foo.ZIP") == "foo"
    assert engine.twin_key("Foo.7z") == "foo"
    assert engine.twin_key("Foo.tar") == "foo"
    assert engine.twin_key("Foo.tgz") == "foo"
    assert engine.twin_key("Foo.gz") == "foo"
    assert engine.twin_key("Foo.rar") == "foo"
    assert engine.twin_key("Foo.tar.gz") == "foo.tar", "exactly ONE suffix comes off"
    assert engine.twin_key("Foo") == "foo"
    assert engine.twin_key("Foo.stl") == "foo.stl"
    assert engine.twin_key("archive.zip.zip") == "archive.zip"
