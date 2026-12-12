"""Which ``_bundle`` fields NAME a folder, from literals only (Mf-g0ut).

``marker_paths`` is the one owner of the derived set: filing a project moves
``<maker>/<drop>`` to ``<maker>/`` and every marker field that recorded the old
path has to follow, or ``GET /project/{id}/bundle-drift`` walks a directory the
library no longer sees. The rule is a path rule, not a marker rule: ``key`` is a
path only when it is one (the zip-project and archive doors write identities),
``rel_dir``, ``cover.rel_path``, ``archive_extract.twin`` and an archive inside
the moved subtree all move, while group-relative names, archive-relative
evidence, ids and the legacy blocks stay byte-identical.

Each test names the mutation that would red it, because a marker field silently
left behind is a project page that silently loses its tree.
"""

from copy import deepcopy
from typing import List, Tuple

import marker_paths

Pair = Tuple[str, str, str]


def marker() -> dict:
    """The widest marker the doors write, so one projection test covers every field."""
    return {
        "key": "import/Alpha",
        "rel_dir": "import/Alpha",
        "detector": "compound-bundle",
        "confidence": "low",
        "shape": "compound",
        "rule": "generic-bundle",
        "origin": "detection",
        "enrichment": {"creator": "someone", "licence": "cc-by"},
        "operator": {"name": "the operator"},
        "twin_verified": True,
        "groups": [
            {"name": "Group A", "model_count": 2, "included": True, "attached": 2},
            {"name": "Group B", "model_count": 1, "included": False, "attached": 0},
        ],
        "cover": {
            "asset_id": "asset-cover",
            "rel_path": "import/Alpha/Group A/cover.jpg",
            "reason": "largest image",
            "group": "Group A",
        },
        "archive": "import/Alpha/Alpha.zip",
        "archive_extract": {
            "twin": "import/Alpha/Alpha.zip",
            "archive": "import/Alpha/_source/Alpha.zip",
            "common_root": "Printable",
            "groups": [{"name": "", "count": 3}],
            "planned": 3,
            "resolved": 3,
            "fingerprint": "0123456789abcdef",
        },
    }


def moved_marker() -> dict:
    """``marker()`` after ``import/Alpha`` -> ``Thingiverse/Alpha``, spelled out."""
    return {
        "key": "Thingiverse/Alpha",
        "rel_dir": "Thingiverse/Alpha",
        "detector": "compound-bundle",
        "confidence": "low",
        "shape": "compound",
        "rule": "generic-bundle",
        "origin": "detection",
        "enrichment": {"creator": "someone", "licence": "cc-by"},
        "operator": {"name": "the operator"},
        "twin_verified": True,
        "groups": [
            {"name": "Group A", "model_count": 2, "included": True, "attached": 2},
            {"name": "Group B", "model_count": 1, "included": False, "attached": 0},
        ],
        "cover": {
            "asset_id": "asset-cover",
            "rel_path": "Thingiverse/Alpha/Group A/cover.jpg",
            "reason": "largest image",
            "group": "Group A",
        },
        "archive": "Thingiverse/Alpha/Alpha.zip",
        "archive_extract": {
            "twin": "Thingiverse/Alpha/Alpha.zip",
            "archive": "Thingiverse/Alpha/_source/Alpha.zip",
            "common_root": "Printable",
            "groups": [{"name": "", "count": 3}],
            "planned": 3,
            "resolved": 3,
            "fingerprint": "0123456789abcdef",
        },
    }


def dir_pair(source: str = "import/Alpha", target: str = "Thingiverse/Alpha") -> List[Pair]:
    return [(source, target, "dir")]


def test_move_path_composes_ordered_pairs_and_respects_the_segment_boundary() -> None:
    """A path is projected through every pair IN ORDER, and only across a ``/`` boundary.

    The pairs are applied in order, so a second move of the first move's target
    composes; a directory pair rewrites the exact directory and everything under
    it, but never a sibling whose name merely starts with the source
    (``import/Alpha2``). A file pair moves only the exact file.

    Mutation: use ``startswith(source)`` without the boundary and ``import/Alpha2``
    follows a move of ``import/Alpha``; ignore the pair order and the composed
    target is the first move's, not the last's.
    """
    composed = [
        ("import/Alpha", "Thingiverse/Alpha", "dir"),
        ("Thingiverse/Alpha", "Maker/Alpha", "dir"),
    ]

    assert marker_paths.move_path("import/Alpha/Group A/part.stl", composed) == "Maker/Alpha/Group A/part.stl"
    assert marker_paths.move_path("import/Alpha", composed) == "Maker/Alpha"
    assert marker_paths.move_path("import/Alpha2/part.stl", dir_pair()) == "import/Alpha2/part.stl"
    assert marker_paths.move_path("import/Alpha/part.stl", [("import/Alpha/part.stl", "Sorted/part.stl", "file")]) == (
        "Sorted/part.stl"
    )
    assert marker_paths.move_path("import/Alpha/part.stl.copy", [("import/Alpha/part.stl", "Sorted/part.stl", "file")]) == (
        "import/Alpha/part.stl.copy"
    )
    assert marker_paths.move_path("import/Alpha/Group/part.stl", [("import/Alpha/part.stl", "Sorted/part.stl", "file")]) == (
        "import/Alpha/Group/part.stl"
    )


def test_move_marker_projects_every_path_field_and_carries_every_other_key() -> None:
    """``key``, ``rel_dir``, ``cover.rel_path``, ``archive`` and the extract twin/archive move.

    The FULL dict is asserted, so an untouched key is provably untouched: the
    detector, confidence, shape, rule, origin, enrichment, operator, groups and
    ``twin_verified`` are byte-identical, and the cover's ``asset_id``,
    ``reason`` and ``group`` do not move with its path.

    Mutation: patch only ``key``/``rel_dir`` (what the review used to project) and
    the cover and archive twin still name the pre-move directory - the bug the
    ticket reproduced.
    """
    original = marker()
    snapshot = deepcopy(original)

    assert marker_paths.move_marker(original, dir_pair()) == moved_marker()
    assert original == snapshot, "the input marker is never mutated"


def test_an_identity_key_is_never_rewritten_while_its_rel_dir_still_is() -> None:
    """A ``zip-project:``/``archive:`` key is an IDENTITY, not a path; ``rel_dir`` still moves.

    Both doors write keys with a ``:`` separator that no storage path can carry,
    so projecting them through a path move would invent a root. The full dict is
    asserted each time.

    Mutation: project every string ``key`` and a zip-project row names a path
    that matches nothing, which is the identity key the drift walk forbids.
    """
    zip_project = {
        "key": "zip-project:https://www.thingiverse.com/thing:123",
        "rel_dir": "import/Alpha",
        "source": "zip-project-import",
        "detector": "zip-project",
        "cover": {"asset_id": "asset-1", "rel_path": "import/Alpha/cover.jpg"},
    }

    assert marker_paths.move_marker(zip_project, dir_pair()) == {
        "key": "zip-project:https://www.thingiverse.com/thing:123",
        "rel_dir": "Thingiverse/Alpha",
        "source": "zip-project-import",
        "detector": "zip-project",
        "cover": {"asset_id": "asset-1", "rel_path": "Thingiverse/Alpha/cover.jpg"},
    }

    extract_marker = {
        "key": "archive:Thingiverse/x.zip",
        "rel_dir": "import/Alpha",
        "origin": "archive_extract",
        "archive_extract": {"twin": "import/Alpha", "archive": "import/Alpha/_source/x.zip"},
    }

    assert marker_paths.move_marker(extract_marker, dir_pair()) == {
        "key": "archive:Thingiverse/x.zip",
        "rel_dir": "Thingiverse/Alpha",
        "origin": "archive_extract",
        "archive_extract": {"twin": "Thingiverse/Alpha", "archive": "Thingiverse/Alpha/_source/x.zip"},
    }


def test_group_relative_archive_relative_and_id_values_survive_byte_identically() -> None:
    """Group names, archive-relative evidence and ids are not folder paths.

    ``groups[].name`` is RELATIVE to the walk root; ``archive_extract``'s
    ``common_root``/``groups``/``planned``/``resolved``/``fingerprint`` describe
    the archive's listing; ``cover.asset_id`` names a row. None of them may be
    projected, or the marker starts lying about files it never measured.

    Mutation: project every string in the marker and a group called ``Group A``
    becomes ``Thingiverse/Alpha/Group A`` - a name no path contains.
    """
    original = marker()

    moved = marker_paths.move_marker(original, dir_pair())

    assert moved["groups"] == original["groups"]
    assert moved["archive_extract"]["common_root"] == original["archive_extract"]["common_root"]
    assert moved["archive_extract"]["groups"] == original["archive_extract"]["groups"]
    assert moved["archive_extract"]["planned"] == original["archive_extract"]["planned"]
    assert moved["archive_extract"]["resolved"] == original["archive_extract"]["resolved"]
    assert moved["archive_extract"]["fingerprint"] == original["archive_extract"]["fingerprint"]
    assert moved["cover"]["asset_id"] == original["cover"]["asset_id"]
    assert moved["twin_verified"] is True


def test_an_archive_outside_the_moved_subtree_stays_where_it_is() -> None:
    """A ``.zip`` moves only when it sits inside a moved subtree - which is ``move_path``'s rule.

    The full dict is asserted: the marker's ``key``/``rel_dir``/cover move
    because they name ``import/Alpha``, while both archive fields stay under
    ``import/Beta``.

    Mutation: rewrite every archive unconditionally and a marker naming a twin
    in an untouched folder points at a file nobody moved.
    """
    original = marker()
    original["archive"] = "import/Beta/Alpha.zip"
    original["archive_extract"]["twin"] = "import/Beta/Alpha.zip"
    original["archive_extract"]["archive"] = "import/Beta/_source/Alpha.zip"

    expected = moved_marker()
    expected["archive"] = "import/Beta/Alpha.zip"
    expected["archive_extract"]["twin"] = "import/Beta/Alpha.zip"
    expected["archive_extract"]["archive"] = "import/Beta/_source/Alpha.zip"

    assert marker_paths.move_marker(original, dir_pair()) == expected


def test_move_marker_does_not_mutate_its_argument_and_tolerates_markers_with_no_paths() -> None:
    """A pure projection: a NEW dict out, and markers with nothing to project back unchanged.

    ``{}`` is a project with no marker, and a non-dict ``cover`` is a column a
    human may have edited; neither may raise, and neither may be rewritten. The
    nested dicts are copies too: mutating the answer cannot change the input.

    Mutation: mutate the marker in place and the caller's row object changes
    without a commit; assume ``cover`` is a dict and a malformed column 500s the
    move that was only supposed to rewrite paths.
    """
    original = marker()
    snapshot = deepcopy(original)

    moved = marker_paths.move_marker(original, dir_pair())

    assert moved is not original
    assert original == snapshot
    moved["cover"]["rel_path"] = "tampered"
    assert original["cover"]["rel_path"] == "import/Alpha/Group A/cover.jpg"

    assert marker_paths.move_marker({}, dir_pair()) == {}
    odd = {"detector": "generic-bundle", "cover": "not a dict", "groups": [{"name": "Group A"}]}
    assert marker_paths.move_marker(odd, dir_pair()) == odd
    assert odd["cover"] == "not a dict"
