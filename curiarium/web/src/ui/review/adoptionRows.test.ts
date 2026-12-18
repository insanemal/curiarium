import { describe, expect, it } from "vitest";
import type { OperationExcluded, OperationGroup } from "../../lib/api/operations";
import type { AdoptionRow } from "../../lib/api/projects";
import {
  adoptDoorLabel,
  adoptPartialLine,
  adoptProjectFacts,
  adoptionFileSummary,
  batchAdoptLabel,
  batchPlanningLine,
  batchTotalLine,
  bulkAdoptLabel,
  sortAdoptionRows,
  unreadableFootnote,
} from "./adoptionRows";

/** One project's adopt row, in the shape the queue answers. */
function row(overrides: Partial<AdoptionRow> = {}): AdoptionRow {
  return {
    project_id: "p1",
    name: "Alpha",
    root: "Alpha",
    count: 3,
    sample: ["Alpha/a.stl", "Alpha/b.stl", "Alpha/c.stl"],
    ...overrides,
  };
}

describe("adoptDoorLabel", () => {
  it("is singular for one file and plural otherwise", () => {
    expect(adoptDoorLabel(0)).toBe("Add 0 files");
    expect(adoptDoorLabel(1)).toBe("Add 1 file");
    expect(adoptDoorLabel(2)).toBe("Add 2 files");
    expect(adoptDoorLabel(3)).toBe("Add 3 files");
  });
});

describe("bulkAdoptLabel", () => {
  it("is singular for one project and plural otherwise", () => {
    expect(bulkAdoptLabel(0)).toBe("Add files in 0 projects");
    expect(bulkAdoptLabel(1)).toBe("Add files in 1 project");
    expect(bulkAdoptLabel(2)).toBe("Add files in 2 projects");
    expect(bulkAdoptLabel(3)).toBe("Add files in 3 projects");
  });
});

describe("adoptionFileSummary", () => {
  it("counts the files waiting in singular and plural", () => {
    expect(adoptionFileSummary(0)).toBe("0 files waiting to be adopted");
    expect(adoptionFileSummary(1)).toBe("1 file waiting to be adopted");
    expect(adoptionFileSummary(2)).toBe("2 files waiting to be adopted");
    expect(adoptionFileSummary(12)).toBe("12 files waiting to be adopted");
  });
});

describe("sortAdoptionRows", () => {
  // Queue order is the server's: not alphabetical, so a no-op sort is visible.
  const queueOrder = [
    row({ project_id: "p3", name: "Zulu", root: "Zulu" }),
    row({ project_id: "p1", name: "Alpha", root: "Alpha" }),
    row({ project_id: "p2", name: "Mike", root: "Mike" }),
  ];

  it("sorts ascending by name on the raw key", () => {
    expect(sortAdoptionRows(queueOrder, "asc").map(row => row.name)).toEqual([
      "Alpha",
      "Mike",
      "Zulu",
    ]);
  });

  it("sorts descending by name", () => {
    expect(sortAdoptionRows(queueOrder, "desc").map(row => row.name)).toEqual([
      "Zulu",
      "Mike",
      "Alpha",
    ]);
  });

  it("breaks a name tie on the project id, and reverses the whole comparison", () => {
    // Two projects can share a display name, so the tie-break is the project id.
    // The direction multiplies the COMBINED comparison, so descending reverses
    // the ties too rather than leaving them in the queue's order.
    const tied = [
      row({ project_id: "p2", name: "Same", root: "Same" }),
      row({ project_id: "p1", name: "Same", root: "Same" }),
    ];

    expect(sortAdoptionRows(tied, "asc").map(row => row.project_id)).toEqual(["p1", "p2"]);
    expect(sortAdoptionRows(tied, "desc").map(row => row.project_id)).toEqual(["p2", "p1"]);
  });

  it("returns a new array and leaves the input queue order untouched", () => {
    const snapshot = queueOrder.map(row => row.project_id);
    const sorted = sortAdoptionRows(queueOrder, "asc");

    expect(sorted).not.toBe(queueOrder);
    expect(queueOrder.map(row => row.project_id)).toEqual(snapshot);
    expect(snapshot).toEqual(["p3", "p1", "p2"]);
    expect(sortAdoptionRows(queueOrder, "asc")).toEqual(sorted);
  });
});

describe("batchAdoptLabel", () => {
  it("names the files and the projects the batch will add, with 'all' past one file", () => {
    expect(batchAdoptLabel(47, 6)).toBe("Add all 47 files to 6 projects");
    expect(batchAdoptLabel(1, 1)).toBe("Add 1 file to 1 project");
    expect(batchAdoptLabel(1, 2)).toBe("Add 1 file to 2 projects");
    expect(batchAdoptLabel(3, 1)).toBe("Add all 3 files to 1 project");
  });
});

describe("batchTotalLine", () => {
  it("states the files and the projects the batch will add", () => {
    expect(batchTotalLine(47, 6, 0)).toBe("Adding 47 files to 6 projects");
  });

  it("appends the one project that cannot be added", () => {
    expect(batchTotalLine(12, 2, 1)).toBe(
      "Adding 12 files to 2 projects; 1 project cannot be added",
    );
  });

  it("appends the projects that cannot be added, in the plural", () => {
    expect(batchTotalLine(12, 2, 2)).toBe(
      "Adding 12 files to 2 projects; 2 projects cannot be added",
    );
  });

  it("says nothing can be added when no project can", () => {
    expect(batchTotalLine(0, 0, 3)).toBe("Nothing can be added");
  });
});

describe("batchPlanningLine", () => {
  it("reads one plan per project, singular and plural", () => {
    expect(batchPlanningLine(6)).toBe("Reading the plans for 6 projects");
    expect(batchPlanningLine(1)).toBe("Reading the plan for 1 project");
  });
});

describe("adoptProjectFacts", () => {
  function group(name: string, members: number): OperationGroup {
    return { name, members, models: members };
  }

  function excluded(entry: Partial<OperationExcluded> & { reason: string }): OperationExcluded {
    return { path: "Alpha/x.stl", ...entry };
  }

  it("names the label, the named groups and the loose root bucket", () => {
    const facts = adoptProjectFacts("Add 12 files in 2 groups", {
      groups: [group("Core", 5), group("Scans", 4), group("", 3)],
      excluded: [],
    });
    expect(facts).toBe("Add 12 files in 2 groups - Core 5, Scans 4, loose files 3");
  });

  it("names one exclusion reason with no count when it is the only reason", () => {
    const facts = adoptProjectFacts("Add 5 files in 1 group", {
      groups: [group("Core", 5)],
      excluded: [excluded({ reason: "this group is excluded from the project", count: 2 })],
    });
    expect(facts).toBe(
      "Add 5 files in 1 group - Core 5; 2 files left out - this group is excluded from the project",
    );
  });

  it("counts each distinct reason in files when more than one reason is named", () => {
    const facts = adoptProjectFacts("Add 5 files in 1 group", {
      groups: [group("Core", 5)],
      excluded: [
        excluded({ path: "a", reason: "this group is excluded from the project", count: 2 }),
        excluded({ path: "b", reason: "not registered in the library", count: 1 }),
        excluded({ path: "c", reason: "this group is excluded from the project", count: 1 }),
      ],
    });
    expect(facts).toBe(
      "Add 5 files in 1 group - Core 5; 4 files left out - this group is excluded from the project (3), not registered in the library (1)",
    );
  });

  it("prints only the label when there are no groups and nothing left out", () => {
    expect(adoptProjectFacts("Add 3 files", { groups: [], excluded: [] })).toBe("Add 3 files");
  });

  it("counts an exclusion from its `count`", () => {
    expect(
      adoptProjectFacts("Add 5 files in 1 group", {
        groups: [group("Core", 5)],
        excluded: [excluded({ reason: "not registered in the library", count: 4 })],
      }),
    ).toBe("Add 5 files in 1 group - Core 5; 4 files left out - not registered in the library");
  });

  it("counts an exclusion from its `paths` when it carries no `count`", () => {
    expect(
      adoptProjectFacts("Add 5 files in 1 group", {
        groups: [group("Core", 5)],
        excluded: [
          excluded({ reason: "not registered in the library", paths: ["a", "b", "c"] }),
        ],
      }),
    ).toBe("Add 5 files in 1 group - Core 5; 3 files left out - not registered in the library");
  });

  it("counts an exclusion as one file when it carries neither `count` nor `paths`", () => {
    expect(
      adoptProjectFacts("Add 5 files in 1 group", {
        groups: [group("Core", 5)],
        excluded: [excluded({ reason: "not registered in the library" })],
      }),
    ).toBe("Add 5 files in 1 group - Core 5; 1 file left out - not registered in the library");
  });
});

describe("adoptPartialLine", () => {
  it("says nothing ran when every project failed to queue", () => {
    expect(adoptPartialLine(3, 3)).toBe("No project was queued; nothing ran.");
  });

  it("says the rest still ran when some projects failed to queue", () => {
    expect(adoptPartialLine(1, 3)).toBe(
      "1 project did not queue; the rest still ran. Nothing is rolled back.",
    );
    expect(adoptPartialLine(2, 3)).toBe(
      "2 projects did not queue; the rest still ran. Nothing is rolled back.",
    );
  });
});

describe("unreadableFootnote", () => {
  it("is null when no project's folder is unmeasurable", () => {
    expect(unreadableFootnote(0)).toBeNull();
  });

  it("is singular for one project", () => {
    expect(unreadableFootnote(1)).toBe("1 project's folder cannot be measured");
  });

  it("is plural for more than one project", () => {
    expect(unreadableFootnote(2)).toBe("2 projects' folders cannot be measured");
    expect(unreadableFootnote(3)).toBe("3 projects' folders cannot be measured");
  });
});
