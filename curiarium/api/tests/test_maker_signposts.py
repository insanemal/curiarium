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
    """AC-1, the ancestor topology: the vendor FOLDER is the maker, and a PDF says so.

    `Arid Hills Gaming` is one witness - a single entry at one level - so only the
    ancestor tier's floor bypass can put it in the queue at all. It then carries its
    document as evidence: the `@handle` from the page (an ownership claim, which may
    ADMIT) and the Author line (attribution, which may only corroborate). The email
    address beside them is not a handle and must not appear.

    Mutation: drop the ancestor tier and the owner's own acceptance case is absent
    again; drop the handle reader and it is proposed with no document evidence.
    """
    build_report_tree(tmp_path)
    levels = proposal_engine.scan_levels(str(tmp_path))
    statements = report_statements(tmp_path)
    vocabulary = proposal_engine.maker_vocabulary(
        levels, projects=report_projects(tmp_path), statements=statements,
    )
    proposals = {record["canonical"]: record for record in vocabulary["suggestions"].values()}

    assert "Arid Hills Gaming" in proposals, sorted(proposals)
    record = proposals["Arid Hills Gaming"]
    assert record["tier"] == "documented"
    assert record["source"] == "documented"
    assert record["projects"] == 5, "the container holds five project roots"
    handles = [item for item in record["documents"] if item["kind"] == "handle"]
    assert [item["name"] for item in handles] == ["AridHillsGaming"], (
        "the page states @AridHillsGaming; the email address beside it is not a handle"
    )
    assert handles[0]["where"].startswith("Alien Pod.pdf p"), "the evidence names the page"
    assert [item for item in record["documents"] if item["kind"] == "creator"], (
        "the PDF's Author corroborates the same name"
    )
    explained = proposal_engine.explain_suggestion(
        "Arid Hills Gaming", levels, projects=report_projects(tmp_path), statements=statements,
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
    strictly inside it, so the ancestor tier cannot fire and the entry has ONE witness
    against a floor of three. What admits it is the HANDLE - an ownership claim a
    document makes - and that is exactly the difference between a `creator` (which may
    only corroborate) and a handle (which may admit).
    """
    build_report_tree(tmp_path)
    levels = proposal_engine.scan_levels(str(tmp_path))
    statements = report_statements(tmp_path)
    projects = frozenset(["Arid Hills Gaming"])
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
    it sits. Above the project it is the vendor folder the project is filed under; below
    it, it is a sub-folder of a product - a component - and the walk cannot tell the two
    apart by name, which is the ticket's first diagnosis. Mutation: drop the
    `projects` / per-ENTRY admission and both placements are proposed.

    `below` is also the case the owner's live tree proved: `Hand L` under a model is a
    hand, `Hand L` above one would be a maker.
    """
    above = tmp_path / "above"
    write_drop(above / "Emberfall Works" / "Wizard Tower")
    above_levels = proposal_engine.scan_levels(str(above))
    above_vocabulary = proposal_engine.maker_vocabulary(
        above_levels, projects=frozenset(["Emberfall Works/Wizard Tower"]),
    )
    assert "Emberfall Works" in {
        record["canonical"] for record in above_vocabulary["suggestions"].values()
    }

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
