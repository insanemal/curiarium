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
import { useVirtualRows } from "../useVirtualRows";
import AssetListBody from "./AssetListBody";
import type { AssetRowProps } from "./AssetRow";
import type { SortKey } from "./assetGridMeta";

const TOTAL = 2000;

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

/** The hook driven in list mode, exactly as `AssetGrid` drives it. */
function Harness({
  items,
  sortKey = "name",
  onSort,
}: {
  items: readonly Asset[];
  sortKey?: SortKey;
  onSort?: (key: SortKey) => void;
}) {
  const virtual = useVirtualRows({ items, cols: 3, mode: "list" });
  const rows = chunkRows(items, virtual.cols).slice(
    virtual.startRow,
    virtual.endRow + 1,
  );
  return (
    <AssetListBody
      virtual={virtual}
      renderedRows={rows}
      rowProps={rowProps}
      sortKey={sortKey}
      sortDir="asc"
      onSort={onSort ?? (() => {})}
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
