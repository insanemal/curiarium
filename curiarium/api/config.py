import os
from typing import Optional

from extension_policy import BLOCKED_SUFFIXES, IMPORT_PRIORITY, IMPORTABLE_SUFFIXES


def env_int(name: str, default: int) -> int:
    try:
        value = os.getenv(name)
        return default if value is None else int(value)
    except (TypeError, ValueError):
        return default


def env_float(name: str, default: float) -> float:
    try:
        value = os.getenv(name)
        return default if value is None else float(value)
    except (TypeError, ValueError):
        return default


def env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "y", "on"}


# The four import sets are PROJECTIONS of `extension_policy`, never their own
# copy of the vocabulary (Mf-4yp4). One suffix has one answer per capability, and
# four doors - the import door, the mount walk, the folder picker and the zip
# reader - ask about the same formats; four hand-written tables answered three
# different ways, so a `.png` was storable by three doors and refused by a
# fourth. `extension_policy.SUFFIX_ROWS` is now the only table, and these read it.
#
# `IMPORT_BLOCKED_EXTS` is no longer a hand-picked deny-list: it is exactly
# `role=other` (the 11 web-clutter suffixes a download page offers BESIDE its
# payload). The nine images left it because they are importable now, which is the
# point - being a suffix this server can render says nothing about whether a door
# may store it.
IMPORT_ALLOWED_EXTS = set(IMPORTABLE_SUFFIXES)
IMPORT_EXT_PRIORITY = list(IMPORT_PRIORITY)
IMPORT_BLOCKED_EXTS = set(BLOCKED_SUFFIXES)
IMPORT_TIMEOUT_SECONDS = env_int("IMPORT_TIMEOUT_SECONDS", 30)
IMPORT_MAX_REDIRECTS = env_int("IMPORT_MAX_REDIRECTS", 5)
IMPORT_MAX_MB = env_int("IMPORT_MAX_MB", 512)
IMPORT_MAX_BYTES = max(1, IMPORT_MAX_MB) * 1024 * 1024
IMPORT_ZIP_MAX_MB = env_int("IMPORT_ZIP_MAX_MB", 2048)
IMPORT_ZIP_MAX_BYTES = max(1, IMPORT_ZIP_MAX_MB) * 1024 * 1024
IMPORT_HTML_MAX_KB = env_int("IMPORT_HTML_MAX_KB", 4096)
IMPORT_HTML_MAX_BYTES = max(64, IMPORT_HTML_MAX_KB) * 1024

# Direct (non-import) upload cap. The reverse proxy in front of this API should
# enforce the same ceiling; nginx defaults to 1 MB unless configured otherwise.
# 0 disables the check (not recommended).
MAX_UPLOAD_MB = env_int("MAX_UPLOAD_MB", 4096)
MAX_UPLOAD_BYTES = max(0, MAX_UPLOAD_MB) * 1024 * 1024

# Supporting-file caps. The per-file cap defaults to the import cap, so an
# existing deployment keeps refusing the bytes it refused before; the total and
# the count are new ceilings. 0 disables that check.
ASSET_FILE_MAX_MB = env_int("ASSET_FILE_MAX_MB", IMPORT_MAX_MB)
ASSET_FILE_MAX_BYTES = max(0, ASSET_FILE_MAX_MB) * 1024 * 1024
ASSET_FILE_TOTAL_MAX_MB = env_int("ASSET_FILE_TOTAL_MAX_MB", 2048)
ASSET_FILE_TOTAL_MAX_BYTES = max(0, ASSET_FILE_TOTAL_MAX_MB) * 1024 * 1024
ASSET_FILE_MAX_COUNT = max(0, env_int("ASSET_FILE_MAX_COUNT", 50))
IMPORT_USER_AGENT = "Curiarium/1.0"
IMPORT_BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/121.0.0.0 Safari/537.36"
)

MOUNT_IMPORT_PATH = (os.getenv("IMPORT_MOUNT_PATH") or os.getenv("MOUNT_IMPORT_PATH") or "").strip()
MOUNT_IMPORT_EXTS_RAW = os.getenv("IMPORT_MOUNT_EXTS", "").strip()
MOUNT_IMPORT_INCLUDE_HIDDEN = env_bool("IMPORT_MOUNT_INCLUDE_HIDDEN", False)
MOUNT_IMPORT_ENABLED = env_bool("IMPORT_MOUNT_ON_STARTUP", True)
MOUNT_IMPORT_COPY = env_bool("IMPORT_MOUNT_COPY", True)
# The mount door's default set, projected from the same vocabulary: the door and
# the mount walk accept the same 25 suffixes now, so an operator need not discover
# a format the import door takes and the walk skips (`Mf-4yp4`).
DEFAULT_MOUNT_IMPORT_EXTS = set(IMPORTABLE_SUFFIXES)

# Login throttling: failures are counted per submitted username within the
# window; each repeated lockout strike doubles the lockout, capped at the max.
LOGIN_THROTTLE_ENABLED = env_bool("LOGIN_THROTTLE_ENABLED", True)
LOGIN_MAX_FAILURES = env_int("LOGIN_MAX_FAILURES", 5)
LOGIN_FAILURE_WINDOW_SECONDS = env_int("LOGIN_FAILURE_WINDOW_SECONDS", 900)
LOGIN_LOCKOUT_SECONDS = env_int("LOGIN_LOCKOUT_SECONDS", 300)
LOGIN_MAX_LOCKOUT_SECONDS = env_int("LOGIN_MAX_LOCKOUT_SECONDS", 3600)

# Pre-operation snapshots for the three destructive operations (S3). A policy is
# validated at import: a typo in a policy name must fail the boot, not silently
# turn a refusal into a proceed or the other way round. `warn` proceeds without
# a snapshot and says so; `strict` refuses only when SNAPSHOT_REQUIRE_CAPABILITY
# is set, because an advertised absence with no snapshot method is audited but
# not fatal (Empty trash must stay possible on ext4/tmpfs).
SNAPSHOT_POLICY_WARN = "warn"
SNAPSHOT_POLICY_STRICT = "strict"
SNAPSHOT_POLICIES = frozenset({SNAPSHOT_POLICY_WARN, SNAPSHOT_POLICY_STRICT})


def env_policy(name: str, raw: Optional[str], default: str) -> str:
    """One snapshot-policy value, validated at import: a typo must not be inert."""
    value = (raw or default).strip().lower()
    if value not in SNAPSHOT_POLICIES:
        raise ValueError(f"{name} must be one of {sorted(SNAPSHOT_POLICIES)}; got {value!r}")
    return value


SNAPSHOT_POLICY_PREDELETE = env_policy("SNAPSHOT_POLICY_PREDELETE", os.getenv("SNAPSHOT_POLICY_PREDELETE", "warn"), "warn")
SNAPSHOT_POLICY_PREPURGE = env_policy("SNAPSHOT_POLICY_PREPURGE", os.getenv("SNAPSHOT_POLICY_PREPURGE", "strict"), "strict")
SNAPSHOT_POLICY_PREBULK = env_policy("SNAPSHOT_POLICY_PREBULK", os.getenv("SNAPSHOT_POLICY_PREBULK", "strict"), "strict")
SNAPSHOT_REQUIRE_CAPABILITY = env_bool("SNAPSHOT_REQUIRE_CAPABILITY", False)

# Snapshot coalescing for a burst of folder deletes (Mf-c0a5). The folder tree
# deletes one folder per request, so six clicks used to cut six snapshots and
# spend six retention slots on one gesture. A follow-on folder delete that
# starts within this many seconds of the previous predelete snapshot reuses it
# instead. The window is anchored to the snapshot's own creation instant and a
# reuse never extends it, so a chain of deletes cannot keep one snapshot alive
# past this bound. 0 disables coalescing and restores one snapshot per delete.
# Only folder deletes coalesce: they rename bytes into `.trash` under the same
# root and unlink nothing, and the purge that does unlink always takes its own
# fresh per-request snapshot.
SNAPSHOT_COALESCE_SECONDS = 10

# Scheduled library snapshots (S8). The thread starts from `main.lifespan` only
# when this is true, so a deployment that never opted in takes no snapshot
# behind the operator's back. The defaults are the documented ones: daily, a
# five-minute due check, and a one-minute start delay that keeps the first tick
# clear of migrations and the boot guards.
SNAPSHOT_SCHEDULE_ENABLED = env_bool("SNAPSHOT_SCHEDULE_ENABLED", False)
SNAPSHOT_SCHEDULE_HOURS = env_int("SNAPSHOT_SCHEDULE_HOURS", 24)
SNAPSHOT_SCHEDULE_CHECK_SECONDS = env_int("SNAPSHOT_SCHEDULE_CHECK_SECONDS", 300)
SNAPSHOT_SCHEDULE_START_DELAY_SECONDS = env_int("SNAPSHOT_SCHEDULE_START_DELAY_SECONDS", 60)

# How many uvicorn worker processes serve the API (Mf-88az). 1 is today's behaviour
# bit for bit: one process, no leader lock, no gate. Above 1 the workers elect a
# leader by flock (see `leader.py`); only the leader runs the boot, the migrations and
# the per-process singletons, the rest serve requests only. Never exceed the box's
# cores. SQLite still serialises writes, so this buys request isolation and CPU
# headroom for reads, not write throughput.
API_WORKERS = env_int("API_WORKERS", 1)

# BTRFS snapshots are opt-in through a privileged sidecar: an empty URL means
# disabled (the default), never broken. The health probe runs inside every
# capability detection, so its timeout is a hardcoded budget rather than an
# operator-tunable environment key.
SNAPSHOT_BTRFS_SIDECAR_URL = os.getenv("SNAPSHOT_BTRFS_SIDECAR_URL", "")
SNAPSHOT_BTRFS_SIDECAR_TOKEN = os.getenv("SNAPSHOT_BTRFS_SIDECAR_TOKEN", "")
SNAPSHOT_BTRFS_TIMEOUT_SECONDS = 1

# External identity provider (OIDC / SSO, Mf-4c24). Opt-in: `OIDC_ENABLED`
# defaults to false and local password login keeps working either way. These are
# plain strings here and are parsed (CSV allow-lists, https-only issuer) by
# `oidc.validate_oidc_configuration()`, which refuses to boot on a partial or
# fail-open configuration. The redirect URI is derived from PUBLIC_URL rather
# than exposed as another knob, so the callback cannot drift from the origin the
# browser actually uses.
OIDC_ENABLED = env_bool("OIDC_ENABLED", False)
OIDC_ISSUER = os.getenv("OIDC_ISSUER", "").strip()
OIDC_CLIENT_ID = os.getenv("OIDC_CLIENT_ID", "").strip()
# Server-side only: it is never sent to the browser, never logged, and never
# written to an audit row.
OIDC_CLIENT_SECRET = os.getenv("OIDC_CLIENT_SECRET", "")
OIDC_SCOPES = os.getenv("OIDC_SCOPES", "openid profile email").strip()
OIDC_GROUPS_CLAIM = os.getenv("OIDC_GROUPS_CLAIM", "groups").strip()
# Allow-lists. Empty means "no restriction from this list", but the validator
# refuses to boot when BOTH are empty: an empty allow-list would admit every
# account the provider will authenticate. When both are set they compose with
# AND, so adding one can only narrow the door.
OIDC_ALLOWED_GROUPS = os.getenv("OIDC_ALLOWED_GROUPS", "").strip()
OIDC_ALLOWED_DOMAINS = os.getenv("OIDC_ALLOWED_DOMAINS", "").strip()
# The only escalation a claim may grant. `admin` has no slot: a group claim must
# never be able to mint an administrator, so `OIDC_ADMIN_GROUPS` exists only to
# be refused at boot rather than silently ignored.
OIDC_EDITOR_GROUPS = os.getenv("OIDC_EDITOR_GROUPS", "").strip()
OIDC_ADMIN_GROUPS = os.getenv("OIDC_ADMIN_GROUPS", "").strip()
# The role a first SSO sign-in earns. The accepted set is derived in
# `oidc.claim_grantable_roles()` - every role in `accounts.ROLES` except `admin` -
# so a new role becomes defaultable the moment it lands there. `admin` is refused
# at boot, exactly like `OIDC_ADMIN_GROUPS`, because a first sign-in must never
# earn it. The value is applied once, at provisioning: a stored role is never
# rewritten by a later sign-in.
OIDC_DEFAULT_ROLE = os.getenv("OIDC_DEFAULT_ROLE", "viewer").strip()

# Curator measurement passes (Mf-nogz). These budget WORK, never a decision, so
# they are operator-tunable. A pass stops cleanly at a row boundary when any one
# budget is spent and records its resume point and backlog in the database.
# `CURATOR_PASS_SCOPES` is a comma-separated list of storage-relative subtrees a
# nightly pass covers (empty means the whole library); the post-scan flag turns
# the automatic pass after a DONE `library-scan` on or off.
CURATOR_PASS_SECONDS = env_int("CURATOR_PASS_SECONDS", 300)
CURATOR_PASS_ARCHIVES = env_int("CURATOR_PASS_ARCHIVES", 200)
CURATOR_PASS_PEEK_BYTES = env_int("CURATOR_PASS_PEEK_BYTES", 1073741824)
CURATOR_PASS_SCOPES = tuple(
    scope.strip().strip("/")
    for scope in os.getenv("CURATOR_PASS_SCOPES", "").split(",")
    if scope.strip().strip("/")
)
CURATOR_NIGHTLY_INTERVAL_SECONDS = env_int("CURATOR_NIGHTLY_INTERVAL_SECONDS", 86400)
CURATOR_POST_SCAN_ENABLED = env_bool("CURATOR_POST_SCAN_ENABLED", True)
# The Curator's bounded scratch space (Mf-s1e4). It is used ONLY for one archive
# member that is too big to hold in memory and small enough to be worth parsing,
# and the file is deleted in a `finally` block, so it never outlives the read.
# Keep it on a tmpfs: it is a spill buffer, not storage. The boot guard refuses a
# directory inside the library or its thumbs, because a spill there would be
# indexed as content.
CURATOR_SCRATCH_DIR = os.getenv("CURATOR_SCRATCH_DIR", "/tmp/curiarium-curator").strip() or "/tmp/curiarium-curator"
CURATOR_SCRATCH_MAX_MB = env_int("CURATOR_SCRATCH_MAX_MB", 1024)
# The automatic pass runs after a library scan and on the nightly interval. It is
# NOT unbounded: it uses the three budgets above. The flag exists so a deployment
# that has not opted into archive peeking can still build the cache by hand.

# The Curator's placement tunables (Mf-im8f). These are DEFAULTS, not laws: the sibling
# floor, the creator-corroboration floor, the dominance ratio and the maker document
# page cap were tuned on one mount, so each is a setting with this default and an
# evidence sentence printed beside it in the UI. The engine never reads them - the
# caller builds a `proposal_engine.PlacementTunables` from the stored values - so a
# library of forty files and a library of a hundred thousand both get sane
# suggestions from the same wheel. `Mf-y6hs` adds the fifth, the container floor.
#
# The first three decide WHERE a row goes, so changing one re-decides every cached row
# and opens no archive (the cache's `vocab_revision` covers them). The page cap
# decides WHAT IS READ, so raising it rides the PEEK axis: it re-peeks, budgeted and
# resumable, which is the only way the number can have an effect at all.
#
# `CURATOR_PLACEMENT_CONTAINER_MIN_CHILDREN` (`Mf-y6hs`) is a THIRD kind: it decides
# which folders the SUGGESTION QUEUE may propose as a container, so it changes the next
# suggest/rebuild and no placement decision at all - which is why it is in no stamp and
# no `vocab_revision` (the decide-time numbers stay three). It counts DROPS (`Mf-o55s`):
# an immediate child folder holding a registered model somewhere in its subtree, or a
# registered managed archive sitting directly in the folder. The default 5 is MEASURED,
# not the ticket's 8: the owner's library holds a root folder with exactly five drops, so
# a floor of 8 cannot admit the case the rule exists for. The admit test is inclusive, so
# five drops admit at five.
CURATOR_PLACEMENT_MIN_SIBLINGS = env_int("CURATOR_PLACEMENT_MIN_SIBLINGS", 3)
CURATOR_PLACEMENT_CREATOR_CORROBORATION = env_int("CURATOR_PLACEMENT_CREATOR_CORROBORATION", 3)
CURATOR_PROPOSAL_DOMINANCE_THRESHOLD = env_float("CURATOR_PROPOSAL_DOMINANCE_THRESHOLD", 0.75)
CURATOR_PLACEMENT_MAKER_PDF_PAGES = env_int("CURATOR_PLACEMENT_MAKER_PDF_PAGES", 48)
CURATOR_PLACEMENT_CONTAINER_MIN_CHILDREN = env_int("CURATOR_PLACEMENT_CONTAINER_MIN_CHILDREN", 5)
