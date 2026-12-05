import {
  Fragment,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type TableHTMLAttributes,
} from "react";

import type { VirtualRowsResult } from "../useVirtualRows";

/** One header column: its key, the cell the header shows (a string, or the
 *  caller's own node such as a checkbox), its own classes, and - when present -
 *  the sort key that makes it a control. */
export type VirtualTableColumn = {
  key: string;
  /** Header cell content: a string, or the caller's own node (a checkbox). */
  label: ReactNode;
  className?: string;
  /** Present = sortable; the button's aria-label is `Sort by ${label}` and the
   *  indicator is " ↑"/" ↓" exactly as the Library's always was. `sortLabel`
   *  lets a node label still name itself in the aria-label. */
  sortKey?: string;
  sortLabel?: string;
};

export type VirtualTableSort = {
  key: string;
  dir: "asc" | "desc";
  onSort: (key: string) => void;
};

type Props<Item> = {
  virtual: VirtualRowsResult;
  /** One item per rendered row, already sliced to the virtual window. */
  rows: readonly Item[];
  /** Stable identity: the React key and the height-cache key. */
  rowKey: (item: Item) => string;
  /** Not needed: the index is `virtual.startRow + offset`. */
  rowIndexOffset?: never;
  columns: readonly VirtualTableColumn[];
  /** Extra cells the caller's row component may emit beyond `columns` (the
   *  spacer rows must span the real width). Defaults to `columns.length`. */
  cellCount?: number;
  /** Optional explicit widths, rendered as a <colgroup> in the same order. */
  colWidths?: readonly string[];
  sort?: VirtualTableSort;
  /** Attributes on the <div> wrapper and the <table>: the Library passes
   *  `data-asset-table` / `data-asset-table-variant`, the bundle queue its own. */
  wrapperProps?: HTMLAttributes<HTMLDivElement>;
  tableProps?: TableHTMLAttributes<HTMLTableElement>;
  renderRow: (
    item: Item,
    rowIndex: number,
    rowRef: (element: HTMLElement | null) => void,
  ) => ReactElement;
  /** The table's accessible name when it is a grid. */
  ariaLabel?: string;
  /** `role="grid"` for the bundle queue, where rows are focusable. Absent for
   *  the Library, whose table keeps native semantics. */
  role?: "grid";
};

/**
 * The one virtualised table shell in the app: a real `<table>` virtualised by
 * the same hook the grid uses, with the caller supplying only its columns and
 * its row component.
 *
 * It is a table and not a div soup because the thing has columns: a screen
 * reader announces "Size, 446 MB" instead of reading a row of loose text. The
 * virtualiser is the grid's, driven in `list` mode, so every list inherits the
 * scroll, measurement, retention and re-anchoring behaviour the grid earned -
 * including the focus pin that stops a row unmounting under a keyboard user
 * mid-interaction.
 *
 * The two spacers are `<tr>`s spanning every cell, `cellCount` of them. A
 * `<tbody>` cannot hold a bare height, so a spacer is a real row with an
 * `aria-hidden` cell; it is the smallest lie that keeps the scroll height
 * exact. The body has no gap: list rows are separated by their own border,
 * which is why `virtual.gap` is 0 here.
 *
 * The caller's row component is responsible for the row's own grammar
 * (`.namecell` / `.rowthumb` / `tr.is-selected` etc.); this shell owns only the
 * table, the header and the window.
 */
export default function VirtualTable<Item>({
  virtual,
  rows,
  rowKey,
  columns,
  cellCount,
  colWidths,
  sort,
  wrapperProps,
  tableProps,
  renderRow,
  ariaLabel,
  role,
}: Props<Item>): ReactElement {
  const columnCount = cellCount ?? columns.length;

  const headerLabel = (column: VirtualTableColumn): string => {
    if (column.sortLabel !== undefined) return column.sortLabel;
    return typeof column.label === "string" ? column.label : "";
  };

  const indicator = (key: string): string => {
    if (sort === undefined || key !== sort.key) return "";
    return sort.dir === "asc" ? " \u2191" : " \u2193";
  };

  return (
    <div
      ref={virtual.setGridWrapRef}
      data-virtual-grid
      data-virtual-list
      {...wrapperProps}
    >
      <table className="table" {...tableProps} role={role} aria-label={ariaLabel}>
        {colWidths !== undefined && (
          <colgroup>
            {colWidths.map((width, index) => (
              <col key={`${columns[index]?.key ?? index}`} style={{ width }} />
            ))}
          </colgroup>
        )}
        <thead>
          <tr>
            {columns.map(column => (
              <th key={column.key} className={column.className} scope="col">
                {column.sortKey !== undefined && sort !== undefined ? (
                  <button
                    type="button"
                    className="sort"
                    onClick={() => sort.onSort(column.sortKey as string)}
                    aria-label={`Sort by ${headerLabel(column)}`}
                  >
                    {column.label}
                    {indicator(column.sortKey)}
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
          {rows.map((item, offset) => {
            const rowIndex = virtual.startRow + offset;
            return (
              <Fragment key={rowKey(item)}>
                {renderRow(item, rowIndex, virtual.setRowRef(rowIndex))}
              </Fragment>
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
