"""Which ``_bundle`` fields NAME a folder, and how a move carries them (Mf-g0ut).

A project's ``metadata_json["_bundle"]`` records the storage-relative folder it
was created at. Filing a project moves ``<maker>/<drop>`` to ``<maker>/``, a
folder rename changes the parent, and an archive extract relocates the tree it
unpacked - so every marker field that recorded the OLD path has to follow the
move, or ``GET /project/{id}/bundle-drift`` walks a directory the library no
longer sees, the project page loses its group tree and the banner shows an en
dash. This module is the ONE owner of the derived set of path-valued fields: a
path rule, not a marker rule, so it is testable from literals without a database
and every door onto the mover gets the behaviour from one call.

The audit, key by key, is the whole point of the projection:

* ``key`` - a path ONLY when it is one. The detection door writes the row's
  storage-relative path here, so it follows the move; the zip-project and
  archive doors write IDENTITIES (``zip-project:<url>``, ``archive:<path>``),
  which name a source rather than a folder and would invent a root if projected.
  ``IDENTITY_PREFIXES`` is that refusal, spelled once.
* ``rel_dir`` - the walk root every drift read prefixes, so it moves whenever
  the subtree does.
* ``cover.rel_path`` - the cover file's path. It moves when it is inside the
  moved subtree and stays when it is not (``move_path`` decides), because a
  cover held from another folder is a real cover that did not move.
* ``archive_extract.twin`` / ``archive_extract.archive`` and the top-level
  ``archive`` - each is a storage-relative path to a ``.zip``. They follow only
  when the file sits inside a moved subtree; a twin in an untouched folder keeps
  its path.
* ``groups`` - the marker's flat group list. Its ``name`` is RELATIVE to the walk
  root, never a storage path (MEASURED at creation and suffixed by
  ``excluded_prefixes``), so projecting it would turn ``Group A`` into
  ``Thingiverse/Alpha/Group A``, a name no path contains.
* ``archive_extract.common_root`` / ``archive_extract.groups`` /
  ``archive_extract.planned`` / ``archive_extract.resolved`` /
  ``archive_extract.fingerprint`` - the archive's own listing: archive-relative
  names, counts and a digest. None of them describe the library's folders.
* ``cover.asset_id`` - an id, not a path; a row keeps its id wherever its bytes
  land. ``cover.reason`` / ``cover.group`` are evidence and a group name.
* ``detector``, ``confidence``, ``shape``, ``rule``, ``origin``, ``enrichment``,
  ``operator``, ``twin_verified`` - provenance and operator intent. A move
  changes where the files are, never what was measured about them.

What this module deliberately does NOT do:

* It does not move bytes, write the ledger, touch a folder/asset row or decide
  WHETHER a move should happen. ``move_service`` owns the bytes and the rows;
  this module owns only the marker projection, and ``move_service.apply_rows``
  is its one caller so every door that moves a folder (the folder door's rename
  and its convergence branch, the operations runner's ``move`` step, and
  ``undo_ledger``'s replay) carries the marker at once.
* It does not touch the legacy ``_archive_project`` block or any non-underscore
  metadata key. That block is a separate, hand-maintained record and the print
  settings are the operator's; ``rekey_projects`` writes only ``_bundle``.
* It does not commit. ``rekey_projects`` runs in the CALLER's transaction.
* It does not import ``move_service``, ``bundle_service``,
  ``project_create_service`` or ``bundle_drift`` at module level. It is a leaf
  that ``move_service`` imports, and importing any of them back would close a
  cycle rather than describe one.
"""

from typing import Mapping, Sequence, Tuple

from sqlmodel import Session, select

from models import Project

# A ``key`` carrying one of these is an IDENTITY the door wrote, not a path.
IDENTITY_PREFIXES = ("zip-project:", "archive:")


def move_path(path: str, pairs: Sequence[Tuple[str, str, str]]) -> str:
    """Where ``path`` lands once the ``(source, target, kind)`` triples have run IN ORDER.

    A later pair may move an earlier pair's target, so the pairs compose left to
    right. ``kind == "dir"`` rewrites the exact directory and everything beneath
    it on a segment boundary - ``import/Alpha/part.stl`` follows a move of
    ``import/Alpha``, while ``import/Alpha2/part.stl`` does not - and a pair of
    any other kind (a ``"file"``) moves only an EXACT match. Same rule the
    operations review's own path projection uses, because it now delegates here:
    one implementation, so a reviewed plan and the run cannot disagree.
    """
    for source, target, kind in pairs:
        if kind == "dir":
            if path == source:
                path = target
            elif path.startswith(source + "/"):
                path = target + path[len(source):]
        elif path == source:
            path = target
    return path


def move_marker(marker: Mapping, pairs: Sequence[Tuple[str, str, str]]) -> dict:
    """``marker`` with every path-valued ``_bundle`` field projected; a NEW dict, input untouched.

    Pure and total: the caller's ``resolution.marker`` is never rewritten, every
    other key is carried through byte-identically, and a non-dict / missing /
    non-string value is carried as it is - the marker is a JSON column a human may
    have edited, so this must survive a malformed one without raising. The
    nested dicts (``cover``, ``archive_extract``) are COPIED before their own
    path fields are projected, so mutating the answer cannot reach the argument.

    The projected fields are named in this module's docstring with the reason
    each one is in or out; the short version is: ``key`` (unless it is an
    ``IDENTITY_PREFIXES`` identity), ``rel_dir``, ``cover.rel_path``,
    ``archive_extract.twin``, ``archive_extract.archive`` and the top-level
    ``archive``. Group names (walk-root-relative), the archive listing's
    evidence (archive-relative) and ids are deliberately NOT paths.
    """
    projected = dict(marker)

    key = projected.get("key")
    if isinstance(key, str) and not key.startswith(IDENTITY_PREFIXES):
        projected["key"] = move_path(key, pairs)

    for field_name in ("rel_dir", "archive"):
        value = projected.get(field_name)
        if isinstance(value, str):
            projected[field_name] = move_path(value, pairs)

    for parent, field_name in (
        ("cover", "rel_path"),
        ("archive_extract", "twin"),
        ("archive_extract", "archive"),
    ):
        nested = projected.get(parent)
        if not isinstance(nested, Mapping):
            continue
        copied = dict(nested)
        value = copied.get(field_name)
        if isinstance(value, str):
            copied[field_name] = move_path(value, pairs)
        projected[parent] = copied

    return projected


def rekey_projects(session: Session, pairs: Sequence[Tuple[str, str, str]]) -> int:
    """Project every project's ``_bundle`` through ``pairs``; write only the rows that changed.

    The DB door ``move_service.apply_rows`` calls once per move. It walks the
    projects ONCE - O(projects) - and is deliberately not a prefix query: a
    marker may name the moved path in ``key``, ``rel_dir``, a cover or an
    archive, in any combination, and asking the database which rows mention a
    prefix would be a ``LIKE`` over a JSON column that cannot be indexed
    honestly. That read is accepted because the relocate path already reads the
    same scale (``operations_service._project_root_above`` walks projects) and a
    move is a heavyweight operator action, not a per-request read.

    Each project's marker is read through ``project_service.bundle_marker_of``
    and written through ``project_service.merge_project_marker``, which touches
    only ``_``-prefixed keys - so the print settings survive and the legacy
    ``_archive_project`` block is left exactly as it is. A project with no
    ``_bundle`` is skipped, and a row whose projection is byte-identical is NOT
    written, so ``updated_at`` moves only when something actually changed.

    Runs in the CALLER's transaction and never commits: the marker write must
    land in the same commit as the folder/asset row rewrite that describes the
    same move, or the two records could disagree.
    """
    # A function-local import, deliberately: at module level this leaf would close
    # the cycle move_service -> project_service -> bulk_service -> asset_service ->
    # move_service, because move_service imports this module.
    import project_service

    written = 0
    for project in session.exec(select(Project)):
        bundle = project_service.bundle_marker_of(project.metadata_json)
        if not bundle:
            continue
        moved = move_marker(bundle, pairs)
        if moved == bundle:
            continue
        project.metadata_json = project_service.merge_project_marker(
            project.metadata_json, {"_bundle": moved}
        )
        project.updated_at = project_service._now()
        session.add(project)
        written += 1
    return written
