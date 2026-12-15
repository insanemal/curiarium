import re
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable

from sqlalchemy.engine import Connection, Engine

from db import engine

MigrationCallable = Callable[[Connection], None]


@dataclass(frozen=True)
class Migration:
    version: int
    name: str
    apply: MigrationCallable


def _columns(conn: Connection, table: str) -> set[str]:
    return {
        str(row[1])
        for row in conn.exec_driver_sql(f"PRAGMA table_info({table})").fetchall()
    }


def _add_column(conn: Connection, table: str, column: str, sql_type: str) -> None:
    if column not in _columns(conn, table):
        conn.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {column} {sql_type}")


def _migration_001_initial_schema(conn: Connection) -> None:
    """Create the original pre-v5.1 schema without depending on current models."""
    conn.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS folder (
            id VARCHAR NOT NULL PRIMARY KEY,
            name VARCHAR NOT NULL,
            tags_json VARCHAR NOT NULL DEFAULT '[]'
        )
        """
    )
    conn.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS asset (
            id VARCHAR NOT NULL PRIMARY KEY,
            filename VARCHAR NOT NULL,
            mime VARCHAR NOT NULL,
            size INTEGER NOT NULL,
            tags_json VARCHAR NOT NULL DEFAULT '[]',
            title VARCHAR,
            notes VARCHAR,
            folder_id VARCHAR
        )
        """
    )
    conn.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS appconfig (
            key VARCHAR NOT NULL PRIMARY KEY,
            value VARCHAR NOT NULL
        )
        """
    )


def _migration_002_nested_folders_and_mount_sources(conn: Connection) -> None:
    _add_column(conn, "folder", "parent_id", "TEXT")
    _add_column(conn, "asset", "source_path", "TEXT")


def _migration_003_asset_metadata_and_bundles(conn: Connection) -> None:
    additions = {
        "name": "TEXT",
        "creator": "TEXT",
        "collection": "TEXT",
        "storage_path": "TEXT",
        "supporting_file_count": "INTEGER NOT NULL DEFAULT 0",
        "prepared_file_id": "TEXT",
        "prepared_metadata_json": "TEXT",
    }
    for column, sql_type in additions.items():
        _add_column(conn, "asset", column, sql_type)

    conn.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS assetfile (
            id VARCHAR NOT NULL PRIMARY KEY,
            asset_id VARCHAR NOT NULL,
            filename VARCHAR NOT NULL,
            mime VARCHAR NOT NULL,
            size INTEGER NOT NULL DEFAULT 0,
            role VARCHAR NOT NULL DEFAULT 'supporting',
            storage_path VARCHAR NOT NULL,
            metadata_json VARCHAR,
            FOREIGN KEY(asset_id) REFERENCES asset(id)
        )
        """
    )

    rows = conn.exec_driver_sql(
        "SELECT id, filename, title, folder_id, name, storage_path FROM asset ORDER BY id"
    ).fetchall()
    used: dict[str, set[str]] = {}
    for row in rows:
        asset_id, filename, title, folder_id, current_name, storage_path = row
        base = (current_name or title or Path(filename or "model").stem or "model").strip()
        base = base.replace("/", "_").replace("\\", "_") or "model"
        folder_key = folder_id or ""
        folder_names = used.setdefault(folder_key, set())
        candidate = base
        suffix = 2
        while candidate.casefold() in folder_names:
            candidate = f"{base} ({suffix})"
            suffix += 1
        folder_names.add(candidate.casefold())
        legacy_path = storage_path or f"{asset_id}/{filename}"
        conn.exec_driver_sql(
            "UPDATE asset SET name = ?, title = ?, storage_path = ? WHERE id = ?",
            (candidate, candidate, legacy_path, asset_id),
        )

    conn.exec_driver_sql(
        "UPDATE asset SET supporting_file_count = ("
        "SELECT COUNT(*) FROM assetfile "
        "WHERE assetfile.asset_id = asset.id AND assetfile.role = 'supporting'"
        ")"
    )

    conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS idx_asset_filename ON asset(filename)")
    conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS idx_asset_folder_id ON asset(folder_id)")
    conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS idx_asset_size ON asset(size)")
    conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS idx_asset_name ON asset(name)")
    conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS idx_asset_creator ON asset(creator)")
    conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS idx_asset_collection ON asset(collection)")
    conn.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_folder_name_unique "
        "ON asset(COALESCE(folder_id, ''), name COLLATE NOCASE)"
    )
    conn.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_storage_path_unique "
        "ON asset(storage_path) WHERE storage_path IS NOT NULL"
    )
    conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS idx_assetfile_asset_id ON assetfile(asset_id)")
    conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS idx_assetfile_role ON assetfile(role)")
    conn.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_assetfile_storage_path_unique "
        "ON assetfile(storage_path)"
    )


_INVALID_PATH_SEGMENT_RE = re.compile(r'[<>:"|?*\x00-\x1f]')


def _folder_path_segment(name: str) -> str:
    """Same rules as asset_service.sanitize_path_segment, copied locally.

    migrations are immutable, so 004 must not depend on a helper that may change
    later; the copy also keeps fastapi/PIL out of `python -m migrations`.
    """
    cleaned = _INVALID_PATH_SEGMENT_RE.sub("_", (name or "").strip())
    cleaned = cleaned.replace("/", "_").replace("\\", "_").strip(" .")
    if cleaned in {"", ".", ".."}:
        cleaned = "Folder"
    return cleaned[:120]


def _storage_root() -> Path:
    """Resolve the storage root at call time so tests can monkeypatch it."""
    import db

    return Path(db.STORAGE)


def _effective_folder_parent(folder_id: str, parent_id: str | None, parents: dict[str, str | None]) -> str | None:
    """Parent id, or None when the parent is missing or the chain loops."""
    if parent_id is None or parent_id not in parents:
        return None
    walked = {folder_id}
    current = parent_id
    while True:
        if current in walked:
            return None
        walked.add(current)
        next_parent = parents.get(current)
        if next_parent is None:
            return parent_id
        if next_parent not in parents:
            return None
        current = next_parent


def _backfill_folder_storage_paths(conn: Connection) -> None:
    """Assign a relative storage_path to every folder that has none.

    Assignment depends only on (casefold(name), id) ordering, so it is
    independent of row insertion order. Siblings that collide get the
    `Name (2)`, `Name (3)`, ... suffixes used by the shipped asset-name dedupe,
    and a folder whose own name is the literal name of a sibling never takes
    that sibling's name. A suffix is appended after the 120-character segment
    truncation, so paths may be up to 124 characters; Mf-oh78 must not assume
    a 120-character ceiling.
    """
    rows = conn.exec_driver_sql("SELECT id, name, parent_id, storage_path FROM folder").fetchall()
    names = {str(row[0]): str(row[1] or "") for row in rows}
    parents = {str(row[0]): (None if row[2] is None else str(row[2])) for row in rows}
    assigned = {str(row[0]): str(row[3]) for row in rows if row[3] is not None}
    effective = {folder_id: _effective_folder_parent(folder_id, parents[folder_id], parents) for folder_id in names}

    def scope(folder_id: str | None) -> str:
        return str(folder_id or "")

    used: dict[str, set[str]] = {}
    reserved: dict[str, set[str]] = {}
    for folder_id, name in names.items():
        reserved.setdefault(scope(effective[folder_id]), set()).add(_folder_path_segment(name).casefold())
    for folder_id, path in assigned.items():
        used.setdefault(scope(effective[folder_id]), set()).add(path.rsplit("/", 1)[-1].casefold())

    depths: dict[str, int] = {}

    def depth(folder_id: str) -> int:
        if folder_id not in depths:
            parent = effective[folder_id]
            depths[folder_id] = 0 if parent is None else depth(parent) + 1
        return depths[folder_id]

    pending = sorted(
        (folder_id for folder_id in names if folder_id not in assigned),
        key=lambda folder_id: (depth(folder_id), scope(effective[folder_id]), names[folder_id].casefold(), folder_id),
    )
    for folder_id in pending:
        parent = effective[folder_id]
        scope_key = scope(parent)
        segment = _folder_path_segment(names[folder_id])
        sibling_used = used.setdefault(scope_key, set())
        sibling_names = reserved.setdefault(scope_key, set())
        candidate = segment
        suffix = 2
        while candidate.casefold() in sibling_used or (
            candidate.casefold() != segment.casefold() and candidate.casefold() in sibling_names
        ):
            candidate = f"{segment} ({suffix})"
            suffix += 1
        sibling_used.add(candidate.casefold())
        prefix = assigned[parent] if parent else ""
        assigned[folder_id] = f"{prefix}/{candidate}" if prefix else candidate

    for folder_id in pending:
        conn.exec_driver_sql(
            "UPDATE folder SET storage_path = ? WHERE id = ? AND storage_path IS NULL",
            (assigned[folder_id], folder_id),
        )


def _is_mount_reference(storage_root: Path, storage_path: str, source_path: str) -> bool:
    """True when the managed copy is gone and the source lives outside storage."""
    try:
        if (storage_root / storage_path).exists():
            return False
    except OSError:
        return False
    try:
        resolved_source = Path(source_path).resolve()
    except OSError:
        return False
    return resolved_source != storage_root and storage_root not in resolved_source.parents


def _backfill_asset_reference_flags(conn: Connection) -> None:
    storage_root = _storage_root().resolve()
    rows = conn.exec_driver_sql("SELECT id, filename, storage_path, source_path FROM asset ORDER BY id").fetchall()
    flagged = 0
    for asset_id, filename, storage_path, source_path in rows:
        managed_relative = str(storage_path or f"{asset_id}/{filename}")
        is_reference = 1 if source_path is not None and _is_mount_reference(storage_root, managed_relative, str(source_path)) else 0
        flagged += is_reference
        conn.exec_driver_sql(
            "UPDATE asset SET is_reference = ? WHERE id = ? AND is_reference != ?",
            (is_reference, asset_id, is_reference),
        )
    print(f"[migration-004] flagged {flagged} of {len(rows)} assets as mount references")


def _migration_004_folder_identity_and_reference_flags(conn: Connection) -> None:
    """Add folder storage paths and asset reference bookkeeping (append-only).

    DB-only: no file is created, moved, renamed or deleted. Folder siblings get
    `Name (2)`, `Name (3)`, ... suffixes, and duplicates are resolved from
    (casefold(name), id) ordering so the result never depends on insertion
    order. `is_reference = 1` means the asset has a source_path, its managed
    file at `storage_path` is absent, and the source resolves outside the
    storage root.

    NULL `missing_since` and `disk_mtime` mean "never scanned" and are owned by
    Mf-itr4. A NULL folder `storage_path` means "not yet assigned" and is owned
    by Mf-oh78. `is_reference` is a point-in-time snapshot: if the storage
    volume is unmounted when 004 runs, copy-mode mount imports would be
    misflagged, which is why the run prints how many assets it flagged.
    """
    _add_column(conn, "folder", "storage_path", "TEXT")
    _add_column(conn, "asset", "missing_since", "TEXT")
    _add_column(conn, "asset", "disk_mtime", "INTEGER")
    _add_column(conn, "asset", "is_reference", "INTEGER NOT NULL DEFAULT 0")
    _backfill_folder_storage_paths(conn)
    conn.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_folder_storage_path_unique ON folder(storage_path COLLATE NOCASE)"
    )
    _backfill_asset_reference_flags(conn)


def _migration_005_users_and_sessions(conn: Connection) -> None:
    """Add accounts and revocable sessions (append-only, no data backfill).

    `users.username` and `users.email` are unique case-insensitively, so a
    login cannot be shadowed by a copy that differs only in case. `sessions`
    stores `user_id NULL` for the env break-glass admin and keeps `username`
    denormalized so `/me` and audit trails survive user deletion. Timestamps
    are epoch seconds where they drive expiry and ISO-8601 UTC where they are
    only read by humans. `IF NOT EXISTS` everywhere keeps a re-applied 005
    harmless; later session features (listing, pruning, reuse detection) belong
    to Mf-7op4 and must not change this file.
    """
    conn.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS users (
            id VARCHAR NOT NULL PRIMARY KEY,
            username VARCHAR NOT NULL,
            email VARCHAR,
            password_hash VARCHAR,
            role VARCHAR NOT NULL DEFAULT 'viewer',
            disabled INTEGER NOT NULL DEFAULT 0,
            created_at VARCHAR NOT NULL,
            updated_at VARCHAR NOT NULL
        )
        """
    )
    conn.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_unique ON users(username COLLATE NOCASE)"
    )
    conn.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique ON users(email COLLATE NOCASE) "
        "WHERE email IS NOT NULL"
    )
    conn.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS sessions (
            id VARCHAR NOT NULL PRIMARY KEY,
            user_id VARCHAR,
            username VARCHAR NOT NULL,
            kind VARCHAR NOT NULL DEFAULT 'password',
            refresh_token_hash VARCHAR NOT NULL,
            device VARCHAR,
            user_agent VARCHAR,
            client_ip VARCHAR,
            created_at INTEGER NOT NULL,
            last_used_at INTEGER NOT NULL,
            access_expires_at INTEGER NOT NULL,
            refresh_expires_at INTEGER NOT NULL,
            revoked_at INTEGER,
            FOREIGN KEY(user_id) REFERENCES users(id)
        )
        """
    )
    conn.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_refresh_hash_unique ON sessions(refresh_token_hash)"
    )
    conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)")
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_sessions_refresh_expires_at ON sessions(refresh_expires_at)"
    )


def _migration_006_audit_log(conn: Connection) -> None:
    """Add the append-only audit log (new table, no backfill).

    The log starts when it starts: there is nothing older to backfill. `actor`
    and `actor_role` are denormalised copies taken at write time so a row still
    reads correctly after the account is renamed, re-roled or deleted.
    `created_at` is ISO-8601 UTC written by Python, which is also the format the
    `GET /audit` date bounds are compared against lexicographically. The two
    triggers are the actual append-only guarantee, enforced by SQLite rather
    than by the convention that no helper updates or deletes a row. `IF NOT
    EXISTS` on every object keeps a re-applied 006 harmless, like 004 and 005.
    """
    conn.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS audit_events (
            id            VARCHAR NOT NULL PRIMARY KEY,
            created_at    VARCHAR NOT NULL,
            actor         VARCHAR NOT NULL,
            actor_user_id VARCHAR,
            actor_role    VARCHAR NOT NULL,
            actor_kind    VARCHAR NOT NULL,
            action        VARCHAR NOT NULL,
            target        VARCHAR NOT NULL,
            detail_json   TEXT,
            request_id    VARCHAR NOT NULL,
            method        VARCHAR NOT NULL,
            path          VARCHAR NOT NULL
        )
        """
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_audit_events_created_at ON audit_events(created_at DESC)"
    )
    conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS idx_audit_events_actor ON audit_events(actor)")
    conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS idx_audit_events_action ON audit_events(action)")
    conn.exec_driver_sql(
        """
        CREATE TRIGGER IF NOT EXISTS audit_events_no_update
        BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END
        """
    )
    conn.exec_driver_sql(
        """
        CREATE TRIGGER IF NOT EXISTS audit_events_no_delete
        BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END
        """
    )


def _migration_007_projects(conn: Connection) -> None:
    """Add projects and their asset memberships (append-only, DB-only).

    No file is created, moved, renamed or deleted. `created_at`/`updated_at`/
    `added_at` are ISO-8601 UTC text written by Python via
    `datetime.now(timezone.utc).isoformat(timespec="microseconds")`: one
    canonical format keeps ordering lexicographic, exactly like `audit_events`.
    The `origin` and `role` CHECK lists are closed on purpose - adding a value
    later means a new migration. `idx_project_name_unique` is case-insensitive,
    so `PLA` and `pla` are the same project and no second non-unique NOCASE
    index is needed. `owner_id` is declared now, NULL until Mf-19is fills it, so
    that ticket does not have to rebuild the table; `ON DELETE SET NULL` matches
    the rule that project rows survive their owner's deletion.

    The orphan sweep exists because 007 is the migration that turns on
    `PRAGMA foreign_keys` in the API engine: `assetfile` rows whose asset is
    already gone were tolerated by the old connection default and would fail
    every later `asset` delete. It is a plain DELETE, so it behaves identically
    with the pragma on or off. `IF NOT EXISTS` on every object keeps a re-applied
    007 harmless, like 004-006.
    """
    conn.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS project (
            id VARCHAR NOT NULL PRIMARY KEY,
            name VARCHAR NOT NULL,
            description TEXT,
            creator VARCHAR,
            source_url VARCHAR,
            licence VARCHAR,
            licence_url VARCHAR,
            origin VARCHAR NOT NULL DEFAULT 'own' CHECK (origin IN ('own', 'imported')),
            cover_asset_id VARCHAR REFERENCES asset(id) ON DELETE SET NULL,
            owner_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
            metadata_json TEXT NOT NULL DEFAULT '{}',
            created_at VARCHAR NOT NULL,
            updated_at VARCHAR NOT NULL
        )
        """
    )
    conn.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_project_name_unique ON project(name COLLATE NOCASE)"
    )
    conn.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS project_asset (
            project_id VARCHAR NOT NULL REFERENCES project(id) ON DELETE CASCADE,
            asset_id VARCHAR NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
            role VARCHAR NOT NULL DEFAULT 'member'
                CHECK (role IN ('member', 'primary', 'preview', 'supporting')),
            position INTEGER NOT NULL DEFAULT 0,
            added_at VARCHAR NOT NULL,
            PRIMARY KEY (project_id, asset_id)
        )
        """
    )
    conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS idx_project_asset_asset_id ON project_asset(asset_id)")
    result = conn.exec_driver_sql("DELETE FROM assetfile WHERE asset_id NOT IN (SELECT id FROM asset)")
    print(f"[migration-007] removed {result.rowcount} orphaned assetfile row(s)")


def _migration_008_import_run_history(conn: Connection) -> None:
    """Add the mount-import run history table (new table, no backfill).

    One row per attempted mount import, bounded to the newest 50 by the service
    that writes it. `status` is a closed vocabulary; `skipped` is a deliberate
    non-alarm outcome with a mandatory `reason`, and `running` rows older than a
    process start are turned into `interrupted` at boot. `mode` is NULL only for
    a run that never got as far as reading the copy/reference setting. The
    counters are raw scan counters; the API derives `discovered` and `skipped`
    for presentation. `IF NOT EXISTS` on every object keeps a re-applied 008
    harmless, like 004-007.
    """
    conn.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS import_run (
            id VARCHAR NOT NULL PRIMARY KEY,
            kind VARCHAR NOT NULL DEFAULT 'mount' CHECK (kind IN ('mount')),
            status VARCHAR NOT NULL CHECK (
                status IN ('running', 'succeeded', 'failed', 'interrupted', 'skipped')
            ),
            mode VARCHAR CHECK (mode IN ('copy', 'reference')),
            root TEXT,
            started_at REAL NOT NULL,
            finished_at REAL,
            registered INTEGER NOT NULL DEFAULT 0,
            known INTEGER NOT NULL DEFAULT 0,
            ignored INTEGER NOT NULL DEFAULT 0,
            failed INTEGER NOT NULL DEFAULT 0,
            rejected INTEGER NOT NULL DEFAULT 0,
            reason TEXT,
            errors_json TEXT NOT NULL DEFAULT '[]'
        )
        """
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_import_run_started_at ON import_run(started_at DESC)"
    )


def _migration_009_asset_file_order(conn: Connection) -> None:
    """Give supporting files an explicit, user-visible order (append-only).

    `position` is the only thing a reorder changes: a file's bytes, its
    `storage_path` and its role never move, so reordering is metadata. The
    backfill runs only when the column is newly added - a re-applied 009 must
    never reset an order the user chose - and it assigns 0..n-1 per asset from
    (filename, id), which is the order every earlier build displayed, so no
    existing library changes shape because of this migration. Non-supporting
    (prepared) rows keep 0: they are not listed and never reordered. `IF NOT
    EXISTS` on the index keeps a re-applied 009 harmless, like 004-008.
    """
    had_column = "position" in _columns(conn, "assetfile")
    _add_column(conn, "assetfile", "position", "INTEGER NOT NULL DEFAULT 0")
    if not had_column:
        conn.exec_driver_sql(
            "UPDATE assetfile SET position = ("
            "SELECT COUNT(*) FROM assetfile AS earlier "
            "WHERE earlier.asset_id = assetfile.asset_id "
            "AND earlier.role = 'supporting' "
            "AND (earlier.filename < assetfile.filename "
            "OR (earlier.filename = assetfile.filename AND earlier.id < assetfile.id))"
            ") "
            "WHERE assetfile.role = 'supporting'"
        )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_assetfile_asset_position ON assetfile(asset_id, position)"
    )


def _migration_010_oidc_identities(conn: Connection) -> None:
    """Bind an external identity to a local account (Mf-4c24).

    `(issuer, subject)` is the only binding key, and it is unique: the pair is
    the provider's immutable principal id, so two rows for one principal would
    let the same person accumulate accounts, and matching on username or email
    instead would let a claim claim an existing local account. `user_id` is a
    plain foreign key with no cascade, matching `sessions` in migration 005: an
    account that still has an identity must not be silently deletable.

    Pure `CREATE ... IF NOT EXISTS`, so re-applying 010 is harmless, like
    004-009.
    """
    conn.exec_driver_sql(
        """CREATE TABLE IF NOT EXISTS oidc_identities (
            id VARCHAR NOT NULL PRIMARY KEY,
            issuer VARCHAR NOT NULL,
            subject VARCHAR NOT NULL,
            user_id VARCHAR NOT NULL,
            created_at VARCHAR NOT NULL,
            FOREIGN KEY(user_id) REFERENCES users(id))"""
    )
    conn.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_oidc_identities_issuer_subject_unique "
        "ON oidc_identities(issuer, subject)"
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_oidc_identities_user_id ON oidc_identities(user_id)"
    )


def _migration_011_session_rotation_history(conn: Connection) -> None:
    """Give refresh rotation one generation of history (Mf-7op4).

    Only a hash is kept, never a token: `previous_refresh_token_hash` holds the
    sha256 of the refresh token that the last rotation superseded, exactly as
    `refresh_token_hash` holds the current one. One generation is enough for
    the grace window - a tab that wakes with the token it slept with can rotate
    once more - and keeping more would widen the window in which an old token
    is still interchangeable with the victim's live one.

    The new column is deliberately **not unique**: it only ever holds a hash
    that has already been replaced, so a second row carrying the same value
    would be a bug elsewhere, not a state the schema needs to refuse. The
    current hash keeps its unique index from migration 005.

    `_add_column` is guarded by `PRAGMA table_info`, so re-applying 011 is
    harmless, like 004-010.
    """
    _add_column(conn, "sessions", "previous_refresh_token_hash", "TEXT")
    _add_column(conn, "sessions", "rotated_at", "INTEGER")
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_sessions_previous_refresh_token_hash "
        "ON sessions(previous_refresh_token_hash)"
    )


def _migration_012_mfa_totp(conn: Connection) -> None:
    """Two-factor enrolment state (Mf-lg02).

    `users.totp_secret` is a nullable TEXT blob: the seed has to be fed to HMAC
    to check a code, so it cannot be hashed, and it is stored as AES-256-GCM
    ciphertext under an `AUTH_SECRET` subkey so a database copy alone cannot
    mint codes. NULL means not enrolled.

    `users.totp_last_step` is the INTEGER counter of the last accepted TOTP
    code, not an ISO timestamp: `mfa.matching_step` returns the code's own
    counter, so burning that value makes "accept this code exactly once" a
    single guarded `UPDATE ... WHERE totp_last_step < ?`, and a re-presentation
    of that code loses in every wall-clock bucket, even under concurrency. An
    absent/older value always loses to a newer counter, which is why the guard
    never needs to go backwards.

    Recovery codes are their own table rather than a JSON blob on `users` for
    the same reason: one row per code lets single use be one guarded UPDATE
    (`used_at IS NULL`) instead of a read-modify-write that two requests could
    interleave. The unique `(user_id, code_hmac)` index keeps the set a set.

    `sessions.mfa_verified_at` lives per session, not on the user: two-factor
    is proven once per login, so a fresh password or OIDC login must start
    without the marker and be upgraded by `POST /mfa/step-up`. A per-user flag
    would let a second device inherit a factor it never presented.

    Columns are added through `_add_column` (guarded by `PRAGMA table_info`)
    and every table/index uses `IF NOT EXISTS`, so re-applying 012 is harmless,
    like 004-011.
    """
    _add_column(conn, "users", "totp_secret", "TEXT")
    _add_column(conn, "users", "totp_enrolled_at", "VARCHAR")
    _add_column(conn, "users", "totp_last_step", "INTEGER")
    _add_column(conn, "sessions", "mfa_verified_at", "INTEGER")
    conn.exec_driver_sql(
        """CREATE TABLE IF NOT EXISTS mfa_recovery_codes (
            id VARCHAR NOT NULL PRIMARY KEY,
            user_id VARCHAR NOT NULL,
            code_hmac VARCHAR NOT NULL,
            created_at VARCHAR NOT NULL,
            used_at INTEGER,
            FOREIGN KEY(user_id) REFERENCES users(id))"""
    )
    conn.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_mfa_recovery_codes_user_hmac "
        "ON mfa_recovery_codes(user_id, code_hmac)"
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_mfa_recovery_codes_user_id "
        "ON mfa_recovery_codes(user_id)"
    )


def _migration_013_asset_thumb_version(conn: Connection) -> None:
    """A monotonic thumbnail version, so listings never stat the thumbs tree.

    `asset.thumb_version` is an INTEGER counter bumped on every thumbnail write.
    It is deliberately a counter and not the file's `st_mtime_ns`: filesystem
    timestamp granularity is coarse enough that two regenerations inside the
    same tick would produce the same token, which is a real stale-cache bug
    (last year's image served for a year under an immutable Cache-Control) and
    a flaky test; a counter is monotonic by construction.

    0 means "no thumbnail", so `thumb_url_for` can answer None from the row
    alone. That is the whole point: `to_out` in `routers/presenters.py` used to
    call a helper that `exists()`ed and `stat()`ed every thumbnail, which on
    network storage (CephFS) is 1000 round trips for a 1000-asset page.

    The counter is bumped by `asset_service.save_thumb_image`, the sole writer
    of `THUMBS/<id>.jpg`, after the atomic publish - never before it, so a
    failed write cannot leave a version pointing at an image that never
    shipped. Pre-v13 rows are repaired by
    `asset_service.reconcile_thumb_versions` at boot, which is why this
    migration itself does no filesystem work and touches no thumbnails.

    The column cannot see an out-of-band restore of `storage/` without the
    database: the bytes change, the row does not, and a browser keeps the old
    year-immutable URL. The runbook documents the operator remedy.

    The column is added through `_add_column` (guarded by `PRAGMA table_info`),
    so re-applying 013 is harmless, like 004-012.
    """
    _add_column(conn, "asset", "thumb_version", "INTEGER NOT NULL DEFAULT 0")


def _migration_014_asset_attribution(conn: Connection) -> None:
    """Who added each asset, and by which door (Mf-0u1y).

    Two nullable text columns and nothing else: no index, no backfill, no
    filesystem work. `created_by` is a username SNAPSHOT (mirrors
    `audit.AuditEvent.actor`, so a renamed or deleted user cannot turn an old row
    anonymous) and `created_via` is the creation path. Both go on through
    `_add_column` (guarded by `PRAGMA table_info`), so re-applying 014 is
    harmless, like 004-013. Pre-014 rows read (NULL, NULL), which is deliberately
    distinguishable from an anonymous creation (NULL, 'upload').
    """
    _add_column(conn, "asset", "created_by", "VARCHAR")
    _add_column(conn, "asset", "created_via", "VARCHAR")


def _migration_015_operations_core(conn: Connection) -> None:
    """The operations ledger: a durable intent, executed in-process (Mf-5t30).

    This is the operations ledger. It is append-only in the narrow sense that no
    column of an earlier migration changes: `operation`, `operation_step` and
    `operation_lock` are new tables, and 015 adds no column to an existing one.

    The database is the truth and the runner is in-process. An `operation` row
    is the durable record of an intent - what workflow, over which target, with
    which reviewed plan - and `audit_events` (migration 006) stays the permanent
    record of what actually happened. A finished row is pruned
    (`operations_service.prune`), so this table is a queue with a bounded tail,
    not a second history; the audit log is where the history lives.

    `operation_step.step_index` is deliberately not called `index`: `index` is an
    SQLite keyword, and a quoted identifier in every query that reads a step is
    a trap one omission away from a syntax error.

    `operation_lock.path` is the PRIMARY KEY, which is what makes "one holder
    per exact prefix" a database fact rather than a convention; two operations
    over overlapping (not equal) prefixes are refused by the dispatcher, which
    cannot be expressed as a single unique key.

    Every object is `IF NOT EXISTS`, so re-applying 015 is harmless, like
    004-014.
    """
    conn.exec_driver_sql(
        """CREATE TABLE IF NOT EXISTS operation (
            id VARCHAR NOT NULL PRIMARY KEY,
            workflow VARCHAR NOT NULL,
            target VARCHAR NOT NULL,
            plan_json TEXT NOT NULL,
            plan_digest VARCHAR NOT NULL,
            idempotency_key VARCHAR NOT NULL,
            status VARCHAR NOT NULL CHECK (status IN ('queued','running','cancelling','cancelled','done','failed')),
            submitted_by VARCHAR NOT NULL,
            submitted_by_id VARCHAR,
            request_id VARCHAR NOT NULL,
            created_at VARCHAR NOT NULL,
            started_at VARCHAR,
            finished_at VARCHAR,
            error TEXT,
            undo_state VARCHAR NOT NULL DEFAULT 'none' CHECK (undo_state IN ('none','available','undone','superseded')),
            superseded_by VARCHAR
        )"""
    )
    conn.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_operation_idempotency_key_unique "
        "ON operation(idempotency_key)"
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_operation_status_created_at "
        "ON operation(status, created_at)"
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_operation_created_at "
        "ON operation(created_at DESC)"
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_operation_target ON operation(target)"
    )
    conn.exec_driver_sql(
        """CREATE TABLE IF NOT EXISTS operation_step (
            id VARCHAR NOT NULL PRIMARY KEY,
            operation_id VARCHAR NOT NULL REFERENCES operation(id),
            step_index INTEGER NOT NULL,
            op VARCHAR NOT NULL,
            args_json TEXT NOT NULL DEFAULT '{}',
            status VARCHAR NOT NULL CHECK (status IN ('pending','running','done','failed','skipped')),
            result_json TEXT,
            error TEXT,
            started_at VARCHAR,
            finished_at VARCHAR
        )"""
    )
    conn.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_operation_step_operation_index "
        "ON operation_step(operation_id, step_index)"
    )
    conn.exec_driver_sql(
        """CREATE TABLE IF NOT EXISTS operation_lock (
            path VARCHAR NOT NULL PRIMARY KEY,
            operation_id VARCHAR NOT NULL REFERENCES operation(id),
            created_at VARCHAR NOT NULL
        )"""
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_operation_lock_operation_id "
        "ON operation_lock(operation_id)"
    )


def _migration_016_move_ledger(conn: Connection) -> None:
    """The move primitive's own ledger: one row per `intent`.

    This is the move ledger, one row per `intent`. It is append-only in the
    narrow sense that no column of an earlier migration changes: `move_ledger`
    is a new table and 016 adds no column to an existing one.

    The UNIQUE index on `intent` is what makes "same intent = same intent" a
    database fact rather than a convention: the same intent over the same
    `pairs_json` is a no-op, and the same intent over different pairs is refused
    by the reader, which cannot be expressed as a key.

    `applied` and `undone` are 0/1 flags rather than a status vocabulary because
    there are exactly two edges, and a status column would invite a third name
    that means nothing. `landed` is how many pairs a stopped run got through,
    mirroring the arrange ledger's `done`.

    A row is pruned (`move_service.prune`), so this table is a bounded tail and
    `audit_events` (migration 006) stays the permanent record of what moved.

    Every object is `IF NOT EXISTS`, so re-applying 016 is harmless, like
    004-015.
    """
    conn.exec_driver_sql(
        """CREATE TABLE IF NOT EXISTS move_ledger (
            id VARCHAR NOT NULL PRIMARY KEY,
            intent VARCHAR NOT NULL,
            key VARCHAR NOT NULL,
            pairs_json TEXT NOT NULL,
            landed INTEGER NOT NULL DEFAULT 0,
            applied INTEGER NOT NULL DEFAULT 0,
            undone INTEGER NOT NULL DEFAULT 0,
            superseded_by VARCHAR,
            created_at VARCHAR NOT NULL
        )"""
    )
    conn.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_move_ledger_intent_unique "
        "ON move_ledger(intent)"
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_move_ledger_created_at "
        "ON move_ledger(created_at)"
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_move_ledger_undone ON move_ledger(undone)"
    )


def _migration_017_drop_import_run_history(conn: Connection) -> None:
    """Drop the mount-import run history; the operations ledger carries it now.

    008 created `import_run` as mount-import observability: the startup walk wrote
    one row per attempt and `GET /imports/runs{,/{run_id}}` read them. The mount
    import is a `mount-import` OPERATION now, and the walk's counters are that
    operation's step result, so the table has no writer and no reader left -
    measured by AST, not grep, and pinned by
    `tests/test_no_import_run_surface.py`, which is where the emptiness of the
    reference set is written down.

    A DROP cannot be undone and it DESTROYS ROWS, so it is its own ledger entry and
    never an edit of 008: a database records version AND name for every migration
    and `run_migrations` refuses a mismatch, and 1-016 are immutable (ADR 0002).

    A row that exists at upgrade time is dropped with the table. There can be one: a
    deployment whose previous boot died mid-walk leaves a `running` row, and the
    build that upgrades is the build that no longer reads it. That is the accepted
    cost, and it is bounded by what such a row said - the counters of a walk that
    never finished, whose files the next boot's walk reports as `known`.

    `IF EXISTS` on both objects, so re-applying 017 is harmless, like 004-016.
    """
    conn.exec_driver_sql("DROP INDEX IF EXISTS idx_import_run_started_at")
    conn.exec_driver_sql("DROP TABLE IF EXISTS import_run")


def _migration_018_repair_3dm_mime(conn: Connection) -> None:
    """Repair the stdlib `.3dm` mime lie already stored in `asset` and `assetfile`.

    DB-only: no file is created, moved, renamed or deleted. Two guarded
    `UPDATE`s set one column to a constant on the rows that carry the wrong
    value, so the repair is bounded by those rows and touches nothing else.

    A migration and not a scan, because the wrong value is a COLUMN derived from
    the filename, not a property of the bytes on disk. A guarded `UPDATE` is
    exact and bounded; a filesystem walk could not repair a row whose file is
    `missing_since` - the row is what is wrong - and it would re-read the whole
    library at boot to repair a column.

    Two tables because both carry the identical derived value and the same lie
    path. `routers/asset_files.py:80` serves `asset.mime`, but :173 and :233
    serve `AssetFile.mime` from `assetfile`, which was written by
    `asset_file_service.py:75` -> `mime_from_content_type`'s empty-Content-Type
    fallthrough before 6.11.0. Repairing `asset` alone would leave a `.3dm`
    supporting or prepared file lying forever. One ledger entry, two statements.

    The guard is the exact stdlib value and not a suffix test: a row whose mime
    came from a DECLARED Content-Type (`routers/uploads.py:114-122`,
    `asset_service.py:999-1000`) - or one a future release types better, e.g.
    `model/vnd.rhino` - must not be clobbered. Only the exact wrong value is
    rewritten, on a name that is a `.3dm` when lowercased on both sides.

    The accepted consequence: a genuine 3DML markup document named `.3dm` whose
    row was written by the empty-Content-Type fallthrough is corrected too. That
    is intended, not a loss - after 018 the column equals what
    `file_utils.guess_mime_from_path` derives for that same filename, so the row
    and the derivation agree. A content-type guard is not expressible in SQL
    because the row does not record where its mime came from.

    Idempotency is two layers: `run_migrations` skips an already-applied version
    (comparing version AND name), and the guarded set-to-constant `UPDATE`
    matches nothing on a second pass.

    Precedent for a DATA repair in this ledger: 003 (asset metadata) and 004
    (folder identity / reference flags, which prints a count). 004 is also the
    cautionary precedent for staying DB-only - it stats the storage root and its
    docstring records an unmounted-volume misflag liability. 018 does not
    inherit that, because the mime depends on the NAME alone.

    `assetfile.mime` is `VARCHAR NOT NULL` and `assetfile.filename` is a basename
    (migration 003 DDL), so the identical guard is safe on that table.

    The `'application/octet-stream'` literal mirrors the single entry in
    `file_utils.MIMETYPE_OVERRIDES` (`{'.3dm': 'application/octet-stream'}`),
    which is the source of truth for the honest answer. It is copied rather than
    imported because migrations are immutable and `file_utils` imports fastapi
    at module level, which `python -m migrations` must not need - the same rule
    as `_folder_path_segment` above.
    """
    params = {"suffix": "%.3dm", "wrong": "text/vnd.in3d.3dml"}
    assets = conn.exec_driver_sql(
        "UPDATE asset SET mime = 'application/octet-stream' "
        "WHERE lower(filename) LIKE :suffix AND lower(mime) = :wrong",
        params,
    ).rowcount
    files = conn.exec_driver_sql(
        "UPDATE assetfile SET mime = 'application/octet-stream' "
        "WHERE lower(filename) LIKE :suffix AND lower(mime) = :wrong",
        params,
    ).rowcount
    print(f"[migration-018] repaired {assets} asset and {files} assetfile .3dm mime value(s)")


def _migration_019_project_systems(conn: Connection) -> None:
    """Add the project's SYSTEM list, a JSON array of catalogue compatibility.

    `systems_json` is a `TEXT NOT NULL DEFAULT '[]'` column, not a join table
    and not a column on the maker: a system is catalogue
    metadata about what a project's contents are COMPATIBLE with, it is
    MULTI-VALUED, and one system can have two makers - so it cannot be a
    property of `Project.creator`, which is who the files came from and the
    folder they live under on disk.

    `'[]'` is the default rather than NULL: pre-019 rows are projects with no
    system claimed, and an empty JSON array is that fact spelled once, so a
    reader never has to branch on NULL versus `[]`. The column is deliberately
    separate from `metadata_json`, which documents itself as the print-settings
    object and carries the `_bundle` marker.

    The column is added through `_add_column` (guarded by `PRAGMA table_info`),
    so re-applying 019 is a no-op at the column layer as well as the ledger's,
    like 004-018. No literal schema number is edited: 019 is an append.
    """
    _add_column(conn, "project", "systems_json", "TEXT NOT NULL DEFAULT '[]'")


def _migration_020_curator_cache(conn: Connection) -> None:
    """Create the Curator's measurement cache, history and pass checkpoint.

    Four tables, one ledger entry, because they are one mechanism: the cache the
    report reads, the archives it peeked, the append-only history of decisions that
    CHANGED, and the checkpoint a budgeted pass resumes from.

    ``curator_measure`` is keyed by the STORAGE-RELATIVE PATH. Every row carries the
    fingerprint it was measured against and all FIVE freshness keys beside it -
    ``curator_version``, ``doc_reader_version``, ``rule_set_stamp``,
    ``vocab_revision`` and the walk's ``options_json`` (which holds ``max_entries``) -
    so "why is this stale" is answerable from the row itself and never from a log.
    ``decision_json`` is NULL for a stat-walk stub: that is a path the pass saw but
    has not decided yet, which is why a never-measured scope renders as
    "not measured yet" rather than "no projects here". ``changed_from_json`` is
    materialised on the row when a decision flips (predecessor summary plus the
    version four-tuple) and is never joined from history, so it survives the
    history's own pruning. ``changed_since_last_pass`` is the boolean the queue
    renders at that moment.

    ``curator_archive`` is one row per archive a pass peeked, split after the ROW's
    atomic harvest by each document's own ``archive``/``member`` fields; a row is
    never stopped mid-harvest. ``central_directory_digest`` is stored for duplicate
    identity (exact copies share it) and NEVER gates freshness - size + mtime_ns is
    the fingerprint, because a 4.7 GB archive cannot be re-hashed every pass. The
    accepted residual: a rewrite that preserves size and mtime is missed until the
    next real fingerprint change; that is stated, not discovered.
    ``peekable`` is 1 only for ``.zip`` of the six ``ARCHIVE_EXTS`` this build can
    read, which is what makes the coverage bucket honest.

    ``curator_assessment`` is APPEND-ONLY history, one row per decision that
    differed from its predecessor. The baseline is the cache row's OWN canonical
    decision digest (sorted keys), never a history lookup. Retention is per path
    newest-20 OR 30 days, whichever keeps MORE: 20 is the ledger's own
    ``PRUNE_KEEP_NEWEST`` style and 30 days is ``PRUNE_MAX_AGE_DAYS``; union rather
    than intersection so a quiet row keeps a month of history and a busy row keeps
    its last twenty flips. Dead rows are pruned in the same pass that prunes cache
    rows for vanished paths.

    ``curator_pass_state`` is the resume point, backlog and coverage for one scope.
    It is a TABLE, not a step result, because operation rows prune at 200 rows /
    30 days and a first full pass over a reference library may take several nights.

    Every statement is ``IF NOT EXISTS``, so re-applying 020 is a no-op like 004-019.
    """
    conn.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS curator_measure (
            path TEXT NOT NULL PRIMARY KEY,
            facts_json TEXT,
            options_json TEXT NOT NULL DEFAULT '{}',
            curator_version INTEGER NOT NULL DEFAULT 0,
            doc_reader_version INTEGER NOT NULL DEFAULT 0,
            rule_set_stamp TEXT NOT NULL DEFAULT '',
            vocab_revision INTEGER NOT NULL DEFAULT 0,
            fingerprint TEXT NOT NULL DEFAULT '',
            mtime_ns INTEGER NOT NULL DEFAULT 0,
            entries INTEGER NOT NULL DEFAULT 0,
            measured_at TEXT,
            seconds REAL NOT NULL DEFAULT 0,
            source TEXT NOT NULL DEFAULT '',
            decision_json TEXT,
            decision_digest TEXT,
            decided_at TEXT,
            changed_from_json TEXT,
            changed_since_last_pass INTEGER NOT NULL DEFAULT 0
        )
        """
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_curator_measure_stamps "
        "ON curator_measure(curator_version, doc_reader_version, rule_set_stamp, vocab_revision)"
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_curator_measure_fingerprint ON curator_measure(fingerprint)"
    )
    conn.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS curator_archive (
            path TEXT NOT NULL PRIMARY KEY,
            row_path TEXT NOT NULL DEFAULT '',
            ext TEXT NOT NULL DEFAULT '',
            size INTEGER NOT NULL DEFAULT 0,
            mtime_ns INTEGER NOT NULL DEFAULT 0,
            central_directory_digest TEXT NOT NULL DEFAULT '',
            docs_json TEXT NOT NULL DEFAULT '[]',
            skipped_json TEXT NOT NULL DEFAULT '{}',
            read_at TEXT,
            seconds REAL NOT NULL DEFAULT 0,
            peekable INTEGER NOT NULL DEFAULT 0
        )
        """
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_curator_archive_row_path ON curator_archive(row_path)"
    )
    conn.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS curator_assessment (
            id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
            path TEXT NOT NULL,
            curator_version INTEGER NOT NULL DEFAULT 0,
            doc_reader_version INTEGER NOT NULL DEFAULT 0,
            rule_set_stamp TEXT NOT NULL DEFAULT '',
            vocab_revision INTEGER NOT NULL DEFAULT 0,
            fingerprint TEXT NOT NULL DEFAULT '',
            decision_json TEXT NOT NULL,
            decision_digest TEXT NOT NULL,
            decided_at TEXT NOT NULL,
            run_id TEXT NOT NULL DEFAULT ''
        )
        """
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_curator_assessment_path "
        "ON curator_assessment(path, decided_at)"
    )
    conn.exec_driver_sql(
        """
        CREATE TABLE IF NOT EXISTS curator_pass_state (
            scope TEXT NOT NULL PRIMARY KEY,
            resume_token TEXT,
            backlog_json TEXT NOT NULL DEFAULT '[]',
            coverage_json TEXT NOT NULL DEFAULT '{}',
            updated_at TEXT NOT NULL
        )
        """
    )
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_curator_pass_state_updated ON curator_pass_state(updated_at)"
    )


def _migration_021_archive_reader(conn: Connection) -> None:
    """Per-archive reader identity and member counts on ``curator_archive`` (Mf-s1e4).

    The evidence must be per ARCHIVE, not per row. A mixed row's ``.zip`` and ``.7z``
    used to share one ``docs_json``/``skipped_json`` write, so an unreadable ``.7z``
    claimed the row's skip block and a ``.7z`` carried a ``read_at`` that was really a
    zip peek's stamp - a LIVE bug, fixed here by giving each archive row its own
    ``backend``, ``counts_json`` and ``doc_reader_version``.

    ``doc_reader_version`` defaults to ``0`` and is NOT backfilled on purpose: every
    existing archive row becomes stale-under-v2 exactly once, and that set IS the
    re-peek set the first pass after the upgrade performs. A backfill would silently
    declare archives read by a reader they never met. ``backend`` stays NULL until a
    peek names one, which is how a host with no reader for a format is reported
    instead of guessed at. ``counts_json`` is the member counts (members/models/docs/
    images/others) that ``docs_json`` and ``skipped_json`` cannot carry without
    changing what those columns mean to the report.

    Re-applying is harmless: ``_add_column`` is PRAGMA-guarded, exactly like 004-020.
    """
    _add_column(conn, "curator_archive", "doc_reader_version", "INTEGER NOT NULL DEFAULT 0")
    _add_column(conn, "curator_archive", "backend", "TEXT")
    _add_column(conn, "curator_archive", "counts_json", "TEXT NOT NULL DEFAULT '{}'")


def _migration_022_library_vocabulary(conn: Connection) -> None:
    """A library's makers and systems become ITS ROWS (Mf-im8f).

    The engine used to carry one library's maker names and one system name as module
    constants. For every other install they were meaningless and invisible: a maker
    the code did not know could never be confirmed, and a maker it did know was
    asserted without that operator's consent. These two tables are where those facts
    belong, and they are **seeded with NOTHING** - a fresh database has zero makers
    and zero systems, and the twelve names one operator confirmed are ordinary rows in
    HIS database.

    A row is a DECISION, not a measurement: `status` is `suggested` (the engine saw the
    name but nobody has agreed), `confirmed` (the operator says this library has this
    maker/system, so it may name a folder), or `rejected` (never propose it again -
    filtered at the source, so it cannot reappear in a suggestion or in an impact
    list). `name` is the spelling as first seen; `canonical_name` is the operator's
    chosen spelling and the uniqueness key (NOCASE, so two casings of one name cannot
    both exist); `aliases_json` is the other spellings that fold onto it;
    `evidence_json` is WHERE it was seen (a document inside an archive, a folder name,
    a provider handle), kept because a suggestion nobody can audit is noise;
    `witness_rows` is how many rows carried it; `decided_by`/`decided_at` are the
    audit trail for the decision.

    `system` carries `maker_id` because a system is a product LINE inside a maker's
    catalogue and the operator may record which maker publishes it. It is nullable:
    the catalogue relationship is evidence, and a system whose publisher nobody has
    decided stays unattributed rather than inventing one.

    `curator_measure.system_vocab_revision` is the cache's fifth freshness key made
    real. It defaults to 0 and is NOT backfilled: every existing row is stale under a
    real revision exactly once, which is the honest answer (nobody has decided this
    library's vocabulary yet), and a backfill would declare a row decided under a
    vocabulary it never met.

    Re-applying is harmless: every statement is ``IF NOT EXISTS`` or ``_add_column``
    (PRAGMA-guarded), exactly like 004-021. There is deliberately NO ``INSERT`` here.
    """
    for table in ("maker", "system"):
        conn.exec_driver_sql(
            f"""
            CREATE TABLE IF NOT EXISTS {table} (
                id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                canonical_name TEXT NOT NULL,
                aliases_json TEXT NOT NULL DEFAULT '[]',
                status TEXT NOT NULL DEFAULT 'suggested'
                    CHECK (status IN ('suggested', 'confirmed', 'rejected')),
                evidence_json TEXT NOT NULL DEFAULT '[]',
                witness_rows INTEGER NOT NULL DEFAULT 0,
                decided_by TEXT,
                decided_at TEXT
            )
            """
        )
        conn.exec_driver_sql(
            f"CREATE UNIQUE INDEX IF NOT EXISTS idx_{table}_canonical_name "
            f"ON {table}(canonical_name COLLATE NOCASE)"
        )
        # The suggestion sort: unreviewed first, most witnesses first. One index,
        # because that IS the default order the review queue asks for.
        conn.exec_driver_sql(
            f"CREATE INDEX IF NOT EXISTS idx_{table}_suggestion_sort "
            f"ON {table}(status, witness_rows DESC, canonical_name COLLATE NOCASE)"
        )
    _add_column(conn, "system", "maker_id", "INTEGER REFERENCES maker(id)")
    conn.exec_driver_sql(
        "CREATE INDEX IF NOT EXISTS idx_system_maker ON system(maker_id)"
    )
    _add_column(conn, "curator_measure", "system_vocab_revision", "INTEGER NOT NULL DEFAULT 0")
    # The archive half of the reader axis. `doc_reader_version` answers "did the
    # FORMATS change"; this answers "did any READER CAP move". Without it the maker
    # document page cap could be raised and silently do nothing, because the peek
    # gate keys on the version alone - the page cap is evidence-time, so it has to
    # ride the PEEK axis. An empty stamp is a row nobody can claim matched, so every
    # pre-022 archive re-peeks once: the same honest "stale exactly once" answer the
    # reader version already gives.
    _add_column(conn, "curator_archive", "reader_stamp", "TEXT NOT NULL DEFAULT ''")


def _migration_023_impact_cache(conn: Connection) -> None:
    """What confirming a name would move becomes STORED, per vocabulary row (Mf-hzk7).

    Opening the review queue used to compute placement impact for every suggested
    maker and system on the request thread - an O(N) read that grew with the library
    and held the GIL while it did it. The number is a property of ONE row, it changes
    only when the four stamps below move, and it is what the operator sorts and pages
    by, so it is stored here.

    Three INTEGER scalars rather than an ``impact_json`` blob, because a blob cannot be
    ORDERED or PAGED in SQL without loading and parsing every row - which is exactly
    the O(N) read this ticket deletes. ``impact_rows``/``impact_moves``/``impact_bytes``
    are the whole wire payload; the route rebuilds the ``impact`` dict from them.

    ``impact_as_of`` NULL and every stamp at its empty value mean NEVER COMPUTED. There
    is NO backfill: no ``UPDATE``, no ``INSERT``, so every existing row is honestly
    stale exactly once and the first run after the upgrade computes it - the same
    answer 022 gave ``system_vocab_revision``. A backfill would have had to compute the
    very numbers this migration exists to stop computing on the request path.

    Four stamps, because four independent things invalidate a stored decision:
    ``impact_vocab_revision`` (``maker_revision_number()``: every maker row plus the
    decide-time tunables that ride that payload), ``impact_system_vocab_revision``
    (``system_revision_number()``: a separate key, because a system's spelling or
    ``maker_id`` moves ``_system_key`` and ``_nearest_system``), ``impact_rule_stamp``
    (``f"{CURATOR_VERSION}:{PLACEMENT_RULE_SET_STAMP}"``: a rule change re-decides
    every row from identical facts and no revision covers it) and
    ``impact_facts_fingerprint`` (a sha256 over the sorted ``(path, decision_digest)``
    pairs of every ``curator_measure`` row with ``decision_json NOT NULL`` - the exact
    set the impact pass reads).

    The READ PATH NEVER REPAIRS A STAMP. A mismatch serves the last stored number with
    its ``as_of`` and ``stale`` flag set, so a screen always shows a measured answer
    and never blocks on a measurement; the next impact run refreshes it. `rank_points`
    and `rank_stamp` are the stored answer to the same question for the default
    ``order=rank``, written by the suggestion run and by the impact refresh alike.

    ``idx_<table>_suggestion_sort`` from 022 is kept: 022 is immutable, and the index is
    now redundant with ``idx_<table>_order_rank``'s ``(status, witness_rows DESC,
    canonical_name)`` fallback that ``order=rank`` uses while ``rank_stamp`` is empty.
    It is not dropped because dropping an index another version wrote buys one write
    path nothing and would make a downgrade pay for a rebuild.

    Re-applying is harmless: every statement is ``IF NOT EXISTS`` or ``_add_column``
    (PRAGMA-guarded), exactly like 004-022. There is deliberately NO ``INSERT`` and no
    ``UPDATE`` here.
    """
    for table in ("maker", "system"):
        _add_column(conn, table, "impact_rows", "INTEGER NOT NULL DEFAULT 0")
        _add_column(conn, table, "impact_moves", "INTEGER NOT NULL DEFAULT 0")
        _add_column(conn, table, "impact_bytes", "INTEGER NOT NULL DEFAULT 0")
        _add_column(conn, table, "impact_as_of", "TEXT NULL")
        _add_column(conn, table, "impact_vocab_revision", "INTEGER NOT NULL DEFAULT 0")
        _add_column(conn, table, "impact_system_vocab_revision", "INTEGER NOT NULL DEFAULT 0")
        _add_column(conn, table, "impact_rule_stamp", "TEXT NOT NULL DEFAULT ''")
        _add_column(conn, table, "impact_facts_fingerprint", "TEXT NOT NULL DEFAULT ''")
        _add_column(conn, table, "rank_points", "INTEGER NOT NULL DEFAULT 0")
        _add_column(conn, table, "rank_stamp", "TEXT NOT NULL DEFAULT ''")
        # The list route pages by these, so the page is SQL and not a load: one index
        # per `order` the route accepts, each opening on `status` because every request
        # is status-filtered and `witness_rows DESC` is the tie-break all three share.
        conn.exec_driver_sql(
            f"CREATE INDEX IF NOT EXISTS idx_{table}_order_rank "
            f"ON {table}(status, rank_points DESC, witness_rows DESC, canonical_name COLLATE NOCASE)"
        )
        conn.exec_driver_sql(
            f"CREATE INDEX IF NOT EXISTS idx_{table}_order_impact "
            f"ON {table}(status, impact_moves DESC, impact_rows DESC, witness_rows DESC, "
            f"canonical_name COLLATE NOCASE)"
        )
        conn.exec_driver_sql(
            f"CREATE INDEX IF NOT EXISTS idx_{table}_order_name "
            f"ON {table}(status, canonical_name COLLATE NOCASE)"
        )


def _migration_024_operation_acknowledged(conn: Connection) -> None:
    """An acknowledgement is a fact, not a deletion (Mf-769p).

    Two nullable TEXT columns on ``operation`` record WHEN and BY WHOM a finished
    operation's failure was acknowledged. Nothing is deleted or rewritten: the row
    keeps its ``error``, its ``finished_at`` and every ``operation_step.result_json``,
    and it still ages out at the existing prune thresholds - the complaint this
    answers is the chip that never stopped saying "failed", not the ledger.

    ``acknowledged_by`` is a username SNAPSHOT, not a foreign key, copied the way
    ``audit.AuditEvent.actor`` and ``asset.created_by`` are, so a renamed or deleted
    user cannot turn an old acknowledgement anonymous. NULL means never acknowledged;
    the read paths treat ``acknowledged_at IS NULL`` as unacknowledged.

    Re-applying is harmless: ``_add_column`` is PRAGMA-guarded, exactly like 004-023.
    There is deliberately NO ``INSERT`` and no ``UPDATE`` here.
    """
    _add_column(conn, "operation", "acknowledged_at", "TEXT NULL")
    _add_column(conn, "operation", "acknowledged_by", "TEXT NULL")


MIGRATIONS: tuple[Migration, ...] = (
    Migration(1, "initial_schema", _migration_001_initial_schema),
    Migration(2, "nested_folders_and_mount_sources", _migration_002_nested_folders_and_mount_sources),
    Migration(3, "asset_metadata_and_bundles", _migration_003_asset_metadata_and_bundles),
    Migration(4, "folder_identity_and_reference_flags", _migration_004_folder_identity_and_reference_flags),
    Migration(5, "users_and_sessions", _migration_005_users_and_sessions),
    Migration(6, "audit_log", _migration_006_audit_log),
    Migration(7, "projects", _migration_007_projects),
    Migration(8, "import_run_history", _migration_008_import_run_history),
    Migration(9, "asset_file_order", _migration_009_asset_file_order),
    Migration(10, "oidc_identities", _migration_010_oidc_identities),
    Migration(11, "session_rotation_history", _migration_011_session_rotation_history),
    Migration(12, "mfa_totp", _migration_012_mfa_totp),
    Migration(13, "asset_thumb_version", _migration_013_asset_thumb_version),
    Migration(14, "asset_attribution", _migration_014_asset_attribution),
    Migration(15, "operations_core", _migration_015_operations_core),
    Migration(16, "move_ledger", _migration_016_move_ledger),
    Migration(17, "drop_import_run_history", _migration_017_drop_import_run_history),
    Migration(18, "repair_3dm_mime", _migration_018_repair_3dm_mime),
    Migration(19, "project_systems", _migration_019_project_systems),
    Migration(20, "curator_cache", _migration_020_curator_cache),
    Migration(21, "archive_reader", _migration_021_archive_reader),
    Migration(22, "library_vocabulary", _migration_022_library_vocabulary),
    Migration(23, "impact_cache", _migration_023_impact_cache),
    Migration(24, "operation_acknowledged", _migration_024_operation_acknowledged),
)


def _ensure_migration_table(database_engine: Engine) -> None:
    with database_engine.begin() as conn:
        conn.exec_driver_sql(
            """
            CREATE TABLE IF NOT EXISTS schema_migration (
                version INTEGER NOT NULL PRIMARY KEY,
                name VARCHAR NOT NULL,
                applied_at VARCHAR NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """
        )


def applied_migrations(database_engine: Engine = engine) -> dict[int, str]:
    _ensure_migration_table(database_engine)
    with database_engine.connect() as conn:
        rows = conn.exec_driver_sql(
            "SELECT version, name FROM schema_migration ORDER BY version"
        ).fetchall()
    return {int(version): str(name) for version, name in rows}


def run_migrations(
    database_engine: Engine = engine,
    migrations: Iterable[Migration] = MIGRATIONS,
) -> int:
    """Apply each missing migration once and return the resulting schema version."""
    _ensure_migration_table(database_engine)
    ordered = tuple(sorted(migrations, key=lambda migration: migration.version))
    if len({migration.version for migration in ordered}) != len(ordered):
        raise RuntimeError("Duplicate schema migration version")
    expected_versions = {migration.version for migration in ordered}
    unexpected_versions = set(applied_migrations(database_engine)) - expected_versions
    if unexpected_versions:
        versions = ", ".join(str(version) for version in sorted(unexpected_versions))
        raise RuntimeError(
            f"Database contains schema migration version(s) newer or unknown to this build: {versions}"
        )

    for migration in ordered:
        with database_engine.begin() as conn:
            existing = conn.exec_driver_sql(
                "SELECT name FROM schema_migration WHERE version = ?",
                (migration.version,),
            ).fetchone()
            if existing:
                if str(existing[0]) != migration.name:
                    raise RuntimeError(
                        f"Schema migration {migration.version} is recorded as "
                        f"{existing[0]!r}, expected {migration.name!r}"
                    )
                continue
            migration.apply(conn)
            conn.exec_driver_sql(
                "INSERT INTO schema_migration(version, name) VALUES (?, ?)",
                (migration.version, migration.name),
            )

    applied = applied_migrations(database_engine)
    return max(applied, default=0)


if __name__ == "__main__":
    print(f"Curiarium schema version: {run_migrations(engine)}")
