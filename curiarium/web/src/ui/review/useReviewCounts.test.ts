// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

import type { AssetCounts } from "../../lib/api/assets";
import type { BundleDetectItem, BundleReport } from "../../lib/api/bundles";
import type { MountImportStatus } from "../../lib/api/settings";
import type { TrashEntry, TrashList } from "../../lib/api/trash";
import { needsDecision } from "./bundleRows";
import type { BundleDetectState } from "./useBundleDetect";
import type { MountImportState } from "./useMountImport";
import {
  bundleBadgeCount,
  countAwaitingText,
  describeQueueCount,
  formatReviewCount,
  importsBadgeCount,
  missingBadgeCount,
  tabCountText,
  trashBadgeCount,
  useReviewCounts,
} from "./useReviewCounts";

function makeStatus(overrides: Partial<MountImportStatus> = {}): MountImportStatus {
  return {
    status: "done",
    running: false,
    outcome: "registered",
    mode: "copy",
    root: "/mnt/models",
    reason: null,
    error: null,
    started_at: 1_700_000_000,
    finished_at: 1_700_000_042,
    registered: 4,
    known: 2,
    ignored: 1,
    failed: 0,
    rejected: 0,
    discovered: 7,
    skipped: 3,
    errors: [],
    ...overrides,
  };
}

/**
 * The full state shape, so a test states only what it is about. The default is
 * "nothing loaded yet": the imports count is unknown, not zero.
 */
function importsState(overrides: Partial<MountImportState> = {}): MountImportState {
  return {
    status: null,
    loading: false,
    refreshing: false,
    loaded: false,
    error: null,
    lastRefreshedAt: null,
    refresh: async () => {},
    ...overrides,
  };
}

/** The whole-library counts App already fetched; only `missing` is ours. */
function makeCounts(overrides: Partial<AssetCounts> = {}): AssetCounts {
  return { total: 40, unfiled: 5, missing: 3, ...overrides };
}

function makeBundle(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return {
    key: "Moai statue",
    rel_path: "Moai statue",
    title: "Moai statue",
    name_suggestion: "Moai statue",
    creator: "sculpteo",
    licence: "CC BY",
    licence_url: "https://creativecommons.org/licenses/by/4.0/",
    source_url: "https://www.thingiverse.com/thing:2493386",
    detector: "thingiverse-readme",
    confidence: "high",
    metadata_shape: "root-docs",
    description_excerpt: "A Moai statue.",
    model_count: 3,
    image_count: 5,
    text_count: 2,
    other_count: 0,
    cover: {
      asset_id: "asset-1",
      rel_path: "images/hero.jpg",
      reason: "largest-image",
      url: "/file/asset-1/hero.jpg",
      thumb_url: "/thumb/asset-1.jpg?v=1",
    },
    assets_total: 8,
    status: "ready",
    blocked_reason: null,
    archive: null,
    existing_project_id: null,
    existing_project_name: null,
    dismissed: false,
    ...overrides,
  };
}

function makeReport(bundles: BundleDetectItem[] = [], truncated = false): BundleReport {
  return {
    root: "",
    truncated,
    counts: {
      total: bundles.length,
      offered: bundles.length,
      withheld: 0,
      high: 0,
      low: 0,
      ready: 0,
      blocked: 0,
      dismissed: 0,
      already_created: 0,
    },
    bundles,
    stale_dismissals: [],
  };
}

function makeTrashEntry(name: string): TrashEntry {
  return { path: `.trash/${name}`, name, size: 1024, mtime: "2026-11-01T10:00:00Z" };
}

/** A trash listing sized like `GET /trash` returns; `null` is "no read yet". */
function makeTrash(entries: TrashEntry[] = []): TrashList {
  return {
    entries,
    total_size: entries.reduce((sum, entry) => sum + entry.size, 0),
  };
}

function makeState(report: BundleReport | null): BundleDetectState {
  return {
    report,
    loading: false,
    busy: false,
    error: null,
    lastRefreshedAt: null,
    refresh: async () => undefined,
    dismiss: async () => undefined,
    // Source-page enrichment is the queue view's concern; these fixtures never
    // call it and never show a notice.
    enrich: async () => undefined,
    notice: null,
    // Extraction settling is the queue view's concern; this hook's fixtures
    // report a settled scan so no timer is ever armed here.
    afterExtract: async () => "settled" as const,
    waitAfterExtract: async () => "settled" as const,
  };
}

afterEach(() => {
  cleanup();
});

describe("bundleBadgeCount", () => {
  it("returns null for an unknown report", () => {
    expect(bundleBadgeCount(null)).toBeNull();
  });

  it("returns null for a truncated walk even when the rows look complete", () => {
    // A withheld row must never look like a real zero-or-more count.
    expect(bundleBadgeCount(makeReport([makeBundle()], true))).toBeNull();
  });

  it("returns zero for a genuinely empty queue", () => {
    expect(bundleBadgeCount(makeReport())).toBe(0);
  });

  it("excludes dismissed rows", () => {
    expect(bundleBadgeCount(makeReport([makeBundle({ dismissed: true })]))).toBe(0);
  });

  it("excludes rows that already became a project", () => {
    const created = makeBundle({
      existing_project_id: "project-7",
      existing_project_name: "Project 7",
    });
    expect(bundleBadgeCount(makeReport([created]))).toBe(0);
  });

  it("counts blocked rows", () => {
    expect(bundleBadgeCount(makeReport([makeBundle({ status: "blocked" })]))).toBe(1);
  });

  it("counts a file-matched refusal in the badge, because the list shows it", () => {
    // Mf-70eq: the row's files matched a project the app did not make, it is
    // blocked, and its payload is on disk - so the LIST shows it at the default
    // toggles, and the badge reads the same predicate. A count that omitted it
    // would describe a queue the operator cannot see.
    const fileMatched = makeBundle({
      existing_project_id: "project-7",
      existing_project_name: "Moai statue",
      existing_project_match: "assets",
      status: "blocked",
      blocked_reason: "unresolved_directory",
      assets_total: 8,
    });
    expect(bundleBadgeCount(makeReport([fileMatched]))).toBe(1);
    // The same row as the app's own marker stays out of the count.
    expect(bundleBadgeCount(makeReport([{ ...fileMatched, existing_project_match: "marker" }]))).toBe(
      0,
    );
    // And the list and the badge agree, row for row.
    expect(needsDecision(fileMatched)).toBe(true);
  });

  it("excludes a dismissed and already-created row exactly once", () => {
    const settled = makeBundle({
      key: "Settled",
      dismissed: true,
      existing_project_id: "project-7",
      existing_project_name: "Project 7",
    });
    expect(bundleBadgeCount(makeReport([settled, makeBundle()]))).toBe(1);
  });

  it("counts three undismissed rows when one is already created, and ignores a dismissed row", () => {
    const rows = [
      makeBundle({ key: "Open 1" }),
      makeBundle({ key: "Open 2" }),
      makeBundle({
        key: "Created",
        existing_project_id: "project-7",
        existing_project_name: "Project 7",
      }),
      makeBundle({ key: "Dismissed", dismissed: true }),
    ];
    expect(bundleBadgeCount(makeReport(rows))).toBe(2);
  });

  it("equals the count of the queue's own predicate on a mixed report", () => {
    // The badge IS the list's rule: one predicate, one array, one number. A
    // truncated report is the one deliberate exception (see `null` above).
    const report = makeReport([
      makeBundle({ key: "Pending" }),
      makeBundle({ key: "Blocked", status: "blocked" }),
      makeBundle({
        key: "Created",
        existing_project_id: "project-7",
        existing_project_name: "Project 7",
      }),
      makeBundle({ key: "Dismissed", dismissed: true }),
      makeBundle({
        key: "Settled",
        dismissed: true,
        existing_project_id: "project-7",
        existing_project_name: "Project 7",
      }),
    ]);

    expect(bundleBadgeCount(report)).toBe(report.bundles.filter(needsDecision).length);
    expect(bundleBadgeCount(report)).toBe(2);
  });
});

describe("formatReviewCount", () => {
  it("renders an unknown count as an en dash", () => {
    expect(formatReviewCount(null)).toBe("\u2013");
  });

  it("renders a known count as its number", () => {
    expect(formatReviewCount(0)).toBe("0");
    expect(formatReviewCount(7)).toBe("7");
  });
});

describe("countAwaitingText", () => {
  // One wording for the nav label, its tooltip and the queue header: the same
  // number must not be described two ways in two places.
  it("says so when the count is unknown", () => {
    expect(countAwaitingText(null, "bundle")).toBe("Count unavailable");
  });

  it("uses the singular for one and the plural otherwise", () => {
    expect(countAwaitingText(1, "bundle")).toBe("1 bundle awaiting a decision");
    expect(countAwaitingText(0, "bundle")).toBe("0 bundles awaiting a decision");
    expect(countAwaitingText(12, "dismissal")).toBe("12 dismissals awaiting a decision");
  });

  it("takes an explicit plural so a phrase pluralises its head noun", () => {
    // "project to move" pluralises the HEAD; appending an "s" to the tail would
    // read "project to moves".
    expect(countAwaitingText(1, "project to move", "projects to move")).toBe(
      "1 project to move awaiting a decision",
    );
    expect(countAwaitingText(12, "project to move", "projects to move")).toBe(
      "12 projects to move awaiting a decision",
    );
  });
});

describe("importsBadgeCount (AC-8)", () => {
  it("returns null before the first successful fetch, even with no row", () => {
    // `status === null` cannot tell "the first fetch failed" from "the ledger
    // holds no mount import", so `loaded` is what decides between a dash and a
    // zero.
    expect(importsBadgeCount(importsState())).toBeNull();
  });

  it("returns null even when the status is the empty one, until a read succeeds", () => {
    // The empty status is a fact, but the badge still owes a dash until a read
    // succeeded: an unloaded queue must never claim a zero.
    expect(
      importsBadgeCount(
        importsState({
          status: makeStatus({ status: null, outcome: null, running: false }),
        }),
      ),
    ).toBeNull();
  });

  it.each(["queued", "running"])("returns 1 while the newest row is %s", status => {
    expect(
      importsBadgeCount(
        importsState({
          loaded: true,
          status: makeStatus({ status, outcome: null, running: true, finished_at: null }),
        }),
      ),
    ).toBe(1);
  });

  it("returns 0 for a loaded queue whose ledger holds no walk", () => {
    expect(
      importsBadgeCount(
        importsState({ loaded: true, status: makeStatus({ status: null, outcome: null }) }),
      ),
    ).toBe(0);
  });

  it("returns 0 once the loaded row is terminal, so a zero means idle", () => {
    expect(importsBadgeCount(importsState({ loaded: true, status: makeStatus() }))).toBe(0);
    expect(
      importsBadgeCount(
        importsState({ loaded: true, status: makeStatus({ status: "failed", outcome: null }) }),
      ),
    ).toBe(0);
    expect(
      importsBadgeCount(
        importsState({
          loaded: true,
          status: makeStatus({ status: "cancelled", outcome: null }),
        }),
      ),
    ).toBe(0);
  });
});

describe("describeQueueCount", () => {
  it("keeps the bundle wording unchanged", () => {
    expect(describeQueueCount("bundles", null)).toBe("Count unavailable");
    expect(describeQueueCount("bundles", 0)).toBe("0 bundles awaiting a decision");
    expect(describeQueueCount("bundles", 1)).toBe("1 bundle awaiting a decision");
    expect(describeQueueCount("bundles", 12)).toBe("12 bundles awaiting a decision");
  });

  it("states the imports fact, because imports count a boolean not a queue", () => {
    expect(describeQueueCount("imports", null)).toBe("Count unavailable");
    expect(describeQueueCount("imports", 0)).toBe("No import currently running");
    expect(describeQueueCount("imports", 1)).toBe("1 import running");
    expect(describeQueueCount("imports", 2)).toBe("2 imports running");
  });

  // The missing queue counts decisions outstanding, like bundles: each flagged
  // file needs somebody to restore it or forget it.
  it("words the missing count as decisions outstanding", () => {
    expect(describeQueueCount("missing", 3)).toBe("3 missing files awaiting a decision");
    expect(describeQueueCount("missing", 1)).toBe("1 missing file awaiting a decision");
    expect(describeQueueCount("missing", null)).toBe("Count unavailable");
  });

  // A trashed entry awaits nothing, so the missing queue's "awaiting a decision"
  // wording must not be reused; "The trash is empty" would also lie when a purge
  // just failed and left entries behind.
  it("words the trash count as entries held, not decisions outstanding", () => {
    expect(describeQueueCount("trash", null)).toBe("Count unavailable");
    expect(describeQueueCount("trash", 0)).toBe("No entries in the trash");
    expect(describeQueueCount("trash", 1)).toBe("1 entry in the trash");
    expect(describeQueueCount("trash", 2)).toBe("2 entries in the trash");
  });

  it("uses the singular for one trashed entry and the plural otherwise", () => {
    expect(describeQueueCount("trash", 1)).toBe("1 entry in the trash");
    expect(describeQueueCount("trash", 12)).toBe("12 entries in the trash");
  });

  it("does not fall through to the imports wording", () => {
    // `imports` states a fact for zero, so a missing zero that borrowed that
    // branch would read "No import currently running" - a different queue.
    expect(describeQueueCount("missing", 0)).toBe("0 missing files awaiting a decision");
    expect(describeQueueCount("missing", 0)).not.toBe("No import currently running");
  });

  // Operations counts work in flight, not decisions and not entries: borrowing
  // any other queue's wording would describe a different surface.
  it("words the operations count as work in flight", () => {
    // A branch that falls through to the imports wording reads "No import
    // currently running" for a genuinely idle operations queue.
    expect(describeQueueCount("operations", null)).toBe("Count unavailable");
    expect(describeQueueCount("operations", 0)).toBe("No operation in flight");
    expect(describeQueueCount("operations", 1)).toBe("1 operation in flight");
    expect(describeQueueCount("operations", 3)).toBe("3 operations in flight");
    expect(describeQueueCount("operations", 3)).not.toBe("3 imports running");
  });

  // Projects to move counts decisions outstanding, and says MOVE: "file" as a
  // placement verb is the one word the queue never speaks.
  it("words the placement count as projects to move", () => {
    expect(describeQueueCount("placement", null)).toBe("Count unavailable");
    expect(describeQueueCount("placement", 1)).toBe("1 project to move awaiting a decision");
    expect(describeQueueCount("placement", 12)).toBe("12 projects to move awaiting a decision");
  });

  // Files not in their project counts the files an adopt would add: `file` is a
  // NOUN here, so the count says "files to adopt".
  it("words the adoptions count as files to adopt", () => {
    expect(describeQueueCount("adoptions", null)).toBe("Count unavailable");
    expect(describeQueueCount("adoptions", 1)).toBe("1 file to adopt awaiting a decision");
    expect(describeQueueCount("adoptions", 12)).toBe("12 files to adopt awaiting a decision");
  });

  // Appended LAST: neither new key may borrow the imports wording, which states
  // a fact for zero and would describe a different queue entirely.
  it("never lets the two new keys fall through to the imports wording", () => {
    expect(describeQueueCount("placement", 0)).not.toBe("No import currently running");
    expect(describeQueueCount("adoptions", 0)).not.toBe("No import currently running");
    expect(describeQueueCount("placement", 0)).toBe("0 projects to move awaiting a decision");
    expect(describeQueueCount("adoptions", 0)).toBe("0 files to adopt awaiting a decision");
  });
});

describe("missingBadgeCount (Mf-1tx3)", () => {
  it("returns null before the counts fetch lands, never zero", () => {
    expect(missingBadgeCount(null)).toBeNull();
  });

  it("returns a genuine zero when the last scan flagged nothing", () => {
    expect(missingBadgeCount(makeCounts({ missing: 0 }))).toBe(0);
  });

  it("returns the number of flagged files", () => {
    expect(missingBadgeCount(makeCounts({ missing: 7 }))).toBe(7);
  });
});

describe("trashBadgeCount", () => {
  it("returns null when no read has succeeded, never zero", () => {
    expect(trashBadgeCount(null)).toBeNull();
  });

  it("returns a genuine zero for a listing with no entries", () => {
    expect(trashBadgeCount(makeTrash())).toBe(0);
  });

  it("counts every entry in the listing", () => {
    expect(trashBadgeCount(makeTrash([makeTrashEntry("a.ply"), makeTrashEntry("b.ply")]))).toBe(2);
  });
});

describe("useReviewCounts", () => {
  it("keeps the return object identity across a rerender with the same counts", () => {
    const report = makeReport([makeBundle()]);
    const counts = makeCounts({ missing: 2 });
    type Args = {
      bundle: BundleDetectState;
      imports: MountImportState;
      counts: AssetCounts;
      trash: TrashList;
    };
    const { result, rerender } = renderHook(
      ({ bundle, imports, counts, trash }: Args) =>
        useReviewCounts(bundle, imports, counts, trash, null, null),
      {
        initialProps: {
          bundle: makeState(report),
          imports: importsState({ loaded: true }),
          counts,
          trash: makeTrash([makeTrashEntry("a.ply"), makeTrashEntry("b.ply")]),
        },
      },
    );

    const initial = result.current;
    // Every count is exercised: the memo must depend on all four primitives.
    expect(initial).toEqual({
      bundles: 1,
      imports: 0,
      missing: 2,
      trash: 2,
      operations: null,
      vocabulary: null,
      placement: null,
      adoptions: null,
    });

    // Fresh state objects with the same numbers must not churn the nav.
    rerender({
      bundle: makeState(report),
      imports: importsState({ loaded: true }),
      counts: makeCounts({ missing: 2 }),
      // A fresh listing object with the same entries must not churn the nav either.
      trash: makeTrash([makeTrashEntry("a.ply"), makeTrashEntry("b.ply")]),
    });

    expect(result.current).toBe(initial);
  });

  it("recomputes when the newest mounted import starts running", () => {
    const report = makeReport([makeBundle()]);
    type Args = { imports: MountImportState };
    const { result, rerender } = renderHook(
      ({ imports }: Args) => useReviewCounts(makeState(report), imports, null, null, null, null),
      { initialProps: { imports: importsState({ loaded: true }) } },
    );

    expect(result.current.imports).toBe(0);

    rerender({
      imports: importsState({
        loaded: true,
        status: makeStatus({ status: "running", outcome: null, running: true, finished_at: null }),
      }),
    });

    expect(result.current.imports).toBe(1);
    expect(result.current.bundles).toBe(1);
  });

  it("recomputes the missing count when the asset counts change", () => {
    type Args = { counts: AssetCounts | null };
    const { result, rerender } = renderHook(
      ({ counts }: Args) => useReviewCounts(makeState(null), importsState(), counts, null, null, null),
      { initialProps: { counts: null as AssetCounts | null } },
    );

    // No counts fetch has landed: a dash, never a zero.
    expect(result.current.missing).toBeNull();

    rerender({ counts: makeCounts({ missing: 7 }) });
    expect(result.current.missing).toBe(7);

    rerender({ counts: makeCounts({ missing: 0 }) });
    expect(result.current.missing).toBe(0);
  });

  it("recomputes the trash count once the listing arrives", () => {
    type Args = { trash: TrashList | null };
    const { result, rerender } = renderHook(
      ({ trash }: Args) => useReviewCounts(makeState(null), importsState(), null, trash, null, null),
      { initialProps: { trash: null as TrashList | null } },
    );

    // The queue has not been opened: a dash, never a zero.
    expect(result.current.trash).toBeNull();

    rerender({ trash: makeTrash() });
    expect(result.current.trash).toBe(0);

    rerender({ trash: makeTrash([makeTrashEntry("a.ply")]) });
    expect(result.current.trash).toBe(1);
  });

  it("returns the operations count the queue reports", () => {
    // The fifth input IS the queue's own `activeCount`; a hook that dropped it
    // would leave the badge permanently dashed even with work in flight.
    const { result } = renderHook(() =>
      useReviewCounts(makeState(null), importsState(), null, null, 2, null),
    );

    expect(result.current.operations).toBe(2);
  });

  it("returns a null operations count until the queue has been opened", () => {
    // The queue is fetch-on-entry, so `activeCount` is null before the first
    // read: the badge must render a dash, never a fabricated zero.
    const { result } = renderHook(() =>
      useReviewCounts(makeState(null), importsState(), null, null, null, null),
    );

    expect(result.current.operations).toBeNull();
  });

  // The two new counts were appended with `= null` defaults so an older call
  // site still compiles; the returned object still carries all eight keys.
  it("defaults the two new counts to null and still returns all eight keys", () => {
    const { result } = renderHook(() =>
      useReviewCounts(makeState(null), importsState(), null, null, null, null),
    );

    expect(result.current.placement).toBeNull();
    expect(result.current.adoptions).toBeNull();
    expect(Object.keys(result.current).sort()).toEqual([
      "adoptions",
      "bundles",
      "imports",
      "missing",
      "operations",
      "placement",
      "trash",
      "vocabulary",
    ]);
  });

  it("returns the placement and adoption counts the queues report", () => {
    const { result, rerender } = renderHook(
      ({ placement, adoptions }: { placement: number | null; adoptions: number | null }) =>
        useReviewCounts(makeState(null), importsState(), null, null, null, null, placement, adoptions),
      { initialProps: { placement: null as number | null, adoptions: null as number | null } },
    );

    expect(result.current.placement).toBeNull();
    expect(result.current.adoptions).toBeNull();

    rerender({ placement: 12, adoptions: 3 });
    expect(result.current.placement).toBe(12);
    expect(result.current.adoptions).toBe(3);
  });
});

describe("tabCountText", () => {
  it("prints the bare number for every decision count", () => {
    // A unit on these pills would read as a fifth quantity: bundles, imports,
    // missing files and trash all count decisions or entries, and the number is
    // the same one the queue header prints.
    expect(tabCountText("bundles", 33)).toBe("33");
    expect(tabCountText("imports", 0)).toBe("0");
    expect(tabCountText("missing", 417)).toBe("417");
    expect(tabCountText("trash", 2)).toBe("2");
    // The two appended queues count decisions too, so their pills are the bare
    // number with no unit.
    expect(tabCountText("placement", 5)).toBe("5");
    expect(tabCountText("adoptions", 3)).toBe("3");
  });

  it("prints the unit on the one count that is not a decision count", () => {
    // Operations counts work in flight, so "1" alone would read as one
    // decision - the defect this label exists against.
    expect(tabCountText("operations", 1)).toBe("1 in flight");
    expect(tabCountText("operations", 0)).toBe("0 in flight");
    expect(tabCountText("operations", 12)).toBe("12 in flight");
  });

  it("keeps the en dash unknown, without a unit", () => {
    // "– in flight" would claim a count the queue has not read yet; the dash is
    // the whole answer.
    for (const key of [
      "bundles",
      "imports",
      "missing",
      "trash",
      "operations",
      "placement",
      "adoptions",
    ] as const) {
      expect(tabCountText(key, null)).toBe("\u2013");
    }
  });
});
