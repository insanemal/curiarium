// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createRef, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setDensity } from "../lib/density";
import {
  CARD_BOX,
  ESTIMATED_ROW_HEIGHT,
  GRID_GAP_PX,
  OVERSCAN_ROWS,
  ROW_HEIGHT,
  chunkRows,
  computeVirtualWindow,
  estimatedRowHeight,
  rowOffsets,
  rowsTotal,
} from "../lib/virtualGrid";
import { useVirtualRows } from "./useVirtualRows";

// The hook is exercised through a harness rather than through `AssetGrid`: the
// subject is the scroll-container contract, and the real grid would drag the
// whole API surface (and its mocks) into a geometry test.

type Item = { id: string };

/** Scroll height of a 47-asset library at three columns: 16 rows. */
const BOTTOM_OF_47 = 16 * ESTIMATED_ROW_HEIGHT + 15 * GRID_GAP_PX;

/** A ref the test can point at whichever node is the scroller right now. */
type ScrollRef = { current: HTMLElement | null };

function makeItems(count: number): Item[] {
  return Array.from({ length: count }, (_, index) => ({ id: `asset-${index}` }));
}

function rectOf(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 0,
    width: 0,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function armScroller(element: HTMLElement): void {
  Object.defineProperty(element, "clientHeight", { value: 768, configurable: true });
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(rectOf(0, 768));
}

/** Make the wrapper's rect track the scroller's scroll position. */
function stubGridRect(scroller: HTMLElement): void {
  const gridWrap = document.querySelector<HTMLElement>("[data-virtual-grid]");
  if (!gridWrap) throw new Error("virtual grid wrapper not rendered");
  vi.spyOn(gridWrap, "getBoundingClientRect").mockImplementation(() =>
    rectOf(-scroller.scrollTop, 0),
  );
}

function rowIndexes(): number[] {
  return Array.from(document.querySelectorAll("[data-row-index]")).map(element =>
    Number(element.getAttribute("data-row-index")),
  );
}

/** Flushes the hook's rAF-throttled recompute and the React work it schedules. */
async function flushFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
}

async function scrollTo(scroller: HTMLElement, top: number): Promise<void> {
  scroller.scrollTop = top;
  fireEvent.scroll(scroller);
  await flushFrame();
}

type GridProps = {
  scrollElementRef: React.RefObject<HTMLElement | null>;
  items: readonly Item[];
  onCardClick?: (id: string) => void;
  /** Which view is being virtualised; the harness renders both the same way. */
  mode?: "grid" | "list";
  /** Seed column count; the default three matches `makeItems(47)`'s 16 rows. */
  colsSeed?: number;
};

/** Renders the hook's window the way the grid does, without the grid's API. */
function Grid({ scrollElementRef, items, onCardClick, mode = "grid", colsSeed = 3 }: GridProps) {
  const virtual = useVirtualRows({ scrollElementRef, items, cols: colsSeed, mode });
  const rows = chunkRows(items, virtual.cols);
  return (
    <div
      ref={virtual.setGridWrapRef}
      data-virtual-grid
      data-gap={virtual.gap}
      data-cols={virtual.cols}
      style={{ display: "flex", flexDirection: "column", gap: virtual.gap }}
    >
      {/* The two spacers the real grid paints, so a test can read the exact
          geometry the hook reports instead of inferring it from row indexes. */}
      <div data-top-spacer style={{ height: virtual.topSpacer }} />
      {rows.slice(virtual.startRow, virtual.endRow + 1).map((row, offset) => {
        const rowIndex = virtual.startRow + offset;
        return (
          <div key={rowIndex} ref={virtual.setRowRef(rowIndex)} data-row-index={rowIndex}>
            {row.map(item => (
              <div key={item.id} data-card-id={item.id} onClick={() => onCardClick?.(item.id)}>
                {item.id}
              </div>
            ))}
          </div>
        );
      })}
      <div data-bottom-spacer style={{ height: virtual.bottomSpacer }} />
    </div>
  );
}

/**
 * The ref is populated only after the first commit: parent effects run after
 * child effects, so the hook's effect bound its listener while the ref was
 * still null.
 */
function LateAttachHarness({
  items,
  scrollElementRef,
}: {
  items: readonly Item[];
  scrollElementRef: ScrollRef;
}) {
  const holder = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    scrollElementRef.current = holder.current;
  }, [scrollElementRef]);
  return (
    <div ref={holder} data-testid="scroller">
      <Grid scrollElementRef={scrollElementRef} items={items} />
    </div>
  );
}

describe("useVirtualRows scroll container (Mf-d8vc)", () => {
  afterEach(() => {
    cleanup();
    // The replacement test's scrollers live outside React's tree on purpose.
    document.body
      .querySelectorAll<HTMLElement>('[data-testid^="scroller-"]')
      .forEach(element => element.remove());
  });

  it("follows a scroller that is attached after the first commit", async () => {
    const items = makeItems(47);
    const scrollElementRef: ScrollRef = { current: null };
    render(<LateAttachHarness items={items} scrollElementRef={scrollElementRef} />);

    const scroller = document.querySelector<HTMLElement>('[data-testid="scroller"]');
    if (!scroller) throw new Error("scroll harness did not mount");
    expect(scrollElementRef.current).toBe(scroller);
    armScroller(scroller);
    stubGridRect(scroller);

    // Past the first overscan window, so a frozen grid is unmistakable.
    await scrollTo(scroller, 4000);

    const rows = rowIndexes();
    expect(rows[0]).toBeGreaterThan(0);
    expect(rows[rows.length - 1]).toBe(15);
  });

  it("follows a scroller that is replaced after the first commit", async () => {
    const items = makeItems(47);
    const activeRef: ScrollRef = { current: null };
    // The scroller is plain DOM outside React's tree: React must not own the
    // node whose replacement this test performs, or its own teardown would try
    // to remove a child that is no longer there.
    const scrollerA = document.createElement("div");
    scrollerA.dataset.testid = "scroller-a";
    document.body.appendChild(scrollerA);
    const gridHost = document.createElement("div");
    gridHost.dataset.testid = "grid-host";
    scrollerA.appendChild(gridHost);

    render(createPortal(<Grid scrollElementRef={activeRef} items={items} />, gridHost));
    activeRef.current = scrollerA;
    armScroller(scrollerA);
    stubGridRect(scrollerA);

    // Replace the node with plain DOM APIs, keeping the grid instance alive.
    const scrollerB = document.createElement("div");
    scrollerB.dataset.testid = "scroller-b";
    scrollerB.appendChild(gridHost);
    scrollerA.replaceWith(scrollerB);
    activeRef.current = scrollerB;
    armScroller(scrollerB);
    stubGridRect(scrollerB);

    // A detached node dispatches only to its own listeners: no capture path
    // reaches `document`, so the window must not move.
    await scrollTo(scrollerA, 4000);
    expect(rowIndexes()[0]).toBe(0);

    await scrollTo(scrollerB, 4000);
    const rows = rowIndexes();
    expect(rows[0]).toBeGreaterThan(0);
    expect(rows[rows.length - 1]).toBe(15);
  });

  it("reaches the last asset of a 47-asset library (16 rows of 3)", async () => {
    const items = makeItems(47);
    const scrollElementRef = createRef<HTMLDivElement>();
    const onCardClick = vi.fn();
    render(
      <div ref={scrollElementRef} data-testid="scroller">
        <Grid scrollElementRef={scrollElementRef} items={items} onCardClick={onCardClick} />
      </div>,
    );

    const scroller = document.querySelector<HTMLElement>('[data-testid="scroller"]');
    if (!scroller) throw new Error("scroll harness did not mount");
    armScroller(scroller);
    stubGridRect(scroller);

    // 16 rows: 16 * ESTIMATED_ROW_HEIGHT + 15 * GRID_GAP_PX.
    await scrollTo(scroller, BOTTOM_OF_47);

    const rows = rowIndexes();
    expect(rows[0]).toBeGreaterThanOrEqual(12);
    expect(rows[rows.length - 1]).toBe(15);
    const lastCard = document.querySelector<HTMLElement>('[data-card-id="asset-46"]');
    expect(lastCard).toBeTruthy();
    fireEvent.click(lastCard!);
    expect(onCardClick).toHaveBeenCalledWith("asset-46");
  });

  it("ignores a scroll inside the grid wrapper", async () => {
    const items = makeItems(47);
    const scrollElementRef = createRef<HTMLDivElement>();
    render(
      <div ref={scrollElementRef} data-testid="scroller">
        <Grid scrollElementRef={scrollElementRef} items={items} />
      </div>,
    );

    const scroller = document.querySelector<HTMLElement>('[data-testid="scroller"]');
    if (!scroller) throw new Error("scroll harness did not mount");
    armScroller(scroller);
    stubGridRect(scroller);

    // The scroller moved, but the only event is a card's own overflow: a
    // scroll inside the wrapper cannot move the grid, so nothing recomputes.
    scroller.scrollTop = BOTTOM_OF_47;
    const card = document.querySelector<HTMLElement>('[data-card-id="asset-0"]');
    if (!card) throw new Error("card asset-0 is not rendered");
    fireEvent.scroll(card);
    await flushFrame();
    expect(rowIndexes()[0]).toBe(0);

    fireEvent.scroll(scroller);
    await flushFrame();
    expect(rowIndexes()[0]).toBeGreaterThan(0);
  });
});

/**
 * Minimal stand-in for `ResizeObserver` (absent in jsdom), modelled on the one
 * in `AssetGrid.test.tsx`: the test drives a measurement by hand.
 */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  targets: Element[] = [];
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(target: Element) {
    this.targets.push(target);
  }
  unobserve(target: Element) {
    this.targets = this.targets.filter(entry => entry !== target);
  }
  disconnect() {
    this.targets = [];
  }
  takeRecords(): ResizeObserverEntry[] {
    return [];
  }
  static trigger(target: Element, sizes: { height?: number; width?: number }) {
    const observer = FakeResizeObserver.instances.find(entry => entry.targets.includes(target));
    if (!observer) throw new Error("target is not observed");
    observer.callback(
      [
        {
          target,
          contentRect: { height: sizes.height ?? 0, width: sizes.width ?? 0 },
        } as ResizeObserverEntry,
      ],
      observer as unknown as ResizeObserver,
    );
  }
}

/** In-memory `Storage`; jsdom's own may resolve to `undefined` under Node. */
function installMemoryStorage(): void {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length(): number {
      return store.size;
    },
    clear(): void {
      store.clear();
    },
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) as string) : null;
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
}

/** The bottom spacer's height, i.e. the distance the hook reserves below the window. */
function bottomSpacerHeight(): number {
  const spacer = document.querySelector<HTMLElement>("[data-bottom-spacer]");
  if (!spacer) throw new Error("bottom spacer not rendered");
  return Number.parseFloat(spacer.style.height || "0");
}

/**
 * The bottom spacer the hook must report for `heights` at `estimate` and
 * `scrollTop`: the same window and the same spacer arithmetic, computed from
 * the exported geometry rather than restated as magic numbers.
 */
function expectedBottomSpacer(heights: number[], estimate: number, scrollTop: number): number {
  const tops = rowOffsets(heights, estimate);
  const total = rowsTotal(heights, estimate);
  const window = computeVirtualWindow({
    offset: scrollTop,
    viewportHeight: 768,
    tops,
    total,
    overscanRows: OVERSCAN_ROWS,
  });
  if (window.endRow < 0 || window.endRow >= tops.length - 1) return 0;
  // The hook reserves the remainder from the rendered row's own cached height
  // (0 while unmeasured: the row itself already spans the estimate).
  const rowBottom = tops[window.endRow] + (heights[window.endRow] ?? 0) + GRID_GAP_PX;
  return Math.max(0, total - rowBottom);
}

/** Sixteen rows of three, with row four carrying a measured height. */
function heightsWithTallRow(rowCount: number, rowIndex: number, height: number): number[] {
  const heights = new Array<number>(rowCount).fill(0);
  heights[rowIndex] = height;
  return heights;
}

const ROWS_OF_47 = 16;
const MEASURED_ROW = 4;
/**
 * A measurement far enough from both estimates that a stale copy cannot be
 * mistaken for a cleared cache: at the re-anchored offset a retained row moves
 * the window boundary by one row *and* the total by the measurement delta, and
 * only a delta that is not a multiple of the row stride keeps the two bottom
 * spacers apart.
 */
const MEASURED_HEIGHT = 900;

describe("density changes (Mf-2h7w)", () => {
  beforeEach(() => {
    installMemoryStorage();
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-density");
    FakeResizeObserver.instances = [];
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  });

  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute("data-density");
    window.localStorage.clear();
    vi.unstubAllGlobals();
    document.body
      .querySelectorAll<HTMLElement>('[data-testid^="scroller-"]')
      .forEach(element => element.remove());
  });

  /** Render the harness and measure row 4 while it is the first visible row. */
  async function scrollAndMeasure() {
    const items = makeItems(47);
    const scrollElementRef = createRef<HTMLDivElement>();
    render(
      <div ref={scrollElementRef} data-testid="scroller">
        <Grid scrollElementRef={scrollElementRef} items={items} />
      </div>,
    );

    const scroller = document.querySelector<HTMLElement>('[data-testid="scroller"]');
    if (!scroller) throw new Error("scroll harness did not mount");
    armScroller(scroller);
    stubGridRect(scroller);
    const comfortableStride = ESTIMATED_ROW_HEIGHT + GRID_GAP_PX;
    await scrollTo(scroller, MEASURED_ROW * comfortableStride);

    const row = document.querySelector<HTMLElement>(`[data-row-index="${MEASURED_ROW}"]`);
    if (!row) throw new Error("the measured row is not rendered");
    // Row 4 is visible, so the compensation branch does not move scrollTop.
    act(() => FakeResizeObserver.trigger(row, { height: MEASURED_HEIGHT }));

    return { scroller, comfortableStride };
  }

  it("invalidates the measured heights and re-anchors when the density changes", async () => {
    const { scroller, comfortableStride } = await scrollAndMeasure();
    const comfortable = estimatedRowHeight("comfortable", CARD_BOX.comfortable.minWidth);
    const compact = estimatedRowHeight("compact", CARD_BOX.compact.minWidth);
    const compactStride = compact + GRID_GAP_PX;

    // The measurement is live before the switch.
    expect(bottomSpacerHeight()).toBeCloseTo(
      expectedBottomSpacer(
        heightsWithTallRow(ROWS_OF_47, MEASURED_ROW, MEASURED_HEIGHT),
        comfortable,
        MEASURED_ROW * comfortableStride,
      ),
      5,
    );

    act(() => setDensity("compact"));

    // (i) Every card's height changed with the density, so the measurement is
    // stale and the geometry is recomputed from the compact estimate alone.
    //
    // The re-anchor is an assignment on `scrollTop`, which fires no scroll
    // event in jsdom: without this explicit scroll the window and its spacers
    // would still be the ones computed at the pre-anchor offset, where a
    // retained measurement hides behind a one-row window shift of exactly the
    // same size. Recomputing here is what makes the pair below discriminating.
    const anchored = MEASURED_ROW * compactStride;
    await scrollTo(scroller, scroller.scrollTop);
    expect(scroller.scrollTop).toBe(anchored);

    const allCompact = new Array<number>(ROWS_OF_47).fill(0);
    expect(bottomSpacerHeight()).toBeCloseTo(
      expectedBottomSpacer(allCompact, compact, anchored),
      5,
    );
    // ...and it is NOT the value a retained measurement would produce. THIS
    // PAIR is what proves the invalidation: the positive assertion alone also
    // holds for a stale cache at the pre-anchor offset, because there the
    // window shifts by one row and the total shifts by the measurement delta,
    // leaving the bottom spacer numerically unchanged.
    expect(bottomSpacerHeight()).not.toBeCloseTo(
      expectedBottomSpacer(
        heightsWithTallRow(ROWS_OF_47, MEASURED_ROW, MEASURED_HEIGHT),
        compact,
        anchored,
      ),
      5,
    );

    // (ii) The first visible row is re-anchored under the viewport top at the
    // comfortable-to-compact stride.
    expect(scroller.scrollTop).toBe(anchored);

    // (iii) The window is still sane and the library stays fully reachable.
    expect(rowIndexes()[0]).toBeGreaterThanOrEqual(0);
    await scrollTo(scroller, ROWS_OF_47 * compact + (ROWS_OF_47 - 1) * GRID_GAP_PX);
    const rows = rowIndexes();
    expect(rows[rows.length - 1]).toBe(ROWS_OF_47 - 1);
    expect(document.querySelector('[data-card-id="asset-46"]')).toBeTruthy();
  });

  it("keeps comfortable geometry when the density never changes", async () => {
    const { scroller, comfortableStride } = await scrollAndMeasure();
    const comfortable = estimatedRowHeight("comfortable", CARD_BOX.comfortable.minWidth);
    const heights = heightsWithTallRow(ROWS_OF_47, MEASURED_ROW, MEASURED_HEIGHT);

    // No density change: nothing re-anchors and the measurement stays live, so
    // the row stride is still the comfortable one.
    expect(scroller.scrollTop).toBe(MEASURED_ROW * comfortableStride);
    expect(bottomSpacerHeight()).toBeCloseTo(
      expectedBottomSpacer(heights, comfortable, MEASURED_ROW * comfortableStride),
      5,
    );

    // A repeated identical measurement is a no-op, not a re-anchor.
    const row = document.querySelector<HTMLElement>(`[data-row-index="${MEASURED_ROW}"]`);
    if (!row) throw new Error("the measured row is not rendered");
    act(() => FakeResizeObserver.trigger(row, { height: MEASURED_HEIGHT }));

    expect(scroller.scrollTop).toBe(MEASURED_ROW * comfortableStride);
    expect(bottomSpacerHeight()).toBeCloseTo(
      expectedBottomSpacer(heights, comfortable, MEASURED_ROW * comfortableStride),
      5,
    );
  });
});

describe("view mode and measured width (Mf-gg4t)", () => {
  beforeEach(() => {
    installMemoryStorage();
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-density");
    FakeResizeObserver.instances = [];
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  });

  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute("data-density");
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  /** Mount the harness and arm the scroller; returns the pieces a test needs. */
  function mount(items: readonly Item[], props: Partial<GridProps> = {}) {
    const scrollElementRef = createRef<HTMLDivElement>();
    const view = render(
      <div ref={scrollElementRef} data-testid="scroller">
        <Grid scrollElementRef={scrollElementRef} items={items} {...props} />
      </div>,
    );
    const scroller = document.querySelector<HTMLElement>('[data-testid="scroller"]');
    if (!scroller) throw new Error("scroll harness did not mount");
    armScroller(scroller);
    stubGridRect(scroller);
    return { scrollElementRef, scroller, view };
  }

  function gridWrap(): HTMLElement {
    const wrap = document.querySelector<HTMLElement>("[data-virtual-grid]");
    if (!wrap) throw new Error("grid wrapper not rendered");
    return wrap;
  }

  /** Bottom spacer for one item per row, with no gap between the rows. */
  function expectedListBottomSpacer(rowCount: number, estimate: number, scrollTop: number): number {
    const heights = new Array<number>(rowCount).fill(0);
    const tops = rowOffsets(heights, estimate, 0);
    const total = rowsTotal(heights, estimate, 0);
    const window = computeVirtualWindow({
      offset: scrollTop,
      viewportHeight: 768,
      tops,
      total,
      overscanRows: OVERSCAN_ROWS,
    });
    if (window.endRow < 0 || window.endRow >= tops.length - 1) return 0;
    return Math.max(0, total - tops[window.endRow]);
  }

  it("puts one item per row, with no gap and the list row height", async () => {
    const items = makeItems(47);
    const { scroller } = mount(items, { mode: "list" });

    // The three numbers that make the list a list and not a one-column grid.
    expect(gridWrap().getAttribute("data-cols")).toBe("1");
    expect(gridWrap().getAttribute("data-gap")).toBe("0");

    expect(bottomSpacerHeight()).toBeCloseTo(
      expectedListBottomSpacer(47, ROW_HEIGHT.comfortable, 0),
      5,
    );

    // 47 rows of 36px, and not a gap anywhere: the total is the row height
    // times the count, exactly.
    await scrollTo(scroller, 47 * ROW_HEIGHT.comfortable - 1);
    const rows = rowIndexes();
    expect(rows[rows.length - 1]).toBe(46);
    expect(document.querySelector('[data-card-id="asset-46"]')).toBeTruthy();
  });

  it("uses the compact row height in list mode", async () => {
    act(() => setDensity("compact"));
    const items = makeItems(47);
    mount(items, { mode: "list" });

    expect(bottomSpacerHeight()).toBeCloseTo(
      expectedListBottomSpacer(47, ROW_HEIGHT.compact, 0),
      5,
    );
    // 28 is the compact --mv-row-h, so the reserved height is strictly shorter
    // than the comfortable list's.
    expect(expectedListBottomSpacer(47, ROW_HEIGHT.compact, 0)).toBeLessThan(
      expectedListBottomSpacer(47, ROW_HEIGHT.comfortable, 0),
    );
  });

  it("derives the estimate from the measured width, not the seed", async () => {
    const items = makeItems(47);
    mount(items, { mode: "grid", colsSeed: 3 });

    expect(gridWrap().getAttribute("data-cols")).toBe("3");

    const width = 1128;
    act(() => FakeResizeObserver.trigger(gridWrap(), { width }));

    // Six 176px tracks plus five 12px gaps: the auto-fill count for 1128.
    expect(gridWrap().getAttribute("data-cols")).toBe("6");

    const column = (width - GRID_GAP_PX * 5) / 6;
    const estimate = estimatedRowHeight("comfortable", column);
    const heights = new Array<number>(Math.ceil(47 / 6)).fill(0);
    expect(bottomSpacerHeight()).toBeCloseTo(
      expectedBottomSpacer(heights, estimate, 0),
      5,
    );
  });

  it("moves the column count and the estimate together on a density x width gesture", async () => {
    const items = makeItems(47);
    mount(items, { mode: "grid" });

    const comfortableWidth = 1128;
    act(() => FakeResizeObserver.trigger(gridWrap(), { width: comfortableWidth }));
    const comfortableCols = gridWrap().getAttribute("data-cols");

    // One gesture: the operator both switches density and the window resizes.
    // Both halves move cols AND the estimate, and neither may be computed from
    // the other's stale pair.
    act(() => {
      setDensity("compact");
      FakeResizeObserver.trigger(gridWrap(), { width: 1144 });
    });

    expect(comfortableCols).toBe("6");
    expect(gridWrap().getAttribute("data-cols")).toBe("7");
    const compactSpacer = bottomSpacerHeight();

    const compactColumn = (1144 - GRID_GAP_PX * 6) / 7;
    const compactEstimate = estimatedRowHeight("compact", compactColumn);
    const compactRows = new Array<number>(Math.ceil(47 / 7)).fill(0);
    expect(bottomSpacerHeight()).toBeCloseTo(
      expectedBottomSpacer(compactRows, compactEstimate, 0),
      5,
    );

    // The optimistic mix - compact columns with the comfortable estimate, or
    // the reverse - is a different number, so the pair above is discriminating.
    expect(compactSpacer).not.toBeCloseTo(
      expectedBottomSpacer(compactRows, estimatedRowHeight("comfortable", compactColumn), 0),
      5,
    );
  });

  it("discards every measured height when the mode changes", async () => {
    const items = makeItems(47);
    // One column in BOTH modes, so `cols` is unchanged and `mode` is the only
    // thing that can invalidate the cache.
    const { scrollElementRef, scroller, view } = mount(items, {
      mode: "grid",
      colsSeed: 1,
    });

    const rowIndex = 4;
    const stride = ESTIMATED_ROW_HEIGHT + GRID_GAP_PX;
    await scrollTo(scroller, rowIndex * stride);

    const row = document.querySelector<HTMLElement>(`[data-row-index="${rowIndex}"]`);
    if (!row) throw new Error("the measured row is not rendered");
    act(() => FakeResizeObserver.trigger(row, { height: MEASURED_HEIGHT }));

    const measured = heightsWithTallRow(47, rowIndex, MEASURED_HEIGHT);
    expect(bottomSpacerHeight()).toBeCloseTo(
      expectedBottomSpacer(measured, ESTIMATED_ROW_HEIGHT, rowIndex * stride),
      5,
    );

    // Same items, same one column, other mode: every row boundary moved, so the
    // measurement is a height this view does not have.
    const tree = (mode: "grid" | "list") => (
      <div ref={scrollElementRef} data-testid="scroller">
        <Grid scrollElementRef={scrollElementRef} items={items} mode={mode} colsSeed={1} />
      </div>
    );
    view.rerender(tree("list"));
    await flushFrame();
    await scrollTo(scroller, scroller.scrollTop);

    // The cache is empty and the list's own geometry is what is reserved: the
    // 900px measurement contributes nothing.
    expect(bottomSpacerHeight()).toBeCloseTo(
      expectedListBottomSpacer(47, ROW_HEIGHT.comfortable, scroller.scrollTop),
      5,
    );
    expect(bottomSpacerHeight()).not.toBeCloseTo(
      expectedListBottomSpacer(47, ROW_HEIGHT.comfortable, scroller.scrollTop) +
        (MEASURED_HEIGHT - ESTIMATED_ROW_HEIGHT),
      5,
    );
  });
});
