"""The Curator's bounded scratch space, and the boot guard that keeps it out of the library.

MEMORY FIRST. A harvest reads an archive member into memory and parses it there; this
module exists for the ONE case that cannot: a member over `PLACEMENT_ARCHIVE_MEMBER_MAX`
(pypdf and the text readers want a path or a stream, and 40 MiB of manual in the heap is
not a read, it is a memory test) and under `PLACEMENT_ARCHIVE_SPILL_MAX`. The engine
hands the bytes over, gets a path back, parses from it, and calls `release()` in a
`finally` - so a spill file exists for the length of one parse and not one millisecond
longer.

THE FILE NAME IS GENERATED, NEVER DERIVED. `spill()` writes to `uuid4().hex` in a
directory of its own, so an archive member's name - `../../etc/passwd`, a name with a
NUL, a name with a slash - never becomes part of a path. That is what removes zip-slip
from this door WITHOUT a sanitiser: there is nothing to sanitise, because the member's
name is only ever data. A sanitiser would be the wrong answer twice over: it has to be
right about a filesystem nobody has described to it, and it lets an archive choose where
its bytes land.

THREE GUARDS, each cheap:

* every write is REFUSED once `scratch_max_bytes()` is live, so a folder of normal-sized
  spills cannot fill a tmpfs and take the database down with it;
* `sweep()` deletes the regular files directly in the directory and runs at pass start,
  so a crashed process leaves at most one pass's worth of junk;
* `assert_scratch_outside_storage()` refuses to boot when the directory is inside the
  library or its thumbs, because a spill there would be INDEXED as content: the next
  scan would offer "curator spill" as a project.

This module is the WRITER. The engine (`proposal_engine`) never opens a file for
writing, creates no directory and imports no temp-file module; the write happens here,
on the caller's behalf, behind an object the engine only duck-types as
`.spill(bytes) -> str` / `.release(path)`.
"""

import os
import uuid
from pathlib import Path
from typing import Dict, Optional

import config
import db


def scratch_root() -> Path:
    """The configured scratch directory, as a path."""
    return Path(config.CURATOR_SCRATCH_DIR)


def scratch_max_bytes() -> int:
    """The configured ceiling on live spill bytes. 0 means "spill nothing"."""
    return max(0, config.CURATOR_SCRATCH_MAX_MB) * 1024 * 1024


class Scratch:
    """A bounded, self-sweeping spill directory. Use as a context manager.

    `root` and `max_bytes` default to the configuration, read at CALL time so a test
    can point one instance at a temporary directory without touching the process
    environment. Every live path is remembered so `__exit__` can delete anything a
    caller forgot, which is the difference between a `finally` and a promise.
    """

    def __init__(self, root: Optional[Path] = None, max_bytes: Optional[int] = None):
        self.root = Path(root) if root is not None else scratch_root()
        self.max_bytes = scratch_max_bytes() if max_bytes is None else max(0, int(max_bytes))
        self.bytes_written = 0
        self.peak_bytes = 0
        self._live: Dict[str, int] = {}

    def ensure(self) -> Path:
        """Create the directory (0700, best effort) and return it."""
        self.root.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(self.root, 0o700)
        except OSError:
            # A directory on a filesystem that has no modes (a bind-mounted tmpfs, an
            # object-store fuse mount) keeps whatever it has. The uuid names are what
            # make the contents unguessable; the mode is defence in depth.
            pass
        return self.root

    def sweep(self) -> int:
        """Delete the regular files directly in the directory. Returns how many.

        Only FILES, and only at the top: a directory found here is not ours to remove,
        and recursing would let a mis-pointed `CURATOR_SCRATCH_DIR` delete somebody
        else's tree. Called at pass start, so a run that was killed leaves at most one
        pass's worth of spills behind.
        """
        removed = 0
        try:
            entries = list(self.root.iterdir())
        except OSError:
            return 0
        for entry in entries:
            try:
                if not entry.is_file() or entry.is_symlink():
                    continue
                entry.unlink()
                removed += 1
            except OSError:
                continue
        self._live.clear()
        return removed

    @property
    def live_bytes(self) -> int:
        """Bytes currently held by un-released spill files."""
        return sum(self._live.values())

    def spill(self, data: bytes, suffix: str = "") -> str:
        """Write one member's bytes to a generated name and return its path.

        Raises `ValueError` when this member would cross `max_bytes`: that is a POLICY
        refusal the caller turns into `skipped: "too-large"`, not an error to retry.
        `peak_bytes` is the high-water mark of LIVE bytes, not a running total, because
        the question it answers is "how much disk did this pass ever hold at once".
        """
        size = len(data)
        if size > self.max_bytes - self.live_bytes:
            raise ValueError(
                f"spill of {size} bytes would exceed the {self.max_bytes}-byte scratch cap"
            )
        directory = self.ensure()
        path = directory / f"{uuid.uuid4().hex}{suffix}"
        with open(path, "wb") as handle:
            handle.write(data)
        self._live[str(path)] = size
        self.bytes_written += size
        self.peak_bytes = max(self.peak_bytes, self.live_bytes)
        return str(path)

    def release(self, path: str) -> None:
        """Delete one spill file. Missing already is success, never an error."""
        try:
            os.unlink(path)
        except OSError:
            pass
        self._live.pop(str(path), None)

    def close(self) -> None:
        """Release every path this object still holds."""
        for path in list(self._live):
            self.release(path)

    def __enter__(self) -> "Scratch":
        self.ensure()
        return self

    def __exit__(self, exc_type, exc, traceback) -> None:
        self.close()


def assert_scratch_outside_storage(
    scratch: Optional[Path] = None,
    storage: Optional[Path] = None,
    thumbs: Optional[Path] = None,
) -> None:
    """Refuse to boot with the scratch directory inside the library or its thumbs.

    A spill file under the library would be MEASURED: the next scan lists it, the
    Curator proposes on it, and a 64 MiB `uuid4().hex` blob becomes a project. Nothing
    is created here - `realpath` resolves a directory that does not exist yet to the
    path it would have - so the guard runs before the first pass, not after it.
    """
    scratch_path = Path(scratch) if scratch is not None else scratch_root()
    storage_path = Path(storage) if storage is not None else db.STORAGE
    thumbs_path = Path(thumbs) if thumbs is not None else db.THUMBS
    resolved = Path(os.path.realpath(scratch_path))
    for forbidden in (Path(os.path.realpath(storage_path)), Path(os.path.realpath(thumbs_path))):
        if resolved == forbidden or forbidden in resolved.parents:
            raise RuntimeError(
                f"CURATOR_SCRATCH_DIR is {resolved}, which is inside the library at "
                f"{forbidden}: set CURATOR_SCRATCH_DIR to a directory outside the "
                "library and its thumbs, such as a tmpfs, or a spill file will be "
                "indexed as content."
            )
