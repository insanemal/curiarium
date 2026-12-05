// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { BundleDetectItem } from "../../lib/api/bundles";
import type { ConfidenceFilter, SegmentId } from "./bundleSegments";
import { segmentCounts } from "./bundleSegments";
import BundleFilterBar from "./BundleFilterBar";

function makeRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return {
    key: "Moai",
    rel_path: "import/Moai",
    title: "Moai",
    name_suggestion: "Moai statue",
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

/** Five rows whose segment counts PARTITION: 2 ready + 1 archive-only = 3
 *  awaiting, 1 already a project, 1 dismissed, 5 in all. */
const ROWS = [
  makeRow({ key: "ReadyA" }),
  makeRow({ key: "ReadyB" }),
  makeRow({
    key: "Zip",
    rel_path: "import/Zip.zip",
    status: "blocked",
    blocked_reason: "archive_only",
  }),
  makeRow({
    key: "Project",
    existing_project_id: "p-1",
    existing_project_name: "Held",
    existing_project_match: "marker",
  }),
  makeRow({ key: "Dismissed", dismissed: true }),
];

const COUNTS = segmentCounts(ROWS);

type Props = React.ComponentProps<typeof BundleFilterBar>;

function renderBar(overrides: Partial<Props> = {}) {
  const handlers = {
    onSegment: vi.fn(),
    onConfidence: vi.fn(),
    onQuery: vi.fn(),
  };
  const props: Props = {
    segment: "awaiting" as SegmentId,
    counts: COUNTS,
    confidence: "any" as ConfidenceFilter,
    query: "",
    ...handlers,
    ...overrides,
  };
  render(<BundleFilterBar {...props} />);
  return handlers;
}

afterEach(cleanup);

describe("BundleFilterBar segments", () => {
  it("prints all seven segments with their counts", () => {
    renderBar();

    const group = screen.getByRole("radiogroup", { name: "Show" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map(radio => radio.getAttribute("data-segment"))).toEqual([
      "awaiting",
      "ready",
      "extract",
      "not-scanned",
      "projects",
      "dismissed",
      "all",
    ]);

    // The count is the point of the ticket: "Awaiting 3", "All 5".
    const awaited = screen.getByRole("radio", { name: "Awaiting: 3" });
    expect(within(awaited).getByText("Awaiting")).toBeTruthy();
    expect(within(awaited).getByText("3")).toBeTruthy();
    expect(within(screen.getByRole("radio", { name: "All: 5" })).getByText("5")).toBeTruthy();
  });

  it("prints a partition: the three actionable segments sum to Awaiting and the single states to All", () => {
    renderBar();

    // Read straight off the rendered numbers, not off the fixture.
    const countOf = (id: string): number =>
      Number(
        screen
          .getByRole("radio", { name: new RegExp(`^${labelOf(id)}: `) })
          .querySelector(".sidebar-count")?.textContent,
      );

    expect(countOf("awaiting")).toBe(countOf("ready") + countOf("extract") + countOf("not-scanned"));
    expect(countOf("all")).toBe(
      countOf("ready") +
        countOf("extract") +
        countOf("not-scanned") +
        countOf("projects") +
        countOf("dismissed"),
    );
    expect(countOf("awaiting")).toBe(3);
    expect(countOf("all")).toBe(5);
  });

  it("hands a clicked segment to the host", () => {
    const bar = renderBar();

    fireEvent.click(screen.getByRole("radio", { name: "Already projects: 1" }));

    expect(bar.onSegment).toHaveBeenCalledWith("projects");
  });

  it("hands an arrowed segment to the host", () => {
    const bar = renderBar();

    fireEvent.keyDown(screen.getByRole("radio", { name: "Awaiting: 3" }), {
      key: "ArrowRight",
    });

    expect(bar.onSegment).toHaveBeenCalledWith("ready");
  });
});

describe("BundleFilterBar controls", () => {
  it("hands the confidence select's value up", () => {
    const bar = renderBar();

    const select = screen.getByRole("combobox", { name: "Confidence" }) as HTMLSelectElement;
    expect(select.value).toBe("any");
    expect(
      Array.from(select.options).map(option => [option.value, option.textContent]),
    ).toEqual([
      ["any", "Any"],
      ["high", "High"],
      ["medium", "Medium"],
      ["low", "Low"],
    ]);

    fireEvent.change(select, { target: { value: "medium" } });

    expect(bar.onConfidence).toHaveBeenCalledWith("medium");
  });

  it("hands every typed character up", () => {
    const bar = renderBar();

    const search = screen.getByRole("searchbox", { name: "Filter by name or path" });
    fireEvent.change(search, { target: { value: "moai" } });

    expect(bar.onQuery).toHaveBeenCalledWith("moai");
  });
});

/** The visible label for a segment id, so the partition test can find its radios. */
function labelOf(id: string): string {
  const labels: Record<string, string> = {
    awaiting: "Awaiting",
    ready: "Ready",
    extract: "Extract first",
    "not-scanned": "Not scanned",
    projects: "Already projects",
    dismissed: "Dismissed",
    all: "All",
  };
  return labels[id];
}
