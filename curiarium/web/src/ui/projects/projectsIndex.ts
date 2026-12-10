/**
 * The Projects index's one set of rules: what "sort" means, what a filter
 * matches, and what the index says about the rows it is showing.
 *
 * Three facets narrow the list — the free text query, the licence, the source
 * host and the catalogue systems — and every surface reads its answers here, so
 * no two of them can disagree.
 *
 * Pure, no React and no import from `ui/`: the toolbar, the table, the card grid
 * and the index itself all read their answers from here, so two surfaces cannot
 * disagree about which project comes first or whether a licence filter is on.
 */

import type { Project } from "../../lib/api";
import { licenceVerdict } from "../../lib/licence";
import { sourceChipLabel } from "../../lib/provenance";

export type ProjectSortKey = "name" | "updated" | "files" | "size";
export type ProjectSortDir = "asc" | "desc";
export type ProjectSort = { key: ProjectSortKey; dir: ProjectSortDir };

/** The header/sort control order: Name, Updated, Files, Size. */
export const PROJECT_SORT_KEYS: readonly ProjectSortKey[] = ["name", "updated", "files", "size"];

export const PROJECT_SORT_LABELS: Record<ProjectSortKey, string> = {
  name: "Name",
  updated: "Updated",
  files: "Files",
  size: "Size",
};

/**
 * The direction a key starts in when it is chosen. A name is a list to read
 * downwards; a date, a count and a size are all "what is newest/biggest" first,
 * which is the question the operator is actually asking.
 */
export const PROJECT_SORT_DEFAULT_DIRECTIONS: Record<ProjectSortKey, ProjectSortDir> = {
  name: "asc",
  updated: "desc",
  files: "desc",
  size: "desc",
};

export const DEFAULT_PROJECT_SORT: ProjectSort = { key: "name", dir: "asc" };

/**
 * The sort after activating `key`: the same key flips its direction, a different
 * key starts at that key's default. One function for the column headers and the
 * toolbar's direction button, so the two can never disagree.
 */
export function nextProjectSort(current: ProjectSort, key: ProjectSortKey): ProjectSort {
  if (current.key === key) {
    return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  }
  return { key, dir: PROJECT_SORT_DEFAULT_DIRECTIONS[key] };
}

export type ProjectFilters = {
  query: string;
  licence: string | null;
  source: string | null;
  systems: string | null;
};

export const NO_PROJECT_FILTERS: ProjectFilters = {
  query: "",
  licence: null,
  source: null,
  systems: null,
};

/** Whether anything is narrowing the list. Whitespace is not a query. */
export function hasActiveProjectFilters(filters: ProjectFilters): boolean {
  return (
    filters.query.trim() !== "" ||
    filters.licence !== null ||
    filters.source !== null ||
    filters.systems !== null
  );
}

/**
 * What the index calls "nothing recorded": a table cell and a filter option, so
 * it is a short word rather than the chip's "Licence unknown" sentence. One
 * constant, because the cell, the filter option and the filter's matching all
 * have to agree on the exact string.
 */
export const UNKNOWN_PROJECT_LICENCE = "Unknown";

/**
 * The licence label the index prints and filters on: the shared verdict's label,
 * or {@link UNKNOWN_PROJECT_LICENCE} for every spelling of nothing.
 */
export function projectLicenceLabel(project: Project): string {
  const verdict = licenceVerdict(project.licence);
  return verdict.kind === "known" ? verdict.label : UNKNOWN_PROJECT_LICENCE;
}

/** The source host as the chip spells it, or `null` when no source is recorded. */
export function projectSourceLabel(project: Project): string | null {
  const url = project.source_url?.trim() ?? "";
  if (url === "") return null;
  return sourceChipLabel(url);
}

/**
 * What a project with no systems says, everywhere one is displayed: card chip,
 * table cell, header meta line and filter option. One constant, because those
 * four have to agree on the exact string.
 *
 * It is an EN DASH (U+2013), and it is deliberately not `""`, `"0"` or
 * `"Unknown"`: a project with no systems HAS none — that is a complete,
 * known answer, not a missing one — so it must not borrow the licence facet's
 * "Unknown", which means "nobody recorded this".
 */
export const NO_PROJECT_SYSTEMS = "–";

/** The systems a project holds, in the server's stored order — never sorted,
 *  because the operator's order is data. */
export function projectSystems(project: Project): readonly string[] {
  return project.systems ?? [];
}

/** The systems as one line (`DragonLock, OpenForge`), or
 *  {@link NO_PROJECT_SYSTEMS} when there are none. */
export function projectSystemsLabel(project: Project): string {
  const systems = projectSystems(project);
  return systems.length === 0 ? NO_PROJECT_SYSTEMS : systems.join(", ");
}

/**
 * The ONE name comparison in the app's project lists: base sensitivity (case and
 * accents do not decide), numeric runs compared as numbers, so `2-color` sorts
 * before `3D` instead of after `10-…`.
 */
const COLLATOR = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/**
 * The licence values that actually occur in `projects`, alphabetical, with
 * `"Unknown"` last: an absence is not a licence, so it sits at the end rather
 * than sorting between real terms. Never invents an option.
 */
export function licenceFilterOptions(projects: readonly Project[]): readonly string[] {
  const known = new Set<string>();
  let hasUnknown = false;
  for (const project of projects) {
    const label = projectLicenceLabel(project);
    if (label === UNKNOWN_PROJECT_LICENCE) {
      hasUnknown = true;
      continue;
    }
    known.add(label);
  }
  const options = [...known].sort(COLLATOR.compare);
  if (hasUnknown) options.push(UNKNOWN_PROJECT_LICENCE);
  return options;
}

/** The source host values that actually occur in `projects`, alphabetical. */
export function sourceFilterOptions(projects: readonly Project[]): readonly string[] {
  const sources = new Set<string>();
  for (const project of projects) {
    const label = projectSourceLabel(project);
    if (label !== null) sources.add(label);
  }
  return [...sources].sort(COLLATOR.compare);
}

/**
 * The system values that actually occur in `projects`, alphabetical, with
 * {@link NO_PROJECT_SYSTEMS} last when at least one project holds none — the
 * same shape as `licenceFilterOptions`' trailing `"Unknown"`. An absence is not
 * a system, so it sits at the end rather than sorting between real names. Never
 * invents an option.
 */
export function systemFilterOptions(projects: readonly Project[]): readonly string[] {
  const held = new Set<string>();
  let hasNone = false;
  for (const project of projects) {
    const systems = projectSystems(project);
    if (systems.length === 0) {
      hasNone = true;
      continue;
    }
    for (const system of systems) held.add(system);
  }
  const options = [...held].sort(COLLATOR.compare);
  if (hasNone) options.push(NO_PROJECT_SYSTEMS);
  return options;
}

/**
 * What each systems option would show if it were chosen: `counts[value]` is how
 * many projects HOLD that system, `none` is how many hold none at all, and
 * `total` is the whole library.
 *
 * Every `counts[value]` goes through the same `filterProjects` predicate the
 * grid beside the control uses — one rule, so a chip can never count a
 * different set than the rows it claims to describe.
 *
 * The numbers are "how many hold this system", which is the only count that can
 * agree with the filter, and multi-membership is the field's whole point: a
 * project holding both `DragonLock` and `OpenForge` is counted in BOTH. So
 * `sum(counts) + none` equals `total` only on a library where no project holds
 * two systems; generally it exceeds it by exactly the extra memberships, which
 * is why the partition degenerates rather than lies.
 */
export function systemFacetCounts(projects: readonly Project[]): {
  counts: Record<string, number>;
  none: number;
  total: number;
} {
  const counts: Record<string, number> = {};
  let none = 0;
  for (const option of systemFilterOptions(projects)) {
    const held = filterProjects(projects, { ...NO_PROJECT_FILTERS, systems: option }).length;
    if (option === NO_PROJECT_SYSTEMS) none = held;
    else counts[option] = held;
  }
  return { counts, none, total: projects.length };
}

/** `updated_at` as a number; an unparsable date is the epoch, not NaN order. */
function updatedAt(project: Project): number {
  const parsed = Date.parse(project.updated_at);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** The one comparison a sort key states, before direction is applied. */
function compareByKey(a: Project, b: Project, key: ProjectSortKey): number {
  switch (key) {
    case "name":
      return COLLATOR.compare(a.name, b.name);
    case "updated":
      return updatedAt(a) - updatedAt(b);
    case "files":
      return a.asset_count - b.asset_count;
    case "size":
      return a.total_size - b.total_size;
  }
}

/**
 * A sorted COPY of `projects`: the App owns the list, so sorting never reorders
 * what it handed us.
 *
 * The direction negates the primary comparison only; every tie falls back to the
 * `id` ascending, which makes the order total and identical for the same input -
 * two equal names cannot swap places between renders.
 */
export function sortProjects(projects: readonly Project[], sort: ProjectSort): Project[] {
  const sorted = [...projects];
  sorted.sort((a, b) => {
    const primary = compareByKey(a, b, sort.key);
    if (primary !== 0) return sort.dir === "desc" ? -primary : primary;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
  return sorted;
}

/**
 * The projects the filters keep. The text query matches name, description,
 * creator or any system name case-insensitively (the index's long-standing
 * behaviour plus the systems facet); the licence, source and systems filters
 * compare against the labels the row prints, so the control and the cell can
 * never describe the same row differently.
 *
 * The systems filter compares EXACTLY (case-sensitively) against the stored
 * spelling — the values are already canonical, so a case-insensitive match could
 * only ever select a value the option list never offered — except for
 * {@link NO_PROJECT_SYSTEMS}, which selects the projects that hold none.
 */
export function filterProjects(
  projects: readonly Project[],
  filters: ProjectFilters,
): Project[] {
  const query = filters.query.trim().toLowerCase();
  return projects.filter(project => {
    const systems = projectSystems(project);
    if (query !== "") {
      const matches =
        [project.name, project.description, project.creator].some(value =>
          value?.toLowerCase().includes(query),
        ) || systems.some(system => system.toLowerCase().includes(query));
      if (!matches) return false;
    }
    if (filters.licence !== null && projectLicenceLabel(project) !== filters.licence) {
      return false;
    }
    if (filters.source !== null && projectSourceLabel(project) !== filters.source) {
      return false;
    }
    if (filters.systems !== null) {
      if (filters.systems === NO_PROJECT_SYSTEMS) {
        if (systems.length !== 0) return false;
      } else if (!systems.includes(filters.systems)) {
        return false;
      }
    }
    return true;
  });
}

/** "2 projects" unfiltered; "1 of 2 projects" while something narrows the list. */
export function projectCountLabel(shown: number, total: number, filters: ProjectFilters): string {
  if (hasActiveProjectFilters(filters)) return `${shown} of ${total} projects`;
  return `${total} project${total === 1 ? "" : "s"}`;
}

/**
 * What an empty result means, in the operator's own terms: a name they typed or
 * a value they picked is quoted back, and only a combination falls back to the
 * neutral sentence. Printed with curly quotes, as the rest of the app does.
 */
export function projectEmptyTitle(filters: ProjectFilters): string {
  const hasQuery = filters.query.trim() !== "";
  const hasLicence = filters.licence !== null;
  const hasSource = filters.source !== null;
  const hasSystems = filters.systems !== null;
  if (hasQuery && !hasLicence && !hasSource && !hasSystems) {
    return `No projects match “${filters.query.trim()}”.`;
  }
  if (!hasQuery && hasLicence && !hasSource && !hasSystems) {
    return `No projects have the licence “${filters.licence}”.`;
  }
  if (!hasQuery && !hasLicence && hasSource && !hasSystems) {
    return `No projects come from “${filters.source}”.`;
  }
  if (!hasQuery && !hasLicence && !hasSource && hasSystems) {
    return `No projects are compatible with “${filters.systems}”.`;
  }
  return "No projects match the current filters.";
}

/**
 * How much of the list the filters are hiding. Never a number we do not hold:
 * with nothing shown it says so, and with nothing hidden it says nothing.
 */
export function projectHiddenCountLabel(shown: number, total: number): string {
  const hidden = total - shown;
  if (hidden <= 0) return "";
  if (shown === 0) {
    if (total === 1) return "The only project is hidden by the current filter.";
    return `All ${total} projects are hidden by the current filter.`;
  }
  return `${hidden} of ${total} project${total === 1 ? "" : "s"} hidden by the filter.`;
}

/** The index's search box, for the `/`-style focus moves that need it by id. */
export const PROJECTS_SEARCH_ID = "projects-search";

/** The inline create form's name field, focused when the form opens. */
export const PROJECTS_NAME_INPUT_ID = "projects-name";
