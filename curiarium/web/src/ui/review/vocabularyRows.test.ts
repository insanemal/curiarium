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
  evidenceSourceSentence,
  groupByStatus,
  impactMeasuredSentence,
  impactSentence,
  rangeLine,
  selectAll,
  signpostHint,
  spellingCount,
  spellingSentence,
  staleNotice,
  staleReasonWords,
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
    rank_points: 0,
    impact: { kind: "maker", name, rows: 0, moves: 0, bytes: 0, computed_at: null, stale: false },
    signpost: makeSignpost(),
    ...overrides,
  };
}

function withImpact(moves: number, rows = 0, bytes = 0): VocabularyRow["impact"] {
  return {
    kind: "maker",
    name: "Grimhollow Forge",
    rows,
    moves,
    bytes,
    computed_at: null,
    stale: false,
  };
}

function makeList(overrides: Partial<VocabularyList> = {}): VocabularyList {
  return {
    revision: "r1",
    makers: [],
    systems: [],
    counts: { suggested: 0, confirmed: 0, rejected: 0 },
    limit: 100,
    offset: 0,
    totals: { makers: 0, systems: 0 },
    kind_counts: {
      maker: { suggested: 0, confirmed: 0, rejected: 0 },
      system: { suggested: 0, confirmed: 0, rejected: 0 },
    },
    impact: { as_of: null, stale: false, stale_reasons: [], computed: 0, total: 0, pending: 0 },
    rank: { stamp: "abc123", computed: 0 },
    ...overrides,
  };
}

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

  it.each<[string, VocabularyEvidence, string]>([
    [
      "documented",
      { kind: "document", where: "terms.pdf p2", detail: "", source: "documented" },
      "a document that names the maker",
    ],
    [
      "documented handle",
      { kind: "handle", where: "@aHandle", detail: "", source: "documented" },
      "a handle a document states",
    ],
    [
      "container of five child folders",
      { kind: "folder", where: "Arid Hills Gaming", detail: "", source: "container", projects: 5 },
      "a container of 5 drop-shaped folders",
    ],
    [
      "container without a child count",
      { kind: "folder", where: "Arid Hills Gaming", detail: "", source: "container" },
      "a container of drop-shaped folders",
    ],
    [
      "legacy ancestor one",
      { kind: "folder", where: "Vendor Name", detail: "", source: "ancestor", projects: 1 },
      "an ancestor folder of 1 project",
    ],
    [
      "legacy ancestor many",
      { kind: "folder", where: "Vendor Name", detail: "", source: "ancestor", projects: 5 },
      "an ancestor folder of 5 projects",
    ],
    [
      "legacy ancestor unknown count",
      { kind: "folder", where: "Vendor Name", detail: "", source: "ancestor" },
      "a folder above the projects",
    ],
    [
      "sibling",
      { kind: "folder", where: "the library root", detail: "", source: "sibling", projects: 3 },
      "3 project names share this",
    ],
    [
      "sibling without corroboration",
      { kind: "folder", where: "the library root", detail: "", source: "sibling" },
      "a project name",
    ],
    [
      "tree",
      { kind: "folder", where: "Vendor Name", detail: "", source: "tree" },
      "a project folder's own name",
    ],
  ])("words a %s witness's source as one phrase", (_label, evidence, expected) => {
    expect(evidenceSourceSentence(evidence)).toBe(expected);
  });

  it("says nothing when the engine knows no project topology", () => {
    // `name` is the engine's answer for a library that names no project (a fresh
    // install): no project rule admitted the row, so no project sentence describes it.
    const evidence: VocabularyEvidence = {
      kind: "folder", where: "Models/Forge", detail: "", source: "name",
    };
    expect(evidenceSourceSentence(evidence)).toBe("");
    expect(evidenceSentence(makeRow({ evidence: [evidence] }))).toBe(
      "Evidence: a folder name: Models/Forge.",
    );
  });

  it("says nothing about the source of a row stored before the field existed", () => {
    // `source` is optional on purpose: a row queued by an older build carries no
    // reason, and guessing "tree" for it would be the screen inventing evidence.
    const evidence: VocabularyEvidence = { kind: "folder", where: "Models/Forge", detail: "" };
    expect(evidenceSourceSentence(evidence)).toBe("");
    expect(
      evidenceSentence(makeRow({ evidence: [evidence] })),
    ).toBe("Evidence: a folder name: Models/Forge.");
  });

  it("joins the source and the kind when a row knows both", () => {
    const row = makeRow({
      evidence: [
        { kind: "folder", where: "Vendor Name", detail: "", source: "ancestor", projects: 4 },
        { kind: "handle", where: "@aHandle", detail: "", source: "documented" },
      ],
    });
    expect(evidenceSentence(row)).toBe(
      "Evidence: an ancestor folder of 4 projects (a folder name: Vendor Name); " +
        "a handle a document states (a provider handle: @aHandle).",
    );
  });

  it("words a container-admitted row by its child-folder count", () => {
    // The queue admits a folder by how many of its child folders hold a model, so the
    // count beside the phrase is child FOLDERS and never project roots.
    const row = makeRow({
      evidence: [
        { kind: "folder", where: "Arid Hills Gaming", detail: "", source: "container", projects: 5 },
      ],
    });
    expect(evidenceSentence(row)).toBe(
      "Evidence: a container of 5 drop-shaped folders (a folder name: Arid Hills Gaming).",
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
  it("reads the named kind and keeps the server's order", () => {
    const list = makeList({
      makers: [makeRow({ id: 1 }), makeRow({ id: 2 })],
      systems: [makeRow({ id: 3, kind: "system" })],
    });

    expect(visibleRows(list, "maker").map(row => row.id)).toEqual([1, 2]);
    expect(visibleRows(list, "system").map(row => row.id)).toEqual([3]);
  });

  it("does not drop a row whose status differs from the filter", () => {
    // The route filtered in SQL before serving this page, so a row of another
    // status here is a row the PAGER counted - hiding it would print "Showing 1–3
    // of 412" above a table of one row, and the operator would page to the end of
    // a queue they cannot see. The status is not an argument any more, so this
    // filter cannot come back by accident.
    const list = makeList({
      makers: [
        makeRow({ id: 1, status: "suggested" }),
        makeRow({ id: 2, status: "confirmed" }),
        makeRow({ id: 3, status: "rejected" }),
      ],
      totals: { makers: 3, systems: 0 },
    });

    expect(visibleRows(list, "maker").map(row => row.id)).toEqual([1, 2, 3]);
    expect(rangeLine(list, "maker").text).toBe("Showing 1\u20133 of 3");
  });
});

describe("rangeLine", () => {
  it("states the range the page actually holds, out of the server's total", () => {
    const list = makeList({
      makers: [makeRow({ id: 1 }), makeRow({ id: 2 })],
      offset: 100,
      totals: { makers: 1283, systems: 0 },
    });

    expect(rangeLine(list, "maker")).toEqual({ text: "Showing 101\u2013102 of 1283" });
  });

  it("counts the served kind only, never both kinds' totals", () => {
    const list = makeList({
      systems: [makeRow({ id: 9, kind: "system" })],
      totals: { makers: 900, systems: 4 },
    });

    expect(rangeLine(list, "system").text).toBe("Showing 1\u20131 of 4");
  });

  it("says No entries when the filtered total is zero", () => {
    // "0–0 of 0" claims a range the table does not have.
    expect(rangeLine(makeList({ totals: { makers: 0, systems: 0 } }), "maker")).toEqual({
      text: "No entries",
    });
  });

  it("is an en dash with a reason when the page holds no rows but the total is not zero", () => {
    const list = makeList({ offset: 400, totals: { makers: 12, systems: 0 } });

    expect(rangeLine(list, "maker")).toEqual({
      text: "\u2013",
      title: "This page of the queue holds no rows.",
    });
  });

  it("is an en dash with a reason before the queue has loaded", () => {
    expect(rangeLine(null, "maker")).toEqual({
      text: "\u2013",
      title: "The range is unknown until the queue loads.",
    });
  });
});

describe("staleNotice", () => {
  const neverMeasured = makeList({
    impact: {
      as_of: null,
      stale: true,
      stale_reasons: ["never-computed"],
      computed: 0,
      total: 12,
      pending: 12,
    },
  });

  it("says a fresh library has never been measured, and when it will be", () => {
    expect(staleNotice(neverMeasured)).toBe(
      "What confirming each name would move has not been measured yet on this library; " +
        "it is measured after the next suggestion run.",
    );
  });

  it("dates a stale queue from the envelope's as_of", () => {
    const list = makeList({
      impact: {
        as_of: "2026-01-02T03:04:05Z",
        stale: true,
        stale_reasons: ["vocabulary-changed"],
        computed: 4,
        total: 4,
        pending: 0,
      },
    });

    expect(staleNotice(list)).toBe(
      "What confirming each name would move was last computed at 2026-01-02T03:04:05Z; " +
        "it refreshes after the next suggestion run.",
    );
  });

  it("falls back to the oldest measurement on the page while as_of is null", () => {
    // A part-measured library sends `as_of: null`, so the sentence quotes the
    // oldest stamp the rows in front of the operator actually carry.
    const list = makeList({
      makers: [
        makeRow({
          id: 1,
          impact: {
            ...withImpact(1, 1, 10),
            computed_at: "2026-02-01T00:00:00Z",
            stale: true,
          },
        }),
        makeRow({
          id: 2,
          impact: {
            ...withImpact(1, 1, 10),
            computed_at: "2026-01-01T00:00:00Z",
            stale: true,
          },
        }),
      ],
      impact: {
        as_of: null,
        stale: true,
        stale_reasons: ["facts-changed"],
        computed: 2,
        total: 5,
        pending: 3,
      },
    });

    expect(staleNotice(list)).toContain("was last computed at 2026-01-01T00:00:00Z");
  });

  it("says nothing when the stored numbers still hold", () => {
    expect(
      staleNotice(
        makeList({
          impact: {
            as_of: "2026-01-02T03:04:05Z",
            stale: false,
            stale_reasons: [],
            computed: 4,
            total: 4,
            pending: 0,
          },
        }),
      ),
    ).toBeNull();
  });

  it("keeps the reason words out of the sentence and puts them in the title", () => {
    // One line the operator reads, the why one hover away.
    const sentence = staleNotice(neverMeasured) ?? "";
    expect(sentence).not.toContain("never-computed");
    expect(staleReasonWords(neverMeasured.impact.stale_reasons)).toBe(
      "Why the numbers are not current: nothing has been measured yet.",
    );
    expect(staleReasonWords(["vocabulary-changed", "facts-changed"])).toBe(
      "Why the numbers are not current: the maker vocabulary changed; " +
        "the library's cached facts changed.",
    );
    // An unknown code is shown as itself rather than dropped: a new server reason
    // must be visible here, not silently missing.
    expect(staleReasonWords(["gadget-changed"])).toContain("gadget-changed");
  });
});

describe("impactMeasuredSentence", () => {
  it("says nothing about a current measurement", () => {
    const row = makeRow({
      impact: {
        ...withImpact(2, 1, 10),
        computed_at: "2026-01-02T03:04:05Z",
        stale: false,
      },
    });

    expect(impactMeasuredSentence(row)).toBeNull();
  });

  it("names a never-measured row rather than dating a measurement nobody took", () => {
    expect(impactMeasuredSentence(makeRow())).toBe(
      "Not measured yet: the next suggestion run measures this name.",
    );
  });

  it("dates a stale row's last measurement", () => {
    const row = makeRow({
      impact: {
        ...withImpact(2, 1, 10),
        computed_at: "2026-01-02T03:04:05Z",
        stale: true,
      },
    });

    expect(impactMeasuredSentence(row)).toContain("Last measured ");
    expect(impactMeasuredSentence(row)).toContain("not current");
  });
});
