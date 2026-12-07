import type { ReactElement, TableHTMLAttributes } from "react";

import type { Asset } from "../../lib/api";
import type { VirtualRowsResult } from "../useVirtualRows";
import type { SortDir, SortKey } from "./assetGridMeta";
import AssetRow, { type AssetRowProps } from "./AssetRow";
import VirtualTable, { type VirtualTableColumn } from "./VirtualTable";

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
 *
 * At widths of 768px and below Group is dropped entirely (`.col-group` in
 * index.css's `max-width: 768px` block): a phone has no room for a column of
 * truncated folder words, and the tree above the table already answers the same
 * question. Nothing is lost on that screen - each row's `title` still spells
 * the group out (`AssetRow`'s `projectRowTitle`), so the value survives its
 * column.
 */
const PROJECT_COLUMNS: readonly Column[] = [
  { key: "select", label: "", className: "fit" },
  { key: "name", label: "Name", sortable: "name" },
  { key: "group", label: "Group", className: "fit col-group" },
  { key: "ext", label: "Ext", className: "fit" },
  { key: "size", label: "Size", className: "num fit", sortable: "size" },
  { key: "more", label: "", className: "fit" },
];

export function columnsFor(variant: "library" | "project"): readonly Column[] {
  return variant === "project" ? PROJECT_COLUMNS : LIBRARY_COLUMNS;
}

/** `Column` is the Asset table's own vocabulary; the shell wants its generic
 *  column shape, so the sort key and its spoken label are mapped once here. */
function virtualColumns(columns: readonly Column[]): readonly VirtualTableColumn[] {
  return columns.map(column => ({
    key: column.key,
    label: column.label,
    className: column.className,
    ...(column.sortable === undefined
      ? {}
      : { sortKey: column.sortable, sortLabel: column.label }),
  }));
}

/**
 * The Library's list view: the shared `VirtualTable` shell with the Asset row
 * component and one of two column sets. The shell owns the table, the header,
 * the spacers and the virtualiser's refs (see `VirtualTable` for why those are
 * shaped the way they are); this component owns what an asset row IS: the
 * columns and the `<AssetRow>` it paints.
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
  const items = renderedRows
    .map(row => row[0])
    .filter((item): item is Asset => item !== undefined);

  // The DOM keeps its historical `data-asset-table="true"` value: the attribute
  // is a marker, and the tests select it by presence.
  const tableProps = {
    "data-asset-table": true,
    "data-asset-table-variant": variant,
  } as TableHTMLAttributes<HTMLTableElement>;

  return (
    <VirtualTable
      virtual={virtual}
      rows={items}
      rowKey={item => item.id}
      columns={virtualColumns(columns)}
      cellCount={columns.length}
      sort={{ key: sortKey, dir: sortDir, onSort: key => onSort(key as SortKey) }}
      tableProps={tableProps}
      renderRow={(item, rowIndex, rowRef) => (
        <AssetRow
          {...rowProps(item)}
          variant={variant}
          groupLabel={groupOf === undefined ? undefined : groupOf(item)}
          rowIndex={rowIndex}
          rowRef={rowRef}
        />
      )}
    />
  );
}
