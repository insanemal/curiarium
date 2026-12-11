import { describe, expect, it } from "vitest";

import type { BundleDetectItem, BundleMatch } from "../../lib/api/bundles";
import type { ArchiveExtractResult } from "../../lib/api/imports";
import { createdProjectLine } from "./bundleRows";
import {
  NEVER_MEASURED_LINE,
  PRIMARY_LABELS,
  changedSinceLastPassLine,
  coverageLine,
  freshnessLine,
  SETTLE_TIMEOUT_LINE,
  detectedLine,
  enrichActionLabel,
  primaryLabelFor,
  rowsLine,
  selectionCountLine,
  settlingLine,
  shapeCountsLine,
  staleDismissalsLine,
  stateSentence,
  truncationLine,
} from "./bundleQueueCopy";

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

function makeMatch(overrides: Partial<BundleMatch> = {}): BundleMatch {
  return {
    shape: "one-project",
    rule: "engine:one-project",
    confidence: "high",
    model_count: 3,
    image_count: 1,
    text_count: 2,
    other_count: 0,
    note: null,
    creatable: true,
    ...overrides,
  };
}

function makeExtract(path = "import/Moai.zip"): ArchiveExtractResult {
  return {
    path,
    destination: "import/Moai",
    files: 2,
    bytes: 2560,
    already_present: false,
    scan_started: false,
  };
}

describe("detectedLine", () => {
  const summary = { found: 186, awaiting: 33, projects: 153, dismissed: 0 };

  it("says the found count and the three state counts", () => {
    expect(detectedLine({ at: null, ...summary })).toBe(
      "186 found: 33 awaiting, 153 already projects, 0 dismissed",
    );
  });

  it("prefixes the local clock when the walk is stamped", () => {
    const line = detectedLine({ at: Date.UTC(2026, 0, 2, 13, 56), ...summary });

    expect(line).toContain("186 found: 33 awaiting, 153 already projects, 0 dismissed");
    // The clock is the one formatter's, not a second one invented here.
    expect(line).toMatch(/^Detected \d{1,2}:\d{2}(?:\s?[ap]m)? \u00b7 \d+ found: /i);
  });
});

describe("rowsLine", () => {
  it("names the painted rows against the scrollable total, never a filter", () => {
    expect(rowsLine(2, 5)).toBe("2 of 5 rows \u00b7 scroll for more");
    expect(rowsLine(0, 5)).toBe("0 of 5 rows \u00b7 scroll for more");
  });

  it("says only the total once every row is painted, in the singular too", () => {
    expect(rowsLine(5, 5)).toBe("5 rows");
    expect(rowsLine(7, 5)).toBe("5 rows");
    expect(rowsLine(1, 1)).toBe("1 row");
    expect(rowsLine(0, 0)).toBe("0 rows");
  });

  it("never restates the retired Showing sentence", () => {
    expect(rowsLine(2, 5)).not.toContain("Showing");
    expect(rowsLine(5, 5)).not.toContain("Showing");
  });
});

describe("PRIMARY_LABELS and primaryLabelFor", () => {
  it("gives each state its one door, and the two settled states none", () => {
    expect(PRIMARY_LABELS).toEqual({
      ready: "Create project",
      "extract-first": "Extract and create project",
      "not-scanned": "Scan this folder",
      "already-project": null,
      dismissed: null,
    });
  });

  it("adds the row's file count to an actionable state", () => {
    expect(primaryLabelFor("ready", 3)).toBe("Create project \u00b7 3 files");
    expect(primaryLabelFor("ready", 1)).toBe("Create project \u00b7 1 file");
    expect(primaryLabelFor("extract-first", 2)).toBe(
      "Extract and create project \u00b7 2 files",
    );
    expect(primaryLabelFor("not-scanned", 12)).toBe("Scan this folder \u00b7 12 files");
  });

  it("says nothing extra for a zero or an unknown count", () => {
    for (const files of [0, null, undefined] as const) {
      expect(primaryLabelFor("ready", files)).toBe("Create project");
    }
    expect(primaryLabelFor("ready")).toBe("Create project");
  });

  it("offers no door for the two settled states, with or without a count", () => {
    for (const state of ["already-project", "dismissed"] as const) {
      expect(primaryLabelFor(state)).toBeNull();
      expect(primaryLabelFor(state, 9)).toBeNull();
    }
  });
});

describe("stateSentence", () => {
  const project = makeRow({
    existing_project_id: "project-7",
    existing_project_name: "Moai statue",
    existing_project_match: "marker",
  });

  it("says which project an already-project row belongs to", () => {
    expect(stateSentence(project)).toBe(createdProjectLine(project));
    expect(stateSentence(project)).toBe("Already created as project Moai statue");
  });

  it("says what a dismissal means and how to undo it", () => {
    expect(stateSentence(makeRow({ dismissed: true }))).toBe(
      "This bundle is dismissed. Undo dismiss puts it back in the queue.",
    );
  });

  it("returns null for the three actionable states, whose door is the sentence", () => {
    expect(stateSentence(makeRow({ status: "ready" }))).toBeNull();
    expect(
      stateSentence(
        makeRow({
          rel_path: "Import/Ghost.zip",
          status: "blocked",
          blocked_reason: "archive_only",
        }),
      ),
    ).toBeNull();
    expect(
      stateSentence(makeRow({ status: "blocked", blocked_reason: "unresolved_directory" })),
    ).toBeNull();
  });

  it("does not give a refused-but-on-disk row the project sentence", () => {
    const refused = makeRow({
      status: "blocked",
      blocked_reason: "unresolved_directory",
      assets_total: 9,
      existing_project_id: "project-refused",
      existing_project_name: "Held elsewhere",
      existing_project_match: "assets",
    });
    expect(stateSentence(refused)).toBeNull();
  });
});

describe("settlingLine and the settle timeout", () => {
  it("names one archive by its path and several by their count", () => {
    expect(settlingLine([makeExtract()])).toContain("Extracting import/Moai.zip");
    expect(settlingLine([makeExtract("a.zip"), makeExtract("b.zip")])).toContain(
      "Extracting 2 archives",
    );
    // The queue's promise to update itself is part of the sentence: it is why
    // the operator must not press Refresh.
    expect(settlingLine([makeExtract()])).toContain("This queue updates itself.");
  });

  it("leaves a timeout with one instruction, and that instruction clears it", () => {
    expect(SETTLE_TIMEOUT_LINE).toBe(
      "The library scan is taking longer than expected. Refresh the queue when it finishes.",
    );
  });
});

describe("shapeCountsLine", () => {
  it("says every count the chosen shape would import", () => {
    expect(shapeCountsLine(makeMatch())).toBe("3 models, 1 images, 2 texts, 0 other");
  });

  it("prints an unknown count as the en dash, never a plausible zero", () => {
    const line = shapeCountsLine(
      makeMatch({ model_count: null as unknown as number }),
    );
    expect(line.startsWith("\u2013 models")).toBe(true);
  });
});

describe("enrichActionLabel", () => {
  it("offers the first pass for a row with a source, a gap and no page record", () => {
    expect(
      enrichActionLabel(
        makeRow({ source_url: "https://example.test/thing/1", assets_total: 4 }),
      ),
    ).toBe("Enrich from source page");
  });

  it("offers only a re-check once the page has answered", () => {
    expect(
      enrichActionLabel(
        makeRow({
          source_url: "https://example.test/thing/1",
          licence: "CC BY",
          creator: "ada",
          enrichment: {
            source_url: "https://example.test/thing/1",
            fields: [],
            fetched_at: "2026-01-01T00:00:00Z",
          },
        }),
      ),
    ).toBe("Re-check source page");
  });

  it("offers nothing to a row that names no source page", () => {
    expect(enrichActionLabel(makeRow({ source_url: null }))).toBeNull();
  });
});

describe("the queue's plain lines", () => {
  it("says how many bundles a truncated walk left off", () => {
    expect(truncationLine(20, 40, 20)).toBe(
      "Showing 20 of 40 \u2014 20 bundles are not in this list.",
    );
  });

  it("counts stale dismissals in the singular and the plural", () => {
    expect(staleDismissalsLine(1)).toBe("1 dismissal no longer match a bundle on disk.");
    expect(staleDismissalsLine(3)).toBe("3 dismissals no longer match a bundle on disk.");
  });

  it("speaks the selection once, and says nothing is selected when nothing is", () => {
    expect(selectionCountLine(0)).toBe("No bundles selected");
    expect(selectionCountLine(1)).toBe("1 bundle selected");
    expect(selectionCountLine(3)).toBe("3 bundles selected");
  });
});

describe("the cache-era lines (Mf-nogz)", () => {
  it("says a never-measured scope is pending, never that it is empty", () => {
    expect(NEVER_MEASURED_LINE).toContain("has not been measured");
    expect(NEVER_MEASURED_LINE).toContain("queue fills in");
  });

  it("reports the pass's own coverage sentence and its four buckets", () => {
    expect(
      coverageLine({
        message: "3 of 5 archive(s) peeked, 1 not yet visited, 1 unpeekable (only .zip is readable)",
        in_flight: true,
      }),
    ).toContain("3 of 5");
    expect(coverageLine(undefined)).toBeNull();
  });

  it("marks each stale reason in words, and says nothing for a fresh row", () => {
    expect(freshnessLine(makeRow())).toBeNull();
    expect(freshnessLine(makeRow({ freshness: "stale-fingerprint" }))).toContain("changed on disk");
    expect(freshnessLine(makeRow({ freshness: "stale-vocab" }))).toContain("vocabulary");
    expect(freshnessLine(makeRow({ freshness: "never-measured" }))).toContain("not been measured");
  });

  it("flags a decision that flipped since the last pass", () => {
    expect(changedSinceLastPassLine(makeRow())).toBeNull();
    expect(changedSinceLastPassLine(makeRow({ changed_since_last_pass: true }))).toContain(
      "changed since the last pass",
    );
  });
});
