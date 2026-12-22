"""The password rules for an administrator, in one place.

First-run setup, the startup check on `AUTH_PASSWORD`, and creating or resetting an
administrator in the app all ask here, so they cannot disagree. Ordinary accounts keep
the shorter length check in `accounts`.
"""
import unicodedata
from dataclasses import dataclass

# 12, where an ordinary account needs 8 (`accounts.MIN_PASSWORD_LENGTH`).
MIN_PASSWORD_LENGTH = 12
MAX_PASSWORD_LENGTH = 1024

# Compared lowercase and alphanumeric-only, and by prefix rather than equality
# only: `Passw0rd!`, `p-a-s-s-w-o-r-d` and `password123!` are the same mistake,
# and an equality test misses the last two. Short enough to read, long enough to
# catch the passwords an operator types when they are impatient with a fresh box.
BLOCKLIST = (
    "password",
    "passw0rd",
    "123456",
    "12345678",
    "qwerty",
    "letmein",
    "changeme",
    "admin",
    "administrator",
    "welcome",
    "iloveyou",
    "abc123",
    "monkey",
    "dragon",
    "curiarium",
    "makersvault",
    "vault",
    "firstrun",
    "printer",
    "3dprint",
    "secret",
)


@dataclass(frozen=True)
class Rule:
    """One password rule, with the message both the 422 and the form display."""

    rule: str
    message: str


# One canonical copy of each message, in evaluation order: `GET` hands the form
# this exact list and a 422 reports the same objects, so the client's advice and
# the server's demand cannot drift apart.
PASSWORD_RULES: tuple[Rule, ...] = (
    Rule("min_length", f"password must be at least {MIN_PASSWORD_LENGTH} characters"),
    Rule("max_length", f"password must be at most {MAX_PASSWORD_LENGTH} characters"),
    Rule("contains_username", "password must not contain the username"),
    Rule("blocklisted", "password must not be a common or predictable password"),
    Rule("confirm_mismatch", "the two passwords do not match"),
)


def _blocklisted(password: str) -> bool:
    """True when the password is, or begins with, a known-weak term.

    NFKC-folded before the alphanumeric strip, so a fullwidth or compatibility
    spelling (`ｐａｓｓｗｏｒｄ`) is the same mistake as the ASCII one. Without that
    fold the blocklist is a check an impatient operator walks around with a
    keyboard layout, which is exactly the operator it exists for.
    """
    folded = unicodedata.normalize("NFKC", password or "")
    compact = "".join(character for character in folded.lower() if character.isalnum())
    if not compact:
        return False
    return any(compact.startswith(term) for term in BLOCKLIST)


def check_password(username: str, password: str, confirm_password: str) -> list[Rule]:
    """Every rule this password violates, all of them, in canonical order.

    Collecting rather than raising on the first failure is deliberate: an operator
    typing a long passphrase should be told everything wrong with it once, not once
    per attempt. The password itself is never returned, logged or stored here.
    """
    username_key = (username or "").strip().casefold()
    violated = {
        "min_length": len(password or "") < MIN_PASSWORD_LENGTH,
        "max_length": len(password or "") > MAX_PASSWORD_LENGTH,
        "contains_username": bool(username_key) and username_key in (password or "").casefold(),
        "blocklisted": _blocklisted(password),
        "confirm_mismatch": (confirm_password or "") != (password or ""),
    }
    return [rule for rule in PASSWORD_RULES if violated[rule.rule]]
