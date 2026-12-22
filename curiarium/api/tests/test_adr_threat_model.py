"""Guard ADR 0004 (token and cookie threat model) and ADR 0005 (file grants).

This is a docs-drift guard, not a behavior test: it keeps the two ADRs naming the
decisions and the code they stand for.

ADR 0004 is now history: `M3-7bb7` landed the signed grants, so 0004 is
`Superseded` and the tests below guard (a) its record of what was decided in
2026-10-29, including the access-log surface it admitted, and (b) its
supersession link to ADR 0005, which is the ADR for the shipped design. The
import-cookie decision (MV-SEC-017) and the `localStorage` acceptance
(MV-SEC-008) are still 0004's and are still pinned here. Deleting 0004 would
remove the only written record of the interim risk that was accepted, so the
supersession is asserted rather than assumed.

Pure pathlib with no imports from the API, consistent with the other doc guards.
The guarded docs live above the API directory, so the module skips itself in the
container, where `curiarium/api` is the whole build context.
"""

import re
from pathlib import Path

import pytest

API_ROOT = Path(__file__).resolve().parents[1]
CURIARIUM_ROOT = API_ROOT.parent

ADR_DIR = CURIARIUM_ROOT.parent / "docs" / "adr"

# Every test below guards an ADR, so the whole module is host-only. The ADRs and
# the README are absent inside the API image (build context is curiarium/api,
# which becomes /app), but requiring both to be missing keeps a half-deleted docs tree failing loudly on a real checkout
# instead of skipping.
if not ADR_DIR.is_dir() and not (CURIARIUM_ROOT.parent / "README.md").exists():
    pytest.skip(
        "ADR 0004 guard is host-only (the API image builds from curiarium/api, so "
        "docs/ is absent)",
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
MIGRATION_TARGET_PHRASE = "file-scoped signed grants"
MIGRATION_TARGET_ADJECTIVE = "short-lived"
MITIGATION_IDENTIFIERS = (
    "AUTH_ACCESS_TOKEN_TTL",
    "stableFileUrl",
    "redactURL",
    "sessionStorage",
)
# ADR 0005 is the shipped grant design; these are the strings that make it
# describe the code rather than a wish: the mint route, its verifier, the log
# fixes and the implementation ticket.
ADR_0005_REQUIRED_STRINGS = (
    "POST /file-grants",
    "require_auth_or_file_grant",
    "log_format",
    "--no-access-log",
    "M3-7bb7",
)


def _read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _lines(path: Path) -> list[str]:
    return _read_text(path).splitlines()


def _adr_0004_path() -> Path:
    matches = sorted(ADR_DIR.glob("0004-*.md"))
    assert len(matches) == 1, (
        f"docs/adr must hold exactly one 0004-*.md file, found: "
        f"{[match.name for match in matches]}"
    )
    return matches[0]


def _adr_text() -> str:
    return _read_text(_adr_0004_path())


def _adr_0005_path() -> Path:
    matches = sorted(ADR_DIR.glob("0005-*.md"))
    assert len(matches) == 1, (
        f"docs/adr must hold exactly one 0005-*.md file, found: "
        f"{[match.name for match in matches]}"
    )
    return matches[0]


def _adr_0005_text() -> str:
    return _read_text(_adr_0005_path())


def _section(text: str, heading: str) -> str:
    """The body of `heading`, up to (excluding) the next markdown heading."""
    match = re.search(rf"^{re.escape(heading)}\s*$", text, re.MULTILINE)
    assert match is not None, f"ADR 0004 has no {heading!r} section"
    following = re.search(r"^#{1,2} ", text[match.end() :], re.MULTILINE)
    body = text[match.end() :]
    return body if following is None else body[: following.start()]


def _decision_section() -> str:
    return _section(_adr_text(), "## Decision")


def _section_after_anchor(lines: list[str], anchor: str) -> list[str]:
    """Lines from the anchor line up to (excluding) the next markdown heading."""
    start = next(
        (index for index, line in enumerate(lines) if anchor in line),
        None,
    )
    assert start is not None, f"ARCHITECTURE_RUNBOOK.md has no {anchor!r} section"
    section: list[str] = []
    for line in lines[start:]:
        if section and line.startswith("#"):
            break
        section.append(line)
    return section


def test_exactly_one_adr_0004_file() -> None:
    assert _adr_0004_path().is_file()


def test_adr_0004_opens_with_its_title() -> None:
    path = _adr_0004_path()
    first_line = _lines(path)[0]
    assert re.match(r"^# ADR 0004: ", first_line), (
        f"{path.name} must open with '# ADR 0004: ', found {first_line!r}"
    )


def test_adr_0004_is_superseded_with_the_required_sections() -> None:
    path = _adr_0004_path()
    text = _adr_text()
    assert "**Status:** Superseded" in text, (
        f"{path.name} is not marked Status: Superseded; the file-URL half of it was "
        "implemented in M3-7bb7 and is now ADR 0005"
    )
    assert "0005" in text, (
        f"{path.name} does not name its successor; a superseded ADR that does not link "
        "the replacement hides which design is live"
    )
    for heading in REQUIRED_ADR_HEADINGS:
        assert heading in text, f"{path.name} is missing the {heading!r} section"


def test_decision_names_the_migration_target() -> None:
    decision = _decision_section()
    assert MIGRATION_TARGET_PHRASE in decision, (
        "the Decision section does not name file-scoped signed grants as the migration "
        "target; a mention in Context does not satisfy the decision"
    )
    assert MIGRATION_TARGET_ADJECTIVE in decision, (
        f"the Decision section does not call the grants {MIGRATION_TARGET_ADJECTIVE}"
    )


def test_adr_anchors_its_mitigations_to_real_code() -> None:
    text = _adr_text()
    for identifier in MITIGATION_IDENTIFIERS:
        assert identifier in text, (
            f"ADR 0004 does not name {identifier!r}; the mitigations must stay anchored to "
            "real code rather than prose"
        )


def test_adr_admits_the_access_log_surface() -> None:
    text = _adr_text().lower()
    assert "access log" in text, (
        "ADR 0004 must keep the record that server access logs once recorded token-bearing "
        "request lines; the superseded ADR is the history, and the history is not edited"
    )


def test_adr_0005_is_the_single_accepted_decision_for_grants() -> None:
    path = _adr_0005_path()
    first_line = _lines(path)[0]
    assert re.match(r"^# ADR 0005: ", first_line), (
        f"{path.name} must open with '# ADR 0005: ', found {first_line!r}"
    )
    text = _adr_0005_text()
    assert "**Status:** Accepted" in text, f"{path.name} is not marked Status: Accepted"
    for heading in REQUIRED_ADR_HEADINGS:
        assert heading in text, f"{path.name} is missing the {heading!r} section"


def test_adr_0005_names_the_grants_the_log_fix_and_the_ticket() -> None:
    text = _adr_0005_text()
    for needle in ADR_0005_REQUIRED_STRINGS:
        assert needle in text, (
            f"ADR 0005 does not name {needle!r}; the decision must stay anchored to the "
            "shipped mint, verifier, log fixes and implementation ticket"
        )
