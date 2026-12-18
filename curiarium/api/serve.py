"""uvicorn's entrypoint: the one place `API_WORKERS` becomes `--workers`.

`workers=1` takes uvicorn's plain in-process path (`Server.run()`), identical to
the old `uvicorn main:app` CMD; `workers>1` takes its `Multiprocess` supervisor,
which spawns the workers. The port is an argument (the container default stays
8000) rather than a second env key.

`config.env_int` swallows a bad value and returns its default, so the value is
validated here on the raw environment: `config.py` is not where validation goes.
"""

import os
import sys

import uvicorn

import config

DEFAULT_PORT = 8000


def workers() -> int:
    """How many uvicorn worker processes to start, validated on the raw env."""
    raw = (os.environ.get("API_WORKERS") or "").strip()
    if not raw:
        return max(1, config.API_WORKERS)
    try:
        count = int(raw)
    except ValueError:
        raise SystemExit(f"API_WORKERS must be a whole number, got {raw!r}") from None
    if count < 1:
        raise SystemExit(f"API_WORKERS must be at least 1, got {count}")
    return count


def run(port: int = DEFAULT_PORT) -> None:
    count = workers()
    if count > 1 and config.OIDC_ENABLED:
        # Refused BEFORE uvicorn.run: a refusal inside a spawned worker would
        # exit the child with STARTUP_FAILURE while uvicorn.run() still returns
        # normally and this process would exit 0, looking like a clean stop.
        raise SystemExit(
            "API_WORKERS>1 cannot be used with OIDC_ENABLED: the SSO pending-state and "
            "handoff stores are in-process, so two workers cannot share an in-flight "
            "login (see docs/architecture/CONFIGURATION.md, SSO, and ADR 0006). "
            "Set API_WORKERS=1 or OIDC_ENABLED=false."
        )
    # No log line before this call: the root logger has no handler until main's
    # configure_logging() runs, so anything logged before that is dropped.
    # access_log=False because uvicorn's access log records the full request
    # line, query string included, and that carries a signed file grant.
    uvicorn.run("main:app", host="0.0.0.0", port=port, workers=count, access_log=False)


if __name__ == "__main__":
    run(int(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_PORT)
