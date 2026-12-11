"""The catalogue SYSTEM vocabulary: one canonicaliser both the API and the engine import.

A project row carries three facts that are easy to confuse and must never be
merged, because they answer three different questions with three different
lifetimes:

* the MAKER (`Project.creator`) - WHO the files are from, and the folder they
  live under on disk: one folder per maker, named the way its operator spells it.
  One value, chosen by the operator, and it is what the library is organised by.
* the SYSTEM (this module, `project.systems_json`) - WHAT the contents are
  COMPATIBLE with, as catalogue metadata. It is MULTI-VALUED because one system
  can carry two makers: two publishers can ship pieces that plug into the same
  line, so "who made it" and "what it plugs into" cannot be one field.
* the TAG (`tags_json`) - the operator's own free-form shorthand, a personal
  index with no vocabulary behind it.

A maker is a folder; a system is a compatibility claim; a tag is a note to self.

Two paths, deliberately asymmetric. The READ path (`systems_from_json`) returns
exactly the spelling stored in the column: a row written before this module, or
by an older client, still reads what it said, so a serialiser can never change
the data it was asked to describe. The WRITE path (`systems_to_json`) is the
only place that canonicalises, so the stored value is the vocabulary's spelling
and two spellings of one system cannot accumulate as two entries.

Folding is over aliases the OPERATOR declared only. A typo, an unknown or a
homebrew name is tidied (trimmed and whitespace-collapsed) and otherwise left
exactly as typed: it is never title-cased into a name it might not be, never
merged with a neighbour, and never dropped. An unknown must never be mangled
into a known name - the operator's own word is a fact, and canonicalisation's
job is to fold a second spelling onto the operator's choice, not to guess.

The alias table is an ARGUMENT and its default is empty, because which systems a
library has is that library's data (`Mf-im8f`). This module used to ship a
three-name table measured on one operator's mount; for every other install those
names were meaningless and invisible. The engine and the write path now take the
vocabulary the operator confirmed, and a fresh install folds nothing.

This module imports nothing but the stdlib `json` (used by the two JSON
helpers). That is load-bearing: the read-only Curator engine imports it, and an
app import here (`db`, `schemas`, anything touching fastapi or sqlalchemy)
would drag the session/HTTP world into the host's tight walk. Its only import is
pinned mechanically by `tests/test_system_names.py`.
"""

import json
from typing import Mapping, Optional


def tidy(value: object) -> str:
    """Trim and collapse internal whitespace; a non-string is never a value.

    A non-string (None, a list, a number) yields `""` rather than its `repr`: a
    column or a client that hands a list where a string belongs is an empty
    value, not the literal text `"['x']"` that would then be stored as a system.
    """
    if not isinstance(value, str):
        return ""
    return " ".join(value.split())


def _fold(value: object) -> str:
    """The one comparison form: `tidy(value).lower()`.

    Every alias lookup and every dedupe goes through this, so two spellings can
    never disagree about what they are: trim, collapse the interior, then
    casefold with `lower()`.
    """
    return tidy(value).lower()


def canonicalise_systems(values: object, *, aliases: Optional[Mapping[str, str]] = None) -> list[str]:
    """Fold the declared aliases, keep the rest as typed, dedupe in order.

    `values` is any iterable of strings; a bare string is ONE value (iterating
    its characters would be the classic mistake), and `None` is no values. Each
    entry is tidied, blanks are skipped, and an entry whose fold is a key of
    `aliases` (folded spelling -> display spelling, the operator's vocabulary) is
    emitted as that display; anything else is emitted exactly as tidied. An
    `aliases` of `None` folds nothing at all, which is the honest behaviour for a
    fresh install: there is no vocabulary yet, so there is nothing to fold. Duplicates are removed case-insensitively on the emitted value's
    fold, keeping the FIRST occurrence, and the entry order is preserved.
    """
    alias_map = aliases or {}
    if values is None:
        return []
    entries: object
    if isinstance(values, str):
        entries = (values,)
    else:
        try:
            entries = list(values)  # type: ignore[call-overload]
        except TypeError:
            return []
    result: list[str] = []
    seen: set[str] = set()
    for entry in entries:
        text = tidy(entry)
        if not text:
            continue
        emitted = alias_map.get(_fold(text), text)
        fold = _fold(emitted)
        if fold in seen:
            continue
        seen.add(fold)
        result.append(emitted)
    return result


def systems_to_json(values: object, *, aliases: Optional[Mapping[str, str]] = None) -> str:
    """The WRITE path: one JSON array of the canonical set.

    The only place canonicalisation happens, so the column always holds the
    vocabulary's spelling and a second write of the same system cannot leave
    two entries that a reader would have to reconcile.
    """
    return json.dumps(canonicalise_systems(values, aliases=aliases))


def systems_from_json(raw: object) -> list[str]:
    """The READ path: the stored spelling, verbatim, and never a rewrite.

    A column that is empty, malformed or not a JSON list reads as `[]` rather
    than raising: a reader of a project must not be taken down by a row
    something else wrote. String entries are returned exactly as stored (no
    tidy, no folding), so this function can never disagree with what the write
    path put there.
    """
    try:
        parsed = json.loads(raw)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return []
    if not isinstance(parsed, list):
        return []
    return [entry for entry in parsed if isinstance(entry, str)]
