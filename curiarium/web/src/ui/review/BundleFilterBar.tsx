// The bundle queue's toolbar: the segment bar that replaces the old chips and
// reveal toggles, the confidence select and the name/path filter.
//
// The segments are the screen's arithmetic made visible: every row belongs to
// exactly one of them, so the counts it prints PARTITION the total and the
// operator can never read two numbers that disagree about the same report. They
// come from `report.bundles` through `segmentCounts`, never from `report.counts`
// (whose totals describe the walk, not these rows).
//
// There is no select-all here: selection of every shown row belongs to the
// table's own header, where the rows it selects are.

import type { ReactElement } from "react";

import SearchField from "../primitives/SearchField";
import Segmented from "../primitives/Segmented";
import Select from "../primitives/Select";
import {
  SEGMENTS,
  type ConfidenceFilter,
  type SegmentId,
} from "./bundleSegments";

const CONFIDENCE_OPTIONS: readonly { value: ConfidenceFilter; label: string }[] = [
  { value: "any", label: "Any" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
];

type Props = {
  segment: SegmentId;
  onSegment: (segment: SegmentId) => void;
  /** How many rows each segment holds, from `segmentCounts(report.bundles)`. */
  counts: Record<SegmentId, number>;
  confidence: ConfidenceFilter;
  onConfidence: (filter: ConfidenceFilter) => void;
  query: string;
  onQuery: (query: string) => void;
};

/** The one toolbar: segments with their counts, the confidence band, the search. */
export default function BundleFilterBar({
  segment,
  onSegment,
  counts,
  confidence,
  onConfidence,
  query,
  onQuery,
}: Props): ReactElement {
  return (
    <div className="review-toolbar">
      <Segmented
        aria-label="Show"
        value={segment}
        onChange={id => onSegment(id as SegmentId)}
        options={SEGMENTS.map(option => ({
          id: option.id,
          label: option.label,
          count: counts[option.id],
        }))}
      />
      <Select
        label="Confidence"
        value={confidence}
        onChange={event => onConfidence(event.target.value as ConfidenceFilter)}
      >
        {CONFIDENCE_OPTIONS.map(option => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
      <SearchField
        label="Filter by name or path"
        placeholder="Filter by name or path"
        value={query}
        onChange={event => onQuery(event.target.value)}
      />
    </div>
  );
}
