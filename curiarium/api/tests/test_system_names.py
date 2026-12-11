"""The ONE canonicaliser for the project SYSTEM vocabulary (`systems.py`).

A system is catalogue compatibility metadata, not the maker and not a tag: a
`Kestrel Grid` tile is compatible whether `Grimhollow Forge` or a homebrew set
made it, which is why the field is multi-valued and why its spelling has to be
folded in exactly one place.

Since `Mf-im8f` this module is PURE MECHANISM: which systems a library has is
that library's data, so the alias table is an ARGUMENT and its default folds
nothing. A fresh install has no vocabulary, and `aliases=None` says exactly
that - a spelling is tidied and otherwise left alone.

These tests pin the two paths as explicit input -> stored output pairs. The read
path is the important half: `systems_from_json` returns the stored spelling
VERBATIM, so a row an older client wrote still reads what it said and a
serialiser can never rewrite the data it describes. The write path
`systems_to_json` is the only canonicaliser, and it folds only the aliases it is
handed - an unknown stays exactly as typed.

The last test is mechanical: this module must import nothing but the stdlib,
because the read-only Curator engine imports it. Mutation: `import db` or
`import schemas` here drags sqlalchemy/fastapi into the Curator's read-only walk
through the engine's own import of this module, and the AST proof fails.
"""

import ast
import sys
from pathlib import Path

from systems import canonicalise_systems, systems_from_json, systems_to_json, tidy

SYSTEMS_PATH = Path(__file__).resolve().parents[1] / "systems.py"

# The operator's confirmed vocabulary, as the write path receives it: folded
# spelling -> display spelling, the shape `canonicalise_systems` takes.
KESTREL_ALIASES = {"kestrel grid": "KestrelGrid"}


# --- tidy ---------------------------------------------------------------------


def test_tidy_trims_and_collapses_interior_whitespace() -> None:
    assert tidy("  Kestrel   Grid ") == "Kestrel Grid"
    assert tidy("\tKestrel\nGrid\t") == "Kestrel Grid"


def test_tidy_makes_a_non_string_empty_not_its_repr() -> None:
    # A list where a string belongs must read as empty, never as the literal text
    # `"['x']"`, which would then be stored as a system name.
    for value in (None, 3, ["x"], {"a": "b"}):
        assert tidy(value) == "", value


# --- the fold -----------------------------------------------------------------


def test_whitespace_is_tidied_but_the_words_are_kept() -> None:
    assert canonicalise_systems(["  a  b "]) == ["a b"]


def test_a_declared_alias_folds_a_second_spelling_onto_the_operators_choice() -> None:
    assert canonicalise_systems(["Kestrel Grid", "kestrel  grid"], aliases=KESTREL_ALIASES) == [
        "KestrelGrid"
    ]


def test_with_no_alias_table_a_spelling_is_not_folded_at_all() -> None:
    # A fresh install has no vocabulary, so nothing may be folded onto a name the
    # operator never agreed to: the typed spelling (tidied) is the stored value.
    assert canonicalise_systems(["Kestrel Grid"], aliases=None) == ["Kestrel Grid"]
    assert canonicalise_systems(["kestrel grid"], aliases=None) == ["kestrel grid"]


def test_an_undeclared_name_survives_untouched() -> None:
    # Folding is over DECLARED aliases only: `Kestrel Grid Custom` is not a known
    # alias, so it must never be mangled towards `KestrelGrid`.
    assert canonicalise_systems(
        ["Kestrel Grid Custom"], aliases=KESTREL_ALIASES
    ) == ["Kestrel Grid Custom"]


def test_order_is_preserved_across_distinct_systems() -> None:
    assert canonicalise_systems(["Hollow Floor", "Kestrel Grid"], aliases=KESTREL_ALIASES) == [
        "Hollow Floor",
        "KestrelGrid",
    ]


def test_dedupe_is_case_insensitive_on_the_emitted_value() -> None:
    assert canonicalise_systems(["Ember Tiles", "ember tiles"]) == ["Ember Tiles"]


def test_empty_inputs_are_no_systems() -> None:
    assert canonicalise_systems([]) == []
    assert canonicalise_systems(None) == []
    assert canonicalise_systems([""]) == []
    assert canonicalise_systems(["   "]) == []


def test_a_bare_string_is_one_value_not_characters() -> None:
    # Iterating a string character-wise would turn "Kestrel Grid" into a list of
    # one-letter systems; it is one value.
    assert canonicalise_systems("Kestrel Grid") == ["Kestrel Grid"]


def test_a_non_string_entry_is_empty_not_its_repr() -> None:
    assert canonicalise_systems([["x"]]) == []


# --- the write path -----------------------------------------------------------


def test_the_write_path_stores_the_canonical_set() -> None:
    assert (
        systems_to_json(["Kestrel Grid", "kestrel grid"], aliases=KESTREL_ALIASES)
        == '["KestrelGrid"]'
    )


def test_the_write_path_with_no_aliases_stores_the_tidied_spelling() -> None:
    assert systems_to_json(["  Kestrel   Grid "]) == '["Kestrel Grid"]'


def test_the_two_paths_round_trip() -> None:
    written = systems_to_json(["Kestrel Grid", "Hollow Floor"], aliases=KESTREL_ALIASES)
    assert systems_from_json(written) == ["KestrelGrid", "Hollow Floor"]
    assert systems_from_json(written) == canonicalise_systems(
        ["Kestrel Grid", "Hollow Floor"], aliases=KESTREL_ALIASES
    )


# --- the read path ------------------------------------------------------------


def test_the_read_path_returns_the_stored_spelling_verbatim() -> None:
    # It must NOT rewrite: `kestrel grid` was stored by something else and reads
    # back exactly that, proving the read path is not a second canonicaliser.
    assert systems_from_json('["kestrel grid"]') == ["kestrel grid"]


def test_malformed_columns_read_as_empty_and_never_raise() -> None:
    for raw in ("", "null", "{}", "[1,2]", "not json", None):
        assert systems_from_json(raw) == [], raw


def test_the_read_path_drops_non_string_entries() -> None:
    assert systems_from_json('["Kestrel Grid", 3, null]') == ["Kestrel Grid"]


# --- the zero-app-import proof ------------------------------------------------


def test_systems_imports_only_the_stdlib() -> None:
    """The module the Curator engine imports must hold no app import at all.

    Mutation: `import db` / `import schemas` here would drag sqlalchemy/fastapi
    into the Curator's read-only walk through the engine's own import of this
    module, breaking the host tight loop on a machine with only the engine.

    The allowed set is the module's ACTUAL import list, read from the file and
    pinned here: `json` for the two JSON helpers and `Mapping`/`Optional` for the
    alias argument's type. Nothing else may appear - and nothing may appear
    relatively, because the engine imports this module by path.
    """
    tree = ast.parse(SYSTEMS_PATH.read_text(encoding="utf-8"))

    roots: set[str] = set()
    typing_names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            roots.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                raise AssertionError("systems.py must not import relatively: the engine imports it by path")
            root = (node.module or "").split(".")[0]
            roots.add(root)
            if root == "typing":
                typing_names.update(alias.name for alias in node.names)

    assert roots == {"json", "typing"}, (
        f"systems.py imports {sorted(roots)}: its imports must be exactly the stdlib "
        "`json` and `typing`, or the read-only engine drags the session/HTTP world "
        "into its walk"
    )
    # The whole import list, read from the module: `json` for the two helpers and the
    # two typing names the alias argument is annotated with. Nothing else may appear.
    assert typing_names == {"Mapping", "Optional"}, (
        f"systems.py imports {sorted(typing_names)} from typing: the alias argument's "
        "annotation is `Mapping[str, str] | None`, and nothing may add reach here"
    )
    assert roots <= set(sys.stdlib_module_names), (
        f"systems.py imports {sorted(roots - set(sys.stdlib_module_names))}, which is not stdlib"
    )
