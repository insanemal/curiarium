import type { AdoptionRow } from "../../lib/api/projects";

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
 * The rows in display order for a table sorted by the Project column.
 *
 * Render-only: a batch adopts one project at a time in the queue's own row
 * order, so this copies the array and never touches the caller's. The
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
