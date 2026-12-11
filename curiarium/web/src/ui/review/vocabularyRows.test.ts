import { describe, expect, it } from "vitest";

import type {
  VocabularyEvidence,
  VocabularyList,
  VocabularyRow,
} from "../../lib/api/vocabulary";
import {
  bulkSummary,
  evidenceKindSentence,
  evidenceSentence,
  groupByStatus,
  impactSentence,
  selectAll,
  sortByImpact,
  sortByName,
  toggle,
  visibleRows,
} from "./vocabularyRows";

function makeRow(overrides: Partial<VocabularyRow> = {}): VocabularyRow {
  const name = overrides.name ?? "Grimhollow Forge";
  return {
    id: 1,
    kind: "maker",
    name,
    canonical_name: name,
    aliases: [],
    status: "suggested",
    evidence: [],
    witness_rows: 0,
    maker: null,
    decided_by: null,
    decided_at: null,
    impact: { kind: "maker", name, rows: 0, moves: 0, bytes: 0 },
    ...overrides,
  };
}

function withImpact(moves: number, rows = 0, bytes = 0): VocabularyRow["impact"] {
  return { kind: "maker", name: "Grimhollow Forge", rows, moves, bytes };
}

function makeList(overrides: Partial<VocabularyList> = {}): VocabularyList {
  return {
    revision: "r1",
    makers: [],
    systems: [],
    counts: { suggested: 0, confirmed: 0, rejected: 0 },
    ...overrides,
  };
}

describe("sortByImpact", () => {
  it("puts the name that would move the most rows first", () => {
    const rows = [
      makeRow({ id: 1, name: "Alpha", impact: withImpact(0) }),
      makeRow({ id: 2, name: "Zulu", impact: withImpact(400) }),
      makeRow({ id: 3, name: "Mike", impact: withImpact(7) }),
    ];

    expect(sortByImpact(rows).map(row => row.name)).toEqual(["Zulu", "Mike", "Alpha"]);
  });

  it("breaks a moves tie on rows, then bytes, then the casefolded name", () => {
    const rows = [
      makeRow({ id: 1, name: "b", impact: withImpact(1, 2, 100) }),
      makeRow({ id: 2, name: "A", impact: withImpact(1, 2, 100) }),
      makeRow({ id: 3, name: "c", impact: withImpact(1, 2, 900) }),
      makeRow({ id: 4, name: "d", impact: withImpact(1, 5, 1) }),
    ];

    expect(sortByImpact(rows).map(row => row.name)).toEqual(["d", "c", "A", "b"]);
  });

  it("does not reorder the caller's array", () => {
    const rows = [makeRow({ id: 1, impact: withImpact(0) }), makeRow({ id: 2, impact: withImpact(5) })];

    sortByImpact(rows);

    expect(rows.map(row => row.id)).toEqual([1, 2]);
  });
});

describe("sortByName", () => {
  it("orders alphabetically, casefolded, with the id as the last tie-break", () => {
    const rows = [
      makeRow({ id: 3, name: "zeta" }),
      makeRow({ id: 2, name: "Alpha" }),
      makeRow({ id: 1, name: "beta" }),
      makeRow({ id: 4, name: "Alpha" }),
    ];

    expect(sortByName(rows).map(row => row.id)).toEqual([2, 4, 1, 3]);
  });
});

describe("impactSentence", () => {
  it("states what confirming the name would propose and move", () => {
    const row = makeRow({ impact: withImpact(1, 3, 13_000_000) });

    expect(impactSentence(row)).toBe(
      "Confirming Grimhollow Forge would propose 3 rows and move 1 (12.4 MB).",
    );
  });

  it("uses the singular row noun for exactly one witness row", () => {
    const row = makeRow({ impact: withImpact(2, 1, 1024) });

    expect(impactSentence(row)).toBe(
      "Confirming Grimhollow Forge would propose 1 row and move 2 (1.0 KB).",
    );
  });

  it("says a name that would change nothing changes nothing", () => {
    expect(impactSentence(makeRow())).toBe("Confirming Grimhollow Forge would change nothing.");
  });
});

describe("evidence sentences", () => {
  it.each<[VocabularyEvidence["kind"], string]>([
    ["document", "a document inside an archive: Models/Forge/readme.txt"],
    ["folder", "a folder name: Models/Forge"],
    ["handle", "a provider handle: @grimhollow"],
    ["name", "a name the library scan saw: Grimhollow Forge"],
    ["operator", "you typed this: Grimhollow Forge"],
  ])("words a %s witness as one phrase", (kind, expected) => {
    expect(evidenceKindSentence({ kind, where: expected.split(": ")[1], detail: "" })).toBe(
      expected,
    );
  });

  it("joins every witness into one sentence", () => {
    const row = makeRow({
      evidence: [
        { kind: "folder", where: "Models/Forge", detail: "" },
        { kind: "document", where: "readme.txt", detail: "" },
      ],
    });

    expect(evidenceSentence(row)).toBe(
      "Evidence: a folder name: Models/Forge; a document inside an archive: readme.txt.",
    );
  });

  it("says so when a row has no recorded evidence", () => {
    expect(evidenceSentence(makeRow())).toBe("No evidence recorded.");
  });

  it("names the library root when a stored witness carries a blank path", () => {
    // The service says "the library root" itself now, but a row stored before it
    // did carries ""; `a folder name: ` with nothing after it tells the operator
    // nothing, so the copy fills the place in rather than trailing off.
    expect(evidenceSentence(makeRow({ evidence: [{ kind: "folder", where: "", detail: "" }] }))).toBe(
      "Evidence: a folder name: the library root.",
    );
    // Whitespace is the same absence.
    expect(
      evidenceKindSentence({ kind: "document", where: "   ", detail: "" }),
    ).toBe("a document inside an archive: the library root");
  });
});

describe("groupByStatus", () => {
  it("partitions the rows and keeps their order", () => {
    const rows = [
      makeRow({ id: 1, status: "suggested" }),
      makeRow({ id: 2, status: "confirmed" }),
      makeRow({ id: 3, status: "suggested" }),
    ];

    const groups = groupByStatus(rows);

    expect(groups.suggested.map(row => row.id)).toEqual([1, 3]);
    expect(groups.confirmed.map(row => row.id)).toEqual([2]);
    expect(groups.rejected).toEqual([]);
  });
});

describe("selection", () => {
  const rows = [makeRow({ id: 1 }), makeRow({ id: 2 }), makeRow({ id: 3 })];

  it("adds every shown row when the selection is incomplete", () => {
    expect(selectAll(rows, [2])).toEqual([2, 1, 3]);
  });

  it("removes every shown row when all of them are selected", () => {
    expect(selectAll(rows, [1, 2, 3, 4])).toEqual([4]);
  });

  it("leaves a selection untouched by an empty list", () => {
    expect(selectAll([], [1, 2])).toEqual([1, 2]);
  });

  it("toggles one id in and out", () => {
    expect(toggle([1, 2], 3)).toEqual([1, 2, 3]);
    expect(toggle([1, 2, 3], 2)).toEqual([1, 3]);
  });

  it("totals the selected rows, moves and bytes", () => {
    const measured = [
      makeRow({ id: 1, impact: withImpact(5, 2, 1000) }),
      makeRow({ id: 2, impact: withImpact(0, 0, 0) }),
      makeRow({ id: 3, impact: withImpact(7, 3, 2048) }),
    ];

    expect(bulkSummary(measured, [1, 3, 99])).toEqual({ rows: 2, moves: 12, bytes: 3048 });
  });
});

describe("visibleRows", () => {
  it("reads the named kind and filters by status", () => {
    const list = makeList({
      makers: [makeRow({ id: 1, status: "suggested" }), makeRow({ id: 2, status: "confirmed" })],
      systems: [makeRow({ id: 3, kind: "system", status: "suggested" })],
    });

    expect(visibleRows(list, "maker", "suggested").map(row => row.id)).toEqual([1]);
    expect(visibleRows(list, "maker", "confirmed").map(row => row.id)).toEqual([2]);
    expect(visibleRows(list, "system", "suggested").map(row => row.id)).toEqual([3]);
    expect(visibleRows(list, "system", "rejected")).toEqual([]);
  });
});
