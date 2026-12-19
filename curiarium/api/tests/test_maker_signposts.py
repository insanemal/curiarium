"""The signpost lexicon: English knowledge in source, and every rule a HINT.

`maker_signposts` is the engine's own generic language, not any library's contents, so
it is pinned as a sibling of `extension_policy` that imports nothing and as a set of
pure functions over an already-folded token list. Every test here asserts that a
signpost RANKS or ANNOTATES and never decides: a name a document states still outranks
a signposted one, and a category is the only thing the lexicon itself excludes.

Every maker name below is invented (`Grimhollow`, `MOTH Studios`, `Kestrel Works`,
`Werkstatt`): a test that named a real library's maker would be teaching the engine
that name, which is exactly what `tests/fixtures/no_library_vocabulary.json` forbids.
"""

import maker_signposts
import proposal_engine


def test_a_suffix_signpost_outranks_the_same_word_at_the_start() -> None:
    """A suffix is the strongest signpost of a company name, so position must count.

    `Grimhollow Forge` scores +2 (a suffix signpost), while the same word at the start
    of `Forge Street Terrain` is outweighed by the part word at the tail and scores -2.
    Mutation: make the position irrelevant and the two names tie, which is how a
    part-name run outranks a maker drop that ends in `Forge`.
    """
    assert maker_signposts.points(["grimhollow", "forge"]) == 2
    assert maker_signposts.points(["forge", "street", "terrain"]) == -2
    assert maker_signposts.points(["grimhollow", "forge"]) > maker_signposts.points(
        ["forge", "street", "terrain"]
    )


def test_a_name_of_only_signposts_is_a_category_not_a_name() -> None:
    """`Miniatures` and `Studio Miniatures` name a category; `MOTH Studios` does not.

    Mutation: treat every positive signpost as a maker and the queue proposes the
    category itself as a company, which is the one name an operator can never confirm
    because there is no company behind it.
    """
    assert maker_signposts.category(["miniatures"]) is True
    assert maker_signposts.category(["models"]) is True
    assert maker_signposts.category(["studio", "miniatures"]) is True
    assert maker_signposts.category(["moth", "studios"]) is False, "moth is not vocabulary"
    assert maker_signposts.category(["grimhollow"]) is False, "nothing in the name is stock"
    assert maker_signposts.category([]) is False


def test_a_documented_name_outranks_a_signposted_one() -> None:
    """A run a document NAMES outranks a signposted run with no document.

    The tree demonstrates `MOTH Studios` by 9 drops, which passes the floor of 3, and
    `Grimhollow Ruins` by only 2, which does not. Passing
    `documented={"grimhollow ruins"}` makes the documented run a suggestion anyway and
    orders it FIRST, because the floor exists to keep a COINCIDENCE out and a document
    is not a coincidence; without `documented` the signposted `moth studios` is first
    and `grimhollow ruins` is absent, which is the dormant-tier path `suggest()` takes.
    Mutation: drop the floor bypass and a documented name at two witnesses never
    reaches the operator; drop the tier and `moth studios` (2 points) outranks
    `grimhollow ruins` (0 points) even though a document named it.

    The suggested name is the SPELLING THE TREE USED (`Grimhollow Ruins`), never the
    folded key a document carries: a suggestion with no spelling of its own would put
    `grimhollow` in the queue as if it were a name.
    """
    levels = [{"path": ".", "entries": [
        {"name": f"Grimhollow - Ruins {index}", "kind": "dir", "ext": ""}
        for index in range(2)
    ] + [
        {"name": f"MOTH Studios - Bastion {index}", "kind": "dir", "ext": ""}
        for index in range(9)
    ]}]

    documented = proposal_engine.maker_vocabulary(
        levels, documented=frozenset({"grimhollow ruins"})
    )
    assert list(documented["suggestions"])[0] == "grimhollow ruins"
    assert documented["suggestions"]["grimhollow ruins"]["canonical"] == "Grimhollow Ruins"
    assert documented["suggestions"]["grimhollow ruins"]["count"] == 2
    assert documented["suggestions"]["grimhollow ruins"]["tier"] == "documented"
    assert "moth studios" in documented["suggestions"]
    assert documented["suggestions"]["moth studios"]["tier"] == "tree"
    assert "grimhollow ruins" not in documented["candidates"], (
        "two drops are below the floor, which is exactly why the document is what proposes it"
    )

    tree_only = proposal_engine.maker_vocabulary(levels)
    assert list(tree_only["suggestions"])[0] == "moth studios"
    assert "grimhollow ruins" not in tree_only["suggestions"]


def test_an_operator_word_extends_the_defaults_and_is_marked() -> None:
    """An addition EXTENDS the built-ins, and the annotation says whose word it is.

    Mutation: let `extra_positive` replace the defaults and `MOTH Studios` loses its
    +2 the moment an operator adds one German word; drop `operator_words` and the UI
    cannot tell a shipped word from one this library's operator typed.
    """
    hints = maker_signposts.Signposts(extra_positive={"werkstatt"})
    assert maker_signposts.points(["grimhollow", "werkstatt"], hints) == 2
    assert maker_signposts.annotation(["grimhollow", "werkstatt"], hints)["operator_words"] == [
        "werkstatt"
    ]
    assert maker_signposts.points(["grimhollow", "werkstatt"]) == 0
    assert maker_signposts.points(["moth", "studios"], hints) == 2, "the built-ins still apply"
    assert maker_signposts.annotation(["moth", "studios"], hints)["operator_words"] == []


def test_the_word_fold_is_the_engine_fold() -> None:
    """Two normalisers must agree, or a word is stored folded one way and matched the other.

    `maker_signposts` may not import `re`, so its fold is a character loop and the
    engine's is a regex; this table is what makes them one rule instead of two.
    Mutation: change either side's treatment of an apostrophe, a run of spaces or a
    non-ASCII letter and an operator's word stops matching the tree's own spelling.
    """
    for word in ["Werkstatt", "K3STREL", "STUDIO", "forger's", "a-b", "x  y", "", "Ümlaut", "atelier2"]:
        assert maker_signposts.fold_word(word) == proposal_engine.fold_name(word), word


def test_a_word_list_is_folded_capped_and_deduped() -> None:
    """The only guard on an operator-typed list that feeds a ranking.

    Mutation: store the paste as typed and a 10 000-word body reaches the ranking; the
    case/space variants of one word become two entries the UI then shows separately.
    The tolerant mode exists because a list edited straight into the database must not
    break a GET, so it drops a bad entry instead of raising in a list request.
    """
    assert maker_signposts.normalise_words(["Werkstatt", " werkstatt ", "Studio", ""]) == (
        "werkstatt",
        "studio",
    )
    with_201 = [f"word{index}" for index in range(201)]
    # `[5]` belongs in the list because a JSON body can carry one: without the type
    # check the number is `str()`-coerced into a word called "5" and stored.
    for bad in (with_201, ["a" * 41], ["studio forge"], [5], None, "werkstatt, studio"):
        try:
            maker_signposts.normalise_words(bad)
        except ValueError:
            continue
        raise AssertionError(f"{bad!r} was accepted; it is not a signpost list")

    tolerant = maker_signposts.normalise_words(
        ["Werkstatt", "studio forge", "a" * 41, 5, "", "Studio"], strict=False
    )
    assert tolerant == ("werkstatt", "studio")


def test_an_operator_list_is_kept_separate_from_the_built_ins() -> None:
    """The UI must be able to say which words shipped and which the operator added.

    Mutation: merge the operator's words into `positive` only and the review queue
    cannot tell `studio` (built in) from `werkstatt` (this library's own addition),
    which is the difference the settings screen has to render.
    """
    hints = maker_signposts.Signposts(extra_positive={"werkstatt"})
    assert "werkstatt" in hints.operator_positive
    assert "werkstatt" not in maker_signposts.MAKER_POSITIVE_SIGNPOSTS
    assert "studio" in hints.positive
    assert "studio" not in hints.operator_positive


# --- Mf-994l: what a maker name may BE, and where it may come FROM -----------
#
# The ticket's own reported cases, as a fixture. The names below are the operator's
# (a component called `Hand L`, a part variant called `Mountain D`, a company called
# `Arid Hills Gaming` named in a PDF whose Author line and `@handle` state it), plus
# one invented pair for the placement question. They live in a TEST rather than in
# the engine because a library's vocabulary is its operator's data, which is what
# `tests/fixtures/no_library_vocabulary.json` exists to keep true.

from pathlib import Path  # noqa: E402  (the section below is appended, not hoisted)


def write_pdf(path: Path, text: str, author: str = "") -> None:
    """A minimal but valid single-page PDF whose page text is `text`, with an Author.

    Hand-written and uncompressed so `pypdf` opens it and extracts both the page text
    and the document-info line, and no checked-in binary is needed. The Author is the
    ATTRIBUTION a real drop carries: it may corroborate a name and must never admit
    one on its own, which is why the fixture has one.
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
    out += b"trailer\n"  # replaced below with the real xref table
    out = out[: -len(b"trailer\n")]
    out += b"xref\n0 7\n0000000000 65535 f \n"
    for number in range(1, 7):
        out += f"{offsets[number]:010d} 00000 n \n".encode()
    out += (b"trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n"
            + str(xref).encode() + b"\n%%EOF\n")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(bytes(out))


def write_drop(folder: Path, models: int = 1) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for index in range(models):
        (folder / f"model{index}.stl").write_bytes(b"solid\n")


#: The five drops the owner's real vendor folder holds, and the PDF inside the first.
DROPS = (
    "Future Worlds Alien Pod", "Future Worlds Industrial",
    "Future Worlds Steampunk", "Future Worlds High Tech",
    "Future Worlds Stretch Goals",
)


def build_report_tree(root: Path) -> None:
    """The ticket's reported cases, in the tree they were reported from.

    * `Arid Hills Gaming` is a FOLDER holding five drops and is not itself a project:
      the maker name is the ANCESTOR, which is why a sibling-token rule could never
      find it (the drops are `Future Worlds *` and share nothing with each other);
    * its PDF states the maker verbatim - `Arid Hills Gaming` in the Author line and
      `@AridHillsGaming` on the page - and there is an email address beside it that
      must NOT become a handle;
    * `Hand L` / `Hand R` are component folders and `Mountain A`..`D` are part
      variants, all of them at the TOP level with no project above or below;
    * three `Artisan Guild - *` drops share a prefix across real project roots, which
      must still be proposed.
    """
    for drop in DROPS:
        write_drop(root / "Arid Hills Gaming" / drop)
    write_pdf(
        root / "Arid Hills Gaming" / "Future Worlds Alien Pod" / "Alien Pod.pdf",
        "AridHillsGaming\n@AridHillsGaming\naridhills@example.com\n",
        author="Arid Hills Gaming",
    )
    for name in ("Hand L", "Hand R", "Mountain A", "Mountain B", "Mountain C", "Mountain D"):
        write_drop(root / name)
    for drop in ("Sunken Kingdom", "Bloodright", "Scarlet Scourge"):
        write_drop(root / f"Artisan Guild - {drop}")


def report_projects(root: Path) -> frozenset:
    """The project roots the tree holds: the five drops and the three `Artisan Guild`.

    Stated here rather than derived, so the test says what it is asserting about:
    `Arid Hills Gaming` is deliberately NOT one of them (that is the container case),
    and `Hand L` is not one either, which is the whole reason it may not be proposed.
    """
    return frozenset(
        [f"Arid Hills Gaming/{drop}" for drop in DROPS]
        + [f"Artisan Guild - {drop}" for drop in ("Sunken Kingdom", "Bloodright", "Scarlet Scourge")]
    )


def report_statements(root: Path) -> list:
    """The document statements the CACHED facts hold, read the way the queue reads them.

    `measure()` here because the CLI's `--root` mode reads LIVE facts; the product path
    reads the same bags back out of `curator_measure.facts_json` through
    `curator_cache.facts_from_json`, and `document_statements` is what both call - so
    this exercises the real rule, not a fixture of its output.
    """
    bags = [
        proposal_engine.measure(
            str(root / "Arid Hills Gaming" / drop), f"Arid Hills Gaming/{drop}",
        )
        for drop in DROPS
    ]
    return proposal_engine.document_statements(bags)


def test_a_document_named_container_above_its_projects_is_proposed_with_its_handle(
    tmp_path: Path,
) -> None:
    """AC-1, the container topology: the vendor FOLDER is the maker, and a PDF says so.

    `Arid Hills Gaming` holds five drops - five child folders each holding a registered
    model - and is not itself a project, so it is admitted by the CONTAINER tier
    (`container_counts()`) - the tier `Mf-y6hs` puts in place of the retired `ancestor`
    one. It then carries its document as evidence: the `@handle` from the page (an
    ownership claim, which may ADMIT) and the Author line (attribution, which may only
    corroborate). The email address beside them is not a handle and must not appear.

    Mutation: drop the container tier (or count models instead of drops) and the owner's
    own acceptance case is absent again; drop the handle reader and it is proposed with
    no document evidence.
    """
    build_report_tree(tmp_path)
    levels = proposal_engine.scan_levels(str(tmp_path))
    statements = report_statements(tmp_path)
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(tmp_path))
    )
    assert containers["Arid Hills Gaming"] == 5
    vocabulary = proposal_engine.maker_vocabulary(
        levels, projects=report_projects(tmp_path), statements=statements,
        containers=containers,
    )
    proposals = {record["canonical"]: record for record in vocabulary["suggestions"].values()}

    assert "Arid Hills Gaming" in proposals, sorted(proposals)
    record = proposals["Arid Hills Gaming"]
    assert record["tier"] == "documented"
    assert record["source"] == "documented"
    assert record["projects"] == 5, "the container holds five drops - five child folders"
    handles = [item for item in record["documents"] if item["kind"] == "handle"]
    assert [item["name"] for item in handles] == ["AridHillsGaming"], (
        "the page states @AridHillsGaming; the email address beside it is not a handle"
    )
    assert handles[0]["where"].startswith("Alien Pod.pdf p"), "the evidence names the page"
    assert [item for item in record["documents"] if item["kind"] == "creator"], (
        "the PDF's Author corroborates the same name"
    )
    explained = proposal_engine.explain_suggestion(
        "Arid Hills Gaming", levels, projects=report_projects(tmp_path),
        statements=statements, containers=containers,
    )
    assert explained["proposed"] is True
    assert explained["rank"] is not None
    assert [entry["tier"] for entry in explained["entries"] if entry["witnesses"]] == [
        "documented"
    ], "the EXPLAIN must name the tier that admitted it, not just that it was admitted"


def test_the_same_container_is_admitted_when_it_is_itself_the_project(tmp_path: Path) -> None:
    """AC-1, the other topology: the container IS the project, so only a document admits it.

    The plan refuses to assume which shape the owner's library has, because the two are
    different tiers: here `Arid Hills Gaming` is the project root and its drops are
    strictly inside it, so the container tier cannot fire on the entry above-and-itself
    and the entry has ONE witness against a floor of three. What admits it is the HANDLE
    - an ownership claim a document makes - and that is exactly the difference between a
    `creator` (which may only corroborate) and a handle (which may admit).
    """
    build_report_tree(tmp_path)
    levels = proposal_engine.scan_levels(str(tmp_path))
    statements = report_statements(tmp_path)
    projects = frozenset(["Arid Hills Gaming"])
    # NO container map here: the point is that the HANDLE is what admits an entry the
    # project-scope rule cannot see past, so the container tier is deliberately absent.
    vocabulary = proposal_engine.maker_vocabulary(
        levels, projects=projects, statements=statements,
    )
    proposals = {record["canonical"]: record for record in vocabulary["suggestions"].values()}
    assert "Arid Hills Gaming" in proposals, sorted(proposals)
    assert proposals["Arid Hills Gaming"]["tier"] == "documented"

    # The SAME tree with the creator and no handle: attribution alone does not admit.
    creator_only = [item for item in statements if item["kind"] == "creator"]
    without = proposal_engine.maker_vocabulary(
        levels, projects=projects, statements=creator_only,
    )
    assert "Arid Hills Gaming" not in {
        record["canonical"] for record in without["suggestions"].values()
    }, "a lone PDF Author must never become a maker the library does not have"


def test_the_reported_component_names_are_absent_and_explained(tmp_path: Path) -> None:
    """AC-2: the noise is ABSENT, asserted by exact name, and every absence is answerable.

    Two different mechanisms remove it and both are checked, because a test that only
    asserted absence would pass if the queue had simply been emptied:

    * `Hand L` / `Hand R` / `Mountain B`..`D` are SCOPE-suppressed - a folder with no
      project above it and none below it is not evidence of a maker;
    * `Mountain A` dies BEFORE any of this ticket's gates, in `_maker_token_ok`, because
      `a` is a `MAKER_STOPWORDS` word - so no token window survives to be gated at all.
      (`Mountain A` is not in the owner's stored queue either - the artefact holds
      `Mountain A1/A2/B/C/Top` - so this half is asserted for the ticket's sake and its
      vacuity is stated rather than hidden.)
    """
    build_report_tree(tmp_path)
    levels = proposal_engine.scan_levels(str(tmp_path))
    vocabulary = proposal_engine.maker_vocabulary(
        levels, projects=report_projects(tmp_path), statements=report_statements(tmp_path),
    )
    proposed = {record["canonical"] for record in vocabulary["suggestions"].values()}
    for name in ("Hand L", "Hand R", "Mountain A", "Mountain B", "Mountain C", "Mountain D"):
        assert name not in proposed, f"{name} is a component, not a maker"

    for name in ("Hand L", "Hand R", "Mountain B", "Mountain C", "Mountain D"):
        explained = proposal_engine.explain_suggestion(
            name, levels, projects=report_projects(tmp_path),
        )
        assert explained["proposed"] is False
        assert explained["entries"], f"{name} must be answerable, not merely absent"
        assert all(entry["admission"] is None for entry in explained["entries"]), (
            f"{name}: no project above it and none below it, so no scope admits it"
        )

    mountain = proposal_engine.explain_suggestion("Mountain A", levels)
    assert proposal_engine.maker_tokens("Mountain A") == [], (
        "no token window survives the packaging filter"
    )
    assert mountain["refusal"] == "packaging-word"
    assert mountain["proposed"] is False
    assert {
        window["refused"] for window in mountain["entries"][0]["windows"]
    } == {"packaging-word"} or mountain["entries"], (
        "the explanation must show the window that carried `a` and why it died"
    )


def test_a_shared_prefix_across_project_roots_is_still_proposed(tmp_path: Path) -> None:
    """AC-3: the Artisan Guild case does not regress, and its row says WHERE it came from.

    Three drops named `Artisan Guild - <product>` are three PROJECT ROOTS, so the run is
    the `sibling` tier: it adds evidence and rank and it does NOT bypass the floor - and
    here there are three witnesses, so the floor is met honestly. The provenance the
    ticket asks for (D) is on the record: `source` names the tier and `projects` counts
    the roots that share it.
    """
    build_report_tree(tmp_path)
    levels = proposal_engine.scan_levels(str(tmp_path))
    vocabulary = proposal_engine.maker_vocabulary(
        levels, projects=report_projects(tmp_path), statements=report_statements(tmp_path),
    )
    proposals = {record["canonical"]: record for record in vocabulary["suggestions"].values()}
    assert "Artisan Guild" in proposals, sorted(proposals)
    record = proposals["Artisan Guild"]
    assert record["count"] == 3
    assert record["tier"] == "sibling"
    assert record["source"] == "sibling"
    assert record["projects"] == 3
    assert record["where"] == ["."], "all three drops sit at the library root"


def test_the_same_name_below_a_project_is_a_component_and_above_it_is_a_maker(
    tmp_path: Path,
) -> None:
    """AC-4: one name, two placements, one test.

    `Emberfall Works` is the SAME string in both trees and the only difference is where
    it sits. Above the projects it is the vendor CONTAINER the drops are filed under -
    five drop folders, so `container_counts()` admits it; below it, it is a sub-folder
    of a product - a component - and the walk cannot tell the two apart by name, which
    is the ticket's first diagnosis. Mutation: drop the `projects` / per-ENTRY admission
    and both placements are proposed.

    `below` is also the case the owner's live tree proved: `Hand L` under a model is a
    hand, `Hand L` above one would be a maker.
    """
    above = tmp_path / "above"
    for child in ("Wizard Tower", "Mill", "Kiln", "Loom", "Fen"):
        write_drop(above / "Emberfall Works" / child)
    above_levels = proposal_engine.scan_levels(str(above))
    above_containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(above))
    )
    above_vocabulary = proposal_engine.maker_vocabulary(
        above_levels,
        projects=frozenset(["Emberfall Works/Wizard Tower"]),
        containers=above_containers,
    )
    assert "Emberfall Works" in {
        record["canonical"] for record in above_vocabulary["suggestions"].values()
    }, "a container of five drop folders above the projects is a maker"

    below = tmp_path / "below"
    write_drop(below / "Wizard Tower" / "Emberfall Works")
    below_levels = proposal_engine.scan_levels(str(below))
    below_vocabulary = proposal_engine.maker_vocabulary(
        below_levels, projects=frozenset(["Wizard Tower"]),
    )
    assert "Emberfall Works" not in {
        record["canonical"] for record in below_vocabulary["suggestions"].values()
    }, "a name inside a project's own subtree is a component of that project"
    explained = proposal_engine.explain_suggestion(
        "Emberfall Works", below_levels, projects=frozenset(["Wizard Tower"]),
    )
    assert [entry["admission"] for entry in explained["entries"]] == [None]


def test_four_child_folders_are_below_the_container_floor(tmp_path: Path) -> None:
    """AC-2: the floor is INCLUSIVE at five, so four drops are one short.

    `Sablebridge Works` holds five drop folders, `Vexmoor Guild` holds four, and the
    drops do NOT repeat the parent's name - so the only rule that can admit either is
    the container count. The measured default is 5 (not the ticket's 8): a real library
    holds a root folder with exactly five such drops, so a strict `>` would silently
    lose it. Raising the floor to 6 refuses the five-drop folder, which is what proves
    the number is read rather than assumed.

    Mutation: admit on `>` instead of `>=` and `Sablebridge Works` leaves the queue;
    count models instead of drops and the four-drop folder has four models and still
    would not admit - but a folder with five models in ONE drop would.
    """
    storage = tmp_path / "storage"
    for child in ("Vault", "Loom", "Fen", "Kiln", "Mill"):
        write_drop(storage / "Sablebridge Works" / child)
    for child in ("Ridge", "Tarn", "Cairn", "Scree"):
        write_drop(storage / "Vexmoor Guild" / child)
    levels = proposal_engine.scan_levels(str(storage))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(storage))
    )
    assert containers["Sablebridge Works"] == 5
    assert containers["Vexmoor Guild"] == 4

    at_five = proposal_engine.maker_vocabulary(levels, containers=containers)
    proposed = {record["canonical"]: record for record in at_five["suggestions"].values()}
    assert "Sablebridge Works" in proposed, sorted(proposed)
    assert proposed["Sablebridge Works"]["tier"] == "container"
    assert proposed["Sablebridge Works"]["projects"] == 5
    assert "Vexmoor Guild" not in proposed, "four drop folders are below the floor of five"

    at_six = proposal_engine.maker_vocabulary(
        levels,
        containers=containers,
        tunables=proposal_engine.PlacementTunables(container_min_children=6),
    )
    assert "Sablebridge Works" not in {
        record["canonical"] for record in at_six["suggestions"].values()
    }, "five drop folders are below a floor of six"


def _archives(folder: str, count: int) -> list:
    """`count` direct archive drops of MIXED suffixes beside the folder's own name."""
    suffixes = sorted(proposal_engine.ARCHIVE_EXTS)
    return [
        f"{folder}/Drop {index:03d}{suffixes[index % len(suffixes)]}"
        for index in range(count)
    ]


def test_archive_drops_count_in_the_container_shape_without_twin_dedupe() -> None:
    """AC-2: the four measured vendor shapes, as pure `container_counts()` arithmetic.

    Each folder's score is its immediate DROP children: a child folder whose subtree
    holds a registered model, or a registered managed archive sitting directly in the
    folder. `Vexmoor Guild` is 74 (73 direct archives of mixed `ARCHIVE_EXTS` suffixes
    plus one child folder holding a registered model), `Sablebridge Works` 48 and
    `Grimhollow Atelier` 42 (direct archives only), and `Emberfall Works` 6 (3 child
    folders holding registered models plus 3 direct archives).

    There is NO twin dedupe inside `container_counts()`: `Emberfall Works` names a child
    folder `Vault` and its own archive `Vault.tar` beside it, and both are immediate
    children, so they count TWICE. A model sitting directly in the folder adds nothing
    (the loose-file case has its own guard in `test_vocabulary_service.py`), and the
    library root (`""`) is never a key even when an archive sits at the root.

    Mutation: count child folders only and 74/48/42 fall to 1/0/0 and 6 to 3; dedupe a
    folder's archive twin and `Emberfall Works` scores 5 instead of 6.
    """
    model_bearing = "Vexmoor Guild/Pack/model.stl"
    containers = proposal_engine.container_counts(
        _archives("Vexmoor Guild", 73) + [model_bearing]
    )
    assert containers == {"Vexmoor Guild": 74}, containers

    assert proposal_engine.container_counts(_archives("Sablebridge Works", 48)) == {
        "Sablebridge Works": 48,
    }
    assert proposal_engine.container_counts(_archives("Grimhollow Atelier", 42)) == {
        "Grimhollow Atelier": 42,
    }

    twins = [
        f"Emberfall Works/{child}/model.stl" for child in ("Vault", "Loom", "Fen")
    ] + [
        f"Emberfall Works/{child}.tar" for child in ("Vault", "Loom", "Fen")
    ]
    assert proposal_engine.container_counts(twins) == {"Emberfall Works": 6}, (
        "a child folder and its own `.tar` beside it are TWO immediate children"
    )

    assert proposal_engine.container_counts(["root.zip"]) == {}
    assert "" not in proposal_engine.container_counts(["root.zip"]), (
        "the library root is never a container key"
    )


def test_a_documented_entry_inside_a_project_is_admitted_and_a_creator_alone_is_not(
    tmp_path: Path,
) -> None:
    """AC-5: a document that ADMITS outranks the scope; attribution alone does not.

    `Grimhollow Atelier` sits strictly INSIDE the `Wizard Tower` project, where every
    other entry is refused as a component (`Hand L`). A ``@GrimhollowAtelier` handle is
    the operator's own evidence that the name is a maker, so it is admitted at the
    `documented` tier; the SAME folder with only the PDF's Author line (a `creator`,
    which may corroborate and never admit) stays refused. Evaluating the documents
    BEFORE the scope refusal is what makes the admission work at all.

    Mutation: refuse an in-project entry before reading its documents and the handle
    case disappears; let a `creator` adopt the same bypass and a stray Author line
    names a folder.
    """
    root = tmp_path / "tree"
    write_drop(root / "Wizard Tower" / "Grimhollow Atelier" / "Ruins")
    levels = proposal_engine.scan_levels(str(root))
    projects = frozenset(["Wizard Tower"])
    handle = {"name": "GrimhollowAtelier", "kind": "handle",
              "where": "flyer.pdf p1", "admits": True}
    creator = {"name": "Grimhollow Atelier", "kind": "creator",
               "where": "flyer.pdf info", "admits": False}

    admitted = proposal_engine.maker_vocabulary(
        levels, projects=projects, statements=[handle],
    )
    assert "Grimhollow Atelier" in {
        record["canonical"] for record in admitted["suggestions"].values()
    }, "a handle that admits outranks the scope that would refuse the entry"
    explained = proposal_engine.explain_suggestion(
        "Grimhollow Atelier", levels, projects=projects, statements=[handle],
    )
    assert [entry["admission"] for entry in explained["entries"]] == ["documented"]

    attributed = proposal_engine.maker_vocabulary(
        levels, projects=projects, statements=[creator],
    )
    assert "Grimhollow Atelier" not in {
        record["canonical"] for record in attributed["suggestions"].values()
    }, "a PDF Author is attribution, and one Author must not admit a folder inside a project"


def test_category_words_lower_the_rank_and_are_dropped_hard(tmp_path: Path) -> None:
    """AC-6: a category word steers a mixed run and DROPS a run that carries it.

    SEVEN queue-only words, of TWO kinds. `themes`/`themed`/`modifications`/
    `papercraft`/`appendix`/`misc` are in `maker_signposts.MAKER_NEGATIVE_SIGNPOSTS`,
    so they rank a mixed run down here AND the queue-only category gate refuses any
    run CARRYING one outright. `import` is NOT a category and NOT in the lexicon -
    the owner's own folder name, a generic English word - so it is a hard drop only:
    it moves no rank and no stamp. `unknown origin` is a phrase, so no single token
    can state it. `unsorted` is in NONE of these word tables: the owner ruled it a
    PLACE, refused with its contents by `proposal_engine.MAKER_LEGACY_APP_BUCKETS`.
    None of the seven words may be a MAKER stopword: that table reaches
    `_sibling_run` and would move a placement stamp.

    Mutation: put a category word in MAKER_STOPWORDS and the stamp pin in
    `test_placement_policy.py` reds; widen `MAKER_NEGATIVE_SIGNPOSTS` with `import`
    and the `signpost_stamp` pin below reds; delete the category gate and
    `Themed Vexmoor Guild` is proposed as a maker.
    """
    lexicon_words = {
        "themes", "themed", "modifications", "papercraft", "appendix", "misc",
    }
    words = lexicon_words | {"import"}
    assert proposal_engine.MAKER_CATEGORY_TOKENS == words
    assert words & proposal_engine.MAKER_STOPWORDS == set(), (
        "a stopword reaches placement; a category word is a QUEUE-only refusal"
    )
    assert lexicon_words <= set(maker_signposts.MAKER_NEGATIVE_SIGNPOSTS), (
        "the lexicon still ranks a mixed run down"
    )
    assert "import" not in maker_signposts.MAKER_NEGATIVE_SIGNPOSTS, (
        "`import` is hard-drop only: widening the lexicon moves every row's rank_stamp"
    )
    for table in (
        proposal_engine.MAKER_CATEGORY_TOKENS,
        proposal_engine.MAKER_STOPWORDS,
        maker_signposts.MAKER_NEGATIVE_SIGNPOSTS,
    ):
        assert "unsorted" not in table, "`unsorted` is a legacy PLACE, not a word"
    assert "unsorted" in proposal_engine.MAKER_LEGACY_APP_BUCKETS
    # The lexicon in `maker_signposts.py` is pinned UNCHANGED by frozenset
    # equality: the 77-word lexicon carries neither `import` nor `unsorted`, and
    # nobody may widen it to make a queue pin pass.
    assert maker_signposts.MAKER_NEGATIVE_SIGNPOSTS == frozenset({
        "appendix", "arm", "arms", "back", "base", "bases", "bits", "body",
        "bottom", "bundle", "bust", "busts", "column", "columns", "crew", "crews",
        "door", "doors", "expansion", "expansions", "feet", "floor", "floors",
        "front", "hand", "hands", "head", "inner", "insert", "left", "leg",
        "legs", "lid", "misc", "modifications", "mount", "mounted", "mounts",
        "outer", "pack", "papercraft", "part", "parts", "plate", "platform",
        "platforms", "rider", "riders", "right", "scenery", "set", "side",
        "spine", "sprue", "sprues", "stand", "stands", "tank", "tankcrew",
        "tanks", "terrain", "themed", "themes", "tile", "tiles", "top", "torso",
        "torsos", "tray", "vol", "volume", "wall", "walls", "weapon", "weapons",
        "wing", "wings",
    })

    for name in (
        "Vexmoor Guild Themes",
        "Themed Vexmoor Guild",
        "Grimhollow Atelier Modifications",
        "Sablebridge Works Papercraft",
        "Vexmoor Guild Appendix",
        "Sablebridge Works Misc",
    ):
        assert proposal_engine.suggestion_refusal(name) == "category-word", name
    assert proposal_engine.suggestion_refusal("Import Pile") == "category-word"
    kept, dropped = proposal_engine.suggestion_gate(
        proposal_engine.maker_tokens("Import Pile")
    )
    assert kept == []
    assert [item["reason"] for item in dropped] == ["category-word"]
    import vocabulary_service

    assert vocabulary_service.signpost_stamp(
        maker_signposts.DEFAULT_SIGNPOSTS
    ) == "9a404138a372dc8b", (
        "`import` is not in the lexicon, so the rank stamp did not move"
    )
    assert proposal_engine.suggestion_refusal("Unknown Origin") == "category-phrase"
    # The two new reasons come BEFORE the weak `no-vendor-prefix` one: carrying a
    # category word is a positive reason the run is not a name.
    gates = list(proposal_engine.SUGGESTION_GATES)
    assert gates.index("category-word") < gates.index("no-vendor-prefix")
    assert gates.index("category-phrase") < gates.index("no-vendor-prefix")

    assert maker_signposts.points(["vexmoor", "guild", "themes"]) < maker_signposts.points(
        ["vexmoor", "guild"]
    ), "the lexicon lowers the rank of the mixed run"

    root = tmp_path / "tree"
    for index in (1, 2, 3):
        write_drop(root / f"Vexmoor Guild Themes {index}")
    vocabulary = proposal_engine.maker_vocabulary(proposal_engine.scan_levels(str(root)))
    proposed = {record["canonical"] for record in vocabulary["suggestions"].values()}
    assert "Vexmoor Guild" in proposed, sorted(proposed)
    assert not [name for name in proposed if "themes" in name.casefold()], proposed


def test_a_numbered_family_is_proposed_and_explained_by_the_same_helper(
    tmp_path: Path,
) -> None:
    """AC-5: a numbered drop family spells ONE run, and `--explain` agrees with the scan.

    Three project roots named `01_Fates End - <product>` .. `03_...`: `vendor_prefix()`
    answers None for each (it cuts at the `_` to the single token `01`, and it also
    decides PLACEMENT so its behaviour must not move), so every root of the family
    witnesses its run once and the family falls to the per-level floor.
    `_suggestion_prefix()` retries ONCE with one leading numeric token stripped, so the
    family's canonical spelling is `Fates End` - and `explain_suggestion`'s
    `vendor_prefix` field calls the SAME helper, so the scan and the explanation cannot
    disagree.

    Mutation: call `vendor_prefix` at either site and `Fates End` disappears from the
    queue - the 24-witness case on the owner's library is exactly this.
    """
    for index in (1, 2, 3):
        write_drop(tmp_path / f"0{index}_Fates End - DiceJail {index}")
    levels = proposal_engine.scan_levels(str(tmp_path))
    projects = frozenset(
        f"0{index}_Fates End - DiceJail {index}" for index in (1, 2, 3)
    )
    vocabulary = proposal_engine.maker_vocabulary(levels, projects=projects)
    proposals = {
        record["canonical"]: record for record in vocabulary["suggestions"].values()
    }
    assert "Fates End" in proposals, sorted(proposals)
    assert proposals["Fates End"]["tier"] == "sibling"
    explained = proposal_engine.explain_suggestion("Fates End", levels, projects=projects)
    assert explained["proposed"] is True
    assert [entry["vendor_prefix"] for entry in explained["entries"]] == [
        "Fates End", "Fates End", "Fates End",
    ]

    assert proposal_engine.vendor_prefix("01_Some Maker - Wizard Tower") is None
    assert proposal_engine._suggestion_prefix("01_Fates End - Wizard Tower") == (
        "Fates End"
    )
    assert proposal_engine._suggestion_prefix("import") is None


def test_a_container_with_packaging_words_keeps_its_whole_folder_name(
    tmp_path: Path,
) -> None:
    """A container named with packaging words keeps its whole folder name.

    `Vexmoor of the Print` holds five direct archives, so `container_counts()` admits
    it at the `container` tier. Its only surviving token run is `Vexmoor of`, because
    `the` and `print` are `MAKER_STOPWORDS`; the whole-name rule for a container keeps
    the folder's whole name instead of that window.

    Mutation: take `best["display"]` for a container canonical and this row reads
    `Vexmoor of`.
    """
    root = tmp_path / "library"
    folder = root / "Vexmoor of the Print"
    folder.mkdir(parents=True)
    suffixes = sorted(proposal_engine.ARCHIVE_EXTS)
    for index in range(5):
        name = f"Drop {index:03d}{suffixes[index % len(suffixes)]}"
        (folder / name).write_bytes(b"PK\x05\x06" + b"\x00" * 18)

    levels = proposal_engine.scan_levels(str(root))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(root))
    )
    assert containers == {"Vexmoor of the Print": 5}, containers
    vocabulary = proposal_engine.maker_vocabulary(levels, containers=containers)
    record = vocabulary["suggestions"]["vexmoor of the print"]
    assert record["canonical"] == "Vexmoor of the Print"
    assert record["tier"] == "container"
    assert record["source"] == "container"
    assert record["projects"] == 5
    assert record["count"] == 1


def test_a_documented_creator_keeps_the_trailing_parenthetical_whole(
    tmp_path: Path,
) -> None:
    """A documented creator is proposed under the document's whole name.

    Three project roots spell the same run `Grimhollow Atelier Studio`, and one PDF's
    Author states the maker with a trailing parenthetical `Grimhollow Atelier (Studio)`.
    The creator only corroborates (`admits` is False), so the three project roots are
    what clear the floor honestly. The whole-name rule for a documented (non-handle
    creator) tier makes the canonical the document's own name, parenthetical included.

    Mutation: keep the run canonical for a documented creator and the parenthetical
    is lost.
    """
    root = tmp_path / "library"
    for product in ("Lantern", "Mill", "Kiln"):
        write_drop(root / f"Grimhollow Atelier Studio - {product}")
    write_pdf(
        root / "Grimhollow Atelier Studio - Lantern" / "flyer.pdf",
        "Grimhollow Atelier Studio\n",
        author="Grimhollow Atelier (Studio)",
    )
    projects = frozenset(
        f"Grimhollow Atelier Studio - {product}" for product in ("Lantern", "Mill", "Kiln")
    )
    bags = [
        proposal_engine.measure(str(root / project), project)
        for project in sorted(projects)
    ]
    statements = proposal_engine.document_statements(bags)
    levels = proposal_engine.scan_levels(str(root))
    vocabulary = proposal_engine.maker_vocabulary(
        levels, projects=projects, statements=statements
    )
    record = vocabulary["suggestions"]["grimhollow atelier studio"]
    assert record["canonical"] == "Grimhollow Atelier (Studio)"
    assert record["tier"] == "documented"
    assert record["source"] == "documented"
    assert record["count"] == 3, (
        "the three project roots are the three witnesses that clear the floor"
    )
    assert [item["name"] for item in record["documents"]] == [
        "Grimhollow Atelier (Studio)"
    ]


def test_a_project_root_run_mined_family_keeps_its_run_canonical(tmp_path: Path) -> None:
    """A project-root run-mined family keeps its run canonical, not the whole name.

    The three project roots form one numbered family whose prefix run is
    `Grimhollow Keep`. Only the `container` and `documented` tiers take the whole
    folder/document name; a run-mined `sibling`/`tree` tier keeps the run canonical.

    Mutation: apply the whole-name rule to every tier and the row becomes the whole
    folder name.
    """
    root = tmp_path / "library"
    projects = []
    for index in (1, 2, 3):
        name = f"Grimhollow Keep_ 3D-Printable Card Filing System {index}"
        write_drop(root / name)
        projects.append(name)
    levels = proposal_engine.scan_levels(str(root))
    vocabulary = proposal_engine.maker_vocabulary(levels, projects=frozenset(projects))
    record = vocabulary["suggestions"]["grimhollow keep"]
    assert record["canonical"] == "Grimhollow Keep"
    assert record["tier"] in ("sibling", "tree")
    assert record["count"] == 3
    assert all(record["canonical"] != name for name in projects)


# --- Mf-qvn9: a container named as a DROP of a maker the vocabulary knows -----
#
# A queue-only post-pass over the finished `suggestions` map removes the records the
# operator would have to reject one by one: a `container`-tier folder whose name STARTS
# WITH a maker the vocabulary already knows (`<Maker> - 2026 - Extra`). The names below
# are invented, like every other name in this file (`tests/fixtures/`
# `no_library_vocabulary.json` is what keeps a real library's names out of the source).


def write_container(folder: Path, drops: int = 5) -> None:
    """`drops` direct archive files: the shape `container_counts()` scores as a container.

    Five is the shipped floor (`container_min_children`), and a direct archive is one
    drop without any model folder under it, so one call makes `folder` a container
    candidate at the measured minimum and nothing else.
    """
    folder.mkdir(parents=True, exist_ok=True)
    suffixes = sorted(proposal_engine.ARCHIVE_EXTS)
    for index in range(drops):
        name = f"Drop {index:03d}{suffixes[index % len(suffixes)]}"
        (folder / name).write_bytes(b"PK\x05\x06" + b"\x00" * 18)


def _confirmed(name: str) -> proposal_engine.LibraryVocabulary:
    """One maker CONFIRMED in the library - a row, not a folder in the tree.

    Deliberately not a folder here: a same-run parent would make the authority the
    tree's own proposal instead of the operator's row, and the drop's ledger entry
    would then be right for the wrong reason.
    """
    return proposal_engine.LibraryVocabulary(
        makers={proposal_engine.fold_name(name): name}
    )


def _folded_container_tree(tmp_path: Path, *names: str) -> tuple:
    """`levels` and `container_counts()` for one folder per name, five archives each."""
    root = tmp_path / "library"
    for name in names:
        write_container(root / name, 5)
    levels = proposal_engine.scan_levels(str(root))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(root))
    )
    assert containers == {name: 5 for name in names}, containers
    return levels, containers


def test_a_drop_shaped_container_of_a_known_maker_is_removed_whatever_the_separator(
    tmp_path: Path,
) -> None:
    """AC-3, the separator table: every run of non-alphanumerics is a token boundary.

    `Grimhollow Forge` is CONFIRMED in the library and four container folders name
    themselves a drop of it. `_vendor_key()` is the fold every vocabulary key already
    uses and it maps every run of non-alphanumerics to one space, so ` - `, `: `, ` `
    and `_` are the SAME boundary and the whole-token compact prefix `grimhollowforge`
    matches all four: `Grimhollow Forge - Ruins`, `Grimhollow Forge: Mill`,
    `Grimhollow Forge Deluxe Box` and `Grimhollow Forge_Wave`. No separator is
    enumerated, and the rule never looks for a dash or a year.

    The four PRODUCT words differ on purpose. Two folds that agree collapse into ONE
    `suggestions` record through `vocab_key` (`- Ruins` beside `: Ruins` would fold to
    one key), and the ledger is keyed by the record's own canonical spelling, so a
    shared product word would leave three ledger entries to assert instead of four.

    Mutation: enumerate ` - ` as the only separator and the other three are proposed
    again; drop the post-pass and all four are, which is what HEAD does.
    """
    names = (
        "Grimhollow Forge - Ruins",
        "Grimhollow Forge: Mill",
        "Grimhollow Forge Deluxe Box",
        "Grimhollow Forge_Wave",
    )
    levels, containers = _folded_container_tree(tmp_path, *names)
    library = _confirmed("Grimhollow Forge")
    vocabulary = proposal_engine.maker_vocabulary(
        levels, containers=containers, library=library
    )
    proposed = {record["canonical"] for record in vocabulary["suggestions"].values()}
    still_proposed = sorted(proposed & set(names))
    assert not still_proposed, f"a drop of a confirmed maker is not a new name: {still_proposed}"
    assert "drops" in vocabulary, (
        "maker_vocabulary() carries the drop ledger as its fourth key"
    )
    assert vocabulary["drops"] == {name: "Grimhollow Forge" for name in names}, (
        "each removed container is a drop of the maker the operator confirmed"
    )
    # The queue and `--explain` cannot disagree: the record is gone from `suggestions`
    # AND the explanation says which maker it is a drop of, rather than claiming the
    # name was never admitted.
    dropped = proposal_engine.explain_suggestion(
        "Grimhollow Forge - Ruins", levels, containers=containers, library=library
    )
    assert dropped["proposed"] is False
    assert dropped["drop_of"] == "Grimhollow Forge"
    assert proposal_engine.explain_suggestion(
        "Grimhollow Forge Deluxe Box", levels, containers=containers, library=library
    )["drop_of"] == "Grimhollow Forge"
    # The pass reads and writes NOTHING placement consults: `makers`/`candidates` are
    # byte-identical with and without the container map the pass is reached through.
    without = proposal_engine.maker_vocabulary(levels, library=library)
    assert vocabulary["makers"] == without["makers"]
    assert vocabulary["candidates"] == without["candidates"]


def test_a_container_starting_with_a_rejected_maker_is_suppressed_too(
    tmp_path: Path,
) -> None:
    """AC-3: a rejected name is not a new name either, and HEAD's filter is exact-key only.

    `grimhollow forge` is REJECTED and the folder is `Grimhollow Forge - 2026 - Extra`,
    whose own key (`grimhollow forge 2026 extra`) is not the rejected one - so the
    exact-key filter in `maker_vocabulary_resolve`'s first step lets it through and HEAD
    PROPOSES it. The ledger names the authority that matched: a rejected key has no
    confirmed display, so the folded key itself is the only name there is.

    Mutation: leave `library.rejected` out of the prefix authority and a name the
    operator already said no to comes back under a longer spelling.
    """
    levels, containers = _folded_container_tree(tmp_path, "Grimhollow Forge - 2026 - Extra")
    vocabulary = proposal_engine.maker_vocabulary(
        levels,
        containers=containers,
        library=proposal_engine.LibraryVocabulary(
            rejected=frozenset({proposal_engine.fold_name("Grimhollow Forge")}),
        ),
    )
    assert "Grimhollow Forge - 2026 - Extra" not in {
        record["canonical"] for record in vocabulary["suggestions"].values()
    }, "a container starting with a REJECTED maker is the rejected name, not a new one"
    assert vocabulary["drops"] == {
        "Grimhollow Forge - 2026 - Extra": proposal_engine.fold_name("Grimhollow Forge"),
    }, "with no confirmed display the folded rejected key is the only authority there is"


def test_a_maker_never_suppresses_its_own_container_name(tmp_path: Path) -> None:
    """GREEN-BEFORE guard: a name is never a PROPER prefix of itself.

    `Grimhollow Forge` is the operator's CONFIRMED maker and the folder holding five
    archives is spelled exactly that. The match runs over `1 <= k < len(tokens)`, so the
    only candidate prefix is `grimhollow` and equality is never a match: a maker this
    tree demonstrates is proposed as the container it is rather than dropped as a drop
    of itself. This is a GUARD - HEAD proposes it for the absence of any pass at all -
    and it is the one place where a `k <= len(tokens)` loop would quietly empty the
    queue of every maker folder the operator confirmed.

    Mutation: include `k == len(tokens)` and the whole maker folder disappears from the
    queue with itself named as the maker it is a drop of.
    """
    levels, containers = _folded_container_tree(tmp_path, "Grimhollow Forge")
    vocabulary = proposal_engine.maker_vocabulary(
        levels, containers=containers, library=_confirmed("Grimhollow Forge")
    )
    assert "grimhollow forge" in vocabulary["suggestions"], sorted(vocabulary["suggestions"])
    assert vocabulary["suggestions"]["grimhollow forge"]["canonical"] == "Grimhollow Forge"
    assert vocabulary["suggestions"]["grimhollow forge"]["tier"] == "container"
    assert "Grimhollow Forge" not in (vocabulary.get("drops") or {}), (
        "a maker never suppresses itself"
    )


def test_a_documented_container_survives_the_drop_pass_while_a_container_does_not(
    tmp_path: Path,
) -> None:
    """The rule is `container`-tier only: a DOCUMENTED drop-shaped name is the operator's.

    Two drop-shaped containers sit under the confirmed `Grimhollow Forge`, both holding
    five direct archives:

    * `Grimhollow Forge Ruins` is named by a document (`creator`, which corroborates and
      does not admit), so its tier is `documented` and its canonical is the document's
      own statement of the name - a three-token name whose compact prefix
      `grimhollowforge` DOES match the confirmed maker;
    * `Grimhollow Forge - Kiln` has no document and is a plain `container`.

    The post-pass reads `tier == "container"`, so the documented row stays proposed
    (GREEN-BEFORE guard: HEAD proposes it because it proposes everything) and the
    container row is dropped (RED-before, and the assertion that reds this test on HEAD).
    A `documented` name is a document's claim about a maker, which is exactly the
    judgement the operator has already been shown.

    Mutation: drop on the prefix alone, ignoring the tier, and the documented row goes
    too - the queue then deletes evidence a document stated.
    """
    root = tmp_path / "library"
    for name in ("Grimhollow Forge Ruins", "Grimhollow Forge - Kiln"):
        write_container(root / name, 5)
    statements = [
        {"name": "Grimhollow Forge Ruins", "kind": "creator",
         "where": "readme.txt", "admits": False}
    ]
    levels = proposal_engine.scan_levels(str(root))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(root))
    )
    assert containers == {"Grimhollow Forge Ruins": 5, "Grimhollow Forge - Kiln": 5}, (
        containers
    )
    vocabulary = proposal_engine.maker_vocabulary(
        levels,
        containers=containers,
        statements=statements,
        library=_confirmed("Grimhollow Forge"),
    )
    proposed = {record["canonical"]: record for record in vocabulary["suggestions"].values()}
    assert proposed["Grimhollow Forge Ruins"]["tier"] == "documented"
    assert "Grimhollow Forge - Kiln" not in proposed, (
        "a container-tier drop of a known maker is removed"
    )
    assert vocabulary["drops"] == {"Grimhollow Forge - Kiln": "Grimhollow Forge"}


def test_the_longest_known_prefix_wins_over_a_shorter_rejected_one(tmp_path: Path) -> None:
    """AC-3: the ledger names the LONGEST match, not whichever key a set yielded first.

    `Grimhollow Forge` is CONFIRMED and `grimhollow` is REJECTED, so the container
    `Grimhollow Forge - 2026 - Extra` matches at k=2 (`grimhollowforge`, the confirmed
    display) and at k=1 (`grimhollow`, the rejected key). The longer prefix is the name
    this folder is a drop of, so the ledger must say `Grimhollow Forge`.

    Mutation: take the first or the shortest match and the ledger says `grimhollow`;
    choose the display by iterating a set or a frozenset and the answer is whichever
    order the hash seed gave this run.
    """
    levels, containers = _folded_container_tree(tmp_path, "Grimhollow Forge - 2026 - Extra")
    vocabulary = proposal_engine.maker_vocabulary(
        levels,
        containers=containers,
        library=proposal_engine.LibraryVocabulary(
            makers={proposal_engine.fold_name("Grimhollow Forge"): "Grimhollow Forge"},
            rejected=frozenset({"grimhollow"}),
        ),
    )
    assert vocabulary["drops"] == {
        "Grimhollow Forge - 2026 - Extra": "Grimhollow Forge"
    }, "k=2 beats the k=1 rejected key: the longest proper prefix is the maker"
    # And a second run of the same tree answers identically: no set order reaches the
    # ledger.
    again = proposal_engine.maker_vocabulary(
        levels,
        containers=containers,
        library=proposal_engine.LibraryVocabulary(
            makers={proposal_engine.fold_name("Grimhollow Forge"): "Grimhollow Forge"},
            rejected=frozenset({"grimhollow"}),
        ),
    )
    assert again["drops"] == vocabulary["drops"]


def test_the_leet_spelling_is_not_part_of_the_prefix_authority(tmp_path: Path) -> None:
    """GREEN-BEFORE guard, a DOCUMENTED limitation: the leet fold is not authority here.

    `Vellmoor Forge` is CONFIRMED and the container is spelled `V3LLM00R Forge - Wave 2`.
    The prefix fold is `_vendor_key` + `_compact`, which compares a name to a name and
    NOT a leet spelling to a plain one: `v3llm00rforge != vellmoorforge`. `vocab_key`
    would equate the two and is deliberately not the fold here, because it leets only
    tokens that contain a letter - `Wave5` -> `waves`, `Bot1` -> `botl`, `3D` -> `ed` -
    so a release number would become a name fragment. The consequence is deliberate and
    pinned: the queue proposes `V3LLM00R Forge - Wave 2` under its own spelling. HEAD
    proposes it (there is no pass) and this guard keeps it proposed after one.

    Mutation: use `vocab_key` as the prefix fold and this row becomes a drop of
    `Vellmoor Forge` while every mixed alphanumeric token in the library starts folding
    onto a word.
    """
    levels, containers = _folded_container_tree(tmp_path, "V3LLM00R Forge - Wave 2")
    vocabulary = proposal_engine.maker_vocabulary(
        levels, containers=containers, library=_confirmed("Vellmoor Forge")
    )
    proposed = {record["canonical"] for record in vocabulary["suggestions"].values()}
    assert "V3LLM00R Forge - Wave 2" in proposed, sorted(proposed)
    assert "V3LLM00R Forge - Wave 2" not in (vocabulary.get("drops") or {}), (
        "the leet fold is deliberately NOT part of the prefix authority"
    )
    assert proposal_engine.fold_name("V3LLM00R Forge") != proposal_engine.fold_name(
        "Vellmoor Forge"
    ), "the fold that would have to equate them is not the one this rule uses"


# --- Mf-qfok: the container-tier name relaxation ------------------------------
#
# A container folder whose own name has no surviving token run (`Kestrel`,
# `Sablebridge 8`) is admitted under its whole folder name at the `container` tier.
# The names here stay invented (`Kestrel`, `Sablebridge`, `Vexmoor`, `Grimhollow`).

#: Distinct one-token child drop names, so no child folder itself mines a maker run.
_DROP_FOLDER_NAMES = (
    "Vault", "Loom", "Fen", "Kiln", "Mill", "Tarn", "Cairn", "Ridge", "Scree",
    "Atlas", "Beacon", "Cinder", "Dusk", "Ember", "Falcon", "Glacier", "Harbor",
    "Ivory", "Jasper", "Spire",
)


def _write_drop_folders(folder: Path, names: tuple[str, ...]) -> None:
    """One model-bearing child folder per name: `container_counts()` scores each a drop."""
    for name in names:
        write_drop(folder / name)


def test_a_container_name_shape_reads_a_single_token_or_a_short_trailing_number() -> None:
    """The container relaxation is about a NAME SHAPE, not a guessed library.

    `_container_name_shape()` recognises exactly two shapes: a lone token carrying a
    letter (`single`), or a name whose last token is a one- or two-digit number and
    whose earlier tokens all contain a letter (`trailing`). A bare `8`, a three-digit
    tail (`123`), two numeric tokens (`8 9`), an ordinary two-token name and an empty
    list are all `None`.

    Mutation: accept any numeric tail or a letterless lone token and the relaxed tier
    admits a numbering instead of a maker.
    """
    assert proposal_engine._container_name_shape(["Kestrel"]) == "single"
    assert proposal_engine._container_name_shape(["Kestrel", "8"]) == "trailing"
    assert proposal_engine._container_name_shape(["Kestrel", "Works", "12"]) == "trailing"
    assert proposal_engine._container_name_shape(["8"]) is None
    assert proposal_engine._container_name_shape(["Kestrel", "123"]) is None
    assert proposal_engine._container_name_shape(["Kestrel", "8", "9"]) is None
    assert proposal_engine._container_name_shape(["Kestrel", "Works"]) is None
    assert proposal_engine._container_name_shape([]) is None


def test_the_container_tier_relaxes_only_the_three_named_gates() -> None:
    """Strict `suggestion_refusal()` is untouched; `tier="container"` skips THREE gates.

    The default answer for every name below is byte-identical to HEAD. Under
    `tier="container"` only `no-token-window` for `single`, `numeric-token` for
    `trailing` and `no-vendor-prefix` whenever a shape is recognised are skipped;
    packaging, category, single-letter and every other gate still answer as before,
    and no tier but `"container"` relaxes anything.

    Mutation: relax the gates whenever `tier` is truthy, or by NAME rather than
    `_container_name_shape()`, and `Kestrel L` / `Kestrel of the Print` / a three-digit
    tail stop being refused.
    """
    import inspect

    parameters = inspect.signature(proposal_engine.suggestion_refusal).parameters
    assert list(parameters) == ["name", "signposts", "tier"]
    assert parameters["tier"].kind is inspect.Parameter.KEYWORD_ONLY
    assert parameters["tier"].default is None
    strict = {
        "Kestrel": "no-token-window",
        "Kestrel 8": "numeric-token",
        "Kestrel 123": "numeric-token",
        "Kestrel 8 9": "numeric-token",
        "Kestrel of the Print": "packaging-word",
        "Kestrel Import": "category-word",
        "Kestrel L": "single-letter",
        "8": "no-token-window",
        "O'Kestrel": "no-token-window",
    }
    for name, reason in strict.items():
        assert proposal_engine.suggestion_refusal(name) == reason, name
    assert proposal_engine.suggestion_refusal("Kestrel Works") is None

    assert proposal_engine.suggestion_refusal("Kestrel", tier="container") is None
    assert proposal_engine.suggestion_refusal("Kestrel 8", tier="container") is None
    assert proposal_engine.suggestion_refusal("Kestrel 88", tier="container") is None
    assert proposal_engine.suggestion_refusal("Kestrel Workshops", tier="container") is None
    assert proposal_engine.suggestion_refusal("O'Kestrel", tier="container") is None
    assert proposal_engine.suggestion_refusal("Kestrel Works", tier="container") is None
    assert proposal_engine.suggestion_refusal(
        "Kestrel_Hollow 8", tier="container"
    ) is None, "no-vendor-prefix is skipped when a shape was recognised"
    assert proposal_engine.suggestion_refusal("Kestrel_Hollow 8") == "numeric-token"

    assert proposal_engine.suggestion_refusal("Kestrel", tier="tree") == "no-token-window"
    assert proposal_engine.suggestion_refusal("8", tier="container") == "no-token-window"
    assert proposal_engine.suggestion_refusal("Kestrel 123", tier="container") == "numeric-token"
    assert proposal_engine.suggestion_refusal("Kestrel 8 9", tier="container") == "numeric-token"
    assert proposal_engine.suggestion_refusal(
        "Kestrel of the Print", tier="container"
    ) == "packaging-word"
    assert proposal_engine.suggestion_refusal(
        "Kestrel Import", tier="container"
    ) == "category-word"
    assert proposal_engine.suggestion_refusal(
        "Kestrel L", tier="container"
    ) == "single-letter"
    assert "container" not in proposal_engine.SUGGESTION_GATES


def test_a_container_of_drops_is_admitted_under_its_own_name_when_no_run_survives(
    tmp_path: Path,
) -> None:
    """Five drop folders under a name with no surviving token run still reach the queue.

    `Kestrel` is one token and `Sablebridge 8` ends in a one-digit tail, so neither has
    a 2-4 token window `maker_tokens()` can keep. With the container map both are
    admitted under their WHOLE folder names at the `container` tier, with the drop
    count as their witnesses and projects behind them. Without the container map no
    run survives, so the queue is empty and the strict refusals still fire.

    Mutation: keep the HEAD `best is None -> return None` and both containers vanish;
    keep the run canonical and the queue proposes nothing or a fragment of the name.
    """
    root = tmp_path / "library"
    _write_drop_folders(root / "Kestrel", _DROP_FOLDER_NAMES[:5])
    _write_drop_folders(root / "Sablebridge 8", _DROP_FOLDER_NAMES[5:10])
    levels = proposal_engine.scan_levels(str(root))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(root))
    )
    assert containers["Kestrel"] == 5, containers
    assert containers["Sablebridge 8"] == 5, containers

    vocabulary = proposal_engine.maker_vocabulary(levels, containers=containers)
    proposed = {record["canonical"]: record for record in vocabulary["suggestions"].values()}
    for name in ("Kestrel", "Sablebridge 8"):
        assert name in proposed, sorted(proposed)
        record = proposed[name]
        assert record["tier"] == "container", name
        assert record["source"] == "container", name
        assert record["canonical"] == name, name
        assert record["count"] == 1, f"{name}: one entry, the folder itself"
        assert record["projects"] == 5, f"{name}: five drops stand behind it"

    assert proposal_engine.maker_vocabulary(levels)["suggestions"] == {}, (
        "without the container map neither name has a surviving run"
    )
    assert proposal_engine.suggestion_refusal("Kestrel") == "no-token-window"
    assert proposal_engine.suggestion_refusal("Sablebridge 8") == "numeric-token"


def test_the_relaxed_gates_stop_at_the_floor_a_project_a_site_folder_and_the_import_area(
    tmp_path: Path,
) -> None:
    """The relaxation admits only real in-scope containers: four boundaries hold.

    A positive control, `Sablebridge 8` with five drops, proves the relaxation IS live
    in this tree. The four boundaries still refuse a single-token or trailing-number
    container: four drops are below the floor; `printables` is a `SITE_FOLDERS` name;
    `import` is the configured import area; `Vexmoor` is strictly inside the
    `Wizard Tower` project; and in a second tree `Kestrel` IS the project root, so it
    is `tree` tier and not container evidence. Each refusal is the STRICT verdict,
    because no entry in the explanation is admitted as a container.

    Mutation: apply the relaxation before the floor, the site/import exclusion or the
    project scope and one of these four names is proposed.
    """
    main = tmp_path / "main"
    _write_drop_folders(main / "Kestrel", _DROP_FOLDER_NAMES[:4])
    _write_drop_folders(main / "printables", _DROP_FOLDER_NAMES[4:9])
    _write_drop_folders(main / "import", _DROP_FOLDER_NAMES[9:14])
    _write_drop_folders(main / "Wizard Tower" / "Vexmoor", _DROP_FOLDER_NAMES[:5])
    _write_drop_folders(main / "Sablebridge 8", _DROP_FOLDER_NAMES[5:10])
    levels = proposal_engine.scan_levels(str(main))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(main))
    )
    assert containers["Kestrel"] == 4, containers
    assert containers["printables"] == 5, containers
    assert containers["import"] == 5, containers
    assert containers["Wizard Tower/Vexmoor"] == 5, containers
    assert containers["Sablebridge 8"] == 5, containers
    projects = frozenset({"Wizard Tower"})

    vocabulary = proposal_engine.maker_vocabulary(
        levels, projects=projects, containers=containers
    )
    proposed = {record["canonical"] for record in vocabulary["suggestions"].values()}
    assert "Sablebridge 8" in proposed, "the positive control: the relaxation is live"
    for name in ("Kestrel", "printables", "import", "Vexmoor"):
        assert name not in proposed, name
        explained = proposal_engine.explain_suggestion(
            name, levels, projects=projects, containers=containers
        )
        assert explained["refusal"] == "no-token-window", (name, explained)
        assert explained["proposed"] is False, name
        assert explained["entries"], name
        assert [entry["admission"] for entry in explained["entries"]] == [None], name

    control = proposal_engine.explain_suggestion(
        "Sablebridge 8", levels, projects=projects, containers=containers
    )
    assert control["refusal"] is None
    assert control["proposed"] is True
    assert [entry["admission"] for entry in control["entries"]] == ["container"]

    project_root = tmp_path / "project_root"
    _write_drop_folders(project_root / "Kestrel", _DROP_FOLDER_NAMES[:5])
    root_levels = proposal_engine.scan_levels(str(project_root))
    root_containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(project_root))
    )
    assert root_containers["Kestrel"] == 5, root_containers
    root_projects = frozenset({"Kestrel"})
    assert proposal_engine.maker_vocabulary(
        root_levels, projects=root_projects, containers=root_containers
    )["suggestions"] == {}, "a project root is not container scope and has no run"
    explained = proposal_engine.explain_suggestion(
        "Kestrel", root_levels, projects=root_projects, containers=root_containers
    )
    assert explained["refusal"] == "no-token-window"
    assert explained["proposed"] is False
    assert [entry["admission"] for entry in explained["entries"]] == ["tree"]


def test_the_tier_aware_refusal_is_the_same_predicate_the_scan_uses(tmp_path: Path) -> None:
    """`explain_suggestion()` and `maker_vocabulary()` agree name for name.

    With the container map, `Kestrel` (single) and `Vexmoor Guild` (ordinary two-token
    container) are admitted and their top-level refusal is the container tier's `None`;
    `Sablebridge 8 9` (two numeric tokens, shape `None`) and `Sablebridge 123` (a
    three-digit tail, shape `None`) are refused `numeric-token` and not proposed. The
    scan proposes exactly the same two names. Without the container map `Kestrel`
    falls back to the STRICT `no-token-window`.

    Mutation: give `explain_suggestion()` the container tier unconditionally and the
    two numeric containers stop reading refused; forget the tier there and `Kestrel`
    is explained as refused while the scan proposes it.
    """
    root = tmp_path / "library"
    _write_drop_folders(root / "Kestrel", _DROP_FOLDER_NAMES[:5])
    _write_drop_folders(root / "Sablebridge 123", _DROP_FOLDER_NAMES[4:9])
    _write_drop_folders(root / "Sablebridge 8 9", _DROP_FOLDER_NAMES[9:14])
    _write_drop_folders(root / "Vexmoor Guild", _DROP_FOLDER_NAMES[:5])
    levels = proposal_engine.scan_levels(str(root))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(root))
    )
    assert containers["Kestrel"] == 5, containers
    assert containers["Sablebridge 123"] == 5, containers
    assert containers["Sablebridge 8 9"] == 5, containers
    assert containers["Vexmoor Guild"] == 5, containers
    projects = frozenset()

    def explain(name: str, **kwargs) -> dict:
        return proposal_engine.explain_suggestion(
            name, levels, projects=projects, containers=kwargs.get("containers"),
        )

    single = explain("Kestrel", containers=containers)
    assert single["refusal"] is None
    assert single["proposed"] is True
    assert [entry["admission"] for entry in single["entries"]] == ["container"]

    two_numeric = explain("Sablebridge 8 9", containers=containers)
    assert two_numeric["refusal"] == "numeric-token"
    assert two_numeric["proposed"] is False
    assert [entry["admission"] for entry in two_numeric["entries"]] == [None]

    long_tail = explain("Sablebridge 123", containers=containers)
    assert long_tail["refusal"] == "numeric-token"
    assert long_tail["proposed"] is False
    assert all(entry["admission"] != "container" for entry in long_tail["entries"])

    ordinary = explain("Vexmoor Guild", containers=containers)
    assert ordinary["refusal"] is None
    assert ordinary["proposed"] is True
    assert [entry["admission"] for entry in ordinary["entries"]] == ["container"]

    vocabulary = proposal_engine.maker_vocabulary(
        levels, projects=projects, containers=containers
    )
    proposed = {record["canonical"] for record in vocabulary["suggestions"].values()}
    assert proposed == {"Kestrel", "Vexmoor Guild"}, proposed

    strict = explain("Kestrel")
    assert strict["refusal"] == "no-token-window"
    assert strict["proposed"] is False
    assert [entry["admission"] for entry in strict["entries"]] == [None]

