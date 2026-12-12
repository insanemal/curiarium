"""Whether a bundle folder has grown since its project was made (Mf-8i04).

The one contract both surfaces ask: the per-project route
(``GET /project/{project_id}/bundle-drift``) and the Review queue's
already-created row. Two surfaces that computed this separately could disagree
about the same folder, and the number is the ACT button's own evidence, so they
share these functions instead.

Drift is a set difference over rows the app already holds - the assets
registered under the marker's walk root, minus the project's membership rows -
computed on every read and never stored. A stored count is a false count the
moment a rescan registers the next part.

**The walk root has two key spaces.** A detection marker's ``key`` is the
storage-relative path ``bundle_service._create_one`` wrote
(``key = row["rel_path"]``) and its ``rel_dir`` is the same path; a zip-project
marker's ``key`` is an IDENTITY (``zip-project:<canonical url>``) - a prefix
query on it matches nothing, which is the false zero ADR 0010 Decision 26
forbids - while its ``rel_dir`` may legitimately be ``None``. So the walk root
is ``rel_dir`` when it names one, otherwise the detection door's own ``key``,
otherwise nothing at all: ``unknown`` is the honest answer, never ``0``.

**The set is MODEL-scoped, by the scan's own rule.** ``registered minus member``
over every asset reads the support files a create never attaches (every
``cover.jpg`` and ``notes.txt``) as drift, so a fresh project would prompt
immediately; the measured compound tree reads 26 naive against an honest 0. The
predicate is ``library_scan.is_counted_model`` - the basename model rule the
scan itself registers by (Mf-94od) - and it is deliberately NOT described as
"the set ``find_existing_project`` uses": that containment is the candidate's
own ``_own_paths`` tested for a model SUFFIX, so the two diverge in both
directions (that one counts an AppleDouble ``._a.stl`` and excludes a nested
child bundle's paths; this one does the opposite in both places), and
``test_drift_is_model_scoped_so_support_files_are_never_drift`` pins the first.
The nested-bundle breadth is accepted and recorded in the ADR, and the
excluded-group subtraction below is a third place drift is deliberately
STRICTER than that containment.

**Three states, exhaustive**, because count honesty has two owners (the server
picks the state, the client formats the number):

* ``not_applicable`` - no ``_bundle`` marker (a hand-made project, or malformed
  metadata): no notice, and no count at all;
* ``known`` - a walk root exists and still holds a registered row, so ``count``
  is the honest number and ``0`` renders as no notice, never as a rendered zero;
* ``unknown`` - the marker names no path this module may prefix-query (a
  zip-project identity with no ``rel_dir``), or it names a root no registered
  row still lives under: the client renders an en dash.

**A stale walk root is ``unknown``, not a zero.** ``rel_dir`` is a creation-time
path, and before Mf-g0ut nothing rewrote it when the folder was renamed, so a
root that still holds no registered row is a directory the library no longer
sees, and a ``0`` there is exactly the false zero the ticket forbids: the state
is ``unknown``. Presence is asked of REGISTERED ROWS, not of the folder table,
because the route may not spend a statement on it. The recorded tradeoff: a
bundle root whose registered rows were all deleted (or a folder that exists on
disk with nothing registered under it) now answers ``unknown`` - an en dash -
where it used to answer ``known``/0. That is the conservative direction, an en
dash instead of a zero the server cannot support.

**The walk root is now FOLLOWED (Mf-g0ut).** The move primitive rewrites the
marker's path fields (`marker_paths` owns which ones; `move_service.apply_rows`
is the one caller), so a rename or a filing carries ``rel_dir`` with the folder
and the read never sees the old path at all. A marker that is stale anyway -
hand-written, or written by a release before the primitive carried it - heals
ONCE on the read: ``reroot`` searches the recorded root's own leaf among the
project's member DIRECTORY paths and accepts exactly one candidate that covers
EVERY member. That is the smallest honest answer rather than a background
repair: nothing is written, no migration runs, and a read still writes NOTHING.
When the heal cannot name a root the answer stays ``unknown``, never a guessed
root and never a zero - the same never-a-false-zero rule, now with one more way
to satisfy it and no new way to break it.

**An excluded group is subtracted.** A compound create with ``exclude_groups``
leaves that group's models registered and unattached by design, so including
them would prompt forever and "Add them" would attach exactly what the operator
excluded. This is deliberately STRICTER than ``find_existing_project``'s
containment, which ignores the exclusion; the divergence is pinned by its own
test rather than left to be discovered.

**The layout is the same rows, decorated (Mf-9ooc).** ``attribute_tree`` puts this
project's ``members`` count on each of the engine's nodes and returns the root's
own count, from the rows ``project_drift`` already read - no second query, and
the node's ``models`` stays the engine's on-disk subtree count. ``members`` is a
SUBTREE count too - the node's own attributed members plus every descendant's -
so a collapsed node's header is honest about everything inside it. A member is
attributed to the DEEPEST declared ancestor of its walk-root-relative directory,
so each held model is in exactly one bucket and nothing is counted twice; a
member at the walk root is ``root_members``; a member held from outside the walk
root is in neither (the client names it). Because the attribution is one bucket
per member, ``sum(top-level members) + root_members`` is the held model assets
under the root. The tree is measured from disk by the injected ``groups_of``,
never from the marker, and is empty for every state but ``known``.

Pure except for ``project_drift``, the one DB door: literals in, an ordered set
out, so every rule above is testable without a database.
"""

from typing import Callable, Iterable, List, Mapping, Optional, Sequence, Tuple

from sqlmodel import Session, func, select

import library_scan
import project_service
from models import Asset, Project, ProjectAsset

DRIFT_NOT_APPLICABLE = "not_applicable"
DRIFT_KNOWN = "known"
DRIFT_UNKNOWN = "unknown"


def _non_empty_string(value: object) -> Optional[str]:
    """``value`` stripped when it is a non-empty string, otherwise ``None``.

    A marker is JSON from a column a human may have edited, so every read here
    has to survive a number, a list or a blank string without trusting it.
    """
    if isinstance(value, str):
        stripped = value.strip()
        if stripped:
            return stripped
    return None


def walk_root(marker: Mapping[str, object]) -> Optional[str]:
    """The storage-relative subtree a marker's assets live under, or ``None``.

    ``rel_dir`` first: both doors record it, and a zip-project may set it while
    its ``key`` is an identity. Then the detection door's ``key`` - that door is
    the only one that never writes a ``source``, and ``_create_one`` puts the
    row's storage-relative path there. A marker carrying a ``source`` has an
    identity ``key``, so with no ``rel_dir`` there is no path to walk: ``None``,
    never the key (Decision 26).
    """
    root = _non_empty_string(marker.get("rel_dir"))
    if root is not None:
        return root
    if marker.get("source"):
        return None
    return _non_empty_string(marker.get("key"))


def has_rows_under(registered: Iterable[Tuple[str, str, int]], root: str) -> bool:
    """Whether ANY registered row lives under ``root``; the presence probe.

    A root nothing is registered under is a directory the library no longer
    sees - a renamed folder leaves the marker's ``rel_dir`` pointing at a path
    the library has moved away from - and ``0`` there is the false zero the
    ticket forbids, so the caller answers ``unknown`` instead.

    Path-boundary honest: ``import/Alpha2/x.stl`` is not under ``import/Alpha``.
    """
    prefix = root + "/"
    for _asset_id, storage_path, _size in registered:
        if isinstance(storage_path, str) and storage_path.startswith(prefix):
            return True
    return False


def reroot(root: str, member_paths: Iterable[str]) -> Optional[str]:
    """The current root of a stale marker, searched among the project's own members.

    The recorded root's own leaf (its last segment) is what a filing or a
    relocation PRESERVES: the parent moves, the name does not - ``import/Alpha``
    becomes ``Thingiverse/Alpha``. So for every member path, walk that member's
    DIRECTORY segments from the deepest up and stop at the first segment EQUAL
    to the leaf; that directory is the member's candidate. A folder that was
    RENAMED as well cannot heal from the leaf alone, so it keeps the en dash -
    the accepted cost, named. Exactly ONE distinct candidate must exist AND
    cover every member path (``path.startswith(candidate + "/")``) - then it is
    the current root.

    Otherwise ``None``, every time: zero candidates, several same-named
    candidates, no members at all, any non-string/blank member path, and a
    candidate identical to the recorded root (there is nothing to heal, and
    re-asking presence at the recorded root would only spend a statement).
    Accepted cost, stated: a project with two same-named candidate folders, or
    one holding a member from outside its root, keeps the en dash - the
    conservative direction, and never a false ``0``.

    Pure: literals in, an answer out, and no DB access at all.
    """
    leaf = root.rsplit("/", 1)[-1]
    if not leaf:
        return None
    candidates: set = set()
    paths: List[str] = []
    for path in member_paths:
        if not isinstance(path, str) or not path:
            return None
        paths.append(path)
        directories = path.split("/")[:-1]
        for index in range(len(directories), 0, -1):
            if directories[index - 1] == leaf:
                candidates.add("/".join(directories[:index]))
                break
    if len(candidates) != 1:
        return None
    candidate = candidates.pop()
    if candidate == root:
        return None
    prefix = candidate + "/"
    if not all(path.startswith(prefix) for path in paths):
        return None
    return candidate


def classify(
    marker: object,
    *,
    root_present: Callable[[str], bool],
    reroot: Optional[Callable[[str], Optional[str]]] = None,
) -> Tuple[str, Optional[str]]:
    """``(state, walk_root)`` for one ``_bundle`` marker; the three cases, exhaustive.

    ``walk_root`` is ``None`` unless the state is ``known``, so a caller cannot
    prefix-query a state that has no honest root. Anything that is not a
    non-empty dict - ``{}`` for a project with no marker, a string a malformed
    metadata column produced - is ``not_applicable``: there is no question to
    answer, which is not the same answer as zero.

    A walk root that exists but holds no registered row (``root_present`` says
    ``False``) is ``unknown``, never ``known``/0; but before it gives up it asks
    the ``reroot`` hook AT MOST ONCE for the project's current root. When the
    hook answers, presence is re-asked at THAT root - ``known`` with the healed
    root when a row lives there, ``unknown``/``None`` when it does not - so a
    stale marker heals from the project's own members, and a hook that cannot
    name a root still never promises a zero. The hook is never consulted when
    there is no walk root (an identity-key marker) and never when the recorded
    root already holds a row, so a healthy read pays nothing for it.

    ``root_present`` is consulted AT MOST ONCE PER ROOT ASKED (the recorded root,
    then possibly the healed one), and the healing hook at most once in total.

    Mutation: drop the presence check and a renamed folder answers ``known``/0
    forever; drop the hook and a filed project reads ``unknown`` with no tree.
    """
    if not isinstance(marker, Mapping) or not marker:
        return DRIFT_NOT_APPLICABLE, None
    root = walk_root(marker)
    if root is None:
        return DRIFT_UNKNOWN, None
    if root_present(root):
        return DRIFT_KNOWN, root
    if reroot is not None:
        healed = reroot(root)
        if healed is not None and root_present(healed):
            return DRIFT_KNOWN, healed
    return DRIFT_UNKNOWN, None


def excluded_prefixes(root: str, marker: Mapping[str, object]) -> Tuple[str, ...]:
    """The ``root/<group>/`` prefixes of every group the marker records as excluded.

    ``groups`` is the marker's creation-time snapshot; only an explicit
    ``included: False`` subtracts (a group created before the flags existed, or
    one included as usual, subtracts nothing). De-duplicated and order-stable so
    the same marker always yields the same tuple.
    """
    groups = marker.get("groups")
    if not isinstance(groups, list):
        return ()
    prefixes: List[str] = []
    for group in groups:
        if not isinstance(group, Mapping):
            continue
        if group.get("included") is not False:
            continue
        name = _non_empty_string(group.get("name"))
        if name is None:
            continue
        prefixes.append(f"{root}/{name}/")
    return tuple(dict.fromkeys(prefixes))


def drift_asset_ids(
    registered: Iterable[Tuple[str, str, int]],
    *,
    root: str,
    prefixes: Sequence[str] = (),
    is_member: Optional[Callable[[str], bool]] = None,
) -> List[str]:
    """The registered MODEL ids under ``root`` this project does not hold.

    ``registered`` is ``(asset id, storage path, size)`` rows, already read by the
    caller (one statement for a whole report). A row is drift only when all of:

    * its ``storage_path`` is a non-empty string, and
    * the path is under ``root + "/"``, and
    * the path is not under an excluded prefix (an empty tuple drops nothing:
      ``str.startswith(())`` is ``False``), and
    * the project does not already hold the asset, and
    * ``library_scan.is_counted_model`` calls it a model the scan would
      register - the measured rule that keeps ``cover.jpg``/``notes.txt`` and
      AppleDouble ``._*.stl`` copies from ever reading as new parts.

    Ordered by ``(storage_path, asset id)``: the answer is a property of the
    disk, never of the row order a query happened to return.
    """
    prefix = root + "/"
    # `str.startswith(())` is False, so an empty tuple drops nothing.
    excluded = tuple(prefixes)
    keep: List[Tuple[str, str]] = []
    for asset_id, storage_path, size in registered:
        if not isinstance(storage_path, str) or not storage_path:
            continue
        if not storage_path.startswith(prefix):
            continue
        if storage_path.startswith(excluded):
            continue
        if is_member is not None and is_member(asset_id):
            continue
        if not library_scan.is_counted_model(storage_path, int(size or 0)):
            continue
        keep.append((storage_path, asset_id))
    return [asset_id for _, asset_id in sorted(keep)]


def project_drift(
    session: Session,
    project: Project,
    *,
    groups_of: Optional[Callable[[str], dict]] = None,
) -> Tuple[str, Optional[int], List[str], Optional[dict]]:
    """``(state, count, asset ids, tree)`` for one project: the route's one DB door.

    The marker is read from the project row the caller already holds, so the
    non-``known`` states cost no statement at all. ONE prefix SELECT per root
    answers both questions ``known`` asks - whether the root still holds a
    registered row (the presence probe ``classify`` needs) and, for each row it
    does hold, whether this project already holds the asset (a correlated
    ``EXISTS`` flag) - and it is run lazily from inside the presence callable,
    so ``not_applicable`` and ``unknown`` with no root still run no prefix
    query. The id list is then built by ``drift_asset_ids`` with that same
    membership flag, so the route and the report cannot answer differently.
    ``count`` is ``len(asset_ids)``: the number and the action are the same set.

    When the recorded root holds no row, ``classify`` asks the healing hook, and
    the hook runs a SECOND lazy closure: the project's member paths, read only
    then. A GET still writes NOTHING - the marker is left stale on the server and
    only the read heals.

    The measured cost, in the suite's authenticated harness: ``known`` is 3
    statements (the caller's auth lookup, the project row, one prefix SELECT),
    ``not_applicable`` and ``unknown``-with-no-root are 2, a HEALED root is 5
    (the stale-root prefix SELECT, the membership SELECT the heal needs, and the
    prefix SELECT at the healed root), and a stale root the hook cannot heal is
    4 - the two SELECTs and no third, because no root was found to ask about.

    ``tree`` is the project-contents layout (Mf-9ooc), and ``None`` unless the
    state is ``known``: a project with no marker, or with a root this server
    cannot walk, has no layout to show. When it is known, ``tree`` is
    ``{"root", "groups", "root_members", "truncated"}``: the engine's nodes,
    decorated with this project's ``members`` subtree counts by
    ``attribute_tree``, from the rows the one SELECT already read - so the tree
    adds NO statement. After a heal those are the rows of the SELECT at the
    HEALED root, and the normal path runs on it unchanged: ``groups_of(root)``
    measures the tree there, ``excluded_prefixes(root, marker)`` still subtracts
    by the marker's group NAMES (which is why a group name must stay
    walk-root-relative), and ``attribute_tree`` decorates from the healed rows.
    ``groups_of`` is the injected disk measurement
    (``bundle_service.project_groups`` in the route) because this module is the
    one ``bundle_service`` imports, not the other way round. ``None`` yields an
    EMPTY tree rather than a fabricated one: a caller that did not ask for the
    layout must not be handed an invented one.
    """
    marker = project_service.bundle_marker_of(project.metadata_json)
    rows: List[Tuple[str, str, int, bool]] = []
    read_for: Optional[str] = None

    def root_present(root: str) -> bool:
        """Run the prefix SELECT for ``root`` (once per root asked) and answer presence."""
        nonlocal read_for
        if read_for != root:
            rows.clear()
            prefix = root + "/"
            membership = (
                select(ProjectAsset.asset_id)
                .where(
                    ProjectAsset.project_id == project.id,
                    ProjectAsset.asset_id == Asset.id,
                )
                .exists()
                .label("is_member")
            )
            statement = (
                select(Asset.id, Asset.storage_path, Asset.size, membership)
                .where(
                    Asset.storage_path.is_not(None),
                    func.substr(Asset.storage_path, 1, len(prefix)) == prefix,
                )
                .order_by(Asset.storage_path, Asset.id)
            )
            rows.extend(
                (row[0], row[1], int(row[2] or 0), bool(row[3])) for row in session.exec(statement)
            )
            read_for = root
        return bool(rows)

    def member_paths() -> List[str]:
        """The project's own member paths; run only when the heal is first consulted."""
        statement = (
            select(Asset.storage_path)
            .join(ProjectAsset, ProjectAsset.asset_id == Asset.id)
            .where(
                ProjectAsset.project_id == project.id,
                Asset.storage_path.is_not(None),
            )
        )
        return [path for path in session.exec(statement).all() if isinstance(path, str)]

    def healed(recorded: str) -> Optional[str]:
        """The healing hook: the module-level ``reroot``, over lazily read members."""
        return reroot(recorded, member_paths())

    state, root = classify(marker, root_present=root_present, reroot=healed)
    if state != DRIFT_KNOWN or root is None:
        return state, None, [], None
    registered = [(asset_id, storage_path, size) for asset_id, storage_path, size, _member in rows]
    members = {asset_id for asset_id, _storage_path, _size, is_member in rows if is_member}
    asset_ids = drift_asset_ids(
        registered,
        root=root,
        prefixes=excluded_prefixes(root, marker),
        is_member=members.__contains__,
    )
    if groups_of is None:
        tree: dict = {"root": root, "groups": [], "root_members": 0, "truncated": False}
    else:
        measured = groups_of(root)
        decorated, root_members = attribute_tree(measured.get("groups") or [], rows, root=root)
        tree = {
            "root": root,
            "groups": decorated,
            "root_members": root_members,
            "truncated": bool(measured.get("truncated")),
        }
    return DRIFT_KNOWN, len(asset_ids), asset_ids, tree


def attribute_tree(
    nodes: Sequence[Mapping],
    registered: Iterable[Tuple[str, str, int, bool]],
    *,
    root: str,
) -> Tuple[List[dict], int]:
    """Decorate the engine's nodes with ``members``, and count the root's own.

    ``registered`` is ``(asset id, storage path, size, is_member)`` - the rows
    ``project_drift`` already read. A row counts only when it is a member AND
    ``library_scan.is_counted_model`` calls it a model (the same predicate the
    drift set uses, so the tree and the notice cannot disagree about what a model
    is). A member is attributed to the DEEPEST declared ancestor of its
    walk-root-relative directory - the node itself when the directory declares
    one - so every held model sits in exactly one bucket; a member whose
    directory declares no node climbs to its nearest declared ancestor.

    Returns ``(decorated_nodes, root_members)``; every node carries ``members``
    (0 when nothing is attributed to it anywhere in its subtree). ``members`` is
    a SUBTREE count - the node's own bucket plus every descendant's - the same
    shape as the engine's ``models``, so a collapsed node's header is honest
    about everything inside it. That roll-up is safe because each member is
    attributed to exactly ONE node (the deepest declared ancestor), so the
    identity ``sum(top-level members) + root_members == held model assets under
    root`` holds by summing ONLY the top level; nothing is counted twice. A
    member directly at the walk root is ``root_members``; a member held from
    OUTSIDE the walk root is in no node at all (membership is independent of
    location) - the client names it, server-side it is nothing.
    """
    declared = _declared_paths(nodes)
    counts: dict = {}
    root_members = 0
    prefix = root + "/"
    for _asset_id, storage_path, size, is_member in registered:
        if not is_member:
            continue
        if not isinstance(storage_path, str) or not storage_path.startswith(prefix):
            continue
        if not library_scan.is_counted_model(storage_path, int(size or 0)):
            continue
        relative = storage_path[len(prefix):]
        if "/" not in relative:
            root_members += 1
            continue
        owner = _deepest_declared(relative.rsplit("/", 1)[0], declared)
        if owner is None:
            # No declared ancestor at all (a row whose directory the tree no
            # longer carries): it is under the root and in no node, so the root
            # bucket is where it keeps the count honest.
            root_members += 1
            continue
        counts[owner] = counts.get(owner, 0) + 1
    return [_decorate(node, counts) for node in nodes], root_members


def _declared_paths(nodes: Sequence[Mapping]) -> set:
    """Every walk-root-relative path the engine's nodes declare, at any depth."""
    paths = set()
    for node in nodes:
        path = node.get("path")
        if isinstance(path, str):
            paths.add(path)
        paths.update(_declared_paths(node.get("children") or ()))
    return paths


def _deepest_declared(rel_dir: str, declared: set) -> Optional[str]:
    """``rel_dir`` itself if it declares a node, else its nearest declared ancestor."""
    parts = rel_dir.split("/") if rel_dir else []
    while parts:
        candidate = "/".join(parts)
        if candidate in declared:
            return candidate
        parts.pop()
    return None


def _decorate(node: Mapping, counts: Mapping[str, int]) -> dict:
    """One engine node with its project-held subtree count, children included."""
    children = [_decorate(child, counts) for child in node.get("children") or ()]
    decorated = {key: value for key, value in node.items() if key != "children"}
    own = int(counts.get(str(node.get("path")), 0))
    decorated["members"] = own + sum(child["members"] for child in children)
    decorated["children"] = children
    return decorated
