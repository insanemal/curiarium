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
};

/** The table's columns, in the order `AssetRow`'s cells appear. */
const COLUMNS: { key: string; label: string; className?: string; sortable?: SortKey }[] = [
  { key: "select", label: "", className: "fit" },
  { key: "name", label: "Name", sortable: "name" },
  { key: "kind", label: "Kind", className: "fit" },
  { key: "ext", label: "Ext", className: "fit" },
  { key: "size", label: "Size", className: "num fit", sortable: "size" },
  { key: "tags", label: "Tags" },
  { key: "more", label: "", className: "fit" },
];

const COLUMN_COUNT = COLUMNS.length;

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
 */
export default function AssetListBody({
  virtual,
  renderedRows,
  rowProps,
  sortKey,
  sortDir,
  onSort,
}: Props): ReactElement {
  const indicator = (key: string): string => {
    if (key !== sortKey) return "";
    return sortDir === "asc" ? " \u2191" : " \u2193";
  };

  return (
    <div ref={virtual.setGridWrapRef} data-virtual-grid data-virtual-list>
      <table className="table" data-asset-table>
        <thead>
          <tr>
            {COLUMNS.map(column => (
              <th key={column.key} className={column.className} scope="col">
                {column.sortable ? (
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
              <td colSpan={COLUMN_COUNT} style={{ height: virtual.topSpacer }} />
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
                rowIndex={rowIndex}
                rowRef={virtual.setRowRef(rowIndex)}
              />
            );
          })}
          {virtual.endRow >= 0 && virtual.endRow < virtual.rowCount - 1 && (
            <tr data-virtual-spacer="bottom" aria-hidden="true">
              <td colSpan={COLUMN_COUNT} style={{ height: virtual.bottomSpacer }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
