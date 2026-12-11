"""The Curator's spill directory: bounded, generated names, and outside the library.

The scratch space is the only place a Curator pass may write, and the engine only
duck-types it. These tests pin the three guards (cap, sweep, boot refusal) and the
generated-name property that removes zip-slip from the spill door without a sanitiser.
"""

import os
import re
import stat
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import config
import curator_scratch
import db
import main
import proposal_engine as engine

UUID_NAME = re.compile(r"^[0-9a-f]{32}$")


@pytest.fixture(autouse=True)
def isolated_paths(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Point the configured storage, thumbs and scratch at this test's own tree."""
    storage = tmp_path / "storage"
    (storage / "thumbs").mkdir(parents=True)
    scratch = tmp_path / "scratch"
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(db, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(config, "CURATOR_SCRATCH_DIR", str(scratch))
    monkeypatch.setattr(config, "CURATOR_SCRATCH_MAX_MB", 1024)
    return storage


def test_the_boot_refusal_names_the_setting() -> None:
    """The guard refuses the library and its thumbs, and names the knob to fix.

    Mutation: only `warn` and a spill file under the library is indexed as content by
    the next scan - the guard must stop the boot, not log a line.
    """
    storage = db.STORAGE
    thumbs = db.THUMBS

    with pytest.raises(RuntimeError) as inside_library:
        curator_scratch.assert_scratch_outside_storage(
            scratch=storage / "scratch", storage=storage, thumbs=thumbs
        )
    assert "CURATOR_SCRATCH_DIR" in str(inside_library.value)

    with pytest.raises(RuntimeError) as inside_thumbs:
        curator_scratch.assert_scratch_outside_storage(
            scratch=thumbs / "scratch", storage=storage, thumbs=thumbs
        )
    assert "CURATOR_SCRATCH_DIR" in str(inside_thumbs.value)

    curator_scratch.assert_scratch_outside_storage(
        scratch=storage.parent / "scratch", storage=storage, thumbs=thumbs
    )


def test_the_lifespan_refuses_scratch_inside_storage(monkeypatch: pytest.MonkeyPatch) -> None:
    """The real boot calls the guard; a refusal stops the app before it serves.

    Mutation: omit the guard from `lifespan` and the refusal becomes a function
    nobody calls, while every unit test of the function still passes.
    """
    def refuse(*_args, **_kwargs) -> None:
        raise RuntimeError("CURATOR_SCRATCH_DIR is inside the library")

    monkeypatch.setattr(curator_scratch, "assert_scratch_outside_storage", refuse)

    with pytest.raises(RuntimeError, match="CURATOR_SCRATCH_DIR"):
        with TestClient(main.app):
            pass


def test_spill_writes_a_generated_uuid_name_and_release_deletes(tmp_path: Path) -> None:
    """The member's name never becomes a path; the file exists only until release.

    Mutation: derive the spill name from the archive member and `../../etc/passwd`
    chooses where the bytes land.
    """
    scratch = curator_scratch.Scratch(root=tmp_path / "scratch", max_bytes=1024)

    path = Path(scratch.spill(b"abc"))
    assert UUID_NAME.match(path.name), path.name
    assert path.is_file()
    assert scratch.bytes_written == 3
    assert scratch.peak_bytes == 3

    scratch.release(str(path))
    assert not path.exists()
    assert scratch.live_bytes == 0


def test_sweep_removes_only_regular_files_at_the_top(tmp_path: Path) -> None:
    """A sweep clears this pass's junk and never recurses into somebody else's tree.

    Mutation: recurse on `sweep()` and a mis-pointed `CURATOR_SCRATCH_DIR` deletes a
    tree that was never ours.
    """
    root = tmp_path / "scratch"
    root.mkdir()
    (root / "one").write_bytes(b"1")
    (root / "two").write_bytes(b"2")
    kept = root / "subdir"
    kept.mkdir()
    (kept / "keep").write_bytes(b"keep")

    scratch = curator_scratch.Scratch(root=root)
    assert scratch.sweep() == 2
    assert kept.is_dir() and (kept / "keep").is_file()


def test_a_member_name_cannot_escape_scratch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A hostile member name is data: the spill lands on a uuid under scratch only.

    Both the relative-escape (`../../evil.txt`) and the absolute (`/tmp/...`) forms
    are present. Nothing may be created beside the archive, and the spill must be
    deleted in the `finally` the moment its parse is done.

    Mutation: pass the member name to `open()`/`Path` and the archive chooses where
    its bytes land - zip-slip at the one door that writes.
    """
    folder = tmp_path / "drop"
    folder.mkdir()
    archive = folder / "evil.zip"
    escaped_relative = folder / ".." / "evil.txt"
    escaped_absolute = Path("/tmp") / f"curiarium-scratch-escape-{os.getpid()}.txt"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("../../evil.txt", b"Created by Grimhollow Forge.\n")
        zf.writestr(str(escaped_absolute), b"Created by Grimhollow Forge.\n")

    monkeypatch.setattr(engine, "PLACEMENT_ARCHIVE_MEMBER_MAX", 1)
    monkeypatch.setattr(engine, "PLACEMENT_ARCHIVE_SPILL_MAX", 1024)
    scratch = RecordingScratch(root=tmp_path / "scratch", max_bytes=1024)

    engine.harvest_documents(str(archive), {}, scratch=scratch)

    assert scratch.names, "both hostile members should have spilled"
    assert all(UUID_NAME.match(name) for name in scratch.names), scratch.names
    assert not escaped_relative.exists()
    assert not escaped_absolute.exists()
    assert scratch.bytes_written > 0
    assert not list((tmp_path / "scratch").iterdir()), "the finally-delete left nothing"


class RecordingScratch(curator_scratch.Scratch):
    """A `Scratch` that remembers the names it generated, for the escape assertion."""

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.names: list[str] = []

    def spill(self, data: bytes, suffix: str = "") -> str:
        path = super().spill(data, suffix)
        self.names.append(os.path.basename(path))
        return path


def test_a_raising_parse_still_deletes_the_spill(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A parser that raises is recorded `unreadable`; the spill file is still released.

    Mutation: release the spill only on the success path and one malformed manual
    leaves a file behind for every pass.
    """
    archive = tmp_path / "manual.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("README.txt", b"Created by Grimhollow Forge.\n")

    def explode(*_args, **_kwargs) -> str:
        raise ValueError("the parser fell over")

    monkeypatch.setattr(engine, "PLACEMENT_ARCHIVE_MEMBER_MAX", 1)
    monkeypatch.setattr(engine, "PLACEMENT_ARCHIVE_SPILL_MAX", 1024)
    monkeypatch.setattr(engine, "_document_text", explode)
    scratch = curator_scratch.Scratch(root=tmp_path / "scratch", max_bytes=1024)

    harvest = engine.harvest_documents(str(archive), {}, scratch=scratch)

    documents = [doc for doc in harvest["documents"] if doc["member"] == "README.txt"]
    assert documents and documents[0]["skipped"] == "unreadable"
    assert not list((tmp_path / "scratch").iterdir()), "the finally-delete must run"


def test_the_scratch_cap_refuses(tmp_path: Path) -> None:
    """A member over the operator's cap is a policy refusal, not an error to retry."""
    scratch = curator_scratch.Scratch(root=tmp_path / "scratch", max_bytes=2)
    with pytest.raises(ValueError):
        scratch.spill(b"abc")


def test_ensure_creates_0700(tmp_path: Path) -> None:
    """The spill directory is owner-only; the uuid names are the second layer."""
    root = tmp_path / "scratch"
    curator_scratch.Scratch(root=root).ensure()
    assert stat.S_IMODE(os.stat(root).st_mode) == 0o700
