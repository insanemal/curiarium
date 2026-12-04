/**
 * Pure geometry for the virtualized asset grid and list.
 *
 * Both views are chunked into fixed rows: the grid's rows hold `cols` cards, the
 * list's hold one row each. Row heights are not assumed to be uniform (a card's
 * square preview follows the column width; a list row can wrap; an expanded
 * supporting-files block or a notes editor changes either), so callers measure
 * them and feed the measurements back here as a sparse `heights` array:
 * `0`/`undefined` means "not measured yet" and the estimate is used instead.
 *
 * Everything in this module is pure so the geometry can be unit-tested without
 * a DOM. The density import is `import type` only, so it is erased at compile
 * time and this module stays free of React and of the DOM.
 */

import type { Density } from "./density";

/** Extra rows rendered above and below the viewport (and the column count). */
export const OVERSCAN_ROWS = 2;
/** Gap between cards and between rows, mirrored by `index.css` `.card-grid`. */
export const GRID_GAP_PX = 12;

/** The density-dependent width terms of one card, in CSS pixels. */
export type CardBox = {
  /** The minimum track width `--mv-card-min` the auto-fill grid packs to. */
  minWidth: number;
  /** `--mv-card-pad`, the body's block AND inline padding. */
  pad: number;
};

/**
 * `--mv-card-min` / `--mv-card-pad`, one entry per density. These are the SAME
 * numbers `index.css` declares on `html` and `html[data-density="compact"]`, so
 * the column count and the row estimate cannot drift from what the card lays
 * out. `virtualGrid.test.ts` parses the stylesheet and fails if they do.
 */
export const CARD_BOX: Record<Density, CardBox> = {
  comfortable: { minWidth: 176, pad: 10 },
  compact: { minWidth: 140, pad: 8 },
};

/**
 * The card's density-independent vertical terms UNDER the square preview: the
 * name line (`--mv-lh-sm`, 18 px), the fact line's 2 px top margin and the fact
 * line itself (18 px). `virtualGrid.test.ts` parses `--mv-lh-sm` out of
 * `index.css` and derives this term as `2 * lh + 2`, so a type-scale retune
 * moves the estimate in the same commit instead of drifting silently.
 *
 * The card's two 1 px borders are deliberately NOT here. The preview is
 * `aspect-ratio: 1/1` inside those borders, so it measures `columnWidth - 2`
 * and the borders cancel exactly against the 2 px it loses. Adding them would
 * double-count.
 */
export const CARD_TEXT_PX = 38;

/** `--mv-row-h`, the height of one list row, per density. */
export const ROW_HEIGHT: Record<Density, number> = { comfortable: 36, compact: 28 };

/** The density's list-row height: `--mv-row-h`, 36 comfortable / 28 compact. */
export function rowHeight(density: Density): number {
  return ROW_HEIGHT[density];
}

function finiteOrZero(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

/**
 * Number of columns an auto-fill grid of `minWidth` tracks fits in `width` CSS
 * pixels, i.e. how many `minWidth + gap` strides fit once `gap` is added to the
 * container for the trailing gutter the last column does not occupy.
 */
export function colsForWidth(width: number, density: Density = "comfortable"): number {
  const safeWidth = finiteOrZero(width);
  const { minWidth } = CARD_BOX[density];
  return Math.max(
    1,
    Math.floor((safeWidth + GRID_GAP_PX) / (minWidth + GRID_GAP_PX)),
  );
}

/**
 * The width one card of that grid actually gets: the container less the gaps
 * between the columns, shared out. This is the number the card's square preview
 * is as wide as, so it is what the row estimate starts from.
 */
export function columnWidthFor(width: number, density: Density = "comfortable"): number {
  const safeWidth = finiteOrZero(width);
  const cols = colsForWidth(safeWidth, density);
  return (safeWidth - GRID_GAP_PX * (cols - 1)) / cols;
}

/**
 * Height assumed for a grid row until it has actually been measured: the card's
 * outer width, plus its block padding twice, plus {@link CARD_TEXT_PX}, rounded
 * up to a multiple of 4.
 *
 * The box is DERIVED, not measured: there is no browser harness in
 * `curiarium/web` and jsdom returns zero rects, so the estimate is built from
 * the same tokens the card's CSS uses. The derivation, at 1440 px in Neon
 * Purple's comfortable density: the rail takes 264 and the page's gutter 24 a
 * side, leaving 1128; six 176 px tracks plus five 12 px gaps fit exactly, so a
 * column is (1128 - 60) / 6 = 178; 178 + 2 x 10 + 38 = 236. Compact at 1144:
 * seven 140 px tracks plus six 12 px gaps fit, so a column is 1072 / 7; rounded
 * to 153 that is 153 + 2 x 8 + 38 = 207, and rounding up to the next multiple of
 * 4 gives 208.
 *
 * A slight overshoot is safer than an undershoot for scroll stability; the
 * grouped mode is the non-virtualised safety net. Residual error self-corrects
 * through the row observers.
 */
export function estimatedRowHeight(density: Density, columnWidth: number): number {
  const raw = Math.round(finiteOrZero(columnWidth)) + 2 * CARD_BOX[density].pad + CARD_TEXT_PX;
  return Math.ceil(raw / 4) * 4;
}

/**
 * The estimate a grid uses before its container has been measured at all - the
 * first paint, and every jsdom render. It is the comfortable density's estimate
 * at its minimum column width, which happens to be the same 236 a 1440 px
 * comfortable container measures, so a test's arithmetic and a browser's layout
 * agree.
 */
export const ESTIMATED_ROW_HEIGHT = estimatedRowHeight(
  "comfortable",
  CARD_BOX.comfortable.minWidth,
);

function isPositive(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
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
