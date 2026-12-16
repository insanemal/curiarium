"""Placement copy says "moved", never "filed": the owner's verb, pinned (Mf-5uvj).

A row is MOVED under a folder; "filing" was the API's own word for the same act and
it read as paperwork, not as a move. The NOUN stays - "files", "a file", "the file
on disk" are the owner's words for what a path holds - so this module bans four
literal PHRASES rather than the word, and it checks them in this order:

1. the PRIMARY assertion calls `operations_service`'s own sentence builders with
   representative inputs and checks what they return. A refusal branch added later
   is caught by the branch itself, not by a grep that has to be remembered;
2. the SECONDARY assertion greps `operations_service.py` for the same four
   literals, which is the backstop for the prose the builders never reach:
   docstrings, comments, and a sentence assembled somewhere else.

Neither file is host-only: both live inside `curiarium/api`, which is the API
build context, so no test here skips itself in the container.
"""

from pathlib import Path

import operations_service
import placement_service

# Spelled once, because the guard and the report have to agree on what is banned.
# `filed under` is the pair phrase - and the reason a project's parent folder is
# named with "under", never "into": `moved under Thingiverse/`, not `moved into`.
BANNED_PLACEMENT = (
    "filed under",
    "filed separately",
    "nothing can be filed",
    "nothing to file",
)

# The SHAPE the verb takes in source: an f-string whose first words are the verb, or a
# bare string starting "file the". A noun never opens a string that way ("a file the
# scan flagged" has words before it), and this is the form the one surviving sentence
# took - `f"file {basename} under {source_dir}"`, which none of the four phrases above
# matches.
BANNED_VERB_PREFIXES = ('f"file ', "f'file ", '"file the ', "'file the ")

SERVICE_PATH = Path(operations_service.__file__)

# `_bundle_filing` reads no session on any of its refusal branches: the session is
# taken for the ONE branch that builds a pair, so `None` is honest here and keeps
# the guard free of a database.
NO_SESSION = None

# The key every refusal sentence below is built for. An absolute path would be
# wrong here: the planner passes the library-relative key it was asked about.
KEY = "import/Kit"


def banned_in(sentence: str) -> list[str]:
    """The banned literals this sentence carries, in the order they are spelled."""
    return [literal for literal in BANNED_PLACEMENT if literal in sentence]


def refusal_reason(existing=None, answer=None) -> str:
    """`_bundle_filing`'s refusal sentence for one branch's inputs."""
    return operations_service._bundle_filing(NO_SESSION, KEY, existing, answer)["reason"]


def decision(**overrides) -> placement_service.CachedDecision:
    """A `CachedDecision` for `KEY`, with the branch's own fields overridden."""
    fields = {"path": KEY, "decision": {"kind": "folder"}}
    fields.update(overrides)
    return placement_service.CachedDecision(**fields)


def test_the_relocate_sentence_carries_no_placement_verb() -> None:
    """The four zero/refused/not-candidate/moves shapes a relocate review can take.

    Every one of them is a sentence the operator reads verbatim, and the three
    zero-move shapes are the ones that used to say "nothing to file".
    """
    sentences = {
        "no moves, one stay": operations_service._relocate_sentence(
            moves=0, stays=1, refused=0
        ),
        "no moves, one refused": operations_service._relocate_sentence(
            moves=0, stays=0, refused=1
        ),
        "no moves, only not-candidates": operations_service._relocate_sentence(
            moves=0, stays=0, refused=0, not_candidates=1
        ),
        "two moves, one stay": operations_service._relocate_sentence(
            moves=2, stays=1, refused=0
        ),
        "two moves all out of the import area": operations_service._relocate_sentence(
            moves=2, stays=0, refused=0, out_of_import=2
        ),
        "mixed moves with one out of the import area": operations_service._relocate_sentence(
            moves=3, stays=1, refused=1, out_of_import=1
        ),
        "the confirm-maker note": (
            "confirm 'Artisan Guild' and re-run to file it under the maker"
        ),
    }

    for label, sentence in sentences.items():
        assert sentence, f"{label}: a review with no sentence is the false empty state"
        assert banned_in(sentence) == [], f"{label}: {sentence!r} carries a banned phrase"


def test_every_bundle_refusal_carries_no_placement_verb() -> None:
    """One case per branch of `_bundle_filing`, each the reason the review serves.

    The dictionary is the branch list itself: a new refusal reason is added here
    once, and this test then holds it to the same vocabulary as every other.
    """
    refusals = {
        "the project already exists": refusal_reason(existing=object()),
        "never measured": refusal_reason(
            answer=decision(state=placement_service.STATE_NEVER_MEASURED)
        ),
        "not a candidate": refusal_reason(
            answer=decision(state=placement_service.STATE_NOT_CANDIDATE)
        ),
        "an unreadable payload": refusal_reason(
            answer=decision(error="ValueError: unreadable")
        ),
        "an archive, not a folder": refusal_reason(
            answer=decision(decision={"archive_only": True})
        ),
        "the Curator could not decide": refusal_reason(
            answer=decision(decision={"kind": "undecided", "evidence": "no rule"})
        ),
        "an unconfirmed maker": refusal_reason(
            answer=decision(
                decision={"kind": "folder", "proposed": "Artisan Guild/Kit"},
                maker="Artisan Guild",
                promoted=False,
            )
        ),
        "already in place": refusal_reason(
            answer=decision(decision={"rule": "the maker's own folder"}, in_place=True)
        ),
    }

    for label, reason in refusals.items():
        assert reason, f"{label}: a plan with no move and no reason is the false state"
        assert banned_in(reason) == [], f"{label}: {reason!r} carries a banned phrase"


def test_the_service_module_spells_no_banned_placement_verb() -> None:
    """The backstop for the prose no builder returns: docstrings and comments."""
    source = SERVICE_PATH.read_text(encoding="utf-8")

    for literal in BANNED_PLACEMENT:
        assert literal not in source, f"{SERVICE_PATH.name} still says {literal!r}"

    for prefix in BANNED_VERB_PREFIXES:
        assert prefix not in source, (
            f"{SERVICE_PATH.name} still opens a string with the placement verb: {prefix!r}"
        )
