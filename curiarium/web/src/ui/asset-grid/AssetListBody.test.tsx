// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { Asset } from "../../lib/api";

vi.mock("../../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  addProjectAssets: vi.fn(),
  batchDeleteAssets: vi.fn(),
  batchMoveAssets: vi.fn(),
  batchSetMeta: vi.fn(),
  batchSetTags: vi.fn(),
  createProject: vi.fn(),
  createFolder: vi.fn(),
  deleteAsset: vi.fn(),
  deleteAssetFile: vi.fn(),
  deletePreparedPrint: vi.fn(),
  downloadZip: vi.fn(),
  fileUrl: vi.fn((rel: string) => rel),
  getAssetDeletePreview: vi.fn(),
  getLibraryScanStatus: vi.fn(),
  assetFilePreviewUrl: vi.fn((rel: string) => `${rel}?inline=1`),
  listAssetFileLimits: vi.fn(async () => ({
    count: 0,
    total_bytes: 0,
    max_count: 0,
    max_file_bytes: 0,
    max_total_bytes: 0,
  })),
  listAssetFiles: vi.fn(async () => []),
  renameAssetFile: vi.fn(),
  reorderAssetFiles: vi.fn(async (_assetId: string, fileIds: string[]) => fileIds),
  listAssets: vi.fn(),
  listFolders: vi.fn(async () => []),
  listProjects: vi.fn(async () => []),
  listCreators: vi.fn(async () => []),
  listTags: vi.fn(async () => []),
  setTags: vi.fn(),
  startLibraryScan: vi.fn(),
  updateAssetFolder: vi.fn(),
  updateAssetMeta: vi.fn(),
  uploadAsset: vi.fn(),
  uploadAssetFile: vi.fn(),
}));

vi.mock("../ModelViewer", () => ({
  default: () => null,
  ModelSnapshot: () => null,
}));

vi.mock("../LightBurnPreview", () => ({
  default: () => null,
}));

import { chunkRows } from "../../lib/virtualGrid";
import { formatBytes } from "../../lib/format";
import indexCss from "../../index.css?raw";
import { useVirtualRows } from "../useVirtualRows";
import AssetListBody, { columnsFor } from "./AssetListBody";
import type { AssetRowProps } from "./AssetRow";
import type { SortDir, SortKey } from "./assetGridMeta";

const TOTAL = 2000;

/**
 * The text inside the `@media (max-width: <width>px)` block, by brace match: a
 * slice of that block only, so a rule in a differently-numbered block cannot
 * satisfy an assertion aimed at this one.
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

function makeAsset(index: number): Asset {
  return {
    id: `asset-${index}`,
    name: `Part ${index}`,
    filename: `part-${index}.stl`,
    mime: "model/stl",
    size: 1000 + index,
    tags: [],
    url: `/file/asset-${index}`,
    thumb_url: null,
    supporting_file_count: 0,
  };
}

const ITEMS = Array.from({ length: TOTAL }, (_, index) => makeAsset(index));

/** Everything a row needs that is not the virtual row index or its ref. */
function rowProps(item: Asset): Omit<AssetRowProps, "rowIndex" | "rowRef"> {
  return {
    item,
    canContribute: true,
    canDelete: true,
    onDownloadSingle: vi.fn(),
    onDownloadByTag: vi.fn(),
    downloading: false,
    onDelete: vi.fn(),
    onAddToProject: vi.fn(),
    selected: false,
    onToggleSelected: vi.fn(),
    slicerEnabled: false,
    slicerLabel: "Orca",
    onOpenInSlicer: vi.fn(),
    engravingEnabled: false,
    engraverLabel: "LightBurn",
    onOpenInEngraving: vi.fn(),
    theme: "dark",
    previewMode: "automatic",
    onAssetChanged: vi.fn(),
    onForgetMissing: vi.fn(),
    onRescanMissing: vi.fn(),
    onExtractArchive: vi.fn(),
    rescanning: false,
    onClearPreparedPrint: vi.fn(),
    preparedClearing: false,
  };
}

type HarnessProps = {
  items: readonly Asset[];
  sortKey?: SortKey;
  sortDir?: SortDir;
  onSort?: (key: SortKey) => void;
  variant?: "library" | "project";
  groupOf?: (item: Asset) => string;
  selectedId?: string;
};

/** The hook driven in list mode, exactly as `AssetGrid` drives it. */
function Harness({
  items,
  sortKey = "name",
  sortDir = "asc",
  onSort,
  variant,
  groupOf,
  selectedId,
}: HarnessProps) {
  const virtual = useVirtualRows({ items, cols: 3, mode: "list" });
  const rows = chunkRows(items, virtual.cols).slice(
    virtual.startRow,
    virtual.endRow + 1,
  );
  return (
    <AssetListBody
      virtual={virtual}
      renderedRows={rows}
      rowProps={item => ({ ...rowProps(item), selected: item.id === selectedId })}
      sortKey={sortKey}
      sortDir={sortDir}
      onSort={onSort ?? (() => {})}
      variant={variant}
      groupOf={groupOf}
    />
  );
}

afterEach(cleanup);

describe("AssetListBody", () => {
  it("is a real table with one column per heading", () => {
    render(<Harness items={ITEMS} />);

    const table = document.querySelector<HTMLTableElement>("[data-asset-table]");
    expect(table).not.toBeNull();
    expect(table?.tagName).toBe("TABLE");

    const headers = Array.from(table!.querySelectorAll("th")).map(th => th.textContent);
    expect(headers).toEqual(["", "Name ↑", "Kind", "Ext", "Size", "Tags", ""]);
    // Every row's cells line up with the headings.
    const firstRow = table!.querySelector("tbody tr[data-row-index]");
    expect(firstRow?.querySelectorAll("td")).toHaveLength(headers.length);
  });

  it("bounds the DOM for 2,000 items: only the visible window is mounted", () => {
    render(<Harness items={ITEMS} />);

    const mounted = document.querySelectorAll("tr[data-row-index]");
    // A window, not the list: 2,000 rows would be 2,000 <tr>s and 14,000 <td>s.
    expect(mounted.length).toBeGreaterThan(0);
    expect(mounted.length).toBeLessThan(60);
    expect(document.querySelectorAll("[data-asset-table] td").length).toBeLessThan(400);

    // The window starts at the top and is contiguous.
    const indexes = Array.from(mounted).map(row => Number(row.getAttribute("data-row-index")));
    expect(indexes[0]).toBe(0);
    for (let i = 1; i < indexes.length; i += 1) {
      expect(indexes[i]).toBe(indexes[i - 1] + 1);
    }
  });

  it("renders one item per row, never a chunk of columns", () => {
    render(<Harness items={ITEMS} />);

    const rows = Array.from(document.querySelectorAll<HTMLElement>("tr[data-row-index]"));
    // One `<tr>` holds exactly one asset, and the nth window row is the nth item.
    rows.forEach((row, offset) => {
      expect(row.getAttribute("data-asset-id")).toBe(`asset-${offset}`);
      expect(within(row).getAllByRole("link")).toHaveLength(1);
    });
  });

  it("reserves the unseen height with spacer rows so the scrollbar is honest", () => {
    render(<Harness items={ITEMS} />);

    // At the top there is nothing above, so only the bottom spacer exists.
    expect(document.querySelector('[data-virtual-spacer="top"]')).toBeNull();
    const bottom = document.querySelector<HTMLElement>('[data-virtual-spacer="bottom"]');
    expect(bottom).not.toBeNull();
    expect(Number.parseFloat(bottom!.querySelector("td")!.style.height)).toBeGreaterThan(0);
    // A spacer spans the whole table, or the scroll height would be short.
    expect(bottom!.querySelector("td")!.getAttribute("colspan")).toBe("7");
  });

  it("sorts from the header, one tab stop per sortable column", () => {
    const onSort = vi.fn();
    render(<Harness items={ITEMS} onSort={onSort} />);

    // The heading is a label; the button inside it is the control.
    const name = screen.getByRole("button", { name: "Sort by Name" });
    fireEvent.click(name);
    expect(onSort).toHaveBeenCalledWith("name");

    fireEvent.click(screen.getByRole("button", { name: "Sort by Size" }));
    expect(onSort).toHaveBeenCalledWith("size");

    // Kind, Ext and Tags are not sort keys, so they are not buttons.
    expect(screen.queryByRole("button", { name: /Sort by Kind/ })).toBeNull();
  });

  it("marks the selected row and the row holds the same rename door as a card", () => {
    render(<Harness items={ITEMS.slice(0, 1)} />);

    const row = document.querySelector<HTMLElement>("tr[data-row-index]");
    expect(row?.hasAttribute("data-selected")).toBe(false);
    // One selection control and one kebab per row, named exactly as on a card.
    expect(within(row as HTMLElement).getByRole("checkbox", { name: "Select Part 0" })).toBeTruthy();
    expect(
      within(row as HTMLElement).getByRole("button", { name: "More actions" }),
    ).toBeTruthy();
  });
});

describe("AssetListBody project variant", () => {
  it("defaults to the library column set", () => {
    render(<Harness items={ITEMS.slice(0, 1)} />);

    const table = document.querySelector<HTMLTableElement>("[data-asset-table]");
    expect(table?.dataset.assetTableVariant).toBe("library");
    expect(columnsFor("library")).toHaveLength(7);
  });

  it("draws the project columns with the same sort indicators as the library", () => {
    const view = render(<Harness items={ITEMS.slice(0, 1)} variant="project" />);

    const table = document.querySelector<HTMLTableElement>("[data-asset-table]");
    expect(table?.dataset.assetTableVariant).toBe("project");
    const headers = Array.from(table!.querySelectorAll("th")).map(th => th.textContent);
    expect(headers).toEqual(["", "Name ↑", "Group", "Ext", "Size", ""]);
    expect(columnsFor("project")).toHaveLength(6);

    // Descending is the same arrow the library's Size column shows.
    view.unmount();
    render(
      <Harness items={ITEMS.slice(0, 1)} variant="project" sortKey="size" sortDir="desc" />,
    );
    expect(screen.getByRole("button", { name: "Sort by Size" }).textContent).toBe("Size ↓");
    expect(screen.getByRole("button", { name: "Sort by Name" }).textContent).toBe("Name");
  });

  it("every project row lines up with the six project columns", () => {
    render(<Harness items={ITEMS} variant="project" />);

    const rows = Array.from(document.querySelectorAll("tr[data-row-index]"));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.querySelectorAll("td")).toHaveLength(6);
  });

  it("project rows carry the group label and keep the shared row grammar", () => {
    render(
      <Harness
        items={ITEMS.slice(0, 2)}
        variant="project"
        groupOf={item => `Group of ${item.id}`}
        selectedId="asset-1"
      />,
    );

    const rows = Array.from(document.querySelectorAll<HTMLElement>("tr[data-row-index]"));
    expect(rows[0].querySelector("[data-row-group]")?.textContent).toBe("Group of asset-0");
    expect(rows[1].querySelector("[data-row-group]")?.textContent).toBe("Group of asset-1");
    for (const row of rows) {
      expect(row.querySelector(".namecell")).toBeTruthy();
      expect(row.querySelector(".rowthumb")).toBeTruthy();
    }
    // The selection grammar is the library's own `tr.is-selected`.
    expect(rows[1].classList.contains("is-selected")).toBe(true);
    expect(rows[0].classList.contains("is-selected")).toBe(false);
  });

  it("the bottom spacer spans the six project columns", () => {
    render(<Harness items={ITEMS} variant="project" />);

    const bottom = document.querySelector<HTMLElement>('[data-virtual-spacer="bottom"]');
    expect(bottom).not.toBeNull();
    expect(bottom!.querySelector("td")!.getAttribute("colspan")).toBe("6");
  });

  it("drops Group from the header and the cell in the same class", () => {
    render(
      <Harness items={ITEMS.slice(0, 2)} variant="project" groupOf={() => "Top level"} />,
    );

    const header = screen.getByRole("columnheader", { name: "Group" });
    const row = document.querySelector<HTMLElement>("tr[data-row-index]");
    const cell = row?.querySelector<HTMLElement>("[data-row-group]");
    expect(cell).not.toBeNull();

    const headerHasClass = header.classList.contains("col-group");
    const cellHasClass = cell!.classList.contains("col-group");
    // A header-only edit leaves the cell count intact - the header still paints
    // a column - and silently shifts every heading one column along, so no
    // count can catch it. Only the pair can.
    expect(headerHasClass).toBe(cellHasClass);
    expect(headerHasClass).toBe(true);
  });

  it("gives every project row the same tooltip its cells print", () => {
    render(
      <Harness items={ITEMS.slice(0, 1)} variant="project" groupOf={() => "Top level"} />,
    );

    const row = document.querySelector<HTMLElement>("tr[data-row-index]");
    // The row's own reading order, built from the same cells the table prints.
    expect(row?.getAttribute("title")).toBe(
      ["Part 0", "part-0.stl", "Top level", "stl", formatBytes(1000)].join(" \u00b7 "),
    );
    // Pinned literally as well: the string is the contract, not the join.
    expect(row?.getAttribute("title")).toBe(
      "Part 0 \u00b7 part-0.stl \u00b7 Top level \u00b7 stl \u00b7 1000 B",
    );
  });

  it("an empty group renders an en dash in the cell and the title, not a blank", () => {
    render(<Harness items={ITEMS.slice(0, 1)} variant="project" groupOf={() => ""} />);

    const row = document.querySelector<HTMLElement>("tr[data-row-index]");
    // `groupOf` can answer "": `??` would leave the cell blank, so this pins `||`.
    expect(row?.querySelector("[data-row-group]")?.textContent).toBe("\u2013");
    expect(row?.getAttribute("title")).toContain(" \u00b7 \u2013 \u00b7 ");
    expect(row?.getAttribute("title")).toBe(
      "Part 0 \u00b7 part-0.stl \u00b7 \u2013 \u00b7 stl \u00b7 1000 B",
    );
  });

  it("the anchor's title is the row's title in a project, the filename in the library", () => {
    const view = render(
      <Harness items={ITEMS.slice(0, 1)} variant="project" groupOf={() => "Top level"} />,
    );

    const projectRow = document.querySelector<HTMLElement>("tr[data-row-index]");
    const rowTitle = projectRow?.getAttribute("title");
    // The innermost `title` wins, so a filename-only anchor would mask the row's
    // tooltip exactly where the pointer lands.
    expect(projectRow?.querySelector("a.n")?.getAttribute("title")).toBe(rowTitle);

    view.unmount();
    render(<Harness items={ITEMS.slice(0, 1)} />);
    const libraryRow = document.querySelector<HTMLElement>("tr[data-row-index]");
    // The library keeps its filename anchor and has no row tooltip at all.
    expect(libraryRow?.querySelector("a.n")?.getAttribute("title")).toBe("part-0.stl");
    expect(libraryRow?.hasAttribute("title")).toBe(false);
  });

  it("exposes a project row's tooltip as its accessible name too", () => {
    const view = render(
      <Harness items={ITEMS.slice(0, 1)} variant="project" groupOf={() => "Top level"} />,
    );

    const projectRow = document.querySelector<HTMLElement>("tr[data-row-index]");
    // `.col-group` is `display: none` below 768px, which removes the Group cell
    // from the accessibility tree: the row's own name is then the only place a
    // screen reader can read the value the table dropped. One string, both
    // attributes - the rule BundleQueueList already holds.
    expect(projectRow?.getAttribute("aria-label")).toBe(projectRow?.getAttribute("title"));
    expect(projectRow?.getAttribute("aria-label")).toBe(
      "Part 0 \u00b7 part-0.stl \u00b7 Top level \u00b7 stl \u00b7 1000 B",
    );

    view.unmount();
    render(<Harness items={ITEMS.slice(0, 1)} />);
    const libraryRow = document.querySelector<HTMLElement>("tr[data-row-index]");
    // The library drops no column and carries neither attribute.
    expect(libraryRow?.hasAttribute("title")).toBe(false);
    expect(libraryRow?.hasAttribute("aria-label")).toBe(false);
  });
});

describe("AssetListBody narrow widths", () => {
  it("index.css hides .col-group inside the 768px block", () => {
    const block = mediaBlock(indexCss, 768);
    // jsdom cannot evaluate the media query, so no rendered assertion can prove
    // this class is anything but a dead hook: the stylesheet's own block is the
    // only evidence, and the slice is pinned to the 768 block number so a rule
    // in a differently-numbered block cannot satisfy it.
    expect(block).toMatch(/\.col-group[^{}]*\{[^}]*display:\s*none/);
  });
});
