"""Bind the enrichment door's licence table to the browser's display map (Mf-er33).

Two hand-maintained tables answer the same question in two languages:

* ``curiarium/api/proposal_engine.py``'s ``LICENCE_TABLE`` is the WRITE path. It is
  what ``bundle_enrich.licence_from_page`` normalises a page's token through, so a
  key it lacks is a licence the door cannot name - the value is echoed verbatim and
  the row stores whatever the vendor typed;
* ``curiarium/web/src/lib/licence.ts``'s ``CANONICAL`` is the DISPLAY path. It is what
  every surface prints, including the raw stored value the write path let through.

Drift between them is silent in the worst way: the door writes a label no screen
would print, or a screen prints a label the door would never write. Nothing at
runtime compares them, and they cannot share a source without a build step for two
languages that do not otherwise talk. So this guard compares the folded key sets in
both directions, and asserts each direction's exception as an exact set.

What each direction means:

* API-minus-web is exactly ``{"cczero"}``: ``cc_zero`` is an API-side alias for CC0
  that the browser map does not need, because the browser folds ``cc0``, ``pd0`` and
  ``publicdomain`` itself. Asserted, not tolerated - a tolerance here would make the
  both-directions claim fiction;
* web-minus-API is exactly the eight spellings the display path knows and the write
  path deliberately does not (``attribution``, ``ccnd`` and friends, plus the prose
  BY-NC-ND form whose value the reference library never stores). Adding them to
  ``LICENCE_TABLE`` would widen the enrichment door's accepted vocabulary past the
  eleven values the library actually holds, which is the scope this plan set on
  purpose.

Honest residual, because a guard that oversells itself is worse than none:

* it binds the folded KEY SETS, not the matching logic. Neither side is asked what it
  would do with an unknown token, and neither ``foldLicence`` nor
  ``_TOKEN_SEPARATORS`` is executed here - the fold is reimplemented once in
  ``_fold`` and compared;
* the fold discards everything that is not a letter or a digit, so two keys differing
  only by punctuation compare equal on both sides by construction;
* labels are NOT compared. ``cc`` is in both maps on purpose (a version-less family
  token), but nothing here says the two sides must agree about which label CC0 gets.

The web tree is parsed, never imported: no node, no bundler, and no import of the
API's world either - ``proposal_engine`` is a pure module, which is exactly why it can
be imported here.

Host-only, like ``test_junk_vocabulary_mirror.py``: the API image builds from
``curiarium/api``, so ``curiarium/web/`` is absent in-container and this module skips
itself. ``Path(__file__).resolve().parents[3]`` *raises* ``IndexError`` there (the
build context is shallower than the repository), which is why the index is guarded
rather than only the path's existence.
"""

import re
from pathlib import Path
from typing import FrozenSet, Optional

import pytest

import proposal_engine

HERE = Path(__file__).resolve()
REPO_ROOT = HERE.parents[3] if len(HERE.parents) > 3 else None
WEB: Optional[Path] = (
    REPO_ROOT / "curiarium" / "web" / "src" / "lib" / "licence.ts" if REPO_ROOT is not None else None
)

if WEB is None or not WEB.exists():
    pytest.skip(
        "the licence table mirror guard is host-only (the API image builds from curiarium/api, so "
        "curiarium/web/src/lib/licence.ts is absent)",
        allow_module_level=True,
    )

# ``const CANONICAL: ReadonlyMap<string, string> = new Map([ ... ]);`` and nothing
# else: the annotation carries no ``=``, so the first ``=`` ends the declaration and
# the body is scanned for pair literals only.
_CANONICAL_DECLARATION = r"const\s+CANONICAL\s*:[^=]*=\s*new\s+Map\(\[(.*?)\]\);"
# One entry is a double-quoted key and a double-quoted label, so a comment written
# between entries can never be read as data.
_CANONICAL_PAIR = re.compile(r'\[\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"\s*\]')

# The API table's one key with no browser twin: `cc_zero` folds to `cczero`, and
# `licence.ts` spells that deed `cc0`/`pd0`/`publicdomain` instead.
API_ONLY: FrozenSet[str] = frozenset({"cczero"})

# The browser's extra spellings the write path keeps OUT on purpose (see the module
# docstring): recognised for DISPLAY, not accepted as a stored token by the door.
# `ccncnd` is NOT here: the API's own `cc_nc_nd` folds to the same key already.
WEB_ONLY: FrozenSet[str] = frozenset({
    "attribution",
    "attributionsharealike",
    "attributionnoncommercial",
    "attributionnoncommercialsharealike",
    "attributionnoderivatives",
    "attributionnoncommercialnoderivatives",
    "ccnd",
    "creativecommonsattributionnoncommercialnoderivatives",
})


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _fold(raw: str) -> str:
    """Fold a key the way ``foldLicence`` folds it: lowercase, then letters and digits only.

    Reimplemented rather than imported: the TypeScript is parsed, not run. Keys are
    folded to alnum, so a future entry that needed a decoded escape would fold into
    something neither side can match and red here, never compare equal by accident.
    """
    return re.sub(r"[^a-z0-9]+", "", raw.lower())


def _web_keys() -> FrozenSet[str]:
    """The folded keys of ``CANONICAL``, out of ``licence.ts`` by regex."""
    source = _read(WEB)  # type: ignore[arg-type]
    match = re.search(_CANONICAL_DECLARATION, source, re.DOTALL)
    assert match is not None, "licence.ts no longer declares CANONICAL in the expected form"
    pairs = _CANONICAL_PAIR.findall(match.group(1))
    assert pairs, "licence.ts's CANONICAL map is no longer a list of [\"<key>\", \"<label>\"] pairs"
    return frozenset(_fold(key) for key, _label in pairs)


def _api_keys() -> FrozenSet[str]:
    """The folded keys of ``LICENCE_TABLE``, which is the enrichment door's vocabulary."""
    return frozenset(_fold(key) for key in proposal_engine.LICENCE_TABLE)


def test_the_api_side_has_exactly_one_key_the_browser_does_not() -> None:
    """`cc_zero` is the API's own alias; every other key the door normalises is displayable."""
    api_only = _api_keys() - _web_keys()

    assert api_only == API_ONLY, (
        f"{sorted(api_only - API_ONLY)} added to LICENCE_TABLE with no licence.ts twin, "
        f"{sorted(API_ONLY - api_only)} gone from it"
    )


def test_the_browser_side_has_exactly_eight_spellings_the_door_does_not_accept() -> None:
    """The display path knows eight spellings the write path must never widen to."""
    web_only = _web_keys() - _api_keys()

    assert len(web_only) == 8, web_only
    assert web_only == WEB_ONLY, (
        f"{sorted(web_only - WEB_ONLY)} recognised by licence.ts but not enumerated here, "
        f"{sorted(WEB_ONLY - web_only)} enumerated here but gone from licence.ts"
    )


def test_both_sides_still_agree_about_the_versionless_family_token() -> None:
    """`cc` is in both maps on purpose: the family is known, the version is not.

    Pinned separately because it is the one entry that reads like a gap on either
    side, and a future tidy-up that deleted it as "no version" would be deleting the
    value 41 rows of the reference library actually store.
    """
    assert "cc" in _api_keys()
    assert "cc" in _web_keys()
