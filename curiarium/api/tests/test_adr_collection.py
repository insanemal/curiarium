"""Guard ADR 0003 (retiring Asset.collection) against documentation drift.

This is a docs-drift guard, not a behavior test: it keeps the ADR
naming the decision it stands for.

Pure pathlib with no imports from the API, consistent with the other doc guards.
The guarded docs live above the API directory, so the module skips itself in the
container, where `curiarium/api` is the whole build context.
"""

from pathlib import Path

import pytest

API_ROOT = Path(__file__).resolve().parents[1]
CURIARIUM_ROOT = API_ROOT.parent
REPO_ROOT = CURIARIUM_ROOT.parent

ADR_DIR = CURIARIUM_ROOT.parent / "docs" / "adr"

# Every test below guards ADR 0003 and/or the runbook, so the whole module is
# host-only. Both paths are absent inside the API image (build context is
# curiarium/api, which becomes /app), but requiring both to be missing keeps a
# half-deleted docs tree failing loudly on a real checkout instead of skipping.
if not ADR_DIR.is_dir() and not (REPO_ROOT / "README.md").exists():
    pytest.skip(
        "ADR guard is host-only (the API image builds from curiarium/api, so "
        "the repo README.md and docs/ are absent)",
        allow_module_level=True,
    )

REQUIRED_ADR_HEADINGS = (
    "## Context",
    "## Decision",
    "## Consequences",
    "## Alternatives considered",
    "## Rollback",
    "## Verification",
    "## Superseding conditions",
)


def _read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _lines(path: Path) -> list[str]:
    return _read_text(path).splitlines()


def _adr_0003_path() -> Path:
    matches = sorted(ADR_DIR.glob("0003-*.md"))
    assert len(matches) == 1, (
        f"docs/adr must hold exactly one 0003-*.md file, found: "
        f"{[match.name for match in matches]}"
    )
    return matches[0]


def test_exactly_one_adr_0003_file() -> None:
    assert _adr_0003_path().is_file()


def test_adr_0003_is_accepted_with_the_required_sections() -> None:
    adr_path = _adr_0003_path()
    text = _read_text(adr_path)
    assert "**Status:** Accepted" in text, f"{adr_path.name} is not marked Status: Accepted"
    for heading in REQUIRED_ADR_HEADINGS:
        assert heading in text, f"{adr_path.name} is missing the {heading!r} section"


def test_adr_0003_retires_collection() -> None:
    text = _read_text(_adr_0003_path()).lower()
    assert "retir" in text, (
        f"{_adr_0003_path().name} does not state that Asset.collection is being retired"
    )
