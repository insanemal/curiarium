import type { ReactElement } from "react";

import type { Asset } from "../../lib/api";
import type { VirtualRowsResult } from "../useVirtualRows";
import type { SortDir, SortKey } from "./assetGridMeta";
import AssetRow, { type AssetRowProps } from "./AssetRow";

type Props = {
  /** Virtualization result from the root, in `list` mode; its refs attach verbatim. */
  virtual: VirtualRowsResult;
  /** The rows to paint: one item per row, already sliced to the window. */
  renderedRows: readonly Asset[][];
  /**
   * Everything a row needs except the virtual row index and its ref, which this
   * component owns because they are the virtualiser's, not the caller's.
   */
  rowProps: (item: Asset) => Omit<AssetRowProps, "rowIndex" | "rowRef">;
  sortKey: SortKey;
  sortDir: SortDir;
  onSort: (key: SortKey) => void;
  /**
   * Which column set to draw. `library` is the Library's list
   * (Name · Kind · Ext · Size · Tags); `project` is the project page's
   * (Name · Group · Ext · Size).
   */
  variant?: "library" | "project";
  /**
   * Project only: the declared node a file belongs to, for the Group cell.
   * Supplied by the project page from the SAME `attributeMembers` attribution the
   * tree's counts come from, so the two never describe one file differently.
   */
  groupOf?: (item: Asset) => string;
};

/** One header column: its key, its label, its own classes and its sort key. */
type Column = {
  key: string;
  label: string;
  className?: string;
  sortable?: SortKey;
};

/**
 * The Library's columns, in the order `AssetRow`'s cells appear.
 *
 * `Tags` is a Text column in the mockup; it stays a plain cell here because the
 * Library's row has room for it and the tag chips would be a second control per
 * row.
 */
const LIBRARY_COLUMNS: readonly Column[] = [
  { key: "select", label: "", className: "fit" },
  { key: "name", label: "Name", sortable: "name" },
  { key: "kind", label: "Kind", className: "fit" },
  { key: "ext", label: "Ext", className: "fit" },
  { key: "size", label: "Size", className: "num fit", sortable: "size" },
  { key: "tags", label: "Tags" },
  { key: "more", label: "", className: "fit" },
];

/**
 * The project page's columns.
 *
 * `Group` replaces `Kind`, and `Tags` is gone: every member of a project came
 * from the same folders and the same scan, so "what kind of file is this" is
 * already answered by `Ext`, while "which folder did this come from" is the
 * question the tree asks. That is the design's column set - Name · Group · Ext ·
 * Size - and it is stated ONCE, here, for both tables.
 */
const PROJECT_COLUMNS: readonly Column[] = [
  { key: "select", label: "", className: "fit" },
  { key: "name", label: "Name", sortable: "name" },
  { key: "group", label: "Group", className: "fit" },
  { key: "ext", label: "Ext", className: "fit" },
  { key: "size", label: "Size", className: "num fit", sortable: "size" },
  { key: "more", label: "", className: "fit" },
];

export function columnsFor(variant: "library" | "project"): readonly Column[] {
  return variant === "project" ? PROJECT_COLUMNS : LIBRARY_COLUMNS;
}

/**
 * The Library's list view: a real `<table>`, virtualised by the SAME hook the
 * grid uses.
 *
 * It is a table and not a div soup because the thing has columns: a screen
 * reader announces "Size, 446 MB" instead of reading a row of loose text. The
 * virtualiser is the grid's, driven in `list` mode, so the list inherits every
 * scroll, measurement, retention and re-anchoring behaviour the grid earned -
 * including the focus pin that stops a row unmounting under a keyboard user
 * mid-interaction.
 *
 * The two spacers are `<tr>`s spanning every column. A `<tbody>` cannot hold a
 * bare height, so a spacer is a real row with an `aria-hidden` cell; it is the
 * smallest lie that keeps the scroll height exact. The body has no gap: list
 * rows are separated by their own border, which is why `virtual.gap` is 0 here.
 *
 * `variant` is a column set, not a second component: the project page mounts
 * this table, the same `.table` / `.namecell` / `.rowthumb` / `tr.is-selected`
 * grammar and the same virtualiser, because a project is a listing and not a
 * different kind of page.
 */
export default function AssetListBody({
  virtual,
  renderedRows,
  rowProps,
  sortKey,
  sortDir,
  onSort,
  variant = "library",
  groupOf,
}: Props): ReactElement {
  const columns = columnsFor(variant);
  const columnCount = columns.length;

  const indicator = (key: string): string => {
    if (key !== sortKey) return "";
    return sortDir === "asc" ? " \u2191" : " \u2193";
  };

  return (
    <div ref={virtual.setGridWrapRef} data-virtual-grid data-virtual-list>
      <table className="table" data-asset-table data-asset-table-variant={variant}>
        <thead>
          <tr>
            {columns.map(column => (
              <th key={column.key} className={column.className} scope="col">
                {column.sortable !== undefined ? (
                  <button
                    type="button"
                    className="sort"
                    onClick={() => onSort(column.sortable as SortKey)}
                    aria-label={`Sort by ${column.label}`}
                  >
                    {column.label}
                    {indicator(column.key)}
                  </button>
                ) : (
                  column.label
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {virtual.startRow > 0 && (
            <tr data-virtual-spacer="top" aria-hidden="true">
              <td colSpan={columnCount} style={{ height: virtual.topSpacer }} />
            </tr>
          )}
          {renderedRows.map((row, offset) => {
            const item = row[0];
            if (!item) return null;
            const rowIndex = virtual.startRow + offset;
            return (
              <AssetRow
                key={item.id}
                {...rowProps(item)}
                variant={variant}
                groupLabel={groupOf === undefined ? undefined : groupOf(item)}
                rowIndex={rowIndex}
                rowRef={virtual.setRowRef(rowIndex)}
              />
            );
          })}
          {virtual.endRow >= 0 && virtual.endRow < virtual.rowCount - 1 && (
            <tr data-virtual-spacer="bottom" aria-hidden="true">
              <td colSpan={columnCount} style={{ height: virtual.bottomSpacer }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
