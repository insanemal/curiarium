/**
 * Pure geometry for the virtualized asset grid.
 *
 * The grid is chunked into fixed rows of `cols` cards. Row heights are not
 * assumed to be uniform (missing banner, prepared-print block, expanded
 * supporting files, wrapped tags and the notes editor all change a card's
 * height), so callers measure them and feed the measurements back here as a
 * sparse `heights` array: `0`/`undefined` means "not measured yet" and the
 * estimate is used instead.
 *
 * Everything in this module is pure so the geometry can be unit-tested
 * without a DOM. The density import is `import type` only, so it is erased at
 * compile time and this module stays free of React and of the DOM.
 */

import type { Density } from "./density";

/** Minimum width of one card, mirrored by the grid's `grid-template-columns`. */
export const CARD_MIN_WIDTH_PX = 260;
/** Gap between cards and between rows, mirrored by Tailwind's `gap-4`. */
export const GRID_GAP_PX = 16;
/** Extra rows rendered above and below the viewport (and the column count). */
export const OVERSCAN_ROWS = 2;

/** A card's 1 px border on each side. */
export const CARD_BORDER_PX = 2;
/** The name line (`text-sm`). */
export const CARD_NAME_PX = 20;
/** The fact line (`text-[11px]`). */
export const CARD_FACT_PX = 15;
/** The filename line (`text-[11px]`). */
export const CARD_FILENAME_PX = 15;
/** The attribution line (`text-xs`). */
export const CARD_ATTRIBUTION_PX = 16;
/** The tag row: a `TagBadge` or the "No tags" span. */
export const CARD_TAG_ROW_PX = 22;
/** The footer row: the `Select` checkbox and the kebab trigger. */
export const CARD_FOOTER_PX = 28;
/** How many `gap`-sized gaps separate the body's blocks. */
export const CARD_BODY_GAPS = 5;

/**
 * The density-dependent part of a card's box, in CSS pixels: the preview's
 * height and the body's padding and gap. These are the SAME numbers the
 * stylesheet's `--mv-density-*` tokens carry, so the estimate below cannot
 * drift from what the card actually renders.
 */
export const CARD_BOX = {
  comfortable: { preview: 160, pad: 12, gap: 8 },
  compact: { preview: 128, pad: 8, gap: 6 },
} as const;

/** Sum of the density-independent vertical terms of a card's box. */
export const CARD_FIXED_PX =
  CARD_BORDER_PX +
  CARD_NAME_PX +
  CARD_FACT_PX +
  CARD_FILENAME_PX +
  CARD_ATTRIBUTION_PX +
  CARD_TAG_ROW_PX +
  CARD_FOOTER_PX;

/**
 * Height assumed for a row until it has actually been measured, itemised from
 * the card's box for `density` and rounded up to a multiple of 4.
 *
 * The box is DERIVED, not measured: there is no browser harness in
 * `curiarium/web` and jsdom returns zero rects, so the estimate is built from
 * the same tokens the card's CSS uses - the density's preview height plus two
 * paddings plus the fixed type/footer terms plus one gap per body gap. A
 * slight overshoot is safer than an undershoot for scroll stability; the
 * grouped mode is the non-virtualised safety net.
 */
export function estimatedRowHeight(density: Density): number {
  const box = CARD_BOX[density];
  const raw =
    box.preview +
    2 * box.pad +
    CARD_FIXED_PX +
    CARD_BODY_GAPS * box.gap;
  return Math.ceil(raw / 4) * 4;
}

/** The default (comfortable) row height: 344 px. */
export const ESTIMATED_ROW_HEIGHT = estimatedRowHeight("comfortable");

function isPositive(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** Number of cards per row for a container of `width` CSS pixels. */
export function colsForWidth(width: number): number {
  const safeWidth = Number.isFinite(width) ? Math.max(0, width) : 0;
  return Math.max(
    1,
    Math.floor((safeWidth + GRID_GAP_PX) / (CARD_MIN_WIDTH_PX + GRID_GAP_PX)),
  );
}

/** Split a flat item list into rows of at most `cols` items (at least 1). */
export function chunkRows<T>(items: readonly T[], cols: number): T[][] {
  const perRow = Number.isFinite(cols) && cols >= 1 ? Math.floor(cols) : 1;
  const rows: T[][] = [];
  for (let start = 0; start < items.length; start += perRow) {
    rows.push(items.slice(start, start + perRow));
  }
  return rows;
}

/** Height used for a row: its measurement, or the estimate while unmeasured. */
export function rowHeightAt(
  heights: readonly number[],
  index: number,
  estimate = ESTIMATED_ROW_HEIGHT,
): number {
  const measured = heights[index];
  return isPositive(measured) ? measured : estimate;
}

/**
 * Top offset of every row, including the gap that precedes it. `tops[0]` is
 * always 0 and adjacent rows are `height + gap` apart.
 */
export function rowOffsets(
  heights: readonly number[],
  estimate = ESTIMATED_ROW_HEIGHT,
  gap = GRID_GAP_PX,
): number[] {
  const tops = new Array<number>(heights.length);
  let cursor = 0;
  for (let index = 0; index < heights.length; index += 1) {
    tops[index] = cursor;
    cursor += rowHeightAt(heights, index, estimate) + gap;
  }
  return tops;
}

/** Full scroll height of the rows, including the gaps between them. */
export function rowsTotal(
  heights: readonly number[],
  estimate = ESTIMATED_ROW_HEIGHT,
  gap = GRID_GAP_PX,
): number {
  if (!heights.length) return 0;
  let total = 0;
  for (let index = 0; index < heights.length; index += 1) {
    total += rowHeightAt(heights, index, estimate);
  }
  return total + gap * (heights.length - 1);
}

export type VirtualWindow = { startRow: number; endRow: number };

export type VirtualWindowInput = {
  /** Scroll offset of the grid's top above the viewport's top, in pixels. */
  offset: number;
  viewportHeight: number;
  /** Per-row top offsets from {@link rowOffsets}. */
  tops: readonly number[];
  /** Total height from {@link rowsTotal}. */
  total: number;
  overscanRows?: number;
};

/** Last row whose top is at or above `y` (binary search over `tops`). */
function lastRowAtOrAbove(tops: readonly number[], y: number): number {
  let low = 0;
  let high = tops.length - 1;
  let found = 0;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (tops[middle] <= y) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

/**
 * Rows to render for a viewport. Always in range: `startRow >= 0`,
 * `endRow <= rowCount - 1`, and `endRow < startRow` only when there is nothing
 * to render. An offset past the end of the content (the list shrank under a
 * deep scroll position) yields the last rows rather than an out-of-range
 * window.
 */
export function computeVirtualWindow({
  offset,
  viewportHeight,
  tops,
  total,
  overscanRows = OVERSCAN_ROWS,
}: VirtualWindowInput): VirtualWindow {
  const rowCount = tops.length;
  if (rowCount === 0 || !(total > 0)) {
    return { startRow: 0, endRow: -1 };
  }

  const maxOffset = Math.max(0, total - 1);
  const safeOffset = Number.isFinite(offset)
    ? Math.min(Math.max(0, offset), maxOffset)
    : 0;
  const safeViewportHeight = Number.isFinite(viewportHeight)
    ? Math.max(0, viewportHeight)
    : 0;
  const viewportBottom = safeOffset + Math.max(safeViewportHeight, 1);
  const overscan = Number.isFinite(overscanRows) ? Math.max(0, Math.floor(overscanRows)) : 0;

  const firstVisible = lastRowAtOrAbove(tops, safeOffset);
  const lastVisible = lastRowAtOrAbove(tops, viewportBottom - 1);
  const startRow = Math.max(0, firstVisible - overscan);
  const endRow = Math.min(rowCount - 1, lastVisible + overscan);

  return { startRow, endRow: Math.max(startRow, endRow) };
}
