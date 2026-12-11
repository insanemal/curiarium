// The vocabulary queue's pure half: ordering, wording and the small arithmetic
// of a selection. No React and no fetch live here, so every rule below is
// unit-testable on a plain row.

import { formatBytes } from "../../lib/format";
import type {
  VocabularyEvidence,
  VocabularyKind,
  VocabularyList,
  VocabularyRow,
  VocabularyStatus,
} from "../../lib/api/vocabulary";

/** The three statuses, in the order the queue's filter shows them. */
export const VOCABULARY_STATUSES: readonly VocabularyStatus[] = [
  "suggested",
  "confirmed",
  "rejected",
];

/** Casefold, so "grimhollow" sorts beside "Grimhollow" instead of after every
 *  capitalised name. */
function casefold(value: string): string {
  return value.toLowerCase();
}

/**
 * The default order: what a decision would MOVE first.
 *
 * The queue's job is to make reviewing cheap, and a name that would move 400
 * rows is worth a decision before a name that would move none; alphabetical
 * order buries the impactful ones under whatever happens to start with "A".
 * Ties fall to rows, then bytes, then the name, so the order is total and a
 * refetch of unchanged rows cannot shuffle them.
 */
export function sortByImpact(rows: readonly VocabularyRow[]): VocabularyRow[] {
  return [...rows].sort((a, b) => {
    const byMoves = b.impact.moves - a.impact.moves;
    if (byMoves !== 0) return byMoves;
    const byRows = b.impact.rows - a.impact.rows;
    if (byRows !== 0) return byRows;
    const byBytes = b.impact.bytes - a.impact.bytes;
    if (byBytes !== 0) return byBytes;
    return casefold(a.name).localeCompare(casefold(b.name));
  });
}

/** The explicit alternative: alphabetical, casefolded, with the id as the last
 *  tie-break so two rows sharing a name keep a stable order. */
export function sortByName(rows: readonly VocabularyRow[]): VocabularyRow[] {
  return [...rows].sort((a, b) => {
    const byName = casefold(a.name).localeCompare(casefold(b.name));
    if (byName !== 0) return byName;
    return a.id - b.id;
  });
}

/** The words in a name, so the rank order can prefer the shorter one. */
function wordCount(name: string): number {
  const trimmed = name.trim();
  return trimmed === "" ? 0 : trimmed.split(/\s+/).length;
}

/** Rank order: what the server scored, then what a decision would touch.
 *
 * The signpost score comes first because the queue's whole complaint was that the
 * best names sat below the noise. Witnesses break a tie, then fewest words - a
 * shorter name is the more likely maker when the vocabulary is equal - then the name,
 * then the id, so the order is total and a refetch cannot shuffle it.
 */
export function sortByHint(rows: readonly VocabularyRow[]): VocabularyRow[] {
  return [...rows].sort((a, b) => {
    const byPoints = b.signpost.points - a.signpost.points;
    if (byPoints !== 0) return byPoints;
    const byWitnesses = b.witness_rows - a.witness_rows;
    if (byWitnesses !== 0) return byWitnesses;
    const byWords = wordCount(a.name) - wordCount(b.name);
    if (byWords !== 0) return byWords;
    const byName = casefold(a.name).localeCompare(casefold(b.name));
    if (byName !== 0) return byName;
    return a.id - b.id;
  });
}

/**
 * What confirming this name would do, in one sentence. A name that would move
 * nothing says so rather than printing a row of zeroes.
 */
export function impactSentence(row: VocabularyRow): string {
  const { rows, moves, bytes } = row.impact;
  if (moves === 0 && rows === 0) {
    return `Confirming ${row.name} would change nothing.`;
  }
  const rowWord = rows === 1 ? "row" : "rows";
  return `Confirming ${row.name} would propose ${rows} ${rowWord} and move ${moves} (${formatBytes(bytes)}).`;
}

/** How many spellings one name already covers: the canonical spelling plus
 *  every alias stored beside it. */
export function spellingCount(row: VocabularyRow): number {
  return 1 + row.aliases.length;
}

/**
 * The Name cell's label: the canonical spelling, with its spelling count beside
 * it when the row covers more than one.
 *
 * A row is ONE name with two spellings, not two rows. The server never sends the
 * label; it is derived here from `canonical_name` and `aliases`, so the wire
 * carries facts and the sentence has exactly one home. A row with a single
 * spelling shows only its name - "(1 spelling)" would be noise on every row.
 */
export function spellingSentence(row: VocabularyRow): string {
  const count = spellingCount(row);
  if (count === 1) return row.canonical_name;
  return `${row.canonical_name} (${count} spellings)`;
}

/** Why the server ranked a name where it did, in the operator's words.
 *
 * The number is the server's; the sentence is this module's. Nothing here re-derives
 * a score: a client that recomputed one would be a second implementation of a rule
 * that decides what the operator sees first, and the two would drift.
 *
 * This is a hint, never a decision: the operator still confirms the name, and a
 * negative score only explains the order rather than hiding a row.
 */
export function signpostHint(row: VocabularyRow): string {
  const { signpost } = row;
  const parts: string[] = [];
  if (signpost.category) {
    parts.push("only signpost words, so this names a category, not a company");
  }
  if (signpost.part_words.length > 0) {
    parts.push(`contains a part word (${signpost.part_words.join(", ")})`);
  } else if (signpost.ends_with !== null) {
    parts.push(`ends in "${signpost.ends_with}"`);
  } else if (signpost.starts_with !== null) {
    parts.push(`starts with "${signpost.starts_with}"`);
  }
  if (signpost.operator_words.length > 0) {
    parts.push(`uses your own word (${signpost.operator_words.join(", ")})`);
  }
  if (parts.length === 0) return "No signpost either way.";
  const points = signpost.points > 0 ? `+${signpost.points}` : `${signpost.points}`;
  return `${parts.join("; ")} (${points}).`;
}

/** Where a witness came from, in the operator's words. The service says
 *  "the library root" for a run witnessed at the top of the tree; a row stored
 *  before it did carries a blank path, and `a folder name: ` tells the operator
 *  nothing at all. */
function evidencePlace(where: string): string {
  return where.trim() === "" ? "the library root" : where;
}

/** One evidence kind, in the operator's words. The five kinds are closed, and
 *  the switch is exhaustive so a new one cannot be silently wordless.
 *
 *  `name` says "the library scan" rather than the engine's internal word for it:
 *  `src/lib/noImplementationVoice.test.ts` bans the mechanism word from
 *  user-visible copy because it tells the operator about a traversal they cannot
 *  see. The guard is a ratchet, so the honest fix is different copy - never a
 *  string assembled at runtime to dodge the scan. */
export function evidenceKindSentence(evidence: VocabularyEvidence): string {
  const place = evidencePlace(evidence.where);
  switch (evidence.kind) {
    case "document":
      return `a document inside an archive: ${place}`;
    case "folder":
      return `a folder name: ${place}`;
    case "handle":
      return `a provider handle: ${place}`;
    case "name":
      return `a name the library scan saw: ${place}`;
    case "operator":
      return `you typed this: ${place}`;
  }
}

/** Every witness behind a row, as one sentence. A row the engine proposed
 *  without recording why says that rather than rendering a blank line. */
export function evidenceSentence(row: VocabularyRow): string {
  if (row.evidence.length === 0) return "No evidence recorded.";
  return `Evidence: ${row.evidence.map(evidenceKindSentence).join("; ")}.`;
}

/** The rows grouped by status, each group in the list's own order. */
export function groupByStatus(
  rows: readonly VocabularyRow[],
): Record<VocabularyStatus, VocabularyRow[]> {
  const groups: Record<VocabularyStatus, VocabularyRow[]> = {
    suggested: [],
    confirmed: [],
    rejected: [],
  };
  for (const row of rows) groups[row.status].push(row);
  return groups;
}

/**
 * A header checkbox's answer: when every row is already selected, the same
 * rows come OUT of the selection; otherwise every row goes in. Ids not named by
 * `rows` are left alone, so a selection can span both kinds.
 */
export function selectAll(rows: readonly VocabularyRow[], ids: readonly number[]): number[] {
  const shown = rows.map(row => row.id);
  const allSelected = shown.length > 0 && shown.every(id => ids.includes(id));
  if (allSelected) {
    const shownSet = new Set(shown);
    return ids.filter(id => !shownSet.has(id));
  }
  return [...ids, ...shown.filter(id => !ids.includes(id))];
}

/** One row in or out of the selection. */
export function toggle(ids: readonly number[], id: number): number[] {
  if (ids.includes(id)) return ids.filter(candidate => candidate !== id);
  return [...ids, id];
}

/** The selection's own arithmetic: how many names, how many moves in total and
 *  how many bytes those moves would touch. */
export function bulkSummary(
  rows: readonly VocabularyRow[],
  ids: readonly number[],
): { rows: number; moves: number; bytes: number } {
  let count = 0;
  let moves = 0;
  let bytes = 0;
  for (const row of rows) {
    if (!ids.includes(row.id)) continue;
    count += 1;
    moves += row.impact.moves;
    bytes += row.impact.bytes;
  }
  return { rows: count, moves, bytes };
}

/** The rows one kind and one status show. */
export function visibleRows(
  list: VocabularyList,
  kind: VocabularyKind,
  status: VocabularyStatus,
): VocabularyRow[] {
  const rows = kind === "maker" ? list.makers : list.systems;
  return rows.filter(row => row.status === status);
}
