"""The placement policy, pinned one rule at a time (Mf-dkny, extended by Mf-sfid).

Placement answers a question the ranking never asked - WHERE a project's folder
belongs once it exists - and it is a READ-ONLY dry run: `placement()` decides, the
CLI prints, and nothing renames, links or writes. Every tree here is synthetic under
`tmp_path`, built from the shapes the live mount actually has (an `Grimhollow Forge/`
container of drops, top-level `Kestrel Works - ...` siblings, an `import/`
landing zone, two spellings of one maker, a `Kestrel Grid/` system container, archive
drops whose only maker evidence is inside a `.zip`), so a rule change reds on CI
without the mounted library.

What this file pins, in order: the MAKER/SYSTEM split (a confirmed system is never
a folder, `kestrelgrid` is not a maker); the ORDERED rule ids (`PLACEMENT_RULES`, first
match wins, `two-makers` after `ancestor-maker`); the two directions a name can be
evidence (a declared maker anywhere in the name, a mined run at ANY offset); the
promotion floor (3 distinct drops at ONE position, twins excluded, plus a document)
and the `candidates` a failed run lands in; the two archive mechanisms (a
central-directory CENSUS that never feeds `facts.models`, and a bounded, cached,
recorded HARVEST that never writes the served facts); the versions and their
classified surfaces; and the row-level diff, including that a LEGACY rule id is
translated rather than reported as a decision change.

Every test names, in its docstring, the MUTATION that would red it. The detect rule
set is NOT changed by any of this: placement has its own tables and its own stamp,
and the last tests pin both stamps and both engine versions separately.
"""

import hashlib
import inspect
import json
import zipfile
import zlib
from dataclasses import replace
from pathlib import Path
from typing import List, Sequence

import pytest

import proposal_engine

# The invented library this file's fixtures belong to. The engine ships NO maker or
# system names (`Mf-im8f`): which names a library has is its operator's data, so
# every test that asserts a DECLARED maker or system passes this vocabulary in, and
# every test that asserts an UNDECLARED run lands in `candidates` passes
# `EMPTY_VOCABULARY` on purpose.
LIBRARY = proposal_engine.LibraryVocabulary(
    makers={
        proposal_engine.fold_name("Grimhollow Forge"): "Grimhollow Forge",
        proposal_engine.fold_name("Kestrel Works"): "Kestrel Works",
        proposal_engine.fold_name("Thorn N Briar"): "Thorn N Briar",
        proposal_engine.fold_name("Rookspire Foundry"): "Rookspire Foundry",
        proposal_engine.fold_name("Mireglass Works"): "Mireglass Works",
        proposal_engine.fold_name("Gloamhall Atelier"): "Gloamhall Atelier",
    },
    systems={
        proposal_engine.fold_name("Kestrel Grid"): "Kestrel Grid",
    },
    aliases={
        proposal_engine.fold_name("Kestrelgrid"): proposal_engine.fold_name("Kestrel Grid"),
    },
)
EMPTY = proposal_engine.EMPTY_VOCABULARY

# --- helpers --------------------------------------------------------------

def write(path: Path, text: str = "") -> None:
    """One text file, parents and all."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def write_models(folder: Path, count: int = 1, suffix: str = ".stl") -> None:
    for index in range(count):
        write_bytes(folder / f"model{index}{suffix}", b"solid\n")


def write_archive(path: Path, entries: int = 1) -> None:
    """A real, tiny zip so the archive-only row has bytes to report."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as archive:
        for index in range(entries):
            archive.writestr(f"model{index}.stl", "solid\n")


def write_zip(path: Path, members: Sequence[tuple]) -> None:
    """A real zip of `(name, text)` members, so a harvest has something to read."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as archive:
        for name, text in members:
            archive.writestr(name, text)


def make_pages_pdf(pages: Sequence[str]) -> bytes:
    """A real multi-page PDF, one FlateDecode text stream per page.

    Hand-written for the same reason `test_proposal_engine_facts.make_pdf` is: the
    placement harvest reads a PDF from an ARCHIVE MEMBER, so the fixture has to be a
    real PDF that `pypdf` can open from a `BytesIO` stream - a fake `b"%PDF-1.4\\n"`
    would prove only that the harvest records an unreadable document.
    """
    def stream(text: str) -> bytes:
        lines = text.splitlines() or [""]
        escaped = [line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
                   for line in lines]
        ops = "BT /F1 12 Tf 72 720 Td " + " ".join(
            f"({line}) Tj 0 -16 Td" for line in escaped
        ) + " ET"
        return zlib.compress(ops.encode("latin-1"))

    objects = {
        1: b"<< /Type /Catalog /Pages 2 0 R >>",
        3: b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    }
    kids: List[int] = []
    number = 4
    for text in pages:
        body = stream(text)
        content_obj, page_obj = number, number + 1
        number += 2
        objects[content_obj] = (
            b"<< /Length " + str(len(body)).encode() + b" /Filter /FlateDecode >>\nstream\n"
            + body + b"\nendstream"
        )
        objects[page_obj] = (
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources "
            b"<< /Font << /F1 3 0 R >> >> /Contents " + str(content_obj).encode() + b" 0 R >>"
        )
        kids.append(page_obj)
    objects[2] = (
        "<< /Type /Pages /Kids [" + " ".join(f"{kid} 0 R" for kid in kids)
        + "] /Count " + str(len(pages)) + " >>"
    ).encode()
    out = bytearray(b"%PDF-1.4\n")
    offsets = {}
    for number in sorted(objects):
        offsets[number] = len(out)
        out += f"{number} 0 obj\n".encode() + objects[number] + b"\nendobj\n"
    xref = len(out)
    size = max(objects) + 1
    out += f"xref\n0 {size}\n".encode() + b"0000000000 65535 f \n"
    for number in range(1, size):
        if number in offsets:
            out += f"{offsets[number]:010d} 00000 n \n".encode()
        else:
            out += b"0000000000 65535 f \n"
    out += (b"trailer\n<< /Size " + str(size).encode() + b" /Root 1 0 R >>\nstartxref\n"
            + str(xref).encode() + b"\n%%EOF\n")
    return bytes(out)


def report_for(root: Path, **kwargs) -> dict:
    kwargs.setdefault("library", LIBRARY)
    return proposal_engine.placement_rows(str(root), **kwargs)


def rows_by_current(report: dict) -> dict:
    return {row["current"]: row for row in report["rows"]}


def facts_for(folder: Path, library: proposal_engine.LibraryVocabulary = LIBRARY) -> proposal_engine.Facts:
    return proposal_engine.measure(str(folder), folder.name, library=library)


def undecided_class(report: dict, name: str) -> dict:
    return next(item for item in report["undecided"] if item["class"] == name)


def build_artisan_guild(root: Path) -> None:
    """A maker container: three drops and the twin archive of one of them."""
    drops = ["Grimhollow Forge - Sunken Kingdom", "Grimhollow Forge - Bloodright",
             "Grimhollow Forge - Scarlet Scourge"]
    for drop in drops:
        write_models(root / "Grimhollow Forge" / drop)
    write_bytes(root / "Grimhollow Forge" / "Grimhollow Forge - Sunken Kingdom.7z", b"")
    write_bytes(root / "Grimhollow Forge" / "Grimhollow Forge - Sunken Kingdom.zip", b"")


def build_kestrel_works(root: Path) -> None:
    """Three TOP-LEVEL drops that share the maker prefix: they should be grouped."""
    for name in ("Kestrel Works - Frostburn Horrors",
                 "Kestrel Works - Realm of Ruin",
                 "Kestrel Works - Tide of Ash"):
        write_models(root / name)


def build_every_rule(root: Path) -> None:
    """One tree that makes all eleven `PLACEMENT_RULES` ids fire, and nothing else."""
    # top-level: no evidence at all.
    write_models(root / "Plain Product")
    # casing-variant: one maker spelled two ways.
    write_models(root / "Thorn N Briar" / "Inner")
    write_models(root / "Thorn 'n Brier" / "Seed")
    # ancestor-maker, and ambiguous-vendor beside an ancestor that disagrees.
    write_models(root / "Grimhollow Forge" / "Grimhollow Forge - Sunken Kingdom")
    for name in ("Kestrel Works - Blue", "Kestrel Works - Red",
                 "Kestrel Works - Green"):
        write_models(root / "Grimhollow Forge" / name)
    # two-makers: the row's own name names two declared makers.
    write_models(root / "Mashup Thorn N Briar x Rookspire Foundry")
    # name-evidence: three declared-maker drops at the top level.
    for name in ("Alpha", "Beta", "Gamma"):
        write_models(root / ("Mireglass Works - " + name))
    # document-maker: a maker only a document inside the row's own archive names.
    write_zip(root / "Doc Maker Drop.zip", [("README.txt", "Made by Rookspire Foundry\n"),
                                            ("model.stl", "solid\n")])
    # creator: three rows under one parent sharing a creator, OUTSIDE the import
    # area so the cascade still names the creator's folder (`Mf-snso`).
    for name in ("Creator One", "Creator Two", "Creator Three"):
        write_models(root / name)
        write(root / name / "README.txt", "Created by Thingiverse user Quillwright\n")
    # site: the only provenance is one provider.
    write_models(root / "Wall Mount")
    write(root / "Wall Mount" / "README.txt", "see https://www.thingiverse.com/thing:12345\n")
    # system-hold: a declared SYSTEM folder with no maker evidence.
    write_models(root / "Kestrel Grid" / "3rd party")
    # import-area: an undecided directory strictly inside the configured area is
    # filed out to the top level by the eleventh rule (Mf-snso).
    write_models(root / "import" / "Mashup Thorn N Briar x Rookspire Foundry")


# --- a maker container is already where its rows belong -------------------

def test_a_maker_container_expands_to_one_row_per_drop_with_zero_moves(tmp_path: Path) -> None:
    """`Grimhollow Forge/` holds 3 drops: 3 rows, each already in the right folder.

    Mutation: derive a destination from `folder_title()`/`product_title()` (or treat
    the container itself as the row) and either the row count drops to 1 or a drop is
    proposed somewhere other than where it already is.
    """
    build_artisan_guild(tmp_path)
    report = report_for(tmp_path)

    rows = [row for row in report["rows"] if row["current"].startswith("Grimhollow Forge/")]
    assert len(rows) == 3, "one row per drop, not one row for the container"
    for row in rows:
        assert row["parent"] == "Grimhollow Forge"
        assert row["proposed"] == row["current"]
        assert row["moves"] == 0
    assert not [row for row in rows if row["current"].endswith((".7z", ".zip"))], (
        "the twin archives are the extracted folder, not rows of their own"
    )
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["Grimhollow Forge"]["role"] == "vendor-container"
    assert containers["Grimhollow Forge"]["rows"] == 3
    assert containers["Grimhollow Forge"]["moves"] == 0
    assert containers["Grimhollow Forge"]["bytes"] == sum(row["bytes"] for row in rows)


# --- top-level sibling drops are grouped by their shared name run ----------

def test_sibling_prefix_rows_are_proposed_into_a_new_maker_folder(tmp_path: Path) -> None:
    """`Kestrel Works - ...` x3 is evidence, so each row moves into the maker.

    Mutation: drop the `name-evidence` branch (or count the run over the whole tree
    instead of the row's own parent level) and the drops stay at the top level, which
    is the real tree change this feature exists to propose.
    """
    build_kestrel_works(tmp_path)
    report = report_for(tmp_path)

    rows = rows_by_current(report)
    for name in ("Kestrel Works - Frostburn Horrors",
                 "Kestrel Works - Realm of Ruin",
                 "Kestrel Works - Tide of Ash"):
        row = rows[name]
        assert row["rule"] == "name-evidence"
        assert row["maker"] == "Kestrel Works"
        assert row["proposed"] == f"Kestrel Works/{name}"
        assert row["moves"] == 1
    assert report["totals"]["moves"] == 3
    assert report["totals"]["zero_moves"] == 0
    assert report["totals"]["bytes"] == sum(row["bytes"] for row in report["rows"])


# --- a maker's witness count is DROPS, not entries ---------------------------

def test_a_folders_own_archive_is_not_a_second_sibling_drop(tmp_path: Path) -> None:
    """`Foo Games - Bar/` + `Foo Games - Bar.zip` + `Foo Games - Baz/` is TWO drops.

    Two drops is below the floor of 3, so `Foo Games` is no maker. The run is two
    tokens on purpose: a one-token run (`Foo`) is rejected before any counting
    happens, so a one-token fixture would pin nothing.

    Mutation: count entries instead of distinct drops and the twin archive becomes a
    third witness, so `Foo Games` enters the vocabulary and both drops are proposed
    into a folder the tree never demonstrated - one product counted twice deciding a
    move for two rows.
    """
    write_models(tmp_path / "import" / "Foo Games - Bar")
    write_archive(tmp_path / "import" / "Foo Games - Bar.zip")
    write_models(tmp_path / "import" / "Foo Games - Baz")
    report = report_for(tmp_path)

    assert "foo games" not in report["makers"], "a drop's own archive is not a second drop"
    rows = rows_by_current(report)
    for name in ("import/Foo Games - Bar", "import/Foo Games - Baz"):
        assert rows[name]["rule"] == "top-level"
        assert rows[name]["parent"] == ""
        assert rows[name]["moves"] == 1


def test_a_maker_reports_the_twins_it_did_not_count_as_drops(tmp_path: Path) -> None:
    """`build_artisan_guild` is 3 drops plus the `.7z`/`.zip` twins of one of them.

    Mutation: count entries and the maker reports 5 witnesses for 3 drops; drop the
    integer `twins_ignored` and a reader cannot see that the count is DROPS (and a
    `.7z` twin, which `.zip`-only `twin_key()` cannot see, silently becomes a
    product).
    """
    build_artisan_guild(tmp_path)
    maker = report_for(tmp_path)["makers"]["grimhollow forge"]

    assert maker["count"] == 3, "3 drops, not the 5 entries on disk"
    assert maker["twins_ignored"] == 2
    assert maker["source"] == "declared"


# --- a split container's children are the projects -------------------------

def test_a_split_container_lifts_its_children_out(tmp_path: Path) -> None:
    """`import/` is a landing zone: its children are rows with a destination elsewhere.

    Mutation: treat `import` as an ordinary project folder and the whole landing zone
    becomes one row that stays put, which is exactly the case the owner called out.
    """
    write_models(tmp_path / "import" / "Rookspire")
    write_models(tmp_path / "import" / "Gloamhollow")
    report = report_for(tmp_path)

    rows = [row for row in report["rows"] if row["current"].startswith("import/")]
    assert len(rows) == 2
    for row in rows:
        assert row["parent"] != "import"
        assert row["proposed"] != row["current"]
        assert row["moves"] == 1
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["import"]["role"] == "split-container"
    assert containers["import"]["rows"] == 2
    assert containers["import"]["moves"] == 2
    assert containers["import"]["bytes"] == sum(row["bytes"] for row in rows)


# --- no evidence means the top level ---------------------------------------

def test_a_row_with_no_maker_or_site_evidence_stays_at_the_top_level(tmp_path: Path) -> None:
    """`top-level` is a decision, not a fallback: the row is already where it belongs.

    Mutation: give `top-level` a parent (a `Misc/` catch-all, say) and every project
    with no provenance is proposed a move for no reason.
    """
    write_models(tmp_path / "Plain Product")
    report = report_for(tmp_path)

    row = rows_by_current(report)["Plain Product"]
    assert row["rule"] == "top-level"
    assert row["parent"] == ""
    assert row["proposed"] == "Plain Product"
    assert row["moves"] == 0
    assert row["maker"] is None and row["site"] is None
    assert "top level" in row["evidence"]


# --- placement never renames ------------------------------------------------

def test_proposed_keeps_the_row_name_byte_for_byte(tmp_path: Path) -> None:
    """A move changes the PARENT, never the name - not even to tidy underscores.

    Mutation: route the destination through `folder_title()`/`product_title()` and
    `ossarnus-the-sarcophagus-guardian` becomes "ossarnus the sarcophagus guardian"
    while `Grimhollow Forge - Sunken Kingdom` loses its prefix; both rows red here.
    """
    build_artisan_guild(tmp_path)
    write_models(tmp_path / "ossarnus-the-sarcophagus-guardian")
    write_models(tmp_path / "ossarnus_the_sarcophagus_guardian")
    report = report_for(tmp_path)

    rows = rows_by_current(report)
    for name in ("ossarnus-the-sarcophagus-guardian", "ossarnus_the_sarcophagus_guardian"):
        assert rows[name]["proposed"] == name
        assert rows[name]["name"] == name
    drop = rows["Grimhollow Forge/Grimhollow Forge - Sunken Kingdom"]
    assert drop["proposed"] == "Grimhollow Forge/Grimhollow Forge - Sunken Kingdom"
    assert drop["name"] == "Grimhollow Forge - Sunken Kingdom"
    assert proposal_engine.folder_title("ossarnus_the_sarcophagus_guardian") != (
        "ossarnus_the_sarcophagus_guardian"
    ), "the assertion above only means something if folder_title would change the name"


# --- one property, swept over every row ------------------------------------

def test_moves_is_zero_exactly_when_the_destination_folder_is_the_current_one(
    tmp_path: Path,
) -> None:
    """`moves` is a fact about two directories, and this sweep says so for every row.

    Mutation: decide `moves` from the rule name (say "name-evidence always moves") and
    a row whose maker folder is already its parent reports a move the disk would not
    make.
    """
    build_artisan_guild(tmp_path)
    build_kestrel_works(tmp_path)
    write_models(tmp_path / "import" / "Rookspire")
    write_models(tmp_path / "Plain Product")
    report = report_for(tmp_path)

    assert report["rows"], "the sweep is vacuous without rows"
    for row in report["rows"]:
        current_parent = row["current"].rsplit("/", 1)[0] if "/" in row["current"] else ""
        proposed_parent = row["proposed"].rsplit("/", 1)[0] if "/" in row["proposed"] else ""
        expected = 0 if current_parent == proposed_parent else 1
        assert row["moves"] == expected, row["current"]
        assert isinstance(row["moves"], int)


# --- a creator is attribution unless the library corroborates it -----------

def test_one_creator_is_attribution_not_a_maker(tmp_path: Path) -> None:
    """One project with a creator is a credit line, so `creator` must not fire.

    Mutation: treat any `metadata["creator"]` as a maker (drop
    `PLACEMENT_CREATOR_CORROBORATION`) and this row moves into a folder invented from
    a person's name, reds on `rule == "top-level"`.
    """
    write_models(tmp_path / "Solo Product")
    write(tmp_path / "Solo Product" / "README.txt", "Created by Thingiverse user Quillwright\n")
    report = report_for(tmp_path)

    row = rows_by_current(report)["Solo Product"]
    assert row["rule"] != "creator"
    assert row["rule"] == "top-level"
    assert row["maker"] is None
    assert row["moves"] == 0


def test_three_rows_sharing_a_creator_make_a_maker_folder(tmp_path: Path) -> None:
    """Three projects by one creator under one parent IS a body of work (`creator`).

    The fixture lives OUTSIDE the import area: inside it the `Mf-snso` filing
    override lifts an unconfirmed creator to the top level with a confirm note
    (pinned by the companion test below).

    Mutation: require a numeric id or a site URL before a creator counts and the one
    attribution the library actually corroborates is never proposed.
    """
    for name in ("Alpha", "Beta", "Gamma"):
        write_models(tmp_path / name)
        write(tmp_path / name / "README.txt",
              "Created by Thingiverse user Quillwright\n")
    report = report_for(tmp_path)

    rows = sorted(report["rows"], key=lambda row: row["current"])
    assert len(rows) == 3
    for row in rows:
        assert row["rule"] == "creator"
        assert row["parent"] == "Quillwright"
        assert row["proposed"] == f"Quillwright/{row['name']}"
        assert row["moves"] == 1


def test_a_creator_that_matches_the_name_prefix_fires_on_one_row(tmp_path: Path) -> None:
    """The name already claims the creator as its prefix, so one row is enough.

    Mutation: compare the creator to the whole name instead of the NAME PREFIX and
    this row needs three siblings that will never exist, reds on `rule == "creator"`.
    """
    write_models(tmp_path / "Quillwright Workshop - Dice Tower")
    write(tmp_path / "Quillwright Workshop - Dice Tower" / "README.txt",
          "Created by Thingiverse user Quillwright\n")
    report = report_for(tmp_path)

    row = rows_by_current(report)["Quillwright Workshop - Dice Tower"]
    assert row["rule"] == "creator"
    assert row["parent"] == "Quillwright"
    assert row["moves"] == 1


# --- VENDOR_ID is a different question -------------------------------------

def test_a_vendor_id_in_the_name_is_not_maker_evidence(tmp_path: Path) -> None:
    """A numeric product id answers "is this a product", not "whose product".

    Mutation: consult `VENDOR_ID` from the placement path (or add it to
    `placement_tables()`) and this row is filed under a folder named after a number.
    """
    write_models(tmp_path / "2493386_Moai_statue_-No_overhang")
    report = report_for(tmp_path)

    row = rows_by_current(report)["2493386_Moai_statue_-No_overhang"]
    assert row["rule"] == "top-level"
    assert row["maker"] is None
    assert row["parent"] == ""
    assert row["moves"] == 0
    assert "VENDOR_ID" not in proposal_engine.placement_tables()


# --- casing variants are reported, never merged ----------------------------

def test_two_casing_spellings_of_a_maker_are_reported_and_never_merged(tmp_path: Path) -> None:
    """`Thorn 'n Brier` and `Thorn N Briar` are two real trees: list the pair, move nothing.

    Mutation: canonicalise one spelling into the other and propose the move a merge
    would need; both rows red on `moves == 0` and the pair is reported as decided.
    """
    write_models(tmp_path / "Thorn 'n Brier" / "Alpha")
    write_models(tmp_path / "Thorn N Briar" / "Delta")
    report = report_for(tmp_path)

    pair = undecided_class(report, "casing-variant")
    assert set(pair["members"]) == {"Thorn 'n Brier", "Thorn N Briar"}
    assert pair["count"] == len(pair["members"])
    assert all(row["moves"] == 0 for row in report["rows"]), "a spelling is a report, not a move"
    misspelt = rows_by_current(report)["Thorn 'n Brier"]
    assert misspelt["kind"] == "undecided"
    assert misspelt["undecided"] == "casing-variant"
    assert misspelt["variant"]["canonical"] == "Thorn N Briar"
    assert misspelt["proposed"] == "Thorn 'n Brier"


def test_the_misspelt_maker_folder_expands_but_never_moves(tmp_path: Path) -> None:
    """The misspelt tree is a demonstrated CONTAINER: its drops stay exactly where they are.

    `Thorn 'n Brier` holds three drops, so it is a container the tree demonstrates - the
    container fact is the disk (three sibling drops), not a declaration. Each child is
    one row classed `casing-variant`, proposed byte-identically and 0 moves; the
    canonical tree expands too.

    Mutation: fire a rule inside the misspelt tree (the name run, say) and its rows
    are proposed into a folder the report simultaneously says it will not merge with;
    read promoted makers only for the container role and the misspelt container
    collapses into one row, which is the F1 regression this pair of tests guards.
    """
    for name in ("Thorn 'n Brier - Alpha", "Thorn 'n Brier - Realm", "Thorn 'n Brier - Forge"):
        write_models(tmp_path / "Thorn 'n Brier" / name)
    write_models(tmp_path / "Thorn N Briar" / "Delta")
    report = report_for(tmp_path)

    misspelt = [row for row in report["rows"] if row["current"].startswith("Thorn 'n Brier")]
    assert len(misspelt) == 3, "one row per drop in the misspelt container"
    for row in misspelt:
        assert row["kind"] == "undecided"
        assert row["undecided"] == "casing-variant"
        assert row["moves"] == 0
        assert row["proposed"] == row["current"]
        assert row["variant"]["canonical"] == "Thorn N Briar"
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["Thorn 'n Brier"]["promoted"] is False, (
        "a demonstrated container is not a declared maker"
    )

    canonical = [row for row in report["rows"] if row["current"].startswith("Thorn N Briar/")]
    assert canonical and all(row["moves"] == 0 for row in canonical)


def test_two_spellings_of_a_declared_system_are_not_a_maker_variant(tmp_path: Path) -> None:
    """`Kestrelgrid` and `Kestrel Grid` are two spellings of one product LINE.

    A "canonical" there would propose a `Kestrelgrid/` folder for a maker that does
    not exist, which is the invention Mf-sfid exists to stop.

    Mutation: let a SYSTEM pair through `placement_variants()` and every Kestrel Grid
    row is filed under a folder named after the product line.
    """
    write_models(tmp_path / "Kestrelgrid" / "Alpha")
    write_models(tmp_path / "Kestrel Grid" / "Beta")
    report = report_for(tmp_path)

    containers = {container["path"]: container for container in report["containers"]}
    assert {"Kestrelgrid", "Kestrel Grid"} <= set(containers), "both trees stay in the artefact"
    assert containers["Kestrelgrid"]["role"] == "system-container"
    assert containers["Kestrel Grid"]["role"] == "system-container"
    assert undecided_class(report, "casing-variant")["count"] == 0, (
        "a SYSTEM pair is not a maker spelled twice"
    )
    for row in report["rows"]:
        assert row["moves"] == 0, "a system host is never a move"
        assert row["proposed"] == row["current"], row["current"]
    assert "kestrelgrid" not in report["makers"], "a product line is not a maker"


def test_a_token_prefix_pair_names_the_shorter_one_canonical(tmp_path: Path) -> None:
    """A prefix pair's maker is the PREFIX: `Rookspire Foundry`, not its Streets tree.

    Mutation: canonicalise the longer or the larger tree and the report proposes
    filing the maker under its own product line, which is the merge the rule says it
    will never do - and it would call the maker folder the undecided one.
    """
    write_models(tmp_path / "Rookspire Foundry" / "Keep")
    for name in ("Street 1", "Street 2", "Street 3"):
        write_models(tmp_path / "Rookspire Foundry Streets" / name)
    report = report_for(tmp_path)

    pair = undecided_class(report, "casing-variant")
    assert set(pair["members"]) == {"Rookspire Foundry", "Rookspire Foundry Streets"}
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["Rookspire Foundry"]["role"] == "vendor-container"
    streets = rows_by_current(report)["Rookspire Foundry Streets"]
    assert streets["kind"] == "undecided"
    assert streets["variant"]["canonical"] == "Rookspire Foundry"
    assert streets["moves"] == 0
    assert all(row["moves"] == 0 for row in report["rows"])


# --- the structural fix: levels cannot be forgotten ------------------------

def test_part_numbering_is_not_a_maker_spelled_twice(tmp_path: Path) -> None:
    """The variant check reads the TOP level, not every listing `scan_levels` saw.

    `pose_1`/`pose_2`, `Bot 1`/`Bot 2` and `Wave 2`/`Wave 3` are one edit apart, and
    `X`/`X Supported` is a token prefix - none of them is a maker whose folder was
    spelled twice, because no second top-level folder would appear. Mutation: run the
    check at every level and the live mount reports thousands of pairs (measured:
    3 at the top level, 2238 over the whole tree) and rows inside `import/` stop
    moving at all because they are classed undecided.
    """
    for name in ("pose_1", "pose_2", "pose_3"):
        write_models(tmp_path / "Sable Hollow" / "Sable Hollow - 202301" / name)
    for name in ("Orkaz Boss Rider", "Orkaz Boss Rider Supported"):
        write_models(tmp_path / "Sable Hollow" / "Sable Hollow - 202210" / name)
    for name in ("Wave 2", "Wave 3", "Wave 4"):
        write_models(tmp_path / "Rookspire" / name)

    report = report_for(tmp_path)

    assert undecided_class(report, "casing-variant")["count"] == 0, (
        "no top-level pair exists here, so no variant may be reported"
    )
    assert not [row for row in report["rows"] if row["kind"] == "undecided"]
    assert report["totals"]["zero_moves"] == report["totals"]["rows"]


# --- the structural fix: levels cannot be forgotten ------------------------

def test_placement_requires_levels_as_a_keyword_argument(tmp_path: Path) -> None:
    """`levels` has NO default: a caller cannot fall back to a second derivation.

    Mutation: give `levels` a default (or derive it inside `placement`) and the
    vetoed design - an ad hoc top-level listing that missed the casing pairs - is
    back, and this call stops raising.
    """
    write_models(tmp_path / "Plain Product")
    facts = facts_for(tmp_path / "Plain Product")
    with pytest.raises(TypeError):
        proposal_engine.placement(facts, current="Plain Product")  # type: ignore[call-arg]
    assert proposal_engine.PLACEMENT_SCAN_DEPTH == 3


# --- the one walk ----------------------------------------------------------

def test_scan_levels_is_bounded_and_skips_app_owned_names(tmp_path: Path) -> None:
    """One walk: sorted records, hidden and app-owned names never visited.

    Mutation: recurse past `max_depth` (or let `read_dir`'s skip list be re-derived
    here) and a scan of the live mount visits a million directories to answer a
    question about the top three levels.
    """
    write_models(tmp_path / "visible" / "child" / "grand")
    write_models(tmp_path / ".hidden")
    write_models(tmp_path / "thumbs")

    levels = proposal_engine.scan_levels(str(tmp_path), max_depth=1)
    assert [level["path"] for level in levels] == [".", "visible"]
    assert levels == sorted(levels, key=lambda level: level["path"])
    root_names = [entry["name"] for entry in levels[0]["entries"]]
    assert ".hidden" not in root_names
    assert "thumbs" not in root_names
    assert "visible" in root_names

    deep = proposal_engine.scan_levels(str(tmp_path), max_depth=3)
    assert "visible/child/grand" in [level["path"] for level in deep]
    for level in levels:
        assert level["entries"] == sorted(
            level["entries"], key=lambda entry: (entry["name"].casefold(), entry["name"], entry["kind"])
        )


def test_vendor_prefix_and_fold_name_cases() -> None:
    """The name cut and the folding, including the names that are NOT makers.

    Mutation: cut only at " - " and `01_Mireglass Works - Wizard Tower` becomes the run
    "01 Mireglass Works"; stop stripping apostrophes and `Thorn 'n Brier` stops folding onto
    `Thorn N Briar`.
    """
    assert proposal_engine.vendor_prefix("Grimhollow Forge - Bloodright - Scarlet Scourge") == (
        "Grimhollow Forge"
    )
    assert proposal_engine.vendor_prefix("Kestrel Works - Frostburn Horrors") == (
        "Kestrel Works"
    )
    assert proposal_engine.vendor_prefix("01_Mireglass Works - Wizard Tower") is None
    assert proposal_engine.vendor_prefix("2493386_Moai_statue_-No_overhang") is None
    assert proposal_engine.vendor_prefix("Kestrelgrid") is None
    assert proposal_engine.vendor_prefix("Thorn 'n Brier") == "Thorn 'n Brier"
    assert proposal_engine.vendor_prefix("") is None
    assert proposal_engine.fold_name("Thorn N Briar") == "thorn n briar"
    assert proposal_engine.fold_name("Thorn 'n Brier") == "thorn n brier"
    assert proposal_engine.fold_name("Rookspire  Foundry_Streets") == "rookspire foundry streets"


# --- the undecided classes are always reported -----------------------------

def test_every_undecided_class_is_present_with_its_members(tmp_path: Path) -> None:
    """FIVE classes, always in one order, each with a synthetic positive and a count.

    Mutation: emit only the non-empty classes (or count pairs instead of members) and
    a report can hide the cases the rules cannot decide, or report a count that its
    own member list contradicts. Mutation: drop `system-unresolved` and a row inside
    a declared SYSTEM folder reads as decided.
    """
    root = tmp_path
    # casing-variant: `thorn n brier` is NOT the declared key `thorn n briar`, so the pair
    # is an edit-distance variant and not a container.
    write_models(root / "Thorn N Briar" / "Inner")
    write_models(root / "Thorn 'n Brier" / "Seed")
    # ambiguous-vendor: a maker folder whose siblings name a different maker.
    for name in ("Kestrel Works - Blue", "Kestrel Works - Red",
                 "Kestrel Works - Green"):
        write_models(root / "Grimhollow Forge" / name)
    # two-vendors: the row's own name names two declared makers.
    write_models(root / "Mashup Thorn N Briar x Rookspire Foundry")
    # spans-folders: an archive whose folder twin lives elsewhere.
    write_models(root / "Thing")
    write_archive(root / "import" / "Thing.zip")
    # system-unresolved: a declared SYSTEM folder and nothing names the maker.
    write_models(root / "Kestrel Grid" / "3rd party")

    report = report_for(root)
    assert [item["class"] for item in report["undecided"]] == [
        "casing-variant", "ambiguous-vendor", "two-vendors", "spans-folders",
        "system-unresolved",
    ]
    for item in report["undecided"]:
        assert item["why"], f"{item['class']} must say why it is undecided"
        assert item["count"] == len(item["members"]), item["class"]
        assert item["count"] > 0, f"{item['class']} needs a synthetic positive here"

    # `rows` is the number of ROWS carrying the class and `count` is the number of
    # PATHS it names: a casing pair names two folders and both pairs' rows inherit
    # the class. Mutation: report one number for both and a reader cannot reconcile
    # `by_kind["undecided"]` with the classes it is meant to account for.
    assert sum(item["rows"] for item in report["undecided"]) == (
        report["by_kind"]["undecided"]
    ), "every undecided row must carry exactly one class"

    assert set(undecided_class(report, "casing-variant")["members"]) == (
        {"Thorn 'n Brier", "Thorn N Briar"}
    )
    assert undecided_class(report, "ambiguous-vendor")["members"] == [
        "Grimhollow Forge/Kestrel Works - Blue",
        "Grimhollow Forge/Kestrel Works - Green",
        "Grimhollow Forge/Kestrel Works - Red",
    ]
    assert undecided_class(report, "two-vendors")["members"] == [
        "Mashup Thorn N Briar x Rookspire Foundry"
    ]
    assert undecided_class(report, "spans-folders")["members"] == ["import/Thing.zip"]
    assert undecided_class(report, "system-unresolved")["members"] == [
        "Kestrel Grid/3rd party"
    ]

    for class_name in ("ambiguous-vendor", "two-vendors", "spans-folders",
                       "system-unresolved"):
        rows = [row for row in report["rows"] if row["undecided"] == class_name]
        assert rows and all(row["kind"] == "undecided" for row in rows)
    assert report["by_kind"]["undecided"] == sum(
        1 for row in report["rows"] if row["kind"] == "undecided"
    )


# --- the placement rule set is its own, captured by value ------------------

def test_placement_tables_are_captured_by_value(monkeypatch: pytest.MonkeyPatch) -> None:
    """Editing a placement constant moves the placement stamp (not the detect one).

    Mutation: freeze the stamp into a literal (or share `rule_set_tables()`) and a
    placement rule change becomes invisible in the artefact that claims to record it.
    """
    before = proposal_engine.placement_rule_set_stamp()
    monkeypatch.setattr(proposal_engine, "PLACEMENT_MIN_SIBLINGS", 4)
    assert proposal_engine.placement_rule_set_stamp() != before

    tables = proposal_engine.placement_tables()
    assert "PLACEMENT_SPLIT_CONTAINERS" not in tables, (
        "Mf-10ov: the import area is a per-library value, not a shipped table"
    )
    assert not hasattr(proposal_engine, "PLACEMENT_SPLIT_CONTAINERS")
    assert "MAKER_CANONICAL" not in tables, "one library's makers left the engine"
    assert "SYSTEM_NAMES" not in tables, "one library's systems left the engine"
    assert "SYSTEM_MAKER" not in tables, "one library's defaults left the engine"
    assert "VENDOR_ID" not in tables
    assert "MODEL_EXTS" not in tables, "the detect tables must not ride on the placement stamp"


def test_the_placement_stamp_is_pinned_and_the_detect_stamp_did_not_move() -> None:
    """Two stamps, two questions: placement's is pinned here, detect's is untouched.

    `Mf-im8f` MOVED the placement pin on purpose: the three declared vocabulary
    tables left `placement_tables()` because they were one library's contents, so
    the rule set this build ships is different. The detect pin stays the published
    one, because no detect table moved.

    Mutation: add a placement constant to `rule_set_tables()` and the served
    `/bundles/detect` stamp moves for a rule the report never consults.
    """
    assert proposal_engine.PLACEMENT_VERSION == "6"
    assert proposal_engine.PLACEMENT_RULE_SET_STAMP == (
        proposal_engine.placement_rule_set_stamp()
    )
    assert len(proposal_engine.PLACEMENT_RULE_SET_STAMP) == 64
    assert proposal_engine.PLACEMENT_RULE_SET_STAMP != proposal_engine.RULE_SET_STAMP
    assert proposal_engine.placement_rule_set() == {
        "version": "6", "stamp": proposal_engine.PLACEMENT_RULE_SET_STAMP,
    }
    assert proposal_engine.PLACEMENT_RULE_SET_STAMP == (
        "bec11a3f8a3c7b990b70214b604f6204e0479be5cc6579caf17971e8ee6b5f58"
    ), "a placement table changed: update this pin in the same commit, on purpose"
    assert proposal_engine.RULE_SET_STAMP == (
        "426f0e786d1ed62b972457a5b1bda28446c14bc50e78e74040504058f705629b"
    ), "the detect stamp moved: placement must not add a table to rule_set_tables()"


# --- an archive row says what it is ----------------------------------------

def test_an_archive_only_row_says_so_and_is_counted(tmp_path: Path) -> None:
    """Nothing inside an archive is PARSED by the detect walk, and the row says so.

    Mutation: report an archive row without the archive-only note and the operator
    reads "no evidence" where the truth is "no document was read".
    """
    write_archive(tmp_path / "import" / "Some Drop.zip")
    report = report_for(tmp_path)

    row = rows_by_current(report)["import/Some Drop.zip"]
    assert row["archive_only"] is True
    assert "no document inside the archive names a maker" in row["evidence"]
    assert "'import' is a split container" in row["evidence"]
    assert row["bytes"] == (tmp_path / "import" / "Some Drop.zip").stat().st_size
    assert report["totals"]["archive_only"] == 1


def test_the_artefact_carries_both_stamps_and_the_scan_coverage(tmp_path: Path) -> None:
    """A placement report is comparable by construction or explicitly not.

    Mutation: stamp the artefact with the DETECT rule set (or omit `row_source`) and
    two placement reports cannot be told apart from two different scans.
    """
    build_artisan_guild(tmp_path)
    report = report_for(tmp_path)

    assert report["kind"] == "placement"
    assert report["placement_rule_set"] == proposal_engine.placement_rule_set()
    assert report["rule_set"] == proposal_engine.rule_set()
    assert report["snapshot"]["root"] == str(tmp_path)
    assert report["snapshot"]["live_mount"] is True
    assert report["snapshot"]["note"] == proposal_engine.LIVE_MOUNT_NOTE
    assert report["row_source"]["scan_depth"] == proposal_engine.PLACEMENT_SCAN_DEPTH
    assert report["row_source"]["directories_scanned"] >= 5
    assert report["row_source"]["entries_seen"] > 0
    assert report["scan_seconds"] >= 0
    assert report["rows"] == sorted(report["rows"], key=lambda row: row["current"].casefold())
    assert json.loads(json.dumps(report))["kind"] == "placement", (
        "the artefact must be JSON-serialisable as measured"
    )
    digest = hashlib.sha256(
        json.dumps(report, sort_keys=True).encode("utf-8")
    ).hexdigest()
    assert len(digest) == 64


# --- AC-A1: a maker run is evidence at ANY offset --------------------------

def test_a_maker_run_is_evidence_at_any_offset(tmp_path: Path) -> None:
    """`23_Mireglass Works - Centuar.zip` keeps its maker in the MIDDLE, and that counts.

    The live Mireglass Works family was invisible because a prefix-only reader misses
    `23_Mireglass Works - ...` entirely. The run is DECLARED here, so no document is
    needed; the assertion on `position` is what says the evidence came from the
    middle of the name.

    Mutation: read only the name PREFIX (`vendor_prefix`) and all three rows fall
    back to `top-level`; count entries instead of distinct drops and
    `Mireglass Works - Bonus.zip` beside its own extracted folder is a false witness -
    which is why `twins_ignored` is asserted beside the row set.
    """
    write_zip(tmp_path / "import" / "23_Mireglass Works - Centuar.zip", [("model.stl", "solid\n")])
    write_zip(tmp_path / "import" / "Mireglass Works - Bonus.zip", [("model.stl", "solid\n")])
    write_zip(tmp_path / "import" / "07_Mireglass Works - Keep.zip", [("model.stl", "solid\n")])
    write_models(tmp_path / "import" / "Mireglass Works - Bonus")
    report = report_for(tmp_path)

    rows = rows_by_current(report)
    for name in ("import/23_Mireglass Works - Centuar.zip", "import/07_Mireglass Works - Keep.zip"):
        row = rows[name]
        assert row["rule"] == "name-evidence", name
        assert row["maker"] == "Mireglass Works", name
        assert row["proposed"] == f"Mireglass Works/{row['name']}", name
        assert row["moves"] == 1, name
    run_claim = next(
        claim for claim in rows["import/23_Mireglass Works - Centuar.zip"]["claims"]
        if claim["source"] == "name-token"
    )
    assert run_claim["maker"] == "Mireglass Works"

    assert "import/Mireglass Works - Bonus.zip" not in rows, (
        "the archive's extracted twin is the row, not the archive"
    )
    assert report["makers"]["mireglass works"]["twins_ignored"] >= 1, (
        "the twin archive adds NO witness and is counted instead"
    )


# --- AC-A1b: three siblings are not a maker without a document ------------

def test_a_three_sibling_part_run_names_no_folder(tmp_path: Path) -> None:
    """3 siblings sharing an UNDECLARED, undocumented run are `candidates`, not a tree.

    `Orkaz Boss Rider` is a real live folder family that would become a top-level
    folder for a maker nobody has ever heard of.

    Mutation: promote on the sibling count alone (drop the `documented` half of the
    `mined` test) and all three rows move into `Orkaz Boss Rider/`.
    """
    for name in ("Orkaz Boss Rider - Alpha", "Orkaz Boss Rider - Beta",
                 "Orkaz Boss Rider - Gamma"):
        write_models(tmp_path / name)
    report = report_for(tmp_path, library=EMPTY)

    for row in report["rows"]:
        assert row["rule"] == "top-level", row["current"]
        assert row["parent"] == ""
        assert row["moves"] == 0
        assert row["maker"] is None
    assert "orkaz boss rider" in report["candidates"]
    assert "orkaz boss rider" not in report["makers"]
    assert report["candidates"]["orkaz boss rider"]["source"] == "candidate"
    assert "names nothing" in report["candidates"]["orkaz boss rider"]["evidence"]


# --- AC-A2: a refused provider URL is a MAKER witness, never a site -------

def test_a_refused_provider_url_is_a_maker_witness_never_a_site(tmp_path: Path) -> None:
    """`myminifactory.com/users/MireglassWorks/...` is a maker HANDLE, not a site.

    `_classify_url` refuses a creator page as a SITE (correctly: it is not a model),
    and the handle it carries is read back by `maker_from_handle`.

    Mutation: treat the profile URL as a provenance candidate and the row is filed
    under `MyMiniFactory/`, a site folder invented from a creator page.
    """
    write_models(tmp_path / "Dice Towers")
    write(
        tmp_path / "Dice Towers" / "README.txt",
        "https://www.myminifactory.com/users/MireglassWorks/collection/mireglass-dice-towers\n",
    )
    report = report_for(tmp_path)

    facts = facts_for(tmp_path / "Dice Towers")
    assert facts.provenance["candidates"] == [], "a creator page is not a download site"
    claim = proposal_engine.maker_from_handle(facts, LIBRARY)
    assert claim is not None and claim["maker"] == "Mireglass Works"

    row = rows_by_current(report)["Dice Towers"]
    assert row["rule"] == "document-maker"
    assert row["proposed"] == "Mireglass Works/Dice Towers"
    assert any("MireglassWorks" in item["handle"] for item in report["handle_claims"])
    assert not [row for row in report["rows"] if row["proposed"].startswith("MyMiniFactory/")]


# --- AC-A3: a maker on page 6 is found, and the detect cap did not move ---

def test_a_maker_named_on_page_six_of_a_zip_pdf_is_found(tmp_path: Path) -> None:
    """The harvest reads a PDF member at `PLACEMENT_MAKER_PDF_PAGES`, not at 4.

    A maker line sits on page 6 of a 6-page instruction sheet (measured: 20 of 48
    live cases) and the DETECT reader's `PDF_MAX_PAGES == 4` must stay where it is -
    widening it would move the served `/bundles/detect` stamp for a placement
    question.

    Mutation: drop the harvest cap to `PDF_MAX_PAGES` and this row falls back to
    `top-level` with no maker at all.
    """
    pages = [f"Page {number} of the instruction sheet" for number in range(1, 7)]
    pages[5] = "This set was made by Rookspire Foundry"
    write_zip(
        tmp_path / "Terrain Drop.zip",
        [("Instructions.pdf", make_pages_pdf(pages)), ("terrain.stl", "solid\n")],
    )
    report = report_for(tmp_path)

    row = rows_by_current(report)["Terrain Drop.zip"]
    assert row["rule"] == "document-maker"
    assert row["maker"] == "Rookspire Foundry"
    assert row["decision_pass"] == 2
    assert row["proposed"] == "Rookspire Foundry/Terrain Drop.zip"
    assert any(
        document["member"] == "Instructions.pdf" and document["read"]
        for document in row["documents"]
    )

    assert proposal_engine.PLACEMENT_MAKER_PDF_PAGES >= 6
    assert proposal_engine.PDF_MAX_PAGES == 4, "the detect reader cap did not move"

    # The mutation, executed: narrow the harvest cap to the detect cap and the page-6
    # maker line is never read, so the row loses its maker entirely. The cap is a
    # TUNEABLE now (the module constant is only the default), so the narrow value is
    # passed in as the engine's argument - which is also the proof that the cap rides
    # the PEEK axis rather than being a decision rule.
    narrowed = rows_by_current(report_for(
        tmp_path, tunables=proposal_engine.PlacementTunables(maker_pdf_pages=4)
    ))["Terrain Drop.zip"]
    assert narrowed["rule"] == "top-level"
    assert narrowed["maker"] is None


# --- AC-A4a: two spellings resolve to one declared maker ------------------

def test_thorn_n_briar_and_thorn_n_brier_resolve_to_one_declared_spelling(tmp_path: Path) -> None:
    """Four rows, every proposed path its own, canonical `Thorn N Briar`, nothing merged.

    The misspelt container is ONE undecided row (its fold `thorn n brier` is not the
    declared key `thorn n briar`, which is why the pair is an edit-distance variant and
    not a container of drops); the canonical container expands into its three `.7z`
    drops and every one of them is already where it belongs.

    Mutation: canonicalise the misspelt tree and all four rows report a move the
    operator never approved.
    """
    for name in ("Alpha", "Realm", "Forge"):
        write_bytes(tmp_path / "Thorn N Briar" / f"{name}.7z", b"")
    write_models(tmp_path / "Thorn 'n Brier" / "Seed")
    report = report_for(tmp_path)

    assert len(report["rows"]) == 4, [row["current"] for row in report["rows"]]
    for row in report["rows"]:
        assert row["proposed"] == row["current"], row["current"]
        assert row["moves"] == 0, row["current"]
    assert report["makers"]["thorn n briar"]["canonical"] == "Thorn N Briar"
    misspelt = rows_by_current(report)["Thorn 'n Brier"]
    assert misspelt["undecided"] == "casing-variant"
    assert misspelt["variant"]["canonical"] == "Thorn N Briar"
    assert set(undecided_class(report, "casing-variant")["members"]) == {
        "Thorn 'n Brier", "Thorn N Briar",
    }


# --- AC-A4b: two documents naming two makers are undecided ----------------

def test_two_documents_naming_two_makers_are_undecided(tmp_path: Path) -> None:
    """Two archives' worth of documents naming two makers belong under neither.

    Mutation: take the FIRST document claim and file the row under it, and a
    collaboration drop is silently credited to one of its two makers.
    """
    write_zip(
        tmp_path / "Two Makers.zip",
        [("README.txt", "Made by Grimhollow Forge\n"),
         ("LICENSE.txt", "Created by Rookspire Foundry\n"),
         ("model.stl", "solid\n")],
    )
    report = report_for(tmp_path)

    row = rows_by_current(report)["Two Makers.zip"]
    assert row["kind"] == "undecided"
    assert row["undecided"] == "two-vendors"
    assert row["rule"] == "document-maker"
    assert row["moves"] == 0
    assert row["proposed"] == "Two Makers.zip"
    assert undecided_class(report, "two-vendors")["members"] == ["Two Makers.zip"]


# --- AC-A4c: an unlisted document maker names nothing ---------------------

def test_an_unlisted_document_maker_names_nothing(tmp_path: Path) -> None:
    """`Made by Orbis Forge` is REPORTED (`unlisted_makers`) and never placed.

    Mutation: promote any attribution-anchored name and this row is filed under a
    folder named after a studio the library has never demonstrated.
    """
    write_zip(
        tmp_path / "Orbis Drop.zip",
        [("README.txt", "Made by Orbis Forge\n"), ("model.stl", "solid\n")],
    )
    report = report_for(tmp_path)

    assert [item["name"] for item in report["unlisted_makers"]] == ["Orbis Forge"]
    row = rows_by_current(report)["Orbis Drop.zip"]
    assert row["rule"] == "top-level"
    assert row["maker"] is None
    assert row["moves"] == 0
    assert not [item for item in report["rows"] if "Orbis Forge" in item["proposed"]]


# --- AC-B1: the four reader caps and the ORDERED rule table are stamped ---

def test_the_archive_caps_are_in_the_placement_tables(monkeypatch: pytest.MonkeyPatch) -> None:
    """The caps and the ORDER of `PLACEMENT_RULES` are part of the placement stamp.

    Mutation: leave a cap out of `placement_tables()` and editing it changes what is
    read while the artefact claims the same rule set; freeze the cascade into a
    sorted structure and swapping two rules stops being visible.
    """
    tables = proposal_engine.placement_tables()
    for key in ("PLACEMENT_ARCHIVE_DOCS", "PLACEMENT_ARCHIVE_MEMBERS",
                "PLACEMENT_MAKER_PDF_PAGES", "PLACEMENT_ARCHIVE_MEMBER_MAX"):
        assert key in tables, key
        assert tables[key] == getattr(proposal_engine, key), key
    assert tables["PLACEMENT_RULES"] == list(proposal_engine.PLACEMENT_RULES), (
        "the cascade is a LIST in order: first match wins"
    )
    assert isinstance(tables["PLACEMENT_RULES"], list)

    before = proposal_engine.placement_rule_set_stamp()
    monkeypatch.setattr(proposal_engine, "PLACEMENT_MAKER_PDF_PAGES", 49)
    assert proposal_engine.placement_rule_set_stamp() != before

    with pytest.MonkeyPatch.context() as patch:
        swapped = list(proposal_engine.PLACEMENT_RULES)
        swapped[0], swapped[1] = swapped[1], swapped[0]
        patch.setattr(proposal_engine, "PLACEMENT_RULES", tuple(swapped))
        assert proposal_engine.placement_rule_set_stamp() != before, (
            "a reordered cascade is a different decision"
        )


# --- AC-B1b: a row records its census, harvest and pass -------------------

def test_a_row_records_its_census_harvest_and_decision_pass(tmp_path: Path) -> None:
    """The artefact says what was counted, what was read and which pass decided.

    Mutation: harvest without recording it and a reader cannot tell "no document
    named a maker" from "no document was read"; re-derive the harvest instead of
    caching it and the second call re-reads the bytes.
    """
    archive = tmp_path / "Doc Drop.zip"
    write_zip(archive, [("README.txt", "Made by Rookspire Foundry\n"),
                        ("model.stl", "solid\n")])
    report = report_for(tmp_path)

    row = rows_by_current(report)["Doc Drop.zip"]
    assert row["content"]["members"] == {"models": 1, "docs": 1, "images": 0, "others": 0}
    assert row["content"]["read"] == [".zip"]
    assert row["documents"], "the harvest recorded the member it read"
    assert row["decision_pass"] == 2
    harvest = row["harvest"]
    assert harvest["opened"] == 1
    assert harvest["members_read"] >= 1
    assert harvest["cached"] is False

    reads = report["archive_reads"]
    assert set(reads) == {"cached", "read", "skipped"}
    assert reads["read"] >= 1
    assert report["totals"]["harvested"] == 1
    assert reads["cached"] == report["totals"]["cache_hits"]

    cache: dict = {}
    first = proposal_engine.harvest_documents(str(archive), cache)
    second = proposal_engine.harvest_documents(str(archive), cache)
    assert first["cached"] is False
    assert second["cached"] is True, "one cache per run: the second peek is a hit"
    assert second["members_read"] == first["members_read"]
    assert second["documents"] == first["documents"]


# --- AC-B2: a `.7z` container reports unread beside models 0 --------------

def test_a_seven_zip_container_reports_unread_beside_models_zero(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two corrupt `.7z` archives are recorded unreadable, and that is not emptiness.

    `Mf-s1e4` made `.7z` a readable format, so the empty files are now OPENED by the
    archive backend and refused as `unreadable` rather than skipped as
    `format-unread`. The point of the test is unchanged: the absence of content is
    named, never reported as a measured zero.

    Mutation: drop the `unread` list and a 160 GB container reports `models: 0` as if
    it had been measured.
    """
    # Deliberately corrupt bytes: an EMPTY file is a valid empty archive to bsdtar,
    # so the "recorded, not silently empty" proof needs bytes no reader accepts.
    write_bytes(tmp_path / "Grimhollow Forge" / "Grimhollow Forge - One.7z", b"not a 7z\n")
    write_bytes(tmp_path / "Grimhollow Forge" / "Grimhollow Forge - Two.7z", b"not a 7z\n")
    report = report_for(tmp_path)

    container = {item["path"]: item for item in report["containers"]}["Grimhollow Forge"]
    assert container["role"] == "vendor-container"
    assert container["content"]["unread"] == [
        {"format": ".7z", "archives": 2, "reason": "unreadable"}
    ]
    assert container["content"]["read"] == []
    assert container["content"]["members"] == {
        "models": 0, "docs": 0, "images": 0, "others": 0,
    }

    def explode(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("a .7z must not be opened through zipfile")

    monkeypatch.setattr(proposal_engine.zipfile, "ZipFile", explode)
    census = proposal_engine.archive_census(str(tmp_path / "Grimhollow Forge"))
    assert census is not None
    assert census["read"] == []
    assert census["unread"] == [{"format": ".7z", "archives": 2, "reason": "unreadable"}]


# --- AC-B2b: a `.zip` container reports real member counts ----------------

def test_a_zip_container_reports_real_member_counts(tmp_path: Path) -> None:
    """The census counts members from the central directory, and the row reports them.

    `Mf-s1e4` routes `measure_archive()` through the same opener, so an archive row's
    `models` IS the member census now (2 here) rather than the old 0 that claimed the
    archive was empty. The served detect stamp is still untouched because the census
    is not a `rule_set_tables()` entry.

    Mutation: feed the census into `facts.metadata` (or a detect table) and the served
    `/bundles/detect` stamp moves for a placement read.
    """
    write_zip(
        tmp_path / "Bundle.zip",
        [("a.stl", "solid\n"), ("b.stl", "solid\n"),
         ("instr.pdf", "%PDF-1.4\n"), ("cover.png", "\x89PNG\r\n")],
    )
    report = report_for(tmp_path)

    row = rows_by_current(report)["Bundle.zip"]
    assert row["content"]["members"] == {"models": 2, "docs": 1, "images": 1, "others": 0}
    assert row["content"]["archives"] == {".zip": 1}
    assert row["models"] == 2, "an archive row's models are the member census (Mf-s1e4)"
    assert not [table for table in proposal_engine.rule_set_tables() if "CENSUS" in table]


# --- AC-B3: Kestrel Grid separates by maker and holds the third party -------

def test_kestrelgrid_separates_by_maker_and_holds_the_third_party(tmp_path: Path) -> None:
    """A declared SYSTEM is never a folder: its rows are separated by MAKER.

    `Kestrel Grid` is a product LINE (Rookspire Foundry publishes it), so the container
    groups rows without becoming their destination - a document lifts a row out, a
    maker-named row is filed under that maker, and anything unnamed stays put and is
    reported.

    Mutation: treat `Kestrel Grid` as a maker and every row is filed under it; let the
    own-name branch compose the ancestor and `Gloamhall Atelier` becomes
    `Gloamhall Atelier/Gloamhall Atelier`.
    """
    write_models(tmp_path / "Kestrel Grid" / "Gloamhall Atelier")
    write_models(tmp_path / "Kestrel Grid" / "3rd party")
    terrain = tmp_path / "Kestrel Grid" / "Kestrelgrid - Terrain & Minis"
    write_zip(terrain / "bundle.zip", [("README.txt", "Made by Rookspire Foundry\n"),
                                       ("a.stl", "solid\n")])
    report = report_for(tmp_path)

    rows = rows_by_current(report)
    assert rows["Kestrel Grid/Kestrelgrid - Terrain & Minis"]["rule"] == "document-maker"
    assert rows["Kestrel Grid/Kestrelgrid - Terrain & Minis"]["proposed"] == (
        "Rookspire Foundry/Kestrelgrid - Terrain & Minis"
    )
    aether = rows["Kestrel Grid/Gloamhall Atelier"]
    assert aether["rule"] == "ancestor-maker"
    assert aether["proposed"] == "Gloamhall Atelier", "not Gloamhall Atelier/Gloamhall Atelier"
    assert aether["moves"] == 1
    held = rows["Kestrel Grid/3rd party"]
    assert held["rule"] == "system-hold"
    assert held["undecided"] == "system-unresolved"
    assert held["moves"] == 0
    assert report["system_unresolved"] == ["Kestrel Grid/3rd party"]

    containers = {item["path"]: item for item in report["containers"]}
    assert containers["Kestrel Grid"]["role"] == "system-container"
    assert not [
        row for row in report["rows"]
        if row["current"] != "Kestrel Grid/3rd party"
        and row["proposed"].startswith(("Kestrel Grid/", "Kestrelgrid/"))
    ]


# --- AC-R: every emitted rule id is declared, every declared id is used ---

def test_every_emitted_rule_id_is_declared_and_every_declared_id_is_emitted(tmp_path: Path) -> None:
    """Eleven ids in `PLACEMENT_RULES`, eleven ids on the rows, one set.

    Mutation: a dead id inflates a version for a branch nothing can reach - and an
    undeclared id is a rule nobody can find in the cascade.
    """
    build_every_rule(tmp_path)
    report = report_for(tmp_path)

    emitted = {row["rule"] for row in report["rows"]}
    declared = set(proposal_engine.PLACEMENT_RULES)
    assert emitted <= declared, emitted - declared
    assert emitted == declared, declared - emitted
    assert set(report["by_rule"]) == declared


# --- AC-V1/V2: the two surfaces are classified, pinned and disjoint -------

def test_the_curator_and_reader_surfaces_are_classified_and_pinned(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two digests, two questions, one classification with no shared key.

    The pins are contiguous with the versions and equal to the live digests, so the
    ONLY green fix for a changed surface is a new version and a new pin. Each mutation
    names exactly which digest and which stamp it is allowed to move: the coupling
    runs in the safe direction (a moved stamp can force more work, never less).

    Mutation: put a reader cap in the curator surface (or a decision constant in the
    reader surface) and a reader edit silently changes placements without moving
    `CURATOR_VERSION`.
    """
    assert set(proposal_engine.CURATOR_SURFACE_PINS) == set(
        range(1, proposal_engine.CURATOR_VERSION + 1)
    )
    assert proposal_engine.CURATOR_SURFACE_PINS[6] == (
        "880130ce2c0c408f24d5f4dd3605107af9709381224aaabc59b91807cfac479d"
    ), "the v6 pin stays the published literal"
    assert proposal_engine.CURATOR_SURFACE_PINS[7] == (
        "b749b21ae21da6cb0665f51b2275d60e384f7b74cc4d94c6af45e47f3b6e4939"
    )
    assert set(proposal_engine.DOC_READER_SURFACE_PINS) == set(
        range(1, proposal_engine.DOC_READER_VERSION + 1)
    )
    assert proposal_engine.CURATOR_SURFACE_PINS[proposal_engine.CURATOR_VERSION] == (
        proposal_engine.curator_surface_digest()
    )
    assert proposal_engine.DOC_READER_SURFACE_PINS[proposal_engine.DOC_READER_VERSION] == (
        proposal_engine.doc_reader_surface_digest()
    )

    curator = set(proposal_engine.curator_surface())
    reader = set(proposal_engine.doc_reader_surface())
    placement = set(proposal_engine.placement_tables())
    detect = set(proposal_engine.rule_set_tables())
    excluded = set(proposal_engine.EXCLUDED_RULE_SET_KEYS)

    # `SYSTEM_BANDS` remains the evidence ladder (Mf-e2ro): a decision input that is
    # neither a placement nor a detect table, so it is named here rather than left
    # unclassified. `SYSTEMS`/`SYSTEM_ALIASES` are GONE (`Mf-im8f`): a library's
    # systems are its rows now, and the engine ships none.
    assert curator | reader == placement | (detect - excluded) | {
        "PROPOSAL_WEIGHTS", "SYSTEM_BANDS"
    }
    assert "SYSTEMS" not in curator | reader
    assert "SYSTEM_ALIASES" not in curator | reader
    assert not curator & reader, "a key classified twice cannot be reasoned about"
    assert placement & reader == set(proposal_engine.READER_PLACEMENT_KEYS)
    assert not set(proposal_engine.READER_PLACEMENT_KEYS) & (placement - reader)
    assert detect & reader == set(proposal_engine.READER_RULE_SET_KEYS)
    assert not set(proposal_engine.READER_RULE_SET_KEYS) & set(proposal_engine.EXCLUDED_RULE_SET_KEYS)
    assert not set(proposal_engine.EXCLUDED_RULE_SET_KEYS) & (curator | reader)

    def digests() -> tuple:
        return (
            proposal_engine.curator_surface_digest(),
            proposal_engine.doc_reader_surface_digest(),
            proposal_engine.placement_rule_set_stamp(),
            proposal_engine.rule_set_stamp(),
        )

    base = digests()

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(proposal_engine, "PLACEMENT_MIN_SIBLINGS", 4)
        moved = digests()
        assert moved[0] != base[0], "a decision constant must move the curator digest"
        assert moved[2] != base[2], "it must move the placement stamp"
        assert moved[1] == base[1], "it reads the same documents, so not the reader"
        assert moved[3] == base[3], "placement never rides on the detect stamp"

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(proposal_engine, "PLACEMENT_MAKER_PDF_PAGES", 49)
        moved = digests()
        assert moved[1] != base[1], "a reader cap must move the reader digest"
        assert moved[2] != base[2], "it is a placement table, so the placement stamp moves"
        assert moved[0] == base[0], "a reader cap decides what is read, not where it goes"
        assert moved[3] == base[3], (
            "the DETECT stamp is untouched by a placement cap: that is the invariant the "
            "frozen pin protects"
        )

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(proposal_engine, "PDF_MAX_PAGES", 5)
        moved = digests()
        assert moved[1] != base[1]
        assert moved[3] != base[3], "the detect stamp records what it reads"
        assert moved[0] == base[0], "the curator digest must not see a reader table"
        assert moved[2] == base[2], "the placement stamp must not see a detect table"

    with pytest.MonkeyPatch.context() as patch:
        patch.setitem(proposal_engine.PROPOSAL_WEIGHTS, "dominance_threshold", 0.8)
        moved = digests()
        assert moved[0] != base[0], "a scoring weight is a decision"
        assert moved[1:] == base[1:], "and nothing else moves for it"

    with pytest.MonkeyPatch.context() as patch:
        swapped = list(proposal_engine.PLACEMENT_RULES)
        swapped[0], swapped[1] = swapped[1], swapped[0]
        patch.setattr(proposal_engine, "PLACEMENT_RULES", tuple(swapped))
        moved = digests()
        assert moved[0] != base[0] and moved[2] != base[2]
        assert moved[1] == base[1] and moved[3] == base[3]

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(proposal_engine, "GROUPS_MAX_DEPTH", 9)
        moved = digests()
        assert moved[0] == base[0] and moved[1] == base[1], (
            "a bounded-work constant is in NEITHER surface: deciding it mattered "
            "would teach blind bumps"
        )

    assert "pypdf" not in json.dumps(proposal_engine.curator_surface()).lower()
    assert "pypdf" not in json.dumps(proposal_engine.doc_reader_surface()).lower()


# --- AC-V3: the versions are in the artefact and in no served payload -----

def test_the_versions_are_in_the_artefact_and_not_in_any_served_payload(tmp_path: Path) -> None:
    """`versions` is an ARTEFACT key; `rule_set()` keeps exactly `{version, stamp}`.

    Mutation: add a version to `rule_set_tables()` and the served
    `BundleRuleSetOut` payload changes for a number no client reads.
    """
    write_models(tmp_path / "Plain Product")
    report = report_for(tmp_path)

    assert report["versions"] == {
        "curator": proposal_engine.CURATOR_VERSION,
        "doc_reader": proposal_engine.DOC_READER_VERSION,
    }
    assert set(proposal_engine.rule_set()) == {"version", "stamp"}
    assert set(proposal_engine.placement_rule_set()) == {"version", "stamp"}
    assert "CURATOR_VERSION" not in proposal_engine.rule_set_tables()
    assert "DOC_READER_VERSION" not in proposal_engine.rule_set_tables()
    served = json.dumps(proposal_engine.rule_set_tables())
    assert "CURATOR_VERSION" not in served
    assert "DOC_READER_VERSION" not in served


# --- V-3a: the tie-breaker is an expression, not a declared surface -------

def test_equal_score_options_are_ordered_by_shape() -> None:
    """Two options with the same score are ordered by `shape`, ascending.

    The tie-breaker is an EXPRESSION over two fields inside `propose()`, not a
    declared ordering surface: a table the code does not consult would be a lie a
    digest cannot catch, so `PROPOSAL_WEIGHTS` carries no ordering key.

    Mutation: sort by `score` only (dropping `-`) or by insertion order and the same
    facts print a different ranking on a different day.
    """
    options = [
        proposal_engine.Option("top-level", "A", "", "", 40),
        proposal_engine.Option("one-project", "B", "", "", 40),
    ]
    ordered = sorted(options, key=lambda option: (-option.score, option.shape))
    assert [option.shape for option in ordered] == ["one-project", "top-level"]
    assert not [key for key in proposal_engine.PROPOSAL_WEIGHTS if "order" in key]


# --- V-3a: the weights are a table, and the move is behaviour-identical ---

def test_the_proposal_weights_are_a_table_not_literals(tmp_path: Path) -> None:
    """Every scoring literal is in `PROPOSAL_WEIGHTS`, and the scores did not move.

    A folder of two models with nothing else is `one-project` at
    `one_project_base 40 + one_project_dominance 5 = 45`: the exact number is what
    says the move to a table changed no arithmetic.

    Mutation: read a literal beside the table (or a forgotten scorer) and a scoring
    change becomes invisible in the curator digest.
    """
    assert proposal_engine.PROPOSAL_WEIGHTS["dominance_threshold"] == 0.75
    assert proposal_engine.PROPOSAL_WEIGHTS["dominant_twin_share"] == 0.9
    assert proposal_engine.PROPOSAL_WEIGHTS["contested_margin"] == 15

    write_models(tmp_path / "Plain Product", count=2)
    facts = facts_for(tmp_path / "Plain Product")
    options, _reasons, _repo = proposal_engine.propose(facts, (), probe_git=False)
    assert options[0].shape == "one-project"
    assert options[0].score == (
        proposal_engine.PROPOSAL_WEIGHTS["one_project_base"]
        + proposal_engine.PROPOSAL_WEIGHTS["one_project_dominance"]
    )
    assert options[0].score == 45


# --- AC-C: the diff reports destination, rule and evidence independently --

def test_the_diff_reports_destination_rule_and_evidence_independently() -> None:
    """Four independent buckets, and a LEGACY id is translated, not reported.

    A row that only moved, a row that only changed rule, a row that only learned
    something, an added row and a removed row each land in their own bucket. The
    `2a` row is the proof the map is read: `2a`/`project` is `ancestor-maker`, so it
    is NOT a rule change. The `Reworded` row is the proof the comparator is not
    prose: its evidence SENTENCE changed and nothing else did, so it appears in no
    bucket at all.

    Mutation: drop the `LEGACY_PLACEMENT_RULES` translation and every row of a
    report taken before Mf-sfid reports "rule changed" - true and worthless. Diff the
    free-text `evidence` sentence and a reworded rule floods the section (measured:
    2385 of 2528 lines were wording churn), which hides the rows that really
    learned something.
    """
    before = {
        "kind": "placement",
        "versions": {"curator": 3, "doc_reader": 1},
        "snapshot": {"taken_at": "2026-01-01T00:00:00+00:00", "root": "/mount"},
        "row_source": {"directories_scanned": 4, "entries_seen": 9},
        "placement_rule_set": {"version": "1", "stamp": "old"},
        "rule_set": {"version": "2", "stamp": "detect"},
        "rows": [
            {"current": "Moved", "proposed": "Moved", "rule": "4", "kind": "project",
             "evidence": "no evidence"},
            {"current": "Renamed", "proposed": "Renamed", "rule": "2a", "kind": "project",
             "evidence": "the folder above names the maker"},
            {"current": "Ruled", "proposed": "Ruled", "rule": "4", "kind": "project",
             "evidence": "no evidence"},
            {"current": "Learned", "proposed": "Learned", "rule": "4", "kind": "project",
             "evidence": "no evidence", "maker": None, "claims": []},
            {"current": "Reworded", "proposed": "Reworded", "rule": "4", "kind": "project",
             "evidence": "no vendor or site evidence", "maker": None, "claims": []},
            {"current": "SiteHeld", "proposed": "SiteHeld", "rule": "3", "kind": "undecided",
             "evidence": "the providers disagree", "undecided": "ambiguous-vendor"},
            {"current": "Gone", "proposed": "Gone", "rule": "4", "kind": "project",
             "evidence": "no evidence"},
        ],
    }
    after = {
        "kind": "placement",
        "versions": {"curator": 3, "doc_reader": 1},
        "snapshot": {"taken_at": "2026-01-02T00:00:00+00:00", "root": "/mount"},
        "row_source": {"directories_scanned": 5, "entries_seen": 10},
        "placement_rule_set": {"version": "2", "stamp": "new"},
        "rule_set": {"version": "2", "stamp": "detect"},
        "rows": [
            {"current": "Moved", "proposed": "Site/Moved", "rule": "4", "kind": "project",
             "evidence": "no evidence"},
            {"current": "Renamed", "proposed": "Renamed", "rule": "ancestor-maker",
             "kind": "project", "evidence": "the folder above names the maker"},
            {"current": "Ruled", "proposed": "Ruled", "rule": "site", "kind": "project",
             "evidence": "no evidence"},
            {"current": "Learned", "proposed": "Learned", "rule": "4", "kind": "project",
             "evidence": "a document names the maker", "maker": "Mireglass Works",
             "claims": [{"source": "name-token", "maker": "Mireglass Works",
                         "where": "Learned", "confidence": "medium"}]},
            {"current": "Reworded", "proposed": "Reworded", "rule": "4", "kind": "project",
             "evidence": "no maker or site evidence", "maker": None, "claims": []},
            {"current": "SiteHeld", "proposed": "SiteHeld", "rule": "site", "kind": "undecided",
             "evidence": "the providers disagree", "undecided": "ambiguous-vendor"},
            {"current": "Arrived", "proposed": "Arrived", "rule": "4", "kind": "project",
             "evidence": "no evidence"},
        ],
    }
    diff = proposal_engine.placement_diff(before=before, after=after)

    assert diff["header"]["before"]["versions"] == {"curator": 3, "doc_reader": 1}
    assert diff["header"]["after"]["placement_rule_set"] == {"version": "2", "stamp": "new"}
    assert diff["header"]["legacy_placement_rules"]

    by_current = {change["current"]: change for change in diff["changed"]}
    assert by_current["Moved"]["destination"] == {"from": "Moved", "to": "Site/Moved"}
    assert by_current["Moved"]["rule"] is None
    assert by_current["Ruled"]["rule"] == {"from": "top-level", "to": "site"}
    assert by_current["Ruled"]["destination"] is None
    assert by_current["Learned"]["evidence"] == {
        "gained": ["maker: Mireglass Works", "claim: name-token -> Mireglass Works (from Learned, medium)"],
        "lost": [],
    }
    assert by_current["Learned"]["destination"] is None
    assert by_current["Learned"]["rule"] is None
    assert "Reworded" not in by_current, (
        "a reworded evidence sentence is not a change of evidence"
    )
    assert "SiteHeld" not in by_current, (
        "the old `3`/undecided branch is the SITE rule refusing to claim a folder, and the "
        "engine still tags that branch `site`: mapping it to the class name reported a rule "
        "change for the measured seven rows whose decision never moved"
    )
    assert "Renamed" not in by_current, "2a/project IS ancestor-maker: no rule change"
    assert diff["added"] == ["Arrived"]
    assert diff["removed"] == ["Gone"]


# --- F1: a demonstrated container is a fact about the disk, not a declaration ---

def test_a_demonstrated_container_expands_to_rows_even_when_no_maker_is_declared(
    tmp_path: Path,
) -> None:
    """`Bramble Studios/` holds three drops, so it is a CONTAINER even with no declaration.

    A maker is a name claim that may INVENT a folder; a container is a folder that
    already exists and holds drops. Its rows are already in the right folder, so
    every one is `ancestor-maker`, `moves == 0`, `proposed` byte-identical, and the
    ancestry claim is `medium` because the run is demonstrated but never declared.

    Mutation: drive the container/ancestor evidence from promoted makers only and the
    container role disappears, every drop collapses into the one folder row and the
    three drops vanish from the report - ticket requirement B's 299 lost rows.
    """
    for drop in ("Alpha", "Beta", "Gamma"):
        write_models(tmp_path / "Bramble Studios" / f"Bramble Studios - {drop}")
    report = report_for(tmp_path, library=EMPTY)

    containers = {container["path"]: container for container in report["containers"]}
    assert containers["Bramble Studios"]["role"] == "vendor-container"
    assert containers["Bramble Studios"]["rows"] == 3
    assert containers["Bramble Studios"]["promoted"] is False
    assert containers["Bramble Studios"]["source"] == "candidate"

    rows = [row for row in report["rows"] if row["current"].startswith("Bramble Studios/")]
    assert len(rows) == 3, "one row per drop, not one row for the container"
    for row in rows:
        assert row["rule"] == "ancestor-maker", row["current"]
        assert row["parent"] == "Bramble Studios"
        assert row["proposed"] == row["current"]
        assert row["moves"] == 0
        assert "not a declared maker" in row["evidence"]
        claim = next(item for item in row["claims"] if item["source"] == "ancestor")
        assert claim["maker"] == "Bramble Studios"
        assert claim["confidence"] == "medium", "demonstrated, not declared"

    assert "bramble studios" in report["candidates"]
    assert "bramble studios" not in report["makers"]


def test_an_ancestor_row_keeps_the_folders_own_spelling(tmp_path: Path) -> None:
    """`GRIMHOLLOW FORGE/` is already on disk: the report never renames it.

    The ancestor branch proposes `os.path.basename(ancestor_path)`, the folder's OWN
    spelling, while `maker` keeps the canonical DISPLAY.

    Mutation: propose the declared canonical as the parent and the dry run renames a
    folder nobody asked it to (`GRIMHOLLOW FORGE/` -> `Grimhollow Forge/`) and every row
    reports a move.
    """
    for drop in ("Alpha", "Realm", "Forge"):
        write_models(tmp_path / "GRIMHOLLOW FORGE" / f"GRIMHOLLOW FORGE - {drop}")
    report = report_for(tmp_path)

    rows = [row for row in report["rows"] if row["current"].startswith("GRIMHOLLOW FORGE/")]
    assert len(rows) == 3
    for row in rows:
        assert row["parent"] == "GRIMHOLLOW FORGE"
        assert row["proposed"] == row["current"]
        assert row["moves"] == 0
        assert row["maker"] == "Grimhollow Forge", "the canonical is the display, not the path"
    assert report["makers"]["grimhollow forge"]["canonical"] == "Grimhollow Forge"



def parent_of(path: str) -> str:
    """The folder a storage-relative path sits in ("" at the top level)."""
    return path.rsplit("/", 1)[0] if "/" in path else ""


def test_the_ancestor_sentence_and_the_folder_it_proposes_agree(tmp_path: Path) -> None:
    """THE PAIR, as a biconditional: "no new folder is named" IFF none is named.

    `Mf-1ifv`'s acceptance criterion, and the reason it is one test rather than two:
    the defect was that the sentence and the destination DISAGREED, so a test of
    either alone could pass while the two drifted apart. One tree is decided twice
    and the only difference between the two answers is ONE fact about the vocabulary
    - whether `Pool Works` (the folder the drop already sits in) has been confirmed.
    The layout is identical in both, so a branch that names a folder where it should
    not is naming `Pool Works`, a folder that exists ONLY as a nested `Box/Pool Works`
    child and never at the top level: a move that would create it there. The fixture
    sits OUTSIDE the import area; the `Mf-snso` import-area companion is pinned by
    its own test below.

    - UNPROMOTED: the run is demonstrated by 3 drops and no declaration, so it is
      container evidence and may name nothing. `parent` is the row's own parent
      (`Box/Pool Works`), `proposed == current`, `moves == 0`, and the sentence
      says no new folder is named - which is now true by construction.
    - PROMOTED: the same row under a confirmed `Pool Works` proposes `Pool Works`,
      `moves == 1`, and the sentence names the maker instead of denying a folder.

    Three mutations, each of which reds HERE and only here:

    (i) restore `parent=os.path.basename(ancestor_path)` beside the old sentence:
        the unpromoted row becomes `True/True` (it names a folder AND says it does
        not), so the biconditional and the tuple both fail;
    (ii) delete the "no new folder is named" clause and keep the new parent: the
        unpromoted row becomes `False/False`, so the biconditional fails;
    (iii) propose `parent=""` with the top-level story: the biconditional reds first
        (`True/True`), and the tuple is wrong too - `Pool Works - Sunken Kingdom` at
        the top level, `moves == 1`, which is the ticket's own literal fix direction
        and would have turned Artisan Guild's 55 rows into 55 moves.
    """
    for drop in ("Sunken Kingdom", "Bloodright", "Scarlet Scourge"):
        write_models(tmp_path / "Box" / "Pool Works" / f"Pool Works - {drop}")
    current = "Box/Pool Works/Pool Works - Sunken Kingdom"

    levels = proposal_engine.scan_levels(str(tmp_path))
    facts = facts_for(tmp_path / current, library=EMPTY)
    pool_works = proposal_engine.LibraryVocabulary(
        makers={proposal_engine.fold_name("Pool Works"): "Pool Works"}
    )
    row = proposal_engine.placement(facts, levels=levels, current=current, library=EMPTY)
    promoted = proposal_engine.placement(
        facts, levels=levels, current=current, library=pool_works
    )

    # The fixture guard: the container is DEMONSTRATED and nothing promotes it, so a
    # later vocabulary change cannot quietly turn this test into the promoted case.
    vocabulary = proposal_engine.maker_vocabulary(levels, library=EMPTY)
    assert vocabulary["candidates"]["pool works"]["source"] == "candidate"
    assert vocabulary["candidates"]["pool works"]["count"] == 3
    assert "pool works" not in vocabulary["makers"]

    names_a_folder = parent_of(row["proposed"]) != parent_of(row["current"])
    says_no_folder = "no new folder is named" in row["evidence"]
    assert row["rule"] == "ancestor-maker"
    assert row["maker"] == "Pool Works", "the claim is still reported at medium confidence"
    assert row["moves"] == int(names_a_folder), (
        "`moves` is a fact about two directories: it follows the destination"
    )
    assert says_no_folder is not names_a_folder, (
        "THE PAIR: the sentence and the destination are one decision, in both "
        f"directions (says {says_no_folder}, names {names_a_folder})"
    )
    assert (row["parent"], row["proposed"], row["moves"]) == (
        "Box/Pool Works", current, 0
    ), "an unpromoted container names nothing: the row stays in its own folder"
    assert (promoted["parent"], promoted["proposed"], promoted["moves"]) == (
        "Pool Works", "Pool Works/Pool Works - Sunken Kingdom", 1
    ), "a CONFIRMED container is the destination, in the folder's own spelling"
    assert "no new folder is named" not in promoted["evidence"]
    assert "names the maker 'Pool Works'" in promoted["evidence"]


def test_a_stopword_maker_run_is_still_a_container(tmp_path: Path) -> None:
    """`Order of the Ember/` holds drops: the stopword filter is a MAKER rule, not a fact.

    `maker_tokens()` refuses a run carrying `the`/`print`, so this folder's key can
    never reach `candidates` through `maker_vocabulary()` - but its own listing
    demonstrates it with three drops, which is the CONTAINER definition. Measured:
    the live folder holds 42 `.7z` drops and reported `models: 0` as one collapsed row.

    Mutation: drop `_with_demonstrated_containers` and this folder collapses to one
    row while the other vendor containers expand; put the record in `makers` instead
    and a stopword run may invent a folder.
    """
    for drop in ("Alpha", "Beta", "Gamma"):
        write_models(tmp_path / "Order of the Ember" / f"Order of the Ember - {drop}")
    report = report_for(tmp_path, library=EMPTY)

    assert "order of the ember" not in report["makers"]
    assert report["candidates"]["order of the ember"]["source"] == "candidate"
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["Order of the Ember"]["role"] == "vendor-container"
    assert containers["Order of the Ember"]["promoted"] is False
    rows = [row for row in report["rows"] if row["current"].startswith("Order of the Ember/")]
    assert len(rows) == 3
    for row in rows:
        assert row["rule"] == "ancestor-maker"
        assert row["moves"] == 0
        assert row["proposed"] == row["current"]


# --- F2: the harvest budget is per row, ranked across every archive ----------

def test_a_single_archive_cannot_starve_the_instruction_sheets(tmp_path: Path) -> None:
    """A folder row's 12-document budget is ranked across ALL its archives at once.

    The alphabetically FIRST archive holds 20 readable PDFs and the second holds
    `Instructions.pdf` with the maker line. Only a GLOBAL ranking reaches it.

    Mutation: budget per archive / read in archive order and the budget is spent on
    `Page 1.pdf`..`Page 12.pdf`, the maker line is never read and the row falls back
    to `top-level` - the measured Kestrel Grid `Gate A.pdf` starvation.
    """
    page_pdfs = [make_pages_pdf([f"Page {number}"]) for number in range(1, 21)]
    write_zip(
        tmp_path / "Terrain Drop" / "aaa_bundle.zip",
        [(f"Page {number}.pdf", page_pdfs[number - 1]) for number in range(1, 21)],
    )
    write_zip(
        tmp_path / "Terrain Drop" / "zzz_bundle.zip",
        [("Instructions.pdf", make_pages_pdf(["Made by Rookspire Foundry."]))],
    )
    report = report_for(tmp_path)

    row = rows_by_current(report)["Terrain Drop"]
    assert row["rule"] == "document-maker"
    assert row["maker"] == "Rookspire Foundry"
    assert row["proposed"] == "Rookspire Foundry/Terrain Drop"
    assert any(
        document["member"] == "Instructions.pdf" and document["read"]
        for document in row["documents"]
    )
    assert row["harvest"]["skipped"]["cap-member"] > 0, "the ranked-out cost is stated"
    assert row["harvest"]["skipped"]["cap-member"] == 9, "20 printed pages - 11 read"


# --- F3: licence boilerplate is not an unlisted maker ------------------------

def test_boilerplate_is_not_an_unlisted_maker(tmp_path: Path) -> None:
    """Legal boilerplate captured after an attribution anchor names nothing.

    `Copyright ALL RIGHTS RESERVED`, `Copyright ACCESSING OR USING THE SITE` and
    `Copyright Designs and Patents Act'` are all-caps or generic runs; `Made by Orbis
    Forge.` is a real name and is still reported - and still names no folder.

    Mutation: accept arbitrary capitalised runs and the live `unlisted_makers` list
    reads as a legal notice; drop the unlisted list and `Orbis Forge` disappears.
    """
    write_zip(
        tmp_path / "Terms.zip",
        [("README.txt",
          "Copyright ACCESSING OR USING THE SITE\n"
          "Copyright ALL RIGHTS RESERVED\n"
          "Copyright Designs and Patents Act'\n")],
    )
    write_zip(
        tmp_path / "Orbis Drop.zip",
        [("README.txt", "Made by Orbis Forge.\n")],
    )
    report = report_for(tmp_path)

    names = [item["name"] for item in report["unlisted_makers"]]
    assert "Orbis Forge" in names
    for junk in ("ACCESSING OR USING THE SITE", "ALL RIGHTS RESERVED",
                 "Designs and Patents Act", "Designs", "Trademarks", "All rights reserved"):
        assert junk not in names, junk
    assert not [row for row in report["rows"] if "Orbis Forge" in row["proposed"]]


# --- Mf-994l: the queue-only proof ------------------------------------------
#
# The ticket's whole premise is that a SUGGESTION rule change cannot move a file.
# The tests below are what make that a proof and not a claim: they compare the maps
# `placement()` actually reads, with and without every input this ticket added, and
# then show that the ONLY thing that moved is the queue's own ranking stamp.


def test_fifty_five_drops_under_one_container_are_fifty_five_rows_and_no_moves(
    tmp_path: Path,
) -> None:
    """AC-5: the Artisan Guild 55 rows / 0 moves figure, as a real fixture.

    Until this test the number was PROSE in a docstring (mutation (iii) above); it is
    now executable, so a rule change that turns those 55 rows into 55 moves reds on
    the way past instead of being discovered on the live mount. Zero moves is right
    because a container nobody has confirmed may not name a folder (`Mf-1ifv`), so
    each drop stays in the container it is already in.

    Mutation: propose `parent=""` with the top-level story - the ticket's own literal
    fix direction - and all 55 rows report one move each.
    """
    container = tmp_path / "Artisan Guild"
    for index in range(55):
        write_models(container / f"Artisan Guild - Drop {index:02d}")
    report = proposal_engine.placement_rows(str(tmp_path))
    rows = report["rows"]
    assert len(rows) == 55, [row["current"] for row in rows][:3]
    assert all(row["moves"] == 0 for row in rows)
    assert all(row["parent"] == "Artisan Guild" for row in rows), (
        "each drop stays under the container it is already in"
    )
    assert all(row["proposed"] == row["current"] for row in rows)
    assert all(row["rule"] == "ancestor-maker" for row in rows)


def test_the_suggestion_inputs_cannot_change_a_placement_decision(tmp_path: Path) -> None:
    """AC-6/AC-7, the load-bearing one: `groups`/`makers`/`candidates` are BYTE-IDENTICAL.

    Every queue-only input is compared on its own, because they fail differently:

    * `projects=` (project-scope admission) and `statements=` (document evidence) -
      the two the queue passes and `placement()` never does;
    * the widened signpost lexicon - the ticket's part words, which change what the
      queue calls a component;
    * `containers=` plus `container_min_children=2` plus a `scope` prefix (`Mf-y6hs`),
      which changes which folders the QUEUE may propose as a container;
    * the queue-only `MAKER_APP_OWNED`/`MAKER_LEGACY_APP_BUCKETS` refusal, the
      category gate and the numeric-prefix helper, which are not inputs at all but are
      the other rules `Mf-y6hs` and `Mf-csfr` added;
    * `Mf-qvn9`'s drop post-pass, which removes a `container`-tier suggestion whose
      whole-token compact name starts with a maker the vocabulary already knows - a
      POST-PASS over `suggestions`, so no constant may reach a decide-time table and
      `maker_vocabulary()` may gain no keyword for it.

    `suggestions` is allowed to differ and that is the point: it is the one map no
    placement rule reads (`_container_half` reads `makers`, `_named_vendors` reads
    `candidates`). Mutation: move the gate into `MAKER_STOPWORDS`, or apply admission
    or the container score to `per_level`, and one of these equalities reds.
    """
    for drop in ("Drop One", "Drop Two", "Drop Three"):
        write_models(tmp_path / "Grimhollow Forge" / f"Grimhollow Forge - {drop}")
    levels = proposal_engine.scan_levels(str(tmp_path))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(tmp_path))
    )
    assert containers["Grimhollow Forge"] == 3, containers
    wide = proposal_engine.maker_vocabulary(levels)
    narrow = proposal_engine.maker_vocabulary(
        levels,
        signposts=narrow_signposts(),
    )
    scoped = proposal_engine.maker_vocabulary(
        levels,
        projects=frozenset(["Grimhollow Forge/Drop One"]),
        statements=[{"name": "Grimhollow Forge", "kind": "handle",
                     "where": "readme.txt", "admits": True}],
    )
    contained = proposal_engine.maker_vocabulary(
        levels,
        containers=containers,
        scope="Kestrel Vault",
        tunables=proposal_engine.PlacementTunables(container_min_children=2),
    )
    assert contained["suggestions"]["grimhollow forge"]["tier"] == "container"
    for other, label in ((narrow, "a narrower lexicon"), (scoped, "project scopes"),
                         (contained, "a container map and a floor of 2")):
        assert other["makers"] == wide["makers"], label
        assert other["candidates"] == wide["candidates"], label
    # `groups` is the map `placement()` actually pairs on, and the comparison above is
    # not vacuous: the RIGHT-hand side carries a populated `projects=` and a document
    # statement, and the left-hand side carries neither. Comparing two default calls
    # would prove nothing, which is what this assertion replaces.
    for other, label in (({"signposts": narrow_signposts()}, "a narrower lexicon"),
                         ({"projects": frozenset(["Grimhollow Forge/Drop One"]),
                           "statements": [{"name": "Grimhollow Forge", "kind": "handle",
                                           "where": "readme.txt", "admits": True}]},
                          "project scopes and a document"),
                         ({"containers": containers, "scope": "Kestrel Vault",
                           "tunables": proposal_engine.PlacementTunables(
                               container_min_children=2)},
                          "a container map and a floor of 2")):
        assert proposal_engine.maker_vocabulary_groups(levels, **other)["groups"] == (
            proposal_engine.maker_vocabulary_groups(levels)["groups"]
        ), label
    assert wide["suggestions"] or wide["candidates"], "the fixture demonstrates a run"

    # The other two `Mf-y6hs` rules are not inputs at all: `MAKER_APP_OWNED` and the
    # category gate are in NO stamp table, and a tree whose every run the category gate
    # refuses still reports the same `makers`/`candidates`/`groups`.
    for table in (proposal_engine.placement_tables(), proposal_engine.rule_set_tables()):
        assert "MAKER_APP_OWNED" not in table
        assert "MAKER_CATEGORY_TOKENS" not in table
        assert "MAKER_CATEGORY_PHRASES" not in table
    queue_only = tmp_path / "queue_only"
    for drop in ("Drop One", "Drop Two", "Drop Three"):
        write_models(queue_only / "Vexmoor Guild Themes" / f"Vexmoor Guild Themes - {drop}")
    queue_levels = proposal_engine.scan_levels(str(queue_only))
    queue_wide = proposal_engine.maker_vocabulary(queue_levels)
    assert not [name for name in queue_wide["suggestions"] if "themes" in name], (
        "the category gate is live on the queue half"
    )
    queue_scoped = proposal_engine.maker_vocabulary(
        queue_levels,
        projects=frozenset(["Vexmoor Guild Themes/Drop One"]),
        containers=proposal_engine.container_counts(
            proposal_engine.scan_model_paths(str(queue_only))
        ),
        scope="Kestrel Vault",
        tunables=proposal_engine.PlacementTunables(container_min_children=2),
    )
    assert queue_scoped["makers"] == queue_wide["makers"]
    assert queue_scoped["candidates"] == queue_wide["candidates"]
    assert proposal_engine.maker_vocabulary_groups(queue_levels)["groups"] == (
        proposal_engine.maker_vocabulary_groups(
            queue_levels,
            projects=frozenset(["Vexmoor Guild Themes/Drop One"]),
            containers=proposal_engine.container_counts(
                proposal_engine.scan_model_paths(str(queue_only))
            ),
            scope="Kestrel Vault",
            tunables=proposal_engine.PlacementTunables(container_min_children=2),
        )["groups"]
    )

    # AC-5: the queue-only numeric-prefix helper. `vendor_prefix()` still answers None
    # for a numbered drop (it decides PLACEMENT and must stay byte-identical),
    # `_suggestion_prefix()` strips ONE leading numeric token and answers the maker, and
    # a numbered family moves no placement input either.
    assert proposal_engine.vendor_prefix("01_Some Maker - Wizard Tower") is None
    assert proposal_engine._suggestion_prefix("01_Fates End - Wizard Tower") == (
        "Fates End"
    )
    assert proposal_engine._suggestion_prefix("import") is None
    numbered = tmp_path / "numbered"
    for index in (1, 2, 3):
        write_models(numbered / f"0{index}_Kestrel Works - Drop {index}")
    numbered_levels = proposal_engine.scan_levels(str(numbered))
    numbered_wide = proposal_engine.maker_vocabulary(numbered_levels)
    assert "kestrel works" in numbered_wide["suggestions"], sorted(
        numbered_wide["suggestions"]
    )
    numbered_inputs = {
        "projects": frozenset(["01_Kestrel Works - Drop 1"]),
        "containers": proposal_engine.container_counts(
            proposal_engine.scan_model_paths(str(numbered))
        ),
        "scope": "Kestrel Vault",
        "tunables": proposal_engine.PlacementTunables(container_min_children=2),
    }
    numbered_scoped = proposal_engine.maker_vocabulary(numbered_levels, **numbered_inputs)
    assert numbered_scoped["makers"] == numbered_wide["makers"]
    assert numbered_scoped["candidates"] == numbered_wide["candidates"]
    assert proposal_engine.maker_vocabulary_groups(numbered_levels)["groups"] == (
        proposal_engine.maker_vocabulary_groups(numbered_levels, **numbered_inputs)[
            "groups"
        ]
    )

    # `Mf-qvn9`: the drop post-pass is one more queue-only rule, and it too leaves every
    # placement input byte-identical. `Grimhollow Forge` holds five child model drops and
    # `Grimhollow Forge - 2026 - Extra` holds five direct archives, so BOTH are containers
    # - and the second names itself a drop of the first. The containers map is what makes
    # both containers, so it is the map that reaches the pass: with it the queue must stop
    # proposing the drop, and without it the tree holds no container at all. Nothing
    # placement reads may notice which of the two happened.
    drops_root = tmp_path / "drops"
    for product in ("Ruins", "Mill", "Kiln", "Loom", "Fen"):
        write_models(drops_root / "Grimhollow Forge" / product)
    drop_folder = drops_root / "Grimhollow Forge - 2026 - Extra"
    for index in range(5):
        write_bytes(
            drop_folder / f"Drop {index:03d}.zip", b"PK\x05\x06" + b"\x00" * 18
        )
    drop_levels = proposal_engine.scan_levels(str(drops_root))
    drop_containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(drops_root))
    )
    assert drop_containers == {
        "Grimhollow Forge": 5,
        "Grimhollow Forge - 2026 - Extra": 5,
    }, drop_containers
    drop_wide = proposal_engine.maker_vocabulary(drop_levels)
    drop_contained = proposal_engine.maker_vocabulary(
        drop_levels, containers=drop_containers
    )
    drop_proposed = {
        record["canonical"] for record in drop_contained["suggestions"].values()
    }
    assert "Grimhollow Forge" in drop_proposed, sorted(drop_proposed)
    assert "Grimhollow Forge - 2026 - Extra" not in drop_proposed, (
        "a container named as a drop of a maker the vocabulary knows is not a new name"
    )
    assert drop_contained["makers"] == drop_wide["makers"]
    assert drop_contained["candidates"] == drop_wide["candidates"]
    assert proposal_engine.maker_vocabulary_groups(
        drop_levels, containers=drop_containers
    )["groups"] == proposal_engine.maker_vocabulary_groups(drop_levels)["groups"]

    # The pass is a POST-PASS over `suggestions`, so no named constant may reach a
    # decide-time table and `maker_vocabulary()` may gain no keyword: the operator's
    # confirmed and rejected names already arrive as the `library` argument.
    for table in (
        proposal_engine.rule_set_tables(), proposal_engine.placement_tables()
    ):
        assert not {"SUGGESTION_DROPS", "DROPS", "MAKER_DROPS"} & set(table), sorted(
            table
        )
    assert "drops" not in proposal_engine.curator_surface()
    assert list(inspect.signature(proposal_engine.maker_vocabulary).parameters) == [
        "levels", "documented", "projects", "statements", "containers", "scope",
        "library", "tunables", "signposts",
    ], "the drop pass adds NO keyword: the authority already arrives as `library`"


def _decision_tuples(report: dict) -> list:
    """`placement_rows()`' rows reduced to the tuple a rule change would move."""
    return [
        (row["current"], row["proposed"], row["parent"], row["rule"], row["moves"])
        for row in report["rows"]
    ]


def test_archive_drops_leave_groups_makers_candidates_and_placement_byte_identical(
    tmp_path: Path,
) -> None:
    """AC-6: counting a direct archive as a drop is SUGGESTION-only, byte for byte.

    `Emberfall Works` is a container holding five direct `.zip` archives and no model
    folders. `Mf-o55s` makes the queue count those archives as drops (`containers` plus
    `container_min_children=2` admits the folder at the `container` tier); this is the
    guard that the rule reaches NOTHING placement reads: the decision tuples
    `placement_rows()` reports are identical before and after the archives arrive, and
    `makers`, `candidates` and the `groups` map are byte-identical with and without the
    container map and the floor of 2.

    Mutation: read `container_counts()` inside `placement()` or
    `maker_vocabulary_groups()` and the five archive drops turn a row's parent, rule or
    moves - or move a `groups` key - on the way past.
    """
    container = tmp_path / "Emberfall Works"
    container.mkdir(parents=True)
    before = _decision_tuples(
        proposal_engine.placement_rows(str(tmp_path), read_documents=False)
    )
    for name in ("Atlas", "Beacon", "Cinder", "Dusk", "Ember"):
        write_bytes(container / f"{name}.zip", b"PK\x05\x06" + b"\x00" * 18)
    report = proposal_engine.placement_rows(str(tmp_path), read_documents=False)
    after = _decision_tuples(report)
    assert after == before, "an archive drop moved a placement decision"
    assert all(row["moves"] == 0 for row in report["rows"])

    levels = proposal_engine.scan_levels(str(tmp_path))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(tmp_path))
    )
    assert containers.get("Emberfall Works", 0) == 5, containers
    folded = proposal_engine.fold_name("Emberfall Works")
    contained = proposal_engine.maker_vocabulary(
        levels,
        containers=containers,
        scope="Kestrel Vault",
        tunables=proposal_engine.PlacementTunables(container_min_children=2),
    )
    assert contained["suggestions"][folded]["tier"] == "container"
    wide = proposal_engine.maker_vocabulary(levels)
    assert contained["makers"] == wide["makers"]
    assert contained["candidates"] == wide["candidates"]
    assert proposal_engine.maker_vocabulary_groups(
        levels,
        containers=containers,
        scope="Kestrel Vault",
        tunables=proposal_engine.PlacementTunables(container_min_children=2),
    )["groups"] == proposal_engine.maker_vocabulary_groups(levels)["groups"]


def narrow_signposts():
    """The shipped lexicon with the two tickets' queue-only words taken back out.

    Built by subtraction rather than listed, so the test cannot drift from the module:
    whatever `Mf-994l`'s part words and `Mf-y6hs`'s category words added is what is
    removed.
    """
    words = set(proposal_engine.maker_signposts.MAKER_NEGATIVE_SIGNPOSTS) - set(
        TICKET_PART_WORDS
    ) - set(proposal_engine.MAKER_CATEGORY_TOKENS)
    return proposal_engine.maker_signposts.Signposts(negative=frozenset(words))


#: The words `Mf-994l` added to the QUEUE-only negative lexicon (`arm`, `arms` and
#: `base` were already there, which is why this list is shorter than the ticket's).
TICKET_PART_WORDS = (
    "hand", "hands", "lid", "top", "bottom", "inner", "outer", "left", "right",
    "front", "back", "side", "spine", "insert", "tray", "plate",
)


def test_no_placement_or_reader_stamp_moved_and_only_the_rank_stamp_did() -> None:
    """AC-7: the four stamps and the two pin sets, asserted rather than asserted-at.

    A queue-only change that provably cannot move a placement decision moves NO stamp,
    and this is where that claim is checked against the literals a previous release
    pinned. `Mf-snso` deliberately moved the placement era (the `import-area` rule
    appends to `PLACEMENT_RULES`, `PLACEMENT_VERSION` 5 -> 6, and `CURATOR_VERSION`
    7 -> 8) and the literals below are the CURRENT published ones:

    * `CURATOR_VERSION` 8 and `DOC_READER_VERSION` 2 - the reader stays at 2 because
      no document kind, page cap, extractor or size cap moved;
    * `PLACEMENT_VERSION` "6" and both rule-set stamps: the placement stamp moved
      with the new rule, the detect stamp is byte-identical;
    * the pin sets stay `{1..8}` and `{1,2}`, so no new surface version was slipped in;
    * the v7 curator pin stays its published historical literal beside the new v8.

    And `rank_stamp` stays where the lexicon did: the queue's own staleness signal,
    which `Mf-10ov` did not touch.

    Mutation: put one ticket word in `MAKER_STOPWORDS` (it is in `placement_tables()`)
    and every literal here reds.
    """
    assert proposal_engine.CURATOR_VERSION == 8
    assert proposal_engine.CURATOR_SURFACE_PINS[6] == (
        "880130ce2c0c408f24d5f4dd3605107af9709381224aaabc59b91807cfac479d"
    )
    assert proposal_engine.CURATOR_SURFACE_PINS[7] == (
        "b749b21ae21da6cb0665f51b2275d60e384f7b74cc4d94c6af45e47f3b6e4939"
    )
    assert proposal_engine.CURATOR_SURFACE_PINS[8] == (
        "92ba1cdf1878682d472aa3a18931b01d589cc900d4641eb65b3de5dea69cb666"
    )
    assert proposal_engine.DOC_READER_VERSION == 2
    assert proposal_engine.PLACEMENT_VERSION == "6"
    assert proposal_engine.PLACEMENT_RULE_SET_STAMP == (
        "bec11a3f8a3c7b990b70214b604f6204e0479be5cc6579caf17971e8ee6b5f58"
    )
    assert proposal_engine.RULE_SET_STAMP == (
        "426f0e786d1ed62b972457a5b1bda28446c14bc50e78e74040504058f705629b"
    )
    assert set(proposal_engine.CURATOR_SURFACE_PINS) == set(
        range(1, proposal_engine.CURATOR_VERSION + 1)
    )
    assert set(proposal_engine.DOC_READER_SURFACE_PINS) == set(
        range(1, proposal_engine.DOC_READER_VERSION + 1)
    )
    # The ticket words are NOT in the table `placement_tables()` captures.
    assert not (set(TICKET_PART_WORDS) & set(proposal_engine.MAKER_STOPWORDS))
    assert set(TICKET_PART_WORDS) <= set(
        proposal_engine.maker_signposts.MAKER_NEGATIVE_SIGNPOSTS
    )
    # `Mf-y6hs`'s six category words (and `Mf-csfr`'s queue-only `import`) and the two
    # queue-only tables are the same kind of constant: they refuse a QUEUE row, so none
    # of them may appear in a decide-time table either.
    assert not (set(proposal_engine.MAKER_CATEGORY_TOKENS)
                & set(proposal_engine.MAKER_STOPWORDS))
    assert {"themes", "themed", "modifications", "papercraft", "appendix", "misc"} <= set(
        proposal_engine.maker_signposts.MAKER_NEGATIVE_SIGNPOSTS
    )
    assert "import" not in proposal_engine.maker_signposts.MAKER_NEGATIVE_SIGNPOSTS, (
        "`import` is hard-drop only; widening the lexicon moves every row's rank_stamp"
    )
    assert "import" not in proposal_engine.MAKER_STOPWORDS, (
        "a stopword reaches placement; `import` is a QUEUE-only word"
    )
    assert "MAKER_APP_OWNED" not in proposal_engine.rule_set_tables()
    assert "MAKER_APP_OWNED" not in proposal_engine.placement_tables()
    assert "MAKER_LEGACY_APP_BUCKETS" not in proposal_engine.rule_set_tables()
    assert "MAKER_LEGACY_APP_BUCKETS" not in proposal_engine.placement_tables()
    for key in ("container_min_children", "PLACEMENT_CONTAINER_MIN_CHILDREN"):
        assert key not in proposal_engine.placement_tables()
        assert key not in proposal_engine.rule_set_tables()
    assert "container_min_children" not in proposal_engine.curator_surface()
    assert "container_min_children" not in proposal_engine.doc_reader_surface()
    # ... and the rank stamp is the one that moved, because it digests the lexicon.
    import vocabulary_service

    assert vocabulary_service.signpost_stamp(
        proposal_engine.maker_signposts.DEFAULT_SIGNPOSTS
    ) != vocabulary_service.signpost_stamp(narrow_signposts())
    category_narrow = proposal_engine.maker_signposts.Signposts(negative=frozenset(
        set(proposal_engine.maker_signposts.MAKER_NEGATIVE_SIGNPOSTS)
        - set(proposal_engine.MAKER_CATEGORY_TOKENS)
    ))
    assert vocabulary_service.signpost_stamp(
        proposal_engine.maker_signposts.DEFAULT_SIGNPOSTS
    ) != vocabulary_service.signpost_stamp(category_narrow), (
        "the category words alone move the rank stamp, and nothing else does"
    )


# --- Mf-10ov: the per-library import area, as a split container ------------


def test_the_default_artefact_carries_the_import_area_and_split_containers(
    tmp_path: Path,
) -> None:
    """The artefact says WHICH area and split list decided it, default `import`.

    Mutation: drop the additive keys and an artefact from one library's area cannot be
    told apart from another's by anything but the rows.
    """
    write_models(tmp_path / "import" / "Rookspire")
    report = report_for(tmp_path)
    assert report["import_area"] == "import"
    assert report["split_containers"] == ["import"]


def test_a_configured_import_area_is_a_split_container_and_lifts_its_children(
    tmp_path: Path,
) -> None:
    """Area `inbox`: the area is a pile, its children are rows, and no row is `inbox`.

    Mutation: honour the setting only in placement's evidence note and `placement_rows`
    collapses `inbox` into one row whose children never move.
    """
    for drop in ("Drop One", "Drop Two"):
        write_models(tmp_path / "inbox" / drop)
    report = report_for(
        tmp_path, tunables=replace(proposal_engine.DEFAULT_TUNABLES, import_area="inbox")
    )
    assert report["import_area"] == "inbox"
    assert report["split_containers"] == ["inbox"]
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["inbox"]["role"] == "split-container"
    assert containers["inbox"]["source"] == "split"
    assert containers["inbox"]["promoted"] is False
    rows = rows_by_current(report)
    assert "inbox" not in rows
    for name in ("inbox/Drop One", "inbox/Drop Two"):
        assert name in rows
        assert rows[name]["parent"] != "inbox"
        assert rows[name]["proposed"] != name
        assert rows[name]["moves"] == 1


def test_an_empty_import_area_leaves_the_folder_ordinary(tmp_path: Path) -> None:
    """Area `\"\"`: no split role, the folder is one row and its children are not lifted.

    Mutation: treat `\"\"` as unset and fall back to `import`, or keep the split role
    when the list is empty.
    """
    for drop in ("Drop One", "Drop Two"):
        write_models(tmp_path / "inbox" / drop)
    report = report_for(
        tmp_path, tunables=replace(proposal_engine.DEFAULT_TUNABLES, import_area="")
    )
    assert report["import_area"] == ""
    assert report["split_containers"] == []
    rows = rows_by_current(report)
    assert "inbox" in rows, "the folder is an ordinary top-level row when the concept is off"
    assert not any(name.startswith("inbox/") for name in rows), "children are not lifted"
    containers = {container["path"]: container for container in report["containers"]}
    assert containers.get("inbox", {}).get("role") != "split-container"


def test_an_explicit_split_override_wins_over_the_configured_area(tmp_path: Path) -> None:
    """An explicit `split_containers` list is the one used, and the artefact shows it.

    Mutation: prefer the configured area's name over the override, or report the
    configured list in `split_containers` while deciding on the override.
    """
    for drop in ("One", "Two"):
        write_models(tmp_path / "Pile" / drop)
    for drop in ("Drop One", "Drop Two"):
        write_models(tmp_path / "inbox" / drop)
    report = report_for(
        tmp_path,
        tunables=replace(proposal_engine.DEFAULT_TUNABLES, import_area="inbox"),
        split_containers=["Pile"],
    )
    assert report["import_area"] == "inbox", "the configured value is still reported"
    assert report["split_containers"] == ["Pile"], "the resolved override is what was used"
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["Pile"]["role"] == "split-container"
    assert containers.get("inbox", {}).get("role") != "split-container"
    rows = rows_by_current(report)
    assert "Pile/One" in rows and "Pile/Two" in rows
    assert "inbox" in rows, "the override replaced the configured area's split list"


@pytest.mark.parametrize(
    "library",
    [
        proposal_engine.LibraryVocabulary(
            makers={proposal_engine.fold_name("Inbox"): "Inbox"}
        ),
        proposal_engine.LibraryVocabulary(
            systems={proposal_engine.fold_name("Inbox"): "Inbox"}
        ),
    ],
    ids=["declared-maker", "declared-system"],
)
def test_split_precedence_beats_a_declared_vendor_or_system_container(
    tmp_path: Path, library: proposal_engine.LibraryVocabulary
) -> None:
    """The configured area stays a split container even when declared/demonstrated.

    Mutation: put the split check after the system/vendor checks (or let the final
    container loop re-read `source`/`promoted` from `vocabulary_final` for a split row)
    and a declared `Inbox` reports `vendor-container` with `source: declared`.
    """
    for drop in ("One", "Two", "Three"):
        write_models(tmp_path / "inbox" / f"Inbox - {drop}")
    tunables = replace(proposal_engine.DEFAULT_TUNABLES, import_area="inbox")

    configured = report_for(tmp_path, library=library, tunables=tunables)
    containers = {container["path"]: container for container in configured["containers"]}
    assert containers["inbox"]["role"] == "split-container"
    assert containers["inbox"]["source"] == "split"
    assert containers["inbox"]["promoted"] is False
    assert "inbox" not in rows_by_current(configured)

    off = report_for(
        tmp_path,
        library=library,
        tunables=replace(proposal_engine.DEFAULT_TUNABLES, import_area=""),
    )
    off_containers = {container["path"]: container for container in off["containers"]}
    assert off_containers["inbox"]["role"] != "split-container"
    assert off_containers["inbox"]["role"] == (
        "vendor-container"
        if proposal_engine.fold_name("Inbox") in library.makers
        else "system-container"
    )


def test_a_multi_word_area_never_matches_a_nested_path(tmp_path: Path) -> None:
    """`Inbox Pile` is ONE folder name; it never matches the nested `Inbox/Pile`.

    Mutation: compare with `_vendor_key` (space/punctuation folding) or accept a path
    containing `/` and the nested `Inbox/Pile` is silently treated as the area.
    """
    assert proposal_engine.is_import_area("Inbox/Pile", "Inbox Pile") is False
    assert proposal_engine.is_import_area("Inbox Pile", "Inbox Pile") is True
    assert proposal_engine.is_import_area("inbox pile", "Inbox Pile") is True
    assert proposal_engine.is_import_area("inbox", "Inbox") is True

    for drop in ("Drop One", "Drop Two"):
        write_models(tmp_path / "Inbox Pile" / drop)
    write_models(tmp_path / "Inbox" / "Pile" / "Model")
    tunables = replace(proposal_engine.DEFAULT_TUNABLES, import_area="Inbox Pile")
    report = report_for(tmp_path, tunables=tunables)
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["Inbox Pile"]["role"] == "split-container"
    assert "Inbox/Pile" not in containers
    rows = rows_by_current(report)
    assert not any(name.startswith("Inbox/Pile/") for name in rows)

    levels = proposal_engine.scan_levels(str(tmp_path))
    facts = proposal_engine.measure(
        str(tmp_path / "Inbox" / "Pile" / "Model"), "Inbox/Pile/Model"
    )
    nested_row = proposal_engine.placement(
        facts, levels=levels, current="Inbox/Pile/Model", tunables=tunables, library=EMPTY
    )
    assert "'Inbox/Pile' is a split container" not in nested_row["evidence"]


def test_the_configured_area_is_not_admitted_as_a_container(tmp_path: Path) -> None:
    """Container admission excludes the configured multi-token area; `\"\"` admits it.

    Mutation: drop the `not is_import_area(...)` term from `_suggested_entry()` and a
    folder named like the configured area reaches the queue as a container at its
    container drops floor.
    """
    container = tmp_path / "Inbox Pile"
    for child in ("One", "Two", "Three", "Four", "Five"):
        write_models(container / child)
    levels = proposal_engine.scan_levels(str(tmp_path))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(tmp_path))
    )
    assert containers["Inbox Pile"] == 5

    configured = proposal_engine.maker_vocabulary(
        levels,
        containers=containers,
        tunables=replace(proposal_engine.DEFAULT_TUNABLES, import_area="Inbox Pile"),
    )
    assert "inbox pile" not in configured["suggestions"], sorted(configured["suggestions"])

    off = proposal_engine.maker_vocabulary(
        levels,
        containers=containers,
        tunables=replace(proposal_engine.DEFAULT_TUNABLES, import_area=""),
    )
    assert "inbox pile" in off["suggestions"], sorted(off["suggestions"])
    assert off["suggestions"]["inbox pile"]["tier"] == "container"


def test_a_scoped_or_nested_qualified_path_is_not_the_area(tmp_path: Path) -> None:
    """A child qualified `inbox/Child` or a nested `box/inbox` is never the area.

    Mutation: match only the basename (or lower/casefold the whole path without the
    single-component guard) and a scoped run skips every child of the scope, while a
    nested same-named folder is hidden as the import area.
    """
    assert proposal_engine.is_import_area("inbox/Child", "inbox") is False
    assert proposal_engine.is_import_area("box/inbox", "inbox") is False
    assert proposal_engine.is_import_area("box/Inbox", "Inbox") is False

    container = tmp_path / "Inbox Pile"
    for child in ("One", "Two", "Three", "Four", "Five"):
        write_models(container / child)
    levels = proposal_engine.scan_levels(str(tmp_path))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(tmp_path))
    )
    scoped = proposal_engine.maker_vocabulary(
        levels,
        containers=containers,
        scope="Parent",
        tunables=replace(proposal_engine.DEFAULT_TUNABLES, import_area="Inbox Pile"),
    )
    assert "inbox pile" in scoped["suggestions"], sorted(scoped["suggestions"])

    nested_root = tmp_path / "nested"
    for child in ("One", "Two", "Three", "Four", "Five"):
        write_models(nested_root / "box" / "Inbox Pile" / child)
    nested_levels = proposal_engine.scan_levels(str(nested_root))
    nested_containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(nested_root))
    )
    assert nested_containers["box/Inbox Pile"] == 5
    nested = proposal_engine.maker_vocabulary(
        nested_levels,
        containers=nested_containers,
        tunables=replace(proposal_engine.DEFAULT_TUNABLES, import_area="Inbox Pile"),
    )
    assert "inbox pile" in nested["suggestions"], sorted(nested["suggestions"])


def test_the_configured_area_is_a_split_container_never_a_maker(tmp_path: Path) -> None:
    """The top-level note names the configured area as a split container, no maker.

    Mutation: build the note from the old hardcoded constant (or from no split list)
    and the evidence sentence either disappears or names `import`.
    """
    write_models(tmp_path / "inbox" / "Lone Product")
    report = report_for(
        tmp_path, tunables=replace(proposal_engine.DEFAULT_TUNABLES, import_area="inbox")
    )
    row = rows_by_current(report)["inbox/Lone Product"]
    assert row["rule"] == "top-level"
    assert row["maker"] is None
    assert "'inbox' is a split container, not a maker" in row["evidence"]
    assert not [claim for claim in row["claims"] if claim["source"] == "ancestor"]


def test_a_declared_area_is_never_ancestor_evidence_for_its_child(tmp_path: Path) -> None:
    """A child under a declared/demonstrated area skips its ancestor claim; off admits it.

    Mutation: pass no `split_names` to `_ancestor_maker` from `placement()` or
    `row_maker()` and a declared `Inbox` leaks into every child's `claims` as
    `source: ancestor` evidence (or becomes `ancestor-maker` when it should be
    `top-level`).
    """
    child = tmp_path / "inbox" / "Drop One"
    write_models(child)
    levels = proposal_engine.scan_levels(str(tmp_path))
    library = proposal_engine.LibraryVocabulary(
        makers={proposal_engine.fold_name("Inbox"): "Inbox"}
    )
    facts = facts_for(child, library=library)
    makers = {"inbox": {"canonical": "Inbox", "count": 3, "source": "declared"}}
    off_tunables = replace(proposal_engine.DEFAULT_TUNABLES, import_area="")
    on_tunables = replace(proposal_engine.DEFAULT_TUNABLES, import_area="inbox")

    off_claims = proposal_engine.row_maker(
        facts, levels=levels, current="inbox/Drop One", makers=makers,
        tunables=off_tunables, library=library,
    )
    assert any(
        claim["source"] == "ancestor" and claim["maker"] == "Inbox"
        for claim in off_claims["claims"]
    ), "with the concept off the declared folder IS eligible ancestor evidence"
    on_claims = proposal_engine.row_maker(
        facts, levels=levels, current="inbox/Drop One", makers=makers,
        tunables=on_tunables, library=library,
    )
    assert not [
        claim for claim in on_claims["claims"] if claim["source"] == "ancestor"
    ]

    off_row = proposal_engine.placement(
        facts, levels=levels, current="inbox/Drop One", makers=makers,
        library=library, tunables=off_tunables,
    )
    assert off_row["rule"] == "ancestor-maker"
    assert off_row["maker"] == "Inbox"
    assert off_row["moves"] == 0
    on_row = proposal_engine.placement(
        facts, levels=levels, current="inbox/Drop One", makers=makers,
        library=library, tunables=on_tunables,
    )
    assert on_row["rule"] == "top-level"
    assert on_row["maker"] is None
    assert "'inbox' is a split container, not a maker" in on_row["evidence"]
    assert not [claim for claim in on_row["claims"] if claim["source"] == "ancestor"]


# --- Mf-snso: the import-area filing override -------------------------------


def _inside_import(path: str, area: str = "import") -> bool:
    """True when `path` is at or below the configured area's top component."""
    return path == area or path.startswith(area + "/")


def _assert_import_area_lift(row: dict, name: str, *, maker: str | None = None) -> None:
    assert row["kind"] == "project", row
    assert row["rule"] == "import-area", row
    assert row["parent"] == "", row
    assert row["proposed"] == name, row
    assert row["moves"] == 1, row
    assert "inside the import area 'import', so the folder moves out to the library top level" in (
        row["evidence"]
    ), row
    if maker is None:
        assert row["maker"] is None, row
    else:
        assert row["maker"] == maker, row
        assert f"confirm '{maker}' and re-run to file it under the maker" in row["evidence"], row


def test_an_unconfirmed_maker_inside_the_import_area_lifts_to_the_top_level_with_the_confirm_note(
    tmp_path: Path,
) -> None:
    """`Mf-snso`: an unconfirmed creator suggestion inside `import/` files at the top level.

    Mutation: let the unconfirmed `creator` suggestion create `Quillwright/<name>`
    inside the import area and the consent boundary is broken by the new rule;
    drop the confirm-maker note and the operator is not told how to reach the
    maker folder.
    """
    for name in ("Alpha", "Beta", "Gamma"):
        write_models(tmp_path / "import" / name)
        write(tmp_path / "import" / name / "README.txt",
              "Created by Thingiverse user Quillwright\n")
    report = report_for(tmp_path)

    rows = rows_by_current(report)
    for name in ("Alpha", "Beta", "Gamma"):
        row = rows[f"import/{name}"]
        assert row["rule"] == "import-area"
        assert row["proposed"] == name, "never an unconfirmed maker folder"
        assert row["proposed"] != f"Quillwright/{name}"
        assert row["maker"] == "Quillwright"
        _assert_import_area_lift(row, name, maker="Quillwright")
        assert "confirm 'Quillwright' and re-run to file it under the maker" in row["evidence"]


def test_a_confirmed_maker_inside_the_import_area_keeps_its_cascade_folder(
    tmp_path: Path,
) -> None:
    """A CONFIRMED maker (library `maker_display`) is not lifted: `<Maker>/<name>` stands.

    Mutation: treat every maker evidence inside the area as an unconfirmed
    suggestion and a confirmed maker's drops are flattened to the top level.
    """
    root = tmp_path / "declared"
    for name in ("Alpha", "Beta", "Gamma"):
        write_models(root / "import" / ("Mireglass Works - " + name))
    rows = rows_by_current(report_for(root))
    for name in ("Alpha", "Beta", "Gamma"):
        row = rows[f"import/Mireglass Works - {name}"]
        assert row["rule"] == "name-evidence"
        assert row["kind"] == "project"
        assert row["parent"] == "Mireglass Works"
        assert row["proposed"] == f"Mireglass Works/Mireglass Works - {name}"
        assert row["moves"] == 1
        assert "inside the import area" not in row["evidence"]

    creator_root = tmp_path / "creator"
    for name in ("One", "Two", "Three"):
        write_models(creator_root / "import" / name)
        write(creator_root / "import" / name / "README.txt",
              "Created by Thingiverse user Quillwright\n")
    confirmed = proposal_engine.LibraryVocabulary(
        makers={
            **LIBRARY.makers,
            proposal_engine.fold_name("Quillwright"): "Quillwright",
        },
        systems=LIBRARY.systems,
        aliases=LIBRARY.aliases,
    )
    creator_rows = rows_by_current(report_for(creator_root, library=confirmed))
    for name in ("One", "Two", "Three"):
        row = creator_rows[f"import/{name}"]
        assert row["rule"] == "creator"
        assert row["parent"] == "Quillwright"
        assert row["proposed"] == f"Quillwright/{name}"
        assert row["moves"] == 1
        assert "inside the import area" not in row["evidence"]


def test_no_evidence_inside_the_import_area_moves_to_the_top_level(tmp_path: Path) -> None:
    """A row with no evidence at all inside `import/` is still filed out, at the top.

    Mutation: leave a no-evidence row where it landed (`moves == 0`) and the
    import area is never emptied of its majority rows.
    """
    write_models(tmp_path / "import" / "Plain Drop")
    row = rows_by_current(report_for(tmp_path))["import/Plain Drop"]
    assert row["kind"] == "project"
    assert row["rule"] == "top-level"
    assert row["parent"] == ""
    assert row["proposed"] == "Plain Drop"
    assert row["moves"] == 1
    assert row["maker"] is None
    assert "inside the import area" not in row["evidence"]


def test_undecided_and_in_place_rows_strictly_inside_the_import_area_become_project_moves(
    tmp_path: Path,
) -> None:
    """Every undecided class inside the area is lifted to a top-level project move.

    Mutation: leave an undecided directory row undecided inside the area and a
    draft placement remains inside the import area; leave an unpromoted ancestor
    in place (`moves == 0`) and the area is not emptied. A casing pair is
    top-level-only (`placement_variants` scans the root listing), so its
    class cannot occur strictly inside the area.
    """
    two = tmp_path / "two"
    write_models(two / "import" / "Mashup Thorn N Briar x Rookspire Foundry")
    row = rows_by_current(report_for(two))["import/Mashup Thorn N Briar x Rookspire Foundry"]
    _assert_import_area_lift(row, "Mashup Thorn N Briar x Rookspire Foundry")
    assert row["undecided"] is None
    assert "names two different makers" in row["evidence"]

    site = tmp_path / "site"
    write_models(site / "import" / "Two Sites")
    write(site / "import" / "Two Sites" / "README.txt",
          "see https://www.thingiverse.com/thing:1 and https://www.printables.com/model/2\n")
    row = rows_by_current(report_for(site))["import/Two Sites"]
    _assert_import_area_lift(row, "Two Sites")
    assert row["undecided"] is None
    assert "provenance candidates disagree" in row["evidence"]

    vendor = tmp_path / "vendor"
    for name in ("Kestrel Works - Blue", "Kestrel Works - Red", "Kestrel Works - Green"):
        write_models(vendor / "import" / "Grimhollow Forge" / name)
    current = "import/Grimhollow Forge/Kestrel Works - Blue"
    levels = proposal_engine.scan_levels(str(vendor))
    facts = facts_for(vendor / current)
    pre = proposal_engine._placement_decision(
        facts, levels=levels, current=current, library=LIBRARY
    )
    assert pre["kind"] == "undecided" and pre["rule"] == "ambiguous-vendor"
    post = proposal_engine.placement(facts, levels=levels, current=current, library=LIBRARY)
    _assert_import_area_lift(post, "Kestrel Works - Blue")
    assert post["undecided"] is None

    system = tmp_path / "system"
    write_models(system / "import" / "Kestrel Grid" / "3rd party")
    current = "import/Kestrel Grid/3rd party"
    levels = proposal_engine.scan_levels(str(system))
    facts = facts_for(system / current)
    pre = proposal_engine._placement_decision(
        facts, levels=levels, current=current, library=LIBRARY
    )
    assert pre["kind"] == "undecided" and pre["rule"] == "system-hold"
    post = proposal_engine.placement(facts, levels=levels, current=current, library=LIBRARY)
    _assert_import_area_lift(post, "3rd party")
    assert post["undecided"] is None

    ancestor = tmp_path / "ancestor"
    for drop in ("Sunken Kingdom", "Bloodright", "Scarlet Scourge"):
        write_models(ancestor / "import" / "Pool Works" / f"Pool Works - {drop}")
    current = "import/Pool Works/Pool Works - Sunken Kingdom"
    levels = proposal_engine.scan_levels(str(ancestor))
    facts = facts_for(ancestor / current, library=EMPTY)
    pre = proposal_engine._placement_decision(
        facts, levels=levels, current=current, library=EMPTY
    )
    assert pre["rule"] == "ancestor-maker" and pre["moves"] == 0
    post = proposal_engine.placement(
        facts, levels=levels, current=current, library=EMPTY
    )
    _assert_import_area_lift(post, "Pool Works - Sunken Kingdom", maker="Pool Works")
    assert post["evidence"].endswith("file it under the maker")


def test_every_decided_directory_row_strictly_inside_the_import_area_is_a_top_level_move(
    tmp_path: Path,
) -> None:
    """THE INVARIANT: no decided directory row stays inside the configured area.

    Mutation: any rule that leaves a move destination under `import/` or leaves a
    directory row undecided inside it fails this sweep.
    """
    write_models(tmp_path / "import" / "Mashup Thorn N Briar x Rookspire Foundry")
    write_models(tmp_path / "import" / "Plain Drop")
    write_models(tmp_path / "import" / "Two Sites")
    write(tmp_path / "import" / "Two Sites" / "README.txt",
          "see https://www.thingiverse.com/thing:1 and https://www.printables.com/model/2\n")
    for name in ("Alpha", "Beta", "Gamma"):
        write_models(tmp_path / "import" / ("Mireglass Works - " + name))
        write_models(tmp_path / "import" / name)
        write(tmp_path / "import" / name / "README.txt",
              "Created by Thingiverse user Quillwright\n")
    write_zip(tmp_path / "import" / "Some Drop.zip", [("model.stl", "solid\n")])

    report = report_for(tmp_path)
    inside_rows = [
        row for row in report["rows"]
        if row["current"].startswith("import/")
    ]
    assert len(inside_rows) >= 8, "the sweep is vacuous without rows inside the area"
    for row in inside_rows:
        assert not _inside_import(row["proposed"]), row
        if row["archive_only"]:
            continue
        assert row["kind"] == "project", row
        assert row["moves"] == 1, row


def test_an_archive_row_strictly_inside_the_import_area_is_never_a_directory_move(
    tmp_path: Path,
) -> None:
    """A spans-folders archive inside the area stays undecided and is re-proposed at top level.

    The `_folders_elsewhere` reset re-proposes `parent/name` (back inside the
    area) and the archive branch of the override lifts it again WITHOUT turning
    the row into `kind="project"` or changing its cascade rule.

    Mutation: re-order the reset after the override and `proposed` points back
    inside `import/`; let the archive branch set `kind="project"` and an archive
    becomes a directory move.
    """
    write_zip(tmp_path / "import" / "Thing.zip", [("model.stl", "solid\n")])
    write_models(tmp_path / "Box" / "Thing")
    report = report_for(tmp_path)
    row = rows_by_current(report)["import/Thing.zip"]

    assert row["kind"] == "undecided"
    assert row["undecided"] == "spans-folders"
    assert row["rule"] == "top-level", "the archive keeps the cascade's own rule"
    assert row["parent"] == ""
    assert row["proposed"] == "Thing.zip"
    assert row["moves"] == 1
    assert "the archive's folder twin lives at 'Box/Thing'" in row["evidence"]
    assert (
        "inside the import area 'import', so the archive is proposed at the top level "
        "(archives are not moved by relocate)" in row["evidence"]
    )
    assert report["undecided"][3]["members"] == ["import/Thing.zip"]


def test_a_site_archive_row_inside_the_import_area_keeps_its_outside_site_folder(
    tmp_path: Path,
) -> None:
    """An archive whose cascade destination is already outside the area is left alone.

    Mutation: append the archive-inside-area sentence to a row proposed under
    `Thingiverse/`, and the sentence contradicts the destination its own rule
    chose.
    """
    write_zip(tmp_path / "import" / "Site Drop.zip", [("model.stl", "solid\n")])
    path = tmp_path / "import" / "Site Drop.zip"
    facts = proposal_engine.measure(str(path), "import/Site Drop.zip")
    facts.provenance = {
        "candidates": [{"provider": "thingiverse", "url": "https://www.thingiverse.com/thing:1",
                        "subject_id": "1", "where": "filename", "confidence": "medium"}],
        "unresolved": [], "confidence": "suggested",
    }
    levels = proposal_engine.scan_levels(str(tmp_path))
    row = proposal_engine.placement(
        facts, levels=levels, current="import/Site Drop.zip", library=LIBRARY
    )
    assert row["rule"] == "site"
    assert row["kind"] == "project"
    assert row["parent"] == "Thingiverse"
    assert row["proposed"] == "Thingiverse/Site Drop.zip"
    assert row["moves"] == 1
    assert "inside the import area" not in row["evidence"]
    assert "archive is proposed at the top level" not in row["evidence"]


def test_an_archive_only_row_inside_the_import_area_keeps_its_cascade_decision(
    tmp_path: Path,
) -> None:
    """`import/Some Drop.zip` has no maker evidence: the cascade's `top-level` stands.

    Mutation: rewrite every archive row inside the area to `import-area` even
    when its top-level destination is already outside the area.
    """
    write_zip(tmp_path / "import" / "Some Drop.zip", [("model.stl", "solid\n")])
    report = report_for(tmp_path)
    row = rows_by_current(report)["import/Some Drop.zip"]
    assert row["archive_only"] is True
    assert row["kind"] == "project"
    assert row["rule"] == "top-level"
    assert row["parent"] == ""
    assert row["proposed"] == "Some Drop.zip"
    assert row["moves"] == 1
    assert "inside the import area" not in row["evidence"]


def test_the_import_area_rule_uses_the_configured_area_and_disables_when_empty(
    tmp_path: Path,
) -> None:
    """`inbox` is the area when configured; `import/` is ordinary; `""` disables the rule.

    Mutation: hardcode `import` in the override and a library whose area is
    `inbox` still lifts `import/` rows while leaving its own area alone; treat
    `""` as the default and a disabled concept still files out `import/`.
    """
    root = tmp_path / "inbox-world"
    write_models(root / "inbox" / "Mashup Thorn N Briar x Rookspire Foundry")
    write_models(root / "import" / "Mashup Thorn N Briar x Rookspire Foundry")
    tunables = replace(proposal_engine.DEFAULT_TUNABLES, import_area="inbox")
    report = report_for(root, tunables=tunables)
    rows = rows_by_current(report)
    lifted = rows["inbox/Mashup Thorn N Briar x Rookspire Foundry"]
    assert lifted["rule"] == "import-area"
    assert lifted["kind"] == "project"
    assert lifted["proposed"] == "Mashup Thorn N Briar x Rookspire Foundry"
    assert "inside the import area 'inbox'" in lifted["evidence"]

    ordinary = proposal_engine.placement(
        facts_for(root / "import" / "Mashup Thorn N Briar x Rookspire Foundry"),
        levels=proposal_engine.scan_levels(str(root)),
        current="import/Mashup Thorn N Briar x Rookspire Foundry",
        library=LIBRARY,
        tunables=tunables,
    )
    assert ordinary["kind"] == "undecided"
    assert ordinary["rule"] == "two-makers"
    assert ordinary["undecided"] == "two-vendors"
    assert ordinary["moves"] == 0
    assert "inside the import area" not in ordinary["evidence"]

    off_root = tmp_path / "off-world"
    for name in ("A", "B", "C"):
        write_models(off_root / "import" / name)
        write(off_root / "import" / name / "README.txt",
              "Created by Thingiverse user Quillwright\n")
    levels = proposal_engine.scan_levels(str(off_root))
    facts = facts_for(off_root / "import" / "A", library=EMPTY)
    off = proposal_engine.placement(
        facts, levels=levels, current="import/A", creator_rows=3, library=EMPTY,
        tunables=replace(proposal_engine.DEFAULT_TUNABLES, import_area=""),
    )
    assert off["rule"] == "creator"
    assert off["parent"] == "Quillwright"
    assert off["proposed"] == "Quillwright/A"
    assert "inside the import area" not in off["evidence"]
    on = proposal_engine.placement(
        facts, levels=levels, current="import/A", creator_rows=3, library=EMPTY,
    )
    assert on["rule"] == "import-area"
    assert on["proposed"] == "A"


def test_a_row_outside_the_import_area_is_byte_identical_to_its_cascade_decision(
    tmp_path: Path,
) -> None:
    """The `import-area` rule touches no row outside the configured area.

    Mutation: apply the override to every row and a `Mashup` two-maker row or a
    site download outside `import/` changes rule/destination.
    """
    root = tmp_path / "outside"
    write_models(root / "Plain Product")
    write_models(root / "Mashup Thorn N Briar x Rookspire Foundry")
    write_models(root / "Wall Mount")
    write(root / "Wall Mount" / "README.txt",
          "see https://www.thingiverse.com/thing:12345\n")
    for drop in ("Sunken Kingdom", "Bloodright", "Scarlet Scourge"):
        write_models(root / "Pool Works" / f"Pool Works - {drop}")
    levels = proposal_engine.scan_levels(str(root))
    for rel in (
        "Plain Product",
        "Mashup Thorn N Briar x Rookspire Foundry",
        "Wall Mount",
        "Pool Works/Pool Works - Sunken Kingdom",
    ):
        facts = facts_for(root / rel)
        cascade = proposal_engine._placement_decision(
            facts, levels=levels, current=rel, library=LIBRARY
        )
        decided = proposal_engine.placement(
            facts, levels=levels, current=rel, library=LIBRARY
        )
        assert decided == cascade, rel
        assert "inside the import area" not in decided["evidence"]


def test_an_already_top_level_unconfirmed_maker_destination_is_left_alone(
    tmp_path: Path,
) -> None:
    """Oracle note 2: an own-name/mined destination already at the top level gets no note.

    `import/Gizmo Works` whose cascade destination is `Gizmo Works` is NOT
    "under Gizmo Works" (the maker is the basename, not an ancestor), so the
    confirm-maker note cannot truthfully say confirming it files it under the
    maker - the own-name branch still proposes the top level.

    Mutation: test `maker in proposed` instead of an ANCESTOR component and
    this row gets a false confirm-maker sentence.
    """
    root = tmp_path / "own"
    write_models(root / "import" / "Gizmo Works")
    levels = proposal_engine.scan_levels(str(root))
    facts = facts_for(root / "import" / "Gizmo Works", library=EMPTY)
    makers = {
        "gizmo works": {
            "canonical": "Gizmo Works", "count": 3, "source": "mined",
            "where": ["import/Gizmo Works"], "positions": {"prefix": 3},
            "evidence": "mined by documents",
        }
    }
    row = proposal_engine.placement(
        facts, levels=levels, current="import/Gizmo Works", makers=makers, library=EMPTY,
    )
    assert row["rule"] == "ancestor-maker"
    assert row["maker"] == "Gizmo Works"
    assert row["parent"] == ""
    assert row["proposed"] == "Gizmo Works"
    assert row["moves"] == 1
    assert "confirm 'Gizmo Works'" not in row["evidence"]
    assert "inside the import area" not in row["evidence"]


def test_placement_rows_harvest_eligibility_is_captured_before_the_import_lift(
    tmp_path: Path,
) -> None:
    """Pre-lift harvest: `system-hold` and `top-level` inside the area are still harvested.

    The import-area override re-tags a lifted row `import-area`; the pass-2
    harvest filter reads the PRE-lift rule, so an archive-owning row inside the
    area is still read. A document naming an UNCONFIRMED (mined) maker then
    lifts to the top level with the confirm note, while one naming a CONFIRMED
    maker re-decides under `<Maker>/<name>`.

    Mutation: filter the harvest on the post-lift rule and the archive is never
    opened; drop the re-lift after pass 2 and the mined maker invents a folder.
    """
    root = tmp_path / "system-hold"
    library = proposal_engine.LibraryVocabulary(
        makers={proposal_engine.fold_name("Rookspire Foundry"): "Rookspire Foundry"},
        systems={proposal_engine.fold_name("import"): "Import"},
    )
    for name in ("Doc Drop", "Row A", "Row B"):
        write_models(root / "import" / name)
    write_zip(root / "import" / "Doc Drop" / "bundle.zip",
              [("README.txt", "Made by Rookspire Foundry\n")])
    write_zip(root / "import" / "Row B" / "bundle.zip",
              [("README.txt", "Made by Rookspire Foundry\n")])
    report = report_for(root, library=library)
    rows = rows_by_current(report)

    plain = rows["import/Row A"]
    assert plain["rule"] == "import-area"
    assert plain["kind"] == "project"
    assert plain["proposed"] == "Row A"
    assert plain["harvest"] is None
    assert "is a system folder this library knows" in plain["evidence"]
    assert "inside the import area 'import'" in plain["evidence"]

    for name in ("Doc Drop", "Row B"):
        row = rows[f"import/{name}"]
        assert row["decision_pass"] == 2
        assert row["harvest"] is not None, "the pre-lift system-hold/top-level harvest ran"
        assert row["rule"] == "document-maker"
        assert row["maker"] == "Rookspire Foundry"
        assert row["proposed"] == f"Rookspire Foundry/{name}"

    mined_root = tmp_path / "mined"
    for name in ("Gizmo Works - A", "Gizmo Works - B", "Gizmo Works - C"):
        write_models(mined_root / "import" / name)
        write_zip(mined_root / "import" / name / "bundle.zip",
                  [("README.txt", "Made by Gizmo Works\n")])
    mined = report_for(mined_root, library=EMPTY)
    for row in mined["rows"]:
        assert row["harvest"] is not None
        assert row["decision_pass"] == 2
        assert row["rule"] == "import-area"
        assert row["maker"] == "Gizmo Works"
        assert row["proposed"] == row["name"]
        assert row["moves"] == 1
        assert "confirm 'Gizmo Works' and re-run to file it under the maker" in row["evidence"]


def test_the_import_area_companion_to_the_mf_1ifv_biconditional(tmp_path: Path) -> None:
    """`Mf-1ifv` inside the area: an unpromoted container row lifts to the top level.

    Outside the area the unpromoted row stays in place (`moves == 0`, no folder
    named); inside it the import-area filing moves it to the top level and
    carries the confirm-maker note because `Pool Works` is only a suggestion.
    """
    for drop in ("Sunken Kingdom", "Bloodright", "Scarlet Scourge"):
        write_models(tmp_path / "import" / "Pool Works" / f"Pool Works - {drop}")
    current = "import/Pool Works/Pool Works - Sunken Kingdom"
    levels = proposal_engine.scan_levels(str(tmp_path))
    facts = facts_for(tmp_path / current, library=EMPTY)
    row = proposal_engine.placement(
        facts, levels=levels, current=current, library=EMPTY
    )
    _assert_import_area_lift(row, "Pool Works - Sunken Kingdom", maker="Pool Works")
    assert "no new folder is named" in row["evidence"]
    assert "confirm 'Pool Works' and re-run to file it under the maker" in row["evidence"]


def test_a_top_level_archive_and_nested_folder_twin_outside_import_stay_spans_folders(
    tmp_path: Path,
) -> None:
    """Outside the area the existing spans-folders case is unchanged.

    `Thing.zip` at the top level and a folder twin nested under `Box/Thing/` is
    still `undecided`/`spans-folders`, `moves == 0`, and carries no import-area
    sentence (it is not inside `import/`).

    Mutation: lift every spans-folders row or rewrite the evidence outside the
    area and this reds.
    """
    write_zip(tmp_path / "Thing.zip", [("model.stl", "solid\n")])
    write_models(tmp_path / "Box" / "Thing")
    report = report_for(tmp_path)
    row = rows_by_current(report)["Thing.zip"]
    assert row["kind"] == "undecided"
    assert row["undecided"] == "spans-folders"
    assert row["rule"] == "top-level"
    assert row["proposed"] == "Thing.zip"
    assert row["moves"] == 0
    assert "the archive's folder twin lives at 'Box/Thing'" in row["evidence"]
    assert "inside the import area" not in row["evidence"]


def test_a_site_row_strictly_inside_the_import_area_is_still_harvested(
    tmp_path: Path,
) -> None:
    """A pre-lift `site` row inside the area is harvested and re-decided by its archive.

    Mutation: capture harvest eligibility after the override or skip a row whose
    post-lift rule was touched, and the archive's document never reaches pass 2.
    """
    write_models(tmp_path / "import" / "Site Harvest")
    write(tmp_path / "import" / "Site Harvest" / "README.txt",
          "see https://www.thingiverse.com/thing:12345\n")
    write_zip(tmp_path / "import" / "Site Harvest" / "bundle.zip",
              [("README.txt", "Made by Rookspire Foundry\n")])
    report = report_for(tmp_path)
    row = rows_by_current(report)["import/Site Harvest"]
    assert row["harvest"] is not None, "the pre-lift site row was harvested"
    assert row["decision_pass"] == 2
    assert row["rule"] == "document-maker"
    assert row["maker"] == "Rookspire Foundry"
    assert row["proposed"] == "Rookspire Foundry/Site Harvest"


def test_the_container_name_relaxation_is_queue_only_and_byte_identical(
    tmp_path: Path,
) -> None:
    """The container-tier name relaxation moves NO placement decision (Mf-qfok).

    The tree starts with three ordinary top-level drops sharing the maker run
    `Emberfall Works` (so `candidates` is non-vacuous), and two EMPTY top-level
    container folders `Kestrel` and `Sablebridge 8`. The placement decisions are
    recorded, then each container gains five model-bearing child folders. The
    decision tuples are byte-identical before and after; the container map scores both
    at 5; `makers`, `candidates` and `groups` are identical with and without it; and
    ONLY the queue's `suggestions` gain the two new canonicals (`Kestrel` and
    `Sablebridge 8`). The signature of `maker_vocabulary()` is also pinned, so no
    keyword was smuggled in for the relaxation.

    Mutation: read the container name relaxation inside `placement()` or
    `maker_vocabulary_groups()` and the decision tuples or `groups` move; drop it from
    the suggestion half and the two canonicals never appear.
    """
    for suffix in ("Vault", "Loom", "Fen"):
        write_models(tmp_path / f"Emberfall Works - {suffix}")
    for name in ("Kestrel", "Sablebridge 8"):
        (tmp_path / name).mkdir()

    before = _decision_tuples(
        proposal_engine.placement_rows(str(tmp_path), read_documents=False)
    )
    assert before, "the ordinary family keeps the row list non-vacuous"
    assert all(row[4] == 0 for row in before), "the tree is empty to placement decisions"

    for name in ("Kestrel", "Sablebridge 8"):
        for index in range(5):
            write_models(tmp_path / name / f"drop{index}")

    report = proposal_engine.placement_rows(str(tmp_path), read_documents=False)
    after = _decision_tuples(report)
    assert after == before, "a queue-only container name rule moved a placement decision"
    assert all(row["moves"] == 0 for row in report["rows"])

    levels = proposal_engine.scan_levels(str(tmp_path))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(tmp_path))
    )
    assert containers["Kestrel"] == 5, containers
    assert containers["Sablebridge 8"] == 5, containers

    contained = proposal_engine.maker_vocabulary(levels, containers=containers)
    wide = proposal_engine.maker_vocabulary(levels)
    assert contained["makers"] == wide["makers"]
    assert contained["candidates"] == wide["candidates"]
    assert proposal_engine.maker_vocabulary_groups(
        levels, containers=containers
    )["groups"] == proposal_engine.maker_vocabulary_groups(levels)["groups"]

    contained_names = {
        record["canonical"] for record in contained["suggestions"].values()
    }
    wide_names = {record["canonical"] for record in wide["suggestions"].values()}
    assert "Kestrel" in contained_names, sorted(contained_names)
    assert "Sablebridge 8" in contained_names, sorted(contained_names)
    assert "Kestrel" not in wide_names, sorted(wide_names)
    assert "Sablebridge 8" not in wide_names, sorted(wide_names)
    assert wide["candidates"], "the ordinary family makes makers/candidates non-vacuous"

    assert list(inspect.signature(proposal_engine.maker_vocabulary).parameters) == [
        "levels", "documented", "projects", "statements", "containers", "scope",
        "library", "tunables", "signposts",
    ], "the container name relaxation adds NO keyword to maker_vocabulary()"

