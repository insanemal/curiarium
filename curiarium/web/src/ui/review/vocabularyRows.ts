// The vocabulary queue's pure half: ordering, wording and the small arithmetic
// of a selection. No React and no fetch live here, so every rule below is
// unit-testable on a plain row.
//
// The ORDER is not here any more, and that is the point: the route sorts and
// windows in SQL, so a page arrives in the order it is printed in. A client sort
// of a served page cannot be right - it can only reorder the hundred rows it
// holds, which is not the queue's order - and comparing stored `rank_points`
// against a live annotation would give the same name two orders on two screens.

import { formatBytes } from "../../lib/format";
import type {
  VocabularyAddListInvalid,
  VocabularyAddListReport,
  VocabularyDecisionResult,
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

/** An en dash, for a number that is unknown rather than zero. */
const EN_DASH = "\u2013";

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

/** Where a witness came from, in the operator's words - or "" for a row stored
 *  before the field existed.
 *
 *  `kind` says what the witness IS; this says which rule let the name in, which is
 *  the thing the operator can act on. A component inside a project and a container
 *  above its drops are both `folder` witnesses, and telling them
 *  apart is the whole point of the ticket: one is noise, the other is a maker.
 *
 *  `container` counts DROPS - immediate child folders or direct registered managed
 *  archives - not projects, the count the engine admitted the
 *  folder by. `ancestor` is legacy: the queue no longer admits on it, but a row
 *  stored by an older build still says so and is worded as the row has always read.
 */
export function evidenceSourceSentence(evidence: VocabularyEvidence): string {
  const projects = evidence.projects ?? 0;
  switch (evidence.source) {
    case "documented":
      if (evidence.kind === "handle") return "a handle a document states";
      if (evidence.kind === "document") return "a document that names the maker";
      return "a maker a document names";
    case "container":
      if (projects <= 0) return "a container of drops - folders or archives";
      return `a container of ${projects} drops - folders or archives`;
    case "ancestor":
      if (projects <= 0) return "a folder above the projects";
      return projects === 1
        ? "an ancestor folder of 1 project"
        : `an ancestor folder of ${projects} projects`;
    case "sibling":
      return projects >= 2
        ? `${projects} project names share this`
        : "a project name";
    case "tree":
      return "a project folder's own name";
    default:
      // `name` - the engine knows no project topology here - and an absent source
      // both answer nothing: a row that was not admitted by a project rule must not
      // be described by one.
      return "";
  }
}

/** ONE witness as one phrase: the rule that admitted the name, then what the
 *  witness is. The one place that composition lives, so the table cell and the
 *  sentence cannot word the same row two ways. */
export function witnessSentence(evidence: VocabularyEvidence): string {
  const source = evidenceSourceSentence(evidence);
  const kind = evidenceKindSentence(evidence);
  return source === "" ? kind : `${source} (${kind})`;
}

/** Every witness behind a row, as one sentence. A row the engine proposed
 *  without recording why says that rather than rendering a blank line. */
export function evidenceSentence(row: VocabularyRow): string {
  if (row.evidence.length === 0) return "No evidence recorded.";
  return `Evidence: ${row.evidence.map(witnessSentence).join("; ")}.`;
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

/**
 * The page's rows for one kind: exactly the array the server served, in the order
 * it served them.
 *
 * It does NOT filter by status any more. The route filters in SQL, so the page and
 * `totals` already agree; filtering again here would hide rows the pager counted,
 * and the operator would read "Showing 1–100 of 412" above a table of 37 rows. The
 * status is not an argument either, because an argument this function must ignore
 * is an invitation for the next caller to assume it does something.
 */
export function visibleRows(list: VocabularyList, kind: VocabularyKind): VocabularyRow[] {
  return kind === "maker" ? list.makers : list.systems;
}

/**
 * The page's honesty about its own range, in the AuditLog idiom.
 *
 * - a loaded page with rows states the range it actually holds;
 * - a page whose FILTERED total is zero says "No entries", because "0–0 of 0"
 *   claims a range the table does not have;
 * - no page at all (still loading, or the first read failed) is an UNKNOWN range:
 *   the en dash, with a title saying why, never a made-up zero.
 *
 * The total is the SERVER's `totals[kind]` - the rows the current status and kind
 * filter pages through - and never a recount of the rows in hand: a second count
 * is a second answer that drifts the moment a page is short.
 */
export function rangeLine(
  list: VocabularyList | null,
  kind: VocabularyKind,
): { text: string; title?: string } {
  if (list === null) {
    return { text: EN_DASH, title: "The range is unknown until the queue loads." };
  }
  const total = kind === "maker" ? list.totals.makers : list.totals.systems;
  if (total === 0) return { text: "No entries" };
  const rows = visibleRows(list, kind);
  if (rows.length === 0) {
    return { text: EN_DASH, title: "This page of the queue holds no rows." };
  }
  return { text: `Showing ${list.offset + 1}–${list.offset + rows.length} of ${total}` };
}

/** The server's five closed reasons, in the operator's words. The code is what the
 *  wire carries (a client that guessed at prose from a number would invent its own
 *  reason); an unknown code is shown verbatim rather than dropped, so a new reason
 *  on the server is visible here on the next read instead of silently absent. */
const STALE_REASON_WORDS: Record<string, string> = {
  "never-computed": "nothing has been measured yet",
  "vocabulary-changed": "the maker vocabulary changed",
  "system-vocabulary-changed": "the system vocabulary changed",
  "rules-changed": "the measuring rules changed",
  "facts-changed": "the library's cached facts changed",
};

/** The reasons a stored number no longer holds, as one title sentence.
 *
 * It is a TITLE, not the banner: the banner stays one line the operator reads at a
 * glance, and the why lives one hover away instead of turning a warning into a
 * paragraph nobody finishes.
 */
export function staleReasonWords(reasons: readonly string[]): string {
  if (reasons.length === 0) return "Why the numbers are not current is not known.";
  const words = reasons.map(reason => STALE_REASON_WORDS[reason] ?? reason);
  return `Why the numbers are not current: ${words.join("; ")}.`;
}

/** The oldest measurement among the rows on this page, or null when none carries
 *  one. ISO 8601 UTC strings sort as text, which is why they can be compared here
 *  without parsing: the server writes one format. */
function oldestMeasuredAt(list: VocabularyList): string | null {
  let oldest: string | null = null;
  for (const row of [...list.makers, ...list.systems]) {
    const at = row.impact.computed_at;
    if (at === null) continue;
    if (oldest === null || at < oldest) oldest = at;
  }
  return oldest;
}

/**
 * The banner above the table when the stored impact numbers no longer hold.
 *
 * Two facts, two sentences, and the difference matters: "has not been measured
 * yet" is a fresh install (or a migration, where every row reads never-computed),
 * while "was last computed at X" is a library that HAS numbers and has moved since.
 * Saying the first when the second is true hides the work the next run will do;
 * saying the second when the first is true quotes a date nobody measured.
 *
 * `computed === 0` is the never-measured case, and the server sends `as_of: null`
 * the moment `computed < total`, so the dated sentence falls back to the oldest
 * measurement the page actually carries - the only timestamp the operator can
 * check against the rows in front of them. The reason words are NOT in here: they
 * are the title (see `staleReasonWords`), so the sentence stays one line.
 */
export function staleNotice(list: VocabularyList): string | null {
  if (!list.impact.stale) return null;
  const suffix = "it is measured after the next suggestion run";
  if (list.impact.computed === 0) {
    return `What confirming each name would move has not been measured yet on this library; ${suffix}.`;
  }
  const at = list.impact.as_of ?? oldestMeasuredAt(list);
  if (at === null) {
    return `What confirming each name would move is not current on this library; ${suffix}.`;
  }
  return `What confirming each name would move was last computed at ${at}; it refreshes after the next suggestion run.`;
}

/**
 * When this row's number was measured, and whether it still holds - or null when
 * there is nothing to add.
 *
 * The impact sentence prints stored numbers, so a row whose measurement predates
 * the last vocabulary edit must say so beside them, or the operator reads a number
 * as a promise. A current row says nothing: a date on every row is noise, and the
 * one screenful of rows where it matters is the stale one. `computed_at` is
 * rendered raw in a `title` as well, because "2/3/2026" is a locale's guess at what
 * the server sent.
 */
export function impactMeasuredSentence(row: VocabularyRow): string | null {
  if (row.impact.computed_at === null) {
    return "Not measured yet: the next suggestion run measures this name.";
  }
  if (!row.impact.stale) return null;
  return `Last measured ${new Date(row.impact.computed_at).toLocaleString()}; it is not current any more.`;
}

/** How many candidate names the picker's listbox renders at once. */
export const MERGE_SHOWN_LIMIT = 50;

/** Why Save is refused when the typed name is the source row's own name. */
export const MERGE_OWN_NAME_REASON =
  "Choose a different name: a row cannot merge into itself.";

/** The rows the merge picker may offer: the other names of this kind.
 *
 * Drops the source row itself and every REJECTED row. A rejected name is a
 * decision the operator already made, and the server's merge would silently
 * resurrect it as an alias. Order is the order the reads served: confirmed
 * first, then suggested, so a decided name is offered ahead of an undecided one.
 */
export function mergeCandidates(
  rows: readonly VocabularyRow[],
  source: VocabularyRow,
): VocabularyRow[] {
  return rows.filter(row => row.id !== source.id && row.status !== "rejected");
}

/** True when the typed value names the SOURCE row itself - its canonical
 *  spelling or one of its aliases, case-insensitively. False for an empty or
 *  blank value. */
export function mergeOwnName(source: VocabularyRow, typed: string): boolean {
  const name = typed.trim().toLowerCase();
  if (name === "") return false;
  if (source.canonical_name.toLowerCase() === name) return true;
  return source.aliases.some(alias => alias.toLowerCase() === name);
}

/** The candidate rows a typed fragment narrows to: a case-insensitive
 *  substring match on the canonical spelling OR any alias. An empty query
 *  returns the whole list. */
export function mergeFiltered(
  candidates: readonly VocabularyRow[],
  query: string,
): VocabularyRow[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...candidates];
  return candidates.filter(
    row =>
      row.canonical_name.toLowerCase().includes(needle) ||
      row.aliases.some(alias => alias.toLowerCase().includes(needle)),
  );
}

/** The candidate a typed value names, or null.
 *
 * EXACT match on canonical then alias, THEN case-insensitive match on canonical
 * then alias - so typing `moth studios` picks `MOTH Studios`, and an exact
 * spelling always wins over a case-insensitive coincidence. First match in list
 * order wins within each pass.
 */
export function resolveMergeTarget(
  candidates: readonly VocabularyRow[],
  typed: string,
): VocabularyRow | null {
  const name = typed.trim();
  if (name === "") return null;
  const exactCanonical = candidates.find(row => row.canonical_name === name);
  if (exactCanonical !== undefined) return exactCanonical;
  const exactAlias = candidates.find(row => row.aliases.includes(name));
  if (exactAlias !== undefined) return exactAlias;
  const lower = name.toLowerCase();
  const foldCanonical = candidates.find(row => row.canonical_name.toLowerCase() === lower);
  if (foldCanonical !== undefined) return foldCanonical;
  const foldAlias = candidates.find(row =>
    row.aliases.some(alias => alias.toLowerCase() === lower),
  );
  return foldAlias ?? null;
}

/** Which row survives the merge.
 *
 * Mirrors the SERVER's rule exactly (`vocabulary_service.py` merge):
 * `target = next((row for row in rows if row.status == "confirmed"), rows[0])`
 * over the ids order `[source, target]`. So the TARGET row survives only when it
 * is confirmed and the source is not; otherwise the SOURCE survives (and, when
 * the two spellings differ, is renamed to the target's canonical name).
 */
export function mergeSurvivor(source: VocabularyRow, target: VocabularyRow): VocabularyRow {
  if (target.status === "confirmed" && source.status !== "confirmed") return target;
  return source;
}

/** The row that disappears: the other of `mergeSurvivor`. */
export function mergeAbsorbed(source: VocabularyRow, target: VocabularyRow): VocabularyRow {
  return mergeSurvivor(source, target).id === source.id ? target : source;
}

/** The aliases the surviving row will carry after the merge, sorted.
 *
 * Both rows' existing aliases plus every canonical spelling that is not the
 * surviving name - the server's exact construction. `canonical_name` posted is
 * the target's own spelling, so the target's canonical is never repeated as an
 * alias while a differing source spelling always is.
 */
export function mergeAliases(source: VocabularyRow, target: VocabularyRow): string[] {
  const aliases = new Set<string>([...source.aliases, ...target.aliases]);
  if (source.canonical_name !== target.canonical_name) aliases.add(source.canonical_name);
  return [...aliases].sort();
}

/** What the merge will do, in 3 or 4 sentences, in the operator's words.
 *
 * The sentences are pinned by unit tests byte-for-byte: each branch of the
 * server's merge - which row survives and under what name, the kept alias, the
 * count and evidence that are NOT summed, and the rarer-spelling note - is said
 * once here and never re-derived on the screen. The note is a note, never a
 * refusal.
 */
export function mergeOutcome(source: VocabularyRow, target: VocabularyRow): string[] {
  const survivor = mergeSurvivor(source, target);
  const absorbed = mergeAbsorbed(source, target);
  const targetSurvives = survivor.id === target.id;
  const sentences: string[] = [];
  if (targetSurvives) {
    sentences.push(
      `"${target.canonical_name}" survives; "${source.canonical_name}" merges into it.`,
    );
  } else {
    sentences.push(
      `"${source.canonical_name}" survives and is renamed to "${target.canonical_name}".`,
    );
  }
  sentences.push(
    `"${source.canonical_name}" is kept as an alias, so the surviving row covers ` +
      `${1 + mergeAliases(source, target).length} spellings.`,
  );
  const survivorVerb = survivor.witness_rows === 1 ? "row carries" : "rows carry";
  const absorbedVerb = absorbed.witness_rows === 1 ? "is" : "are";
  sentences.push(
    `The survivor keeps its own count and evidence - ${survivor.witness_rows} ` +
      `${survivorVerb} this name - and the other row's ${absorbed.witness_rows} ` +
      `${absorbedVerb} not added.`,
  );
  if (absorbed.witness_rows > survivor.witness_rows) {
    sentences.push(
      `Note: this keeps the row with fewer rows behind it - ${survivor.witness_rows} ` +
        `against ${absorbed.witness_rows}.`,
    );
  }
  return sentences;
}

/** Why Save cannot act yet, or null when the merge may be sent.
 *
 * PRECEDENCE: empty field, then a resolvable target (enabled), then the source
 * row's own name or alias (a row is never its own target, and the field starts
 * EMPTY), then the short unknown-name reason (the form renders the window-aware
 * `unknownTargetSentence` beside it).
 */
export function mergeSaveReason(
  source: VocabularyRow,
  candidates: readonly VocabularyRow[],
  typed: string,
): string | null {
  const name = typed.trim();
  if (name === "") return "Choose a name to merge into.";
  if (resolveMergeTarget(candidates, name) !== null) return null;
  if (mergeOwnName(source, name)) return MERGE_OWN_NAME_REASON;
  return `No name "${name}" to merge into.`;
}

/** The honest unknown-target sentence, with the window disclosure.
 *
 * It must NEVER tell the operator to add the name first: the server's `add`
 * refuses any name that already exists as a canonical OR an alias, of any
 * status, so "add it first" promises an action that cannot succeed.
 */
export function unknownTargetSentence(typed: string, listed: number, total: number): string {
  const name = typed.trim();
  const suffix = "Check the spelling, or use Rename to change this row's name instead.";
  if (listed >= total) {
    return `No name "${name}" to merge into. ${suffix}`;
  }
  return (
    `No name "${name}" among the ${listed} ${listed === 1 ? "name" : "names"} listed here; ` +
    `the library has ${total} ${total === 1 ? "name" : "names"} of this kind. ${suffix}`
  );
}

/** The window disclosure under the merge field: `Listing <read> of <total> names.` */
export function mergeListingSentence(read: number, total: number): string {
  return `Listing ${read} of ${total} names.`;
}

/** The listbox cap disclosure, or null when every match is rendered. */
export function mergeShownNote(shown: number, matched: number): string | null {
  if (matched <= shown) return null;
  return (
    `Showing the first ${shown} of ${matched} names; type more of the name to ` +
    "narrow the list."
  );
}

/** How many characters one name may hold. The server refuses a longer pasted
 *  line (`too_long`) rather than shortening it, and the screen words that
 *  refusal from this number, so the sentence and the rule cannot drift. */
export const NAME_MAX_LENGTH = 200;

/** How many lines one paste may name. Above this the server refuses the WHOLE
 *  paste with a 422, so the door closes here before a request is sent. */
export const ADD_LIST_MAX_LINES = 500;

/**
 * The textarea's text as the paste's lines: one element per PHYSICAL line.
 *
 * The client splits and the server does not: every element of `names` is one
 * line, sent RAW. Nothing is trimmed, folded or de-duplicated here, because the
 * web is not a normaliser - the server strips each element and says what it did.
 *
 * CRLF and a bare CR break a line too (a paste from a Windows editor or an old
 * Mac one). A single trailing newline TERMINATES the last line and does not
 * open a blank one; a SECOND one is a blank line the operator typed, and the
 * server counts it as a blank rather than as a name. An empty paste is no lines
 * at all.
 */
export function pasteLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r\n|\r|\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Why this paste cannot be sent, or null when it may be.
 *
 * The cap sentence is the SERVER's own, word for word: a paste above the cap is
 * refused whole (422), so the operator reads the same sentence whether the door
 * closed here or the request came back.
 */
export function addListRefusalReason(lines: readonly string[]): string | null {
  if (lines.length === 0) return "Enter at least one name first";
  if (lines.length > ADD_LIST_MAX_LINES) {
    return `one paste can name at most ${ADD_LIST_MAX_LINES} lines; this one named ${lines.length}`;
  }
  return null;
}

/** A count and its noun, singular for exactly one. */
function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * What a paste did, in one status sentence.
 *
 * The added count is ALWAYS said, because it is the answer to the question the
 * dialog asked; every other number is said only when it is nonzero, so a clean
 * paste reads as one clause rather than as four zeroes. The `\u00b7` separator is
 * the queue's own (`bulkSummary`, `rangeLine`), and the numbers are the
 * server's - nothing here recounts the paste.
 */
export function addListCountsLine(report: VocabularyAddListReport): string {
  const parts: string[] = [`Added ${counted(report.added, "name", "names")}`];
  if (report.already_exist > 0) {
    parts.push(
      `${report.already_exist} ${report.already_exist === 1 ? "already exists" : "already exist"}`,
    );
  }
  if (report.duplicates_in_paste > 0) {
    parts.push(
      `${counted(report.duplicates_in_paste, "duplicate", "duplicates")} in this paste`,
    );
  }
  if (report.blanks > 0) {
    parts.push(`${counted(report.blanks, "blank line", "blank lines")} ignored`);
  }
  if (report.invalid.length > 0) {
    parts.push(`${counted(report.invalid.length, "line", "lines")} refused`);
  }
  return parts.join(" \u00b7 ");
}

/**
 * One refused line, in the operator's words - by NUMBER only.
 *
 * The wire never echoes a name (the server sends a token and the line's index),
 * so neither does this: a refusal that quoted the operator's own text back would
 * be the one place a pasted name escaped the server's own stripping.
 *
 * The reason is read as a string on purpose: the token set is closed today, and
 * one added later must still land as a sentence naming the line rather than as
 * `undefined` in the list.
 */
export function addListInvalidLine(entry: VocabularyAddListInvalid): string {
  const reason: string = entry.reason;
  switch (reason) {
    case "too_long":
      return `Line ${entry.line}: longer than ${NAME_MAX_LENGTH} characters`;
    case "control_character":
      return `Line ${entry.line}: contains a control character`;
    default:
      if (reason.trim() === "") return `Line ${entry.line}: refused`;
      return `Line ${entry.line}: refused (${reason})`;
  }
}

/**
 * The batch id Undo should target after this decision, or null for none.
 *
 * `add_list` is the one decision that can change NO row - a paste whose every
 * line was already known, blank or refused - and a batch id from it must not
 * become the Undo target: Undo would restore nothing and offer to undo a
 * decision that never happened. Every OTHER answer carries `add_list: null` (and
 * an older server or a stub omits the key), so the check is `=== 0` against the
 * report's count and never a test of whether the report EXISTS: `null !==
 * undefined` would leave a null report to be dereferenced.
 */
export function lastBatchAfter(result: VocabularyDecisionResult): string | null {
  return result.add_list?.added === 0 ? null : result.batch;
}
