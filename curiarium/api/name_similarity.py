"""String arithmetic for name-pair suggestions: Jaro-Winkler, token overlap, blocking.

This module is pure arithmetic over strings that `proposal_engine.vocab_key` has
ALREADY folded. It never folds a name itself, so there is exactly one normaliser on
the suggestion surface and this file cannot drift from it. The flip side is stated
here so nobody "fixes" it: a caller that hands over a raw folder name is a caller bug,
and the arithmetic will still answer - it just answers about the wrong strings.

It imports NOTHING on purpose, exactly like `maker_signposts`. The engine is imported
by the CLI and by tests with no application around them, and a similarity helper that
reached for `re` or `typing` would drag the stdlib into a module whose whole job is a
handful of loops over characters. A test walks this module's AST and fails the build on
any import node at all.

Three things worth knowing before reading a number out of here:

* the token overlap is `|A n B| / max(|A|, |B|)` over token SETS - DELIBERATELY not
  Jaccard. Jaccard scores `moth studios` / `moth studio` at 1/3, which is below any
  sane floor, and would suppress a pair a person must be shown. The max form scores the
  same pair 0.5, which is `OVERLAP_FLOOR` exactly, so the pair survives to the person
  who can decide it;
* blocking is a BLIND SPOT, stated rather than fixed: pairs are only ever compared
  inside a bucket keyed on the first `BUCKET_CHARS` characters of the SPACELESS key, so
  two names that differ inside their first four characters (`Vellmoor` / `Wellmoor`) are
  never proposed at all. That is a deliberate ceiling on the number of comparisons, not
  a claim that every pair has been looked at;
* this is a HINT generator. Nothing here decides anything: a person accepts a proposal
  and the engine never applies one. Every rule that reads these numbers - the threshold
  test, the prefix branch, the part-word veto - lives in `proposal_engine`, because the
  lexicon it consults lives there.

Mutation to refuse: move the "is this pair worth showing" decision into this module and
the veto stops being auditable beside the signpost lexicon that gives it its words.
"""

THRESHOLD = 0.93
"""The Jaro-Winkler floor for two names that are spelled almost the same.

0.93 sits between the nearest pair that must be proposed (`moth studios` / `moth studio`
at 0.9833) and the nearest pair that must not (`kestrel works` / `kestrel forge` at
0.9077). No single number here is the whole rule - the structural prefix branch below
catches pairs whose score is lower, and the part-word veto removes pairs that clear the
score but are one name plus a piece of scenery.
"""

OVERLAP_FLOOR = 0.5
"""The token-overlap floor, `|A n B| / max(|A|, |B|)`.

0.5 is the floor a person still understands: two two-token names sharing one token
(`moth studios` / `moth studio`) are worth showing, and one shared token out of three is
not.
"""

BUCKET_CHARS = 4
"""How many SPACELESS characters two keys must share before they are ever compared."""

BUCKET_CAP = 200
"""A bucket holding more than this many keys is skipped rather than compared.

A wide bucket is a common prefix, not a likely pair: comparing its members is quadratic
in the whole library's worth of names that start the same way, which is exactly the cost
blocking exists to avoid.
"""

PAIR_CAP = 5000
"""The hard ceiling on the number of pairs one walk emits, in bucket order."""

__all__ = [
    "BUCKET_CAP",
    "BUCKET_CHARS",
    "OVERLAP_FLOOR",
    "PAIR_CAP",
    "THRESHOLD",
    "blocked_pairs",
    "extra_tokens",
    "is_prefix_pair",
    "jaro",
    "jaro_winkler",
    "spaceless",
    "token_overlap",
]


def spaceless(key: str) -> str:
    """The folded key with its spaces removed, which is what the bucket key is cut from.

    Spaces are exactly what the fold leaves behind for punctuation, so two names that a
    person reads the same way can still differ in where the gaps fall. Bucketing on the
    spaceless form is what puts `grim hollow forge` and `grimhollow forge` in one bucket.
    """
    return key.replace(" ", "")


def jaro(left: str, right: str) -> float:
    """Textbook Jaro similarity over two strings; `1.0` when they are equal.

    A character matches when it is the same character inside a window of
    `max(len) // 2 - 1` positions (floored at 0, so adjacent transpositions of short
    names still match). Greedy left-to-right matching is the textbook rule and is what
    keeps the number reproducible: an equally-valid matching that preferred a different
    partner would score a transposition differently and the pinned pairs below would
    stop being pins.

    Transpositions are counted by walking the MATCHED FLAGS in order and halving the
    count of positions whose characters disagree, which is the definition and not an
    optimisation. `0.0` when either side is empty or nothing matches at all: two names
    with no character in common are not "0.3 similar", they are unrelated.
    """
    if left == right:
        return 1.0
    if not left or not right:
        return 0.0
    left_len, right_len = len(left), len(right)
    window = max(left_len, right_len) // 2 - 1
    if window < 0:
        window = 0
    left_matched = [False] * left_len
    right_matched = [False] * right_len
    matches = 0
    for left_index, char in enumerate(left):
        start = max(0, left_index - window)
        end = min(left_index + window + 1, right_len)
        for right_index in range(start, end):
            if right_matched[right_index] or right[right_index] != char:
                continue
            left_matched[left_index] = True
            right_matched[right_index] = True
            matches += 1
            break
    if not matches:
        return 0.0
    transpositions = 0
    right_index = 0
    for left_index in range(left_len):
        if not left_matched[left_index]:
            continue
        while not right_matched[right_index]:
            right_index += 1
        if left[left_index] != right[right_index]:
            transpositions += 1
        right_index += 1
    transpositions //= 2
    return (matches / left_len + matches / right_len + (matches - transpositions) / matches) / 3


def jaro_winkler(left: str, right: str) -> float:
    """Jaro, boosted by the common PREFIX: `jaro + prefix * 0.1 * (1 - jaro)`.

    The prefix is capped at four characters because that is Winkler's own cap and
    because an uncapped prefix would let a shared company word (`kestrel`) drag a
    genuinely different second word up over any floor.
    """
    score = jaro(left, right)
    prefix = 0
    for left_char, right_char in zip(left, right, strict=False):
        if left_char != right_char or prefix == 4:
            break
        prefix += 1
    return score + prefix * 0.1 * (1 - score)


def token_overlap(left: str, right: str) -> float:
    """Shared TOKENS over the larger token count - the max form, never Jaccard.

    The max form is what lets `moth studios` / `moth studio` reach 0.5 and be shown to a
    person; Jaccard's `|A n B| / |A u B|` scores the same pair 1/3 and suppresses it.
    Sets, not lists: a repeated token is a spelling accident, not more evidence.
    """
    left_tokens = set(left.split())
    right_tokens = set(right.split())
    if not left_tokens or not right_tokens:
        return 0.0
    return len(left_tokens & right_tokens) / max(len(left_tokens), len(right_tokens))


def is_prefix_pair(left: str, right: str) -> bool:
    """True when one folded key is a PROPER prefix of the other, two ways.

    Whole tokens (`kestrel works` / `kestrel works lantern`) and spaceless
    (`grimhollow` / `grimhollow forge`) both count, because both are how one name grows
    a qualifier in a folder tree - a word glued on, or a word added after a space.

    This branch is load-bearing rather than a shortcut: `grimhollow` and
    `grim hollow forge` score 0.9176, below `THRESHOLD`, so similarity alone would never
    propose the pair that a person most obviously needs to see. Equal keys are not a
    prefix pair - that is the same name, and the collapse has already handled it.
    """
    if not left or not right or left == right:
        return False
    left_tokens = left.split()
    right_tokens = right.split()
    if left_tokens[: len(right_tokens)] == right_tokens:
        return True
    if right_tokens[: len(left_tokens)] == left_tokens:
        return True
    left_flat = spaceless(left)
    right_flat = spaceless(right)
    return left_flat.startswith(right_flat) or right_flat.startswith(left_flat)


def extra_tokens(left: str, right: str) -> list[str]:
    """The tokens the LONGER key has and the shorter does not, in the longer's order.

    "Longer" is the key with more tokens, and a token-count tie goes to the key with
    more characters, so a pair whose whole difference is a suffix inside one token
    (`moth studio` / `moth studios`) still names that suffix. `[]` when the two are not
    a prefix pair at all: the caller only asks this question to find the word one name
    added to the other, and there is no such word here.

    Mutation: return every token that differs rather than only the added ones, and the
    caller's part-word veto starts dropping pairs over a respelling it never saw.
    """
    if not is_prefix_pair(left, right):
        return []
    left_tokens = left.split()
    right_tokens = right.split()
    if len(left_tokens) > len(right_tokens):
        return [token for token in left_tokens if token not in right_tokens]
    if len(right_tokens) > len(left_tokens):
        return [token for token in right_tokens if token not in left_tokens]
    longer, shorter = (left, right) if len(left) >= len(right) else (right, left)
    shorter_tokens = set(shorter.split())
    return [token for token in longer.split() if token not in shorter_tokens]


def blocked_pairs(
    keys,
    *,
    bucket_chars: int = BUCKET_CHARS,
    bucket_cap: int = BUCKET_CAP,
    pair_cap: int = PAIR_CAP,
) -> list[tuple[str, str]]:
    """Every pair of keys the walk is allowed to compare, blocked, capped and sorted.

    Buckets are keyed on the first `bucket_chars` characters of the SPACELESS key, so a
    pair differing inside that window is never compared - the blind spot the module
    docstring states rather than fixes. A bucket holding more than `bucket_cap` members
    is skipped whole: a shared prefix that common is a naming habit, not a duplicate.

    The answer is deterministic and sorted. Buckets are visited in sorted order and
    members within a bucket are sorted, and since every key in one bucket shares that
    bucket's leading characters, the emitted `(a, b)` pairs are already ordered by
    `(a, b)`. `pair_cap` stops the walk rather than truncating afterwards, because the
    whole point of the cap is to bound the work. A key never pairs with itself, and a
    repeated key contributes one copy of each pair.
    """
    buckets: dict[str, list[str]] = {}
    for key in keys:
        buckets.setdefault(spaceless(key)[:bucket_chars], []).append(key)
    pairs: list[tuple[str, str]] = []
    for bucket in sorted(buckets):
        members = sorted(set(buckets[bucket]))
        if len(members) > bucket_cap:
            continue
        for first in range(len(members)):
            for second in range(first + 1, len(members)):
                if len(pairs) >= pair_cap:
                    return pairs
                pairs.append((members[first], members[second]))
    return pairs
