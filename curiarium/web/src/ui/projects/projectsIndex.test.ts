import { describe, expect, it } from "vitest";

import type { Project } from "../../lib/api";
import {
  DEFAULT_PROJECT_SORT,
  NO_PROJECT_FILTERS,
  NO_PROJECT_SYSTEMS,
  PROJECT_SORT_DEFAULT_DIRECTIONS,
  PROJECT_SORT_KEYS,
  PROJECT_SORT_LABELS,
  PROJECTS_NAME_INPUT_ID,
  PROJECTS_SEARCH_ID,
  filterProjects,
  hasActiveProjectFilters,
  licenceFilterOptions,
  nextProjectSort,
  projectCountLabel,
  projectEmptyTitle,
  projectHiddenCountLabel,
  projectLicenceLabel,
  projectSourceLabel,
  projectSystems,
  projectSystemsLabel,
  sortProjects,
  sourceFilterOptions,
  systemFacetCounts,
  systemFilterOptions,
  type ProjectSort,
  type ProjectSortKey,
} from "./projectsIndex";

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Hydra",
    description: null,
    creator: null,
    source_url: null,
    licence: null,
    licence_url: null,
    origin: "local",
    systems: [],
    cover_asset_id: null,
    cover_thumb_url: null,
    asset_count: 0,
    metadata_json: {},
    total_size: 0,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

describe("sort vocabulary", () => {
  it("names the four keys in one order, with their labels", () => {
    expect(PROJECT_SORT_KEYS).toEqual(["name", "updated", "files", "size"]);
    expect(PROJECT_SORT_LABELS).toEqual({
      name: "Name",
      updated: "Updated",
      files: "Files",
      size: "Size",
    });
  });

  it("starts name ascending and the measured keys descending", () => {
    expect(DEFAULT_PROJECT_SORT).toEqual({ key: "name", dir: "asc" });
    expect(PROJECT_SORT_DEFAULT_DIRECTIONS).toEqual({
      name: "asc",
      updated: "desc",
      files: "desc",
      size: "desc",
    });
  });

  it("flips the direction on the same key and takes the default on a new one", () => {
    const ascending: ProjectSort = { key: "name", dir: "asc" };
    expect(nextProjectSort(ascending, "name")).toEqual({ key: "name", dir: "desc" });
    expect(nextProjectSort({ key: "name", dir: "desc" }, "name")).toEqual({
      key: "name",
      dir: "asc",
    });
    expect(nextProjectSort(ascending, "size")).toEqual({ key: "size", dir: "desc" });
    expect(nextProjectSort({ key: "files", dir: "asc" }, "name")).toEqual({
      key: "name",
      dir: "asc",
    });
  });
});

describe("sortProjects", () => {
  it("sorts by name both ways, using the shared collator", () => {
    const projects = [
      makeProject({ id: "a", name: "Hydra" }),
      makeProject({ id: "b", name: "Solo" }),
      makeProject({ id: "c", name: "Lamp" }),
    ];
    expect(sortProjects(projects, { key: "name", dir: "asc" }).map(p => p.name)).toEqual([
      "Hydra",
      "Lamp",
      "Solo",
    ]);
    expect(sortProjects(projects, { key: "name", dir: "desc" }).map(p => p.name)).toEqual([
      "Solo",
      "Lamp",
      "Hydra",
    ]);
  });

  it("compares digit runs as numbers, so 2-color precedes 3D", () => {
    const projects = [
      makeProject({ id: "a", name: "3D bracket" }),
      makeProject({ id: "b", name: "2-color clip" }),
    ];
    expect(sortProjects(projects, { key: "name", dir: "asc" }).map(p => p.name)).toEqual([
      "2-color clip",
      "3D bracket",
    ]);
  });

  it("orders 2 before 10, which a plain string compare gets backwards", () => {
    // The pair above would pass under a naive `<` compare too ("2" < "3" as
    // characters); this one cannot. Numerically 2 precedes 10, lexically "10"
    // precedes "2", so only a numeric collator gets it right.
    const projects = [
      makeProject({ id: "a", name: "Filament guide 10" }),
      makeProject({ id: "b", name: "Filament guide 2" }),
    ];
    expect(sortProjects(projects, { key: "name", dir: "asc" }).map(p => p.name)).toEqual([
      "Filament guide 2",
      "Filament guide 10",
    ]);
  });

  it("treats names that differ only in case as equal, so the id decides", () => {
    // `sensitivity: "base"` is the other half of the collator contract. ICU
    // sorts case-insensitively at every sensitivity level and only breaks a
    // case tie at the END of the comparison, so the pair has to be two
    // spellings of ONE name with the capital on the LOWER id: under `base` the
    // names are equal and the id orders them; under `variant` the lowercase
    // spelling wins and the id is ignored.
    const projects = [
      makeProject({ id: "a", name: "Apple" }),
      makeProject({ id: "b", name: "apple" }),
    ];
    expect(sortProjects(projects, { key: "name", dir: "asc" }).map(p => p.name)).toEqual([
      "Apple",
      "apple",
    ]);
  });

  it("reads accented and unaccented spellings as one letter", () => {
    const projects = [
      makeProject({ id: "a", name: "Zebra" }),
      makeProject({ id: "b", name: "apple" }),
      makeProject({ id: "c", name: "Ápple" }),
    ];
    // `apple` and `Ápple` are the same word at base sensitivity, so the id puts
    // them in a stable order rather than letting an accent jump the alphabet.
    expect(sortProjects(projects, { key: "name", dir: "asc" }).map(p => p.name)).toEqual([
      "apple",
      "Ápple",
      "Zebra",
    ]);
  });

  it("sorts by updated, files and size, and inverts only the primary", () => {
    const older = makeProject({
      id: "a",
      name: "Older",
      updated_at: "2026-01-01T00:00:00Z",
      asset_count: 2,
      total_size: 4096,
    });
    const newer = makeProject({
      id: "b",
      name: "Newer",
      updated_at: "2026-02-01T00:00:00Z",
      asset_count: 5,
      total_size: 1024,
    });

    expect(sortProjects([older, newer], { key: "updated", dir: "desc" })[0]).toBe(newer);
    expect(sortProjects([older, newer], { key: "updated", dir: "asc" })[0]).toBe(older);
    expect(sortProjects([older, newer], { key: "files", dir: "desc" })[0]).toBe(newer);
    expect(sortProjects([older, newer], { key: "files", dir: "asc" })[0]).toBe(older);
    expect(sortProjects([older, newer], { key: "size", dir: "desc" })[0]).toBe(older);
    expect(sortProjects([older, newer], { key: "size", dir: "asc" })[0]).toBe(newer);
  });

  it("treats an unparsable timestamp as the epoch", () => {
    const broken = makeProject({ id: "a", name: "Broken", updated_at: "not a date" });
    const dated = makeProject({ id: "b", name: "Dated", updated_at: "1970-01-01T00:00:01Z" });
    expect(sortProjects([broken, dated], { key: "updated", dir: "asc" })[0]).toBe(broken);
  });

  it("breaks every tie by id, so the order is total and stable", () => {
    const first = makeProject({ id: "a", name: "Twin", asset_count: 4, total_size: 10 });
    const second = makeProject({ id: "b", name: "Twin", asset_count: 4, total_size: 10 });

    for (const key of PROJECT_SORT_KEYS) {
      for (const dir of ["asc", "desc"] as const) {
        expect(sortProjects([second, first], { key, dir }).map(p => p.id)).toEqual(["a", "b"]);
      }
    }
  });

  it("never mutates the list it was handed", () => {
    const projects = [
      makeProject({ id: "a", name: "Solo" }),
      makeProject({ id: "b", name: "Hydra" }),
    ];
    const before = projects.map(project => project.id);
    const sorted = sortProjects(projects, { key: "name", dir: "asc" });

    expect(sorted).not.toBe(projects);
    expect(projects.map(project => project.id)).toEqual(before);
    expect(sorted.map(project => project.name)).toEqual(["Hydra", "Solo"]);
  });
});

describe("filters", () => {
  it("knows when nothing is narrowing the list", () => {
    expect(hasActiveProjectFilters(NO_PROJECT_FILTERS)).toBe(false);
    expect(hasActiveProjectFilters({ ...NO_PROJECT_FILTERS, query: "   " })).toBe(false);
    expect(hasActiveProjectFilters({ ...NO_PROJECT_FILTERS, query: "hydra" })).toBe(true);
    expect(hasActiveProjectFilters({ ...NO_PROJECT_FILTERS, licence: "CC BY-SA" })).toBe(true);
    expect(hasActiveProjectFilters({ ...NO_PROJECT_FILTERS, source: "Printables" })).toBe(true);
  });

  it("matches name, description or creator case-insensitively", () => {
    const hydra = makeProject({
      id: "a",
      name: "Hydra",
      description: "A multi-part print",
      creator: "Ada",
    });
    const solo = makeProject({ id: "b", name: "Solo" });
    const projects = [hydra, solo];

    expect(filterProjects(projects, { ...NO_PROJECT_FILTERS, query: "HYDRA" })).toEqual([hydra]);
    expect(filterProjects(projects, { ...NO_PROJECT_FILTERS, query: " multi " })).toEqual([hydra]);
    expect(filterProjects(projects, { ...NO_PROJECT_FILTERS, query: "ada" })).toEqual([hydra]);
    expect(filterProjects(projects, { ...NO_PROJECT_FILTERS, query: "zzz" })).toEqual([]);
  });

  it("filters on the labels the rows print, including canonical licences", () => {
    const licensed = makeProject({ id: "a", name: "Hydra", licence: "cc-sa" });
    const unlicensed = makeProject({ id: "b", name: "Solo" });
    const projects = [licensed, unlicensed];

    // The stored term is `cc-sa`; the filter option and the cell say `CC BY-SA`.
    expect(projectLicenceLabel(licensed)).toBe("CC BY-SA");
    expect(projectLicenceLabel(unlicensed)).toBe("Unknown");
    expect(licenceFilterOptions(projects)).toEqual(["CC BY-SA", "Unknown"]);
    expect(filterProjects(projects, { ...NO_PROJECT_FILTERS, licence: "CC BY-SA" })).toEqual([
      licensed,
    ]);
    expect(filterProjects(projects, { ...NO_PROJECT_FILTERS, licence: "Unknown" })).toEqual([
      unlicensed,
    ]);
  });

  it("filters on the source host and treats a blank source as none", () => {
    const printable = makeProject({
      id: "a",
      name: "Hydra",
      source_url: "https://www.printables.com/model/1",
    });
    const blank = makeProject({ id: "b", name: "Solo", source_url: "   " });
    const projects = [printable, blank];

    expect(projectSourceLabel(printable)).toBe("Printables");
    expect(projectSourceLabel(blank)).toBeNull();
    expect(sourceFilterOptions(projects)).toEqual(["Printables"]);
    expect(filterProjects(projects, { ...NO_PROJECT_FILTERS, source: "Printables" })).toEqual([
      printable,
    ]);
  });
});

describe("filter options", () => {
  it("derives only the values present, alphabetical, with Unknown last", () => {
    const projects = [
      makeProject({ id: "a", name: "A", licence: "CC BY", source_url: "https://thingiverse.com/x" }),
      makeProject({ id: "b", name: "B", licence: "cc-sa", source_url: "https://printables.com/x" }),
      makeProject({ id: "c", name: "C", licence: null }),
      makeProject({ id: "d", name: "D", licence: "In-house" }),
    ];

    expect(licenceFilterOptions(projects)).toEqual([
      "CC BY",
      "CC BY-SA",
      "In-house",
      "Unknown",
    ]);
    expect(sourceFilterOptions(projects)).toEqual(["Printables", "Thingiverse"]);
    // No project records a source: no option is invented for one.
    expect(sourceFilterOptions([makeProject()])).toEqual([]);
  });
});

describe("count and empty copy", () => {  it("counts projects unfiltered and reports the remainder when filtered", () => {
    expect(projectCountLabel(2, 2, NO_PROJECT_FILTERS)).toBe("2 projects");
    expect(projectCountLabel(1, 1, NO_PROJECT_FILTERS)).toBe("1 project");
    expect(
      projectCountLabel(2, 3, { ...NO_PROJECT_FILTERS, query: "solo" }),
    ).toBe("2 of 3 projects");
  });

  it("names the filter that matched nothing", () => {
    expect(
      projectEmptyTitle({ ...NO_PROJECT_FILTERS, query: " zzz " }),
    ).toBe("No projects match “zzz”.");
    expect(
      projectEmptyTitle({ ...NO_PROJECT_FILTERS, licence: "CC BY-SA" }),
    ).toBe("No projects have the licence “CC BY-SA”.");
    expect(
      projectEmptyTitle({ ...NO_PROJECT_FILTERS, source: "Printables" }),
    ).toBe("No projects come from “Printables”.");
    expect(
      projectEmptyTitle({ ...NO_PROJECT_FILTERS, query: "zzz", licence: "CC BY-SA" }),
    ).toBe("No projects match the current filters.");
  });

  it("says how much the filters hide, without inventing a number", () => {
    expect(projectHiddenCountLabel(0, 2)).toBe(
      "All 2 projects are hidden by the current filter.",
    );
    expect(projectHiddenCountLabel(0, 1)).toBe(
      "The only project is hidden by the current filter.",
    );
    expect(projectHiddenCountLabel(2, 2)).toBe("");
    expect(projectHiddenCountLabel(1, 3)).toBe("2 of 3 projects hidden by the filter.");
  });
});

describe("ids", () => {
  it("names the search box and the name input once", () => {
    expect(PROJECTS_SEARCH_ID).toBe("projects-search");
    expect(PROJECTS_NAME_INPUT_ID).toBe("projects-name");
  });

  it("keeps the key type total over the declared keys", () => {
    const keys: readonly ProjectSortKey[] = PROJECT_SORT_KEYS;
    expect(keys).toHaveLength(4);
  });
});

// --- The systems facet ----------------------------------------------------

describe("systems facet", () => {
  it("prints the stored order, and the en dash when a project holds none", () => {
    const workbench = makeProject({ id: "a", name: "A", systems: ["OpenForge", "DragonLock"] });
    const bare = makeProject({ id: "b", name: "B", systems: [] });

    // Never sorted: the operator's order is data.
    expect(projectSystems(workbench)).toEqual(["OpenForge", "DragonLock"]);
    expect(projectSystemsLabel(workbench)).toBe("OpenForge, DragonLock");
    expect(projectSystems(bare)).toEqual([]);
    // The ONE "holds none" string, asserted by codepoint: an empty string or a
    // "0" would each be a different claim about a project that has no systems.
    expect(projectSystemsLabel(bare)).toBe("\u2013");
    expect(NO_PROJECT_SYSTEMS).toBe("\u2013");
  });

  it("offers only the systems that occur, alphabetical, with the en dash last", () => {
    const projects = [
      makeProject({ id: "a", name: "A", systems: ["TerraTiles", "DragonLock"] }),
      makeProject({ id: "b", name: "B", systems: ["OpenForge"] }),
      makeProject({ id: "c", name: "C", systems: [] }),
    ];

    expect(systemFilterOptions(projects)).toEqual([
      "DragonLock",
      "OpenForge",
      "TerraTiles",
      NO_PROJECT_SYSTEMS,
    ]);
    // A library where every project holds a system invents no "none" option,
    // and a library with no systems at all offers only the absence.
    expect(systemFilterOptions([makeProject({ systems: ["OpenForge"] })])).toEqual([
      "OpenForge",
    ]);
    expect(systemFilterOptions([makeProject({ systems: [] })])).toEqual([NO_PROJECT_SYSTEMS]);
  });

  it("counts each option with the filter's own predicate, and none for the rest", () => {
    // No project holds two systems here, so the counts partition the library
    // exactly: the arithmetic the chips print is the arithmetic the grid holds.
    const projects = [
      makeProject({ id: "a", name: "A", systems: ["DragonLock"] }),
      makeProject({ id: "b", name: "B", systems: ["DragonLock"] }),
      makeProject({ id: "c", name: "C", systems: ["OpenForge"] }),
      makeProject({ id: "d", name: "D", systems: [] }),
      makeProject({ id: "e", name: "E", systems: [] }),
    ];

    const facet = systemFacetCounts(projects);

    expect(facet.total).toBe(5);
    expect(facet.none).toBe(2);
    expect(facet.counts).toEqual({ DragonLock: 2, OpenForge: 1 });
    for (const [value, count] of Object.entries(facet.counts)) {
      expect(count).toBe(
        filterProjects(projects, { ...NO_PROJECT_FILTERS, systems: value }).length,
      );
    }
    expect(facet.none).toBe(
      filterProjects(projects, { ...NO_PROJECT_FILTERS, systems: NO_PROJECT_SYSTEMS }).length,
    );
    expect(Object.values(facet.counts).reduce((sum, count) => sum + count, 0) + facet.none).toBe(
      facet.total,
    );
  });

  it("counts a project holding two systems in both, and in nothing else", () => {
    const both = makeProject({ id: "a", name: "Both", systems: ["DragonLock", "OpenForge"] });
    const tile = makeProject({ id: "b", name: "Tile", systems: ["TerraTiles"] });
    const bare = makeProject({ id: "c", name: "Bare", systems: [] });
    const projects = [both, tile, bare];

    const facet = systemFacetCounts(projects);

    // Multi-membership is the field's whole point: "how many hold this system"
    // is the only count that can agree with the filter beside it.
    expect(facet.counts).toEqual({ DragonLock: 1, OpenForge: 1, TerraTiles: 1 });
    expect(facet.none).toBe(1);
    expect(facet.total).toBe(3);
    // ... so the partition over-counts by exactly the extra memberships.
    expect(Object.values(facet.counts).reduce((sum, count) => sum + count, 0) + facet.none).toBe(
      4,
    );
    // Nothing is counted in an option it does not hold.
    for (const project of projects) {
      for (const option of systemFilterOptions(projects)) {
        const selected = filterProjects(projects, { ...NO_PROJECT_FILTERS, systems: option });
        const holdsIt =
          option === NO_PROJECT_SYSTEMS
            ? projectSystems(project).length === 0
            : projectSystems(project).includes(option);
        expect(selected.includes(project)).toBe(holdsIt);
      }
    }
  });

  it("matches a system name in the text query, case-insensitively", () => {
    const dragon = makeProject({ id: "a", name: "Hydra", systems: ["DragonLock"] });
    const other = makeProject({ id: "b", name: "Solo", systems: ["OpenForge"] });

    expect(filterProjects([dragon, other], { ...NO_PROJECT_FILTERS, query: "dragonlock" })).toEqual([
      dragon,
    ]);
    expect(filterProjects([dragon, other], { ...NO_PROJECT_FILTERS, query: "forge" })).toEqual([
      other,
    ]);
  });

  it("selects exactly the projects with no systems for the en dash option", () => {
    const bare = makeProject({ id: "a", name: "A", systems: [] });
    const held = makeProject({ id: "b", name: "B", systems: ["DragonLock"] });

    expect(
      filterProjects([bare, held], { ...NO_PROJECT_FILTERS, systems: NO_PROJECT_SYSTEMS }),
    ).toEqual([bare]);
    expect(filterProjects([bare, held], { ...NO_PROJECT_FILTERS, systems: "DragonLock" })).toEqual([
      held,
    ]);
    // A value nobody holds selects nobody rather than falling back to anything.
    expect(filterProjects([bare, held], { ...NO_PROJECT_FILTERS, systems: "OpenForge" })).toEqual(
      [],
    );
  });

  it("is an active filter and names itself when it matches nothing", () => {
    expect(hasActiveProjectFilters({ ...NO_PROJECT_FILTERS, systems: "DragonLock" })).toBe(true);
    expect(hasActiveProjectFilters({ ...NO_PROJECT_FILTERS, systems: NO_PROJECT_SYSTEMS })).toBe(
      true,
    );
    expect(
      projectEmptyTitle({ ...NO_PROJECT_FILTERS, systems: "DragonLock" }),
    ).toBe("No projects are compatible with “DragonLock”.");
    expect(
      projectEmptyTitle({ ...NO_PROJECT_FILTERS, systems: "DragonLock", query: "zzz" }),
    ).toBe("No projects match the current filters.");
  });
});
