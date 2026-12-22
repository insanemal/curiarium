"""`IMPORT_EXT_PRIORITY`: the ranking that decides which link an import follows.

`Mf-m378`. A suffix can be in the import door and still score nothing when a page
offers several links: `score_download_url` is `IMPORT_EXT_PRIORITY`'s only
consumer, and it awards `(len(list) - index) * 10` per entry found in the URL (as
a lowercase suffix ending on a boundary - see below). An entry missing from that
list scores 0, so it silently loses to every ranked suffix on the same page - an
`import` failure with no error to read. These witnesses pin the list against the
allow-list and pin `.obj`'s rank, which is where the suffix sits between the
print-native `.stl` and the CAD interchange `.step`.

`Mf-4yp4` widened that list from 9 entries to 25 and made the match STOP at a
suffix boundary. The plain substring test double-counted three prefix pairs -
`.sl1`/`.sl1s`, `.lbrn`/`.lbrn2`, `.tif`/`.tiff` - so a `.sl1s` link scored 290
across a 25-entry list and beat a `.3mf` (250): a resin file outranking the format
the whole import door prefers. Each suffix now earns exactly its own index term.
"""

import import_resolvers
from config import IMPORT_ALLOWED_EXTS, IMPORT_EXT_PRIORITY


def test_the_priority_list_covers_the_allow_list() -> None:
    assert set(IMPORT_EXT_PRIORITY) == set(IMPORT_ALLOWED_EXTS), (
        "a suffix the door accepts but the priority list does not rank scores 0 and "
        "silently loses to every ranked suffix on the same page"
    )


def test_obj_is_ranked_between_stl_and_step() -> None:
    # No `download` and no `files` in this URL: only the extension terms count.
    def score(suffix: str) -> int:
        return import_resolvers.score_download_url(f"https://example.test/part{suffix}")

    assert score(".stl") > score(".obj") > score(".step"), (
        "a mesh outranks a CAD interchange format and sits below the print-native STL"
    )
    assert score(".obj") == (len(IMPORT_EXT_PRIORITY) - IMPORT_EXT_PRIORITY.index(".obj")) * 10, (
        "`.obj` is a substring of no other entry and no entry is a substring of it, so "
        "it earns its own index term and nothing more"
    )


def test_the_model_group_is_strictly_ordered() -> None:
    scores = [
        import_resolvers.score_download_url(f"https://example.test/part{suffix}")
        for suffix in (".3mf", ".stl", ".obj", ".step", ".stp", ".3dm")
    ]

    assert scores == sorted(scores, reverse=True), (
        "the model group is strictly descending: a zip container of 3MFs, the print-native "
        "mesh, the Wavefront mesh, then the CAD interchange formats"
    )
    assert len(set(scores)) == len(scores), f"each model suffix has its own rank, got {scores}"
    assert scores == [250, 240, 230, 220, 210, 200], scores


def test_a_direct_obj_link_out_scores_a_zip() -> None:
    # The measured reason `.obj` is inserted at index 2 rather than appended last:
    # appended, it would score 10 and lose to a `.zip` that only *contains* a model.
    assert import_resolvers.score_download_url("https://example.test/part.obj") > (
        import_resolvers.score_download_url("https://example.test/part.zip")
    ), "an `.obj` appended last would rank below a `.zip` on the same page"

    # The tie this used to record is GONE, as a side effect rather than the goal:
    # `.stp` (index 4) scored 50 and `.lbrn2` (index 6) also scored 50 because a
    # plain substring test also matched `.lbrn` inside it. Mf-4yp4's suffix-boundary
    # match removed that one extra term - the fix that was asked for - and so the
    # tie, and the `.lbrn2 > .3dm` anomaly, fell out with it. Each suffix now scores
    # its own index term only, in strict rank order.
    assert import_resolvers.score_download_url("https://example.test/part.stp") == 210
    assert import_resolvers.score_download_url("https://example.test/part.lbrn2") == 190
    assert import_resolvers.score_download_url("https://example.test/part.lbrn") == 180, (
        "`.lbrn2` no longer collects `.lbrn`'s term: the lookahead refuses a match that "
        "runs into another alphanumeric character"
    )


def test_an_obj_is_an_allowed_download_candidate() -> None:
    assert import_resolvers.is_allowed_download_candidate("http://x/part.obj") is True, (
        "the suffix is in the allow-list since 6.12.0 (Mf-m378), so a direct link is followed"
    )
    assert import_resolvers.is_allowed_download_candidate("http://x/part.blend") is False, (
        "and the door is still an allow-list, not a loosened one"
    )


def test_a_picture_on_a_model_page_is_never_the_download() -> None:
    page = (
        '<img src="/img/part.stl.jpeg"><img src="/img/cover.png">'
        '<a href="/files/part.stl">model</a>'
    )
    base = "https://example.test/thing/1"
    assert import_resolvers.find_download_url(page, base) == "https://example.test/files/part.stl"
    only_pictures = page.split("<a ")[0]
    assert import_resolvers.find_download_url(only_pictures, base) is None


def test_a_suffix_never_collects_the_term_of_a_suffix_it_contains() -> None:
    """The boundary, measured on all three prefix pairs (Mf-4yp4).

    A plain substring test awarded `.sl1s` both its own term and `.sl1`'s, `.lbrn2`
    both its and `.lbrn`'s, `.tiff` both its and `.tif`'s - so a longer, lower-ranked
    format outscored a shorter, higher-ranked one. The lookahead can only REMOVE a
    term, never add one, which is why the expected numbers here are the index terms
    the list itself states.

    Mutation: put the substring test back and every assertion below gains the
    prefix's term.
    """
    def score(suffix: str) -> int:
        return import_resolvers.score_download_url(f"https://example.test/part{suffix}")

    def term(suffix: str) -> int:
        return (len(IMPORT_EXT_PRIORITY) - IMPORT_EXT_PRIORITY.index(suffix)) * 10

    for long_suffix, short_suffix in ((".sl1s", ".sl1"), (".lbrn2", ".lbrn"), (".tiff", ".tif")):
        assert short_suffix in long_suffix, (long_suffix, short_suffix)
        assert score(long_suffix) == term(long_suffix), (
            f"`{long_suffix}` must score its own term ({term(long_suffix)}), not also "
            f"`{short_suffix}`'s: {score(long_suffix)}"
        )
        assert score(short_suffix) == term(short_suffix), (
            f"`{short_suffix}` is the shorter suffix and still earns its own term"
        )
    assert score(".sl1s") < score(".3mf"), (
        "a resin file must not outrank the format the whole import door prefers"
    )
