// The Curator's maker/system vocabulary: what the engine proposed, what an
// operator decided, and what a decision would cost. The review queue reads the
// listing, asks what one name would move, and posts a decision; nothing here
// guesses at the engine's answer.

import { authHeaders } from "../auth";
import { apiBase } from "./baseUrl";
import { UnauthorizedError, assertOk, readErrorMessage } from "./http";

export type VocabularyKind = "maker" | "system";
export type VocabularyStatus = "suggested" | "confirmed" | "rejected";
export type VocabularyEvidenceKind = "document" | "folder" | "handle" | "name" | "operator";

/** Which rule admitted a name into the queue: a document that names it, a folder
 *  holding enough drops (immediate child folders each holding a registered model,
 *  or registered managed archives sitting directly in the folder), project names
 *  sharing the run, or the entry being one project. `name` is the engine's "no
 *  project topology"
 *  answer: it is not a claim about a project at all, so the screen says nothing for
 *  it. `undefined` means the row was stored before the field existed, which is also
 *  "not known" and never "tree".
 *
 *  `container` (Mf-y6hs) replaced `ancestor` in the queue: a vendor folder is now
 *  admitted by how many drops it holds - immediate child folders holding a model or
 *  registered managed archives sitting directly in the folder - not by standing
 *  above the projects. `ancestor` is LEGACY - a row stored by an older build can still
 *  carry it, and the screen reads it as the historical fact it is rather than
 *  re-wording a stored row. */
export type VocabularyEvidenceSource =
  | "documented"
  | "container"
  | "ancestor"
  | "sibling"
  | "tree"
  | "name";

/** One reason the engine (or an operator) believes a name: the kind of witness
 *  and the place it was found, with the server's own detail line.
 *
 *  `source` and `projects` are additive (Mf-994l): the queue can say WHERE a name
 *  came from and how many counts stand behind it - project roots for `tree` and
 *  `sibling`, drops (child folders or direct registered managed archives) for
 *  `container` - which is the difference between "a container of 5 drops - folders
 *  or archives" and "a component in one". Both are
 *  optional because a row stored by an older build carries neither, and the screen
 *  says nothing rather than guessing. */
export type VocabularyEvidence = {
  kind: VocabularyEvidenceKind;
  where: string;
  detail: string;
  source?: VocabularyEvidenceSource;
  projects?: number;
};

/** What confirming one name would do to the library, and how old that number is.
 *
 * The number is the LAST MEASUREMENT, never a fresh one: `computed_at` is the
 * moment the server's impact run wrote it, and `stale` says whether the four
 * stamps it was measured under (the maker and system vocabularies, the rules, the
 * cached facts) still match this library. The server never computes one while the
 * operator waits, so a cold or stale queue serves the previous number with its
 * age instead of blocking on a whole-library pass.
 *
 * `hypothetical` is the server saying the numbers were computed for the question
 * rather than measured from a stored pass; a stored answer never sets it. */
export type VocabularyImpact = {
  kind: VocabularyKind;
  name: string;
  rows: number;
  moves: number;
  bytes: number;
  /** When this number was measured. `null` = never measured on this library. */
  computed_at: string | null;
  /** True when the stamps it was measured under no longer match the library. */
  stale: boolean;
  hypothetical?: boolean;
};

/** Why the server ranked a name where it did.
 *
 * The hint is a FIELD on the row, not a sixth `VocabularyEvidenceKind`: evidence
 * says why a name is believed, while a signpost says how much its shape helps
 * or hurts the proposal. The score belongs to the server; the web only composes
 * the sentence around it.
 */
export type VocabularySignpost = {
  /** +2 for a name ending in "works", -3 for one ending in "terrain". */
  points: number;
  /** The positive signpost word that ends the name, folded, or null. */
  ends_with: string | null;
  /** The positive signpost word that starts the name, or null. */
  starts_with: string | null;
  /** Negative signpost words present, folded, in name order. */
  part_words: string[];
  /** Words that came from THIS library's operator. */
  operator_words: string[];
  /** A name made only of signpost words names a category, not a company. */
  category: boolean;
};

export type VocabularyRow = {
  id: number;
  kind: VocabularyKind;
  name: string;
  canonical_name: string;
  aliases: string[];
  status: VocabularyStatus;
  evidence: VocabularyEvidence[];
  witness_rows: number;
  /** The STORED signpost score, and the value `order=rank` was sorted by. The
   *  live `signpost` annotation below is a different number on purpose: a lexicon
   *  edit re-ranks at the next run, so the screen shows the rank the page is
   *  actually in beside the words this build would score the name with. */
  rank_points: number;
  maker: string | null;
  decided_by: string | null;
  decided_at: string | null;
  impact: VocabularyImpact;
  signpost: VocabularySignpost;
};

/** One kind's rows per status. The wire model's three fields, named once. */
export type VocabularyCounts = {
  suggested: number;
  confirmed: number;
  rejected: number;
};

/** How many rows the CURRENT status and kind filter pages through, per kind.
 *
 * The pager's denominator, and NOT `counts`: `counts` is kind-blind and by
 * status, so a pager built on it would offer pages the filter had emptied. When
 * the request restricts `kind`, the other total is 0 - that array is not served. */
export type VocabularyTotals = {
  makers: number;
  systems: number;
};

/** The status counts of EACH kind, whole library and unfiltered by status, so a
 *  tab's badge and a dialog's one question are asked of one read. */
export type VocabularyKindCounts = {
  maker: VocabularyCounts;
  system: VocabularyCounts;
};

/** The queue's stored-impact sentence: how current the numbers are, and as of when.
 *
 * `total` is every row of the served kind(s) whatever its status, `computed` is
 * how many of those carry all four current stamps, and `pending = total - computed`
 * is what the next run has left to do. `as_of` is the MINIMUM measurement time
 * across that scope and is `null` while `computed < total`: a minimum over a mix of
 * measurements describes none of them, so the banner says "not current" rather
 * than quoting a date nobody measured. `stale_reasons` names why, in the server's
 * closed codes (`never-computed`, `vocabulary-changed`,
 * `system-vocabulary-changed`, `rules-changed`, `facts-changed`). */
export type VocabularyImpactStatus = {
  as_of: string | null;
  stale: boolean;
  stale_reasons: string[];
  computed: number;
  total: number;
  pending: number;
};

/** Which lexicon the stored ranks belong to, and how many rows carry it. Below
 *  the whole served scope, `order=rank` serves the documented witness fallback and
 *  the screen can say the next suggestion run will re-rank the queue. */
export type VocabularyRankStatus = {
  stamp: string;
  computed: number;
};

/** The three orders the route accepts, and the only ones it will sort by. */
export type VocabularyOrder = "rank" | "impact" | "name";

/** What one page of the queue asks for. Every field is optional here because the
 *  route defaults all five; `fetchVocabulary` sends only what it is given. */
export type VocabularyQuery = {
  kind?: VocabularyKind;
  status?: VocabularyStatus;
  order?: VocabularyOrder;
  limit?: number;
  offset?: number;
};

/**
 * One PAGE of the queue, with the counts and stamps that frame it.
 *
 * Every field is REQUIRED, deliberately: a fixture that forgets one must fail
 * loudly rather than render an empty pager or a silent "current".
 *
 * `counts` is kind-blind and by status (what the tabs have always read);
 * `kind_counts` splits it per kind (what one tab's badge and `PlaceDialog`'s "is
 * there a confirmed maker" ask); `totals` is the pager's denominator. `impact` and
 * `rank` are the two one-line sentences about the stored numbers, and
 * `limit`/`offset` echo the window this answer was cut with.
 */
export type VocabularyList = {
  revision: string;
  makers: VocabularyRow[];
  systems: VocabularyRow[];
  counts: VocabularyCounts;
  limit: number;
  offset: number;
  totals: VocabularyTotals;
  kind_counts: VocabularyKindCounts;
  impact: VocabularyImpactStatus;
  rank: VocabularyRankStatus;
  /** The last completed whole-library suggestion pass, or null before one.
   *  Optional while older servers and cached fixtures predate the marker. */
  suggestion_run?: { completed_at: string } | null;
};

/** One pair of suggested names that look like the same name, and what merging
 *  them would move.
 *
 * It is a QUESTION, not an applied decision: `names` are the two spellings a
 *  person is deciding about, `ids` the rows behind them (so accepting the pair
 *  can name the merge without a second read), and `why` is the server's own
 *  sentence. Every number here came from rows already stored; nothing was
 *  measured for the question: `would_move` and `would_move_rows` are the sum of
 *  the two rows' STORED impact numbers, so a zero can mean "nothing would change"
 *  or "never measured" depending on the two flags below.
 *
 * `would_move_as_of` is the earliest moment the pair's numbers were measured, and
 *  `would_move_stale` is true when either row's stored measurement no longer holds
 *  or either row was never measured. `as_of: null` with `stale: true` is how the
 *  wire says the sum is not a measurement at all - there is no date to quote for
 *  a placeholder zero. */
export type VocabularyProposal = {
  kind: VocabularyKind;
  ids: number[];
  names: string[];
  keys: string[];
  witnesses: number[];
  score: number;
  prefix: boolean;
  extra_tokens: string[];
  both_witnessed_disjoint: boolean;
  would_move: number;
  would_move_rows: number;
  /** The earliest moment the pair's numbers were measured, or null when either
   *  row has never been measured. */
  would_move_as_of: string | null;
  /** True when either row's measurement no longer holds, or either row was never
   *  measured. */
  would_move_stale: boolean;
  why: string;
};

/** Every pair the panel has to ask about, and the revision it read. */
export type VocabularyProposals = {
  revision: string;
  pairs: VocabularyProposal[];
};

/** The decision the queue posts. Each variant names the kind it acts on, so the
 *  server never has to infer one from the ids. `reject_pair` is the one decision
 *  that moves no row: it records that two spellings are different names, so the
 *  pair is not offered again until that list is undone. */
export type VocabularyDecision =
  | { action: "confirm"; kind: VocabularyKind; ids: number[] }
  | { action: "reject"; kind: VocabularyKind; ids: number[] }
  | { action: "rename"; kind: VocabularyKind; id: number; canonical_name: string }
  | { action: "merge"; kind: VocabularyKind; ids: number[]; canonical_name: string }
  | { action: "split"; kind: VocabularyKind; id: number; names: string[] }
  | { action: "reject_pair"; kind: VocabularyKind; names: string[] }
  | {
      action: "add";
      kind: VocabularyKind;
      canonical_name: string;
      aliases: string[];
      maker?: string | null;
    }
  | { action: "add_list"; kind: VocabularyKind; names: string[]; maker?: string | null };

/** Why the server refused one pasted line, as a TOKEN and never a name.
 *
 *  The wire carries the reason and the line's own number, so a refusal can never
 *  echo what the operator pasted into a sentence or a log; the screen words the
 *  sentence from the token. `too_long` is above `NAME_MAX_LENGTH`,
 *  `control_character` is a line no name can hold. */
export type VocabularyAddListInvalidReason = "too_long" | "control_character";

/** One refused line of a paste: WHICH element of `names` (1-based) and WHY.
 *  `undefined`/`null` is not a case: every refusal names both. */
export type VocabularyAddListInvalid = {
  line: number;
  reason: VocabularyAddListInvalidReason;
};

/** What one paste did, bucket by bucket.
 *
 *  A paste is never all-or-nothing: the server adds what it can and counts the
 *  rest, so `added` is what changed the library and the four other numbers are
 *  what did not (`already_exist`, a name the paste repeated,
 *  `duplicates_in_paste`, a blank line, and one `invalid` entry per refused
 *  line). `lines` is how many physical lines the client sent, so the buckets add
 *  up to it and a reader can check the arithmetic. */
export type VocabularyAddListReport = {
  lines: number;
  added: number;
  already_exist: number;
  duplicates_in_paste: number;
  blanks: number;
  invalid: VocabularyAddListInvalid[];
};

/** The answer to `GET /curator/vocabulary/impact`. */
export type VocabularyImpactList = {
  impact: VocabularyImpact[];
  hypothetical: boolean;
};

export type VocabularySuggestionResult = {
  suggested: number;
  revision: string;
  /** How many stored `suggested` rows the run withdrew because the current gates
   *  refuse their NAME (Mf-994l). An upgrade may shrink the queue, so it says so. */
  withdrawn: number;
  /** The batch id `undoVocabulary` takes to put those rows back; "" when none went. */
  withdrawn_batch: string;
};

export type VocabularyDecisionResult = {
  batch: string;
  changed: VocabularyRow[];
  /** The paste's report, on `add_list` and ONLY on `add_list`: every other
   *  decision's answer carries `add_list: null`, and an older server (or a test
   *  stub) may omit the key altogether, so all three of an object, `null` and
   *  `undefined` are ordinary answers here. */
  add_list?: VocabularyAddListReport | null;
};

export type VocabularyUndoResult = {
  restored: number;
  skipped: { id: number; reason: string }[];
};

/**
 * One page of the queue, plus the counts and stamps that frame it.
 *
 * The query string carries ONLY the fields that were given: the route defaults
 * every one of them, so a `limit=undefined` would be this client inventing a
 * request the caller never made (and the server answering a 422 for it).
 */
export async function fetchVocabulary(query: VocabularyQuery = {}): Promise<VocabularyList> {
  const params = new URLSearchParams();
  if (query.kind !== undefined) params.set("kind", query.kind);
  if (query.status !== undefined) params.set("status", query.status);
  if (query.order !== undefined) params.set("order", query.order);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.offset !== undefined) params.set("offset", String(query.offset));
  const search = params.toString();
  const res = await fetch(`${apiBase()}/curator/vocabulary${search === "" ? "" : `?${search}`}`, {
    headers: authHeaders(),
  });
  assertOk(res, "Failed to load the vocabulary queue");
  return res.json();
}

/** The pairs the panel asks a person about: two spellings of one name, both
 *  witness counts, and what a merge would move. */
export async function fetchVocabularyProposals(): Promise<VocabularyProposals> {
  const res = await fetch(`${apiBase()}/curator/vocabulary/proposals`, {
    headers: authHeaders(),
  });
  assertOk(res, "Failed to load the name pairs");
  return res.json();
}

/**
 * What confirming one name would move, for the row's impact sentence.
 *
 * `with_suggestions` asks the server to include names it has proposed but not
 * stored; the queue asks for them so a suggestion reads with the same numbers a
 * confirmed row would.
 */
export async function fetchVocabularyImpact(
  kind: VocabularyKind,
  name: string,
  withSuggestions = false,
): Promise<VocabularyImpactList> {
  const query = new URLSearchParams({
    kind,
    name,
    with_suggestions: String(withSuggestions),
  });
  const res = await fetch(`${apiBase()}/curator/vocabulary/impact?${query.toString()}`, {
    headers: authHeaders(),
  });
  assertOk(res, "Failed to measure that name's impact");
  return res.json();
}

/** Ask the engine for a fresh round of suggestions. */
export async function suggestVocabulary(): Promise<VocabularySuggestionResult> {
  const res = await fetch(`${apiBase()}/curator/vocabulary/suggest`, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({}),
  });
  assertOk(res, "Failed to ask the Curator for suggestions");
  return res.json();
}

/** Post one decision; the batch id is what Undo later restores. */
export async function decideVocabulary(
  decision: VocabularyDecision,
): Promise<VocabularyDecisionResult> {
  const res = await fetch(`${apiBase()}/curator/vocabulary/decision`, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(decision),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Failed to record the decision"));
  }
  return res.json();
}

/** Undo one decision batch. Rows the server cannot restore come back as skips
 *  with their own reason rather than failing the whole undo. */
export async function undoVocabulary(batch: string): Promise<VocabularyUndoResult> {
  const res = await fetch(`${apiBase()}/curator/vocabulary/undo`, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ batch }),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Failed to undo that decision"));
  }
  return res.json();
}

// Re-exported here as well as from `settings.ts`, because the tunables are a
// Curator fact even though their route lives under `/settings`.
export type { CuratorTunables, CuratorTunablesOut } from "./settings";
