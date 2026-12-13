import { describe, expect, it } from "vitest";

import type { BundleDetectCounts, BundleDetectItem } from "../../lib/api/bundles";
import {
  BLOCKED_REASON_LABELS,
  ROW_STATE_CREATED,
  ROW_STATE_IN_PROJECT,
  blockedReasonLabel,
  extractPathFor,
  isArchiveOnly,
  needsDecision,
  needsStorageScan,
  refusedButOnDisk,
  rowStateChip,
} from "./bundleRows";
import { PRIMARY_LABELS } from "./bundleQueueCopy";
import {
  SEGMENTS,
  STATE_LABELS,
  matchesConfidence,
  matchesQuery,
  rowState,
  rowStatusLine,
  rowStatusWords,
  rowsInSegment,
  segmentCounts,
  segmentOf,
  summaryFromRows,
  type RowState,
} from "./bundleSegments";

const STATES: readonly RowState[] = [
  "ready",
  "extract-first",
  "not-scanned",
  "already-project",
  "dismissed",
];

function makeRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return {
    key: "Moai",
    rel_path: "Moai",
    title: "Moai",
    name_suggestion: "Moai",
    creator: null,
    licence: null,
    licence_url: null,
    source_url: null,
    detector: "engine:one-project",
    confidence: "high",
    metadata_shape: "one-project",
    description_excerpt: null,
    model_count: 3,
    image_count: 1,
    text_count: 0,
    other_count: 0,
    archive_count: 0,
    cover: { asset_id: null, rel_path: null, reason: "none", url: null, thumb_url: null },
    images: [],
    status: "ready",
    blocked_reason: null,
    groups: [],
    archive: null,
    dismissed: false,
    existing_project_id: null,
    existing_project_name: null,
    assets_total: 4,
    matches: [],
    ...overrides,
  };
}

/**
 * AC-1's specimen: every `blocked_reason` the server has (`archive_only`,
 * `not_scanned`, `unresolved_directory`), one value the client has never heard
 * of, the `refusedButOnDisk` row that is both awaiting and already a project, a
 * plain dismissal, a dismissal that ALSO names a project, a marker-matched
 * created row, a ready row, and an asset-matched row that is not blocked (so it
 * is a plain project).
 */
function makeRows(): BundleDetectItem[] {
  return [
    makeRow({ key: "Ready", status: "ready" }),
    makeRow({
      key: "NotScanned",
      status: "blocked",
      blocked_reason: "not_scanned",
      assets_total: 0,
    }),
    makeRow({
      key: "Unresolved",
      status: "blocked",
      blocked_reason: "unresolved_directory",
    }),
    makeRow({
      key: "FutureReason",
      status: "blocked",
      blocked_reason: "quantum_flux",
    }),
    makeRow({
      key: "ArchiveOnly",
      rel_path: "Import/Ghost.zip",
      status: "blocked",
      blocked_reason: "archive_only",
    }),
    makeRow({
      key: "RefusedButOnDisk",
      status: "blocked",
      blocked_reason: "unresolved_directory",
      assets_total: 9,
      existing_project_id: "project-refused",
      existing_project_name: "Held elsewhere",
      existing_project_match: "assets",
    }),
    makeRow({ key: "Dismissed", dismissed: true }),
    makeRow({
      key: "DismissedAndProject",
      dismissed: true,
      existing_project_id: "project-both",
      existing_project_name: "Already made",
    }),
    makeRow({
      key: "MarkerProject",
      status: "ready",
      existing_project_id: "project-marker",
      existing_project_name: "Made by the app",
      existing_project_match: "marker",
    }),
    makeRow({
      key: "AssetsReady",
      status: "ready",
      existing_project_id: "project-assets",
      existing_project_name: "Holds these files",
      existing_project_match: "assets",
    }),
  ];
}

/** `report.counts.total` excludes the dismissed rows the array still carries,
 *  which is exactly why `segmentCounts().all` must not read it. */
const COUNTS = { total: 3 } as BundleDetectCounts;

describe("rowState is one total assignment", () => {
  it("puts every row in exactly one of the five states, and they sum to the array", () => {
    const rows = makeRows();
    const counts = segmentCounts(rows);

    for (const row of rows) expect(STATES).toContain(rowState(row));

    const stateCounts = {
      ready: counts.ready,
      "extract-first": counts.extract,
      "not-scanned": counts["not-scanned"],
      "already-project": counts.projects,
      dismissed: counts.dismissed,
    };
    // The five state counts are additive: one state per row, nothing double
    // counted, nothing dropped.
    expect(Object.values(stateCounts).reduce((sum, n) => sum + n, 0)).toBe(rows.length);
    for (const state of STATES) {
      const expected = rows.filter(row => rowState(row) === state).length;
      expect(stateCounts[state]).toBe(expected);
    }
  });

  it("the ready + extract + not-scanned count is the tab badge's needsDecision count", () => {
    // The badge is computed by `bundleBadgeCount` in `useReviewCounts` as
    // `rows.filter(needsDecision).length`. The segment bar must print that same
    // number as "Awaiting", or the two describe one report two ways.
    const rows = makeRows();
    const counts = segmentCounts(rows);
    expect(counts.ready + counts.extract + counts["not-scanned"]).toBe(
      rows.filter(needsDecision).length,
    );
  });

  it("counts the array, not counts.total, and awaiting is the three actionable states", () => {
    const rows = makeRows();
    const counts = segmentCounts(rows);

    expect(counts.all).toBe(rows.length);
    expect(counts.all).not.toBe(COUNTS.total);
    expect(counts.awaiting).toBe(counts.ready + counts.extract + counts["not-scanned"]);
    expect(counts.awaiting).toBe(rows.filter(needsDecision).length);
  });

  it("the five single-state segments partition the array, with no row in two", () => {
    const rows = makeRows();
    const segments = SEGMENTS.filter(
      segment => segment.id !== "awaiting" && segment.id !== "all",
    );

    const keys: string[] = [];
    for (const segment of segments) {
      keys.push(...rowsInSegment(rows, segment.id).map(row => row.key));
    }

    expect(keys).toHaveLength(rows.length);
    expect(new Set(keys).size).toBe(rows.length);
    expect(new Set(keys)).toEqual(new Set(rows.map(row => row.key)));
  });

  it("keeps aggregation segments whole and in queue order", () => {
    const rows = makeRows();
    expect(rowsInSegment(rows, "all").map(row => row.key)).toEqual(rows.map(row => row.key));
    expect(
      rowsInSegment(rows, "awaiting").every(row => {
        const state = rowState(row);
        return state === "ready" || state === "extract-first" || state === "not-scanned";
      }),
    ).toBe(true);
  });
});

describe("rowState's precedence", () => {
  it("gives a dismissed row to Dismissed, even when it also names a project", () => {
    const row = makeRow({
      key: "DismissedAndProject",
      dismissed: true,
      existing_project_id: "project-both",
      existing_project_name: "Already made",
    });

    expect(rowState(row)).toBe("dismissed");
    expect(segmentOf(row)).toBe("dismissed");
    // Once, and in the dismissed segment only.
    expect(rowsInSegment([row], "dismissed")).toEqual([row]);
    expect(rowsInSegment([row], "projects")).toEqual([]);
  });

  it("never puts a refusedButOnDisk row in Already projects", () => {
    const row = makeRows().find(candidate => candidate.key === "RefusedButOnDisk")!;

    // It is simultaneously awaiting and already a project: the predicate says the
    // files are in a project, and the queue still shows it because a create was
    // refused.
    expect(refusedButOnDisk(row)).toBe(true);
    expect(needsDecision(row)).toBe(true);
    expect(rowState(row)).not.toBe("already-project");
    expect(segmentOf(row)).toBe("not-scanned");
    expect(rowsInSegment([row], "projects")).toEqual([]);
    expect(rowsInSegment([row], "not-scanned")).toEqual([row]);
  });

  it("names the four server blocked reasons and an unknown one", () => {
    const rows = makeRows();
    const byKey = new Map(rows.map(row => [row.key, rowState(row)]));

    expect(byKey.get("Ready")).toBe("ready");
    expect(byKey.get("NotScanned")).toBe("not-scanned");
    expect(byKey.get("Unresolved")).toBe("not-scanned");
    // A value from a newer server is classified, not dropped.
    expect(byKey.get("FutureReason")).toBe("not-scanned");
    expect(byKey.get("ArchiveOnly")).toBe("extract-first");
    expect(byKey.get("MarkerProject")).toBe("already-project");
    expect(byKey.get("AssetsReady")).toBe("already-project");
    expect(byKey.get("Dismissed")).toBe("dismissed");
  });

  it("never returns an aggregation as a row's own segment", () => {
    for (const row of makeRows()) {
      expect(segmentOf(row)).not.toBe("awaiting");
      expect(segmentOf(row)).not.toBe("all");
    }
  });
});

describe("summaryFromRows", () => {
  it("reads the same numbers the segments print", () => {
    const rows = makeRows();
    const counts = segmentCounts(rows);

    expect(summaryFromRows(rows)).toEqual({
      found: rows.length,
      awaiting: counts.awaiting,
      projects: counts.projects,
      dismissed: counts.dismissed,
    });
  });
});

describe("the segment vocabulary", () => {
  it("lists the segments in the mockup's order", () => {
    expect(SEGMENTS.map(segment => segment.id)).toEqual([
      "awaiting",
      "ready",
      "extract",
      "not-scanned",
      "projects",
      "dismissed",
      "all",
    ]);
    expect(SEGMENTS.map(segment => segment.label)).toEqual([
      "Awaiting",
      "Ready",
      "Extract first",
      "Not scanned",
      "Already projects",
      "Dismissed",
      "All",
    ]);
  });

  it("names all five states", () => {
    expect(STATE_LABELS).toEqual({
      ready: "Ready",
      "extract-first": "Extract first",
      "not-scanned": "Not scanned",
      "already-project": "Already a project",
      dismissed: "Dismissed",
    });
  });
});

describe("matchesConfidence", () => {
  it("keeps every row for `any` and exactly one band for each other value", () => {
    const rows = [
      makeRow({ key: "High", confidence: "high" }),
      makeRow({ key: "Medium", confidence: "medium" }),
      makeRow({ key: "Low", confidence: "low" }),
    ];

    expect(rows.filter(row => matchesConfidence(row, "any"))).toEqual(rows);
    expect(rows.filter(row => matchesConfidence(row, "high")).map(row => row.key)).toEqual([
      "High",
    ]);
    expect(rows.filter(row => matchesConfidence(row, "medium")).map(row => row.key)).toEqual([
      "Medium",
    ]);
    expect(rows.filter(row => matchesConfidence(row, "low")).map(row => row.key)).toEqual(["Low"]);
  });

  it("treats a confidence the client has never heard of as the lowest band", () => {
    // The same fallback `confidenceWord`/`confidenceLabel` make, so a newer
    // server's value is still filterable and still reads as one band.
    const row = makeRow({ confidence: "certain" as BundleDetectItem["confidence"] });

    expect(matchesConfidence(row, "low")).toBe(true);
    expect(matchesConfidence(row, "medium")).toBe(false);
    expect(matchesConfidence(row, "high")).toBe(false);
    expect(matchesConfidence(row, "any")).toBe(true);
  });
});

describe("matchesQuery", () => {
  it("matches everything on an empty or whitespace query", () => {
    const row = makeRow();

    expect(matchesQuery(row, "")).toBe(true);
    expect(matchesQuery(row, "   ")).toBe(true);
  });

  it("searches the title, the suggested name and the path, case-insensitively", () => {
    const row = makeRow({
      key: "The_Rocket",
      rel_path: "import/4691695_The_Rocket.zip",
      title: "Rocket",
      name_suggestion: "Rocket mount",
    });

    expect(matchesQuery(row, "rocket")).toBe(true);
    expect(matchesQuery(row, "  ROCKET  ")).toBe(true);
    expect(matchesQuery(row, "mount")).toBe(true);
    expect(matchesQuery(row, "nothing-here")).toBe(false);
  });

  it("matches a query that only the path carries", () => {
    // The path is no longer a column, so this is the only way to find a row by
    // the folder it lives in.
    const row = makeRow({
      rel_path: "vendor/anon-6641",
      title: "Bucket bracket",
      name_suggestion: "Bucket bracket",
    });

    expect(matchesQuery(row, "anon-6641")).toBe(true);
  });
});

describe("rowStatusWords", () => {
  const projectId = "project-status-words";
  const marker = makeRow({
    key: "Marker",
    existing_project_id: projectId,
    existing_project_name: "Moai",
    existing_project_match: "marker",
  });
  const assets = makeRow({
    key: "Assets",
    existing_project_id: projectId,
    existing_project_name: "Moai",
    existing_project_match: "assets",
  });
  const namelessMarker = makeRow({
    key: "Nameless",
    existing_project_id: projectId,
    existing_project_name: null,
    existing_project_match: "marker",
  });
  const projectlessRows: readonly (readonly [RowState, BundleDetectItem])[] = [
    ["ready", makeRow()],
    [
      "extract-first",
      makeRow({
        rel_path: "Import/Ghost.zip",
        status: "blocked",
        blocked_reason: "archive_only",
      }),
    ],
    [
      "not-scanned",
      makeRow({ status: "blocked", blocked_reason: "not_scanned", assets_total: 0 }),
    ],
    ["dismissed", makeRow({ dismissed: true })],
  ];

  it("gives every state that is not a project its own word, and nothing else", () => {
    for (const [state, row] of projectlessRows) {
      expect(rowState(row)).toBe(state);
      expect(rowStatusWords(row)).toEqual({
        visible: STATE_LABELS[state],
        statePhrase: null,
        title: null,
      });
    }
  });

  it("prints the chip's short word and carries the state's phrase beside it", () => {
    expect(rowStatusWords(marker)).toEqual({
      visible: "Created",
      statePhrase: "Already a project",
      title: "Already created as project Moai",
    });
    expect(rowStatusWords(assets)).toEqual({
      visible: "In project",
      statePhrase: "Already a project",
      title: "Already in Moai (matched by shared files)",
    });
    expect(rowStatusWords(namelessMarker)).toEqual({
      visible: "Created",
      statePhrase: "Already a project",
      title: "Already created as a project - its name is unavailable.",
    });
  });
});

describe("rowStatusLine", () => {
  const projectId = "project-status-line";
  const marker = makeRow({
    key: "Marker",
    existing_project_id: projectId,
    existing_project_name: "Moai",
    existing_project_match: "marker",
  });
  const assets = makeRow({
    key: "Assets",
    existing_project_id: projectId,
    existing_project_name: "Moai",
    existing_project_match: "assets",
  });

  it("adds the state's own word in parentheses only when the two differ", () => {
    expect(rowStatusLine(marker)).toBe("Created (Already a project)");
    expect(rowStatusLine(assets)).toBe("In project (Already a project)");
    expect(rowStatusLine(makeRow())).toBe("Ready");
    expect(rowStatusLine(makeRow({ dismissed: true }))).toBe("Dismissed");
  });

  it("ends an already-project row with the visible word and the state phrase", () => {
    for (const row of [marker, assets]) {
      expect(rowStatusLine(row).endsWith(`${rowStatusWords(row).visible} (Already a project)`)).toBe(
        true,
      );
    }
  });
});

describe("rowStatusWords width guard", () => {
  const projectId = "project-width-guard";
  const alreadyProjects = [
    makeRow({
      key: "Marker",
      existing_project_id: projectId,
      existing_project_name: "Moai",
      existing_project_match: "marker",
    }),
    makeRow({
      key: "SourceUrl",
      existing_project_id: projectId,
      existing_project_name: "Moai",
      existing_project_match: "source_url",
    }),
    makeRow({
      key: "Name",
      existing_project_id: projectId,
      existing_project_name: "Moai",
      existing_project_match: "name",
    }),
    makeRow({
      key: "Assets",
      existing_project_id: projectId,
      existing_project_name: "Moai",
      existing_project_match: "assets",
    }),
    makeRow({ key: "NoMatch", existing_project_id: projectId, existing_project_name: "Moai" }),
  ];

  it("never lets a project row print more than one of the two chip words", () => {
    // INV-3: since Mf-pc80 the Status cell paints 106px at every capture width -
    // 390, 768, 1024 and up - because the narrow block no longer caps it (it was
    // 96px at 390/768). `Already a project` still wants 109px, so the cell
    // prints the chip's short word and the long phrase rides in the title. A
    // future ticket cannot lengthen the cell without failing this line.
    for (const row of alreadyProjects) {
      const visible = rowStatusWords(row).visible;
      expect([ROW_STATE_CREATED, ROW_STATE_IN_PROJECT]).toContain(visible);
    }
  });

  it("keeps the title on the chip and on the words one value", () => {
    for (const row of alreadyProjects) {
      expect(rowStatusWords(row).title).toBe(rowStateChip(row).title);
    }
  });
});

/**
 * Mf-j9o5: the operator's own row, served by production as `status: "blocked"`,
 * `blocked_reason: "archive_only"`, `archive: null`, with the archive at its own
 * key. The bug was not a stale cache: a FRESH row still read "Not scanned",
 * because the client asked whether the path ends `.zip` instead of whether the
 * key is an archive.
 */
function operatorArchiveRow(rel_path: string): BundleDetectItem {
  return makeRow({
    key: rel_path,
    rel_path,
    status: "blocked",
    blocked_reason: "archive_only",
    archive: null,
  });
}

/** The door `rowState` is handing the operator, from the one map the row's own
 *  button and the segment bar both read. */
function primaryDoor(row: BundleDetectItem): string | null {
  return PRIMARY_LABELS[rowState(row)];
}

const SCAN_FOLDER_DOOR = PRIMARY_LABELS["not-scanned"];

describe("an archive key is never a folder to scan (Mf-j9o5)", () => {
  const OPERATOR_PATH =
    "import/Cast N Play/Cast N Play - 201906 - Bandits (44-59).7z";

  it("gives the operator's exact row the extract state, door and label", () => {
    const row = operatorArchiveRow(OPERATOR_PATH);

    expect(rowState(row)).toBe("extract-first");
    expect(segmentOf(row)).toBe("extract");
    expect(extractPathFor(row)).toBe(row.rel_path);
    expect(STATE_LABELS[rowState(row)]).toBe("Extract first");
    expect(blockedReasonLabel(row)).toBe(BLOCKED_REASON_LABELS.archive_only);
    // THE BUG'S OWN SYMPTOM: "Scan this folder" is a folder scan of a FILE, which
    // the server refuses at press time ("no folder ... in the library").
    expect(primaryDoor(row)).not.toBe(SCAN_FOLDER_DOOR);
    expect(primaryDoor(row)).toBe("Extract and create project");
    expect(needsStorageScan(row)).toBe(false);
  });

  it("gives every other archive format the same door", () => {
    for (const suffix of ["rar", "tar", "gz", "tgz"]) {
      const row = operatorArchiveRow(`import/Cast N Play/Bandits.${suffix}`);
      expect(rowState(row), `.${suffix}`).toBe("extract-first");
      expect(extractPathFor(row)).toBe(row.rel_path);
      expect(primaryDoor(row), `.${suffix}`).not.toBe(SCAN_FOLDER_DOOR);
    }
  });

  it("keeps the zip control's behaviour, which was already passing", () => {
    const row = operatorArchiveRow("import/01_Fates End - Wizard Tower.zip");
    expect(rowState(row)).toBe("extract-first");
    expect(extractPathFor(row)).toBe(row.rel_path);
    expect(primaryDoor(row)).not.toBe(SCAN_FOLDER_DOOR);
  });

  it("still reads Not scanned for a folder the server could not register", () => {
    // `unresolved_directory` is the server saying the KEY is a folder it could
    // not register, whatever the folder is named: the storage scan is the one
    // action that can change that verdict, so it must keep its door.
    const row = makeRow({
      key: "import/Bandits.7z",
      rel_path: "import/Bandits.7z",
      status: "blocked",
      blocked_reason: "unresolved_directory",
      archive: null,
    });

    expect(rowState(row)).toBe("not-scanned");
    expect(primaryDoor(row)).toBe(SCAN_FOLDER_DOOR);
    expect(needsStorageScan(row)).toBe(true);
  });

  it("does not shadow a directory row whose twin archive is the door's target", () => {
    // The `archive` field's one meaning is "the archive of this DIRECTORY
    // bundle", so a key ending `.zip` with a twin attached is still a directory:
    // the door extracts the TWIN, never the key.
    const row = makeRow({
      key: "import/endorphin.zip",
      rel_path: "import/endorphin.zip",
      status: "blocked",
      blocked_reason: "archive_only",
      archive: { rel_path: "import/endorphin.zip", twin_verified: true },
    });

    expect(isArchiveOnly(row)).toBe(true);
    expect(rowState(row)).toBe("extract-first");
    expect(extractPathFor(row)).toBe("import/endorphin.zip");
  });
});

describe("the archive-keyed belt sits below every settled state", () => {
  const OPERATOR_PATH =
    "import/Cast N Play/Cast N Play - 201906 - Bandits (44-59).7z";

  it("leaves a dismissed archive-keyed row dismissed", () => {
    const row = makeRow({ ...operatorArchiveRow(OPERATOR_PATH), dismissed: true });
    expect(rowState(row)).toBe("dismissed");
    expect(primaryDoor(row)).toBeNull();
  });

  it("leaves a ready archive-keyed row ready", () => {
    const row = makeRow({
      key: OPERATOR_PATH,
      rel_path: OPERATOR_PATH,
      status: "ready",
      blocked_reason: null,
      archive: null,
    });
    expect(rowState(row)).toBe("ready");
    expect(primaryDoor(row)).toBe("Create project");
  });

  it("leaves an archive-keyed row that is already a project alone", () => {
    const row = makeRow({
      key: OPERATOR_PATH,
      rel_path: OPERATOR_PATH,
      status: "blocked",
      blocked_reason: null,
      archive: null,
      existing_project_id: "project-archive",
      existing_project_name: "Bandits",
      existing_project_match: "marker",
    });
    expect(rowState(row)).toBe("already-project");
    expect(primaryDoor(row)).toBeNull();
  });
});
