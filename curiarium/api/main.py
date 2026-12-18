"""Curiarium API entrypoint: app wiring, startup guards and the test patch surface.

The routes live in `routers/` now (Mf-x9dx split them out of this module); what
stays here is the FastAPI app, the lifespan boot checks, the CORS/request-id
middleware and the compatibility re-exports described below.

Why the database tail boots on a thread (Mf-argm): plain uvicorn
(uvicorn[standard]==0.52.1) runs `lifespan.startup()` BEFORE `loop.create_server`,
so a request is never served before boot finishes and the API has no
"listening but not ready" window. The container starts through `api/serve.py`
(`uvicorn.run("main:app", ...)`), which relies on that same
lifespan-before-serve ordering. Booting the database tail on
the `boot` daemon thread (the shipped default, `readiness.BOOT_INLINE = False`)
is what creates the window - the socket binds while migrations run - and the
readiness middleware is what makes it safe, because nothing reaches a route
until it is `ready`. This is a module constant, not an env flag: a new
operator-tunable key would have to be forwarded by the Dockerfile and pinned by
`tests/test_deploy_manifest_env.py`, and an env default with no Dockerfile `ENV`
would make the feature dead code in production.
"""

import logging
import os
import threading
from contextlib import asynccontextmanager
from typing import List, Optional
from urllib.parse import urlparse

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from sqlalchemy.exc import OperationalError
from sqlmodel import Session
from starlette.middleware.cors import CORSMiddleware

import asset_service
import audit
import auth
import db_retry
import first_run
import leader
import login_throttle as login_throttle_module
import oidc
import permissions
import readiness
from asset_file_service import backfill_prepared_print_metadata
from asset_service import backfill_embedded_thumbnails, reconcile_thumb_versions
from auth import validate_auth_configuration
from config import (
    ASSET_FILE_MAX_BYTES,
    ASSET_FILE_MAX_COUNT,
    ASSET_FILE_TOTAL_MAX_BYTES,
    IMPORT_MAX_BYTES,
    MAX_UPLOAD_BYTES,
)
from db import THUMBS, engine
from import_service import (
    download_import_to_temp,
    download_zip_attempt,
    import_asset_attempt,
    import_asset_from_url,
    open_import_response,
)
from library_scan import scan_status, start_scan
from logging_setup import configure_logging
from migrations import run_migrations
from mount_import import mount_import_should_run
from readiness import ReadinessMiddleware
from request_id import RequestIDMiddleware
from routers import (
    asset_files,
    assets,
    audit_log,
    auth_users,
    bundles,
    curator,
    folders,
    imports,
    mfa,
    operations,
    projects,
    settings,
    snapshots,
    system,
    trash,
    uploads,
)
from routers import first_run as first_run_routes
from routers import (
    oidc as oidc_routes,
)
from routers.uploads import delete_asset_row_only
from url_utils import normalize_import_url
from version import __version__
from zip_service import arcname_for_asset

log = logging.getLogger(__name__)

# The routers this app serves, in include order. One list drives both the
# startup guard and the `include_router` calls below, so a router cannot be
# served without being checked (or checked without being served).
API_ROUTERS = (
    system.router,
    settings.router,
    snapshots.router,
    auth_users.router,
    # Immediately after the login surface it extends: first-run setup is the same
    # pre-session job one step earlier, and the order is what the guards read back.
    first_run_routes.router,
    mfa.router,
    audit_log.router,
    uploads.router,
    imports.router,
    asset_files.router,
    assets.router,
    folders.router,
    oidc_routes.router,
    projects.router,
    # Immediately after the project surface it creates into: a bundle create is a
    # bulk `POST /projects`, so the two routers sit together in the served order.
    bundles.router,
    # Immediately after the bundle report it serves from the cache: a Refresh is
    # the small control beside the queue it refreshes.
    curator.router,
    trash.router,
    # Last: an operation can touch the whole library, so it is served after
    # everything it reads.
    operations.router,
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # First, before any other boot line: uvicorn's own LOGGING_CONFIG leaves the
    # root logger handler-less, so without this every app log record is dropped.
    configure_logging()
    validate_auth_configuration()
    # The same fail-closed contract one feature over: a half-configured or
    # fail-open SSO setup must stop the boot, not surface as a login that
    # breaks on its first request. Clears the in-process state and handoff
    # stores too, so a restarted process never inherits a spent state.
    oidc.validate_oidc_configuration()
    oidc.reset()
    # Extracting into the library is the one thing the Curator must never do, and the
    # read-only guarantee depends on it: a spill file written under the library (or
    # its thumbs) would be indexed as content by the next scan and offered as a
    # project. The guard names CURATOR_SCRATCH_DIR in its refusal, so the operator is
    # told which knob is wrong. Function-local like the other lazy imports below: no
    # module outside a pass needs the scratch machinery.
    import curator_scratch

    curator_scratch.assert_scratch_outside_storage()
    # Fail at boot, not at the first request: a route that forgot its permission
    # level (or drifted from ROUTE_PERMISSIONS) is a security bug, so this check
    # refuses to start serving until it is fixed. The routes come from the
    # routers we own, not from `app.routes`: fastapi's lazy route tree hides the
    # included routes, and a guard that sees nothing checks nothing.
    permissions.assert_routes_classified(permissions.router_routes(*API_ROUTERS))
    # Same contract one level down: a mutating route that emits no audit event
    # (and is not exempt with a reason) is a bug that must not reach production.
    audit.assert_audit_coverage()
    login_throttle_module.limiter.reset()
    login_throttle_module.mfa_limiter.reset()
    login_throttle_module.first_run_limiter.reset()
    # Both events are created here, BEFORE the boot thread exists, so the
    # post-`yield` `.set()` calls can never race their creation.
    operations_stop = threading.Event()
    session_prune_stop = threading.Event()
    leader_stop = threading.Event()
    # The leader gate (Mf-88az): engaged only when more than one worker can
    # exist, so the single-worker default takes no lock and writes no marker.
    needed = leader.leader_needed()
    claim = None
    if needed:
        leader.check_worker_compatibility()
        claim = leader.claim()
        if claim is not None:
            leader.hold(claim)
            log.info("startup leader: this process owns the startup lock")
    if claim is not None or not needed:
        # None-safe sweep: the single-worker default always sweeps exactly as
        # today; a gated leader skips it only when it is REPLACING a dead leader,
        # whose siblings may hold a live upload in .incoming (sweep_staging_dir
        # unlinks every file).
        sweep = True if claim is None else not claim.replacing
        if readiness.BOOT_INLINE:
            # The tests' pinned path, and today's behaviour: an exception here
            # propagates and stops the boot. Never `os._exit` on this path, it would
            # kill the pytest process.
            _boot_database(operations_stop, session_prune_stop, sweep=sweep)
        else:
            readiness.mark_starting(readiness.STARTING_REASON)
            threading.Thread(
                target=_boot_database_thread,
                args=(operations_stop, session_prune_stop, sweep),
                name="boot",
                daemon=True,
            ).start()
    else:
        # A follower: serve requests only, and open the readiness gate once the
        # leader publishes its boot marker (never against a half-migrated
        # database).
        readiness.mark_starting(readiness.WAITING_FOR_LEADER_REASON)
        threading.Thread(
            target=leader.follow,
            args=(leader_stop, operations_stop, session_prune_stop),
            name="leader-follower",
            daemon=True,
        ).start()
    yield
    # The snapshot scheduler leaks its event, so its thread lives until process
    # exit; this one is held precisely so shutdown can stop it.
    session_prune_stop.set()
    operations_stop.set()
    leader_stop.set()
    # Releases the initial claim AND a takeover claim; a no-op for a follower.
    leader.release_held()


def _boot_database(operations_stop: threading.Event, session_prune_stop: threading.Event, sweep: bool = True) -> None:
    """Everything that needs the database, in boot order, ending in `mark_ready()`."""
    run_migrations(engine)
    # After the migrations, because the answer needs the users table. One line, and
    # only when the flag is on: an operator who opened the window has to be able to
    # read back whether it is still open, and an operator who did not is not told
    # about a surface that 404s.
    if auth.AUTH_FIRST_RUN_SETUP:
        with Session(engine) as session:
            log.info(first_run.startup_notice(session))
    # A row left `running` belongs to a previous process that died before it
    # could finish. The repair is `operations_runner.resume_on_startup()` below,
    # after `run_migrations` and BEFORE the mount import is submitted: a mount
    # import caught `running` is failed with `error="interrupted"` there, and
    # because it runs first it cannot catch this boot's own row.
    # Operations (Mf-5t30): repair rows a previous process left `running`, then
    # start the coordinator thread when the background runner is enabled. Both
    # run after the two boot guards and `run_migrations`, so the operations
    # tables exist and nothing here can precede them. The function-local import
    # mirrors the `snapshot_schedule` idiom below.
    import operations_runner

    operations_runner.resume_on_startup()
    if operations_runner.should_run():
        threading.Thread(target=operations_runner.run_forever, args=(operations_stop,), daemon=True).start()
    # Runs after `run_migrations` and before the readiness gate opens, so a
    # single-process deployment cannot have an in-flight upload for the sweep to
    # race. A gated leader [Mf-88az] skips it when it replaces a dead leader: the
    # sibling workers are already serving and may hold a live upload in .incoming.
    if sweep:
        asset_service.sweep_staging_dir()
    threading.Thread(target=backfill_embedded_thumbnails, daemon=True).start()
    # The counter has to be repaired for pre-v13 rows before listings stop
    # statting; one names-only scandir plus chunked updates, so it is cheap and
    # must never block the boot. After `run_migrations`, because it writes the
    # new column.
    threading.Thread(target=reconcile_thumb_versions, daemon=True).start()
    threading.Thread(target=backfill_prepared_print_metadata, daemon=True).start()
    if mount_import_should_run():
        # After `run_migrations` and after `operations_runner.resume_on_startup()`
        # above, so the tables exist and a crashed row is repaired before this
        # boot's row is submitted. A daemon thread because the submit and the walk
        # must never block the lifespan, the same reason the deleted mount thread
        # was one.
        threading.Thread(target=operations_runner.start_mount_import, daemon=True).start()
    # Unconditional, unlike the snapshot scheduler: expired and long-revoked
    # session rows are dead weight that must not accumulate, and there is no
    # deployment that wants them kept. The stop event is ours so the thread
    # exits on shutdown instead of leaking for the process lifetime.
    import session_prune

    threading.Thread(target=session_prune.run_forever, args=(session_prune_stop,), daemon=True).start()
    # Last in the boot sequence on purpose: the scheduled-snapshot thread is
    # provably started after migrations and after both boot guards, and the
    # function-local import keeps the snapshot stack out of every `import main`
    # (mirroring the function-local `import snapshot_zfs` idiom).
    import snapshot_schedule

    if snapshot_schedule.should_run():
        threading.Thread(target=snapshot_schedule.run_forever, args=(threading.Event(),), daemon=True).start()
    # LAST line of the boot: only now may the readiness middleware let a request
    # through to a database that is fully migrated and guarded.
    readiness.mark_ready()
    # The marker followers poll: a no-op unless this process holds the leader claim,
    # so the single-worker default writes nothing.
    leader.publish_ready()


def _boot_database_thread(operations_stop: threading.Event, session_prune_stop: threading.Event, sweep: bool = True) -> None:
    """Run the database boot on the `boot` thread, dying loudly if it cannot finish."""
    try:
        _boot_database(operations_stop, session_prune_stop, sweep)
    except BaseException:
        # A boot thread that cannot finish must never leave the API answering
        # "starting" forever: today's fail-fast/crash-loop contract is preserved
        # (`os._exit` and not `SystemExit`, because the loop is already serving
        # and a raise here would not stop uvicorn).
        log.exception("boot failed; exiting so the container restarts")
        os._exit(1)


app = FastAPI(title="Curiarium API", version=__version__, lifespan=lifespan)


def normalize_origin(raw: str) -> Optional[str]:
    raw = (raw or "").strip()
    if not raw:
        return None
    try:
        parsed = urlparse(raw)
    except Exception:
        return None
    if not parsed.scheme or not parsed.netloc:
        return None
    return f"{parsed.scheme}://{parsed.netloc}"


def resolve_cors_origins() -> str:
    raw = os.getenv("CORS_ORIGINS")
    if raw:
        return raw
    candidates: List[str] = []
    for name in ("PUBLIC_URL", "VITE_API_URL"):
        origin = normalize_origin(os.getenv(name, ""))
        if origin:
            candidates.append(origin)
    if candidates:
        # Preserve order, remove duplicates.
        return ",".join(dict.fromkeys(candidates))
    return "http://localhost:5173"


origins_env = resolve_cors_origins()
origins = [o.strip() for o in origins_env.split(",") if o.strip()] or ["*"]
# Register readiness BEFORE CORS: `add_middleware` prepends, so the last one
# added is the outermost. The stack is ServerError -> RequestID -> CORS ->
# Readiness -> ExceptionMiddleware, i.e. Readiness sits INSIDE CORS - a 503
# without CORS headers is a 503 the browser cannot show the user. The two
# readiness header names are exposed below so the browser can read them
# cross-origin.
app.add_middleware(ReadinessMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[
        "X-Has-More",
        "X-Next-Offset",
        "X-Request-ID",
        readiness.STATE_HEADER,
        readiness.REASON_HEADER,
    ],
)
app.add_middleware(RequestIDMiddleware)

for router in API_ROUTERS:
    app.include_router(router)


# A busy database is a "retry in a moment", not a 500 with a traceback. Both
# handlers are registered by exception CLASS, never for `Exception`/500: Starlette
# serves class handlers from `ExceptionMiddleware`, which sits INSIDE
# `CORSMiddleware`, while the `Exception`/500 handler is served by
# `ServerErrorMiddleware` OUTSIDE it - and a 503 without CORS headers is a 503 the
# browser cannot show the user.
def _busy_response() -> JSONResponse:
    return JSONResponse(
        status_code=503,
        content={"detail": db_retry.BUSY_SENTENCE},
        headers={"Retry-After": db_retry.RETRY_AFTER},
    )


@app.exception_handler(db_retry.DatabaseBusy)
def _database_busy(_request: Request, exc: db_retry.DatabaseBusy) -> JSONResponse:
    log.warning("database busy, answering 503: %s", exc)
    return _busy_response()


# The backstop that makes "every writer is retried" true without wrapping every
# commit site in the codebase: a lock that exhausted its budget somewhere without
# `db_retry.retry` still leaves the client with a retryable 503. Anything that is
# not a lock is re-raised untouched, so the 500 we had before stays exactly that.
@app.exception_handler(OperationalError)
def _database_lock_backstop(_request: Request, exc: OperationalError) -> JSONResponse:
    if not db_retry.is_locked(exc):
        raise exc
    log.warning("database lock escaped a retry site, answering 503: %s", exc)
    return _busy_response()


# Compatibility re-exports: the test patch surface ------------------------------
# The suite monkeypatches these names ON THIS MODULE (`monkeypatch.setattr(main,
# "THUMBS", ...)`, `setattr(main, "start_scan", ...)`, ...), and `setattr` runs
# with `raising=True`, so each name must exist here. The handlers resolve them at
# call time through `seams` (and `db.THUMBS` for the thumbnail root), which is
# why these bindings are inert on their own. They are the patch surface: do not
# "clean up" the imports, and keep `__all__` in step with the names the tests pin.
__all__ = (
    # the names the suite monkeypatches on this module
    "THUMBS",
    "MAX_UPLOAD_BYTES",
    "IMPORT_MAX_BYTES",
    "ASSET_FILE_MAX_BYTES",
    "ASSET_FILE_TOTAL_MAX_BYTES",
    "ASSET_FILE_MAX_COUNT",
    "start_scan",
    "scan_status",
    "normalize_import_url",
    "import_asset_from_url",
    "import_asset_attempt",
    "download_zip_attempt",
    "open_import_response",
    "download_import_to_temp",
    # the ones it calls directly, plus the app object it drives
    "delete_asset_row_only",
    "oidc",
    "arcname_for_asset",
    "lifespan",
    "app",
)
