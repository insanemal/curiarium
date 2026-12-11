"""Bundle detection: a dry-run report from disk, and nothing that writes it (Mf-vwqf).

The report is a READ and nothing else. It walks the storage root and reads at most
three small documents per candidate; it creates no folder, no row and no file, so
it is safe to serve to a viewer and safe to re-request. Like
``GET /storage/capabilities`` it answers from local state only - no network, no
host probing - which is also what keeps the permission sweeps hermetic.

There is no create route here any more: a confirmed row is enacted by the
``create-project`` OPERATION (``params["bundle"]``), whose plan runs this module's
``bundle_lookup``/``resolve_create`` at review time and whose run executes the
member list the review named. That is why a create is audited as
``operation.submit`` plus its own lifecycle rows and why this module owns no
audit action at all.

A zip with no extracted twin is reported and always ``blocked``/``archive_only``:
creation happens from *registered* assets, so the extraction door is the
``extract`` operation - an archive already in the library extracts in place into
its twin directory - and a scan then registers it, never a create from an archive.

Enrichment is an OPERATIONS workflow (``enrich``), not a route in this module:
``POST /bundles/enrich`` was the one door here that reached the network, and it
is now a plan whose review names the rules and a run whose one step calls the
same primitive. ``GET /bundles/detect`` stays a disk walk and must remain
offline and deterministic; nothing here fetches.
"""

from typing import Optional

from fastapi import APIRouter, Depends, Query, Request

import audit
import bundle_service
from auth import AuthContext
from permissions import require_contribute, require_read
from schemas import (
    BundleDismissRequest,
    BundleDismissResponse,
    BundleReportOut,
)

router = APIRouter()


# Bundle endpoints ----------------------------------------------
# Two routes over one detector: read the report, and hide a bundle that is not a
# project. The keys are storage-root-relative paths, so a request names what the
# report named and nothing is guessed. None of them networks: enrichment is the
# `enrich` operations workflow, and a create is the `create-project` one.


@router.get("/bundles/detect", response_model=BundleReportOut)
def detect_bundles(
    path: str = "",
    limit: int = Query(default=bundle_service.DEFAULT_LIMIT, ge=1, le=1000),
    include_dismissed: bool = False,
    _: Optional[AuthContext] = Depends(require_read),
):
    """The whole detection report, served from the Curator cache. Writes nothing.

    A READ: no walk, no engine call, no rows, no commits. A scope no pass has
    measured renders as NOT MEASURED with a banner, never as an empty library;
    `path` scopes the cached rows and `limit` bounds them.
    """
    return bundle_service.build_report(path=path, limit=limit, include_dismissed=include_dismissed)


@router.post("/bundles/dismiss", response_model=BundleDismissResponse)
def dismiss_bundles(
    request: Request,
    body: BundleDismissRequest,
    context: Optional[AuthContext] = Depends(require_contribute),
):
    """Hide or un-hide bundles in the report; a toggle, so dismiss has an undo."""
    return bundle_service.set_dismissals(body.keys, body.dismissed, audit.context_for(request, context))
