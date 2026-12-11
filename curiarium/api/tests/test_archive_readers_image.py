"""The API image ships the archive readers the engine asks for (Mf-s1e4).

`bsdtar` is a system package and `py7zr` is a Python dependency, so both are runtime
features: remove either from the Dockerfile / requirements and a `.7z` or `.rar` row is
silently `no-backend` in production. These tests assert the capability IN the image,
where the old host-only tests skipped, exactly like `test_git_image.py` does for git.

The image's WORKDIR is `/app`, so `/app/Dockerfile` is the discriminator. On a
developer host the tests skip; in the image they must pass.
"""

import os
import shutil
from pathlib import Path

import pytest

import proposal_engine

IN_IMAGE = os.path.exists("/app/Dockerfile")
IN_IMAGE_REQUIRED = pytest.mark.skipif(
    not IN_IMAGE, reason="only the API image can prove the image ships the readers (Mf-s1e4)"
)


@IN_IMAGE_REQUIRED
def test_the_image_ships_bsdtar() -> None:
    """The binary exists on PATH where the probe runs.

    Mutation: drop `libarchive-tools` from the Dockerfile's apt line and every `.7z`
    and `.rar` row reports `no-backend`, with no test red on a developer host.
    """
    assert shutil.which("bsdtar") is not None, (
        "the API image must ship bsdtar: the engine's 7z/rar reader is dead without it (Mf-s1e4)"
    )


@IN_IMAGE_REQUIRED
def test_the_image_can_import_py7zr() -> None:
    """`py7zr` is installed, so a host without bsdtar still has the `.7z` fallback."""
    import py7zr  # noqa: F401 - the import IS the assertion

    assert py7zr is not None


@IN_IMAGE_REQUIRED
def test_the_image_reads_a_7z_through_the_engine(tmp_path: Path) -> None:
    """A real `.7z` is counted by the engine inside the image, through a real backend.

    Mutation: install neither reader and the census returns `no-backend` where this
    test demands models - which is the failure the image exists to catch.
    """
    py7zr = pytest.importorskip("py7zr")
    path = tmp_path / "sample.7z"
    with py7zr.SevenZipFile(str(path), "w") as archive:
        archive.writestr(b"Created by Image Maker.\n", "README.txt")
        archive.writestr(b"solid\n", "part.stl")

    census = proposal_engine.archive_census(str(path))
    assert census is not None
    assert census["members"]["models"] > 0
    handle = proposal_engine.open_archive(str(path))
    try:
        assert handle.backend is not None
    finally:
        handle.close()
