#!/usr/bin/env python3
"""Fail when a product-version mirror drifts from the API's single source (Mf-cvoo).

`curiarium/api/version.py` holds the only version literal a human edits. The web
manifest and its lockfile carry copies because npm needs them, and README.md carries the
three sentences a reader takes as the current version. A copy silently rots the moment
someone bumps the source and forgets it - the UI then reports a version the API never
served, or the README advertises one the boxes do not run.

    python3 curiarium/scripts/check_version.py

Prints every copy it read, then exits 0 when they all agree and 1 with the offending
name and value on stderr otherwise. To fix a mismatch, edit the mirrors to match
curiarium/api/version.py; never bump a copy on its own.

The README is anchored rather than scanned (Mf-8iq2). Every claim below is a pattern
that must match the README exactly once, so the guard names the three sentences a
reader takes as the current version instead of sweeping the file. A scan of "every
version-shaped literal" is not an option: it reds on history, where the published tag
shapes, the `-zfs` twin example and any "since 6.24.0" prose are all legitimate. The
refused check is the naive one - "the README contains no version literal but the
current one" - which reds on that same history and would have to be watered down until
it stopped guarding anything.

Two failure modes, deliberately distinct: a claim that matches once but reads a
different version is DRIFT and joins the npm mirrors in one report; a claim that cannot
be anchored at all (zero matches, or more than one) exits 1 with its own message,
because a reworded sentence must fail loudly rather than silently unguard itself.

Accepted residual: because the guard names three sentences rather than policing every
literal, re-adding a stale version to the tag-example line would go unnoticed. The
trade is deliberate - the alternative reds on history - and the mitigation is that the
three guarded claims are the only places the README speaks as the current release.
"""

import json
import re
import sys
from collections.abc import Sequence
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "curiarium" / "api" / "version.py"
PACKAGE = ROOT / "curiarium" / "web" / "package.json"
LOCKFILE = ROOT / "curiarium" / "web" / "package-lock.json"
README = ROOT / "README.md"

VERSION_LINE = re.compile('__version__ = "([^"]+)"')

# Each README claim must match exactly once. Rewording one on purpose means updating
# the pattern here; deleting one without doing so is a red, by design. The patterns stay
# inside one line on purpose: a claim that spanned the file could be satisfied by a
# version literal elsewhere once its own sentence dropped the version, which is the one
# fail-open shape an anchored guard must not have.
README_CLAIMS = (
    ("README.md badge", r'img\.shields\.io/badge/version-([^"]*)-[a-z]+"'),
    ("README.md health sample", r'health check answers.*?"version":"([^"]+)"'),
    ("README.md current release", r"The current release is\s*\[([^\]]+)\]"),
)

UNANCHORED_HINT = (
    "If the sentence was reworded on purpose, update README_CLAIMS in "
    "curiarium/scripts/check_version.py."
)


class UnanchoredClaim(Exception):
    """A README claim the pattern cannot pin: zero matches, or more than one."""

    def __init__(self, name: str, count: int) -> None:
        super().__init__(name)
        self.name = name
        self.count = count


def label(path: Path) -> str:
    """Repository-relative name, so the output reads the same from any cwd."""
    return str(path.relative_to(ROOT))


def read_source_version() -> str:
    match = VERSION_LINE.search(SOURCE.read_text(encoding="utf-8"))
    if match is None:
        raise SystemExit(f"{label(SOURCE)}: no __version__ assignment found")
    return match.group(1)


def read_copies() -> list[tuple[str, str]]:
    """Every npm mirror of the canonical version, in report order."""
    package = json.loads(PACKAGE.read_text(encoding="utf-8"))
    lockfile = json.loads(LOCKFILE.read_text(encoding="utf-8"))
    return [
        (label(PACKAGE), package["version"]),
        (label(LOCKFILE), lockfile["version"]),
        (f'{label(LOCKFILE)} packages[""]', lockfile["packages"][""]["version"]),
    ]


def read_readme_claims() -> list[tuple[str, str]]:
    """The three README sentences a reader takes as the current version, in order."""
    text = README.read_text(encoding="utf-8")
    claims = []
    for name, pattern in README_CLAIMS:
        matches = re.findall(pattern, text)
        if len(matches) != 1:
            raise UnanchoredClaim(name, len(matches))
        claims.append((name, matches[0]))
    return claims


def unanchored_message(claim: UnanchoredClaim) -> str:
    """The one-line reason a claim could not be anchored, and how to fix it."""
    if claim.count == 0:
        return f"cannot find the {claim.name} claim"
    return f"found {claim.count} matches for the {claim.name} claim, expected exactly one"


def drift_hint(readme_drifted: bool, mirrors_drifted: bool) -> str:
    """Tell the reader which files to edit, naming only the ones that are wrong."""
    if readme_drifted and mirrors_drifted:
        return f"Edit the README claims and the mirrors to match {label(SOURCE)}."
    if readme_drifted:
        return f"Edit the README claims to match {label(SOURCE)}."
    return f"Edit the mirrors to match {label(SOURCE)}."


def main(argv: Sequence[str]) -> int:
    if argv:
        raise SystemExit("check_version.py takes no arguments")
    canonical = read_source_version()
    mirrors = read_copies()
    try:
        claims = read_readme_claims()
    except UnanchoredClaim as unanchored:
        print(unanchored_message(unanchored), file=sys.stderr)
        print(UNANCHORED_HINT, file=sys.stderr)
        return 1

    copies = mirrors + claims
    print(f"{label(SOURCE)}: {canonical}")
    for name, value in copies:
        print(f"{name}: {value}")

    drifted = [(name, value) for name, value in copies if value != canonical]
    if drifted:
        sys.stdout.flush()  # keep the listing above the error when both are piped
        print(f"version drift: {label(SOURCE)} says {canonical}", file=sys.stderr)
        for name, value in drifted:
            print(f"  {name} says {value}", file=sys.stderr)
        readme_names = {name for name, _ in claims}
        mirrors_drifted = any(name not in readme_names for name, _ in drifted)
        readme_drifted = any(name in readme_names for name, _ in drifted)
        print(drift_hint(readme_drifted, mirrors_drifted), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
