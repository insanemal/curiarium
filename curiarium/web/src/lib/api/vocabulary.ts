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

/** One reason the engine (or an operator) believes a name: the kind of witness
 *  and the place it was found, with the server's own detail line. */
export type VocabularyEvidence = {
  kind: VocabularyEvidenceKind;
  where: string;
  detail: string;
};

/** What confirming one name would do to the library. `hypothetical` on a row is
 *  the server saying the numbers were computed for the question, not measured
 *  from a stored pass. */
export type VocabularyImpact = {
  kind: VocabularyKind;
  name: string;
  rows: number;
  moves: number;
  bytes: number;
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
  maker: string | null;
  decided_by: string | null;
  decided_at: string | null;
  impact: VocabularyImpact;
  signpost: VocabularySignpost;
};

export type VocabularyList = {
  revision: string;
  makers: VocabularyRow[];
  systems: VocabularyRow[];
  counts: { suggested: number; confirmed: number; rejected: number };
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
 *  measured for the question. */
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
    };

/** The answer to `GET /curator/vocabulary/impact`. */
export type VocabularyImpactList = {
  impact: VocabularyImpact[];
  hypothetical: boolean;
};

export type VocabularySuggestionResult = {
  suggested: number;
  revision: string;
};

export type VocabularyDecisionResult = {
  batch: string;
  changed: VocabularyRow[];
};

export type VocabularyUndoResult = {
  restored: number;
  skipped: { id: number; reason: string }[];
};

/** The whole queue: both kinds and the counts a tab's badge reads. */
export async function fetchVocabulary(): Promise<VocabularyList> {
  const res = await fetch(`${apiBase()}/curator/vocabulary`, { headers: authHeaders() });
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
