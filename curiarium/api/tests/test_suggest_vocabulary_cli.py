"""The suggester's dev harness: two modes, one engine, and nothing that can write.

`curiarium/scripts/suggest_vocabulary.py` is argv plus rendering (`Mf-994l`), so what
this module pins is what the SHIM must not own and what its two promises mean:

* **read-only by construction** - a static AST audit of the shim (no `open` for write,
  no rename, no mkdir, no `shutil` copy) and a RUNTIME proof against a database whose
  WAL is deliberately UNCHECKPOINTED, because a copy taken with a plain
  `sqlite3.connect(source)` checkpoints it and would pass this test while quietly
  writing to a file it promised not to touch;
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
import subprocess
import sys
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

    Mutation: regenerate the baseline from this build and the diff becomes empty -
    which is why the fixture is committed and the test reads it rather than writing it.
    """
    assert BASELINE.exists(), f"the HEAD baseline is missing: {BASELINE}"
    build_tree(tmp_path)
    code, out = run(shim, capsys, "--root", str(tmp_path), "--json", "--diff", str(BASELINE))
    assert code == 0
    diff = json.loads(out)["diff"]
    assert sorted(diff["appeared"]) == ["Vendor Name Here"], diff["appeared"]
    assert sorted(diff["disappeared"]) == ["Hand L", "Hand Tray"], diff["disappeared"]
    assert "Artisan Guild" in diff["unchanged"] if isinstance(
        diff.get("unchanged"), list
    ) else True
    # ... and the family HEAD never proposed is absent from THIS run too, by the gate.
    names = [row["name"] for row in json.loads(out)["rows"]]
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
    # Imported here, not at module scope: this module's static audit must still run
    # on a host whose venv has no database stack, and the CLI fixture is host-only.
    from sqlalchemy import create_engine
    from sqlmodel import Session

    import curator_cache
    import models
    from migrations import run_migrations

    tree = tmp_path / "tree"
    build_tree(tree)

    # The project roots are the ones `--root` derives, so the comparison is fair: the
    # database is told the same topology the walk would decide for itself.
    roots = [
        row["current"]
        for row in proposal_engine.placement_rows(str(tree))["rows"]
    ]

    engine = create_engine(f"sqlite:///{tmp_path / 'lib.db'}")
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

    # `run_migrations` printed its census lines to stdout and `capsys` captured
    # them; drain them so `run()`'s `out` is the JSON artefact alone.
    capsys.readouterr()

    code, out = run(shim, capsys, "--root", str(tree), "--json")
    assert code == 0
    root_names = {row["name"] for row in json.loads(out)["rows"]}

    # `--db` repoints `DB_URL`/`FILE_STORAGE` for its own process, so it has to be a
    # subprocess; its status line goes to stderr by design, stdout is the artefact.
    result = subprocess.run(
        [sys.executable, str(SHIM_PATH), "--db", "--source", str(tmp_path / "lib.db"),
         "--json"],
        capture_output=True, text=True, check=False, timeout=300,
        env=dict(os.environ, PYTHONPATH=str(SCRIPTS.parent / "api")),
    )
    assert result.returncode == 0, result.stderr[-2000:]
    db_names = {row["name"] for row in json.loads(result.stdout)["rows"]}

    assert root_names == db_names, (
        f"--root proposed {sorted(root_names)}, --db proposed {sorted(db_names)}"
    )
    # A shared empty set would pass the equality above and prove nothing.
    assert "Artisan Guild" in root_names, sorted(root_names)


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
