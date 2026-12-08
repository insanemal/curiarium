"""`IMPORT_EXT_PRIORITY`: the ranking that decides which link an import follows.

`Mf-m378`. A suffix can be in the import door and still score nothing when a page
offers several links: `score_download_url` is `IMPORT_EXT_PRIORITY`'s only
consumer, and it awards `(len(list) - index) * 10` per entry found as a lowercase
substring of the URL. An entry missing from that list scores 0, so it silently
loses to every ranked suffix on the same page - a `import` failure with no error
to read. These witnesses pin the list against the allow-list and pin `.obj`'s
rank, which is where the suffix sits between the print-native `.stl` and the CAD
interchange `.step`.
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
    assert scores == [90, 80, 70, 60, 50, 40], scores


def test_a_direct_obj_link_out_scores_a_zip() -> None:
    # The measured reason `.obj` is inserted at index 2 rather than appended last:
    # appended, it would score 10 and lose to a `.zip` that only *contains* a model.
    assert import_resolvers.score_download_url("https://example.test/part.obj") > (
        import_resolvers.score_download_url("https://example.test/part.zip")
    ), "an `.obj` appended last would rank below a `.zip` on the same page"

    # Recorded, not fixed: `.stp` (index 4) and `.lbrn2` (index 6, which also
    # double-counts `.lbrn` as a substring) both score 50. A pre-existing quirk of
    # the substring rule, unchanged by Mf-m378, so nothing here asserts that no
    # two entries can tie.
    assert import_resolvers.score_download_url("https://example.test/part.stp") == 50
    assert import_resolvers.score_download_url("https://example.test/part.lbrn2") == 50


def test_an_obj_is_an_allowed_download_candidate() -> None:
    assert import_resolvers.is_allowed_download_candidate("http://x/part.obj") is True, (
        "the suffix is in the allow-list since 6.12.0 (Mf-m378), so a direct link is followed"
    )
    assert import_resolvers.is_allowed_download_candidate("http://x/part.blend") is False, (
        "and the door is still an allow-list, not a loosened one"
    )
