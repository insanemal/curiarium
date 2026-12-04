import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useDensityMode } from "../lib/density";
import {
  CARD_BOX,
  GRID_GAP_PX,
  OVERSCAN_ROWS,
  colsForWidth,
  columnWidthFor,
  computeVirtualWindow,
  estimatedRowHeight,
  rowHeight,
  rowOffsets,
  rowsTotal,
  type VirtualWindow,
} from "../lib/virtualGrid";

/**
 * Virtualization for the flat asset grid and the flat asset list.
 *
 * Only the rows covering the viewport (plus {@link OVERSCAN_ROWS} on each side)
 * are rendered. Row heights are measured with a `ResizeObserver` when the
 * runtime has one (jsdom and other CSS-less environments do not), and fall back
 * to an estimate until a real measurement exists.
 *
 * The two views differ in exactly three numbers, and `mode` is what selects
 * them: the grid packs `colsForWidth(width)` cards into a row, estimates that
 * row from the card's own square preview at the measured column width, and
 * spaces rows by {@link GRID_GAP_PX}; the list holds one row per item, estimates
 * `rowHeight(density)` and has no gap (the row borders separate it). The scroll,
 * measurement, retention and re-anchoring machinery below is shared verbatim, so
 * the list view could not drift from the grid even if someone tried.
 *
 * The scroll container is either an explicit `scrollElementRef` (the app's
 * `<main>`), or the window when the ref is absent/null. The listener is not
 * bound to that node: it observes scrolls through a capture-phase listener on
 * `document` and reads the ref fresh at compute time, so a scroller attached
 * after the first commit (or replaced later) still drives the window. The
 * offset is derived from element rects only — never from
 * `scrollTop + rect delta` — because that combination cannot be reproduced
 * faithfully in jsdom.
 *
 * The window fallback is for callers/embedders that do not own a scroll
 * container (the app always passes the `<main>` ref); it has no scroll
 * compensation or resize re-anchoring.
 */

/** Which view is being virtualised. The two share every mechanism but the maths. */
export type VirtualRowsMode = "grid" | "list";

export type VirtualRowsOptions = {
  /** Scroll container. When absent (or null) the window is used. */
  scrollElementRef?: React.RefObject<HTMLElement | null>;
  /** Flat, already-sorted items; only `id` is used, for height-cache retention. */
  items: readonly { id: string }[];
  /** Cards per row before the container has been measured (grid mode only). */
  cols: number;
  /**
   * `grid` packs cards into rows; `list` renders one item per row with no gap.
   * Defaults to `grid` so an existing call site keeps its geometry.
   */
  mode?: VirtualRowsMode;
};

export type VirtualRowsResult = {
  /** Effective cards per row (from the measured container width when known). */
  cols: number;
  rowCount: number;
  startRow: number;
  endRow: number;
  /** Distance between adjacent rows: {@link GRID_GAP_PX} in grid mode, 0 in list. */
  gap: number;
  /** Height of the spacer above the rendered rows (excluding the flex gap). */
  topSpacer: number;
  /** Height of the spacer below the rendered rows (excluding the flex gap). */
  bottomSpacer: number;
  /**
   * Callback ref for the flat grid wrapper. Attach it with `ref={...}`: the
   * wrapper is only mounted for the flat sorts, so its width observation has to
   * follow the element rather than run once on mount.
   */
  setGridWrapRef: (element: HTMLDivElement | null) => void;
  setRowRef: (rowIndex: number) => (element: HTMLElement | null) => void;
};

type RowRange = VirtualWindow;

const EMPTY_RANGE: RowRange = { startRow: 0, endRow: -1 };
const FALLBACK_VIEWPORT_HEIGHT = 768;
/** Sub-pixel measurements below this are layout noise, not a real change. */
const HEIGHT_EPSILON = 0.5;
/** Sparse, immutable row-height cache: `undefined`/`0` means unmeasured. */
const EMPTY_HEIGHTS: number[] = [];

function windowHeight(): number {
  if (typeof window === "undefined") return FALLBACK_VIEWPORT_HEIGHT;
  return window.innerHeight || FALLBACK_VIEWPORT_HEIGHT;
}

function viewportHeightFor(scrollElement: HTMLElement | null): number {
  if (scrollElement) {
    return scrollElement.clientHeight || windowHeight();
  }
  return windowHeight();
}

/**
 * Whether a scroll event can move this grid. Scroll events do not bubble, but
 * the capture phase still visits every ancestor, so one capture listener on
 * `document` observes the scroll of *any* element. Only the grid's own scroll
 * containers qualify: an ancestor of the rendered grid wrapper moves it, while
 * a scroll inside the wrapper (a card's own overflow) cannot. Non-element
 * targets are the window's scroll and resize, which always count.
 */
function scrollsTheGrid(event: Event, gridWrap: HTMLElement | null): boolean {
  const target = event.target;
  if (!(target instanceof Element)) return true;
  return gridWrap !== null && target.contains(gridWrap);
}

/**
 * Row index of the currently focused element, if it lives inside a rendered
 * row. Used to pin the row under the focus so keyboard navigation inside a
 * card never has the card unmounted mid-interaction.
 */
function focusedRowIndex(): number | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  if (!active || active === document.body) return null;
  const row = typeof active.closest === "function"
    ? active.closest("[data-row-index]")
    : null;
  if (!row) return null;
  const index = Number(row.getAttribute("data-row-index"));
  return Number.isInteger(index) ? index : null;
}

/** Widen/trim the sparse cache to exactly one entry per rendered row. */
function heightsForRowCount(cache: readonly number[], rowCount: number): number[] {
  if (cache.length === rowCount) return cache as number[];
  const list = new Array<number>(rowCount);
  for (let index = 0; index < rowCount; index += 1) {
    list[index] = cache[index] ?? 0;
  }
  return list;
}

export function useVirtualRows({
  scrollElementRef,
  items,
  cols: seedCols,
  mode = "grid",
}: VirtualRowsOptions): VirtualRowsResult {
  const gridWrapRef = useRef<HTMLDivElement | null>(null);
  const widthObserverRef = useRef<ResizeObserver | null>(null);
  /** Last reported container width; guards against sub-pixel observer churn. */
  const measuredWidthRef = useRef(0);
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const density = useDensityMode();
  const listMode = mode === "list";
  // The list has no columns to fit, so its one row spans the container. Until a
  // width is measured the grid estimates from its minimum column width, which is
  // the narrowest a card can be - the same number `ESTIMATED_ROW_HEIGHT` states.
  const cols = listMode
    ? 1
    : measuredWidth > 0
      ? colsForWidth(measuredWidth, density)
      : seedCols;
  const columnWidth = measuredWidth > 0
    ? columnWidthFor(measuredWidth, density)
    : CARD_BOX[density].minWidth;
  const gap = listMode ? 0 : GRID_GAP_PX;
  const itemCount = items.length;
  const rowCount = cols > 0 ? Math.ceil(itemCount / cols) : 0;
  const estimate = listMode ? rowHeight(density) : estimatedRowHeight(density, columnWidth);

  // Sparse row-height cache. Measurements are written from callback refs and
  // `ResizeObserver` callbacks, so the cached array is mirrored in a ref for
  // those imperative paths while state drives the re-render.
  const [cachedHeights, setCachedHeights] = useState<number[]>(EMPTY_HEIGHTS);
  const heightsRef = useRef<number[]>(cachedHeights);

  const heights = useMemo(
    () => heightsForRowCount(cachedHeights, rowCount),
    [cachedHeights, rowCount],
  );

  const tops = useMemo(() => rowOffsets(heights, estimate, gap), [heights, estimate, gap]);
  const total = useMemo(() => rowsTotal(heights, estimate, gap), [heights, estimate, gap]);

  // Latest geometry for the imperative (scroll/measurement) paths.
  const geometryRef = useRef({ tops, total, rowCount });
  geometryRef.current = { tops, total, rowCount };

  /** The active density's row estimate, for the scroll-compensation baseline. */
  const estimateRef = useRef(estimate);
  estimateRef.current = estimate;

  const [range, setRange] = useState<RowRange>(EMPTY_RANGE);
  const rangeRef = useRef<RowRange>(EMPTY_RANGE);
  /** First *visible* row (no overscan), used to decide scroll compensation. */
  const visibleStartRef = useRef(0);

  const applyRange = useCallback((next: RowRange) => {
    const previous = rangeRef.current;
    if (previous.startRow === next.startRow && previous.endRow === next.endRow) {
      return;
    }
    rangeRef.current = next;
    setRange(next);
  }, []);

  const computeNow = useCallback(() => {
    const gridWrap = gridWrapRef.current;
    const scrollElement = scrollElementRef?.current ?? null;
    const { tops: currentTops, total: currentTotal, rowCount: rows } = geometryRef.current;
    if (!gridWrap || rows === 0) {
      applyRange(EMPTY_RANGE);
      return;
    }

    const gridRect = gridWrap.getBoundingClientRect();
    const scrollerRect = scrollElement ? scrollElement.getBoundingClientRect() : null;
    // Element mode: how far the grid's top has scrolled above the container's
    // top. Window mode: how far it has scrolled above the viewport's top.
    const rawOffset = scrollerRect ? scrollerRect.top - gridRect.top : -gridRect.top;
    const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;
    const viewportHeight = viewportHeightFor(scrollElement);

    const visible = computeVirtualWindow({
      offset,
      viewportHeight,
      tops: currentTops,
      total: currentTotal,
      overscanRows: 0,
    });
    if (visible.endRow >= 0) {
      visibleStartRef.current = visible.startRow;
    }
    const next = computeVirtualWindow({
      offset,
      viewportHeight,
      tops: currentTops,
      total: currentTotal,
      overscanRows: OVERSCAN_ROWS,
    });
    const focusedRow = focusedRowIndex();
    if (focusedRow !== null && focusedRow >= 0 && focusedRow < rows) {
      // Keyboard/focus pinning: a row holding the focus must not be unmounted
      // mid-interaction. The pin is capped at roughly one window so that a long
      // scrollbar drag while a card control still holds focus cannot inflate the
      // DOM back to the full library.
      const visibleRows = visible.endRow >= visible.startRow
        ? visible.endRow - visible.startRow + 1
        : 1;
      const pinBudget = visibleRows + OVERSCAN_ROWS * 2;
      const distance = focusedRow < next.startRow
        ? next.startRow - focusedRow
        : Math.max(0, focusedRow - next.endRow);
      if (distance <= pinBudget) {
        next.startRow = Math.min(next.startRow, focusedRow);
        next.endRow = Math.max(next.endRow, focusedRow);
      }
    }
    applyRange(next);
  }, [applyRange, scrollElementRef]);

  const computeRef = useRef(computeNow);
  computeRef.current = computeNow;

  // ---- scroll / resize, rAF-throttled -------------------------------------

  const frameRef = useRef<{ kind: "raf" | "timeout"; id: number } | null>(null);

  const schedule = useCallback(() => {
    if (frameRef.current) return;
    if (typeof requestAnimationFrame === "function") {
      const id = requestAnimationFrame(() => {
        frameRef.current = null;
        computeRef.current();
      });
      frameRef.current = { kind: "raf", id };
    } else if (typeof window !== "undefined") {
      const id = window.setTimeout(() => {
        frameRef.current = null;
        computeRef.current();
      }, 0);
      frameRef.current = { kind: "timeout", id };
    }
  }, []);

  const cancelScheduled = useCallback(() => {
    const frame = frameRef.current;
    frameRef.current = null;
    if (!frame) return;
    if (frame.kind === "raf" && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frame.id);
    } else if (frame.kind === "timeout") {
      window.clearTimeout(frame.id);
    }
  }, []);

  useEffect(() => cancelScheduled, [cancelScheduled]);

  // A scroll listener bound to one node dies with that node. The app's `<main>`
  // may not exist yet when this effect first runs, and a scroller that is
  // replaced later would leave the window frozen: assets below the first
  // viewport become unreachable while every test stays green. Element scroll
  // events do not bubble, so a capture-phase listener on `document` observes
  // the scroll of whichever element actually scrolls, and the node behind the
  // offset math is read fresh from the ref at compute time. Resize and window
  // scrolling stay on `window`.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onScroll = (event: Event) => {
      if (!scrollsTheGrid(event, gridWrapRef.current)) return;
      schedule();
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    // Re-run once here: the parent's ref may have been attached after this
    // hook's layout effects, which would have left `computeNow` on the window
    // fallback for the very first paint.
    computeRef.current();
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      cancelScheduled();
    };
  }, [cancelScheduled, schedule]);

  // ---- row height measurement --------------------------------------------

  /** Height change of a row above the viewport top must not move the content. */
  const setRowHeight = useCallback(
    (rowIndex: number, height: number) => {
      if (!(height > 0) || !Number.isFinite(height)) return;
      const measured = Math.round(height * 100) / 100;
      // The compensation baseline is the estimate the spacers currently use, so
      // the first real measurement of a row must move the scroll position by
      // the difference from the *active* density's estimate, not from 344.
      const previous = heightsRef.current[rowIndex] ?? estimateRef.current;
      if (Math.abs(previous - measured) < HEIGHT_EPSILON) return;
      const scrollElement = scrollElementRef?.current ?? null;
      if (scrollElement && rowIndex < visibleStartRef.current) {
        // Assignment only: `Element.scrollTo` does not exist in jsdom.
        scrollElement.scrollTop = Math.max(
          0,
          scrollElement.scrollTop + (measured - previous),
        );
      }
      const next = heightsRef.current.slice();
      next[rowIndex] = measured;
      heightsRef.current = next;
      setCachedHeights(next);
    },
    [scrollElementRef],
  );

  const setRowHeightRef = useRef(setRowHeight);
  setRowHeightRef.current = setRowHeight;

  const rowElementsRef = useRef(new Map<number, HTMLElement>());
  const rowIndexByElementRef = useRef(new WeakMap<Element, number>());
  const rowRefCacheRef = useRef(new Map<number, (element: HTMLElement | null) => void>());
  const rowObserverRef = useRef<ResizeObserver | null>(null);

  const setRowRef = useCallback((rowIndex: number) => {
    const cached = rowRefCacheRef.current.get(rowIndex);
    if (cached) return cached;
    const rowRef = (element: HTMLElement | null) => {
      const elements = rowElementsRef.current;
      const previous = elements.get(rowIndex);
      if (previous) {
        elements.delete(rowIndex);
        if (previous !== element) rowObserverRef.current?.unobserve(previous);
      }
      if (!element) return;
      elements.set(rowIndex, element);
      rowIndexByElementRef.current.set(element, rowIndex);
      rowObserverRef.current?.observe(element);
      // Measure on attach as well: the row is already laid out here, and jsdom
      // (no ResizeObserver) simply reports 0, which is ignored.
      setRowHeightRef.current(rowIndex, element.getBoundingClientRect().height);
    };
    rowRefCacheRef.current.set(rowIndex, rowRef);
    return rowRef;
  }, []);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const rowIndex = rowIndexByElementRef.current.get(entry.target);
        if (rowIndex === undefined) continue;
        const element = entry.target as HTMLElement;
        const height = entry.contentRect?.height || element.getBoundingClientRect().height;
        setRowHeightRef.current(rowIndex, height);
      }
    });
    rowObserverRef.current = observer;
    for (const element of rowElementsRef.current.values()) {
      observer.observe(element);
    }
    return () => {
      observer.disconnect();
      rowObserverRef.current = null;
    };
  }, []);

  // ---- column count from the container width ------------------------------

  /**
   * Width observation tied to the wrapper's lifecycle: the flat branch of the
   * grid is replaced when the user switches to a grouped sort, so a one-shot
   * effect would leave `cols` frozen on the element observed at mount. Measuring
   * is skipped when the runtime has no `ResizeObserver` (jsdom).
   */
  const setGridWrapRef = useCallback((element: HTMLDivElement | null) => {
    gridWrapRef.current = element;
    widthObserverRef.current?.disconnect();
    widthObserverRef.current = null;
    if (element && typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(entries => {
        const width = entries[0]?.contentRect?.width ?? 0;
        if (!(width > 0) || Math.abs(width - measuredWidthRef.current) < 1) return;
        measuredWidthRef.current = width;
        setMeasuredWidth(width);
      });
      observer.observe(element);
      widthObserverRef.current = observer;
    }
    // The wrapper this ref just attached to is the one the offset math has to
    // use, so the window is recomputed for whatever element is current now.
    computeRef.current();
  }, []);

  useEffect(() => () => {
    widthObserverRef.current?.disconnect();
    widthObserverRef.current = null;
  }, []);

  // ---- recompute the window when the geometry changes --------------------

  useLayoutEffect(() => {
    computeNow();
  }, [computeNow, rowCount, cols, itemCount, heights, estimate]);

  // ---- height-cache retention and re-anchoring ---------------------------

  const identityRef = useRef<{ firstId: string | null; length: number }>({
    firstId: null,
    length: 0,
  });
  const colsRef = useRef(cols);
  const densityRef = useRef(density);
  const modeRef = useRef(mode);

  useEffect(() => {
    const previousCols = colsRef.current;
    const colsChanged = previousCols !== cols;
    colsRef.current = cols;

    const previousDensity = densityRef.current;
    const densityChanged = previousDensity !== density;
    densityRef.current = density;

    // Grid and list share no row boundary: one grid row is `cols` cards, one
    // list row is one. Every measurement taken in the other mode is a height
    // this view does not have, so switching modes invalidates the cache exactly
    // as a density change does.
    const previousMode = modeRef.current;
    const modeChanged = previousMode !== mode;
    modeRef.current = mode;

    const firstId = itemCount > 0 ? items[0].id : null;
    const identity = identityRef.current;
    // Same first item and no shrink in length — an append (Load more, upload)
    // or an in-place edit/refresh that keeps the list shape (`replaceAsset`,
    // `keepLoadedPages`) — keeps the measured heights. A genuinely different
    // result set (sort, filter, folder switch) changes `firstId` and therefore
    // still invalidates them. A density change invalidates them too: every
    // card's height changes with it, so a measurement taken at the other
    // density is a height the card no longer has. Residual error self-corrects
    // through the row observers.
    const retained =
      !colsChanged &&
      !densityChanged &&
      !modeChanged &&
      firstId !== null &&
      firstId === identity.firstId &&
      itemCount >= identity.length;
    identityRef.current = { firstId, length: itemCount };
    if (!retained) {
      // Any other change invalidates every measurement.
      if (heightsRef.current.length > 0) {
        heightsRef.current = EMPTY_HEIGHTS;
        setCachedHeights(EMPTY_HEIGHTS);
      }
    }

    if ((densityChanged || modeChanged) && !colsChanged) {
      // Every card's box changed under the row boundaries, so the cached
      // measurements above the viewport are stale and every spacer below the
      // first stale row would be wrong — the invalidated heights plus a re-anchor
      // of the first visible row is what keeps the scroll height honest. The
      // re-anchor is estimate-based, which is exact enough with an empty cache;
      // the observers fix the remainder.
      const nextRowCount = cols > 0 ? Math.ceil(itemCount / cols) : 0;
      const scrollElement = scrollElementRef?.current ?? null;
      if (!scrollElement || nextRowCount <= 0) return;
      const anchorRow = Math.min(
        Math.max(0, visibleStartRef.current),
        nextRowCount - 1,
      );
      const anchorTops = rowOffsets(
        new Array<number>(nextRowCount).fill(0),
        listMode ? rowHeight(density) : estimatedRowHeight(density, columnWidth),
        gap,
      );
      scrollElement.scrollTop = anchorTops[anchorRow] ?? 0;
      return;
    }

    if (!colsChanged) return;

    // Re-chunking moves every row boundary: keep the first visible item under
    // the viewport top (estimate-based is exact enough; the observers fix it).
    const anchorItem = visibleStartRef.current * previousCols;
    const scrollElement = scrollElementRef?.current ?? null;
    if (!scrollElement || anchorItem <= 0 || cols <= 0) return;
    const nextRowCount = Math.ceil(itemCount / cols);
    if (nextRowCount <= 0) return;
    const anchorRow = Math.min(nextRowCount - 1, Math.floor(anchorItem / cols));
    const anchorTops = rowOffsets(
      new Array<number>(nextRowCount).fill(0),
      listMode ? rowHeight(density) : estimatedRowHeight(density, columnWidth),
      gap,
    );
    scrollElement.scrollTop = anchorTops[anchorRow] ?? 0;
  }, [cols, density, mode, listMode, columnWidth, gap, itemCount, items, scrollElementRef]);

  // ---- spacers ------------------------------------------------------------

  const hasRange = range.endRow >= range.startRow && rowCount > 0;
  let topSpacer = 0;
  let bottomSpacer = 0;
  if (hasRange) {
    // The wrapper is a flex column with `gap: gap`, so flex already inserts one
    // gap before and after the rendered rows: each spacer only covers the
    // remaining distance, which keeps the scroll height exact. In list mode the
    // gap is 0, so a spacer is the plain distance.
    if (range.startRow > 0) {
      topSpacer = Math.max(0, (tops[range.startRow] ?? 0) - gap);
    }
    if (range.endRow < rowCount - 1) {
      const rowBottom = (tops[range.endRow] ?? 0) + heights[range.endRow] + gap;
      bottomSpacer = Math.max(0, total - rowBottom);
    }
  }

  return {
    cols,
    rowCount,
    startRow: hasRange ? range.startRow : 0,
    endRow: hasRange ? range.endRow : -1,
    gap,
    topSpacer,
    bottomSpacer,
    setGridWrapRef,
    setRowRef,
  };
}
