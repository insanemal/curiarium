import type { PlacementCounts, PlacementRow } from "../../lib/api/projects";

/**
 * The sentence a blocked row carries: what would happen, and that nothing does.
 *
 * Quoted the way the planner's refusal quotes it - `"path"` and `"maker"` in
 * double quotes - so a row and the refusal that produced it read as one voice.
 * `row.blocked.maker` is the unconfirmed name the refusal names; the row's own
 * read maker is the fallback so the sentence never quotes an empty name.
 */
export function blockedSentence(row: PlacementRow): string {
  const maker = row.blocked?.maker ?? row.maker ?? "";
  return (
    `"${row.path}" would be moved under "${maker}" if "${maker}" ` +
    "were confirmed, but it is only a suggestion, so nothing moves."
  );
}

/** The parent folder of a proposed destination, or `null` when it is the root. */
function proposedParent(proposed: string | null): string | null {
  if (!proposed) return null;
  const cut = proposed.lastIndexOf("/");
  return cut > 0 ? proposed.slice(0, cut) : null;
}

/**
 * The row's own action label: where the move would put it.
 *
 * A row inside the library's import area names the area it would leave; every
 * other row names the folder it would land under, or the top level. Blocked
 * rows never render this label - the caller shows `blockedSentence` instead -
 * but the function still answers the destination form rather than refusing.
 */
export function moveLabel(row: PlacementRow, importArea: string): string {
  if (row.import_area) return `Move '${row.name}' out of '${importArea}'`;
  const parent = proposedParent(row.proposed);
  if (parent === null) return `Move '${row.name}' to the top level`;
  return `Move '${row.name}' under '${parent}'`;
}

/** `Confirm '<maker>' first` - the link label a blocked row offers a contributor. */
export function confirmMakerLabel(maker: string): string {
  return `Confirm '${maker}' first`;
}

/** `Move 1 project` / `Move 2 projects` - the bulk bar's button label. */
export function bulkMoveLabel(count: number): string {
  return count === 1 ? "Move 1 project" : `Move ${count} projects`;
}

/** What the select-all control shows for the rows on screen. */
export type SelectAllState = "none" | "some" | "all";

/**
 * Whether the select-all control is off, partial or on, counting ONLY the rows
 * on screen: a tick left over from a row a refresh removed is not a "some".
 */
export function selectAllState(
  rows: readonly PlacementRow[],
  ticked: ReadonlySet<string>,
): SelectAllState {
  let hits = 0;
  for (const row of rows) {
    if (ticked.has(row.path)) hits += 1;
  }
  if (hits === 0) return "none";
  return hits === rows.length ? "all" : "some";
}

/**
 * The paths a bulk move sends as `params.paths`, in the queue's own row order.
 * Any ticked path no longer on screen is dropped: a refresh can remove a row.
 */
export function tickedPaths(rows: readonly PlacementRow[], ticked: ReadonlySet<string>): string[] {
  return rows.filter(row => ticked.has(row.path)).map(row => row.path);
}

/**
 * The rows in display order for a table sorted by the Project column.
 *
 * Render-only: the queue's own row order is what a bulk move sends and what the
 * dialog walks, so this copies the array and never touches the caller's. The
 * comparison is by `name`, tie-broken on `path` (two roots can carry the same
 * display name), and the direction multiplies the COMBINED result so a
 * descending sort reverses the ties too instead of leaving them in the queue's
 * order.
 */
export function sortPlacementRows(
  rows: readonly PlacementRow[],
  dir: "asc" | "desc",
): PlacementRow[] {
  const sign = dir === "desc" ? -1 : 1;
  return [...rows].sort(
    (a, b) => sign * (a.name.localeCompare(b.name) || a.path.localeCompare(b.path)),
  );
}

/** Which empty state the Projects-to-move queue shows when it has no rows. */
export type PlacementEmpty = "never-measured" | "nothing-to-move";

/**
 * Why the queue is empty, from the counts beside it.
 *
 * `never-measured` is reserved for a cache with NO decision evidence at all -
 * an empty cache and a never-measured-only cache both land there, which is what
 * lets the screen say "run a pass". Every other shape (only refusals, decided
 * rows already in place, or a mix) has evidence and nothing waiting, so it is
 * `nothing-to-move`.
 */
export function placementEmptyWhy(counts: PlacementCounts): PlacementEmpty {
  if (counts.decided === 0 && counts.not_candidate === 0 && counts.unreadable === 0) {
    return "never-measured";
  }
  return "nothing-to-move";
}
