import { describe, expect, it } from "vitest";

import type {
  VocabularyAddListInvalid,
  VocabularyAddListReport,
  VocabularyDecisionResult,
  VocabularyEvidence,
  VocabularyList,
  VocabularyRow,
  VocabularySignpost,
  VocabularyStatus,
} from "../../lib/api/vocabulary";
import {
  ADD_LIST_MAX_LINES,
  MERGE_OWN_NAME_REASON,
  MERGE_SHOWN_LIMIT,
  NAME_MAX_LENGTH,
  addListCountsLine,
  addListInvalidLine,
  addListRefusalReason,
  bulkSummary,
  evidenceKindSentence,
  evidenceSentence,
  evidenceSourceSentence,
  groupByStatus,
  impactMeasuredSentence,
  impactSentence,
  lastBatchAfter,
  mergeAbsorbed,
  mergeAliases,
  mergeCandidates,
  mergeFiltered,
  mergeListingSentence,
  mergeOutcome,
  mergeOwnName,
  mergeSaveReason,
  mergeShownNote,
  mergeSurvivor,
  pasteLines,
  rangeLine,
  resolveMergeTarget,
  selectAll,
  signpostHint,
  spellingCount,
  spellingSentence,
  staleNotice,
  staleReasonWords,
  toggle,
  unknownTargetSentence,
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
      "container of five drops",
      { kind: "folder", where: "Arid Hills Gaming", detail: "", source: "container", projects: 5 },
      "a container of 5 drops - folders or archives",
    ],
    [
      "container without a drop count",
      { kind: "folder", where: "Arid Hills Gaming", detail: "", source: "container" },
      "a container of drops - folders or archives",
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

  it("words a container-admitted row by its drop count", () => {
    // The queue admits a folder by how many DROPS it holds - child folders or direct
    // archives - so the count beside the phrase is drops and never project roots.
    const row = makeRow({
      evidence: [
        { kind: "folder", where: "Arid Hills Gaming", detail: "", source: "container", projects: 5 },
      ],
    });
    expect(evidenceSentence(row)).toBe(
      "Evidence: a container of 5 drops - folders or archives (a folder name: Arid Hills Gaming).",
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

function mergeRow(
  id: number,
  canonical: string,
  status: VocabularyStatus,
  witnessRows: number,
  aliases: string[] = [],
): VocabularyRow {
  return makeRow({
    id,
    name: canonical,
    canonical_name: canonical,
    aliases,
    status,
    witness_rows: witnessRows,
  });
}

describe("mergeCandidates", () => {
  const source = mergeRow(1, "CA 3D Studios", "suggested", 50);

  it("drops the source row and every rejected row", () => {
    const rows = [
      mergeRow(2, "CA3d Studios", "confirmed", 1),
      source,
      mergeRow(3, "Rejected Name", "rejected", 0),
      mergeRow(4, "Another Suggestion", "suggested", 2),
    ];

    expect(mergeCandidates(rows, source).map(row => row.id)).toEqual([2, 4]);
  });

  it("keeps the confirmed-then-suggested order the reads served", () => {
    const rows = [
      mergeRow(2, "Confirmed One", "confirmed", 1),
      mergeRow(3, "Confirmed Two", "confirmed", 1),
      mergeRow(4, "Suggested One", "suggested", 1),
    ];

    expect(mergeCandidates(rows, source).map(row => row.status)).toEqual([
      "confirmed",
      "confirmed",
      "suggested",
    ]);
  });
});

describe("mergeOwnName", () => {
  const source = mergeRow(1, "Moth Studio", "suggested", 1, ["Moth Alias"]);

  it.each<[string, string, boolean]>([
    ["its own canonical name", "Moth Studio", true],
    ["its own canonical name in another case", "moth studio", true],
    ["its own canonical name with surrounding space", "  Moth Studio  ", true],
    ["one of its own aliases case-insensitively", "moth alias", true],
    ["another row's name", "Kestrel Works", false],
    ["an empty value", "", false],
    ["a blank value", "   ", false],
  ])("answers %s as %s", (_label, typed, expected) => {
    expect(mergeOwnName(source, typed)).toBe(expected);
  });
});

describe("mergeFiltered", () => {
  const candidates = [
    mergeRow(1, "CA3d Studios", "confirmed", 1),
    mergeRow(2, "Moth Studio", "confirmed", 1, ["MOTH Studios"]),
    mergeRow(3, "Kestrel Works", "suggested", 1),
  ];

  it("matches a canonical spelling case-insensitively", () => {
    expect(mergeFiltered(candidates, "ca3d").map(row => row.id)).toEqual([1]);
  });

  it("matches an alias case-insensitively", () => {
    expect(mergeFiltered(candidates, "moth studios").map(row => row.id)).toEqual([2]);
  });

  it("returns the whole list for an empty query", () => {
    expect(mergeFiltered(candidates, "").map(row => row.id)).toEqual([1, 2, 3]);
    expect(mergeFiltered(candidates, "   ").map(row => row.id)).toEqual([1, 2, 3]);
  });
});

describe("resolveMergeTarget", () => {
  const candidates = [
    mergeRow(1, "Moth Studio", "confirmed", 1),
    mergeRow(2, "MOTH Studios", "confirmed", 1, ["Moth Works"]),
    mergeRow(3, "ca3d studios", "suggested", 1),
  ];

  it.each<[string, string, number | null]>([
    ["exact canonical", "Moth Studio", 1],
    ["exact alias", "Moth Works", 2],
    ["case-insensitive canonical", "moth studios", 2],
    ["case-insensitive alias", "moth works", 2],
    ["whitespace trimmed", "  Moth Studio  ", 1],
    ["no match", "Nothing Here", null],
    ["empty", "", null],
  ])("resolves a %s typed value", (_label, typed, expected) => {
    expect(resolveMergeTarget(candidates, typed)?.id ?? null).toBe(expected);
  });

  it("prefers an exact spelling over an earlier case-insensitive coincidence", () => {
    // The lowercase row comes first, but exactness wins: the exact passes run
    // before the case-insensitive ones.
    const rows = [
      mergeRow(10, "moth studio", "confirmed", 1),
      mergeRow(11, "Moth Studio", "confirmed", 1),
    ];

    expect(resolveMergeTarget(rows, "Moth Studio")?.id).toBe(11);
  });

  it("prefers an exact canonical over an exact alias on another row", () => {
    const rows = [
      mergeRow(10, "Other Name", "confirmed", 1, ["Moth Studio"]),
      mergeRow(11, "Moth Studio", "confirmed", 1),
    ];

    expect(resolveMergeTarget(rows, "Moth Studio")?.id).toBe(11);
  });
});

describe("mergeSurvivor and mergeAbsorbed", () => {
  it.each<[string, VocabularyStatus, VocabularyStatus, number]>([
    ["suggested into confirmed", "suggested", "confirmed", 2],
    ["confirmed into suggested", "confirmed", "suggested", 1],
    ["confirmed into confirmed", "confirmed", "confirmed", 1],
    ["suggested into suggested", "suggested", "suggested", 1],
  ])("keeps the server's survivor for %s", (_label, sourceStatus, targetStatus, expected) => {
    const source = mergeRow(1, "CA3d Studios", sourceStatus, 1);
    const target = mergeRow(2, "CA 3D Studios", targetStatus, 1);

    const survivor = mergeSurvivor(source, target);
    const absorbed = mergeAbsorbed(source, target);

    expect(survivor.id).toBe(expected);
    expect(absorbed.id).toBe(expected === 1 ? 2 : 1);
  });
});

describe("mergeAliases", () => {
  it("keeps the source spelling as an alias of the confirmed target", () => {
    const source = mergeRow(1, "CA 3D Studios", "suggested", 50);
    const target = mergeRow(2, "CA3d Studios", "confirmed", 1);

    expect(mergeAliases(source, target)).toEqual(["CA 3D Studios"]);
  });

  it("carries both rows' existing aliases, sorted and de-duplicated", () => {
    const source = mergeRow(1, "Moth Studio", "suggested", 1, ["Moth Studios"]);
    const target = mergeRow(2, "MOTH Studios", "confirmed", 1, ["Moth Studio Co"]);

    expect(mergeAliases(source, target)).toEqual([
      "Moth Studio",
      "Moth Studio Co",
      "Moth Studios",
    ]);
  });
});

describe("mergeOutcome", () => {
  it("words the live 50-vs-1 merge: the confirmed target survives and the note says so", () => {
    const source = mergeRow(1, "CA 3D Studios", "suggested", 50);
    const target = mergeRow(2, "CA3d Studios", "confirmed", 1);

    expect(mergeOutcome(source, target)).toEqual([
      '"CA3d Studios" survives; "CA 3D Studios" merges into it.',
      '"CA 3D Studios" is kept as an alias, so the surviving row covers 2 spellings.',
      "The survivor keeps its own count and evidence - 1 row carries this name - and the other row's 50 are not added.",
      "Note: this keeps the row with fewer rows behind it - 1 against 50.",
    ]);
  });

  it("words the reverse direction: the confirmed source survives and is renamed", () => {
    const source = mergeRow(1, "CA3d Studios", "confirmed", 1);
    const target = mergeRow(2, "CA 3D Studios", "suggested", 50);

    expect(mergeOutcome(source, target)).toEqual([
      '"CA3d Studios" survives and is renamed to "CA 3D Studios".',
      '"CA3d Studios" is kept as an alias, so the surviving row covers 2 spellings.',
      "The survivor keeps its own count and evidence - 1 row carries this name - and the other row's 50 are not added.",
      "Note: this keeps the row with fewer rows behind it - 1 against 50.",
    ]);
  });

  it("pluralises the survivor's count and numbers the covered spellings", () => {
    const source = mergeRow(1, "CA 3D Studios", "suggested", 1, ["CA Three D"]);
    const target = mergeRow(2, "CA3d Studios", "confirmed", 3, ["3D Co"]);

    const sentences = mergeOutcome(source, target);

    expect(sentences[1]).toBe(
      '"CA 3D Studios" is kept as an alias, so the surviving row covers 4 spellings.',
    );
    expect(sentences[2]).toBe(
      "The survivor keeps its own count and evidence - 3 rows carry this name - and the other row's 1 is not added.",
    );
  });

  it("words a single survivor row as one row that carries the name", () => {
    const source = mergeRow(1, "CA 3D Studios", "suggested", 5);
    const target = mergeRow(2, "CA3d Studios", "confirmed", 1);

    expect(mergeOutcome(source, target)[2]).toBe(
      "The survivor keeps its own count and evidence - 1 row carries this name - and the other row's 5 are not added.",
    );
  });

  it("words a single absorbed row as one row that is not added", () => {
    const source = mergeRow(1, "CA 3D Studios", "suggested", 1);
    const target = mergeRow(2, "CA3d Studios", "confirmed", 5);

    expect(mergeOutcome(source, target)[2]).toBe(
      "The survivor keeps its own count and evidence - 5 rows carry this name - and the other row's 1 is not added.",
    );
  });

  it.each<[string, VocabularyStatus, VocabularyStatus, number, number, string | null]>([
    [
      "target survives, source larger",
      "suggested",
      "confirmed",
      5,
      2,
      "Note: this keeps the row with fewer rows behind it - 2 against 5.",
    ],
    ["target survives, source smaller", "suggested", "confirmed", 1, 2, null],
    ["target survives, equal", "suggested", "confirmed", 2, 2, null],
    [
      "source survives, target larger",
      "confirmed",
      "suggested",
      2,
      5,
      "Note: this keeps the row with fewer rows behind it - 2 against 5.",
    ],
    ["source survives, target smaller", "confirmed", "suggested", 2, 1, null],
    ["source survives, equal", "confirmed", "suggested", 2, 2, null],
    [
      "confirmed source, target larger",
      "confirmed",
      "confirmed",
      2,
      5,
      "Note: this keeps the row with fewer rows behind it - 2 against 5.",
    ],
    ["confirmed source, target smaller", "confirmed", "confirmed", 2, 1, null],
    ["confirmed source, equal", "confirmed", "confirmed", 2, 2, null],
    [
      "suggested source, target larger",
      "suggested",
      "suggested",
      2,
      5,
      "Note: this keeps the row with fewer rows behind it - 2 against 5.",
    ],
    ["suggested source, target smaller", "suggested", "suggested", 2, 1, null],
    ["suggested source, equal", "suggested", "suggested", 2, 2, null],
  ])(
    "adds the note only when the absorbed row has more witnesses (%s)",
    (_label, sourceStatus, targetStatus, sourceWitness, targetWitness, note) => {
      const source = mergeRow(1, "CA 3D Studios", sourceStatus, sourceWitness);
      const target = mergeRow(2, "CA3d Studios", targetStatus, targetWitness);

      const sentences = mergeOutcome(source, target);

      if (note === null) {
        expect(sentences).toHaveLength(3);
        expect(sentences.some(sentence => sentence.startsWith("Note: "))).toBe(false);
      } else {
        expect(sentences).toHaveLength(4);
        expect(sentences[3]).toBe(note);
      }
    },
  );
});

describe("mergeSaveReason", () => {
  const source = mergeRow(1, "Moth Studio", "suggested", 1, ["Moth Alias"]);
  const candidates = [
    mergeRow(2, "Moth Studios", "confirmed", 1),
    mergeRow(3, "Kestrel Works", "confirmed", 1),
  ];

  it.each<[string, string, string | null]>([
    ["an empty field", "", "Choose a name to merge into."],
    ["whitespace only", "   ", "Choose a name to merge into."],
    ["a resolvable name", "Kestrel Works", null],
    ["the source's own canonical name", "Moth Studio", MERGE_OWN_NAME_REASON],
    ["the source's own canonical name in another case", "moth studio", MERGE_OWN_NAME_REASON],
    ["the source's own alias case-insensitively", "moth alias", MERGE_OWN_NAME_REASON],
    ["an unknown name", "Nothing Here", 'No name "Nothing Here" to merge into.'],
    ["an unknown name with surrounding space", "  Nothing Here  ", 'No name "Nothing Here" to merge into.'],
  ])("gives the reason for %s", (_label, typed, expected) => {
    expect(mergeSaveReason(source, candidates, typed)).toBe(expected);
  });

  it("refuses the own name with the shared reason, after a resolvable target wins", () => {
    // A resolvable candidate always wins over the own-name refusal: the source is
    // not in `candidates` in production, and a row whose name resolves is a target.
    expect(mergeSaveReason(source, candidates, "Moth Studio")).toBe(MERGE_OWN_NAME_REASON);
    expect(
      mergeSaveReason(
        source,
        [...candidates, mergeRow(9, "Moth Studio", "confirmed", 1)],
        "Moth Studio",
      ),
    ).toBeNull();
  });
});

describe("unknownTargetSentence", () => {
  it("says the typed name is unknown when the whole list was read", () => {
    expect(unknownTargetSentence("  CA3d Studio  ", 12, 12)).toBe(
      'No name "CA3d Studio" to merge into. Check the spelling, or use Rename to change this row\'s name instead.',
    );
  });

  it("names the window when only part of the library was listed", () => {
    expect(unknownTargetSentence("CA3d Studio", 50, 412)).toBe(
      'No name "CA3d Studio" among the 50 names listed here; the library has 412 names of this kind. Check the spelling, or use Rename to change this row\'s name instead.',
    );
  });

  it("pluralises the listed and total counts for exactly one name", () => {
    expect(unknownTargetSentence("CA3d Studio", 1, 12)).toBe(
      'No name "CA3d Studio" among the 1 name listed here; the library has 12 names of this kind. Check the spelling, or use Rename to change this row\'s name instead.',
    );
    expect(unknownTargetSentence("CA3d Studio", 0, 1)).toBe(
      'No name "CA3d Studio" among the 0 names listed here; the library has 1 name of this kind. Check the spelling, or use Rename to change this row\'s name instead.',
    );
  });

  it("never tells the operator to add the name first", () => {
    // The server's `add` refuses any name that already exists as a canonical or an
    // alias, of any status, so "add it first" promises an action that cannot succeed.
    expect(unknownTargetSentence("Moth Studio", 3, 3)).not.toMatch(/add it/i);
    expect(unknownTargetSentence("Moth Studio", 3, 10)).not.toMatch(/add it/i);
  });
});

describe("mergeListingSentence", () => {
  it("states the window the picker read", () => {
    expect(mergeListingSentence(50, 412)).toBe("Listing 50 of 412 names.");
  });
});

describe("mergeShownNote", () => {
  it("says nothing while every match is rendered", () => {
    expect(mergeShownNote(MERGE_SHOWN_LIMIT, MERGE_SHOWN_LIMIT)).toBeNull();
    expect(mergeShownNote(MERGE_SHOWN_LIMIT, 12)).toBeNull();
  });

  it("names the cap and how to narrow the list", () => {
    expect(mergeShownNote(MERGE_SHOWN_LIMIT, 120)).toBe(
      "Showing the first 50 of 120 names; type more of the name to narrow the list.",
    );
  });
});

describe("pasteLines", () => {
  it("splits one name per physical line on LF, CRLF and a bare CR", () => {
    expect(pasteLines("Alpha\nBeta\nGamma")).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(pasteLines("Alpha\r\nBeta\r\nGamma")).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(pasteLines("Alpha\rBeta\rGamma")).toEqual(["Alpha", "Beta", "Gamma"]);
  });

  it("drops exactly one trailing terminator and keeps a blank line the operator typed", () => {
    // A trailing newline TERMINATES the last line; a second one is a blank line
    // the operator typed, and the server counts it as a blank rather than as a name.
    expect(pasteLines("a\r\nb\r\n")).toEqual(["a", "b"]);
    expect(pasteLines("a\n\nb\n")).toEqual(["a", "", "b"]);
    expect(pasteLines("a\nb\n\n")).toEqual(["a", "b", ""]);
  });

  it("is empty for an empty paste and never trims the raw line", () => {
    // The web is not a normaliser: the server strips each element, so the line
    // that goes on the wire is the line the operator pasted, byte for byte.
    expect(pasteLines("")).toEqual([]);
    expect(pasteLines("  Grimhollow Forge  \n\tKestrel Works")).toEqual([
      "  Grimhollow Forge  ",
      "\tKestrel Works",
    ]);
  });
});

describe("addListRefusalReason", () => {
  it("permits a paste at the cap and refuses one line above it in the server's own words", () => {
    const atCap = Array.from({ length: ADD_LIST_MAX_LINES }, () => "name");
    const oneOver = Array.from({ length: ADD_LIST_MAX_LINES + 1 }, () => "name");

    expect(addListRefusalReason(atCap)).toBeNull();
    expect(addListRefusalReason(oneOver)).toBe(
      "one paste can name at most 500 lines; this one named 501",
    );
  });

  it("refuses an empty paste in the house voice", () => {
    expect(addListRefusalReason([])).toBe("Enter at least one name first");
  });
});

describe("addListCountsLine", () => {
  /** The AC-1 fixture: a paste of five lines that ended every way one paste can. */
  const AC1: VocabularyAddListReport = {
    lines: 5,
    added: 2,
    already_exist: 1,
    duplicates_in_paste: 1,
    blanks: 1,
    invalid: [],
  };

  it("names the added count and every nonzero outcome, and nothing else", () => {
    expect(addListCountsLine(AC1)).toBe(
      "Added 2 names \u00b7 1 already exists \u00b7 1 duplicate in this paste \u00b7 1 blank line ignored",
    );
  });

  it("says only the added count when a clean paste landed whole", () => {
    expect(
      addListCountsLine({
        lines: 1,
        added: 1,
        already_exist: 0,
        duplicates_in_paste: 0,
        blanks: 0,
        invalid: [],
      }),
    ).toBe("Added 1 name");
  });

  it("names the refused lines beside the counts", () => {
    expect(
      addListCountsLine({
        lines: 3,
        added: 1,
        already_exist: 0,
        duplicates_in_paste: 0,
        blanks: 0,
        invalid: [
          { line: 2, reason: "too_long" },
          { line: 3, reason: "control_character" },
        ],
      }),
    ).toBe("Added 1 name \u00b7 2 lines refused");
  });

  it("still speaks when nothing landed at all", () => {
    expect(
      addListCountsLine({
        lines: 2,
        added: 0,
        already_exist: 2,
        duplicates_in_paste: 0,
        blanks: 0,
        invalid: [],
      }),
    ).toBe("Added 0 names \u00b7 2 already exist");
  });
});

describe("addListInvalidLine", () => {
  it("pins the cap the sentence quotes", () => {
    expect(NAME_MAX_LENGTH).toBe(200);
  });

  it("words each refusal token with its own line number", () => {
    expect(addListInvalidLine({ line: 7, reason: "too_long" })).toBe(
      "Line 7: longer than 200 characters",
    );
    expect(addListInvalidLine({ line: 9, reason: "control_character" })).toBe(
      "Line 9: contains a control character",
    );
  });

  it("keeps an unknown token readable and still names the line", () => {
    // The server's reason set is closed today; a token added later must land as
    // a sentence with the line number, never as `undefined` and never dropped.
    const unknown = { line: 3, reason: "not_a_known_token" as VocabularyAddListInvalid["reason"] };
    expect(addListInvalidLine(unknown)).toBe("Line 3: refused (not_a_known_token)");
  });
});

describe("lastBatchAfter", () => {
  const ADDED: VocabularyAddListReport = {
    lines: 2,
    added: 2,
    already_exist: 0,
    duplicates_in_paste: 0,
    blanks: 0,
    invalid: [],
  };

  it("keeps the batch on every other decision, whose answer carries add_list: null", () => {
    // Every other decision's response now carries `add_list: null`, and a stub
    // (or an older server) omits the key altogether: neither may crash, and both
    // leave the Undo door exactly where it was.
    expect(lastBatchAfter({ batch: "b", changed: [], add_list: null })).toBe("b");
    expect(lastBatchAfter({ batch: "b", changed: [], add_list: undefined })).toBe("b");
    expect(lastBatchAfter({ batch: "b", changed: [] })).toBe("b");
  });

  it("keeps the batch when the paste added something", () => {
    expect(lastBatchAfter({ batch: "b", changed: [], add_list: ADDED })).toBe("b");
  });

  it("leaves nothing to undo when the paste added nothing", () => {
    // A paste whose every line was already known, blank or refused changed no
    // row, so its batch id must not become the Undo target behind the operator's
    // back: Undo would restore nothing and claim a decision that never happened.
    const empty: VocabularyDecisionResult = {
      batch: "b",
      changed: [],
      add_list: { ...ADDED, added: 0, already_exist: 2 },
    };
    expect(lastBatchAfter(empty)).toBeNull();
  });
});
