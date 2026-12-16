"""The `--placement` and `--diff` modes of the CLI shim: argv, rendering, read-only proof.

`curiarium/scripts/propose_import.py` is argv plus rendering (Mf-yitm), so the
placement mode adds flags, two renderers and nothing else: the rules live in
`proposal_engine.placement_rows()` and the row-level diff in
`proposal_engine.placement_diff()`. This module pins what the shim must NOT own, and
it proves the promise the flags make - a full run leaves the tree exactly as it
found it, `--diff` only READS a previous artefact, and neither module contains a call
that could change the tree.

Host-only, like `test_proposal_engine.py`: the API image builds from
`curiarium/api`, so `curiarium/scripts/` is absent in-container and this module
skips itself there.
"""

import ast
import hashlib
import importlib.util
import json
import sys
import zipfile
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


def write_zip(path: Path, members) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as archive:
        for name, text in members:
            archive.writestr(name, text)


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
    """One tree with an in-place row, a moving row and a maker container."""
    write_models(root / "Plain Product")
    write_models(root / "import" / "Rookspire")
    write_models(root / "Grimhollow Forge" / "Grimhollow Forge - Sunken Kingdom")
    write_models(root / "Grimhollow Forge" / "Grimhollow Forge - Bloodright")
    write_models(root / "Grimhollow Forge" / "Grimhollow Forge - Scarlet Scourge")


def build_ambiguous(root: Path) -> None:
    """A maker container whose children name a DIFFERENT maker: `ambiguous-vendor`."""
    for name in ("Kestrel Works - Blue", "Kestrel Works - Red",
                 "Kestrel Works - Green"):
        write_models(root / "Grimhollow Forge" / name)


def write_vocabulary(root: Path) -> Path:
    """The invented library's confirmed names, as the `--vocabulary` JSON file.

    The engine ships no maker or system names (`Mf-im8f`), so a CLI run that wants
    `Grimhollow Forge` to be DECLARED must hand the shim the operator's vocabulary.
    Written BESIDE the scanned root, never inside it, so it cannot become a row.
    """
    path = root.parent / f"{root.name}-vocabulary.json"
    path.write_text(json.dumps({
        "makers": ["Grimhollow Forge", "Kestrel Works", "Rookspire Foundry"],
        "systems": ["Kestrel Grid"],
        "aliases": {"Kestrelgrid": "Kestrel Grid"},
    }), encoding="utf-8")
    return path


@pytest.fixture()
def vocab(tmp_path: Path) -> Path:
    return write_vocabulary(tmp_path)


# --- argv ------------------------------------------------------------------

def test_placement_json_is_one_report_object(
    shim: ModuleType, tmp_path: Path, vocab: Path, capsys
) -> None:
    """`--placement --json` dumps the artefact, not a list of per-folder proposals.

    Mutation: route `--placement` through the ordinary per-candidate loop and the
    report loses its `placement_rule_set`, `versions`, `snapshot` and per-row `moves` -
    the keys the operator is being asked to review.
    """
    build_tree(tmp_path)
    assert shim.main([
        "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab), "--json"
    ]) == 0
    report = json.loads(capsys.readouterr().out)
    for key in ("rows", "totals", "by_rule", "undecided", "placement_rule_set",
                "rule_set", "scan_seconds", "containers", "versions", "snapshot",
                "makers", "vendors", "systems", "candidates", "unlisted_makers",
                "system_unresolved", "archive_reads", "handle_claims"):
        assert key in report, key
    assert report["kind"] == "placement"
    assert report["versions"] == {
        "curator": proposal_engine.CURATOR_VERSION,
        "doc_reader": proposal_engine.DOC_READER_VERSION,
    }
    assert report["placement_rule_set"]["stamp"] == proposal_engine.PLACEMENT_RULE_SET_STAMP
    assert report["rule_set"]["stamp"] == proposal_engine.RULE_SET_STAMP
    assert set(report["rule_set"]) == {"version", "stamp"}, (
        "the served payload keeps exactly version+stamp: the engine versions live in "
        "the artefact, never in the rule set"
    )
    assert [item["class"] for item in report["undecided"]] == [
        "casing-variant", "ambiguous-vendor", "two-vendors", "spans-folders",
        "system-unresolved",
    ]


def test_text_mode_prints_zero_moves_and_the_destination(
    shim: ModuleType, tmp_path: Path, vocab: Path, capsys
) -> None:
    """The text report says `0 moves -> same path`, or the destination a row would get.

    Mutation: print the proposed path for an in-place row (or "1 moves -> same path")
    and the one sentence the operator reads stops matching the move list.
    """
    build_tree(tmp_path)
    assert shim.main([
        "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab)
    ]) == 0
    output = capsys.readouterr().out
    assert f"placement rule set {proposal_engine.PLACEMENT_VERSION} " in output
    assert "detect rule set 2 " in output
    assert "(unchanged: placement does not consult it)" in output
    assert "0 moves -> same path" in output
    assert "1 moves -> Rookspire" in output
    assert "Grimhollow Forge/Grimhollow Forge - Sunken Kingdom" in output
    assert output.endswith("\n\n"), "the report ends with a blank line"
    assert "summary" in output and "undecided" in output


def test_text_mode_prints_the_versions_and_the_widened_rule_id(
    shim: ModuleType, tmp_path: Path, vocab: Path, capsys
) -> None:
    """The header names BOTH engine versions and a row carries maker, system and docs.

    `ambiguous-vendor` is the longest rule id (16), which is why the column is 16
    wide: a 14-wide column would run the maker into the rule.

    Mutation: drop the `computed by` line and two reports from two engines look
    comparable; narrow the column and `ambiguous-vendor` collides with the maker.
    """
    build_ambiguous(tmp_path)
    assert shim.main([
        "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab)
    ]) == 0
    output = capsys.readouterr().out

    assert (
        f"computed by Curator {proposal_engine.CURATOR_VERSION} / "
        f"reader {proposal_engine.DOC_READER_VERSION}"
    ) in output
    row_lines = [
        line for line in output.splitlines()
        if line.startswith("Grimhollow Forge/Kestrel Works - Blue")
    ]
    assert row_lines, output
    line = row_lines[0]
    assert "ambiguous-vendor" in line
    assert "Kestrel Works" in line
    assert line.index("ambiguous-vendor") > line.index("Grimhollow Forge/Kestrel Works - Blue")
    assert " docs " in line
    assert f"rule {'ambiguous-vendor':<16}" in output, "the summary column is widened too"


def test_a_seven_zip_container_prints_unread(
    shim: ModuleType, tmp_path: Path, vocab: Path, capsys
) -> None:
    """A `.7z` container says `unread` beside its `0 models`, never just `0 models`.

    `Mf-s1e4` gave `.7z` a reader, so an EMPTY file is now a valid empty archive;
    the fixture is deliberately corrupt bytes so the unread clause still has a reason
    to print.

    Mutation: print the container census without the unread clause and a 160 GB
    container reads as measured emptiness.
    """
    (tmp_path / "Grimhollow Forge").mkdir(parents=True)
    (tmp_path / "Grimhollow Forge" / "Grimhollow Forge - One.7z").write_bytes(b"not a 7z\n")
    (tmp_path / "Grimhollow Forge" / "Grimhollow Forge - Two.7z").write_bytes(b"not a 7z\n")
    assert shim.main([
        "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab)
    ]) == 0
    output = capsys.readouterr().out

    container_lines = [
        line for line in output.splitlines()
        if line.strip().startswith("Grimhollow Forge ") and "vendor-container" in line
    ]
    assert container_lines, output
    assert "0 models" in container_lines[0]
    assert "unread" in container_lines[0], "a zero beside an unread archive is not emptiness"
    assert ".7z unreadable" in output
    assert "read [.zip]" not in output, "no zip was read, so none is claimed"


# --- --diff ---------------------------------------------------------------

def test_diff_requires_placement(
    shim: ModuleType, tmp_path: Path, vocab: Path, capsys
) -> None:
    """`--diff` without `--placement` is an argv error; with it, a READ of a file.

    The header states the live-mount caveat, both runs' `taken_at` and stamps, and the
    OLD -> NEW rule-id map, because a rule change in the body is a DIFFERENT DECISION
    and not a renamed id.

    Mutation: let `--diff` run alone and it compares a report against nothing; print
    the bodies without the header and two live runs look like a frozen snapshot.
    """
    build_tree(tmp_path)
    with pytest.raises(SystemExit) as escaped:
        shim.main(["--root", str(tmp_path), "--diff", str(tmp_path / "previous.json")])
    assert escaped.value.code != 0
    assert "requires --placement" in capsys.readouterr().err

    previous_path = tmp_path / "previous.json"
    assert shim.main([
        "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab), "--json"
    ]) == 0
    previous = json.loads(capsys.readouterr().out)
    # Written by the TEST, never by the shim: `--diff` only reads this file.
    previous_path.write_text(json.dumps(previous), encoding="utf-8")

    assert shim.main(
        ["--root", str(tmp_path), "--placement", "--vocabulary", str(vocab),
         "--diff", str(previous_path)]
    ) == 0
    output = capsys.readouterr().out
    assert proposal_engine.LIVE_MOUNT_NOTE in output, "the caveat is the point of the header"
    assert previous["snapshot"]["taken_at"] in output
    assert output.count("taken_at") >= 2, "both runs are stated"
    assert previous["placement_rule_set"]["stamp"] in output
    assert proposal_engine.PLACEMENT_RULE_SET_STAMP in output
    assert proposal_engine.RULE_SET_STAMP in output
    for (old, _kind), new in proposal_engine.LEGACY_PLACEMENT_RULES.items():
        assert f"{old:<16}" in output and f"-> {new}" in output
    for section in ("added rows", "removed rows", "destination changed",
                    "rule changed", "evidence changed"):
        assert section in output, section
    assert output.count("(none)") >= 5, "same tree, same run: every section is empty"

    assert shim.main(
        ["--root", str(tmp_path), "--placement", "--vocabulary", str(vocab),
         "--diff", str(previous_path), "--json"]
    ) == 0
    diff = json.loads(capsys.readouterr().out)
    for key in ("header", "added", "removed", "changed"):
        assert key in diff, key
    assert diff["header"]["before"]["versions"] == previous["versions"]


# --- the read-only proof ---------------------------------------------------

def test_a_placement_run_leaves_the_tree_byte_identical(
    shim: ModuleType, tmp_path: Path, vocab: Path, capsys
) -> None:
    """AC-7, dynamic half: every path, size and byte is identical after a full run.

    Mutation: add a rename, a mkdir or a "tidy this folder" step to the placement
    path and the digest changes - which is the only evidence the operator has that a
    dry run over the live mount cannot damage it.
    """
    build_tree(tmp_path)
    write_zip(tmp_path / "Doc Drop.zip", [("README.txt", "Made by Rookspire Foundry\n")])
    before = tree_digest(tmp_path)
    assert shim.main([
        "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab), "--json"
    ]) == 0
    assert shim.main([
        "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab)
    ]) == 0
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
    """Placement and its diff live in the engine; a rule here would be a fork starting.

    `render_placement_diff()` invents no rule either: it does not keep a copy of the
    legacy id map, it reads `proposal_engine.LEGACY_PLACEMENT_RULES`.

    Mutation: hand a `MAKER_CANONICAL` copy (or a local `placement_rows`) to the shim
    and the CLI keeps printing plausible placements while the API can never answer
    the same question.
    """
    for name in ("placement_rows", "placement", "MAKER_CANONICAL", "VENDOR_CANONICAL",
                 "LEGACY_PLACEMENT_RULES"):
        assert not hasattr(shim, name), name
    assert shim.proposal_engine is sys.modules["proposal_engine"]
    assert Path(shim.proposal_engine.__file__).resolve() == ENGINE
    tree = ast.parse(SHIM_PATH.read_text(encoding="utf-8"))
    defined = {node.name for node in tree.body if isinstance(node, ast.FunctionDef)}
    assert {"render_placement", "render_placement_diff"} <= defined
    assert not defined & {"placement_rows", "placement", "maker_vocabulary", "scan_levels"}
    # The diff renderer reads the engine's map; it does not spell one out.
    source = next(
        node for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == "render_placement_diff"
    )
    assert "proposal_engine.LEGACY_PLACEMENT_RULES" in ast.get_source_segment(
        SHIM_PATH.read_text(encoding="utf-8"), source
    )


# --- --split ---------------------------------------------------------------

def test_split_names_a_container_whose_children_are_rows(
    shim: ModuleType, tmp_path: Path, vocab: Path, capsys
) -> None:
    """`--split` is honoured, and without it the same folder is one row.

    Mutation: ignore `--split` (or apply it when `--placement` is absent) and the
    operator cannot ask about a landing zone whose name the engine does not know.
    """
    write_models(tmp_path / "Bundles" / "One")
    write_models(tmp_path / "Bundles" / "Two")

    assert shim.main([
        "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab), "--json"
    ]) == 0
    plain = json.loads(capsys.readouterr().out)
    assert [row["current"] for row in plain["rows"]] == ["Bundles"]

    assert shim.main(
        ["--root", str(tmp_path), "--placement", "--vocabulary", str(vocab),
         "--split", "Bundles", "--json"]
    ) == 0
    split = json.loads(capsys.readouterr().out)
    assert [row["current"] for row in split["rows"]] == ["Bundles/One", "Bundles/Two"]
    assert all(row["moves"] == 1 for row in split["rows"])
    assert split["containers"][0]["role"] == "split-container"


# --- Mf-10ov: the per-library import area, through the CLI ------------------

def test_default_placement_treats_import_as_the_split_container(
    shim: ModuleType, tmp_path: Path, vocab: Path, capsys
) -> None:
    """No `--import-area`: the shipped default `import` is the split container.

    Mutation: resolve a missing flag to `""` (off) and the landing zone stops lifting.
    """
    build_tree(tmp_path)
    assert shim.main([
        "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab), "--json"
    ]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["import_area"] == "import"
    assert report["split_containers"] == ["import"]
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["import"]["role"] == "split-container"
    rows = {row["current"]: row for row in report["rows"]}
    assert "import/Rookspire" in rows
    assert "import" not in rows


def test_the_import_area_flag_renames_the_split_container(
    shim: ModuleType, tmp_path: Path, vocab: Path, capsys
) -> None:
    """`--import-area inbox`: inbox split, import ordinary.

    Mutation: accept the flag without threading `tunables`/`split_containers` into
    `placement_rows()` and the report still says `import`.
    """
    for drop in ("Drop One", "Drop Two"):
        write_models(tmp_path / "inbox" / drop)
    write_models(tmp_path / "import" / "Stray")
    assert shim.main([
        "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab),
        "--import-area", "inbox", "--json",
    ]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["import_area"] == "inbox"
    assert report["split_containers"] == ["inbox"]
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["inbox"]["role"] == "split-container"
    rows = {row["current"]: row for row in report["rows"]}
    assert {"inbox/Drop One", "inbox/Drop Two"} <= set(rows)
    assert "inbox" not in rows
    assert "import" in rows, "import/ is an ordinary folder now"
    assert not any(row["parent"] == "import" for row in report["rows"])
    assert rows["import"]["moves"] == 0


def test_an_empty_import_area_flag_turns_the_split_container_off(
    shim: ModuleType, tmp_path: Path, vocab: Path, capsys
) -> None:
    """`--import-area ""`: the concept is off and the folder is an ordinary row.

    Mutation: treat `""` as absent and fall back to the shipped default.
    """
    for drop in ("Drop One", "Drop Two"):
        write_models(tmp_path / "inbox" / drop)
    write_models(tmp_path / "import" / "Stray")
    assert shim.main([
        "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab),
        "--import-area", "", "--json",
    ]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["import_area"] == ""
    assert report["split_containers"] == []
    containers = {container["path"]: container for container in report["containers"]}
    assert containers.get("inbox", {}).get("role") != "split-container"
    rows = {row["current"]: row for row in report["rows"]}
    assert "inbox" in rows
    assert "import" in rows
    assert not any(name.startswith("inbox/") for name in rows)


def test_the_split_flag_overrides_the_configured_area(
    shim: ModuleType, tmp_path: Path, vocab: Path, capsys
) -> None:
    """An explicit `--split` list is the one used, and the artefact records both values.

    Mutation: let the configured area append to an explicit `--split` (or replace it)
    and `Pile` either stops lifting or `inbox` is lifted when it should not be.
    """
    for drop in ("One", "Two"):
        write_models(tmp_path / "Pile" / drop)
    write_models(tmp_path / "inbox" / "Drop One")
    assert shim.main([
        "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab),
        "--import-area", "inbox", "--split", "Pile", "--json",
    ]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["import_area"] == "inbox"
    assert report["split_containers"] == ["Pile"]
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["Pile"]["role"] == "split-container"
    assert containers.get("inbox", {}).get("role") != "split-container"
    rows = {row["current"]: row for row in report["rows"]}
    assert {"Pile/One", "Pile/Two"} <= set(rows)
    assert "inbox" in rows


def test_an_invalid_import_area_flag_exits_two(
    shim: ModuleType, tmp_path: Path, vocab: Path, capsys
) -> None:
    """`--import-area a/b` is refused with argparse exit 2, before walking.

    Mutation: validate in the engine after the walk starts (or not at all) and a
    nested folder name is accepted and silently ignored by some consumers.
    """
    write_models(tmp_path / "Plain Product")
    capsys.readouterr()
    with pytest.raises(SystemExit) as escaped:
        shim.main([
            "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab),
            "--import-area", "a/b", "--json",
        ])
    assert escaped.value.code == 2
    err = capsys.readouterr().err
    assert "import area" in err
    assert "single folder name" in err


def test_the_artefact_and_the_diff_header_carry_the_area_and_split_list(
    shim: ModuleType, tmp_path: Path, vocab: Path, capsys
) -> None:
    """Both additive keys are on the artefact and repeated on both sides of a diff.

    Mutation: drop them from `run_header()` and two reports from two different areas
    diff as if the same split rule produced both bodies.
    """
    write_models(tmp_path / "import" / "Plain Product")
    write_models(tmp_path / "Inbox Pile" / "Drop One")
    write_models(tmp_path / "Inbox Pile" / "Drop Two")
    assert shim.main([
        "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab), "--json"
    ]) == 0
    before = json.loads(capsys.readouterr().out)
    assert before["import_area"] == "import"
    assert before["split_containers"] == ["import"]
    previous_path = tmp_path / "previous.json"
    previous_path.write_text(json.dumps(before), encoding="utf-8")

    assert shim.main([
        "--root", str(tmp_path), "--placement", "--vocabulary", str(vocab),
        "--import-area", "Inbox Pile", "--diff", str(previous_path), "--json",
    ]) == 0
    diff = json.loads(capsys.readouterr().out)
    assert diff["header"]["before"]["import_area"] == "import"
    assert diff["header"]["before"]["split_containers"] == ["import"]
    assert diff["header"]["after"]["import_area"] == "Inbox Pile"
    assert diff["header"]["after"]["split_containers"] == ["Inbox Pile"]
