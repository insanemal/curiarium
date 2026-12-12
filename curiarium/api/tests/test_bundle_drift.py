"""The bundle-drift contract, from literals only (Mf-8i04).

`bundle_drift` is the one place the project route and the Review queue get their
answer, so the rules that matter are pinned without a database: which subtree a
marker names (the two key spaces), which registered rows count (models, not the
support files a create never attaches), which are subtracted (membership and an
excluded group), and the order of the answer. Each test names the mutation that
would red it, because every sentence in the module's docstring has to be pinned
somewhere.
"""

from typing import Dict, List, Tuple

import bundle_drift


def marker(**fields: object) -> dict:
    """One ``_bundle`` marker as a dict, so a test names only the fields it cares about."""
    return dict(fields)


def test_walk_root_reads_each_marker_shape() -> None:
    """The walk root is ``rel_dir``, else the detection door's own path ``key``, else nothing.

    A detection marker is what ``bundle_service._create_one`` writes: ``key`` and
    ``rel_dir`` are the same storage-relative path and no ``source`` is recorded.
    A zip-project marker writes ``key = "zip-project:<canonical url>"`` - an
    IDENTITY - so its ``rel_dir`` is the only path in it, and when that is None
    (a mixed-root, flat or one-part selection) there is NO root.

    Mutation: fall back to the identity key and the last case answers ``known``
    with a root that matches nothing - the false zero the ticket forbids.
    """
    detection = marker(key="import/Alpha", rel_dir="import/Alpha", source=None)
    assert bundle_drift.classify(detection, root_present=lambda _root: True) == (
        bundle_drift.DRIFT_KNOWN,
        "import/Alpha",
    )

    detection_without_rel_dir = marker(key="import/Beta", source=None)
    assert bundle_drift.walk_root(detection_without_rel_dir) == "import/Beta", "the detection key IS a path"

    zip_with_rel_dir = marker(
        key="zip-project:https://x/y", source="zip-project-import", rel_dir="import/Thing"
    )
    assert bundle_drift.classify(zip_with_rel_dir, root_present=lambda _root: True) == (
        bundle_drift.DRIFT_KNOWN,
        "import/Thing",
    )

    zip_without_rel_dir = marker(
        key="zip-project:https://x/y", source="zip-project-import", rel_dir=None
    )
    asked: List[str] = []
    state, root = bundle_drift.classify(
        zip_without_rel_dir, root_present=lambda root: asked.append(root) or True
    )

    assert (state, root) == (bundle_drift.DRIFT_UNKNOWN, None)
    assert root != zip_without_rel_dir["key"], "the identity key is never a walk root"
    assert asked == [], "no root means presence is never asked"


def test_classify_is_exhaustive_over_the_three_states() -> None:
    """No marker, a live root, a stale root and an identity with no path: one state each.

    ``{}`` is a hand-made project or a malformed metadata column - there is no
    question, which is not the same answer as zero. A non-dict (a string or a
    list where the ``_bundle`` object should be) is malformed the same way. A
    root that still holds a registered row is ``known``; a root nothing is
    registered under (a renamed folder) is ``unknown``.

    Mutation: map the no-marker case to ``known``/0 and the not_applicable
    assertion reds, and the client would render no notice but the server would be
    claiming to have measured something it never looked at.
    """
    assert bundle_drift.classify({}, root_present=lambda _root: True) == (bundle_drift.DRIFT_NOT_APPLICABLE, None)
    assert bundle_drift.classify(
        marker(key="import/Alpha", rel_dir="import/Alpha"), root_present=lambda _root: True
    ) == (
        bundle_drift.DRIFT_KNOWN,
        "import/Alpha",
    )
    assert bundle_drift.classify(
        marker(key="import/Alpha", rel_dir="import/Alpha"), root_present=lambda _root: False
    ) == (bundle_drift.DRIFT_UNKNOWN, None)
    assert bundle_drift.classify(
        marker(key="zip-project:https://x/y", source="zip-project-import", rel_dir=None),
        root_present=lambda _root: False,
    ) == (bundle_drift.DRIFT_UNKNOWN, None)
    for malformed in ("not a marker", ["groups"], 7, None):
        assert bundle_drift.classify(malformed, root_present=lambda _root: True) == (
            bundle_drift.DRIFT_NOT_APPLICABLE,
            None,
        )


def test_a_marker_whose_root_holds_no_registered_row_answers_unknown() -> None:
    """A renamed folder leaves the marker's ``rel_dir`` pointing at nothing registered.

    Presence is asked exactly once, of the walk root, and the answer decides the
    state: ``True`` is the honest ``known``, ``False`` is ``unknown`` with a
    ``None`` root so no caller prefix-queries a directory the library no longer
    sees.

    Mutation: drop the presence check and a renamed folder answers ``known``/0
    forever - the false zero the ticket forbids.
    """
    stale = marker(key="import/RenAlpha", rel_dir="import/RenAlpha")
    asked: List[str] = []

    def absent(root: str) -> bool:
        asked.append(root)
        return False

    assert bundle_drift.classify(stale, root_present=absent) == (bundle_drift.DRIFT_UNKNOWN, None)
    assert asked == ["import/RenAlpha"], "the probe is asked once, of the walk root"


def test_has_rows_under_respects_the_path_boundary() -> None:
    """Presence is a path-prefix question, not a string-prefix one.

    A sibling directory whose name merely starts with the root's - ``import/Alpha2``
    for ``import/Alpha`` - is NOT under the root, or a rename to a name sharing
    the old prefix would keep a stale root reading ``known``. An empty or
    missing ``storage_path`` is never under any root.

    Mutation: test ``startswith(root)`` without the boundary and the ``Alpha2``
    row makes the stale root answer ``known`` with a zero it cannot support.
    """
    rows: List[Tuple[str, object, int]] = [
        ("sibling", "import/Alpha2/x.stl", 40),
        ("blank", "", 40),
        ("empty", None, 40),
    ]

    assert bundle_drift.has_rows_under(rows, "import/Alpha") is False
    assert bundle_drift.has_rows_under([], "import/Alpha") is False
    assert bundle_drift.has_rows_under(rows + [("under", "import/Alpha/part.stl", 40)], "import/Alpha") is True


def test_excluded_prefixes_subtract_an_included_false_group() -> None:
    """Only an explicit ``included: False`` group is subtracted, once, in marker order.

    ``groups`` is a creation-time snapshot; a group included as usual (``True``)
    and a marker written before the flag existed (no ``included`` key) subtract
    nothing, because neither records an exclusion.

    Mutation: subtract every group name and a fresh compound project reports its
    attached parts as excluded; compare with ``is not False`` and a duplicated
    group becomes two prefixes.
    """
    excluded = bundle_drift.excluded_prefixes(
        "import/Compound",
        marker(
            groups=[
                {"name": "Edition One", "included": True},
                {"name": "Edition Two", "included": False},
                {"name": "Legacy", "model_count": 3},
                {"name": "Edition Two", "included": False},
                "not a group",
            ]
        ),
    )

    assert excluded == ("import/Compound/Edition Two/",)
    assert bundle_drift.excluded_prefixes("import/Compound", marker(groups=[])) == ()
    assert bundle_drift.excluded_prefixes("import/Compound", marker()) == ()


def test_drift_is_model_scoped_so_support_files_are_never_drift() -> None:
    """The measured rule: only registered MODELS under the root, not the create door's leftovers.

    The fake set is one row per shape the measured compound tree holds: an
    unattached model (the one real part), an already-membered model, a
    ``cover.jpg``, a ``notes.txt``, an AppleDouble ``._part.stl`` sidecar, a path
    outside the root and a model under an excluded group. Exactly the one
    unattached model comes back.

    Mutation: drop ``library_scan.is_counted_model`` and the image, the text and
    the AppleDouble sidecar count too - the naive difference the ticket measured
    as 26 at creation where the honest answer is 0.
    """
    rows: List[Tuple[str, str, int]] = [
        ("model-new", "import/Alpha/part.stl", 40),
        ("model-member", "import/Alpha/member.stl", 40),
        ("image-cover", "import/Alpha/cover.jpg", 40),
        ("text-notes", "import/Alpha/notes.txt", 40),
        ("appledouble", "import/Alpha/._part.stl", 40),
        ("outside", "import/Beta/part.stl", 40),
        ("excluded", "import/Alpha/Excluded/part.stl", 40),
    ]
    members = {"model-member"}

    asset_ids = bundle_drift.drift_asset_ids(
        rows,
        root="import/Alpha",
        prefixes=("import/Alpha/Excluded/",),
        is_member=members.__contains__,
    )

    assert asset_ids == ["model-new"]

    # The over-count is pinned, not described: without the model predicate the
    # same set also claims the preview and the README.
    naive = [
        asset_id
        for asset_id, path, _size in rows
        if path.startswith("import/Alpha/")
        and not path.startswith(("import/Alpha/Excluded/",))
        and asset_id not in members
    ]
    assert naive == ["model-new", "image-cover", "text-notes", "appledouble"]


def test_the_asset_ids_are_ordered_by_path_not_row_order() -> None:
    """The answer is a property of the disk: shuffled input yields the same ordered ids.

    Ordering by ``(storage_path, asset id)`` means two runs over the same tree
    cannot disagree because a query returned its rows differently.

    Mutation: return ids in input order and the two assertions disagree.
    """
    rows: List[Tuple[str, str, int]] = [
        ("b-model", "import/Alpha/z-part.stl", 40),
        ("a-model", "import/Alpha/a-part.stl", 40),
        ("same-path-b", "import/Alpha/m-part.stl", 40),
        ("same-path-a", "import/Alpha/m-part.stl", 40),
    ]
    expected = ["a-model", "same-path-a", "same-path-b", "b-model"]

    assert bundle_drift.drift_asset_ids(rows, root="import/Alpha") == expected
    assert bundle_drift.drift_asset_ids(list(reversed(rows)), root="import/Alpha") == expected


def test_the_accounting_of_the_fake_rows_is_what_the_ticket_measured() -> None:
    """A guard on the docstring's numbers: the naive set is a superset of the honest one.

    The module's docstring states the measured over-count in words (26 naive
    against 0 honest at creation on the compound tree). This pins the shape of
    that claim on literals - every honest id is in the naive set, and the naive
    set is strictly larger whenever any support file is registered - so the
    sentence cannot drift away from the predicate.

    Mutation: widen the honest predicate to every asset and the strict-superset
    assertion reds.
    """
    rows: Dict[str, Tuple[str, str, int]] = {
        "model": ("model", "import/Alpha/part.stl", 40),
        "image": ("image", "import/Alpha/cover.jpg", 40),
        "text": ("text", "import/Alpha/notes.txt", 40),
    }
    members = {"model"}

    honest = bundle_drift.drift_asset_ids(rows.values(), root="import/Alpha", is_member=members.__contains__)
    naive = [asset_id for asset_id, path, _size in rows.values() if asset_id not in members]

    assert honest == [], "an attached model and two support files are an honest zero"
    assert set(honest) < set(naive), "the naive difference is a strict superset where support files exist"


# --- the project contents tree (Mf-9ooc) ------------------------------------
#
# `attribute_tree` is the ONE place a held model is attributed to a node, so the
# project page's per-group counts and the drift set are computed from the same
# rows by the same predicate. Literals only: the engine's nodes in, the decorated
# nodes and the root's own count out.


def node(path: str, children: Tuple[dict, ...] = (), **fields: object) -> dict:
    """One engine node, as `proposal_engine._build_groups` writes it."""
    record = {
        "name": path.rsplit("/", 1)[-1],
        "path": path,
        "models": 1,
        "foreign": False,
        "separable": False,
        "children": list(children),
    }
    record.update(fields)
    return record


def wave_tree() -> List[dict]:
    """The fixture shape: `Core` with a nested `Accessories`, and `Legs` beside it."""
    return [node("Core", (node("Core/Accessories"),)), node("Legs")]


def members_by_path(decorated: List[dict]) -> Dict[str, int]:
    """Every decorated node's `members`, keyed by path, children included."""
    counts: Dict[str, int] = {}
    for record in decorated:
        counts[record["path"]] = record["members"]
        counts.update(members_by_path(record["children"]))
    return counts


def test_a_member_is_attributed_to_the_deepest_declared_ancestor() -> None:
    """Only the deepest declared ancestor owns a member; the reported count rolls up.

    `Core/Accessories/part-b.stl` is inside `Core` as well, so attributing to the
    first declared ancestor would count it twice; a directory BELOW a declared node
    climbs to it, so `Core/Accessories/deep` is `Core/Accessories` and not the root.
    The reported `members` is that ONE bucket plus every descendant's: `Core` holds
    one of its own and its child holds two, so `Core` reports 3 while nothing is
    counted twice (the top-level sum plus the root is still every held model).

    Mutation: attribute to the top-level group (or to every ancestor) and the
    per-node counts double-count; drop `members` from an unattributed node and the
    page cannot tell zero from missing; report only the own bucket and `Core`
    under-reports the two models its child holds.
    """
    rows: List[Tuple[str, str, int, bool]] = [
        ("a", "import/Wave One/Core/part-a.stl", 12, True),
        ("b", "import/Wave One/Core/Accessories/part-b.stl", 12, True),
        ("c", "import/Wave One/Core/Accessories/deep/part-c.stl", 12, True),
        ("d", "import/Wave One/Legs/Extra/part-d.stl", 12, True),
    ]

    decorated, root_members = bundle_drift.attribute_tree(
        wave_tree(), rows, root="import/Wave One"
    )

    # `Core/Accessories` owns part-b and deep/part-c; `Core` owns part-a and then
    # rolls its child up; `Legs` owns part-d through its undeclared `Extra`.
    assert members_by_path(decorated) == {"Core": 3, "Core/Accessories": 2, "Legs": 1}
    assert root_members == 0
    assert sum(record["members"] for record in decorated) + root_members == 4, (
        "the top-level sum is every attributed member exactly once"
    )
    assert all("members" in record for record in decorated)
    assert all("members" not in record for record in wave_tree()), (
        "the engine's own nodes carry no members - that count is this module's to add"
    )


def test_a_member_at_the_walk_root_is_a_root_member() -> None:
    """A model directly at the walk root has no node, and an undeclared directory climbs to it.

    The walk root is the last ancestor standing: a member in a directory the tree no
    longer carries (a row registered before a hand-moved file, say) is a root member
    too, because it is under the root and in no declared node.

    Mutation: drop root members on the floor and `sum(members) + root_members` stops
    equalling the held models under the root.
    """
    decorated, root_members = bundle_drift.attribute_tree(
        wave_tree(),
        [
            ("loose", "import/Wave One/loose.stl", 12, True),
            ("undeclared", "import/Wave One/Undeclared/x.stl", 12, True),
        ],
        root="import/Wave One",
    )

    assert root_members == 2
    assert set(members_by_path(decorated).values()) == {0}


def test_a_member_outside_the_walk_root_is_in_no_node() -> None:
    """Membership is independent of location: held from elsewhere means named by the client only.

    `import/Elsewhere/stray.stl` is genuinely held (it is a member row), but it is
    not under the walk root, so it is in no node and in no root count - the tree
    must not invent a home for it. A non-member under the root is not counted
    either: the tree counts MEMBERS, not registered files.

    Mutation: attribute by suffix (or drop the root prefix check) and a held file
    from another folder is reported inside this project's tree.
    """
    decorated, root_members = bundle_drift.attribute_tree(
        wave_tree(),
        [
            ("elsewhere", "import/Elsewhere/stray.stl", 12, True),
            ("stranger", "import/Wave One/Core/not-mine.stl", 12, False),
        ],
        root="import/Wave One",
    )

    assert root_members == 0
    assert set(members_by_path(decorated).values()) == {0}


def test_a_non_model_member_never_reaches_the_tree() -> None:
    """The tree counts models by the scan's own rule, so a cover and an AppleDouble copy are nothing.

    `library_scan.is_counted_model` is the predicate the drift set already uses, so
    the page's per-group count and the drift notice cannot disagree about what a
    model is. An AppleDouble `._a.stl` is a `.stl` by suffix and still not a model.

    Mutation: count every member row and a group's badge is inflated by the
    `cover.jpg` the create door never attached.
    """
    decorated, root_members = bundle_drift.attribute_tree(
        wave_tree(),
        [
            ("cover", "import/Wave One/Core/cover.jpg", 12, True),
            ("appledouble", "import/Wave One/Core/._part-a.stl", 12, True),
            ("part", "import/Wave One/Core/part-a.stl", 12, True),
        ],
        root="import/Wave One",
    )

    assert members_by_path(decorated) == {"Core": 1, "Core/Accessories": 0, "Legs": 0}
    assert root_members == 0


def test_the_engines_own_keys_survive_the_decorating() -> None:
    """The decorated node is the engine's node plus `members`, never a re-spelling.

    `bundle_service.group_tree` is the one author of the wire vocabulary; this
    function may only ADD the project's count. A node that hit the engine's child or
    depth cap keeps its `truncated`, and every other field is copied untouched.

    Mutation: rebuild the record here (or drop `truncated`) and the served tree
    loses the engine's own warning about a partial subtree.
    """
    engine_nodes = [
        node("Core", (node("Core/Accessories", truncated=True),), truncated=True, models=7, foreign=True)
    ]

    decorated, _root = bundle_drift.attribute_tree(
        engine_nodes, [("a", "import/Wave One/Core/part-a.stl", 12, True)],
        root="import/Wave One",
    )

    assert set(decorated[0]) == set(engine_nodes[0]) | {"members"}, (
        "the node is the engine's, plus one added count"
    )
    assert decorated[0]["truncated"] is True
    assert decorated[0]["models"] == 7
    assert decorated[0]["foreign"] is True
    assert decorated[0]["children"][0]["truncated"] is True
    assert decorated[0]["children"][0]["members"] == 0
    assert set(decorated[0]["children"][0]) == set(engine_nodes[0]["children"][0]) | {"members"}


# --- the current-root rule (Mf-g0ut) ----------------------------------------
#
# A relocated folder keeps its leaf and changes its parent, so the marker's
# creation-time root is stale while the project's own members name the directory
# it moved to. `reroot` is the pure answer and `classify`'s hook is the
# at-most-once way the route asks for it; a zero is never a fallback.


def test_reroot_finds_the_recorded_leaf_among_the_member_directories() -> None:
    """Exactly one same-leaf directory covering every member is the current root.

    The recorded root ``import/Alpha`` is stale, and the project's members live
    under ``Thingiverse/Alpha``: that directory carries the recorded root's own
    leaf, so it is the one candidate and it covers every member path (a nested
    group is under it too). Zero candidates, two same-named directories, one
    member held from outside the only candidate, no members, and the recorded
    root itself are all ``None`` - the en dash, never a guessed root.

    Mutation: accept the first candidate, or a candidate that does not cover
    every member, and a member held from elsewhere is silently attributed to
    another folder's tree.
    """
    root = "import/Alpha"
    members = ["Thingiverse/Alpha/part-a.stl", "Thingiverse/Alpha/Group/part-b.stl"]

    assert bundle_drift.reroot(root, members) == "Thingiverse/Alpha"
    assert bundle_drift.reroot(root, ["import/Beta/part.stl"]) is None, "zero candidates"
    assert bundle_drift.reroot(
        root, ["Makers/One/Alpha/a.stl", "Makers/Two/Alpha/b.stl"]
    ) is None, "two same-named candidates"
    assert bundle_drift.reroot(
        root, ["Thingiverse/Alpha/a.stl", "Elsewhere/b.stl"]
    ) is None, "one member outside the only candidate"
    assert bundle_drift.reroot(root, []) is None, "no members means no evidence"
    assert bundle_drift.reroot(root, ["import/Alpha/part.stl"]) is None, (
        "a candidate equal to the recorded root has nothing to heal"
    )


def test_a_stale_marker_root_heals_once_through_the_reroot_hook() -> None:
    """A miss at the recorded root asks the hook once and re-asks presence at its answer.

    ``classify`` owns the sequence: the recorded root holds no row, the hook names
    the project's current root, and presence at THAT root decides ``known``.

    Mutation: ask ``root_present`` at the stale root and stop (today's answer) and
    a filed project reads ``unknown`` with no tree.
    """
    stale = marker(key="import/Alpha", rel_dir="import/Alpha")
    healed = "import/AlphaTwo"
    asked: List[str] = []

    def reroot(root: str) -> str:
        asked.append(root)
        return healed

    assert bundle_drift.classify(
        stale, root_present=lambda root: root == healed, reroot=reroot
    ) == (bundle_drift.DRIFT_KNOWN, healed)
    assert asked == ["import/Alpha"], "the hook is asked once, of the recorded root"


def test_the_reroot_hook_is_asked_at_most_once_and_only_after_a_miss() -> None:
    """Four legs: present root, identity marker, a miss, and a miss the hook cannot heal.

    (i) a recorded root that holds a row never asks the hook; (ii) an identity
    marker has no walk root, so it never asks either; (iii) a miss asks the hook
    exactly once and ``root_present`` once per root; (iv) a healed root that also
    holds no row answers ``unknown``/``None``, not a zero at either root.

    Mutation: call the hook unconditionally and a healthy read pays a membership
    query it never needed; ask it twice and the cost of one stale read doubles.
    """
    live = marker(key="import/Alpha", rel_dir="import/Alpha")
    hook_calls: List[str] = []
    present_at_live: List[str] = []

    def hook(root: str) -> str:
        hook_calls.append(root)
        return "import/Elsewhere"

    assert bundle_drift.classify(
        live, root_present=lambda root: present_at_live.append(root) or True, reroot=hook
    ) == (bundle_drift.DRIFT_KNOWN, "import/Alpha")
    assert hook_calls == [], "a recorded root that holds a row never asks the hook"
    assert present_at_live == ["import/Alpha"]

    identity = marker(key="zip-project:https://x/y", source="zip-project-import", rel_dir=None)
    assert bundle_drift.classify(
        identity, root_present=lambda _root: False, reroot=hook
    ) == (bundle_drift.DRIFT_UNKNOWN, None)
    assert hook_calls == [], "an identity marker has no walk root to heal"

    missing = marker(key="import/Alpha", rel_dir="import/Alpha")
    asked: List[str] = []

    def present_at_healed(root: str) -> bool:
        asked.append(root)
        return root == "import/AlphaTwo"

    def heal(root: str) -> str:
        hook_calls.append(root)
        return "import/AlphaTwo"

    assert bundle_drift.classify(missing, root_present=present_at_healed, reroot=heal) == (
        bundle_drift.DRIFT_KNOWN,
        "import/AlphaTwo",
    )
    assert hook_calls == ["import/Alpha"]
    assert asked == ["import/Alpha", "import/AlphaTwo"], "presence is asked once per root"

    hook_calls.clear()
    asked.clear()
    assert bundle_drift.classify(
        missing, root_present=lambda root: asked.append(root) or False, reroot=heal
    ) == (bundle_drift.DRIFT_UNKNOWN, None)
    assert hook_calls == ["import/Alpha"]
    assert asked == ["import/Alpha", "import/AlphaTwo"]


def test_a_healing_hook_that_answers_nothing_never_promises_a_zero() -> None:
    """A hook that cannot name a current root leaves the answer ``unknown``, never ``known``/0.

    The recorded root holds no row and the hook answers ``None``: the state is
    ``unknown`` with a null count, because the server has no directory it can
    measure. A ``known``/0 here would be the false zero the ticket forbids.

    Mutation: fall back to the recorded root when healing fails and the page
    claims a measurement of a directory nothing is registered under.
    """
    stale = marker(key="import/Gone", rel_dir="import/Gone")
    calls: List[str] = []

    def cannot_heal(root: str) -> None:
        calls.append(root)

    assert bundle_drift.classify(
        stale, root_present=lambda _root: False, reroot=cannot_heal
    ) == (bundle_drift.DRIFT_UNKNOWN, None)
    assert calls == ["import/Gone"]
