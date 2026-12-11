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
