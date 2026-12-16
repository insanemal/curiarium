"""The ONE home of the shipped import-area folder name and its normalisation.

This module is PURE DATA: it imports nothing, so every engine, service, CLI and
test can share one definition of the default folder name, the length limit, the
folded comparison key and the validation rules without a cycle or a second
literal.

It is the shipped DEFAULT, not a rule table: the value an operator configures is
a per-library setting (`settings_service.CURATOR_IMPORT_AREA_KEY`), and nothing
here enters `placement_tables()` or `rule_set_tables()`.
"""

#: The folder name a fresh install ships with. An operator may change or clear it
#: in settings; `""` disables the concept entirely (no folder is special).
DEFAULT_IMPORT_AREA = "import"

#: The maximum UTF-8 byte length of one import-area folder name.
MAX_LENGTH = 255


def area_key(value: str) -> str:
    """The ONE normalisation for matching and validation: strip and casefold.

    Deliberately NOT `_vendor_key`'s punctuation folding: a folder is matched by
    its own name, so `Inbox Pile` is not `Inbox/Pile` and `unsorted!` is not the
    reserved `unsorted`.
    """
    return (value or "").strip().casefold()


def validate_import_area(value: str, reserved) -> str:
    """Validate one import-area folder name, raising ValueError naming what was refused.

    `""` is VALID and means the concept is disabled. Otherwise the value must be
    ONE folder NAME at the library root: no nesting, no control characters, no
    leading/trailing whitespace, no leading dot, and not a reserved app area
    (`reserved`, compared by `area_key`).
    """
    if not isinstance(value, str):
        raise ValueError(
            f"the import area must be a string, not {type(value).__name__}"
        )
    if len(value.encode("utf-8")) > MAX_LENGTH:
        raise ValueError(
            f"the import area '{value}' is longer than {MAX_LENGTH} bytes of UTF-8"
        )
    if any(ord(character) < 32 or ord(character) == 127 for character in value):
        raise ValueError(
            f"the import area '{value}' contains a control character, which is not allowed"
        )
    if value == "":
        return value
    if value != value.strip():
        raise ValueError(
            f"the import area '{value}' has leading or trailing whitespace"
        )
    if "/" in value or "\\" in value:
        raise ValueError(
            f"the import area '{value}' is not a single folder name: the import area must "
            "be one folder name at the library root, so nesting is refused"
        )
    if value in (".", "..") or value.startswith("."):
        raise ValueError(
            f"the import area '{value}' must be a folder name and may not be '.' or '..' "
            "or start with '.'"
        )
    reserved_keys = {area_key(name) for name in reserved}
    if area_key(value) in reserved_keys:
        raise ValueError(
            f"the import area '{value}' is reserved for the app and cannot be the import area"
        )
    return value


def split_containers(area: str) -> tuple[str, ...]:
    """The split-container names for one configured area: `(area,)` or `()` when off."""
    stripped = (area or "").strip()
    return (stripped,) if stripped else ()
