import { describe, expect, it } from "vitest";
import type { PlacementCounts, PlacementRow } from "../../lib/api/projects";
import {
  blockedSentence,
  bulkMoveLabel,
  confirmMakerLabel,
  moveLabel,
  placementEmptyWhy,
  selectAllState,
  sortPlacementRows,
  tickedPaths,
} from "./placementRows";

/** A row in the shape the Projects-to-move queue answers. */
function row(overrides: Partial<PlacementRow> = {}): PlacementRow {
  return {
    path: "Arcane Guild/dragon.stl",
    name: "dragon.stl",
    project_id: "p1",
    proposed: "Arcane Guild/Models",
    maker: "Arcane Guild",
    rule: "maker-folder",
    import_area: false,
    blocked: null,
    ...overrides,
  };
}

/** A count bundle with only the buckets a case cares about filled in. */
function counts(overrides: Partial<PlacementCounts> = {}): PlacementCounts {
  return {
    moves: 0,
    blocked: 0,
    decided: 0,
    in_place: 0,
    never_measured: 0,
    not_candidate: 0,
    unreadable: 0,
    ...overrides,
  };
}

describe("blockedSentence", () => {
  it("quotes the path and the maker the way the planner's refusal does", () => {
    const blocked = row({
      path: "Unsorted/statue.stl",
      maker: "Arcane Guild",
      proposed: "Arcane Guild/Models",
      blocked: { maker: "Arcane Guild", href: "/review/vocabulary" },
    });

    expect(blockedSentence(blocked)).toBe(
      '"Unsorted/statue.stl" would be moved under "Arcane Guild" if "Arcane Guild" were ' +
        "confirmed, but it is only a suggestion, so nothing moves.",
    );
  });

  it("falls back to the row's own maker when no blocker is attached", () => {
    const blocked = row({ path: "Unsorted/statue.stl", maker: "Arcane Guild", blocked: null });

    expect(blockedSentence(blocked)).toContain('would be moved under "Arcane Guild"');
  });
});

describe("moveLabel", () => {
  it("names the import area a row would move out of", () => {
    const inside = row({ name: "statue.stl", import_area: true });

    expect(moveLabel(inside, "Downloads/Import")).toBe("Move 'statue.stl' out of 'Downloads/Import'");
  });

  it("names the maker folder a row would move under", () => {
    const underMaker = row({ name: "dragon.stl", proposed: "Arcane Guild/dragon.stl" });

    expect(moveLabel(underMaker, "Downloads/Import")).toBe("Move 'dragon.stl' under 'Arcane Guild'");
  });

  it("names the nested parent up to its last slash", () => {
    const nested = row({ name: "dragon.stl", proposed: "Artisan Guild/Sub/dragon.stl" });

    expect(moveLabel(nested, "Downloads/Import")).toBe("Move 'dragon.stl' under 'Artisan Guild/Sub'");
  });

  it("offers the top level when the proposal has no parent folder", () => {
    expect(moveLabel(row({ name: "dragon.stl", proposed: "" }), "Downloads/Import")).toBe(
      "Move 'dragon.stl' to the top level",
    );
    expect(moveLabel(row({ name: "dragon.stl", proposed: null }), "Downloads/Import")).toBe(
      "Move 'dragon.stl' to the top level",
    );
  });

  it("answers the destination form for a blocked row too", () => {
    // A blocked row never renders this label (the caller shows `blockedSentence`
    // instead), but the function still answers a destination rather than throwing.
    const blocked = row({
      name: "statue.stl",
      proposed: "Arcane Guild/statue.stl",
      blocked: { maker: "Arcane Guild", href: "/review/vocabulary" },
    });

    expect(moveLabel(blocked, "Downloads/Import")).toBe("Move 'statue.stl' under 'Arcane Guild'");
  });
});

describe("confirmMakerLabel", () => {
  it("names the maker the contributor has to confirm", () => {
    expect(confirmMakerLabel("Arcane Guild")).toBe("Confirm 'Arcane Guild' first");
  });
});

describe("bulkMoveLabel", () => {
  it("is singular for one project and plural otherwise", () => {
    expect(bulkMoveLabel(1)).toBe("Move 1 project");
    expect(bulkMoveLabel(2)).toBe("Move 2 projects");
    expect(bulkMoveLabel(0)).toBe("Move 0 projects");
  });
});

describe("selectAllState", () => {
  const shown = [row({ path: "a" }), row({ path: "b" })];

  it("is none when nothing shown is ticked", () => {
    expect(selectAllState(shown, new Set())).toBe("none");
    // A tick on a row that is no longer shown does not count.
    expect(selectAllState(shown, new Set(["gone"]))).toBe("none");
    expect(selectAllState([], new Set(["a"]))).toBe("none");
  });

  it("is some when only part of the shown rows is ticked", () => {
    expect(selectAllState(shown, new Set(["a"]))).toBe("some");
  });

  it("is all when every shown row is ticked, stale ticks aside", () => {
    expect(selectAllState(shown, new Set(["a", "b"]))).toBe("all");
    expect(selectAllState(shown, new Set(["a", "b", "gone"]))).toBe("all");
  });
});

describe("tickedPaths", () => {
  const shown = [row({ path: "b" }), row({ path: "a" }), row({ path: "c" })];

  it("keeps the queue's own row order, not the tick order", () => {
    expect(tickedPaths(shown, new Set(["c", "b"]))).toEqual(["b", "c"]);
  });

  it("drops a ticked path a refresh no longer shows", () => {
    expect(tickedPaths(shown, new Set(["a", "stale"]))).toEqual(["a"]);
  });

  it("answers an empty list when nothing is ticked", () => {
    expect(tickedPaths(shown, new Set())).toEqual([]);
  });
});

describe("sortPlacementRows", () => {
  // Queue order is the server's: not alphabetical, so a no-op sort is visible.
  const queueOrder = [
    row({ path: "Zulu/z.stl", name: "Zulu" }),
    row({ path: "Alpha/a.stl", name: "Alpha" }),
    row({ path: "Mike/m.stl", name: "Mike" }),
  ];

  it("sorts ascending by name on the raw key", () => {
    expect(sortPlacementRows(queueOrder, "asc").map(row => row.name)).toEqual([
      "Alpha",
      "Mike",
      "Zulu",
    ]);
  });

  it("sorts descending by name", () => {
    expect(sortPlacementRows(queueOrder, "desc").map(row => row.name)).toEqual([
      "Zulu",
      "Mike",
      "Alpha",
    ]);
  });

  it("breaks a name tie on the path, and reverses the whole comparison", () => {
    // Two rows can carry the same display name (one folder name, two roots), so
    // the tie-break is the path. The direction multiplies the COMBINED comparison,
    // so descending reverses the ties too - a stable sort on a reversed array
    // would leave them ascending and make the order depend on the queue's.
    const tied = [
      row({ path: "b/same.stl", name: "same" }),
      row({ path: "a/same.stl", name: "same" }),
    ];

    expect(sortPlacementRows(tied, "asc").map(row => row.path)).toEqual([
      "a/same.stl",
      "b/same.stl",
    ]);
    expect(sortPlacementRows(tied, "desc").map(row => row.path)).toEqual([
      "b/same.stl",
      "a/same.stl",
    ]);
  });

  it("returns a new array and leaves the input queue order untouched", () => {
    const snapshot = queueOrder.map(row => row.path);
    const sorted = sortPlacementRows(queueOrder, "asc");

    expect(sorted).not.toBe(queueOrder);
    expect(queueOrder.map(row => row.path)).toEqual(snapshot);
    expect(snapshot).toEqual(["Zulu/z.stl", "Alpha/a.stl", "Mike/m.stl"]);
    // A copy of the rows, not the same references re-ordered in place.
    expect(sortPlacementRows(queueOrder, "asc")).toEqual(sorted);
  });
});

describe("placementEmptyWhy", () => {
  it("says never-measured for an empty cache", () => {
    expect(placementEmptyWhy(counts())).toBe("never-measured");
  });

  it("says never-measured when the cache holds only rows nothing has read yet", () => {
    expect(placementEmptyWhy(counts({ never_measured: 4 }))).toBe("never-measured");
  });

  it("says nothing-to-move when the cache holds only refusals", () => {
    expect(placementEmptyWhy(counts({ not_candidate: 3 }))).toBe("nothing-to-move");
  });

  it("says nothing-to-move when every decided row is already in place", () => {
    expect(placementEmptyWhy(counts({ decided: 3, in_place: 3 }))).toBe("nothing-to-move");
  });

  it("says nothing-to-move for a mix of evidence with nothing waiting", () => {
    expect(placementEmptyWhy(counts({ decided: 2, in_place: 2, not_candidate: 1 }))).toBe(
      "nothing-to-move",
    );
    expect(placementEmptyWhy(counts({ unreadable: 1 }))).toBe("nothing-to-move");
  });
});
