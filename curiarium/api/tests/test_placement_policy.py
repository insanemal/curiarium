"""The placement policy Mf-dkny adds to the engine, pinned one rule at a time.

Placement answers a question the ranking never asked - WHERE a project's folder
belongs once it exists - and it is a READ-ONLY dry run: `placement()` decides, the
CLI prints, and nothing renames, links or writes. Every tree here is synthetic under
`tmp_path`, built from the shapes the live mount actually has (an `Artisan Guild/`
container of drops, top-level `Archvillain Games - ...` siblings, an `import/`
landing zone, two spellings of one vendor), so a rule change reds on CI without the
mounted library.

Every test names, in its docstring, the MUTATION that would red it. The detect rule
set is NOT changed by any of this: placement has its own tables and its own stamp,
and the last test pins both stamps separately.
"""

import hashlib
import json
import zipfile
from pathlib import Path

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


def report_for(root: Path, **kwargs) -> dict:
    return proposal_engine.placement_rows(str(root), **kwargs)


def rows_by_current(report: dict) -> dict:
    return {row["current"]: row for row in report["rows"]}


def facts_for(folder: Path) -> proposal_engine.Facts:
    return proposal_engine.measure(str(folder), folder.name)


def undecided_class(report: dict, name: str) -> dict:
    return next(item for item in report["undecided"] if item["class"] == name)


def build_artisan_guild(root: Path) -> None:
    """A vendor container: three drops and the twin archive of one of them."""
    drops = ["Artisan Guild - Sunken Kingdom", "Artisan Guild - Bloodright",
             "Artisan Guild - Scarlet Scourge"]
    for drop in drops:
        write_models(root / "Artisan Guild" / drop)
    write_bytes(root / "Artisan Guild" / "Artisan Guild - Sunken Kingdom.7z", b"")
    write_bytes(root / "Artisan Guild" / "Artisan Guild - Sunken Kingdom.zip", b"")


def build_archvillain(root: Path) -> None:
    """Three TOP-LEVEL drops that share the vendor prefix: they should be grouped."""
    for name in ("Archvillain Games - Frostburn Horrors",
                 "Archvillain Games - Realm of Ruin",
                 "Archvillain Games - Tide of Ash"):
        write_models(root / name)


# --- a vendor container is already where its rows belong -------------------

def test_a_vendor_container_expands_to_one_row_per_drop_with_zero_moves(tmp_path: Path) -> None:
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


# --- top-level sibling drops are grouped by their shared prefix ------------

def test_sibling_prefix_rows_are_proposed_into_a_new_vendor_folder(tmp_path: Path) -> None:
    """`Archvillain Games - ...` x3 is evidence, so each row moves into the vendor.

    Mutation: drop rule 2b (or count the prefix over the whole tree instead of the
    row's own parent level) and the drops stay at the top level, which is the real
    tree change this feature exists to propose.
    """
    build_archvillain(tmp_path)
    report = report_for(tmp_path)

    rows = rows_by_current(report)
    for name in ("Archvillain Games - Frostburn Horrors",
                 "Archvillain Games - Realm of Ruin",
                 "Archvillain Games - Tide of Ash"):
        row = rows[name]
        assert row["rule"] == "2b"
        assert row["vendor"] == "Archvillain Games"
        assert row["proposed"] == f"Archvillain Games/{name}"
        assert row["moves"] == 1
    assert report["totals"]["moves"] == 3
    assert report["totals"]["zero_moves"] == 0
    assert report["totals"]["bytes"] == sum(row["bytes"] for row in report["rows"])


# --- a vendor's witness count is DROPS, not entries ---------------------------

def test_a_folders_own_archive_is_not_a_second_sibling_drop(tmp_path: Path) -> None:
    """`Foo Games - Bar/` + `Foo Games - Bar.zip` + `Foo Games - Baz/` is TWO drops.

    Two drops is below the floor of 3, so `Foo Games` is no vendor. The prefix is two
    tokens on purpose: `Foo - Bar` cuts to `Foo`, which `vendor_prefix()` rejects
    before any counting happens, so a one-token fixture would pin nothing.

    Mutation: count entries instead of distinct drops (`vendor_vocabulary` counting
    every entry `scan_levels` saw) and the twin archive becomes a third witness, so
    `Foo Games` enters the vocabulary and both drops are proposed into a folder the
    tree never demonstrated - one product counted twice deciding a move for two rows.
    """
    write_models(tmp_path / "import" / "Foo Games - Bar")
    write_archive(tmp_path / "import" / "Foo Games - Bar.zip")
    write_models(tmp_path / "import" / "Foo Games - Baz")
    report = report_for(tmp_path)

    assert "foo games" not in report["vendors"], "a drop's own archive is not a second drop"
    rows = rows_by_current(report)
    for name in ("import/Foo Games - Bar", "import/Foo Games - Baz"):
        assert rows[name]["rule"] == "4"
        assert rows[name]["parent"] == ""
        assert rows[name]["moves"] == 1


def test_a_vendor_reports_the_twins_it_did_not_count_as_drops(tmp_path: Path) -> None:
    """`build_artisan_guild` is 3 drops plus the `.7z`/`.zip` twins of one of them.

    Mutation: count entries and the vendor reports 5 witnesses for 3 drops; drop the
    integer `twins_ignored` and a reader cannot see that the count is DROPS (and a
    `.7z` twin, which `.zip`-only `twin_key()` cannot see, silently becomes a
    product).
    """
    build_artisan_guild(tmp_path)
    vendor = report_for(tmp_path)["vendors"]["artisan guild"]

    assert vendor["count"] == 3, "3 drops, not the 5 entries on disk"
    assert vendor["twins_ignored"] == 2
    assert vendor["source"] == "prefix"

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

def test_a_row_with_no_vendor_or_site_evidence_stays_at_the_top_level(tmp_path: Path) -> None:
    """Rule 4 is a decision, not a fallback: the row is already where it belongs.

    Mutation: give rule 4 a parent (a `Misc/` catch-all, say) and every project with
    no provenance is proposed a move for no reason.
    """
    write_models(tmp_path / "Plain Product")
    report = report_for(tmp_path)

    row = rows_by_current(report)["Plain Product"]
    assert row["rule"] == "4"
    assert row["parent"] == ""
    assert row["proposed"] == "Plain Product"
    assert row["moves"] == 0
    assert row["vendor"] is None and row["site"] is None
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

    Mutation: decide `moves` from the rule name (say "2b always moves") and a row
    whose vendor folder is already its parent reports a move the disk would not make.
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

def test_one_creator_is_attribution_not_a_vendor(tmp_path: Path) -> None:
    """One project with a creator is a credit line, so rule 2c must not fire.

    Mutation: treat any `metadata["creator"]` as a vendor (drop
    `PLACEMENT_CREATOR_CORROBORATION`) and this row moves into a folder invented from
    a person's name, reds on `rule == "4"`.
    """
    write_models(tmp_path / "Solo Product")
    write(tmp_path / "Solo Product" / "README.txt", "Created by Thingiverse user DrLex\n")
    report = report_for(tmp_path)

    row = rows_by_current(report)["Solo Product"]
    assert row["rule"] != "2c"
    assert row["rule"] == "4"
    assert row["vendor"] is None
    assert row["moves"] == 0


def test_three_rows_sharing_a_creator_make_a_vendor_folder(tmp_path: Path) -> None:
    """Three projects by one creator under one parent IS a body of work (rule 2c).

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
        assert row["rule"] == "2c"
        assert row["parent"] == "DrLex"
        assert row["proposed"] == f"DrLex/{row['name']}"
        assert row["moves"] == 1


def test_a_creator_that_matches_the_name_prefix_fires_on_one_row(tmp_path: Path) -> None:
    """The name already claims the creator as its prefix, so one row is enough.

    Mutation: compare the creator to the whole name instead of the NAME PREFIX and
    this row needs three siblings that will never exist, reds on `rule == "2c"`.
    """
    write_models(tmp_path / "DrLex Workshop - Dice Tower")
    write(tmp_path / "DrLex Workshop - Dice Tower" / "README.txt",
          "Created by Thingiverse user DrLex\n")
    report = report_for(tmp_path)

    row = rows_by_current(report)["DrLex Workshop - Dice Tower"]
    assert row["rule"] == "2c"
    assert row["parent"] == "DrLex"
    assert row["moves"] == 1


# --- VENDOR_ID is a different question -------------------------------------

def test_a_vendor_id_in_the_name_is_not_vendor_evidence(tmp_path: Path) -> None:
    """A numeric product id answers "is this a product", not "whose product".

    Mutation: consult `VENDOR_ID` from the placement path (or add it to
    `placement_tables()`) and this row is filed under a folder named after a number.
    """
    write_models(tmp_path / "2493386_Moai_statue_-No_overhang")
    report = report_for(tmp_path)

    row = rows_by_current(report)["2493386_Moai_statue_-No_overhang"]
    assert row["rule"] == "4"
    assert row["vendor"] is None
    assert row["parent"] == ""
    assert row["moves"] == 0
    assert "VENDOR_ID" not in proposal_engine.placement_tables()


# --- casing variants are reported, never merged ----------------------------

def test_two_casing_spellings_of_a_vendor_are_reported_and_never_merged(tmp_path: Path) -> None:
    """`Dragonlock` and `DragonLock` are two real trees: list the pair, move nothing.

    Mutation: canonicalise one spelling into the other and propose the move a merge
    would need; both rows red on `moves == 0` and the pair is reported as decided.
    """
    write_models(tmp_path / "Dragonlock" / "Alpha")
    write_models(tmp_path / "DragonLock" / "Beta")
    report = report_for(tmp_path)

    containers = {container["path"] for container in report["containers"]}
    assert {"Dragonlock", "DragonLock"} <= containers, "both trees stay in the artefact"
    pair = undecided_class(report, "casing-variant")
    assert set(pair["members"]) == {"Dragonlock", "DragonLock"}
    assert pair["count"] == len(pair["members"])
    for row in report["rows"]:
        assert row["moves"] == 0, "a spelling is a report, not a move"
    variant_rows = [row for row in report["rows"] if row["undecided"] == "casing-variant"]
    assert variant_rows, "the misspelt tree's rows must say they are undecided"
    assert all(row["variant"]["canonical"] == "Dragonlock" for row in variant_rows)


def test_the_misspelt_vendor_folder_stays_where_it_is(tmp_path: Path) -> None:
    """`Cast 'n Pay` is proposed into `Cast N Play` and NOT moved (rows stay undecided).

    Mutation: fire the sibling-prefix rule for a non-canonical spelling and the rows
    are proposed into a folder the report simultaneously says it will not merge with.
    """
    for name in ("Cast 'n Pay - Alpha", "Cast 'n Pay - Realm", "Cast 'n Pay - Forge"):
        write_models(tmp_path / "Cast 'n Pay" / name)
    write_models(tmp_path / "Cast N Play" / "Delta")
    report = report_for(tmp_path)

    misspelt = [row for row in report["rows"] if row["current"].startswith("Cast 'n Pay/")]
    assert misspelt, "the misspelt container's children are rows"
    for row in misspelt:
        assert row["kind"] == "undecided"
        assert row["undecided"] == "casing-variant"
        assert row["moves"] == 0
        assert row["proposed"] == row["current"]
        assert row["variant"]["member"] == "Cast 'n Pay"
        assert row["variant"]["canonical"] == "Cast N Play"
    canonical = [row for row in report["rows"] if row["current"].startswith("Cast N Play/")]
    assert canonical and all(row["moves"] == 0 for row in canonical)


def test_a_token_prefix_pair_names_the_shorter_one_canonical(tmp_path: Path) -> None:
    """A prefix pair's vendor is the PREFIX: `Fat Dragon Games`, not its Streets tree.

    Mutation: canonicalise the longer or the larger tree and the report proposes
    filing the vendor under its own product line, which is the merge the rule says it
    will never do — and it would call the vendor folder the undecided one.
    """
    write_models(tmp_path / "Fat Dragon Games" / "Keep")
    for name in ("Street 1", "Street 2", "Street 3"):
        write_models(tmp_path / "Fat dragon games Streets" / name)
    report = report_for(tmp_path)

    pair = undecided_class(report, "casing-variant")
    assert set(pair["members"]) == {"Fat Dragon Games", "Fat dragon games Streets"}
    rows = rows_by_current(report)
    assert rows["Fat Dragon Games"]["kind"] == "project", "the prefix is the vendor"
    streets = rows["Fat dragon games Streets"]
    assert streets["kind"] == "undecided"
    assert streets["variant"]["canonical"] == "Fat Dragon Games"
    assert streets["moves"] == 0
    assert all(row["moves"] == 0 for row in report["rows"])


# --- the structural fix: levels cannot be forgotten ------------------------

def test_part_numbering_is_not_a_vendor_spelled_twice(tmp_path: Path) -> None:
    """The variant check reads the TOP level, not every listing `scan_levels` saw.

    `pose_1`/`pose_2`, `Bot 1`/`Bot 2` and `Wave 2`/`Wave 3` are one edit apart, and
    `X`/`X Supported` is a token prefix — none of them is a vendor whose folder was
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
    """The name cut and the folding, including the names that are NOT vendors.

    Mutation: cut only at " - " and `01_Fates End - Wizard Tower` becomes the vendor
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
    """Four classes, always in one order, each with a synthetic positive and a count.

    Mutation: emit only the non-empty classes (or count pairs instead of members) and
    a report can hide the cases the rules cannot decide, or report a count that its
    own member list contradicts.
    """
    write_models(tmp_path / "Dragonlock" / "Alpha")
    write_models(tmp_path / "DragonLock" / "Beta")
    ambiguous = tmp_path / "Artisan Guild"
    for name in ("Archvillain Games - Blue", "Archvillain Games - Red",
                 "Archvillain Games - Green"):
        write_models(ambiguous / name)
    write_models(tmp_path / "Cast N Play - Dragonlock - Mashup")
    write_models(tmp_path / "Thing")
    write_archive(tmp_path / "import" / "Thing.zip")

    report = report_for(tmp_path)
    assert [item["class"] for item in report["undecided"]] == [
        "casing-variant", "ambiguous-vendor", "two-vendors", "spans-folders",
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
    # One ROW carries it, because only the misspelt tree's rows are the undecided
    # ones: `Dragonlock/Alpha` sits under the canonical spelling and is decided.
    assert undecided_class(report, "casing-variant")["rows"] == 1

    assert set(undecided_class(report, "casing-variant")["members"]) == (
        {"Dragonlock", "DragonLock"}
    )
    assert undecided_class(report, "ambiguous-vendor")["members"] == [
        "Artisan Guild/Archvillain Games - Blue",
        "Artisan Guild/Archvillain Games - Green",
        "Artisan Guild/Archvillain Games - Red",
    ]
    assert undecided_class(report, "two-vendors")["members"] == [
        "Cast N Play - Dragonlock - Mashup"
    ]
    assert undecided_class(report, "spans-folders")["members"] == ["import/Thing.zip"]

    for class_name in ("ambiguous-vendor", "two-vendors", "spans-folders"):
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
    assert tables["VENDOR_CANONICAL"] == proposal_engine.VENDOR_CANONICAL
    assert "VENDOR_ID" not in tables
    assert "MODEL_EXTS" not in tables, "the detect tables must not ride on the placement stamp"


def test_the_placement_stamp_is_pinned_and_the_detect_stamp_did_not_move() -> None:
    """Two stamps, two questions: placement's is pinned here, detect's is untouched.

    Mutation: add a placement constant to `rule_set_tables()` and the served
    `/bundles/detect` stamp moves for a rule the report never consults.
    """
    assert proposal_engine.PLACEMENT_VERSION == "1"
    assert proposal_engine.PLACEMENT_RULE_SET_STAMP == (
        proposal_engine.placement_rule_set_stamp()
    )
    assert len(proposal_engine.PLACEMENT_RULE_SET_STAMP) == 64
    assert proposal_engine.PLACEMENT_RULE_SET_STAMP != proposal_engine.RULE_SET_STAMP
    assert proposal_engine.placement_rule_set() == {
        "version": "1", "stamp": proposal_engine.PLACEMENT_RULE_SET_STAMP,
    }
    assert proposal_engine.PLACEMENT_RULE_SET_STAMP == (
        "c038ba426a10b8077bec75b5b2d316e3f0b7e29fed2b1cdaf44eb7a1d6b80f4c"
    ), "a placement table changed: update this pin in the same commit, on purpose"
    assert proposal_engine.RULE_SET_STAMP == (
        "426f0e786d1ed62b972457a5b1bda28446c14bc50e78e74040504058f705629b"
    ), "the detect stamp moved: placement must not add a table to rule_set_tables()"


# --- an archive row says what it is ----------------------------------------

def test_an_archive_only_row_says_so_and_is_counted(tmp_path: Path) -> None:
    """Nothing inside an archive is parsed, and the row's evidence says so.

    Mutation: report an archive row without the archive-only note and the operator
    reads "no evidence" where the truth is "no documents were read".
    """
    write_archive(tmp_path / "import" / "Some Drop.zip")
    report = report_for(tmp_path)

    row = rows_by_current(report)["import/Some Drop.zip"]
    assert row["archive_only"] is True
    assert "no documents are parsed inside an archive" in row["evidence"]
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
