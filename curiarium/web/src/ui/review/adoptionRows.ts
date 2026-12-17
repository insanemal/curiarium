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
