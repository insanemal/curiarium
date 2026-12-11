import logging
from dataclasses import dataclass
from typing import Optional

from sqlmodel import Session

import config
from db import engine

# `mfa` imports `auth` only, and `auth` imports neither this module nor `db`, so
# the key constant can live with the TOTP code it names without a cycle.
from mfa import MFA_REQUIRE_ADMIN_KEY
from models import AppConfig

log = logging.getLogger(__name__)

MOUNT_IMPORT_ENABLED_KEY = "mount_import_enabled"
MOUNT_IMPORT_COPY_KEY = "mount_import_copy"
STORAGE_TEMPLATE_KEY = "storage_path_template"

# A file lands directly in the directory of the folder it belongs to, so the
# library's own directory tree is the layout and no second level is invented
# beneath it. This affects NEW WRITES ONLY: an existing file keeps the path it
# was written at, and re-arranging an existing tree is the approval-gated job of
# Mf-v9eg - never a silent migration. `{model}` stays a valid token: an install
# that deliberately saves the upstream one-directory-per-model layout
# (`RETIRED_DEFAULT_STORAGE_TEMPLATE` below) keeps rendering it. No schema
# change, no migration.
DEFAULT_STORAGE_TEMPLATE = "{folder}/{filename}"
# The default this key shipped with. A stored value equal to it is read as
# "unset" so an install that never chose a layout follows the new default
# instead of being pinned to the old one by the value `POST /settings/storage`
# once wrote while it was still the default. The marker below is what tells that
# pre-upgrade row apart from a retired default an operator picked on purpose.
RETIRED_DEFAULT_STORAGE_TEMPLATE = "{folder}/{model}/{filename}"
# Written only by `set_storage_template`, which is what `POST /settings/storage`
# calls, so "a value exists" plus "the marker is absent" means "stored before
# this change" rather than "chosen". No schema change, no migration.
STORAGE_TEMPLATE_CHOSEN_KEY = "storage_path_template_chosen"
# The retired-default read is logged once per process: it explains a layout
# change to anyone reading the log, and a per-request line would be noise.
_retired_default_logged = False
# One key holds the whole dismissal map: a bundle key is a rel path, so a row per
# bundle would be a working set we never read one row at a time (Mf-vwqf).
BUNDLE_DISMISSALS_KEY = "bundle.dismissals"
# One key holds the whole enrich map, keyed by `thingiverse:<id>`: a cached page
# is a working set read whole, exactly like the dismissals above (Mf-nivh).
BUNDLE_ENRICHMENTS_KEY = "bundle.enrichments"


def get_setting(key: str) -> Optional[str]:
    with Session(engine) as s:
        row = s.get(AppConfig, key)
        return row.value if row else None


def _apply_setting(session: Session, key: str, value: str) -> None:
    """Upsert one setting on the caller's session; the caller commits."""
    row = session.get(AppConfig, key)
    if row:
        row.value = value
    else:
        row = AppConfig(key=key, value=value)
        session.add(row)


def set_setting(key: str, value: str, *, session: Optional[Session] = None) -> None:
    """Store one setting.

    With `session` given, the write joins the caller's transaction so a settings
    change and its audit row commit together; without it, a session is opened
    and committed here, which is the behaviour every non-request caller uses.
    """
    if session is not None:
        _apply_setting(session, key, value)
        return
    with Session(engine) as own:
        _apply_setting(own, key, value)
        own.commit()


def get_bool_setting(key: str, default: bool) -> bool:
    raw = get_setting(key)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "y", "on"}


def set_bool_setting(key: str, value: bool, *, session: Optional[Session] = None) -> None:
    set_setting(key, "1" if value else "0", session=session)


def get_mount_import_enabled(default: bool) -> bool:
    return get_bool_setting(MOUNT_IMPORT_ENABLED_KEY, default)


def set_mount_import_enabled(value: bool, *, session: Optional[Session] = None) -> None:
    set_bool_setting(MOUNT_IMPORT_ENABLED_KEY, value, session=session)


def get_mount_import_copy(default: bool) -> bool:
    return get_bool_setting(MOUNT_IMPORT_COPY_KEY, default)


def set_mount_import_copy(value: bool, *, session: Optional[Session] = None) -> None:
    set_bool_setting(MOUNT_IMPORT_COPY_KEY, value, session=session)


def get_storage_template() -> str:
    """The layout new files are written in.

    A stored retired default (``RETIRED_DEFAULT_STORAGE_TEMPLATE``) is read as
    unset when ``STORAGE_TEMPLATE_CHOSEN_KEY`` is absent: that is the row an
    install which never chose a layout carries, written before this change. A
    retired default saved after this change carries the marker, is therefore a
    choice, and wins - an operator who deliberately wants the upstream
    one-directory-per-model layout simply saves ``{folder}/{model}/{filename}``.

    This affects NEW WRITES ONLY. An existing file keeps the path it already
    has: nothing on disk moves, and the returned template is never applied
    backwards to the library. Re-arranging an existing tree is the
    approval-gated job of Mf-v9eg - never silent, never a migration. No schema
    change, no migration.
    """
    global _retired_default_logged

    stored = get_setting(STORAGE_TEMPLATE_KEY)
    if not stored:
        return DEFAULT_STORAGE_TEMPLATE
    if stored.strip() == RETIRED_DEFAULT_STORAGE_TEMPLATE:
        # Only this branch pays the second read: the common path is one row.
        if get_setting(STORAGE_TEMPLATE_CHOSEN_KEY) != "1":
            if not _retired_default_logged:
                _retired_default_logged = True
                log.info(
                    "storage template: the retired default %r is being read as unset, so new writes use %r; "
                    "nothing on disk moves, and re-arranging an existing tree is the approval-gated job of Mf-v9eg",
                    RETIRED_DEFAULT_STORAGE_TEMPLATE,
                    DEFAULT_STORAGE_TEMPLATE,
                )
            return DEFAULT_STORAGE_TEMPLATE
    return stored


def set_storage_template(value: str, *, session: Optional[Session] = None) -> None:
    """Store a template, plus the marker that says an operator chose it.

    Storing a template is an explicit choice, so a retired spelling picked on
    purpose must keep working; the marker is what tells that apart from a value
    `POST /settings/storage` wrote back when it was still the default. Both rows
    are written together: on the caller's session when one is given (the request
    commits once, with its audit row), otherwise in one session committed here.
    """
    if session is not None:
        _apply_setting(session, STORAGE_TEMPLATE_KEY, value)
        _apply_setting(session, STORAGE_TEMPLATE_CHOSEN_KEY, "1")
        return
    with Session(engine) as own:
        _apply_setting(own, STORAGE_TEMPLATE_KEY, value)
        _apply_setting(own, STORAGE_TEMPLATE_CHOSEN_KEY, "1")
        own.commit()


def get_mfa_require_admin(default: bool = False) -> bool:
    """Whether admins must prove a second factor; owned here so the key has one home."""
    return get_bool_setting(MFA_REQUIRE_ADMIN_KEY, default)


def set_mfa_require_admin(value: bool, *, session: Optional[Session] = None) -> None:
    set_bool_setting(MFA_REQUIRE_ADMIN_KEY, value, session=session)


# --- the Curator's four placement tunables (Mf-im8f) -------------------------
#
# Stored, not hardcoded: the numbers were measured on one operator's mount, so they
# are DEFAULTS this build ships and every library may move them. One key each, so a
# settings row is a row and not a JSON blob an operator cannot see in a diff.
CURATOR_MIN_SIBLINGS_KEY = "curator.placement_min_siblings"
CURATOR_CREATOR_CORROBORATION_KEY = "curator.placement_creator_corroboration"
CURATOR_DOMINANCE_THRESHOLD_KEY = "curator.proposal_dominance_threshold"
CURATOR_MAKER_PDF_PAGES_KEY = "curator.placement_maker_pdf_pages"


@dataclass(frozen=True)
class TunableSpec:
    """One tunable: its key, its shipped default, its bounds and WHY it exists.

    `evidence` is printed BESIDE the control, because a bare number in a settings
    form is a law the operator has to guess at. Each sentence says what the engine
    does with the number and what the default was measured on, so raising it is a
    decision rather than a fiddle.
    """

    key: str
    field: str
    default: object
    minimum: object
    maximum: object
    integral: bool
    label: str
    evidence: str

    def valid(self, value: object) -> bool:
        """Whether `value` is a legal setting for this tunable."""
        if isinstance(value, bool):
            return False
        if self.integral:
            if not isinstance(value, int):
                return False
        else:
            if not isinstance(value, (int, float)):
                return False
        return self.minimum <= value <= self.maximum


CURATOR_TUNABLES: tuple[TunableSpec, ...] = (
    TunableSpec(
        key=CURATOR_MIN_SIBLINGS_KEY,
        field="placement_min_siblings",
        default=int(config.CURATOR_PLACEMENT_MIN_SIBLINGS),
        minimum=1,
        maximum=100,
        integral=True,
        label="Sibling floor",
        evidence=(
            "How many distinct drops must share a name before the Curator suggests it as "
            "a maker. The default 3 was measured: a name shared by three drops is "
            "evidence, a name shared by two is a coincidence. Lower it on a small library "
            "and part names start looking like makers."
        ),
    ),
    TunableSpec(
        key=CURATOR_CREATOR_CORROBORATION_KEY,
        field="placement_creator_corroboration",
        default=int(config.CURATOR_PLACEMENT_CREATOR_CORROBORATION),
        minimum=1,
        maximum=100,
        integral=True,
        label="Creator corroboration",
        evidence=(
            "How many rows must share a creator before the creator counts as a maker "
            "rather than a credit line on one project. The default 3 is the body-of-work "
            "floor; at 1 every credit becomes a folder."
        ),
    ),
    TunableSpec(
        key=CURATOR_DOMINANCE_THRESHOLD_KEY,
        field="proposal_dominance_threshold",
        default=float(config.CURATOR_PROPOSAL_DOMINANCE_THRESHOLD),
        minimum=0.01,
        maximum=0.99,
        integral=False,
        label="Dominance threshold",
        evidence=(
            "The share of a folder's models one child must hold before 'one project' wins "
            "the ranking. The default 0.75 is the measured packaging pattern; raise it and "
            "a collection whose largest child holds most of the models reads as one "
            "product."
        ),
    ),
    TunableSpec(
        key=CURATOR_MAKER_PDF_PAGES_KEY,
        field="placement_maker_pdf_pages",
        default=int(config.CURATOR_PLACEMENT_MAKER_PDF_PAGES),
        minimum=1,
        maximum=500,
        integral=True,
        label="Maker document pages",
        evidence=(
            "How many pages of a PDF the Curator reads while looking for a maker line. "
            "The default 48 covers the instruction sheets whose maker sits on the last "
            "page. Raising it RE-READS archives (budgeted and resumable), because this is "
            "a reading cap, not a decision rule."
        ),
    ),
)

_CURATOR_BY_FIELD = {spec.field: spec for spec in CURATOR_TUNABLES}


def get_curator_tunables() -> dict:
    """The four effective values, each read from its own row with its default fallback.

    A stored value that no longer parses (an operator edited the database) falls back
    to the default rather than raising inside a pass: a bad row must not stop the
    Curator, and the fallback is the number this build ships.
    """
    values: dict = {}
    for spec in CURATOR_TUNABLES:
        raw = get_setting(spec.key)
        value: object = spec.default
        if raw is not None:
            try:
                value = int(raw) if spec.integral else float(raw)
            except (TypeError, ValueError):
                value = spec.default
        if not spec.valid(value):
            value = spec.default
        values[spec.field] = value
    return values


def curator_tunables_out() -> dict:
    """The GET body: each value, its default and the sentence beside it."""
    values = get_curator_tunables()
    return {
        **values,
        "defaults": {spec.field: spec.default for spec in CURATOR_TUNABLES},
        "evidence": {spec.field: spec.evidence for spec in CURATOR_TUNABLES},
    }


def set_curator_tunables(values: dict, *, session: Optional[Session] = None) -> dict:
    """Validate and store every tunable; the caller commits.

    Raises `ValueError` with the field name when a value is out of bounds, so the
    route can turn it into a 422 naming the control the operator touched. Validation
    lives HERE as well as in the route because a service is the last place a bad
    number can be stopped before it decides where a library's files go.
    """
    validated: dict = {}
    for spec in CURATOR_TUNABLES:
        if spec.field not in values:
            raise ValueError(f"{spec.field} is required")
        value = values[spec.field]
        if not spec.valid(value):
            raise ValueError(
                f"{spec.field} must be {'an integer' if spec.integral else 'a number'} "
                f"between {spec.minimum} and {spec.maximum}"
            )
        validated[spec.field] = value
    for spec in CURATOR_TUNABLES:
        set_setting(spec.key, str(validated[spec.field]), session=session)
    return validated
