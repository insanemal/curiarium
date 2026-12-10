"""The ONE canonicaliser for the project SYSTEM vocabulary (`systems.py`).

A system is catalogue compatibility metadata, not the maker and not a tag:
DragonLock is compatible whether Fat Dragon Games or a homebrew set made the
tiles, which is why the field is multi-valued and why its spelling has to be
folded in exactly one place.

These tests pin the two paths as a table of explicit input -> stored output
pairs. The read path is the important half: `systems_from_json` returns the
stored spelling VERBATIM, so a row an older client wrote still reads what it
said and a serialiser can never rewrite the data it describes. The write path
`systems_to_json` is the only canonicaliser, and it folds only the aliases that
are declared - an unknown stays exactly as typed.

The last test is mechanical: this module must import nothing but the stdlib
`json`, because the read-only Curator engine imports it. Mutation: `import db`
or `import schemas` here drags sqlalchemy/fastapi into the Curator's read-only
walk through the engine's own import of this module, and the AST proof fails.
"""

import ast
import sys
from pathlib import Path

import systems
from systems import SYSTEM_ALIASES, SYSTEMS, canonicalise_systems, systems_from_json, systems_to_json

SYSTEMS_PATH = Path(__file__).resolve().parents[1] / "systems.py"


# --- the fold -----------------------------------------------------------------


def test_spellings_of_one_system_fold_to_one_canonical_name() -> None:
    # ONE element, not three: the alias table is what makes the three spellings
    # one system, and the dedupe keeps the first emitted value.
    assert canonicalise_systems(["Dragonlock", "dragon lock", "DragonLock"]) == ["DragonLock"]


def test_a_lowercase_canonical_spelling_folds_through_its_own_alias() -> None:
    assert canonicalise_systems(["openforge"]) == ["OpenForge"]


def test_an_unknown_name_survives_untouched() -> None:
    # Folding is over DECLARED aliases only: `OpenForge Custom` is not a known
    # alias, so it must never be mangled towards `OpenForge`.
    assert canonicalise_systems(["OpenForge Custom"]) == ["OpenForge Custom"]


def test_whitespace_is_tidied_but_an_unknown_keeps_its_words() -> None:
    assert canonicalise_systems(["  My   Homebrew  Set "]) == ["My Homebrew Set"]


def test_order_is_preserved_across_distinct_systems() -> None:
    assert canonicalise_systems(["dragonlock", "TerraTiles"]) == ["DragonLock", "TerraTiles"]


def test_dedupe_is_case_insensitive_on_the_emitted_value() -> None:
    assert canonicalise_systems(["OpenForge", "openforge"]) == ["OpenForge"]


def test_empty_inputs_are_no_systems() -> None:
    assert canonicalise_systems([]) == []
    assert canonicalise_systems(None) == []
    assert canonicalise_systems([""]) == []
    assert canonicalise_systems(["   "]) == []


def test_a_bare_string_is_one_value_not_characters() -> None:
    # Iterating a string character-wise would turn "DragonLock" into a list of
    # one-letter systems; it is one value.
    assert canonicalise_systems("DragonLock") == ["DragonLock"]


def test_a_non_string_entry_is_empty_not_its_repr() -> None:
    # A list where a string belongs must read as empty, never as the literal
    # text `"['x']"`, which would then be stored as a system name.
    assert canonicalise_systems([["x"]]) == []


def test_the_write_path_stores_the_canonical_set() -> None:
    assert systems_to_json(["Dragonlock", "dragon lock", "DragonLock"]) == '["DragonLock"]'


# --- the read path ------------------------------------------------------------


def test_the_read_path_returns_the_stored_spelling_verbatim() -> None:
    # It must NOT rewrite: `dragonlock` was stored by something else and reads
    # back exactly that, proving the read path is not a second canonicaliser.
    assert systems_from_json('["dragonlock"]') == ["dragonlock"]


def test_malformed_columns_read_as_empty_and_never_raise() -> None:
    for raw in ("", "null", "{}", "[1,2]", "not json", None):
        assert systems_from_json(raw) == [], raw


def test_the_read_path_drops_non_string_entries() -> None:
    assert systems_from_json('["DragonLock", 3, null]') == ["DragonLock"]


# --- the vocabulary -----------------------------------------------------------


def test_every_alias_value_is_a_declared_system() -> None:
    assert set(SYSTEM_ALIASES.values()) <= set(SYSTEMS)


def test_every_canonical_name_is_reachable_through_its_own_folded_alias() -> None:
    for name in SYSTEMS:
        assert SYSTEM_ALIASES.get(systems.tidy(name).lower()) == name, name


# --- the zero-app-import proof ------------------------------------------------


def test_systems_imports_only_the_stdlib_json() -> None:
    """The module the Curator engine imports must hold no app import at all.

    Mutation: `import db` / `import schemas` here would drag sqlalchemy/fastapi
    into the Curator's read-only walk through the engine's own import of this
    module, breaking the host tight loop on a machine with only the engine.
    """
    tree = ast.parse(SYSTEMS_PATH.read_text(encoding="utf-8"))

    roots: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            roots.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                raise AssertionError("systems.py must not import relatively: the engine imports it by path")
            roots.add((node.module or "").split(".")[0])

    assert roots == {"json"}, (
        f"systems.py imports {sorted(roots)}: its ONLY import must be the stdlib `json`, "
        "or the read-only engine drags the session/HTTP world into its walk"
    )
    assert roots <= set(sys.stdlib_module_names), (
        f"systems.py imports {sorted(roots - set(sys.stdlib_module_names))}, which is not stdlib"
    )
