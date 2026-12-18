import type { OperationExcluded, OperationReview } from "../../lib/api/operations";
import type { AdoptionRow } from "../../lib/api/projects";

/** `1 file` / `3 files` - every one-or-many count in this module. */
function counted(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`;
}

/** `Add 1 file` / `Add 3 files` - the row's own door. */
export function adoptDoorLabel(count: number): string {
  return count === 1 ? "Add 1 file" : `Add ${count} files`;
}

/** `Add files in 1 project` / `Add files in 3 projects` - the bulk bar's button. */
export function bulkAdoptLabel(count: number): string {
  return count === 1 ? "Add files in 1 project" : `Add files in ${count} projects`;
}

/** `1 file waiting to be adopted` / `12 files waiting to be adopted`. */
export function adoptionFileSummary(count: number): string {
  return count === 1
    ? "1 file waiting to be adopted"
    : `${count} files waiting to be adopted`;
}

/**
 * The batch dialog's one confirm: `Add all 47 files to 6 projects`.
 *
 * One press adds every eligible project's files, so `all` appears past a single
 * file and the count is the whole selection's - never one project's.
 */
export function batchAdoptLabel(files: number, projects: number): string {
  const all = files > 1 ? "all " : "";
  return `Add ${all}${counted(files, "file", "files")} to ${counted(projects, "project", "projects")}`;
}

/**
 * The batch's running total: what the one confirm would add, and how many of the
 * listed projects it cannot add at all.
 *
 * `Nothing can be added` when no project is addable - a refused or empty project
 * is never counted in the total, and a project another run already holds is not
 * a refusal, so it never joins the tail.
 */
export function batchTotalLine(files: number, projects: number, excluded: number): string {
  if (projects === 0) return "Nothing can be added";
  const adding = `Adding ${counted(files, "file", "files")} to ${counted(projects, "project", "projects")}`;
  if (excluded < 1) return adding;
  return `${adding}; ${counted(excluded, "project", "projects")} cannot be added`;
}

/** What the dialog is doing while the selection's plans are still being read. */
export function batchPlanningLine(projects: number): string {
  const plan = projects === 1 ? "plan" : "plans";
  return `Reading the ${plan} for ${counted(projects, "project", "projects")}`;
}

/** How many files one exclusion stands for: its count, its paths, or itself. */
function excludedFiles(entry: OperationExcluded): number {
  return entry.count ?? entry.paths?.length ?? 1;
}

/** The distinct server reasons, in first-seen order, counted in files. The
 *  `(N)` suffix appears only when there is more than one reason to tell apart. */
function leftOutReasons(entries: readonly OperationExcluded[]): string {
  const byReason = new Map<string, number>();
  for (const entry of entries) {
    byReason.set(entry.reason, (byReason.get(entry.reason) ?? 0) + excludedFiles(entry));
  }
  const several = byReason.size > 1;
  return Array.from(byReason, ([reason, files]) =>
    several ? `${reason} (${files})` : reason,
  ).join(", ");
}

/**
 * One addable project's line in the batch: the outcome, the groups it would add
 * and, when there are any, the files left out and the server's reasons.
 *
 * The empty-named bucket is the loose files at the project root, so it is named
 * rather than dropped: without it the groups would not add up to the outcome.
 */
export function adoptProjectFacts(
  label: string,
  review: Pick<OperationReview, "groups" | "excluded">,
): string {
  const buckets = review.groups
    .filter(group => group.members >= 1)
    .map(group =>
      group.name === "" ? `loose files ${group.members}` : `${group.name} ${group.members}`,
    );
  const line = buckets.length === 0 ? label : `${label} - ${buckets.join(", ")}`;
  const leftOut = review.excluded.reduce((total, entry) => total + excludedFiles(entry), 0);
  if (leftOut < 1) return line;
  return `${line}; ${counted(leftOut, "file", "files")} left out - ${leftOutReasons(review.excluded)}`;
}

/** What the batch says after a round in which some projects did not queue. */
export function adoptPartialLine(failed: number, attempted: number): string {
  if (failed === attempted) return "No project was queued; nothing ran.";
  return `${counted(failed, "project", "projects")} did not queue; the rest still ran. Nothing is rolled back.`;
}

/**
 * The rows in display order for a table sorted by the Project column.
 *
 * Render-only: the batch dialog lists and plans the projects in the queue's own
 * row order, so this copies the array and never touches the caller's. The
 * comparison is by `name`, tie-broken on `project_id` (two projects can carry
 * the same display name), and the direction multiplies the COMBINED result so a
 * descending sort reverses the ties too instead of leaving them in the queue's
 * order.
 */
export function sortAdoptionRows(
  rows: readonly AdoptionRow[],
  dir: "asc" | "desc",
): AdoptionRow[] {
  const sign = dir === "desc" ? -1 : 1;
  return [...rows].sort(
    (a, b) =>
      sign * (a.name.localeCompare(b.name) || a.project_id.localeCompare(b.project_id)),
  );
}

/**
 * The unreadable-marker footnote: a project whose marker names no folder that
 * can be read is a census that cannot be measured, not a zero. `null` when
 * there is nothing to footnote.
 */
export function unreadableFootnote(count: number): string | null {
  if (count === 0) return null;
  return count === 1
    ? "1 project's folder cannot be measured"
    : `${count} projects' folders cannot be measured`;
}
