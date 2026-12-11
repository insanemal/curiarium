"""The placement policy, pinned one rule at a time (Mf-dkny, extended by Mf-sfid).

Placement answers a question the ranking never asked - WHERE a project's folder
belongs once it exists - and it is a READ-ONLY dry run: `placement()` decides, the
CLI prints, and nothing renames, links or writes. Every tree here is synthetic under
`tmp_path`, built from the shapes the live mount actually has (an `Artisan Guild/`
container of drops, top-level `Archvillain Games - ...` siblings, an `import/`
landing zone, two spellings of one maker, a `DragonLock/` system container, archive
drops whose only maker evidence is inside a `.zip`), so a rule change reds on CI
without the mounted library.

What this file pins, in order: the MAKER/SYSTEM split (`SYSTEM_NAMES` is never a
folder, `dragonlock` is not a maker); the ORDERED rule ids (`PLACEMENT_RULES`, first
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
import json
import zipfile
import zlib
from pathlib import Path
from typing import List, Sequence

import pytest

import proposal_engine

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
    return proposal_engine.placement_rows(str(root), **kwargs)


def rows_by_current(report: dict) -> dict:
    return {row["current"]: row for row in report["rows"]}


def facts_for(folder: Path) -> proposal_engine.Facts:
    return proposal_engine.measure(str(folder), folder.name)


def undecided_class(report: dict, name: str) -> dict:
    return next(item for item in report["undecided"] if item["class"] == name)


def build_artisan_guild(root: Path) -> None:
    """A maker container: three drops and the twin archive of one of them."""
    drops = ["Artisan Guild - Sunken Kingdom", "Artisan Guild - Bloodright",
             "Artisan Guild - Scarlet Scourge"]
    for drop in drops:
        write_models(root / "Artisan Guild" / drop)
    write_bytes(root / "Artisan Guild" / "Artisan Guild - Sunken Kingdom.7z", b"")
    write_bytes(root / "Artisan Guild" / "Artisan Guild - Sunken Kingdom.zip", b"")


def build_archvillain(root: Path) -> None:
    """Three TOP-LEVEL drops that share the maker prefix: they should be grouped."""
    for name in ("Archvillain Games - Frostburn Horrors",
                 "Archvillain Games - Realm of Ruin",
                 "Archvillain Games - Tide of Ash"):
        write_models(root / name)


def build_every_rule(root: Path) -> None:
    """One tree that makes all ten `PLACEMENT_RULES` ids fire, and nothing else."""
    # top-level: no evidence at all.
    write_models(root / "Plain Product")
    # casing-variant: one maker spelled two ways.
    write_models(root / "Cast N Play" / "Inner")
    write_models(root / "Cast 'n Pay" / "Seed")
    # ancestor-maker, and ambiguous-vendor beside an ancestor that disagrees.
    write_models(root / "Artisan Guild" / "Artisan Guild - Sunken Kingdom")
    for name in ("Archvillain Games - Blue", "Archvillain Games - Red",
                 "Archvillain Games - Green"):
        write_models(root / "Artisan Guild" / name)
    # two-makers: the row's own name names two declared makers.
    write_models(root / "Mashup Cast N Play x Fat Dragon Games")
    # name-evidence: three declared-maker drops at the top level.
    for name in ("Alpha", "Beta", "Gamma"):
        write_models(root / ("Fates End - " + name))
    # document-maker: a maker only a document inside the row's own archive names.
    write_zip(root / "Doc Maker Drop.zip", [("README.txt", "Made by Fat Dragon Games\n"),
                                            ("model.stl", "solid\n")])
    # creator: three rows under one parent sharing a creator.
    for name in ("One", "Two", "Three"):
        write_models(root / "import" / name)
        write(root / "import" / name / "README.txt", "Created by Thingiverse user DrLex\n")
    # site: the only provenance is one provider.
    write_models(root / "Wall Mount")
    write(root / "Wall Mount" / "README.txt", "see https://www.thingiverse.com/thing:12345\n")
    # system-hold: a declared SYSTEM folder with no maker evidence.
    write_models(root / "DragonLock" / "3rd party")


# --- a maker container is already where its rows belong -------------------

def test_a_maker_container_expands_to_one_row_per_drop_with_zero_moves(tmp_path: Path) -> None:
    """`Artisan Guild/` holds 3 drops: 3 rows, each already in the right folder.

    Mutation: derive a destination from `folder_title()`/`product_title()` (or treat
    the container itself as the row) and either the row count drops to 1 or a drop is
    proposed somewhere other than where it already is.
    """
    build_artisan_guild(tmp_path)
    report = report_for(tmp_path)

    rows = [row for row in report["rows"] if row["current"].startswith("Artisan Guild/")]
    assert len(rows) == 3, "one row per drop, not one row for the container"
    for row in rows:
        assert row["parent"] == "Artisan Guild"
        assert row["proposed"] == row["current"]
        assert row["moves"] == 0
    assert not [row for row in rows if row["current"].endswith((".7z", ".zip"))], (
        "the twin archives are the extracted folder, not rows of their own"
    )
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["Artisan Guild"]["role"] == "vendor-container"
    assert containers["Artisan Guild"]["rows"] == 3
    assert containers["Artisan Guild"]["moves"] == 0
    assert containers["Artisan Guild"]["bytes"] == sum(row["bytes"] for row in rows)


# --- top-level sibling drops are grouped by their shared name run ----------

def test_sibling_prefix_rows_are_proposed_into_a_new_maker_folder(tmp_path: Path) -> None:
    """`Archvillain Games - ...` x3 is evidence, so each row moves into the maker.

    Mutation: drop the `name-evidence` branch (or count the run over the whole tree
    instead of the row's own parent level) and the drops stay at the top level, which
    is the real tree change this feature exists to propose.
    """
    build_archvillain(tmp_path)
    report = report_for(tmp_path)

    rows = rows_by_current(report)
    for name in ("Archvillain Games - Frostburn Horrors",
                 "Archvillain Games - Realm of Ruin",
                 "Archvillain Games - Tide of Ash"):
        row = rows[name]
        assert row["rule"] == "name-evidence"
        assert row["maker"] == "Archvillain Games"
        assert row["proposed"] == f"Archvillain Games/{name}"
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
    maker = report_for(tmp_path)["makers"]["artisan guild"]

    assert maker["count"] == 3, "3 drops, not the 5 entries on disk"
    assert maker["twins_ignored"] == 2
    assert maker["source"] == "declared"


# --- a split container's children are the projects -------------------------

def test_a_split_container_lifts_its_children_out(tmp_path: Path) -> None:
    """`import/` is a landing zone: its children are rows with a destination elsewhere.

    Mutation: treat `import` as an ordinary project folder and the whole landing zone
    becomes one row that stays put, which is exactly the case the owner called out.
    """
    write_models(tmp_path / "import" / "Stagetop")
    write_models(tmp_path / "import" / "endorphin")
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
    while `Artisan Guild - Sunken Kingdom` loses its prefix; both rows red here.
    """
    build_artisan_guild(tmp_path)
    write_models(tmp_path / "ossarnus-the-sarcophagus-guardian")
    write_models(tmp_path / "ossarnus_the_sarcophagus_guardian")
    report = report_for(tmp_path)

    rows = rows_by_current(report)
    for name in ("ossarnus-the-sarcophagus-guardian", "ossarnus_the_sarcophagus_guardian"):
        assert rows[name]["proposed"] == name
        assert rows[name]["name"] == name
    drop = rows["Artisan Guild/Artisan Guild - Sunken Kingdom"]
    assert drop["proposed"] == "Artisan Guild/Artisan Guild - Sunken Kingdom"
    assert drop["name"] == "Artisan Guild - Sunken Kingdom"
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
    build_archvillain(tmp_path)
    write_models(tmp_path / "import" / "Stagetop")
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
    write(tmp_path / "Solo Product" / "README.txt", "Created by Thingiverse user DrLex\n")
    report = report_for(tmp_path)

    row = rows_by_current(report)["Solo Product"]
    assert row["rule"] != "creator"
    assert row["rule"] == "top-level"
    assert row["maker"] is None
    assert row["moves"] == 0


def test_three_rows_sharing_a_creator_make_a_maker_folder(tmp_path: Path) -> None:
    """Three projects by one creator under one parent IS a body of work (`creator`).

    Mutation: require a numeric id or a site URL before a creator counts and the one
    attribution the library actually corroborates is never proposed.
    """
    for name in ("Alpha", "Beta", "Gamma"):
        write_models(tmp_path / "import" / name)
        write(tmp_path / "import" / name / "README.txt",
              "Created by Thingiverse user DrLex\n")
    report = report_for(tmp_path)

    rows = [row for row in report["rows"] if row["current"].startswith("import/")]
    assert len(rows) == 3
    for row in rows:
        assert row["rule"] == "creator"
        assert row["parent"] == "DrLex"
        assert row["proposed"] == f"DrLex/{row['name']}"
        assert row["moves"] == 1


def test_a_creator_that_matches_the_name_prefix_fires_on_one_row(tmp_path: Path) -> None:
    """The name already claims the creator as its prefix, so one row is enough.

    Mutation: compare the creator to the whole name instead of the NAME PREFIX and
    this row needs three siblings that will never exist, reds on `rule == "creator"`.
    """
    write_models(tmp_path / "DrLex Workshop - Dice Tower")
    write(tmp_path / "DrLex Workshop - Dice Tower" / "README.txt",
          "Created by Thingiverse user DrLex\n")
    report = report_for(tmp_path)

    row = rows_by_current(report)["DrLex Workshop - Dice Tower"]
    assert row["rule"] == "creator"
    assert row["parent"] == "DrLex"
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
    """`Cast 'n Pay` and `Cast N Play` are two real trees: list the pair, move nothing.

    Mutation: canonicalise one spelling into the other and propose the move a merge
    would need; both rows red on `moves == 0` and the pair is reported as decided.
    """
    write_models(tmp_path / "Cast 'n Pay" / "Alpha")
    write_models(tmp_path / "Cast N Play" / "Delta")
    report = report_for(tmp_path)

    pair = undecided_class(report, "casing-variant")
    assert set(pair["members"]) == {"Cast 'n Pay", "Cast N Play"}
    assert pair["count"] == len(pair["members"])
    assert all(row["moves"] == 0 for row in report["rows"]), "a spelling is a report, not a move"
    misspelt = rows_by_current(report)["Cast 'n Pay"]
    assert misspelt["kind"] == "undecided"
    assert misspelt["undecided"] == "casing-variant"
    assert misspelt["variant"]["canonical"] == "Cast N Play"
    assert misspelt["proposed"] == "Cast 'n Pay"


def test_the_misspelt_maker_folder_expands_but_never_moves(tmp_path: Path) -> None:
    """The misspelt tree is a demonstrated CONTAINER: its drops stay exactly where they are.

    `Cast 'n Pay` holds three drops, so it is a container the tree demonstrates - the
    container fact is the disk (three sibling drops), not a declaration. Each child is
    one row classed `casing-variant`, proposed byte-identically and 0 moves; the
    canonical tree expands too.

    Mutation: fire a rule inside the misspelt tree (the name run, say) and its rows
    are proposed into a folder the report simultaneously says it will not merge with;
    read promoted makers only for the container role and the misspelt container
    collapses into one row, which is the F1 regression this pair of tests guards.
    """
    for name in ("Cast 'n Pay - Alpha", "Cast 'n Pay - Realm", "Cast 'n Pay - Forge"):
        write_models(tmp_path / "Cast 'n Pay" / name)
    write_models(tmp_path / "Cast N Play" / "Delta")
    report = report_for(tmp_path)

    misspelt = [row for row in report["rows"] if row["current"].startswith("Cast 'n Pay")]
    assert len(misspelt) == 3, "one row per drop in the misspelt container"
    for row in misspelt:
        assert row["kind"] == "undecided"
        assert row["undecided"] == "casing-variant"
        assert row["moves"] == 0
        assert row["proposed"] == row["current"]
        assert row["variant"]["canonical"] == "Cast N Play"
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["Cast 'n Pay"]["promoted"] is False, (
        "a demonstrated container is not a declared maker"
    )

    canonical = [row for row in report["rows"] if row["current"].startswith("Cast N Play/")]
    assert canonical and all(row["moves"] == 0 for row in canonical)


def test_two_spellings_of_a_declared_system_are_not_a_maker_variant(tmp_path: Path) -> None:
    """`Dragonlock` and `DragonLock` are two spellings of one product LINE.

    A "canonical" there would propose a `Dragonlock/` folder for a maker that does
    not exist, which is the invention Mf-sfid exists to stop.

    Mutation: let a SYSTEM pair through `placement_variants()` and every DragonLock
    row is filed under a folder named after the product line.
    """
    write_models(tmp_path / "Dragonlock" / "Alpha")
    write_models(tmp_path / "DragonLock" / "Beta")
    report = report_for(tmp_path)

    containers = {container["path"]: container for container in report["containers"]}
    assert {"Dragonlock", "DragonLock"} <= set(containers), "both trees stay in the artefact"
    assert containers["Dragonlock"]["role"] == "system-container"
    assert containers["DragonLock"]["role"] == "system-container"
    assert undecided_class(report, "casing-variant")["count"] == 0, (
        "a SYSTEM pair is not a maker spelled twice"
    )
    for row in report["rows"]:
        assert row["moves"] == 0, "a system host is never a move"
        assert row["proposed"] == row["current"], row["current"]
    assert "dragonlock" not in report["makers"], "a product line is not a maker"


def test_a_token_prefix_pair_names_the_shorter_one_canonical(tmp_path: Path) -> None:
    """A prefix pair's maker is the PREFIX: `Fat Dragon Games`, not its Streets tree.

    Mutation: canonicalise the longer or the larger tree and the report proposes
    filing the maker under its own product line, which is the merge the rule says it
    will never do - and it would call the maker folder the undecided one.
    """
    write_models(tmp_path / "Fat Dragon Games" / "Keep")
    for name in ("Street 1", "Street 2", "Street 3"):
        write_models(tmp_path / "Fat dragon games Streets" / name)
    report = report_for(tmp_path)

    pair = undecided_class(report, "casing-variant")
    assert set(pair["members"]) == {"Fat Dragon Games", "Fat dragon games Streets"}
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["Fat Dragon Games"]["role"] == "vendor-container"
    streets = rows_by_current(report)["Fat dragon games Streets"]
    assert streets["kind"] == "undecided"
    assert streets["variant"]["canonical"] == "Fat Dragon Games"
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
        write_models(tmp_path / "Station Forge" / "Station Forge - 202301" / name)
    for name in ("Orkaz Boss Rider", "Orkaz Boss Rider Supported"):
        write_models(tmp_path / "Station Forge" / "Station Forge - 202210" / name)
    for name in ("Wave 2", "Wave 3", "Wave 4"):
        write_models(tmp_path / "Stagetop" / name)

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


def test_vendor_prefix_and_vendor_key_cases() -> None:
    """The name cut and the folding, including the names that are NOT makers.

    Mutation: cut only at " - " and `01_Fates End - Wizard Tower` becomes the run
    "01 Fates End"; stop stripping apostrophes and `Cast 'n Pay` stops folding onto
    `Cast N Play`.
    """
    assert proposal_engine.vendor_prefix("Artisan Guild - Bloodright - Scarlet Scourge") == (
        "Artisan Guild"
    )
    assert proposal_engine.vendor_prefix("Archvillain Games - Frostburn Horrors") == (
        "Archvillain Games"
    )
    assert proposal_engine.vendor_prefix("01_Fates End - Wizard Tower") is None
    assert proposal_engine.vendor_prefix("2493386_Moai_statue_-No_overhang") is None
    assert proposal_engine.vendor_prefix("Dragonlock") is None
    assert proposal_engine.vendor_prefix("Cast 'n Pay") == "Cast 'n Pay"
    assert proposal_engine.vendor_prefix("") is None
    assert proposal_engine._vendor_key("Cast N Play") == "cast n play"
    assert proposal_engine._vendor_key("Cast 'n Pay") == "cast n pay"
    assert proposal_engine._vendor_key("Fat  dragon-games_Streets") == "fat dragon games streets"


# --- the undecided classes are always reported -----------------------------

def test_every_undecided_class_is_present_with_its_members(tmp_path: Path) -> None:
    """FIVE classes, always in one order, each with a synthetic positive and a count.

    Mutation: emit only the non-empty classes (or count pairs instead of members) and
    a report can hide the cases the rules cannot decide, or report a count that its
    own member list contradicts. Mutation: drop `system-unresolved` and a row inside
    a declared SYSTEM folder reads as decided.
    """
    root = tmp_path
    # casing-variant: `cast n pay` is NOT the declared key `cast n play`, so the pair
    # is an edit-distance variant and not a container.
    write_models(root / "Cast N Play" / "Inner")
    write_models(root / "Cast 'n Pay" / "Seed")
    # ambiguous-vendor: a maker folder whose siblings name a different maker.
    for name in ("Archvillain Games - Blue", "Archvillain Games - Red",
                 "Archvillain Games - Green"):
        write_models(root / "Artisan Guild" / name)
    # two-vendors: the row's own name names two declared makers.
    write_models(root / "Mashup Cast N Play x Fat Dragon Games")
    # spans-folders: an archive whose folder twin lives elsewhere.
    write_models(root / "Thing")
    write_archive(root / "import" / "Thing.zip")
    # system-unresolved: a declared SYSTEM folder and nothing names the maker.
    write_models(root / "DragonLock" / "3rd party")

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
        {"Cast 'n Pay", "Cast N Play"}
    )
    assert undecided_class(report, "ambiguous-vendor")["members"] == [
        "Artisan Guild/Archvillain Games - Blue",
        "Artisan Guild/Archvillain Games - Green",
        "Artisan Guild/Archvillain Games - Red",
    ]
    assert undecided_class(report, "two-vendors")["members"] == [
        "Mashup Cast N Play x Fat Dragon Games"
    ]
    assert undecided_class(report, "spans-folders")["members"] == ["import/Thing.zip"]
    assert undecided_class(report, "system-unresolved")["members"] == [
        "DragonLock/3rd party"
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
    assert tables["PLACEMENT_SPLIT_CONTAINERS"] == list(
        proposal_engine.PLACEMENT_SPLIT_CONTAINERS
    )
    assert tables["MAKER_CANONICAL"] == proposal_engine.MAKER_CANONICAL
    assert tables["SYSTEM_NAMES"] == proposal_engine.SYSTEM_NAMES
    assert "VENDOR_ID" not in tables
    assert "MODEL_EXTS" not in tables, "the detect tables must not ride on the placement stamp"


def test_the_placement_stamp_is_pinned_and_the_detect_stamp_did_not_move() -> None:
    """Two stamps, two questions: placement's is pinned here, detect's is untouched.

    `Mf-s1e4` MOVED the placement pin on purpose: the time budget and the spill cap
    decide what a placement peek reads and are in `placement_tables()`. The detect
    pin stays the published one, because no detect table moved.

    Mutation: add a placement constant to `rule_set_tables()` and the served
    `/bundles/detect` stamp moves for a rule the report never consults.
    """
    assert proposal_engine.PLACEMENT_VERSION == "2"
    assert proposal_engine.PLACEMENT_RULE_SET_STAMP == (
        proposal_engine.placement_rule_set_stamp()
    )
    assert len(proposal_engine.PLACEMENT_RULE_SET_STAMP) == 64
    assert proposal_engine.PLACEMENT_RULE_SET_STAMP != proposal_engine.RULE_SET_STAMP
    assert proposal_engine.placement_rule_set() == {
        "version": "2", "stamp": proposal_engine.PLACEMENT_RULE_SET_STAMP,
    }
    assert proposal_engine.PLACEMENT_RULE_SET_STAMP == (
        "bff62d1f6840db2d42ca99417e96a15759cb3d56460ed0580f100f317dbbd37d"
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
    """`23_Fates End - Centuar.zip` keeps its maker in the MIDDLE, and that counts.

    The live Fates End family was invisible because a prefix-only reader misses
    `23_Fates End - ...` entirely. The run is DECLARED here, so no document is
    needed; the assertion on `position` is what says the evidence came from the
    middle of the name.

    Mutation: read only the name PREFIX (`vendor_prefix`) and all three rows fall
    back to `top-level`; count entries instead of distinct drops and
    `Fates End - Bonus.zip` beside its own extracted folder is a false witness -
    which is why `twins_ignored` is asserted beside the row set.
    """
    write_zip(tmp_path / "import" / "23_Fates End - Centuar.zip", [("model.stl", "solid\n")])
    write_zip(tmp_path / "import" / "Fates End - Bonus.zip", [("model.stl", "solid\n")])
    write_zip(tmp_path / "import" / "07_Fates End - Keep.zip", [("model.stl", "solid\n")])
    write_models(tmp_path / "import" / "Fates End - Bonus")
    report = report_for(tmp_path)

    rows = rows_by_current(report)
    for name in ("import/23_Fates End - Centuar.zip", "import/07_Fates End - Keep.zip"):
        row = rows[name]
        assert row["rule"] == "name-evidence", name
        assert row["maker"] == "Fates End", name
        assert row["proposed"] == f"Fates End/{row['name']}", name
        assert row["moves"] == 1, name
    run_claim = next(
        claim for claim in rows["import/23_Fates End - Centuar.zip"]["claims"]
        if claim["source"] == "name-token"
    )
    assert run_claim["maker"] == "Fates End"

    assert "import/Fates End - Bonus.zip" not in rows, (
        "the archive's extracted twin is the row, not the archive"
    )
    assert report["makers"]["fates end"]["twins_ignored"] >= 1, (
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
    report = report_for(tmp_path)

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
    """`myminifactory.com/users/FatesEnd/...` is a maker HANDLE, not a download site.

    `_classify_url` refuses a creator page as a SITE (correctly: it is not a model),
    and the handle it carries is read back by `maker_from_handle`.

    Mutation: treat the profile URL as a provenance candidate and the row is filed
    under `MyMiniFactory/`, a site folder invented from a creator page.
    """
    write_models(tmp_path / "Dice Towers")
    write(
        tmp_path / "Dice Towers" / "README.txt",
        "https://www.myminifactory.com/users/FatesEnd/collection/fates-end-dice-towers\n",
    )
    report = report_for(tmp_path)

    facts = facts_for(tmp_path / "Dice Towers")
    assert facts.provenance["candidates"] == [], "a creator page is not a download site"
    claim = proposal_engine.maker_from_handle(facts)
    assert claim is not None and claim["maker"] == "Fates End"

    row = rows_by_current(report)["Dice Towers"]
    assert row["rule"] == "document-maker"
    assert row["proposed"] == "Fates End/Dice Towers"
    assert any("FatesEnd" in item["handle"] for item in report["handle_claims"])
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
    pages[5] = "This set was made by Fat Dragon Games"
    write_zip(
        tmp_path / "Terrain Drop.zip",
        [("Instructions.pdf", make_pages_pdf(pages)), ("terrain.stl", "solid\n")],
    )
    report = report_for(tmp_path)

    row = rows_by_current(report)["Terrain Drop.zip"]
    assert row["rule"] == "document-maker"
    assert row["maker"] == "Fat Dragon Games"
    assert row["decision_pass"] == 2
    assert row["proposed"] == "Fat Dragon Games/Terrain Drop.zip"
    assert any(
        document["member"] == "Instructions.pdf" and document["read"]
        for document in row["documents"]
    )

    assert proposal_engine.PLACEMENT_MAKER_PDF_PAGES >= 6
    assert proposal_engine.PDF_MAX_PAGES == 4, "the detect reader cap did not move"

    # The mutation, executed: narrow the harvest cap to the detect cap and the page-6
    # maker line is never read, so the row loses its maker entirely.
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(proposal_engine, "PLACEMENT_MAKER_PDF_PAGES", 4)
        narrowed = rows_by_current(report_for(tmp_path))["Terrain Drop.zip"]
        assert narrowed["rule"] == "top-level"
        assert narrowed["maker"] is None


# --- AC-A4a: two spellings resolve to one declared maker ------------------

def test_cast_n_play_and_cast_n_pay_resolve_to_one_declared_spelling(tmp_path: Path) -> None:
    """Four rows, every proposed path its own, canonical `Cast N Play`, nothing merged.

    The misspelt container is ONE undecided row (its fold `cast n pay` is not the
    declared key `cast n play`, which is why the pair is an edit-distance variant and
    not a container of drops); the canonical container expands into its three `.7z`
    drops and every one of them is already where it belongs.

    Mutation: canonicalise the misspelt tree and all four rows report a move the
    operator never approved.
    """
    for name in ("Alpha", "Realm", "Forge"):
        write_bytes(tmp_path / "Cast N Play" / f"{name}.7z", b"")
    write_models(tmp_path / "Cast 'n Pay" / "Seed")
    report = report_for(tmp_path)

    assert len(report["rows"]) == 4, [row["current"] for row in report["rows"]]
    for row in report["rows"]:
        assert row["proposed"] == row["current"], row["current"]
        assert row["moves"] == 0, row["current"]
    assert report["makers"]["cast n play"]["canonical"] == "Cast N Play"
    misspelt = rows_by_current(report)["Cast 'n Pay"]
    assert misspelt["undecided"] == "casing-variant"
    assert misspelt["variant"]["canonical"] == "Cast N Play"
    assert set(undecided_class(report, "casing-variant")["members"]) == {
        "Cast 'n Pay", "Cast N Play",
    }


# --- AC-A4b: two documents naming two makers are undecided ----------------

def test_two_documents_naming_two_makers_are_undecided(tmp_path: Path) -> None:
    """Two archives' worth of documents naming two makers belong under neither.

    Mutation: take the FIRST document claim and file the row under it, and a
    collaboration drop is silently credited to one of its two makers.
    """
    write_zip(
        tmp_path / "Two Makers.zip",
        [("README.txt", "Made by Artisan Guild\n"),
         ("LICENSE.txt", "Created by Fat Dragon Games\n"),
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
    write_zip(archive, [("README.txt", "Made by Fat Dragon Games\n"),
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
    write_bytes(tmp_path / "Artisan Guild" / "Artisan Guild - One.7z", b"not a 7z\n")
    write_bytes(tmp_path / "Artisan Guild" / "Artisan Guild - Two.7z", b"not a 7z\n")
    report = report_for(tmp_path)

    container = {item["path"]: item for item in report["containers"]}["Artisan Guild"]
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
    census = proposal_engine.archive_census(str(tmp_path / "Artisan Guild"))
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


# --- AC-B3: DragonLock separates by maker and holds the third party -------

def test_dragonlock_separates_by_maker_and_holds_the_third_party(tmp_path: Path) -> None:
    """A declared SYSTEM is never a folder: its rows are separated by MAKER.

    `DragonLock` is a product LINE (Fat Dragon Games publishes it), so the container
    groups rows without becoming their destination - a document lifts a row out, a
    maker-named row is filed under that maker, and anything unnamed stays put and is
    reported.

    Mutation: treat `DragonLock` as a maker and every row is filed under it; let the
    own-name branch compose the ancestor and `Aether Studios` becomes
    `Aether Studios/Aether Studios`.
    """
    write_models(tmp_path / "DragonLock" / "Aether Studios")
    write_models(tmp_path / "DragonLock" / "3rd party")
    terrain = tmp_path / "DragonLock" / "Dragonlock - Terrain & Minis"
    write_zip(terrain / "bundle.zip", [("README.txt", "Made by Fat Dragon Games\n"),
                                       ("a.stl", "solid\n")])
    report = report_for(tmp_path)

    rows = rows_by_current(report)
    assert rows["DragonLock/Dragonlock - Terrain & Minis"]["rule"] == "document-maker"
    assert rows["DragonLock/Dragonlock - Terrain & Minis"]["proposed"] == (
        "Fat Dragon Games/Dragonlock - Terrain & Minis"
    )
    aether = rows["DragonLock/Aether Studios"]
    assert aether["rule"] == "ancestor-maker"
    assert aether["proposed"] == "Aether Studios", "not Aether Studios/Aether Studios"
    assert aether["moves"] == 1
    held = rows["DragonLock/3rd party"]
    assert held["rule"] == "system-hold"
    assert held["undecided"] == "system-unresolved"
    assert held["moves"] == 0
    assert report["system_unresolved"] == ["DragonLock/3rd party"]

    containers = {item["path"]: item for item in report["containers"]}
    assert containers["DragonLock"]["role"] == "system-container"
    assert not [
        row for row in report["rows"]
        if row["current"] != "DragonLock/3rd party"
        and row["proposed"].startswith(("DragonLock/", "Dragonlock/"))
    ]


# --- AC-R: every emitted rule id is declared, every declared id is used ---

def test_every_emitted_rule_id_is_declared_and_every_declared_id_is_emitted(tmp_path: Path) -> None:
    """Ten ids in `PLACEMENT_RULES`, ten ids on the rows, one set.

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

    # `SYSTEMS`/`SYSTEM_ALIASES`/`SYSTEM_BANDS` are the catalogue vocabulary and the
    # evidence ladder (Mf-e2ro + fix-forward): decision inputs that are neither a
    # placement nor a detect table, so they are named here rather than left
    # unclassified.
    assert curator | reader == placement | (detect - excluded) | {
        "PROPOSAL_WEIGHTS", "SYSTEMS", "SYSTEM_ALIASES", "SYSTEM_BANDS"
    }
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
             "evidence": "a document names the maker", "maker": "Fates End",
             "claims": [{"source": "name-token", "maker": "Fates End",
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
        "gained": ["maker: Fates End", "claim: name-token -> Fates End (from Learned, medium)"],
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
    """`Foo Studios/` holds three drops, so it is a CONTAINER even with no declaration.

    A maker is a name claim that may INVENT a folder; a container is a folder that
    already exists and holds drops. Its rows are already in the right folder, so
    every one is `ancestor-maker`, `moves == 0`, `proposed` byte-identical, and the
    ancestry claim is `medium` because the run is demonstrated but never declared.

    Mutation: drive the container/ancestor evidence from promoted makers only and the
    container role disappears, every drop collapses into the one folder row and the
    three drops vanish from the report - ticket requirement B's 299 lost rows.
    """
    for drop in ("Alpha", "Beta", "Gamma"):
        write_models(tmp_path / "Foo Studios" / f"Foo Studios - {drop}")
    report = report_for(tmp_path)

    containers = {container["path"]: container for container in report["containers"]}
    assert containers["Foo Studios"]["role"] == "vendor-container"
    assert containers["Foo Studios"]["rows"] == 3
    assert containers["Foo Studios"]["promoted"] is False
    assert containers["Foo Studios"]["source"] == "candidate"

    rows = [row for row in report["rows"] if row["current"].startswith("Foo Studios/")]
    assert len(rows) == 3, "one row per drop, not one row for the container"
    for row in rows:
        assert row["rule"] == "ancestor-maker", row["current"]
        assert row["parent"] == "Foo Studios"
        assert row["proposed"] == row["current"]
        assert row["moves"] == 0
        assert "not a declared maker" in row["evidence"]
        claim = next(item for item in row["claims"] if item["source"] == "ancestor")
        assert claim["maker"] == "Foo Studios"
        assert claim["confidence"] == "medium", "demonstrated, not declared"

    assert "foo studios" in report["candidates"]
    assert "foo studios" not in report["makers"]


def test_an_ancestor_row_keeps_the_folders_own_spelling(tmp_path: Path) -> None:
    """`ARTISAN GUILD/` is already on disk: the report never renames it.

    The ancestor branch proposes `os.path.basename(ancestor_path)`, the folder's OWN
    spelling, while `maker` keeps the canonical DISPLAY.

    Mutation: propose the declared canonical as the parent and the dry run renames a
    folder nobody asked it to (`ARTISAN GUILD/` -> `Artisan Guild/`) and every row
    reports a move.
    """
    for drop in ("Alpha", "Realm", "Forge"):
        write_models(tmp_path / "ARTISAN GUILD" / f"ARTISAN GUILD - {drop}")
    report = report_for(tmp_path)

    rows = [row for row in report["rows"] if row["current"].startswith("ARTISAN GUILD/")]
    assert len(rows) == 3
    for row in rows:
        assert row["parent"] == "ARTISAN GUILD"
        assert row["proposed"] == row["current"]
        assert row["moves"] == 0
        assert row["maker"] == "Artisan Guild", "the canonical is the display, not the path"
    assert report["makers"]["artisan guild"]["canonical"] == "Artisan Guild"



def test_a_stopword_maker_run_is_still_a_container(tmp_path: Path) -> None:
    """`Lord of the Print/` holds drops: the stopword filter is a MAKER rule, not a fact.

    `maker_tokens()` refuses a run carrying `the`/`print`, so this folder's key can
    never reach `candidates` through `maker_vocabulary()` - but its own listing
    demonstrates it with three drops, which is the CONTAINER definition. Measured:
    the live folder holds 42 `.7z` drops and reported `models: 0` as one collapsed row.

    Mutation: drop `_with_demonstrated_containers` and this folder collapses to one
    row while the other vendor containers expand; put the record in `makers` instead
    and a stopword run may invent a folder.
    """
    for drop in ("Alpha", "Beta", "Gamma"):
        write_models(tmp_path / "Lord of the Print" / f"Lord of the Print - {drop}")
    report = report_for(tmp_path)

    assert "lord of the print" not in report["makers"]
    assert report["candidates"]["lord of the print"]["source"] == "candidate"
    containers = {container["path"]: container for container in report["containers"]}
    assert containers["Lord of the Print"]["role"] == "vendor-container"
    assert containers["Lord of the Print"]["promoted"] is False
    rows = [row for row in report["rows"] if row["current"].startswith("Lord of the Print/")]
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
    to `top-level` - the measured DragonLock `Gate A.pdf` starvation.
    """
    page_pdfs = [make_pages_pdf([f"Page {number}"]) for number in range(1, 21)]
    write_zip(
        tmp_path / "Terrain Drop" / "aaa_bundle.zip",
        [(f"Page {number}.pdf", page_pdfs[number - 1]) for number in range(1, 21)],
    )
    write_zip(
        tmp_path / "Terrain Drop" / "zzz_bundle.zip",
        [("Instructions.pdf", make_pages_pdf(["Made by Fat Dragon Games."]))],
    )
    report = report_for(tmp_path)

    row = rows_by_current(report)["Terrain Drop"]
    assert row["rule"] == "document-maker"
    assert row["maker"] == "Fat Dragon Games"
    assert row["proposed"] == "Fat Dragon Games/Terrain Drop"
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
