"""Tests for the version drift guard (Mf-8iq2).

The script lives in curiarium/scripts, outside the API test image, so the
module skips itself there instead of failing the container gate. Every RED case
runs against a throwaway tree, because the real README must never be mutated.
"""

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve()
REPO_ROOT = HERE.parents[3] if len(HERE.parents) > 3 else None
SCRIPT = REPO_ROOT / "curiarium" / "scripts" / "check_version.py" if REPO_ROOT else None
README = REPO_ROOT / "README.md" if REPO_ROOT else None
if REPO_ROOT is None or not SCRIPT.exists() or not README.exists():
    pytest.skip("host-only version guard (not present in the API test image)", allow_module_level=True)

VERSION_LINE = re.compile('__version__ = "([^"]+)"')

# The three rows the guard must print for README.md, and the label each RED names.
README_ROWS = ("README.md badge", "README.md health sample", "README.md current release")

# The full report: the source, the three npm mirrors, the three README claims.
REPORT_LABELS = (
    "curiarium/api/version.py",
    "curiarium/web/package.json",
    "curiarium/web/package-lock.json",
    'curiarium/web/package-lock.json packages[""]',
    *README_ROWS,
)


def canonical_version(root: Path) -> str:
    """Read the version the guard treats as canonical, so no test hardcodes it."""
    match = VERSION_LINE.search((root / "curiarium" / "api" / "version.py").read_text(encoding="utf-8"))
    if match is None:
        raise AssertionError("version.py carries no __version__ assignment")
    return match.group(1)


CANONICAL = canonical_version(REPO_ROOT)

# One mutation per claim site. The script derives ROOT from its own __file__, so a
# copied script inside a synthetic tree needs no monkeypatching at all.
CLAIM_MUTATIONS = (
    ("README.md badge", f"version-{CANONICAL}-blue", "version-9.9.9-blue"),
    ("README.md health sample", f'"version":"{CANONICAL}"', '"version":"9.9.9"'),
    ("README.md current release", f"[{CANONICAL}](CHANGELOG.md)", "[9.9.9](CHANGELOG.md)"),
)

# Legitimate history: published tag shapes, a -zfs twin and "since X" prose. The
# guard names sentences rather than scanning literals, so none of this is drift.
HISTORY_PROSE = (
    "\n\nPublished tags include `6.31.0`, `6.31`, `6`, and `latest`, and each one has a\n"
    "`6.31.0-zfs` twin. The placement rules have been stable since 6.24.0.\n"
)


def make_tree(root: Path, version: str) -> Path:
    """A synthetic repo root holding a copy of the real script and the real README."""
    (root / "curiarium" / "scripts").mkdir(parents=True)
    (root / "curiarium" / "api").mkdir(parents=True)
    (root / "curiarium" / "web").mkdir(parents=True)
    shutil.copy(SCRIPT, root / "curiarium" / "scripts" / "check_version.py")
    shutil.copy(README, root / "README.md")
    (root / "curiarium" / "api" / "version.py").write_text(f'__version__ = "{version}"\n', encoding="utf-8")
    package = {"name": "curiarium-web", "version": version}
    (root / "curiarium" / "web" / "package.json").write_text(json.dumps(package, indent=2) + "\n", encoding="utf-8")
    lockfile = {"name": "curiarium-web", "version": version, "packages": {"": {"name": "curiarium-web", "version": version}}}
    (root / "curiarium" / "web" / "package-lock.json").write_text(json.dumps(lockfile, indent=2) + "\n", encoding="utf-8")
    return root


def run_guard(root: Path) -> subprocess.CompletedProcess[str]:
    """Run the tree's own copy of the guard, the way verify-version would."""
    return subprocess.run(
        [sys.executable, str(root / "curiarium" / "scripts" / "check_version.py")],
        capture_output=True,
        text=True,
        check=False,
        cwd=root,
    )


def readme_append(root: Path, prose: str) -> None:
    """Append prose to the synthetic tree's README, leaving the guarded claims alone."""
    readme = root / "README.md"
    readme.write_text(readme.read_text(encoding="utf-8") + prose, encoding="utf-8")


def readme_with(root: Path, old: str, new: str) -> None:
    """Rewrite one span of the synthetic tree's README, asserting the span exists."""
    readme = root / "README.md"
    text = readme.read_text(encoding="utf-8")
    assert old in text, f"the README no longer carries {old!r}, so this test guards nothing"
    readme.write_text(text.replace(old, new), encoding="utf-8")


def test_the_real_tree_agrees_and_reports_every_readme_claim() -> None:
    """The shipped tree is clean, and the three README claims are actually read."""
    result = run_guard(REPO_ROOT)
    assert result.returncode == 0, result.stderr
    for row in README_ROWS:
        assert f"{row}: {CANONICAL}" in result.stdout


@pytest.mark.parametrize(("row", "old", "new"), CLAIM_MUTATIONS)
def test_a_drifted_claim_reds_and_names_its_row(tmp_path: Path, row: str, old: str, new: str) -> None:
    """Mutating one claim alone is drift, and the report names that row."""
    root = make_tree(tmp_path / "root", CANONICAL)
    readme_with(root, old, new)
    result = run_guard(root)
    assert result.returncode == 1
    assert f"{row} says 9.9.9" in result.stderr


def test_a_bumped_source_reds_on_the_untouched_readme(tmp_path: Path) -> None:
    """A guard that never opened the README would still pass every test above."""
    root = make_tree(tmp_path / "root", "9.9.9")
    result = run_guard(root)
    assert result.returncode == 1
    for row in README_ROWS:
        assert f"{row} says {CANONICAL}" in result.stderr


def test_the_drift_hint_names_the_files_that_are_wrong(tmp_path: Path) -> None:
    """The hint must point at the README, and at both halves only when both drifted."""
    readme_only = make_tree(tmp_path / "readme", CANONICAL)
    readme_with(readme_only, f"version-{CANONICAL}-blue", "version-9.9.9-blue")
    result = run_guard(readme_only)
    assert result.returncode == 1
    assert "Edit the README claims to match curiarium/api/version.py." in result.stderr

    both = make_tree(tmp_path / "both", CANONICAL)
    readme_with(both, f"version-{CANONICAL}-blue", "version-9.9.9-blue")
    package = both / "curiarium" / "web" / "package.json"
    package.write_text(json.dumps({"name": "curiarium-web", "version": "9.9.9"}), encoding="utf-8")
    result = run_guard(both)
    assert result.returncode == 1
    assert "Edit the README claims and the mirrors to match curiarium/api/version.py." in result.stderr


def test_an_ambiguous_claim_fails_as_unanchored(tmp_path: Path) -> None:
    """Two matches are a red, not a silent pick of the first one."""
    root = make_tree(tmp_path / "root", CANONICAL)
    readme = root / "README.md"
    text = readme.read_text(encoding="utf-8")
    duplicate = next(line for line in text.splitlines(keepends=True) if "badge/version-" in line)
    readme.write_text(text + "\n" + duplicate, encoding="utf-8")
    result = run_guard(root)
    assert result.returncode == 1
    assert "found 2 matches for the README.md badge claim, expected exactly one" in result.stderr


def test_historical_literals_do_not_red(tmp_path: Path) -> None:
    """Old tags and "since X" prose are history, not drift: the guard must pass."""
    root = make_tree(tmp_path / "root", CANONICAL)
    readme_append(root, HISTORY_PROSE)
    result = run_guard(root)
    assert result.returncode == 0, result.stderr


def test_a_deleted_claim_fails_as_unanchored(tmp_path: Path) -> None:
    """A reworded sentence must fail loudly instead of silently unguarding itself."""
    root = make_tree(tmp_path / "root", CANONICAL)
    readme = root / "README.md"
    lines = readme.read_text(encoding="utf-8").splitlines(keepends=True)
    kept = [line for line in lines if "badge/version-" not in line]
    assert len(kept) == len(lines) - 1
    readme.write_text("".join(kept), encoding="utf-8")
    result = run_guard(root)
    assert result.returncode == 1
    assert "cannot find the README.md badge claim" in result.stderr
    assert "README_CLAIMS" in result.stderr


def test_the_printout_lists_seven_copies() -> None:
    """The report shape is the contract: source, three npm rows, three README rows."""
    result = run_guard(REPO_ROOT)
    assert result.returncode == 0, result.stderr
    lines = result.stdout.splitlines()
    assert len(lines) == len(REPORT_LABELS)
    assert [line.rsplit(": ", 1)[0] for line in lines] == list(REPORT_LABELS)
    assert {line.rsplit(": ", 1)[1] for line in lines} == {CANONICAL}
