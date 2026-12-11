import { describe, expect, it } from "vitest";

import type {
  VocabularyEvidence,
  VocabularyList,
  VocabularyRow,
  VocabularySignpost,
} from "../../lib/api/vocabulary";
import {
  bulkSummary,
  evidenceKindSentence,
  evidenceSentence,
  groupByStatus,
  impactSentence,
  selectAll,
  signpostHint,
  sortByHint,
  sortByImpact,
  sortByName,
  spellingCount,
  spellingSentence,
  toggle,
  visibleRows,
} from "./vocabularyRows";

function makeSignpost(overrides: Partial<VocabularySignpost> = {}): VocabularySignpost {
  return {
    points: 0,
    ends_with: null,
    starts_with: null,
    part_words: [],
    operator_words: [],
    category: false,
    ...overrides,
  };
}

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
    signpost: makeSignpost(),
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

describe("sortByHint", () => {
  it("puts the higher server score first, whatever the name looks like", () => {
    const rows = [
      makeRow({ id: 1, name: "Grimhollow Terrain", signpost: makeSignpost({ points: -3 }) }),
      makeRow({ id: 2, name: "Grimhollow Forge", signpost: makeSignpost({ points: 0 }) }),
      makeRow({ id: 3, name: "Kestrel Works", signpost: makeSignpost({ points: 2 }) }),
    ];

    expect(sortByHint(rows).map(row => row.name)).toEqual([
      "Kestrel Works",
      "Grimhollow Forge",
      "Grimhollow Terrain",
    ]);
  });

  it("breaks a points tie on the witness count", () => {
    const rows = [
      makeRow({ id: 1, name: "Grimhollow", witness_rows: 1 }),
      makeRow({ id: 2, name: "Kestrel Works", witness_rows: 9 }),
      makeRow({ id: 3, name: "MOTH Studios", witness_rows: 4 }),
    ];

    expect(sortByHint(rows).map(row => row.name)).toEqual([
      "Kestrel Works",
      "MOTH Studios",
      "Grimhollow",
    ]);
  });

  it("breaks the next tie on the fewest words, because the shorter name is the likelier maker", () => {
    const rows = [
      makeRow({ id: 1, name: "Grimhollow Terrain Works", witness_rows: 2 }),
      makeRow({ id: 2, name: "Kestrel Works", witness_rows: 2 }),
      makeRow({ id: 3, name: "Grimhollow", witness_rows: 2 }),
    ];

    expect(sortByHint(rows).map(row => row.name)).toEqual([
      "Grimhollow",
      "Kestrel Works",
      "Grimhollow Terrain Works",
    ]);
  });

  it("ends on the casefolded name, then the id, so the order is total", () => {
    const rows = [
      makeRow({ id: 4, name: "Quiet Name" }),
      makeRow({ id: 2, name: "Quiet Name" }),
      makeRow({ id: 3, name: "Kestrel Works" }),
      makeRow({ id: 1, name: "Grimhollow Forge" }),
    ];

    expect(sortByHint(rows).map(row => row.id)).toEqual([1, 3, 2, 4]);
  });

  it("does not reorder the caller's array", () => {
    const rows = [
      makeRow({ id: 1, signpost: makeSignpost({ points: -3 }) }),
      makeRow({ id: 2, signpost: makeSignpost({ points: 2 }) }),
    ];

    sortByHint(rows);

    expect(rows.map(row => row.id)).toEqual([1, 2]);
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

describe("spellingCount", () => {
  it("counts the canonical spelling and every alias beside it", () => {
    expect(spellingCount(makeRow())).toBe(1);
    expect(spellingCount(makeRow({ aliases: ["Moth Studio"] }))).toBe(2);
    expect(spellingCount(makeRow({ aliases: ["Moth Studio", "moth studio"] }))).toBe(3);
  });
});

describe("spellingSentence", () => {
  it("shows the bare canonical name when the row covers one spelling", () => {
    expect(spellingSentence(makeRow({ canonical_name: "Moth Studio" }))).toBe("Moth Studio");
  });

  it("names the count when the row covers two spellings", () => {
    const row = makeRow({ name: "Moth Studio", canonical_name: "Moth Studio", aliases: ["MOTH Studios"] });

    expect(spellingSentence(row)).toBe("Moth Studio (2 spellings)");
  });

  it("derives the label from the canonical name, not a folded twin", () => {
    // The alias is the canonical's case twin: it is still a second SPELLING,
    // and the label says so in the operator's words.
    const row = makeRow({ canonical_name: "MOTH Studios", aliases: ["Moth Studio"] });

    expect(spellingCount(row)).toBe(2);
    expect(spellingSentence(row)).toBe("MOTH Studios (2 spellings)");
  });
});

describe("signpostHint", () => {
  it("names the positive word a name ends in, with the server's points", () => {
    const row = makeRow({
      name: "Kestrel Works",
      signpost: makeSignpost({ points: 2, ends_with: "works" }),
    });

    expect(signpostHint(row)).toBe('ends in "works" (+2).');
  });

  it("names the part word that cost the name points, and never also claims an ending", () => {
    const row = makeRow({
      name: "Grimhollow Terrain",
      signpost: makeSignpost({
        points: -3,
        ends_with: "terrain",
        part_words: ["terrain"],
      }),
    });

    expect(signpostHint(row)).toBe("contains a part word (terrain) (-3).");
  });

  it("names a word the operator added to this library", () => {
    const row = makeRow({
      name: "Werkstatt",
      signpost: makeSignpost({ points: 2, operator_words: ["werkstatt"] }),
    });

    expect(signpostHint(row)).toBe("uses your own word (werkstatt) (+2).");
  });

  it("says a name made only of signpost words is a category, not a company", () => {
    const row = makeRow({
      name: "MOTH Studios",
      signpost: makeSignpost({ category: true }),
    });

    expect(signpostHint(row)).toBe(
      "only signpost words, so this names a category, not a company (0).",
    );
  });

  it("names the positive word a name starts with when it does not end in one", () => {
    const row = makeRow({
      name: "Grimhollow Forge",
      signpost: makeSignpost({ points: 2, starts_with: "grimhollow" }),
    });

    expect(signpostHint(row)).toBe('starts with "grimhollow" (+2).');
  });

  it("joins more than one reason with semicolons", () => {
    const row = makeRow({
      name: "Grimhollow Forge",
      signpost: makeSignpost({
        points: 2,
        ends_with: "works",
        operator_words: ["werkstatt"],
      }),
    });

    expect(signpostHint(row)).toBe('ends in "works"; uses your own word (werkstatt) (+2).');
  });

  it("says a row the server saw no signpost in has none", () => {
    expect(signpostHint(makeRow())).toBe("No signpost either way.");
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
