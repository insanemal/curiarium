"""Split from main.py in Mf-x9dx; behaviour-preserving move."""

from fastapi import APIRouter
from fastapi.responses import JSONResponse

import auth
import readiness
from version import __version__

router = APIRouter()


@router.get("/health", responses={503: {"description": readiness.STARTING_REASON}})
def health():
    """The one route the readiness gate never blocks.

    Because it IS the answer to "why can nothing else answer", it has to answer
    while starting: it reports the reason from ``readiness.snapshot()`` and
    touches no database.
    """
    state, reason = readiness.snapshot()
    if state != readiness.READY:
        return JSONResponse(
            status_code=503,
            content={
                "ok": False,
                "state": readiness.STARTING,
                "reason": reason,
                "version": __version__,
            },
            headers={"Retry-After": readiness.RETRY_AFTER},
        )
    return {
        "ok": True,
        "state": readiness.READY,
        "auth_required": auth.AUTH_ENABLED,
        "version": __version__,
    }
