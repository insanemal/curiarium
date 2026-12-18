import { describe, expect, it } from "vitest";
import type { AdoptionRow } from "../../lib/api/projects";
import {
  adoptDoorLabel,
  adoptionFileSummary,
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
