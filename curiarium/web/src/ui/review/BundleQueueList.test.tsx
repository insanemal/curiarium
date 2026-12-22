// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

// The row's cover cell asks the grant cache for a signature and derives a url;
// neither is what this suite is about, so both are stubbed at their modules.
vi.mock("../../lib/useFileGrants", () => ({ useFileGrants: () => true }));
vi.mock("../../lib/api/mediaUrls", () => ({ fileUrl: (rel: string) => `/${rel}` }));

import type { BundleDetectItem } from "../../lib/api/bundles";
import indexCss from "../../index.css?raw";
import BundleQueueList from "./BundleQueueList";

/**
 * The text inside the `@media (max-width: <width>px)` block, by brace match: a
 * slice of that block only, so a rule in a differently-numbered block cannot
 * satisfy an assertion aimed at this one. The same idiom as
 * `AssetListBody.test.tsx` / `ProjectsTable.test.tsx` (after Mf-hszy).
 */
function mediaBlock(css: string, width: number): string {
  const match = Array.from(css.matchAll(/@media\s*\(max-width:\s*(\d+)px\)/g)).find(
    candidate => Number(candidate[1]) === width,
  );
  if (match === undefined || match.index === undefined) {
    throw new Error(`no @media (max-width: ${width}px) block`);
  }
  const open = css.indexOf("{", match.index);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`unterminated @media (max-width: ${width}px) block`);
}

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

const READY = makeRow();
const ZIP_ONLY = makeRow({
  key: "import/Moai.zip",
  rel_path: "import/Moai.zip",
  title: "Moai zip",
  status: "blocked",
  blocked_reason: "archive_only",
  archive: { rel_path: "import/Moai.zip", twin_verified: false },
});

type Props = React.ComponentProps<typeof BundleQueueList>;

function renderList(overrides: Partial<Props> = {}) {
  const rowRefs = { current: new Map<string, HTMLElement>() };
  const lastIndexRef = { current: 0 };
  const handlers = {
    onActivate: vi.fn(),
    onToggleSelection: vi.fn(),
    onExtract: vi.fn(),
    onFocusChange: vi.fn(),
  };
  const props: Props = {
    rows: [READY, ZIP_ONLY],
    selectedKeys: [],
    activeKey: READY.key,
    canContribute: true,
    actionsLocked: false,
    theme: "light",
    rowRefs,
    lastIndexRef,
    selectAll: { checked: false, indeterminate: false, onChange: vi.fn() },
    ...handlers,
    ...overrides,
  };
  const view = render(<BundleQueueList {...props} />);
  return { ...view, ...handlers, rowRefs, lastIndexRef };
}

function grid(): HTMLElement {
  return screen.getByRole("grid", { name: "Bundles to confirm" });
}

function option(key: string): HTMLElement {
  const row = grid().querySelector<HTMLElement>(`[data-bundle-row="${key}"]`);
  if (!row) throw new Error(`no row for ${key}`);
  return row;
}

/** The painted data rows, in order. Never a fixed count: the virtualiser's
 *  window is what decides it. */
function paintedKeys(): string[] {
  return Array.from(grid().querySelectorAll("[data-bundle-row]")).map(
    node => node.getAttribute("data-bundle-row") ?? "",
  );
}

afterEach(() => {
  cleanup();
});

describe("BundleQueueList table", () => {
  it("is the shared virtualised table, with one row per bundle in queue order", () => {
    renderList();

    const table = grid();
    expect(table.tagName).toBe("TABLE");
    expect(table.getAttribute("data-bundle-table")).toBe("true");
    // The header row counts too.
    expect(table.getAttribute("aria-rowcount")).toBe("3");
    expect(Array.from(table.querySelectorAll("th")).map(th => th.textContent)).toEqual([
      "",
      "Name",
      "Contents",
      "Confidence",
      "Status",
    ]);
    expect(paintedKeys()).toEqual([READY.key, ZIP_ONLY.key]);
    expect(table.querySelectorAll("tbody tr[data-row-index]")).toHaveLength(2);
  });

  it("prints the painted-row sentence under the table", () => {
    renderList();

    // A small fixture paints every row, so the sentence is the total.
    expect(screen.getByText("2 rows")).toBeTruthy();
  });

  it("keeps exactly one tab stop, on the active row", () => {
    renderList({ activeKey: ZIP_ONLY.key });

    expect(option(ZIP_ONLY.key).getAttribute("tabindex")).toBe("0");
    expect(option(READY.key).getAttribute("tabindex")).toBe("-1");
    expect(grid().querySelectorAll("[data-bundle-row][tabindex='0']")).toHaveLength(1);
  });

  it("puts no focusable element inside any data row", () => {
    renderList({ selectedKeys: [READY.key] });

    for (const key of paintedKeys()) {
      expect(
        option(key).querySelectorAll("button, input, select, textarea, a[href], [tabindex]"),
      ).toHaveLength(0);
    }
  });

  it("keeps the select-all in the header, as the only focusable control outside a row", () => {
    const selectAll = { checked: false, indeterminate: true, onChange: vi.fn() };
    renderList({ selectAll });

    const header = grid().querySelector("thead");
    const box = header?.querySelector<HTMLInputElement>("input[type='checkbox']");
    expect(box?.getAttribute("aria-label")).toBe("Select all rows shown");
    expect(box?.indeterminate).toBe(true);
    fireEvent.click(box as HTMLInputElement);
    expect(selectAll.onChange).toHaveBeenCalledTimes(1);

    // No other focusable control is left on the table outside a row.
    expect(grid().querySelectorAll("button, select, textarea, a[href]")).toHaveLength(0);
  });

  it("keeps the selection glyph a span, with no role and no tab stop", () => {
    renderList({ selectedKeys: [READY.key] });

    const glyph = option(READY.key).querySelector<HTMLElement>(".review-check");
    expect(glyph?.tagName).toBe("SPAN");
    expect(glyph?.getAttribute("role")).toBeNull();
    expect(glyph?.getAttribute("tabindex")).toBeNull();
    expect(glyph?.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps the status badge a span, so Enter stays the archive door", () => {
    renderList();

    const badge = option(ZIP_ONLY.key).querySelector<HTMLElement>("[data-bundle-row] [data-tone]");
    expect(badge?.tagName).toBe("SPAN");
    expect(badge?.getAttribute("role")).toBeNull();
    expect(badge?.getAttribute("tabindex")).toBeNull();
    expect(option(ZIP_ONLY.key).getAttribute("aria-keyshortcuts")).toBe("Enter");
    expect(option(READY.key).getAttribute("aria-keyshortcuts")).toBeNull();
  });

  it("returns one element, not a fragment, so its host grid sees one item", () => {
    const { container } = renderList();

    // A fragment is auto-placed as two grid items and buries the detail panel.
    expect(container.children.length).toBe(1);
    const item = container.children[0];
    expect(item.querySelector("[data-virtual-list]")).not.toBeNull();
    expect(item.querySelector(".review-toolbar")).not.toBeNull();
  });
});

describe("BundleQueueList cells", () => {
  it("steers the row tooltip and the name's tooltip with one string, built from the cells", () => {
    renderList();

    // The literal is the contract, not a regex. At 768 and below the narrow
    // block hides Contents and Confidence, so this string is where a phone gets
    // both facts; it is assembled from `countsLine`, `confidenceLabel` and
    // `stateLabel` so it cannot drift from the cells that are still on screen.
    const title =
      "Moai \u00b7 import/Moai \u00b7 3 models, 1 image, 0 documents, 0 other files, 0 archives - 4 registered assets \u00b7 High confidence \u00b7 Ready";
    const row = option(READY.key);
    expect(row.getAttribute("title")).toBe(title);
    expect(row.getAttribute("aria-label")).toBe(title);

    const name = row.querySelector<HTMLElement>(".namecell .n");
    expect(name?.textContent).toBe("Moai");
    // This used to be rel_path alone. The innermost title wins, so a path-only
    // title here would mask the row's tooltip exactly where the pointer rests -
    // and the name/thumb are the largest hover targets left once two columns
    // are gone.
    expect(name?.getAttribute("title")).toBe(title);

    // The path is still not a cell.
    expect(row.textContent).not.toContain("import/Moai");
  });

  it("keeps the DOM in lockstep at five, so hiding a column edits nothing", () => {
    // More rows than the virtual window paints, so a spacer row exists and its
    // colspan is observable.
    const rows = Array.from({ length: 40 }, (_, index) =>
      makeRow({
        key: `bundle-${index}`,
        rel_path: `import/bundle-${index}`,
        title: `Bundle ${index}`,
      }),
    );
    renderList({ rows, activeKey: rows[0].key });

    const table = grid();
    const firstRow = table.querySelector<HTMLElement>("tbody tr[data-bundle-row]");
    const spacer = table.querySelector<HTMLElement>("tbody tr[data-virtual-spacer]");
    expect(firstRow).not.toBeNull();
    expect(spacer).not.toBeNull();

    expect(table.querySelectorAll("colgroup > col")).toHaveLength(5);
    expect(table.querySelectorAll("thead th")).toHaveLength(5);
    expect(firstRow?.querySelectorAll("td")).toHaveLength(5);
    expect(spacer?.querySelector("td")?.getAttribute("colspan")).toBe("5");

    // The narrow block's class sits on the header AND the cell: a header-only
    // edit keeps every count above equal and shifts every heading one column.
    const headers = Array.from(table.querySelectorAll("thead th"));
    const cells = Array.from(firstRow?.querySelectorAll("td") ?? []);
    for (const [index, className] of [
      [1, "col-name"],
      [2, "col-contents"],
      [3, "col-confidence"],
      [4, "col-status"],
    ] as const) {
      expect(headers[index]?.classList.contains(className)).toBe(true);
      expect(cells[index]?.classList.contains(className)).toBe(true);
    }

    // `display: none` already takes the dropped cells out of the accessibility
    // tree at <=768. A statically authored aria-hidden would hide them at every
    // width including 1440, so none may appear on a cell.
    expect(table.querySelectorAll("tbody td[aria-hidden]")).toHaveLength(0);
  });

  it("drops Contents and Confidence at 768 and hands their width to Name", () => {
    const phone = mediaBlock(indexCss, 768);
    // One unit, three rules: the colgroup is 36px/44%/auto/108px/124px, so
    // Contents is the only column that absorbs the remainder. Hiding it without
    // `width: 100%` on Name leaves a dead band at the table's right edge while
    // `scrollWidth == clientWidth` stays true, i.e. a no-scroll assertion goes
    // green on a visibly broken table.
    expect(phone).toMatch(/\.col-contents[^{}]*\{[^}]*display:\s*none/);
    expect(phone).toMatch(/\.col-confidence[^{}]*\{[^}]*display:\s*none/);
    expect(phone).toMatch(/\.col-name[^{}]*\{[^}]*width:\s*100%/);

    // This pins the AUTHORING contract, not the cascade outcome: jsdom computes
    // no widths, so "the remainder really lands on Name" is proven by the
    // browser probe and its committed JSON under
    // .plans/archive/plans-before-2026-12-23/ui-redesign/evidence/phase4/column-budget/, never by this test.
    // The 1024 slice is the negative control: Name still carries a colgroup
    // width there, and nothing gives it the remainder.
    const desktop = mediaBlock(indexCss, 1024);
    expect(desktop).not.toMatch(/\.col-name[^{}]*\{[^}]*width:\s*100%/);
  });

  it("uncaps only the Status cell, and only inside the narrow block", () => {
    const phone = mediaBlock(indexCss, 768);
    // The cap stays: the project table's folder token is one unbreakable 488px
    // string and the cap is what keeps it out of <main> (Mf-hszy / Mf-i6as).
    expect(phone).toMatch(/\.table td\.fit\s*\{[^}]*max-width:\s*6rem/);
    // The queue's Status cell is the one fit cell with a bounded vocabulary, so
    // it is the one the narrow block uncaps - through its own `col-status` hook,
    // never by touching the shared rule above.
    expect(phone).toMatch(/\.table td\.fit\.col-status\s*\{[^}]*max-width:\s*none/);
    // Above the narrow block the base `.fit` rule already says `max-width: none`
    // (width: 1% is the same "shrink to content"), so this rule must not exist
    // there: a copy in the 1024 slice would be a fourth breakpoint.
    expect(mediaBlock(indexCss, 1024)).not.toMatch(/col-status/);
    // The sheet's width set stays the five blocks the evidence runs measured.
    expect(indexCss.match(/@media\s*\(max-width:\s*\d+px\)/g)).toEqual([
      "@media (max-width: 1280px)",
      "@media (max-width: 1180px)",
      "@media (max-width: 1180px)",
      "@media (max-width: 1024px)",
      "@media (max-width: 768px)",
    ]);
  });

  it("prints the counts sentence in the Contents cell", () => {
    renderList();

    expect(option(READY.key).textContent).toContain("3 models");
    const contents = option(READY.key).querySelector("td.num");
    expect(contents?.textContent).toContain("4 registered assets");
    // The full sentence is a 447px nowrap string in a column that is never that
    // wide - 323.53px at 1024, 410.89px at 1180 (the WIDEST column, not the
    // budget), 204.81px at 1440 (runD-after.txt). So the binding budget is
    // 1440's 204.81px column, 184.81px of content box, and the cell has to keep
    // the full sentence reachable at every width, not only where the narrow
    // block hides it.
    expect(contents?.getAttribute("title")).toBe(
      "3 models, 1 image, 0 documents, 0 other files, 0 archives - 4 registered assets",
    );
  });

  it("paints the compact line and keeps the full sentence in an sr-only span", () => {
    renderList();

    const full = "3 models, 1 image, 0 documents, 0 other files, 0 archives - 4 registered assets";
    const contents = option(READY.key).querySelector<HTMLElement>("td.num.col-contents");
    expect(contents).not.toBeNull();

    // What paints: the row's size then only its non-zero roles, as count+letter.
    const painted = contents?.querySelector("[aria-hidden='true']");
    expect(painted?.textContent).toBe("4 assets \u00b7 3m 1i");

    // What a screen reader gets instead: the full sentence, never dropped.
    const hidden = contents?.querySelector(".sr-only");
    expect(hidden?.textContent).toBe(full);
    expect(contents?.getAttribute("title")).toBe(full);

    // Three-way reachability: the row's own tooltip and label still carry it.
    const row = option(READY.key);
    expect(row.getAttribute("title")).toContain(full);
    expect(row.getAttribute("aria-label")).toContain(full);
  });

  it("gives the Contents header the legend for the compact line's letters", () => {
    renderList();

    const headers = Array.from(grid().querySelectorAll("thead th"));
    const contents = headers[2];
    // The title lands on the label node `VirtualTable` renders inside the th:
    // `VirtualTableColumn.label` is already a `ReactNode`, so no column type had
    // to change. Hard-coded, not read from `COUNTS_LEGEND`: an assertion that
    // reads the constant cannot catch a wrong constant. Header text and the
    // narrow block's class stay exactly as they were.
    expect(contents?.querySelector("span")?.getAttribute("title")).toBe(
      "m = models, i = images, d = documents, f = other files, a = archives",
    );
    expect(contents?.textContent).toBe("Contents");
    expect(contents?.classList.contains("col-contents")).toBe(true);
  });

  it("draws three confidence bars and the band's own word", () => {
    renderList();

    // Positional on purpose, and it survives only because this change is
    // CSS-only: `display: none` removes no cell from the DOM, so td[3] is still
    // Confidence at 390. Reordering the cells breaks this pin, which is the
    // point - a lockstep assertion above would not catch a swap.
    const cell = option(READY.key).querySelectorAll("td")[3];
    expect(cell.querySelectorAll(".review-conf-bar")).toHaveLength(3);
    expect(
      Array.from(cell.querySelectorAll(".review-conf-bar")).map(node =>
        node.getAttribute("data-level"),
      ),
    ).toEqual(["1", "2", "3"]);
    expect(cell.textContent).toContain("High");
    expect(cell.getAttribute("title")).toBeTruthy();
  });

  it("words the status badge from the row state", () => {
    renderList({
      rows: [
        READY,
        ZIP_ONLY,
        makeRow({
          key: "Held",
          existing_project_id: "p-1",
          existing_project_name: "Held",
          existing_project_match: "marker",
        }),
        makeRow({ key: "Gone", dismissed: true }),
        makeRow({ key: "Unscanned", status: "blocked", blocked_reason: "unresolved_directory" }),
      ],
    });

    const badge = (key: string): HTMLElement | null =>
      option(key).querySelector<HTMLElement>("[data-tone]");
    expect(badge(READY.key)?.textContent).toBe("Ready");
    expect(badge(READY.key)?.getAttribute("data-tone")).toBe("success");
    expect(badge(ZIP_ONLY.key)?.textContent).toBe("Extract first");
    expect(badge(ZIP_ONLY.key)?.getAttribute("data-tone")).toBe("warning");
    expect(badge("Held")?.textContent).toBe("Created");
    expect(badge("Held")?.getAttribute("data-tone")).toBe("accent");
    expect(badge("Gone")?.textContent).toBe("Dismissed");
    expect(badge("Gone")?.getAttribute("data-tone")).toBe("neutral");
    expect(badge("Unscanned")?.textContent).toBe("Not scanned");
    expect(badge("Unscanned")?.getAttribute("data-tone")).toBe("neutral");
  });

  it("marks the detail target with aria-current and the selection with aria-selected", () => {
    renderList({ activeKey: ZIP_ONLY.key, selectedKeys: [READY.key] });

    expect(option(ZIP_ONLY.key).getAttribute("aria-current")).toBe("true");
    expect(option(ZIP_ONLY.key).getAttribute("aria-selected")).toBe("false");
    expect(option(READY.key).getAttribute("aria-current")).toBeNull();
    expect(option(READY.key).getAttribute("aria-selected")).toBe("true");
  });
});

describe("BundleQueueList keyboard", () => {
  it("moves the active row with the arrow keys and Home/End, and focuses it", () => {
    const { onActivate, rowRefs } = renderList({ activeKey: READY.key });
    rowRefs.current.get(ZIP_ONLY.key)?.focus();

    // End lands on the last row, Home on the first, and both move the DETAIL
    // target, not only the caret.
    fireEvent.keyDown(grid(), { key: "End" });
    expect(onActivate).toHaveBeenLastCalledWith(ZIP_ONLY.key);
    expect(document.activeElement).toBe(option(ZIP_ONLY.key));

    fireEvent.keyDown(grid(), { key: "Home" });
    expect(onActivate).toHaveBeenLastCalledWith(READY.key);

    fireEvent.keyDown(grid(), { key: "ArrowDown" });
    expect(onActivate).toHaveBeenLastCalledWith(ZIP_ONLY.key);
    fireEvent.keyDown(grid(), { key: "ArrowUp" });
    expect(onActivate).toHaveBeenLastCalledWith(READY.key);
  });

  it("moves with j and k too, the inspector's own keys", () => {
    const { onActivate } = renderList({ activeKey: READY.key });

    fireEvent.keyDown(grid(), { key: "j" });
    expect(onActivate).toHaveBeenLastCalledWith(ZIP_ONLY.key);

    fireEvent.keyDown(grid(), { key: "k" });
    expect(onActivate).toHaveBeenLastCalledWith(READY.key);
  });

  it("clamps at both ends instead of wrapping", () => {
    const { onActivate } = renderList({ activeKey: READY.key });

    fireEvent.keyDown(grid(), { key: "ArrowUp" });
    expect(onActivate).toHaveBeenLastCalledWith(READY.key);

    cleanup();
    const second = renderList({ rows: [READY], activeKey: READY.key });
    fireEvent.keyDown(grid(), { key: "ArrowDown" });
    expect(second.onActivate).toHaveBeenLastCalledWith(READY.key);
  });

  it("toggles the active row's selection with Space", () => {
    const { onToggleSelection, onActivate } = renderList({ activeKey: ZIP_ONLY.key });

    fireEvent.keyDown(grid(), { key: " " });

    expect(onToggleSelection).toHaveBeenCalledWith(ZIP_ONLY.key);
    // Space is the glyph's equivalent; it does not move the detail target.
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("opens the archive door with Enter on a zip-only row, and nowhere else", () => {
    const { onExtract } = renderList({ activeKey: READY.key });

    fireEvent.keyDown(grid(), { key: "Enter" });
    expect(onExtract).not.toHaveBeenCalled();

    cleanup();
    const zip = renderList({ activeKey: ZIP_ONLY.key });
    fireEvent.keyDown(grid(), { key: "Enter" });
    expect(zip.onExtract).toHaveBeenCalledWith(ZIP_ONLY);
  });

  it("refuses Enter while a write owns the queue, and Space still selects", () => {
    const { onExtract, onToggleSelection } = renderList({
      activeKey: ZIP_ONLY.key,
      actionsLocked: true,
      selectedKeys: [],
    });

    fireEvent.keyDown(grid(), { key: "Enter" });
    fireEvent.keyDown(grid(), { key: " " });

    expect(onExtract).not.toHaveBeenCalled();
    // Space still selects: selecting is a reading, and the lock is on writes.
    expect(onToggleSelection).toHaveBeenCalledWith(ZIP_ONLY.key);
    // And the shortcut is not advertised while the door is shut.
    expect(option(ZIP_ONLY.key).getAttribute("aria-keyshortcuts")).toBeNull();
  });

  it("gives a viewer no selection and no archive door", () => {
    const { onExtract, onToggleSelection } = renderList({
      activeKey: ZIP_ONLY.key,
      canContribute: false,
    });

    fireEvent.keyDown(grid(), { key: " " });
    fireEvent.keyDown(grid(), { key: "Enter" });

    expect(onToggleSelection).not.toHaveBeenCalled();
    expect(onExtract).not.toHaveBeenCalled();
  });

  it("leaves the header checkbox's own keys to it", () => {
    const { onToggleSelection } = renderList({ activeKey: ZIP_ONLY.key });

    const box = grid().querySelector<HTMLInputElement>("thead input[type='checkbox']");
    fireEvent.keyDown(box as HTMLInputElement, { key: " " });

    expect(onToggleSelection).not.toHaveBeenCalled();
  });
});

describe("BundleQueueList mouse and focus", () => {
  it("moves the detail target on a row click", () => {
    const { onActivate } = renderList();

    fireEvent.click(option(ZIP_ONLY.key));

    expect(onActivate).toHaveBeenCalledWith(ZIP_ONLY.key);
  });

  it("toggles the selection from the glyph without moving the detail target", () => {
    const { onActivate, onToggleSelection } = renderList();
    const glyph = option(READY.key).querySelector(".review-check") as HTMLElement;

    fireEvent.click(glyph);

    expect(onToggleSelection).toHaveBeenCalledWith(READY.key);
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("opens the archive dialog from the status badge", () => {
    const { onExtract } = renderList();
    const badge = option(ZIP_ONLY.key).querySelector<HTMLElement>("[data-tone]") as HTMLElement;

    fireEvent.click(badge);

    expect(onExtract).toHaveBeenCalledWith(ZIP_ONLY);
  });

  it("reports whether focus is inside the table, so the host can restore it", () => {
    const { onFocusChange } = renderList();

    fireEvent.focus(option(READY.key));
    expect(onFocusChange).toHaveBeenCalledWith(true);

    fireEvent.blur(option(READY.key), { relatedTarget: document.body });
    expect(onFocusChange).toHaveBeenLastCalledWith(false);
  });
});
