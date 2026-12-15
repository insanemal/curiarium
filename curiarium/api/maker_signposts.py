"""Generic English SIGNPOSTS: words that hint a name IS a company, or is NOT one.

This module is the engine's own LANGUAGE knowledge, not any library's contents, and
it therefore belongs in source for the same reason `MAKER_STOPWORDS` does. It is a
sibling of `extension_policy` rather than part of the engine only because a lexicon
this long would bury the walk; `proposal_engine` imports it and re-exports thin
wrappers, so the engine still owns every rule that reads it.

It imports NOTHING on purpose. The engine is imported by the CLI and by tests with no
application around them, and a lexicon that reached for `os` or `re` would drag the
whole stdlib surface into a module whose only job is two frozensets and three pure
functions over a token list.

Three rules this module exists to state, and each is a HINT, never a decision:

* a POSITIVE signpost (`… Studios`, `… Forge`) says a name is probably a company, so
  it raises the name's RANK and is shown to the operator as the reason;
* a NEGATIVE signpost (`… Rider`, `… Terrain`) says a name is probably a piece of a
  set, so it lowers the rank and says the same;
* a name made of signposts and nothing else (`Miniatures`, `Studio Miniatures`) is a
  CATEGORY, not a maker, so it is not proposed at all.

None of the three confirms anything. `maker_vocabulary` still refuses to name a folder
on a signpost, and a document that NAMES a maker still outranks any signpost.
"""

# English words about what a company is CALLED, matched on a WHOLE token - never a
# substring, so `Artisan` is not `art` and `Grimhollow` is not `hollow`. A few of them
# (`model`, `models`, `miniature`, `miniatures`, `minis`) can never appear inside a
# mined run at all, because `MAKER_STOPWORDS` refuses the whole run first; they are
# here for the ANNOTATION, which is computed over any name the operator has typed or
# confirmed, not only over a mined run.
MAKER_POSITIVE_SIGNPOSTS = frozenset({
    "art", "arts", "atelier", "brothers", "bros", "co", "collective", "company",
    "corp", "creation", "creations", "design", "designer", "designers", "designs",
    "emporium", "enterprises", "fabrication", "fabrications", "factory", "forge",
    "foundry", "game", "games", "guild", "inc", "industries", "lab", "labs", "llc",
    "ltd", "miniature", "miniatures", "minis", "model", "models", "press", "printing",
    "prints", "productions", "studio", "studios", "works", "workshop",
})

# The REAL job of this list, stated honestly: it does NOT filter `supported rider` or
# `crew 3` out of the queue. `MAKER_STOPWORDS` already does that, by refusing any run
# containing `supported`/`crew`/`base`/`pack`, and one-token runs are never mined at
# all. The two jobs it really does are (a) WINNER-STEERING inside a mixed run - a
# `Grimhollow Forge - Dragon Rider` drop otherwise also mines `dragon rider` and
# `forge dragon rider`, and these words send those to the bottom of the ranking - and
# (b) ANNOTATION, where the operator is told WHY a name looks like a part. Note the
# same overlap with `MAKER_STOPWORDS` as the positive list (`base`, `part`, `set`,
# `pack`, `vol`) carries: those rows exist for the annotation too, not to filter a
# run that is already filtered.
#
# Mf-994l added the ticket's part-word list here - `hand`, `hands`, `lid`, `top`,
# `bottom`, `inner`, `outer`, `left`, `right`, `front`, `back`, `side`, `spine`,
# `insert`, `tray`, `plate` (16 words; the ticket's other three, `arm`, `arms` and
# `base`, were already present). This list is the QUEUE-ONLY vocabulary, and that is
# deliberate: `placement()` passes no signposts at all and this module is in no stamp
# (`placement_tables()` does not read it), so widening it re-ranks and re-gates the
# SUGGESTION queue - moving `rank_stamp` and nothing else. `MAKER_STOPWORDS` is the
# wrong home for these words: it IS in `placement_tables()` and reaches placement
# through `_maker_token_ok` -> `_sibling_run`, so one word there would move
# `PLACEMENT_RULE_SET_STAMP`, every parent/rule/moves decision and `CURATOR_VERSION`
# - for a tidier list.
# `Mf-y6hs` widens the same list with the six CATEGORY words - `themes`, `themed`,
# `modifications`, `papercraft`, `appendix`, `misc` - which say what KIND of thing a
# folder holds rather than whose it is. They are here for the same two queue-only
# reasons: they steer a mixed run (`Vexmoor Guild Themes` ranks `Vexmoor Guild` on
# top) and they annotate the row. They are NOT the hard drop: the queue's own
# category gate (`proposal_engine.MAKER_CATEGORY_TOKENS`) is what removes a run that
# CARRIES one, because a part-word list only ever drops a run whose EVERY token is a
# negative one. `unknown`/`origin` are deliberately NOT here: the phrase is a queue
# rule (`MAKER_CATEGORY_PHRASES`), not a word list.
MAKER_NEGATIVE_SIGNPOSTS = frozenset({
    "appendix", "arm", "arms", "back", "base", "bases", "bits", "body", "bottom",
    "bundle", "bust", "busts", "column", "columns", "crew", "crews", "door", "doors",
    "expansion", "expansions", "feet", "floor", "floors", "front", "hand", "hands",
    "head", "inner", "insert", "left", "leg", "legs", "lid", "misc",
    "modifications", "mount", "mounted", "mounts", "outer", "pack", "papercraft",
    "part", "parts", "plate", "platform", "platforms", "rider", "riders", "right",
    "scenery", "set", "side", "spine", "sprue", "sprues", "stand", "stands", "tank",
    "tankcrew", "tanks", "terrain", "themed", "themes", "tile", "tiles", "top",
    "torso", "torsos", "tray", "vol", "volume", "wall", "walls", "weapon", "weapons",
    "wing", "wings",
})

# An operator-typed list feeds a ranking, so it must be CAPPED rather than stored: a
# 10 000-word paste is a mistake, not a vocabulary. The length cap is generous for a
# single word, and a phrase - which contains a space and is refused by
# `normalise_words` - is never what a signpost is.
WORD_MAX_LENGTH = 40
WORDS_MAX = 200


def fold_word(value: str) -> str:
    """Fold one word exactly as `proposal_engine.fold_name` folds a name.

    Lowercase, every character outside `[a-z0-9]` becomes one single space, runs
    collapsed and no leading/trailing space. It is a plain character loop because
    this module may not `import re`, and it agrees with `fold_name` BY CONSTRUCTION;
    a test pins the agreement. Mutation: let the two normalisers drift and a word is
    stored folded one way and matched the other - `Werkstatt` is stored, `werkstatt`
    never matches, and the operator's own addition silently does nothing.
    """
    folded: list[str] = []
    separated = True
    for char in (value or "").lower():
        if "a" <= char <= "z" or "0" <= char <= "9":
            folded.append(char)
            separated = False
        elif not separated:
            folded.append(" ")
            separated = True
    return "".join(folded).rstrip()


class Signposts:
    """The built-in English lexicon plus the words THIS library's operator added.

    Operator extras are kept SEPARATE as well as merged, because the UI must be able
    to say which words are built in and which this library's operator added. A word
    placed in BOTH lists is not policed here - the settings layer refuses to store
    one (`settings_service.set_curator_tunables`), so the engine never has to decide
    what a contradiction means.
    """

    __slots__ = ("positive", "negative", "operator_positive", "operator_negative")

    def __init__(
        self,
        extra_positive=(),
        extra_negative=(),
        *,
        positive=MAKER_POSITIVE_SIGNPOSTS,
        negative=MAKER_NEGATIVE_SIGNPOSTS,
    ):
        self.operator_positive = frozenset(
            word for word in (fold_word(str(entry)) for entry in extra_positive) if word
        )
        self.operator_negative = frozenset(
            word for word in (fold_word(str(entry)) for entry in extra_negative) if word
        )
        # Additions EXTEND the defaults, they never replace them: an operator adding
        # `Werkstatt` must not lose `studios`.
        self.positive = frozenset(positive) | self.operator_positive
        self.negative = frozenset(negative) | self.operator_negative

    def __repr__(self) -> str:
        return (
            f"Signposts(positive={sorted(self.positive)!r}, negative={sorted(self.negative)!r}, "
            f"operator_positive={sorted(self.operator_positive)!r}, "
            f"operator_negative={sorted(self.operator_negative)!r})"
        )

    def __eq__(self, other: object) -> bool:
        if not isinstance(other, Signposts):
            return NotImplemented
        return (
            self.positive == other.positive
            and self.negative == other.negative
            and self.operator_positive == other.operator_positive
            and self.operator_negative == other.operator_negative
        )


# The built-ins and nothing else: a fresh install, and the value every caller gets
# when it passes no lexicon at all.
DEFAULT_SIGNPOSTS = Signposts()

# A positive word is worth one point and TWO when it ENDS the run, because an English
# company suffix is the strongest signpost there is. A negative word costs two and
# THREE when it ends the run, because a part word at the tail says the whole name is a
# piece of a set, and that outweighs a weaker positive anywhere else. Only ONE end
# bonus can ever apply - only the last token ends a run - so a longer run cannot buy
# points by being longer. Mutation: add per-token points and the noise this table
# exists to remove comes straight back.
POSITIVE_WORD_POINTS = 1
POSITIVE_END_BONUS = 1
NEGATIVE_WORD_POINTS = -2
NEGATIVE_END_BONUS = -1


def points(tokens, signposts=DEFAULT_SIGNPOSTS) -> int:
    """The signpost score of one ALREADY-FOLDED token run; higher is more maker-like.

    `tokens` is already folded by the caller - this module has no normaliser beyond
    `fold_word` for operator input - so `["Grimhollow", "Forge"]` is a caller bug.

    The worked examples are assertions a test pins:

    * `points(["grimhollow", "forge"]) == 2` - a suffix signpost, the strongest;
    * `points(["forge", "street", "terrain"]) == -2` - one weak positive and a part
      word at the tail, and the tail outweighs it;
    * `points(["grimhollow", "terrain"]) == -3` - a part word at the tail alone;
    * `points(["kestrel", "works"]) == 2` - another company suffix.
    """
    last = len(tokens) - 1
    total = 0
    for index, token in enumerate(tokens):
        if token in signposts.positive:
            total += POSITIVE_WORD_POINTS
            if index == last:
                total += POSITIVE_END_BONUS
        if token in signposts.negative:
            total += NEGATIVE_WORD_POINTS
            if index == last:
                total += NEGATIVE_END_BONUS
    return total


def category(tokens, signposts=DEFAULT_SIGNPOSTS) -> bool:
    """True when a token run names a CATEGORY rather than a company.

    `Miniatures`, `Models` and `Studio Miniatures` name a category, never a company:
    every word in them is a signpost, so there is no name left to be a maker. `MOTH
    Studios` and `Grimhollow` are NOT categories - `moth` and `grimhollow` are not
    vocabulary words at all, so something in the name is still a name.
    """
    if not tokens:
        return False
    if not any(token in signposts.positive for token in tokens):
        return False
    return all(token in signposts.positive or token in signposts.negative for token in tokens)


def annotation(tokens, signposts=DEFAULT_SIGNPOSTS) -> dict:
    """The score broken into PARTS, never a sentence; the caller composes the prose.

    The web client writes the English (`signpostHint`), so the API cannot disagree
    with the screen about wording, and a caller that only wants the number reads
    `points`. `operator_words` is what lets the UI mark a word as the operator's own
    rather than as something this build shipped.
    """
    return {
        "points": points(tokens, signposts),
        "ends_with": tokens[-1] if tokens and tokens[-1] in signposts.positive else None,
        "starts_with": tokens[0] if tokens and tokens[0] in signposts.positive else None,
        "part_words": [token for token in tokens if token in signposts.negative],
        "operator_words": [
            token for token in tokens
            if token in signposts.operator_positive or token in signposts.operator_negative
        ],
        "category": category(tokens, signposts),
    }


def best_run(runs, signposts=DEFAULT_SIGNPOSTS) -> dict | None:
    """The ONE run a name contributes as maker evidence, or None when it has none.

    This is the COLLAPSE. One name yields up to six overlapping runs - `Grimhollow
    Forge - Dragon Rider` yields `grimhollow forge`, `forge dragon`, `dragon rider`,
    `grimhollow forge dragon`, `forge dragon rider` and `grimhollow forge dragon
    rider` - and proposing all six is the noise that made the queue unreadable.
    Picking the best one per ENTRY and counting entries afterwards is what turns
    eleven runs into five names, and the `(-points, category, ends_with, fewest
    tokens, name)` order is what stops run growth: with equal points the shorter run
    wins, so appending a word to a name can never buy a rank.
    """
    chosen: dict | None = None
    chosen_order: tuple | None = None
    for run in runs:
        tokens = run["key"].split()
        note = annotation(tokens, signposts)
        order = (
            -note["points"],
            1 if note["category"] else 0,
            0 if note["ends_with"] else 1,
            len(tokens),
            run["key"],
        )
        if chosen_order is None or order < chosen_order:
            chosen = {**run, **note}
            chosen_order = order
    return chosen


def normalise_words(words, *, strict: bool = True, label: str = "signpost") -> tuple[str, ...]:
    """Fold, strip, dedupe and cap one operator-typed word list.

    This is the ONLY guard on a list that feeds a ranking, so it is a service-level
    function as well as a schema one: a 10 000-word paste must be refused, not
    stored. `strict=False` is for reading back a list somebody edited straight into
    the database - a bad entry must not stop the Curator, so the tolerant read drops
    it rather than raising in a list request.
    """
    if isinstance(words, str):
        if strict:
            raise ValueError(f"{label} words must be a list of words, not a string")
        # A comma-joined string is exactly the encoding `strict` refuses; the tolerant
        # read salvages the parts rather than folding the punctuation into one phrase.
        words = words.split(",")
    try:
        entries = list(words)
    except TypeError:
        if strict:
            raise ValueError(f"{label} words must be words") from None
        return ()
    normalised: list[str] = []
    seen: set[str] = set()
    for entry in entries:
        if not isinstance(entry, str):
            if strict:
                raise ValueError(f"{label} words must be words")
            continue
        value = fold_word(entry)
        if not value:
            continue
        if " " in value:
            if strict:
                raise ValueError(f"'{value}' is a phrase, not a word")
            continue
        if len(value) > WORD_MAX_LENGTH:
            if strict:
                raise ValueError(f"'{value}' is longer than {WORD_MAX_LENGTH} characters")
            continue
        if value in seen:
            continue
        seen.add(value)
        normalised.append(value)
    if len(normalised) > WORDS_MAX:
        if strict:
            raise ValueError(f"at most {WORDS_MAX} {label} words")
        normalised = normalised[:WORDS_MAX]
    return tuple(normalised)


__all__ = [
    "DEFAULT_SIGNPOSTS",
    "MAKER_NEGATIVE_SIGNPOSTS",
    "MAKER_POSITIVE_SIGNPOSTS",
    "NEGATIVE_END_BONUS",
    "NEGATIVE_WORD_POINTS",
    "POSITIVE_END_BONUS",
    "POSITIVE_WORD_POINTS",
    "Signposts",
    "WORDS_MAX",
    "WORD_MAX_LENGTH",
    "annotation",
    "best_run",
    "category",
    "fold_word",
    "normalise_words",
    "points",
]
