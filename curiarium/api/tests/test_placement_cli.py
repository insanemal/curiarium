"""The `--placement` mode of the CLI shim: argv, rendering, and the read-only proof.

`curiarium/scripts/propose_import.py` is argv plus rendering (Mf-yitm), so the
placement mode adds a flag, one renderer and nothing else: the rules live in
`proposal_engine.placement_rows()`. This module pins what the shim must NOT own,
and it proves the promise the flag makes - a full run leaves the tree exactly as it
found it, and neither module contains a call that could change it.

Host-only, like `test_proposal_engine.py`: the API image builds from
`curiarium/api`, so `curiarium/scripts/` is absent in-container and this module
skips itself there.
"""

import ast
import hashlib
import importlib.util
import json
import sys
from pathlib import Path
from types import ModuleType

import pytest

import proposal_engine

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
if not SCRIPTS.is_dir():
    pytest.skip(
        "the proposal engine's CLI shim is host-only (the API image builds from "
        "curiarium/api, so curiarium/scripts/ is absent)",
        allow_module_level=True,
    )

ENGINE = Path(proposal_engine.__file__).resolve()
SHIM_PATH = SCRIPTS / "propose_import.py"

# Every name a write could arrive under. The engine's docstring claims it has no
# write path at all, and a docstring is not a proof.
OS_WRITES = {
    "rename", "replace", "remove", "unlink", "rmdir", "mkdir", "makedirs", "link",
    "symlink",
}
SHUTIL_WRITES = {"move", "copy", "copy2", "copyfile", "copytree", "rmtree"}
PATH_WRITES = {"write_text", "write_bytes", "rename", "unlink", "mkdir", "touch"}
WRITE_MODE_FLAGS = set("wax+")


# --- helpers --------------------------------------------------------------

def write_models(folder: Path, count: int = 1, suffix: str = ".stl") -> None:
    for index in range(count):
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"model{index}{suffix}").write_bytes(b"solid\n")


def tree_digest(root: Path) -> str:
    """Relative path, kind, size and bytes of everything: a whole-tree fingerprint."""
    digest = hashlib.sha256()
    for path in sorted(root.rglob("*"), key=lambda item: item.as_posix()):
        rel = path.relative_to(root).as_posix()
        if path.is_dir():
            digest.update(f"dir {rel}\n".encode())
            continue
        data = path.read_bytes()
        digest.update(
            f"file {rel} {len(data)} {hashlib.sha256(data).hexdigest()}\n".encode()
        )
    return digest.hexdigest()


def write_calls(path: Path) -> list:
    """Every write-shaped call the module's AST contains, as readable strings.

    Read statically rather than by monkeypatching `os`: a call behind a branch a test
    does not take is still a write path, and that is the case this audit exists for.
    """
    tree = ast.parse(path.read_text(encoding="utf-8"))
    found = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if isinstance(func, ast.Name) and func.id == "open":
            mode_node = node.args[1] if len(node.args) > 1 else next(
                (keyword.value for keyword in node.keywords if keyword.arg == "mode"), None
            )
            mode = "r" if mode_node is None else getattr(mode_node, "value", None)
            if isinstance(mode, str) and WRITE_MODE_FLAGS & set(mode):
                found.append(f"open(..., {mode!r}) line {node.lineno}")
            continue
        if not isinstance(func, ast.Attribute):
            continue
        if func.attr in PATH_WRITES:
            found.append(f"{func.attr}() line {node.lineno}")
        base = func.value
        if isinstance(base, ast.Name) and base.id == "os" and func.attr in OS_WRITES:
            found.append(f"os.{func.attr}() line {node.lineno}")
        if isinstance(base, ast.Name) and base.id == "shutil" and func.attr in SHUTIL_WRITES:
            found.append(f"shutil.{func.attr}() line {node.lineno}")
    return found


@pytest.fixture(scope="module")
def shim() -> ModuleType:
    """The CLI shim, executed by path the way a bare host python runs it."""
    spec = importlib.util.spec_from_file_location("propose_import_shim_placement", SHIM_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def build_tree(root: Path) -> None:
    """One tree with an in-place row, a moving row and a vendor container."""
    write_models(root / "Plain Product")
    write_models(root / "import" / "Stagetop")
    write_models(root / "Artisan Guild" / "Artisan Guild - Sunken Kingdom")
    write_models(root / "Artisan Guild" / "Artisan Guild - Bloodright")
    write_models(root / "Artisan Guild" / "Artisan Guild - Scarlet Scourge")


# --- argv ------------------------------------------------------------------

def test_placement_json_is_one_report_object(shim: ModuleType, tmp_path: Path, capsys) -> None:
    """`--placement --json` dumps the artefact, not a list of per-folder proposals.

    Mutation: route `--placement` through the ordinary per-candidate loop and the
    report loses its `placement_rule_set`, `undecided` classes and per-row `moves` -
    the four keys the operator is being asked to review.
    """
    build_tree(tmp_path)
    assert shim.main(["--root", str(tmp_path), "--placement", "--json"]) == 0
    report = json.loads(capsys.readouterr().out)
    for key in ("rows", "totals", "by_rule", "undecided", "placement_rule_set",
                "rule_set", "scan_seconds", "containers"):
        assert key in report, key
    assert report["kind"] == "placement"
    assert report["placement_rule_set"]["stamp"] == proposal_engine.PLACEMENT_RULE_SET_STAMP
    assert report["rule_set"]["stamp"] == proposal_engine.RULE_SET_STAMP
    assert [item["class"] for item in report["undecided"]] == [
        "casing-variant", "ambiguous-vendor", "two-vendors", "spans-folders",
    ]


def test_text_mode_prints_zero_moves_and_the_destination(shim: ModuleType, tmp_path: Path,
                                                        capsys) -> None:
    """The text report says `0 moves -> same path`, or the destination a row would get.

    Mutation: print the proposed path for an in-place row (or "1 moves -> same path")
    and the one sentence the operator reads stops matching the move list.
    """
    build_tree(tmp_path)
    assert shim.main(["--root", str(tmp_path), "--placement"]) == 0
    output = capsys.readouterr().out
    assert "placement rule set 1 " in output
    assert "detect rule set 2 " in output
    assert "(unchanged: placement does not consult it)" in output
    assert "0 moves -> same path" in output
    assert "1 moves -> Stagetop" in output
    assert "Artisan Guild/Artisan Guild - Sunken Kingdom" in output
    assert output.endswith("\n\n"), "the report ends with a blank line"
    assert "summary" in output and "undecided" in output


# --- the read-only proof ---------------------------------------------------

def test_a_placement_run_leaves_the_tree_byte_identical(shim: ModuleType, tmp_path: Path,
                                                        capsys) -> None:
    """AC-7, dynamic half: every path, size and byte is identical after a full run.

    Mutation: add a rename, a mkdir or a "tidy this folder" step to the placement
    path and the digest changes - which is the only evidence the operator has that a
    dry run over the live mount cannot damage it.
    """
    build_tree(tmp_path)
    before = tree_digest(tmp_path)
    assert shim.main(["--root", str(tmp_path), "--placement", "--json"]) == 0
    assert shim.main(["--root", str(tmp_path), "--placement"]) == 0
    capsys.readouterr()
    assert tree_digest(tmp_path) == before


def test_neither_module_contains_a_write_call() -> None:
    """AC-7, static half: no rename/unlink/mkdir/copy/open-for-write anywhere.

    Mutation: someone adds a write to the placement path (even behind a branch no
    test takes) and this audit reds - a dynamic hash can only prove the branch that
    ran was harmless.
    """
    assert write_calls(ENGINE) == []
    assert write_calls(SHIM_PATH) == []
    assert ENGINE == SCRIPTS.parent / "api" / "proposal_engine.py"
    # The audit reads a real file: an empty result from a wrong path would pass.
    assert "def placement_rows(" in ENGINE.read_text(encoding="utf-8")


def test_the_shim_defines_no_placement_rule_of_its_own(shim: ModuleType) -> None:
    """Placement lives in the engine; a rule in the shim would be the fork starting.

    Mutation: hand a `VENDOR_CANONICAL` copy (or a local `placement_rows`) to the
    shim and the CLI keeps printing plausible placements while the API can never
    answer the same question.
    """
    for name in ("placement_rows", "placement", "VENDOR_CANONICAL"):
        assert not hasattr(shim, name), name
    assert shim.proposal_engine is sys.modules["proposal_engine"]
    assert Path(shim.proposal_engine.__file__).resolve() == ENGINE
    tree = ast.parse(SHIM_PATH.read_text(encoding="utf-8"))
    defined = {node.name for node in tree.body if isinstance(node, ast.FunctionDef)}
    assert "render_placement" in defined
    assert not defined & {"placement_rows", "placement", "vendor_vocabulary", "scan_levels"}


# --- --split ---------------------------------------------------------------

def test_split_names_a_container_whose_children_are_rows(shim: ModuleType, tmp_path: Path,
                                                        capsys) -> None:
    """`--split` is honoured, and without it the same folder is one row.

    Mutation: ignore `--split` (or apply it when `--placement` is absent) and the
    operator cannot ask about a landing zone whose name the engine does not know.
    """
    write_models(tmp_path / "Bundles" / "One")
    write_models(tmp_path / "Bundles" / "Two")

    assert shim.main(["--root", str(tmp_path), "--placement", "--json"]) == 0
    plain = json.loads(capsys.readouterr().out)
    assert [row["current"] for row in plain["rows"]] == ["Bundles"]

    assert shim.main(
        ["--root", str(tmp_path), "--placement", "--split", "Bundles", "--json"]
    ) == 0
    split = json.loads(capsys.readouterr().out)
    assert [row["current"] for row in split["rows"]] == ["Bundles/One", "Bundles/Two"]
    assert all(row["moves"] == 1 for row in split["rows"])
    assert split["containers"][0]["role"] == "split-container"
