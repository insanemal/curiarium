import { describe, expect, it } from "vitest";

import css from "../index.css?raw";
import {
  CARD_BOX,
  CARD_TEXT_PX,
  ESTIMATED_ROW_HEIGHT,
  GRID_GAP_PX,
  OVERSCAN_ROWS,
  ROW_HEIGHT,
  chunkRows,
  colsForWidth,
  columnWidthFor,
  computeVirtualWindow,
  estimatedRowHeight,
  rowHeight,
  rowHeightAt,
  rowOffsets,
  rowsTotal,
} from "./virtualGrid";

/** Tops/total for `rows` unmeasured rows. */
function estimatedRows(rows: number) {
  const heights = new Array<number>(rows).fill(0);
  return { tops: rowOffsets(heights), total: rowsTotal(heights) };
}

const ROW_STRIDE = ESTIMATED_ROW_HEIGHT + GRID_GAP_PX;

/**
 * Last row whose top is at or above `y` when every row uses the estimate.
 * Kept as arithmetic over the symbols so a retune of ESTIMATED_ROW_HEIGHT
 * updates the expectation instead of silently breaking it.
 */
function estimatedRowAt(y: number): number {
  return Math.floor(y / ROW_STRIDE);
}

describe("colsForWidth", () => {
  it("matches the card min-width plus gap arithmetic", () => {
    expect(CARD_BOX.comfortable.minWidth).toBe(176);
    expect(CARD_BOX.compact.minWidth).toBe(140);
    expect(GRID_GAP_PX).toBe(12);

    // 176 + 12 = 188 per stride: five columns fit at 940 and six at 1128.
    expect(colsForWidth(940, "comfortable")).toBe(5);
    expect(colsForWidth(1128, "comfortable")).toBe(6);
  });

  it("packs more columns at compact density, which is the point of it", () => {
    // 140 + 12 = 152 per stride vs 188: the same container takes a whole extra
    // column at 1144, and never fewer than comfortable takes.
    expect(colsForWidth(1144, "compact")).toBe(7);
    expect(colsForWidth(1144, "comfortable")).toBe(6);
    for (const width of [276, 500, 940, 1128, 1440, 1920]) {
      expect(colsForWidth(width, "compact"), `${width}px`).toBeGreaterThanOrEqual(
        colsForWidth(width, "comfortable"),
      );
    }
  });

  it("steps at the exact column boundaries", () => {
    // N columns fit once width + gap >= N * (min width + gap).
    expect(colsForWidth(363, "comfortable")).toBe(1);
    expect(colsForWidth(364, "comfortable")).toBe(2);
    expect(colsForWidth(551, "comfortable")).toBe(2);
    expect(colsForWidth(552, "comfortable")).toBe(3);
  });

  it("never returns less than one column", () => {
    for (const width of [0, -500, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(colsForWidth(width), String(width)).toBe(1);
      expect(colsForWidth(width, "compact"), String(width)).toBe(1);
    }
  });
});

describe("columnWidthFor", () => {
  it("is the container less the gaps, shared out", () => {
    expect(columnWidthFor(1128, "comfortable")).toBe(178);
    expect(columnWidthFor(1144, "compact")).toBeCloseTo(1072 / 7, 10);
  });

  it("never exceeds the container, and covers it once the gaps are added back", () => {
    for (const density of ["comfortable", "compact"] as const) {
      for (const width of [276, 640, 940, 1128, 1440, 1920]) {
        const cols = colsForWidth(width, density);
        const column = columnWidthFor(width, density);
        expect(column, `${density} ${width}px`).toBeLessThanOrEqual(width);
        expect(column * cols + GRID_GAP_PX * (cols - 1), `${density} ${width}px`).toBeCloseTo(
          width,
          9,
        );
      }
    }
  });

  it("is zero for a container with no width to share", () => {
    expect(columnWidthFor(0)).toBe(0);
    expect(columnWidthFor(Number.NaN)).toBe(0);
  });
});

describe("col x visible-row capacity", () => {
  // SCREENS.md §1: "auto-fill columns at a minimum of 176px. That's 6 columns
  // at 1440 comfortable and 7 compact, so 18 cards fully visible where today
  // there are ~4". Three rows of cards is what fits in a 900px-tall window
  // under the shell, the header and the toolbar.
  const VISIBLE_ROWS = 3;

  it("shows 18 cards at 1440 comfortable and 21 at compact", () => {
    const comfortableCols = colsForWidth(1128, "comfortable");
    expect(comfortableCols * VISIBLE_ROWS).toBe(18);

    const compactCols = colsForWidth(1144, "compact");
    expect(compactCols * VISIBLE_ROWS).toBe(21);
  });

  it("puts those 18 cards in exactly three virtual rows", () => {
    const comfortableCols = colsForWidth(1128, "comfortable");
    expect(chunkRows(new Array(18).fill(0), comfortableCols)).toHaveLength(VISIBLE_ROWS);

    const compactCols = colsForWidth(1144, "compact");
    expect(chunkRows(new Array(21).fill(0), compactCols)).toHaveLength(VISIBLE_ROWS);
  });
});

describe("chunkRows", () => {
  it("splits exact multiples into full rows", () => {
    const rows = chunkRows([1, 2, 3, 4, 5, 6], 3);
    expect(rows).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
  });

  it("keeps the remainder in a short trailing row", () => {
    expect(chunkRows([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
  });

  it("handles empty input and single-column layouts", () => {
    expect(chunkRows([], 3)).toEqual([]);
    expect(chunkRows([1, 2, 3], 1)).toEqual([[1], [2], [3]]);
  });

  it("falls back to one item per row for invalid columns", () => {
    expect(chunkRows([1, 2], 0)).toEqual([[1], [2]]);
    expect(chunkRows([1, 2, 3], -4)).toEqual([[1], [2], [3]]);
    expect(chunkRows([1, 2, 3], 2.7)).toEqual([[1, 2], [3]]);
  });
});

describe("rowOffsets / rowsTotal", () => {
  it("treats unmeasured and invalid heights as the estimate", () => {
    // A row the virtualiser has already measured: an explicit number, never the
    // estimate, so the two can never be confused when the estimate is retuned.
    const measuredRow = 412;
    const heights = [measuredRow, 400, 0];
    expect(rowOffsets(heights)).toEqual([
      0,
      measuredRow + GRID_GAP_PX,
      measuredRow + 400 + 2 * GRID_GAP_PX,
    ]);
    expect(rowsTotal(heights)).toBe(
      measuredRow + 400 + ESTIMATED_ROW_HEIGHT + 2 * GRID_GAP_PX,
    );
    expect(rowHeightAt(heights, 1)).toBe(400);
    expect(rowHeightAt(heights, 2)).toBe(ESTIMATED_ROW_HEIGHT);
    expect(rowHeightAt([Number.NaN], 0)).toBe(ESTIMATED_ROW_HEIGHT);
    expect(rowHeightAt([-10], 0)).toBe(ESTIMATED_ROW_HEIGHT);
  });

  it("is empty for zero rows", () => {
    expect(rowOffsets([])).toEqual([]);
    expect(rowsTotal([])).toBe(0);
    expect(rowOffsets([], 100, 0)).toEqual([]);
  });

  it("honours custom estimate and gap values", () => {
    expect(rowOffsets([100, 100], 50, 0)).toEqual([0, 100]);
    expect(rowsTotal([100, 100], 50, 0)).toBe(200);
    expect(rowOffsets([0, 0, 0], 50, 10)).toEqual([0, 60, 120]);
    expect(rowsTotal([0, 0, 0], 50, 10)).toBe(3 * 50 + 2 * 10);
  });

  it("takes a zero gap for the list view, which has no space between rows", () => {
    const heights = new Array<number>(4).fill(0);
    const estimate = rowHeight("comfortable");
    expect(rowOffsets(heights, estimate, 0)).toEqual([0, 36, 72, 108]);
    expect(rowsTotal(heights, estimate, 0)).toBe(144);
  });
});

describe("computeVirtualWindow", () => {
  it("renders the visible rows plus overscan at the top", () => {
    const { tops, total } = estimatedRows(20);
    expect(
      computeVirtualWindow({ offset: 0, viewportHeight: 768, tops, total }),
    ).toEqual({ startRow: 0, endRow: estimatedRowAt(768 - 1) + OVERSCAN_ROWS });
  });

  it("renders overscan on both sides in the middle", () => {
    const { tops, total } = estimatedRows(20);
    const offset = 1400;
    expect(
      computeVirtualWindow({ offset, viewportHeight: 768, tops, total }),
    ).toEqual({
      startRow: estimatedRowAt(offset) - OVERSCAN_ROWS,
      endRow: estimatedRowAt(offset + 768 - 1) + OVERSCAN_ROWS,
    });
  });

  it("clamps overscan at the bottom end", () => {
    const rows = 20;
    const { tops, total } = estimatedRows(rows);
    expect(
      computeVirtualWindow({
        offset: total - 1,
        viewportHeight: 768,
        tops,
        total,
      }),
    ).toEqual({ startRow: rows - 1 - OVERSCAN_ROWS, endRow: rows - 1 });
  });

  it("renders nothing for zero rows", () => {
    expect(
      computeVirtualWindow({ offset: 0, viewportHeight: 768, tops: [], total: 0 }),
    ).toEqual({ startRow: 0, endRow: -1 });
    expect(
      computeVirtualWindow({ offset: 0, viewportHeight: 768, tops: [0], total: 0 }),
    ).toEqual({ startRow: 0, endRow: -1 });
  });

  it("stays in range when the offset is past the content", () => {
    const { tops, total } = estimatedRows(3);
    const window = computeVirtualWindow({
      offset: 50_000,
      viewportHeight: 768,
      tops,
      total,
    });
    expect(window.startRow).toBeGreaterThanOrEqual(0);
    expect(window.endRow).toBe(tops.length - 1);
    expect(window.startRow).toBeLessThanOrEqual(window.endRow);
  });

  it("stays in range when the list shrank under a deep offset", () => {
    // Five rows remain but the browser still reports a 40k scroll offset; the
    // window must not disappear or go out of bounds.
    const { tops, total } = estimatedRows(5);
    const window = computeVirtualWindow({
      offset: tops[4] + 40_000,
      viewportHeight: 768,
      tops,
      total,
    });
    expect(window).toEqual({
      startRow: Math.max(0, tops.length - 1 - OVERSCAN_ROWS),
      endRow: tops.length - 1,
    });
  });

  it("never exceeds the row count with a large overscan", () => {
    const rows = 4;
    const { tops, total } = estimatedRows(rows);
    const window = computeVirtualWindow({
      offset: total - 1,
      viewportHeight: 768,
      tops,
      total,
      overscanRows: 50,
    });
    expect(window.startRow).toBe(0);
    expect(window.endRow).toBe(rows - 1);
  });

  it("still produces a valid window for degenerate viewports and offsets", () => {
    const { tops, total } = estimatedRows(6);
    const cases = [
      { offset: 0, viewportHeight: 0 },
      { offset: -100, viewportHeight: 768 },
      { offset: Number.NaN, viewportHeight: 768 },
      { offset: 0, viewportHeight: Number.NaN },
      { offset: 0, viewportHeight: 768, overscanRows: -3 },
    ];
    for (const partial of cases) {
      const window = computeVirtualWindow({ tops, total, ...partial });
      expect(window.startRow).toBeGreaterThanOrEqual(0);
      expect(window.endRow).toBeLessThanOrEqual(tops.length - 1);
      expect(window.startRow).toBeLessThanOrEqual(window.endRow);
    }
  });

  it("covers the whole viewport for a one-row list", () => {
    const { tops, total } = estimatedRows(1);
    expect(
      computeVirtualWindow({ offset: 0, viewportHeight: 768, tops, total }),
    ).toEqual({ startRow: 0, endRow: 0 });
  });

  it("uses the real row stride for row boundaries", () => {
    // An offset that lands exactly on a row boundary belongs to that row, not
    // to the row before it.
    const heights = new Array<number>(4).fill(ESTIMATED_ROW_HEIGHT);
    const tops = rowOffsets(heights);
    const total = rowsTotal(heights);
    expect(tops[1]).toBe(ROW_STRIDE);
    expect(
      computeVirtualWindow({
        offset: ROW_STRIDE,
        viewportHeight: 10,
        tops,
        total,
        overscanRows: 0,
      }),
    ).toEqual({ startRow: 1, endRow: 1 });
  });
});

/** Every top-level `selector { ... }` block of the sheet, keyed by its selector. */
function topLevelBlocks(sheet: string): Map<string, string> {
  const blocks = new Map<string, string>();
  // Comments can contain braces, so they are stripped before depth counting.
  const text = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  let selector = "";
  let body = "";
  let buffer = "";
  for (const char of text) {
    if (char === "{") {
      depth += 1;
      if (depth === 1) {
        selector = buffer.trim();
        body = "";
      }
      buffer = "";
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) blocks.set(selector, body);
      buffer = "";
    } else if (char === ";") {
      if (depth === 1) body += `${buffer};`;
      buffer = "";
    } else if (depth <= 1) {
      buffer += char;
    }
  }
  return blocks;
}

const CSS_BLOCKS = topLevelBlocks(css);

/** The `--mv-*` declarations of the top-level block `selector`, filtered by prefix. */
function tokens(selector: string, prefix: string): Map<string, string> {
  const found = new Map<string, string>();
  const body = CSS_BLOCKS.get(selector) ?? "";
  for (const match of body.matchAll(/(--mv-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    if (match[1].startsWith(prefix)) found.set(match[1], match[2].trim());
  }
  return found;
}

describe("CARD_BOX is the stylesheet's own numbers", () => {
  it("matches --mv-card-min and --mv-card-pad in both density blocks", () => {
    const comfortable = tokens("html", "--mv-card-");
    const compact = tokens('html[data-density="compact"]', "--mv-card-");

    for (const [density, block] of [
      ["comfortable", comfortable],
      ["compact", compact],
    ] as const) {
      expect(CARD_BOX[density].minWidth, density).toBe(
        Number.parseInt(block.get("--mv-card-min") as string, 10),
      );
      expect(CARD_BOX[density].pad, density).toBe(
        Number.parseInt(block.get("--mv-card-pad") as string, 10),
      );
    }
    // The card reads those very tokens: no literal min/gap stands in for them.
    expect(css).toContain("minmax(var(--mv-card-min), 1fr)");
    expect(css).toContain("padding: var(--mv-card-pad)");
  });

  it("matches --mv-row-h in both density blocks", () => {
    const comfortable = tokens("html", "--mv-row-h");
    const compact = tokens('html[data-density="compact"]', "--mv-row-h");
    expect(ROW_HEIGHT.comfortable).toBe(
      Number.parseInt(comfortable.get("--mv-row-h") as string, 10),
    );
    expect(ROW_HEIGHT.compact).toBe(
      Number.parseInt(compact.get("--mv-row-h") as string, 10),
    );
    expect(rowHeight("comfortable")).toBe(36);
    expect(rowHeight("compact")).toBe(28);
  });

  it("no longer ships the three card geometry tokens the card used to read", () => {
    // 3b moved the card's box onto --mv-card-min/--mv-card-pad. The legacy
    // preview-height token would now be a second, contradictory source of the
    // one number the row estimate is derived from.
    expect(css).not.toContain("--mv-density-card-");
  });
});

describe("estimatedRowHeight", () => {
  it("is 236 for a 1440px comfortable container's 178px column", () => {
    expect(estimatedRowHeight("comfortable", 178)).toBe(236);
  });

  it("is 208 for a 1440px compact container's 1072/7 column", () => {
    expect(estimatedRowHeight("compact", 1072 / 7)).toBe(208);
  });

  it("states the card's vertical terms explicitly, so a retune is deliberate", () => {
    // The name line (18), the fact line's 2px margin and the fact line (18). The
    // round-to-4 below absorbs a +/-1 change, so the acceptance numbers alone
    // cannot catch a one-pixel retune: this pin can.
    expect(CARD_TEXT_PX).toBe(38);
  });

  it("derives CARD_TEXT_PX from --mv-lh-sm, so a type-scale retune cannot drift", () => {
    // The term is two lines of the default UI type plus the fact line's 2px
    // margin. The token is parsed from the stylesheet exactly as
    // `--mv-card-min`/`--mv-card-pad` are, so moving the type scale moves this
    // estimate in the same commit instead of leaving 38 behind as a literal.
    const lineHeight = Number.parseInt(
      tokens("html", "--mv-lh-sm").get("--mv-lh-sm") as string,
      10,
    );
    expect(lineHeight).toBe(18);
    expect(CARD_TEXT_PX).toBe(2 * lineHeight + 2);
  });

  it("is derived from the terms, not from two magic numbers", () => {
    for (const density of ["comfortable", "compact"] as const) {
      for (const columnWidth of [140, 153.142857, 176, 178, 260, 344]) {
        const raw = Math.round(columnWidth) + 2 * CARD_BOX[density].pad + CARD_TEXT_PX;
        expect(estimatedRowHeight(density, columnWidth), `${density} ${columnWidth}`).toBe(
          Math.ceil(raw / 4) * 4,
        );
      }
    }
  });

  it("rounds every result up to a multiple of 4", () => {
    for (const density of ["comfortable", "compact"] as const) {
      for (const columnWidth of [140, 141.5, 178, 200.25, 300]) {
        expect(estimatedRowHeight(density, columnWidth) % 4, `${density} ${columnWidth}`).toBe(0);
      }
    }
  });

  it("grows with the column and is shorter at compact", () => {
    // A wider column means a taller square preview, so a taller row.
    expect(estimatedRowHeight("comfortable", 264)).toBeGreaterThan(
      estimatedRowHeight("comfortable", 178),
    );
    // Same column width, tighter block padding: never taller.
    expect(estimatedRowHeight("compact", 178)).toBeLessThanOrEqual(
      estimatedRowHeight("comfortable", 178),
    );
  });

  it("states the unmeasured fallback, and it agrees with the 1440 layout", () => {
    // Before a container is measured the hook estimates from the narrowest a
    // card can be - the same number a 1440 comfortable container happens to
    // produce, so a jsdom test's arithmetic matches a browser's.
    expect(ESTIMATED_ROW_HEIGHT).toBe(236);
    expect(ESTIMATED_ROW_HEIGHT).toBe(
      estimatedRowHeight("comfortable", CARD_BOX.comfortable.minWidth),
    );
    expect(ESTIMATED_ROW_HEIGHT).toBe(estimatedRowHeight("comfortable", 178));
  });

  it("survives a missing or nonsense width by measuring from zero", () => {
    // 0 + 2 x 10 + 38 = 58, rounded up to the next multiple of 4.
    for (const columnWidth of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(estimatedRowHeight("comfortable", columnWidth), String(columnWidth)).toBe(60);
    }
  });
});
