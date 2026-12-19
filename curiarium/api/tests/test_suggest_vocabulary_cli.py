"""The suggester's dev harness: two modes, one engine, and nothing that can write.

`curiarium/scripts/suggest_vocabulary.py` is argv plus rendering (`Mf-994l`), so what
this module pins is what the SHIM must not own and what its two promises mean:

* **the SOURCE stays read-only** - a static AST audit of the shim (no `open` for
  write, no rename, no mkdir, no `shutil` copy) and a RUNTIME proof against a database
  whose WAL is deliberately UNCHECKPOINTED, because a copy taken with a plain
  `sqlite3.connect(source)` checkpoints it and would pass this test while quietly
  writing to a file it promised not to touch. The `--db --rebuild` mode runs the
  product's own rebuild AND its undo against the temp COPY - every write lands there
  and the source proof is the same sha256 pair;
* **one engine** - the shim imports `curiarium/api/proposal_engine.py` and defines no
  rule of its own, so the harness cannot answer a different question from the product;
* **the two modes are the same question asked twice** - `--root` walks a tree with the
  engine's own project derivation, `--db` runs the product's `suggest()` against a copy
  of a real database, and on the same tree they propose the same NAMES.

`baseline.json` was captured from HEAD's engine code (241ae180) BEFORE the engine
changed, so `--diff` measures the ticket's own difference rather than a re-run of the
same build. Regenerating it from this build would turn the diff into a tautology.

Host-only, like `test_placement_cli.py`: the API image builds from `curiarium/api`, so
`curiarium/scripts/` is absent in-container and this module skips itself there.
"""

import hashlib
import importlib.util
import json
import os
import re
import subprocess
import sys
import zipfile
from pathlib import Path
from types import ModuleType

import pytest

import proposal_engine

HERE = Path(__file__).resolve()
SCRIPTS = HERE.parents[2] / "scripts"
SHIM_PATH = SCRIPTS / "suggest_vocabulary.py"
if not SHIM_PATH.exists():
    pytest.skip(
        "the suggester's CLI shim is host-only (the API image builds from "
        "curiarium/api, so curiarium/scripts/ is absent)",
        allow_module_level=True,
    )

BASELINE = HERE.parent / "fixtures" / "suggest" / "baseline.json"

# Every name a write could arrive under. `propose_import.py`'s audit uses the same
# sets, and the point is the same: a call behind a branch no test takes is still a
# write path.
OS_WRITES = {
    "rename", "replace", "remove", "unlink", "rmdir", "mkdir", "makedirs", "link",
    "symlink",
}
SHUTIL_WRITES = {"move", "copy", "copy2", "copyfile", "copytree", "rmtree"}
PATH_WRITES = {"write_text", "write_bytes", "rename", "unlink", "mkdir", "touch"}
WRITE_MODE_FLAGS = set("wax+")


@pytest.fixture(scope="module")
def shim() -> ModuleType:
    """The CLI as a module, loaded by path the way the other shims are."""
    spec = importlib.util.spec_from_file_location("suggest_vocabulary_shim", SHIM_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def write_models(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "model.stl").write_bytes(b"solid\n")


def write_pdf(path: Path, text: str, author: str = "") -> None:
    """A minimal valid single-page PDF, uncompressed, with an optional Author.

    Hand-written so no binary is checked in, and so `pypdf` really parses it: a
    `b"%PDF-1.4\\n"` stub would satisfy the suffix check while exercising nothing.
    """
    lines = text.splitlines() or [""]
    escaped = [line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
               for line in lines]
    ops = "BT /F1 12 Tf 72 720 Td " + " ".join(f"({line}) Tj 0 -16 Td" for line in escaped) + " ET"
    stream = ops.encode("latin-1")
    info = b"<< /Producer (test) >>"
    if author:
        info = b"<< /Author (" + author.encode("latin-1") + b") /Producer (test) >>"
    objects = {
        1: b"<< /Type /Catalog /Pages 2 0 R >>",
        2: b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        3: (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>"),
        4: b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        5: b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        6: info,
    }
    out = bytearray(b"%PDF-1.4\n")
    offsets = {}
    for number in sorted(objects):
        offsets[number] = len(out)
        out += f"{number} 0 obj\n".encode() + objects[number] + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 7\n0000000000 65535 f \n"
    for number in range(1, 7):
        out += f"{offsets[number]:010d} 00000 n \n".encode()
    out += (b"trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n"
            + str(xref).encode() + b"\n%%EOF\n")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(bytes(out))


def build_tree(root: Path) -> None:
    """The harness fixture: one case per rule the ticket changed, at the same depth.

    Every group is THREE drops, because three is the engine's floor - so each of them
    is something HEAD proposed and this build must not, or something HEAD could not see
    and this build must. That is what makes `--diff` against the HEAD baseline a real
    before/after rather than a re-run of one build.

    * `Vendor Name Here/Product One` - the maker is the ANCESTOR folder and its flyer
      states it with a handle: HEAD cannot see it (the drop's own name shares nothing
      with the maker), this build admits it at one witness;
    * `Hand L - A|B|C` - a single-letter qualifier, three witnesses, so HEAD proposed
      `Hand L` with a straight face;
    * `Mountain B - A|B|C` - the same shape, the ticket's other reported family. It is
      in the tree but NOT in the HEAD baseline, and that is a real finding rather than
      an omission: a run competes with every other window of a drop's name, and the
      third drop's `B`-initial window (`B B`) sorts before `Mountain B`, so HEAD never
      reached the floor for that family at all. The new build refuses it by the
      single-letter gate, which is why it is asserted absent on this side only;
    * `Hand Tray - A|B|C` - EVERY token a part word: dropped silently now, proposed by
      HEAD because neither word was in the queue-only lexicon;
    * `Artisan Guild - A|B|C` - a genuinely shared prefix across project roots, which
      must survive both builds.
    """
    write_models(root / "Vendor Name Here" / "Product One")
    write_pdf(
        root / "Vendor Name Here" / "Product One" / "flyer.pdf",
        "VendorNameHere\n@VendorNameHere\n", author="Vendor Name Here",
    )
    for drop in ("A", "B", "C"):
        write_models(root / f"Hand L - {drop}")
        write_models(root / f"Mountain B - {drop}")
        write_models(root / f"Hand Tray - {drop}")
        write_models(root / f"Artisan Guild - {drop}")


def run(shim: ModuleType, capsys, *argv: str) -> tuple[int, str]:
    """One shim call, returning its exit code and stdout."""
    code = shim.main(list(argv))
    return code, capsys.readouterr().out


def run_both(shim: ModuleType, capsys, *argv: str) -> tuple[int, str, str]:
    """One shim call, returning its exit code, stdout AND stderr.

    `run()` drains both streams and keeps stdout, so a test about a warning needs its
    own door. `--root` writes nothing to stderr unless it was asked to, which is what
    makes "no warning when nothing was truncated" an assertion rather than a shrug.
    """
    code = shim.main(list(argv))
    captured = capsys.readouterr()
    return code, captured.out, captured.err


def seed_library(tmp_path: Path) -> tuple[Path, Path]:
    """A tree, and a database the product's own writers describe it with.

    Returns `(tree, db_path)`. The project roots are the ones `--root` derives, so the
    comparison is fair: the database is told the same topology the walk would decide
    for itself, and the facts are written through `curator_cache.facts_to_json()` /
    `upsert_measure()` - the writer a Curator pass uses - so nothing on the `--db` side
    is faked.

    `run_migrations()` prints a census to stdout, so a caller that reads stdout must
    drain `capsys` after this returns.
    """
    # Imported here, not at module scope: this module's static audit must still run
    # on a host whose venv has no database stack, and the CLI fixture is host-only.
    from sqlalchemy import create_engine
    from sqlmodel import Session

    import curator_cache
    import models
    from migrations import run_migrations

    tree = tmp_path / "tree"
    build_tree(tree)
    roots = [
        row["current"]
        for row in proposal_engine.placement_rows(str(tree))["rows"]
    ]
    db_path = tmp_path / "lib.db"

    engine = create_engine(f"sqlite:///{db_path}")
    run_migrations(engine)
    try:
        with Session(engine) as session:
            # Every directory the walk would see, EXCEPT the root, which the cached
            # levels call "" already. `scan_levels` also reports files, but this
            # fixture's file names are single tokens and mine no name, so the row set
            # below is the whole of the tree's evidence.
            for level in proposal_engine.scan_levels(str(tree)):
                if level["path"] == ".":
                    continue
                session.add(models.Folder(
                    name=level["path"].rsplit("/", 1)[-1],
                    storage_path=level["path"],
                ))
            for rel in roots:
                session.add(models.Project(
                    name=rel,
                    metadata_json=json.dumps({"_bundle": {"key": rel, "rel_dir": rel}}),
                    created_at="2026-01-01",
                    updated_at="2026-01-01",
                ))
            session.commit()
            # The product's OWN writer: the facts a Curator pass would have stored,
            # restored by `document_statements` on the `--db` side. Nothing is faked.
            for rel in roots:
                payload = curator_cache.facts_to_json(
                    proposal_engine.measure(str(tree / rel), rel)
                )
                curator_cache.upsert_measure(
                    session,
                    path=rel,
                    facts_json=json.dumps(payload, sort_keys=True),
                )
            session.commit()
    finally:
        engine.dispose()
    return tree, db_path


def write_calls(path: Path) -> list:
    """Every write-shaped call the module's AST contains, as readable strings."""
    import ast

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


# --- AC-8, the static half --------------------------------------------------


def test_the_shim_contains_no_write_call() -> None:
    """AC-8, static half: no rename/unlink/mkdir/copy/open-for-write anywhere.

    The shim's whole promise is that it may be pointed at a live mount and at a live
    database, so the audit reads the AST rather than monkeypatching `os`: a call
    behind a branch no test takes is still a write path.

    Mutation: add a `mkdir` for a scratch directory (or a `shutil.rmtree` tidy-up) and
    this reds - which is why every scratch path in the shim goes through
    `tempfile.TemporaryDirectory()`, whose cleanup is in C and not in this module.
    """
    assert write_calls(SHIM_PATH) == []
    # The audit reads a real file: an empty result from a wrong path would pass.
    assert "def main(" in SHIM_PATH.read_text(encoding="utf-8")


def test_the_shim_imports_the_one_engine_module_and_defines_no_rule(
    shim: ModuleType,
) -> None:
    """AC-8: the harness and the product read the SAME engine, so they cannot disagree.

    Two assertions, and both are module identity rather than wording: the shim's
    `proposal_engine` IS this test's, resolved to `curiarium/api/proposal_engine.py`,
    and the shim defines no function named after a rule (`suggest`, `maker_vocabulary`,
    `placement_rows`, `suggestion_gate`, `vendor_prefix`).

    Mutation: copy the gate into the shim to print a nicer reason and the harness
    starts answering a different question from the queue - which is the one failure
    mode a dev harness exists to prevent.
    """
    assert shim.proposal_engine is sys.modules["proposal_engine"]
    assert Path(shim.proposal_engine.__file__).resolve() == Path(
        proposal_engine.__file__
    ).resolve()
    assert Path(shim.proposal_engine.__file__).resolve() == SCRIPTS.parent / "api" / "proposal_engine.py"
    for name in ("suggest", "maker_vocabulary", "placement_rows", "suggestion_gate",
                 "suggestion_refusal", "vendor_prefix", "MAKER_STOPWORDS"):
        assert not hasattr(shim, name), f"the shim defines {name} itself"


# --- AC-1 and AC-2 through the harness --------------------------------------


def test_root_mode_proposes_the_documented_ancestor_and_none_of_the_components(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """AC-1/AC-2 through the CLI: the real maker prints with its evidence, noise does not.

    `--root` is the tight loop, so what it prints IS the operator's first impression.
    The documented ancestor must be there WITH its handle, and the three component
    families must not be there at all - absence, not low rank.
    """
    build_tree(tmp_path)
    code, out = run(shim, capsys, "--root", str(tmp_path), "--json")
    assert code == 0
    document = json.loads(out)
    names = [row["name"] for row in document["rows"]]
    assert "Vendor Name Here" in names, names
    assert "Artisan Guild" in names, "a shared prefix across project roots must survive"
    for absent in ("Hand L", "Hand L - A", "Mountain B", "Hand Tray"):
        assert absent not in names, f"{absent} is a component, not a maker"
    record = next(row for row in document["rows"] if row["name"] == "Vendor Name Here")
    kinds = {entry["kind"] for entry in record["evidence"]}
    assert "handle" in kinds, "the flyer's @handle must ride the row as evidence"
    handle = next(entry for entry in record["evidence"] if entry["kind"] == "handle")
    assert handle["where"] == "@VendorNameHere"
    assert "document" in kinds


def test_explain_exits_zero_for_a_proposed_and_for_a_rejected_name(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """A name that is ABSENT must be explainable, or the next bug is invisible.

    Both directions in one test because the exit code is the contract a script reads:
    `--explain` answers a question and is not an assertion, so it exits 0 whether the
    name is in the queue or not. The rejected half must name the gate, not just say
    "no".
    """
    build_tree(tmp_path)

    code, proposed = run(shim, capsys, "--root", str(tmp_path), "--explain", "Artisan Guild")
    assert code == 0
    assert "Artisan Guild" in proposed
    assert "sibling" in proposed or "share" in proposed

    code, refused = run(shim, capsys, "--root", str(tmp_path), "--explain", "Hand L")
    assert code == 0
    assert "single-letter" in refused, refused


# --- AC-9, the diff against the HEAD baseline -------------------------------


def test_the_diff_against_the_head_baseline_names_what_appeared_and_what_went(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """AC-9: the before/after, as a row-level diff against a baseline captured EARLIER.

    `fixtures/suggest/baseline.json` was produced from HEAD's engine (241ae180) over
    this exact fixture, so the diff is the ticket's change and not a re-run of one
    build. Both directions are asserted by name, because "the queue got shorter" is the
    kind of claim a count can make while the interesting row is still in it.

    The UNCHANGED side is asserted the only way the payload supports: `unchanged` is a
    COUNT, and the document carries no list of unchanged names. So the count is one,
    the one name in neither list, and that name is still in the AFTER run the diff was
    taken against - three checks that together mean the same thing a name list would.
    (This used to read `assert "Artisan Guild" in diff["unchanged"] if isinstance(
    diff.get("unchanged"), list) else True`, which against an int is `assert True`: a
    vacuous line cited as evidence for AC-9.)

    Mutation: regenerate the baseline from this build and the diff becomes empty -
    which is why the fixture is committed and the test reads it rather than writing it.
    Break the shared-prefix rule so `Artisan Guild` leaves the queue and the unchanged
    count drops to 0; assert a name that really is in `disappeared` (`Hand L`) in place
    of `Artisan Guild` and the absence check reds on it, not on a `True`.
    """
    assert BASELINE.exists(), f"the HEAD baseline is missing: {BASELINE}"
    build_tree(tmp_path)
    code, out = run(shim, capsys, "--root", str(tmp_path), "--json", "--diff", str(BASELINE))
    assert code == 0
    document = json.loads(out)
    diff = document["diff"]
    assert sorted(diff["appeared"]) == ["Vendor Name Here"], diff["appeared"]
    assert sorted(diff["disappeared"]) == ["Hand L", "Hand Tray"], diff["disappeared"]
    # `unchanged` is an INT count, so that is what is asserted - plus the name it
    # counts is in neither changed list, and is still proposed by THIS run.
    assert diff["unchanged"] == 1, diff["unchanged"]
    assert "Artisan Guild" not in diff["appeared"], diff["appeared"]
    assert "Artisan Guild" not in diff["disappeared"], diff["disappeared"]
    names = [row["name"] for row in document["rows"]]
    assert "Artisan Guild" in names, names
    # ... and the family HEAD never proposed is absent from THIS run too, by the gate.
    assert "Mountain B" not in names


# --- AC-9, the two modes as one answer --------------------------------------


def test_root_and_db_modes_propose_the_same_names_on_the_same_tree(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """AC-9, first half: the two modes are different QUESTIONS with one ANSWER.

    `--root` asks "what does this tree demonstrate?" by walking it with the engine's
    own `scan_levels()`/`placement_rows()` and measuring a live `Facts` bag per
    project. `--db` asks "what do the product's CACHED rows demonstrate?" by reading
    `folder`, `project` and `curator_measure` and never listing a directory. They can
    legitimately differ: a tree whose rows were never measured, or whose project
    markers point at folders that have moved, is a library the queue has not seen.
    This fixture makes the rows describe the SAME tree through the product's own
    writers, so a difference here is a rule disagreement and not stale cache.

    Mutation: run `--root` with `--no-projects` (or drop `projects=` from
    `maker_vocabulary`) and `Vendor Name Here` - admitted only because its ancestor
    folder is a project scope its flyer names - leaves one side; stop seeding
    `curator_measure` and the document evidence never reaches `--db`. Either way the
    two name sets stop being equal.
    """
    tree, db_path = seed_library(tmp_path)

    # `run_migrations` printed its census lines to stdout and `capsys` captured
    # them; drain them so `run()`'s `out` is the JSON artefact alone.
    capsys.readouterr()

    code, out = run(shim, capsys, "--root", str(tree), "--json")
    assert code == 0
    root_names = {row["name"] for row in json.loads(out)["rows"]}

    # `--db` repoints `DB_URL`/`FILE_STORAGE` for its own process, so it has to be a
    # subprocess; its status line goes to stderr by design, stdout is the artefact.
    result = subprocess.run(
        [sys.executable, str(SHIM_PATH), "--db", "--source", str(db_path),
         "--json"],
        capture_output=True, text=True, check=False, timeout=300,
        env=dict(os.environ, PYTHONPATH=str(SCRIPTS.parent / "api")),
    )
    assert result.returncode == 0, result.stderr[-2000:]
    db_document = json.loads(result.stdout)
    db_names = {row["name"] for row in db_document["rows"]}
    # `--db` walks no directory and applies no measurement bound, so it declares every
    # project scope its own database describes, all of them read, and claims no
    # truncation - the numbers are a scope count, not a fact-bag count.
    assert db_document["truncated"] is False, db_document.get("scopes")
    assert db_document["scopes"]["measured"] == db_document["scopes"]["total"] >= 1

    assert root_names == db_names, (
        f"--root proposed {sorted(root_names)}, --db proposed {sorted(db_names)}"
    )
    # A shared empty set would pass the equality above and prove nothing.
    assert "Artisan Guild" in root_names, sorted(root_names)


# --- `--top` is a display bound, `--facts-limit` is the measurement one -----


def test_top_never_changes_the_suggestion_set(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """`--top` bounds the SCREEN, so every `--top` value proposes the same names.

    The measurement loop iterates every project scope, and the queue is what that
    measurement produces; a display flag that also bounded the loop would decide which
    names EXIST, and this fixture is built so that decision is visible: the project
    scopes sort `Artisan Guild - A` first, so a measurement capped at one or two never
    reaches `Vendor Name Here`'s folder and the documented ancestor disappears.

    Mutation: bound the fact-measurement loop by `args.top` (26a17b28 did) and every
    `--top` above 0 reds below - `Vendor Name Here` is missing, with its `document`
    and `handle` evidence, from an artefact whose only difference is a screen size.
    """
    build_tree(tmp_path)
    documents = {}
    for top in (None, 0, 1, 2, 6):
        argv = ["--root", str(tmp_path), "--json"]
        if top is not None:
            argv += ["--top", str(top)]
        code, out = run(shim, capsys, *argv)
        assert code == 0
        documents[top] = json.loads(out)

    for top, document in documents.items():
        names = sorted(row["name"] for row in document["rows"])
        assert names == ["Artisan Guild", "Vendor Name Here"], (
            f"--top {top} changed which suggestions exist: {names}"
        )
        assert document["count"] == 2, f"--top {top} declared count {document['count']}"
        record = next(row for row in document["rows"] if row["name"] == "Vendor Name Here")
        kinds = {entry["kind"] for entry in record["evidence"]}
        assert {"document", "handle"} <= kinds, f"--top {top} lost evidence: {kinds}"
        handle = next(entry for entry in record["evidence"] if entry["kind"] == "handle")
        assert handle["where"] == "@VendorNameHere", handle

    # The text run is where `--top` IS allowed to show: one row printed, the count
    # line says so, and the other name is absent from what the operator reads.
    code, out = run(shim, capsys, "--root", str(tmp_path), "--top", "1")
    assert code == 0
    assert "proposing 1 of 2 suggestions" in out, out.splitlines()[:6]
    # Both names come from the artefact, never from this file: which row ranks first
    # is the ENGINE's order, and hard-coding it would red on a rule change that is
    # not this test's subject.
    first = documents[None]["rows"][0]["name"]
    other = documents[None]["rows"][1]["name"]
    assert first in out, out
    assert other not in out, "the unprinted row must not be rendered"


def test_the_two_doors_agree_about_a_capped_run(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """`--top` must not make `--root` and `--db` disagree about what was proposed.

    The two doors are one rule set, and the artefact is data - it is the `--diff`
    input, not a screen - so a capped TEXT run and a capped ARTEFACT run must carry the
    same rows in both modes.

    Mutation: slice the rows at `emit`'s CALL SITE (`all_rows[:args.top or None]`,
    which 26a17b28 did) and `--root --json --top 1` writes a one-row artefact while
    `--db --json --top 1` writes the full one; this reds on the root side's missing
    `Vendor Name Here`.
    """
    tree, db_path = seed_library(tmp_path)
    capsys.readouterr()

    code, out = run(shim, capsys, "--root", str(tree), "--json", "--top", "1")
    assert code == 0
    root_rows = json.loads(out)["rows"]

    result = subprocess.run(
        [sys.executable, str(SHIM_PATH), "--db", "--source", str(db_path),
         "--json", "--top", "1"],
        capture_output=True, text=True, check=False, timeout=300,
        env=dict(os.environ, PYTHONPATH=str(SCRIPTS.parent / "api")),
    )
    assert result.returncode == 0, result.stderr[-2000:]
    db_rows = json.loads(result.stdout)["rows"]

    root_names = sorted(row["name"] for row in root_rows)
    db_names = sorted(row["name"] for row in db_rows)
    assert root_names == db_names, (
        f"--top 1 made the doors disagree: --root {root_names}, --db {db_names}"
    )
    assert "Vendor Name Here" in root_names, root_names
    record = next(row for row in root_rows if row["name"] == "Vendor Name Here")
    kinds = {entry["kind"] for entry in record["evidence"]}
    assert {"document", "handle"} <= kinds, kinds


def test_facts_limit_is_the_only_measurement_bound_and_it_warns(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """`--facts-limit` buys TIME out of document evidence, and says what it cost.

    Measuring every project scope is minutes on a live mount (one PDF read per folder),
    so a measurement bound is genuinely useful - provided it is a flag an operator
    cannot mistake for `--top` and it states the trade-off out loud. The trade-off is
    exact, which is why it is asserted by name: `Vendor Name Here` is admitted by the
    document in its folder, so a one-scope measurement writes it OUT of the rows.

    Mutation: cap the measurement loop silently, or at `args.top`, and either the
    stderr assertion fails (no warning) or the `--top` test above does; print the
    warning unconditionally and the second run reds on a message about scopes that
    were all measured.
    """
    build_tree(tmp_path)
    code, out, err = run_both(
        shim, capsys, "--root", str(tmp_path), "--json", "--facts-limit", "1"
    )
    assert code == 0
    names = [row["name"] for row in json.loads(out)["rows"]]
    assert "Vendor Name Here" not in names, (
        "a one-scope measurement cannot see the ancestor's document: " + str(names)
    )
    assert re.search(r"1 of \d+ project scopes measured", err), err
    assert "not seen" in err, "the warning must say what the cap hid: " + err
    assert "--facts-limit" in err, "the warning must name the flag that caused it: " + err

    # A project row that is a FILE: `placement_rows()` reports a top-level archive
    # as a project scope, and the measurement walk can never open it as a directory.
    # So it is a scope that is COUNTED and never measured whatever the limit - the
    # case the old `scope_count > len(facts)` predicate read as "truncated" and
    # warned about at a limit of 99. The `ZZ` prefix sorts it AFTER every directory,
    # so it is the trailing file run, which is what makes the exact-limit case below
    # the one a break-on-limit loop gets wrong. Written here rather than in
    # `build_tree()` because the AC-9 `baseline.json` diff is taken over that tree.
    with zipfile.ZipFile(tmp_path / "ZZ Download - A.zip", "w") as archive:
        archive.writestr("model.stl", b"solid\n")

    # More scopes than the tree has: nothing was truncated, so nothing is said.
    code, out, err = run_both(
        shim, capsys, "--root", str(tmp_path), "--json", "--facts-limit", "99"
    )
    assert code == 0
    assert err == "", f"a limit that truncated nothing must be silent: {err!r}"
    names = [row["name"] for row in json.loads(out)["rows"]]
    assert "Vendor Name Here" in names, names

    # The EXACTNESS case: a limit equal to the number of MEASURABLE (directory)
    # scopes hides nothing, even though the trailing archive row is never measured.
    # The directory count comes from the engine's own placement report, not from a
    # number written here. This is the case a break-on-limit loop warned about: the
    # loop measured every directory and then broke on the limit at the trailing file
    # run, having hidden nothing. Mutation: derive `limited` from
    # `scope_count > len(facts)` (or set it when the loop breaks) and this reds on a
    # warning about a scope that neither the limit nor the walk left out.
    dir_scopes = [
        row["current"]
        for row in proposal_engine.placement_rows(str(tmp_path))["rows"]
        if (tmp_path / row["current"]).is_dir()
    ]
    code, out, err = run_both(
        shim, capsys, "--root", str(tmp_path), "--json",
        "--facts-limit", str(len(dir_scopes)),
    )
    assert code == 0
    assert err == "", (
        f"a limit equal to the measurable scope count hid nothing: {err!r}"
    )
    names = [row["name"] for row in json.loads(out)["rows"]]
    assert "Vendor Name Here" in names, names


def test_a_truncated_artefact_declares_itself_and_warns_when_diffed(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """A `--facts-limit` artefact is a SAMPLE, and says so before anyone diffs it.

    `--facts-limit N` writes an artefact carrying only what N scopes showed, so a diff
    against a full run reports every name whose evidence lay beyond them as a rule
    change. The document therefore declares its own extent: `scopes` is measured of
    available, and `truncated` is `measured < total`. `--diff` reads those numbers off
    BOTH sides and warns on stderr, with the direction spelled out: a truncated
    PREVIOUS artefact's gaps read as `appeared`, a truncated CURRENT run's gaps read as
    `disappeared`.

    Mutation: drop the warning from `emit()` and the second half of this test reds on
    an empty stderr; drop `scopes`/`truncated` from `payload()` and it reds one line
    earlier, on the artefact's own claim to be a sample. Either way the operator reads a
    sampling difference as a before/after.
    """
    build_tree(tmp_path)
    code, out, err = run_both(
        shim, capsys, "--root", str(tmp_path), "--json", "--facts-limit", "1"
    )
    assert code == 0
    truncated = json.loads(out)
    assert truncated["truncated"] is True, truncated.get("scopes")
    scopes = truncated["scopes"]
    assert scopes["measured"] == 1, scopes
    assert scopes["total"] > 1, scopes
    sample = tmp_path / "truncated.json"
    sample.write_text(out, encoding="utf-8")

    # The PREVIOUS artefact is the sample: its gaps read as appeared in a full run.
    code, out, err = run_both(
        shim, capsys, "--root", str(tmp_path), "--json", "--diff", str(sample)
    )
    assert code == 0
    expected = (
        f"the previous artefact measured {scopes['measured']} of {scopes['total']} "
        "project scopes"
    )
    assert expected in err, err
    assert "read as appeared" in err, err
    current = json.loads(out)
    diff = current["diff"]
    # That is the false before/after the warning is ABOUT: the name was proposed by
    # both builds and reads as new because the sample could not see its document.
    assert "Vendor Name Here" in diff["appeared"], diff["appeared"]
    assert current["truncated"] is False, current["scopes"]
    assert current["scopes"]["measured"] == current["scopes"]["total"]

    # The warning does not depend on `--json`: the text diff says it on stderr too.
    code, out, err = run_both(shim, capsys, "--root", str(tmp_path), "--diff", str(sample))
    assert code == 0
    assert expected in err, err

    # ... and the other direction: the CURRENT run is the sample, so the names it
    # could not measure read as disappeared against a full artefact.
    code, full_out, err = run_both(shim, capsys, "--root", str(tmp_path), "--json")
    assert code == 0
    assert err == "", f"a full run measures every scope and states nothing: {err!r}"
    full = tmp_path / "full.json"
    full.write_text(full_out, encoding="utf-8")
    code, out, err = run_both(
        shim, capsys, "--root", str(tmp_path), "--json", "--facts-limit", "1",
        "--diff", str(full),
    )
    assert code == 0
    assert (
        f"this run measured {scopes['measured']} of {scopes['total']} project scopes"
        in err
    ), err
    assert "read as disappeared" in err, err
    assert "read as appeared" not in err, err


def test_a_full_artefact_and_an_unmarked_one_warn_about_nothing(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """Two full artefacts diff in silence, and so does the owner's own before-file.

    `--facts-limit 0` measures every scope, so `truncated` is false and the numbers are
    equal - a run that was bounded by nothing must not say a word, or the warning
    becomes noise an operator learns to scroll past. `baseline.json` predates the
    `scopes` key entirely: an ABSENT key is "unknown how far it measured", never
    "truncated", which is what keeps `.plans/measurements/Mf-994l/suggestions-before.json`
    diffable.

    Mutation: warn unconditionally (or treat an unknown extent as truncated) and the
    baseline diff below reds on a warning about a file that declared nothing.
    """
    build_tree(tmp_path)
    code, out, err = run_both(shim, capsys, "--root", str(tmp_path), "--json")
    assert code == 0
    assert err == "", f"a run that measured every scope must be silent: {err!r}"
    document = json.loads(out)
    assert document["truncated"] is False, document.get("scopes")
    assert document["scopes"]["measured"] == document["scopes"]["total"]

    full = tmp_path / "full.json"
    full.write_text(out, encoding="utf-8")
    code, out, err = run_both(
        shim, capsys, "--root", str(tmp_path), "--json", "--diff", str(full)
    )
    assert code == 0
    assert err == "", f"two full artefacts must diff in silence: {err!r}"

    # The HEAD baseline carries neither key: unknown, so no warning may be invented.
    assert "scopes" not in json.loads(BASELINE.read_text(encoding="utf-8"))
    code, out, err = run_both(
        shim, capsys, "--root", str(tmp_path), "--json", "--diff", str(BASELINE)
    )
    assert code == 0
    assert err == "", f"an artefact that declared nothing must not be called truncated: {err!r}"


def test_a_negative_cap_is_a_usage_error(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """A cap below zero is a mistake, not a mode, so both flags reject it as usage.

    `--top -1` silently hides the last row of what the operator reads and
    `--facts-limit -1` measures no scope at all, which turns every document-derived
    name off - both are surprises rather than requests, so argparse exits 2 and says
    which flag was wrong. The two contracts are written by this commit, which is why
    the hole is closed here.
    """
    build_tree(tmp_path)
    for flag in ("--top", "--facts-limit"):
        with pytest.raises(SystemExit) as error:
            shim.main(["--root", str(tmp_path), "--json", flag, "-1"])
        assert error.value.code == 2, flag
        # `parser.error` writes its usage line to stderr; drain it so a later
        # assertion in this test cannot read the previous run's complaint.
        capsys.readouterr()


# --- AC-8, the runtime half -------------------------------------------------


def test_a_db_run_leaves_the_source_byte_identical_with_an_uncheckpointed_wal(
    tmp_path: Path,
) -> None:
    """AC-8, dynamic half: the source's main file AND its `-wal` are unchanged.

    Two things make this a real proof rather than a passing formality:

    * the database is left with an UNCHECKPOINTED WAL, because a plain
      `sqlite3.connect(source)` checkpoints the log on close - which would let a
      read-write open pass this test while writing to the file it promised not to
      touch. The seed runs in a CHILD process that `os._exit`s before any close;
    * the source's filename contains a `#`, which truncates a URI built by f-string
      interpolation: `sqlite3.connect(f"file:{path}?mode=ro", uri=True)` would open a
      READWRITE file at the truncated path. `Path(...).as_uri()` is what makes the
      character harmless, and this fixture is what keeps that honest.

    Mutation: build the URI by interpolation, or open the source without `mode=ro`,
    and one of the two digests moves.
    """
    source = tmp_path / "lib#rary.db"
    seed = tmp_path / "seed.py"
    seed.write_text(
        "import os, sqlite3, sys\n"
        f"conn = sqlite3.connect({str(source)!r})\n"
        "conn.execute('PRAGMA journal_mode=WAL')\n"
        # A table of its own: the copy's migrations build the real schema, and a
        # hand-made `maker` would collide with it. What this fixture is FOR is the
        # WAL's state, not its contents.
        "conn.execute('CREATE TABLE probe_seed (id INTEGER PRIMARY KEY, note TEXT)')\n"
        "conn.execute(\"INSERT INTO probe_seed (note) VALUES ('Grimhollow Forge')\")\n"
        "conn.commit()\n"
        # No close(): the process dies and the WAL is left uncheckpointed, which is
        # the state a live library is in while anything is running.
        "os._exit(0)\n",
        encoding="utf-8",
    )
    subprocess.run([sys.executable, str(seed)], check=True, timeout=120)
    assert source.exists()
    before = _digests(source)
    assert before["-wal"] != hashlib.sha256(b"").hexdigest(), (
        "the fixture must leave a non-empty WAL or this test proves nothing"
    )

    env = dict(os.environ, PYTHONPATH=str(SCRIPTS.parent / "api"))
    result = subprocess.run(
        [sys.executable, str(SHIM_PATH), "--db", "--source", str(source), "--json"],
        capture_output=True, text=True, check=False, timeout=300, env=env,
    )
    assert result.returncode == 0, result.stderr[-2000:]
    assert "source unchanged: yes" in (result.stdout + result.stderr)
    assert _digests(source) == before


def _digests(source: Path) -> dict:
    """sha256 of the database and of its `-wal`, which is all a read-only run may touch.

    `-shm` is deliberately absent: a read-only open may CREATE it, so hashing it would
    fail a correct implementation.
    """
    digests = {}
    for suffix in ("", "-wal"):
        path = Path(f"{source}{suffix}")
        digests[suffix] = (
            hashlib.sha256(path.read_bytes()).hexdigest() if path.exists()
            else hashlib.sha256(b"").hexdigest()
        )
    return digests


def test_rebuild_is_a_usage_error_without_db(shim: ModuleType, capsys) -> None:
    """`--rebuild` runs the product's rebuild against `--db`'s temp copy only."""
    with pytest.raises(SystemExit) as error:
        shim.main(["--rebuild"])
    assert error.value.code == 2
    err = capsys.readouterr().err
    assert "--rebuild" in err and "--db" in err


def test_a_db_rebuild_reports_counts_and_proves_the_undo(shim: ModuleType, tmp_path: Path) -> None:
    """`--db --rebuild --json`: counts, samples, and the undo restores byte-for-byte."""
    source = tmp_path / "source.db"
    storage = tmp_path / "storage"
    seed = tmp_path / "seed_rebuild.py"
    seed.write_text(
        "import os\n"
        f"os.environ['DB_URL'] = 'sqlite:///{source}'\n"
        f"os.environ['FILE_STORAGE'] = {str(storage)!r}\n"
        "os.environ['AUTH_MODE'] = 'auto'\n"
        "os.environ['AUTH_ALLOW_INSECURE_DEFAULTS'] = '1'\n"
        "os.environ['AUTH_FIRST_RUN_SETUP'] = 'false'\n"
        "os.environ['SNAPSHOT_SCHEDULE_ENABLED'] = 'false'\n"
        "os.environ['IMPORT_MOUNT_ON_STARTUP'] = 'false'\n"
        "os.environ['CURATOR_NIGHTLY_INTERVAL_SECONDS'] = '0'\n"
        "from db import engine\n"
        "from migrations import run_migrations\n"
        "from models import Folder, VocabularyMaker\n"
        "from sqlmodel import Session\n"
        "run_migrations(engine)\n"
        "with Session(engine) as session:\n"
        "    for index in (1, 2, 3):\n"
        "        name = f'Grimhollow Forge - Drop {index}'\n"
        "        session.add(Folder(name=name, storage_path=name))\n"
        "    session.add(VocabularyMaker(name='Noise Maker', canonical_name='Noise Maker', "
        "status='suggested', evidence_json='[]', witness_rows=1))\n"
        "    session.commit()\n",
        encoding="utf-8",
    )
    env = dict(os.environ, PYTHONPATH=str(SCRIPTS.parent / "api"))
    subprocess.run([sys.executable, str(seed)], check=True, timeout=180, env=env)
    before = _digests(source)
    result = subprocess.run(
        [sys.executable, str(SHIM_PATH), "--db", "--source", str(source), "--rebuild", "--json"],
        capture_output=True, text=True, check=False, timeout=300, env=env,
    )
    assert result.returncode == 0, result.stderr[-2000:]
    assert "source unchanged: yes" in result.stderr
    assert _digests(source) == before
    report = json.loads(result.stdout)
    counts = report["counts"]
    assert counts["create"] == 1 and counts["clear"] == 1
    assert sum(counts["by_tier"].values()) == counts["keep_makers"] == 1
    assert report["undo"]["byte_identical"] is True
    assert report["undo"]["skipped"] == []
    assert report["undo"]["restored"] == (
        counts["clear"] + counts["merge"] + counts["updated"] + counts["create"]
    )
    assert len(report["gone"]) <= 20 and len(report["surviving"]) <= 20
    # The ADDITIVE `names` list (`Mf-y6hs`): every surviving suggested maker in rank
    # order, so an acceptance assertion about a name never has to hope it landed inside
    # the 20-row `surviving` sample.
    assert report["names"] == ["Grimhollow Forge"], report.get("names")
    assert len(report["surviving"]) <= 20, "the 20-row report sample stays capped"
    # The rebuild's own tier census carries `container` and no `ancestor`.
    assert "container" in counts["by_tier"]
    assert "ancestor" not in counts["by_tier"]
    assert report["sentence"].startswith("This would clear 1 suggestions")
    assert "timing" in report and "plan_seconds" in report["timing"]


# --- AC-8: the container tier, through both doors ----------------------------


def seed_container_library(tmp_path: Path) -> tuple[Path, Path]:
    """A container of five drop folders, and the rows that describe it.

    NO PDF, NO stored project rows: on a bare walk the only rule that can admit
    `Vexmoor Guild` is the container count, so a PASS here cannot be the document or a
    stored scope admitting it by accident. The database is written through the
    product's own `run_migrations()` and models, and every model file is registered as
    a managed `asset` row with `storage_path` set and `source_path` NULL - the
    predicate `_cached_tree()` reads for `container_counts()`.
    """
    from sqlalchemy import create_engine
    from sqlmodel import Session

    import models
    from migrations import run_migrations

    tree = tmp_path / "tree"
    children = ("Vault", "Loom", "Fen", "Kiln", "Mill")
    for child in children:
        write_models(tree / "Vexmoor Guild" / child)
    db_path = tmp_path / "container.db"

    engine = create_engine(f"sqlite:///{db_path}")
    run_migrations(engine)
    try:
        with Session(engine) as session:
            for level in proposal_engine.scan_levels(str(tree)):
                if level["path"] == ".":
                    continue
                session.add(models.Folder(
                    name=level["path"].rsplit("/", 1)[-1],
                    storage_path=level["path"],
                ))
            for child in children:
                session.add(models.Asset(
                    name=f"{child.lower()}-model",
                    filename=f"{child.lower()}.stl",
                    mime="application/octet-stream",
                    size=6,
                    storage_path=f"Vexmoor Guild/{child}/{child.lower()}.stl",
                ))
            session.commit()
    finally:
        engine.dispose()
    return tree, db_path


def test_root_mode_admits_a_container_and_the_two_doors_agree(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """AC-8: `--root` scores containers the way the queue does, and the doors agree.

    `Vexmoor Guild` holds five drop folders, states no PDF and has NO
    stored project rows at all, so nothing but its five-child container count can let
    it through: no document statement and no stored scope is in play.
    Both doors must list it: `--root` computes the map with
    `scan_model_paths()`/`container_counts()` and `--db` computes it from the cached
    managed asset rows, and two doors that disagreed about what a container IS would be
    a harness answering a different question from the product.

    On the whole-tree `--root` walk the container is ALSO the row `placement_rows()`
    reports as a project, so that walk admits via `tree` (the container bypass keeps
    the name), and `--explain` prints `admission tree`. The `--no-projects --explain`
    run is what proves the container MAP and the `container` tier reached the engine:
    with `projects=None` the engine sees a bare walk, so dropping `containers=` from
    `run_root()` would print `admission name` and propose nothing.
    """
    tree, db_path = seed_container_library(tmp_path)
    capsys.readouterr()

    code, out = run(shim, capsys, "--root", str(tree), "--json")
    assert code == 0
    root_names = {row["name"] for row in json.loads(out)["rows"]}
    assert "Vexmoor Guild" in root_names, sorted(root_names)

    # `--explain` answers for the name and prints its admission. On the `--root` side
    # the container is ALSO the row `placement_rows()` reports, so the engine's own
    # project derivation names it a project root first; that tier is printed as the
    # admission the engine gave, and it is the same name either way.
    code, explained = run(shim, capsys, "--root", str(tree), "--explain", "Vexmoor Guild")
    assert code == 0
    assert "Vexmoor Guild" in explained, explained
    assert "admission" in explained, explained

    # `--no-projects` makes the engine see a bare walk, so the `container` tier is
    # ONLY reachable if `run_root()` passed the container map through. This is the
    # half of AC-8 that the whole-tree walk above cannot assert: there the container
    # is also a project row and the tier prints `tree`.
    code, explained = run(
        shim, capsys, "--root", str(tree), "--no-projects", "--explain", "Vexmoor Guild"
    )
    assert code == 0, explained
    assert "admission container" in explained, explained
    assert (
        "container 5 drop(s) - folders or archives, the floor is 5 (`container_counts()`)"
    ) in explained, explained

    result = subprocess.run(
        [sys.executable, str(SHIM_PATH), "--db", "--source", str(db_path), "--json"],
        capture_output=True, text=True, check=False, timeout=300,
        env=dict(os.environ, PYTHONPATH=str(SCRIPTS.parent / "api")),
    )
    assert result.returncode == 0, result.stderr[-2000:]
    db_names = {row["name"] for row in json.loads(result.stdout)["rows"]}
    assert "Vexmoor Guild" in db_names, sorted(db_names)
    assert db_names == root_names, (
        f"--root proposed {sorted(root_names)}, --db proposed {sorted(db_names)}"
    )


# --- Mf-10ov: the per-library import area, through both doors ---------------

def test_root_mode_threads_the_import_area_tunables(
    shim: ModuleType, tmp_path: Path, capsys, monkeypatch
) -> None:
    """`--root --import-area` reaches `placement_rows(...)` as a tunable.

    Mutation: accept the flag and leave `run_root()`'s `placement_rows()` call on
    `DEFAULT_TUNABLES`, so project scopes are derived under the old area while the
    rest of the run uses the new one.
    """
    tree = tmp_path / "tree"
    for drop in ("Drop One", "Drop Two"):
        write_models(tree / "Inbox Pile" / drop)
    calls = []
    original = proposal_engine.placement_rows

    def spy(root, **kwargs):
        calls.append(kwargs)
        return original(root, **kwargs)

    monkeypatch.setattr(proposal_engine, "placement_rows", spy)
    code, out = run(shim, capsys, "--root", str(tree), "--json", "--import-area", "inbox")
    assert code == 0, out
    assert calls, "root mode must derive project scopes through placement_rows"
    assert calls[-1]["tunables"].import_area == "inbox"


def test_root_mode_container_admission_follows_the_import_area(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """The configured area is not admitted as a container; `""` admits it.

    Both runs use `--no-projects` so the container map is the ONLY rule that can
    admit `Inbox Pile`; mutation: drop `tunables`/`import_area` from `maker_vocabulary`
    or `explain_report` and one side stops matching the engine's own rule.
    """
    tree = tmp_path / "tree"
    for child in ("One", "Two", "Three", "Four", "Five"):
        write_models(tree / "Inbox Pile" / child)

    code, out = run(
        shim, capsys, "--root", str(tree), "--json", "--no-projects",
        "--import-area", "Inbox Pile",
    )
    assert code == 0, out
    names = {row["name"] for row in json.loads(out)["rows"]}
    assert "Inbox Pile" not in names, "the configured area is excluded from admission"

    code, odd = run(
        shim, capsys, "--root", str(tree), "--json", "--no-projects",
        "--import-area", "",
    )
    assert code == 0, odd
    names_off = {row["name"] for row in json.loads(odd)["rows"]}
    assert "Inbox Pile" in names_off, "with the concept off the same folder IS a container"

    code, explained = run(
        shim, capsys, "--root", str(tree), "--no-projects", "--import-area", "",
        "--explain", "Inbox Pile",
    )
    assert code == 0, explained
    assert "admission container" in explained, explained
    assert (
        "container 5 drop(s) - folders or archives, the floor is 5 (`container_counts()`)"
    ) in explained, explained


#: The two archive-drop containers the two doors must agree about: five direct
#: `.zip` drops in `Grimhollow Forge`, and one child folder holding a registered model
#: (`Vault/model.stl`) beside four direct `.zip` drops in `Vexmoor Guild`.
ARCHIVE_DROPS = ("Atlas", "Beacon", "Cinder", "Dusk", "Ember")
MIXED_ARCHIVES = ("Fathom", "Glimmer", "Harrow", "Ivory")


def write_archive_drop(path: Path) -> None:
    """One archive drop: a real (empty) zip on disk, so the walk sees an archive."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("readme.txt", "solid\n")


def seed_archive_containers(tmp_path: Path) -> tuple[Path, Path]:
    """Two archive-drop containers, and the database rows describing the SAME tree.

    `Grimhollow Forge` holds five direct `.zip` drops; `Vexmoor Guild` holds one child
    folder holding a registered model (`Vault/model.stl`) beside four direct `.zip` drops.
    Neither states a PDF and neither has a stored project row, so on BOTH doors the
    container count is the only rule that can admit either name. Every directory is a
    `folder` row and every file is a managed `asset` row (`storage_path` set,
    `source_path` NULL) - the predicate `_cached_tree()` reads for `container_counts()`.
    """
    from sqlalchemy import create_engine
    from sqlmodel import Session

    import models
    from migrations import run_migrations

    tree = tmp_path / "tree"
    for name in ARCHIVE_DROPS:
        write_archive_drop(tree / "Grimhollow Forge" / f"{name}.zip")
    write_models(tree / "Vexmoor Guild" / "Vault")
    for name in MIXED_ARCHIVES:
        write_archive_drop(tree / "Vexmoor Guild" / f"{name}.zip")

    db_path = tmp_path / "archive_drops.db"
    engine = create_engine(f"sqlite:///{db_path}")
    run_migrations(engine)
    try:
        with Session(engine) as session:
            for level in proposal_engine.scan_levels(str(tree)):
                if level["path"] == ".":
                    continue
                session.add(models.Folder(
                    name=level["path"].rsplit("/", 1)[-1],
                    storage_path=level["path"],
                ))
            for rel in proposal_engine.scan_model_paths(str(tree)):
                session.add(models.Asset(
                    name=Path(rel).stem,
                    filename=Path(rel).name,
                    mime="application/octet-stream",
                    size=10,
                    storage_path=rel,
                ))
            session.commit()
    finally:
        engine.dispose()
    return tree, db_path


def test_root_and_db_doors_agree_on_archive_drops_and_explain_prints_drops(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """AC-3: a direct archive is a DROP on both doors, and `--explain` prints drops.

    `Grimhollow Forge` holds five direct `.zip` drops and `Vexmoor Guild` holds one child
    folder holding a registered model beside four direct `.zip` drops - five drops each. No
    document statement and no stored project scope is in play (`--no-projects` on the
    walk; no `project` row in the database), so the container count is the ONLY rule
    that can admit either name, and the two doors must agree about it name by name.

    Mutation: drop the archive branch from `container_counts()` and neither door sees
    the drops; keep the JSON payload's row/evidence `tier`/`source`/`projects` off the
    `--db` side and the two documents stop being diffable name by name.
    """
    tree, db_path = seed_archive_containers(tmp_path)
    capsys.readouterr()

    code, out = run(shim, capsys, "--root", str(tree), "--json", "--no-projects")
    assert code == 0, out
    root_rows = {row["name"]: row for row in json.loads(out)["rows"]}

    result = subprocess.run(
        [sys.executable, str(SHIM_PATH), "--db", "--source", str(db_path), "--json"],
        capture_output=True, text=True, check=False, timeout=300,
        env=dict(os.environ, PYTHONPATH=str(SCRIPTS.parent / "api")),
    )
    assert result.returncode == 0, result.stderr[-2000:]
    db_rows = {row["name"]: row for row in json.loads(result.stdout)["rows"]}

    assert set(root_rows) == set(db_rows), (
        f"--root proposed {sorted(root_rows)}, --db proposed {sorted(db_rows)}"
    )
    for name in ("Grimhollow Forge", "Vexmoor Guild"):
        assert name in root_rows, sorted(root_rows)
        for door, row in (("--root", root_rows[name]), ("--db", db_rows[name])):
            assert row.get("tier") == "container", (door, row)
            assert row.get("source") == "container", (door, row)
            assert row.get("projects") == 5, (door, row)
            evidence = row.get("evidence") or []
            assert [entry.get("source") for entry in evidence] == ["container"], (
                door, evidence,
            )
            assert [entry.get("projects") for entry in evidence] == [5], (door, evidence)

    code, explained = run(
        shim, capsys, "--root", str(tree), "--no-projects", "--explain", "Grimhollow Forge"
    )
    assert code == 0, explained
    assert "admission container" in explained, explained
    assert (
        "container 5 drop(s) - folders or archives, the floor is 5 (`container_counts()`)"
    ) in explained, "the explain line counts drops, folders or archives"

    code, headline = run(shim, capsys, "--root", str(tree), "--no-projects")
    assert code == 0, headline
    assert "scored by drop count - folders or archives" in headline, headline


def seed_stopword_container(tmp_path: Path) -> tuple[Path, Path]:
    """One stopword container of five direct archives, and the rows describing it.

    `Vexmoor of the Print` holds five direct `.zip` drops and no child folders, so
    after the whole-name rule both doors must propose the folder name WHOLE. Every
    directory is a `folder` row and every file is a managed `asset` row
    (`storage_path` set, `source_path` NULL) - the predicate `_cached_tree()` reads
    for `container_counts()`.
    """
    from sqlalchemy import create_engine
    from sqlmodel import Session

    import models
    from migrations import run_migrations

    tree = tmp_path / "tree"
    folder = "Vexmoor of the Print"
    for name in ARCHIVE_DROPS:
        write_archive_drop(tree / folder / f"{name}.zip")

    db_path = tmp_path / "stopword_container.db"
    engine = create_engine(f"sqlite:///{db_path}")
    run_migrations(engine)
    try:
        with Session(engine) as session:
            for level in proposal_engine.scan_levels(str(tree)):
                if level["path"] == ".":
                    continue
                session.add(models.Folder(
                    name=level["path"].rsplit("/", 1)[-1],
                    storage_path=level["path"],
                ))
            for rel in proposal_engine.scan_model_paths(str(tree)):
                session.add(models.Asset(
                    name=Path(rel).stem,
                    filename=Path(rel).name,
                    mime="application/octet-stream",
                    size=10,
                    storage_path=rel,
                ))
            session.commit()
    finally:
        engine.dispose()
    return tree, db_path


def test_root_and_db_doors_agree_on_a_stopword_container_and_explain_says_so(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """A stopword container is proposed WHOLE by both doors, and explain says why.

    `Vexmoor of the Print` holds five direct archives. `--root --no-projects` (a bare
    walk; without `--no-projects` a project-root container is tree tier) and `--db`
    must agree on the whole name, and `--explain` prints the `packaging-word`
    name-shape verdict plus the honest note that the admission tier is what proposed
    the whole name.

    Mutation: take the token window for a container and both doors say `Vexmoor of`;
    drop the note and explain implies the refusal is the whole answer.
    """
    tree, db_path = seed_stopword_container(tmp_path)
    capsys.readouterr()

    code, out = run(shim, capsys, "--root", str(tree), "--json", "--no-projects")
    assert code == 0, out
    root_rows = {row["name"]: row for row in json.loads(out)["rows"]}

    result = subprocess.run(
        [sys.executable, str(SHIM_PATH), "--db", "--source", str(db_path), "--json"],
        capture_output=True, text=True, check=False, timeout=300,
        env=dict(os.environ, PYTHONPATH=str(SCRIPTS.parent / "api")),
    )
    assert result.returncode == 0, result.stderr[-2000:]
    db_rows = {row["name"]: row for row in json.loads(result.stdout)["rows"]}

    assert set(root_rows) == set(db_rows) == {"Vexmoor of the Print"}, (
        sorted(root_rows), sorted(db_rows)
    )
    for door, row in (
        ("--root", root_rows["Vexmoor of the Print"]),
        ("--db", db_rows["Vexmoor of the Print"]),
    ):
        assert row["tier"] == "container", (door, row)
        assert row["source"] == "container", (door, row)
        assert row["projects"] == 5, (door, row)
        assert row["witness_rows"] == 1, (door, row)

    code, explained = run(
        shim, capsys, "--root", str(tree), "--no-projects", "--explain",
        "Vexmoor of the Print",
    )
    assert code == 0, explained
    assert "name-shape verdict packaging-word" in explained, explained
    assert "admission container" in explained, explained
    assert (
        "container 5 drop(s) - folders or archives, the floor is 5 (`container_counts()`)"
    ) in explained, explained
    assert "canonical Vexmoor of the Print" in explained, explained
    assert "proposes its folder or document name WHOLE" in explained, explained


def seed_drop_family(tmp_path: Path) -> tuple[Path, Path]:
    """A container and its drop-shaped sibling, and the rows describing the SAME tree.

    `Grimhollow Forge` holds five direct `.zip` drops and
    `Grimhollow Forge - 2026 - Extra` holds five of its own. Neither states a PDF, and
    the database fixture carries no `project` rows at all, so on BOTH doors the
    container count is the only rule that can admit either folder - and the
    drop-prefix rule is what keeps the second out. Every directory is a `folder` row
    and every file is a managed `asset` row (`storage_path` set, `source_path` NULL) -
    the predicate `_cached_tree()` reads for `container_counts()`.
    """
    from sqlalchemy import create_engine
    from sqlmodel import Session

    import models
    from migrations import run_migrations

    tree = tmp_path / "tree"
    # Distinct filenames per folder: `asset.name` is unique per folder at the root
    # (`idx_asset_folder_name_unique`), so two root containers cannot share a name.
    drop_drops = ("Falcon", "Glacier", "Harbor", "Ivory", "Jasper")
    for container, names in (
        ("Grimhollow Forge", ARCHIVE_DROPS),
        ("Grimhollow Forge - 2026 - Extra", drop_drops),
    ):
        for name in names:
            write_archive_drop(tree / container / f"{name}.zip")

    db_path = tmp_path / "drop_family.db"
    engine = create_engine(f"sqlite:///{db_path}")
    run_migrations(engine)
    try:
        with Session(engine) as session:
            for level in proposal_engine.scan_levels(str(tree)):
                if level["path"] == ".":
                    continue
                session.add(models.Folder(
                    name=level["path"].rsplit("/", 1)[-1],
                    storage_path=level["path"],
                ))
            for rel in proposal_engine.scan_model_paths(str(tree)):
                session.add(models.Asset(
                    name=Path(rel).stem,
                    filename=Path(rel).name,
                    mime="application/octet-stream",
                    size=10,
                    storage_path=rel,
                ))
            session.commit()
    finally:
        engine.dispose()
    return tree, db_path


def test_root_and_db_doors_agree_on_a_drop_of_a_known_container_and_explain_says_so(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """AC-6 (`Mf-qvn9`): the two doors agree that a drop of a known maker is not proposed.

    `Grimhollow Forge` holds five direct `.zip` drops and its drop-shaped sibling
    `Grimhollow Forge - 2026 - Extra` holds five of its own. `--root --no-projects` (a
    bare walk - without `--no-projects`, `placement_rows()` makes each container a
    project root, tier `tree`, and the container-only rule cannot fire) and `--db`
    (whose fixture carries no `project` rows) must AGREE: the parent container is
    proposed and the drop is absent from BOTH, because the parent is the same-run
    known authority the drop's name starts with at a whole-token boundary.
    `--explain` on the drop prints the drop-of line rather than an admission claim.

    Mutation: drop the post-pass and both doors propose the drop-shaped container
    again; print the normal admission block for the drop in `--explain` and the
    operator is told a name is proposed that the queue never stored.
    """
    tree, db_path = seed_drop_family(tmp_path)
    capsys.readouterr()

    code, out = run(shim, capsys, "--root", str(tree), "--json", "--no-projects")
    assert code == 0, out
    root_rows = {row["name"]: row for row in json.loads(out)["rows"]}

    result = subprocess.run(
        [sys.executable, str(SHIM_PATH), "--db", "--source", str(db_path), "--json"],
        capture_output=True, text=True, check=False, timeout=300,
        env=dict(os.environ, PYTHONPATH=str(SCRIPTS.parent / "api")),
    )
    assert result.returncode == 0, result.stderr[-2000:]
    db_rows = {row["name"]: row for row in json.loads(result.stdout)["rows"]}

    assert set(root_rows) == set(db_rows), (
        f"--root proposed {sorted(root_rows)}, --db proposed {sorted(db_rows)}"
    )
    parent = "Grimhollow Forge"
    drop = "Grimhollow Forge - 2026 - Extra"
    assert parent in root_rows and parent in db_rows, sorted(root_rows)
    for door, row in (("--root", root_rows[parent]), ("--db", db_rows[parent])):
        assert row.get("tier") == "container", (door, row)
        assert row.get("source") == "container", (door, row)
        assert row.get("projects") == 5, (door, row)
    assert drop not in root_rows, (
        "--root proposed a container that is a drop of a maker it already knows"
    )
    assert drop not in db_rows, (
        "--db proposed a container that is a drop of a maker it already knows"
    )

    code, explained = run(
        shim, capsys, "--root", str(tree), "--no-projects", "--explain", drop
    )
    assert code == 0, explained
    assert f"not proposed: it is a drop of {parent}" in explained, explained
    assert (
        "a container whose name starts with a maker the vocabulary already knows"
    ) in explained, explained


def test_db_mode_honours_a_stored_import_area_in_the_copy(
    tmp_path: Path,
) -> None:
    """`--db` reads `curator.import_area` from the copied database, not the flag only.

    Mutation: pass `DEFAULT_TUNABLES` into the product's suggest/rebuild instead of
    reading the setting and a stored area is ignored until a pass restarts.
    """
    _tree, db_path = seed_container_library(tmp_path)
    env = dict(os.environ, PYTHONPATH=str(SCRIPTS.parent / "api"))

    def names() -> set:
        result = subprocess.run(
            [sys.executable, str(SHIM_PATH), "--db", "--source", str(db_path), "--json"],
            capture_output=True, text=True, check=False, timeout=300, env=env,
        )
        assert result.returncode == 0, result.stderr[-2000:]
        return {row["name"] for row in json.loads(result.stdout)["rows"]}

    assert "Vexmoor Guild" in names(), "default import area adverts the container"

    import sqlite3

    connection = sqlite3.connect(db_path)
    try:
        connection.execute(
            "INSERT INTO appconfig (key, value) VALUES (?, ?)",
            ("curator.import_area", "Vexmoor Guild"),
        )
        connection.commit()
    finally:
        connection.close()
    assert "Vexmoor Guild" not in names(), "the stored area is read from the copy"


def test_db_mode_commits_an_explicit_import_area_override_into_the_run(
    tmp_path: Path,
) -> None:
    """`--db --import-area` is committed on the copy before suggest, and visible.

    Mutation: apply the override only after `suggest()` (or to a separate session)
    and the run still proposes the container name the override excluded.
    """
    _tree, db_path = seed_container_library(tmp_path)
    env = dict(os.environ, PYTHONPATH=str(SCRIPTS.parent / "api"))
    result = subprocess.run(
        [
            sys.executable, str(SHIM_PATH), "--db", "--source", str(db_path),
            "--json", "--import-area", "Vexmoor Guild",
        ],
        capture_output=True, text=True, check=False, timeout=300, env=env,
    )
    assert result.returncode == 0, result.stderr[-2000:]
    names = {row["name"] for row in json.loads(result.stdout)["rows"]}
    assert "Vexmoor Guild" not in names, (
        "the explicit override must be committed before suggest() reads the setting"
    )


def test_an_invalid_import_area_exits_two_before_copying_the_source(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """`--import-area a/b` is an argv error (exit 2), before `--db` touches a copy.

    Mutation: validate after `run_db()` starts and the missing source's honest
    "no such database" exit happens first (or a real source is copied before refusal).
    """
    missing = tmp_path / "missing.db"
    capsys.readouterr()
    with pytest.raises(SystemExit) as escaped:
        shim.main(["--db", "--source", str(missing), "--import-area", "a/b"])
    assert escaped.value.code == 2
    err = capsys.readouterr().err
    assert "import area" in err
    assert "no such database" not in err, "validation must run before the DB copy"
    assert not missing.exists()

    with pytest.raises(SystemExit) as root_escaped:
        shim.main(["--root", str(tmp_path), "--import-area", "a/b"])
    assert root_escaped.value.code == 2
    root_err = capsys.readouterr().err
    assert "import area" in root_err
    assert "single folder name" in root_err


# --- Mf-qfok: the container-tier name relaxation in the harness ------------


def write_drop_folders(tree: Path, name: str, count: int) -> None:
    """`count` one-token child drop folders, each holding one registered model."""
    for index in range(count):
        write_models(tree / name / f"drop{index}")


def test_explain_shows_the_synthesized_container_admission_and_the_strict_negatives(
    shim: ModuleType, tmp_path: Path, capsys
) -> None:
    """`--explain` shows the container admission and the strict boundaries.

    `Kestrel` (single token) and `Vexmoor 8` (short trailing number) hold five drop
    folders each, so with `--no-projects` the container map is the only rule that can
    admit them: `--explain` prints `admission container` and, for `Kestrel` whose
    `kept` run list is empty, the synthesized container line naming
    `suggestion_refusal(..., tier='container')`. `Sablebridge 2 0` (two numeric
    tokens) stays refused `numeric-token` and prints no container admission;
    `Grimhollow` with only four drops stays strictly refused `no-token-window`.

    Mutation: keep the HEAD refusal in `explain_report()` and `Kestrel` prints
    `name-shape verdict no-token-window` beside its container admission; drop the
    stage-(c) line and the empty-run admission has no explanation.
    """
    tree = tmp_path / "tree"
    write_drop_folders(tree, "Kestrel", 5)
    write_drop_folders(tree, "Vexmoor 8", 5)
    write_drop_folders(tree, "Sablebridge 2 0", 5)
    write_drop_folders(tree, "Grimhollow", 4)

    code, explained = run(
        shim, capsys, "--root", str(tree), "--no-projects", "--explain", "Kestrel"
    )
    assert code == 0, explained
    assert "admission container" in explained, explained
    assert "name-shape verdict passes every gate" in explained, explained
    assert "no surviving run is admitted under its own name" in explained, explained
    assert "suggestion_refusal" in explained and "tier='container'" in explained, explained

    code, explained = run(
        shim, capsys, "--root", str(tree), "--no-projects", "--explain",
        "Sablebridge 2 0",
    )
    assert code == 0, explained
    assert "name-shape verdict numeric-token" in explained, explained
    assert "admission container" not in explained, explained

    code, explained = run(
        shim, capsys, "--root", str(tree), "--no-projects", "--explain", "Grimhollow"
    )
    assert code == 0, explained
    assert "name-shape verdict no-token-window" in explained, explained

    code, explained = run(
        shim, capsys, "--root", str(tree), "--no-projects", "--explain", "Vexmoor 8"
    )
    assert code == 0, explained
    assert "admission container" in explained, explained
    assert "passes every gate" in explained, explained


def test_gate_verdict_and_gate_tally_keep_the_strict_answer(
    shim: ModuleType, tmp_path: Path
) -> None:
    """`gate_verdict()` and `gate_tally()` keep STRICT defaults after the relaxation.

    The container-tier relaxation exists (`suggestion_refusal(..., tier="container")`
    is `None` for `Kestrel` and `Vexmoor 8`), yet the harness's own gate answers stay
    strict: `no-token-window`, `numeric-token`, and `None` for the ordinary
    `Kestrel Works`. The tally over a tree holding the containers still counts the
    `Vexmoor 8` window's PRE-gate `numeric-token`, because no tier relaxation reaches
    the strict helpers.

    Mutation: default these helpers to `tier="container"` and `gate_verdict("Kestrel")`
    returns `None` while the tally silently loses its `numeric-token` refusal.
    """
    assert proposal_engine.suggestion_refusal("Kestrel", tier="container") is None
    assert proposal_engine.suggestion_refusal("Vexmoor 8", tier="container") is None
    assert shim.gate_verdict("Kestrel") == "no-token-window"
    assert shim.gate_verdict("Vexmoor 8") == "numeric-token"
    assert shim.gate_verdict("Kestrel Works") is None

    tree = tmp_path / "tree"
    write_drop_folders(tree, "Vexmoor 8", 5)
    write_drop_folders(tree, "Kestrel", 5)
    tally = shim.gate_tally(proposal_engine.scan_levels(str(tree)))
    assert tally["numeric-token"] >= 1, tally

