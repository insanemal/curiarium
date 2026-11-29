import { describe, expect, it } from "vitest";

import type { BundleDetectItem, BundleMatch } from "../../lib/api/bundles";
import type { ArchiveExtractResult } from "../../lib/api/imports";
import {
  CREATE_TRIGGER_LABEL,
  HIDDEN_COPY,
  HIDDEN_HINT,
  SETTLE_TIMEOUT_LINE,
  enrichActionLabel,
  hiddenReason,
  selectionCountLine,
  settlingLine,
  shapeCountsLine,
  showingLine,
  staleDismissalsLine,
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

describe("hiddenReason and its copy", () => {
  it("names the one bucket that hid every row, and both when they are mixed", () => {
    const created = makeRow({ existing_project_id: "p-1", existing_project_name: "Moai" });
    const dismissed = makeRow({ key: "B", dismissed: true });

    // A project outranks a dismissal, exactly as `rowBucket` says.
    expect(hiddenReason([created])).toBe("created");
    expect(hiddenReason([dismissed])).toBe("dismissed");
    expect(hiddenReason([created, dismissed])).toBe("mixed");
    expect(hiddenReason([{ ...created, dismissed: true }])).toBe("created");
  });

  it("says what an empty queue means, and how to leave it", () => {
    expect(HIDDEN_COPY.created).toBe("Every detected bundle has a project.");
    expect(HIDDEN_COPY.dismissed).toBe("Every detected bundle is dismissed.");
    // The mixed state is not either named one, so it names both.
    expect(HIDDEN_COPY.mixed).toBe(
      "Every detected bundle is dismissed or already has a project.",
    );
    expect(HIDDEN_HINT.created).toBe("Turn on Show created to see them.");
    expect(HIDDEN_HINT.dismissed).toBe("Turn on Show dismissed to see them.");
    // The mixed state offers both toggles instead of naming one instruction that
    // would be wrong for half the rows.
    expect(HIDDEN_HINT.mixed).toBeUndefined();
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

  it("says what the filter left of the visible rows", () => {
    expect(showingLine(2, 5)).toBe("Showing 2 of 5");
  });

  it("names the create door by its outcome, not by its subsystem", () => {
    expect(CREATE_TRIGGER_LABEL).toBe("Create project from this match");
  });
});
