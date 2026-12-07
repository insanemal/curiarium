// The bundle queue's table: one virtualised list of bundles, in queue order,
// mounted on the shared `VirtualTable` shell in the grid's LIST mode.
//
// One tab stop per ROW: the active row is the only tabbable data row and nothing
// focusable lives inside one - the selection glyph and the status badge are
// `span`s with an `onClick` and no `tabIndex`/`role` on purpose. The only
// focusable control outside a data row is the header's select-all box. Their
// keyboard equivalents are Space (the glyph) and Enter (the archive door),
// handled on the table element.
//
// The path is deliberately not a column: it is in the row's tooltip and in the
// inspector, and the search field reaches it. At 768px and below the row's
// tooltip is also where Contents and Confidence go: `.col-contents` and
// `.col-confidence` hide those columns and `.col-name` takes their width (see
// the narrow block in index.css).

import React from "react";
import { Check } from "lucide-react";
import type { TableHTMLAttributes } from "react";

import type { BundleDetectItem } from "../../lib/api/bundles";
import type { ResolvedTheme } from "../../lib/settings";
import VirtualTable, { type VirtualTableColumn } from "../asset-grid/VirtualTable";
import Badge, { type BadgeTone } from "../primitives/Badge";
import Checkbox from "../primitives/Checkbox";
import { useVirtualRows } from "../useVirtualRows";
import {
  COUNTS_LEGEND,
  actableReason,
  archiveExtractTitle,
  confidenceLabel,
  confidenceWord,
  countsCompactLine,
  countsLine,
  isArchiveOnly,
  rowStateChip,
} from "./bundleRows";
import { rowsLine } from "./bundleQueueCopy";
import { rowState, STATE_LABELS, type RowState } from "./bundleSegments";
import { CoverThumb } from "./BundleQueueChrome";

/** A row state's tone. Kept beside the two places a state is painted (this
 *  table's Status cell and the inspector's badge) so one state cannot wear two
 *  colours. */
function stateTone(state: RowState): BadgeTone {
  switch (state) {
    case "ready":
      return "success";
    case "extract-first":
      return "warning";
    case "already-project":
      return "accent";
    case "not-scanned":
      return "neutral";
    case "dismissed":
      return "neutral";
  }
}

/** The Status cell's words: the archive door keeps the state's own word, and an
 *  existing project keeps the chip's weaker words ("Created"/"In project"). */
function stateLabel(row: BundleDetectItem): string {
  if (rowState(row) === "already-project") return rowStateChip(row).label;
  return STATE_LABELS[rowState(row)];
}

/**
 * The row's one tooltip, reused as its accessible label: name, path, contents,
 * confidence, status.
 *
 * Contents and Confidence are hidden at 768px and below (`.col-contents` /
 * `.col-confidence`), so the row has to carry what they said or a phone loses
 * both facts. Every part is the cells' own function - `countsLine`,
 * `confidenceLabel`, `stateLabel` - so the tooltip can never contradict a cell
 * that is still on screen.
 *
 * `title` and `aria-label` are the same string from one call: `display: none`
 * has already removed those two cells from the accessibility tree, which makes
 * the label load-bearing rather than decorative, and two separately authored
 * strings would drift apart.
 */
function bundleRowTitle(row: BundleDetectItem): string {
  return [
    row.title,
    row.rel_path,
    countsLine(row),
    confidenceLabel(row.confidence),
    stateLabel(row),
  ].join(" \u00b7 ");
}

/** The archive door's two faces. A live door carries the underline and pointer;
 *  a shut one is the same badge styled as any other status, because a control
 *  that still looks like a door while refusing is the defect the run's write
 *  gate exists against. */
function blockedReasonClass(live: boolean): string {
  if (!live) return "review-row-status";
  return "review-row-status underline decoration-dotted underline-offset-2 hover:text-accent cursor-pointer";
}

type Props = {
  /** The rows the queue is showing, in queue order (already filtered). */
  rows: BundleDetectItem[];
  /** The shell's scroll container, so the window follows it. */
  scrollElementRef?: React.RefObject<HTMLElement | null>;
  selectedKeys: string[];
  /** The row the detail pane describes. Never null while `rows` is non-empty. */
  activeKey: string | null;
  /** The write gate: a viewer may select rows to read, but has no bulk write. */
  canContribute: boolean;
  /** A write already owns the queue, so the archive door is shut. */
  actionsLocked: boolean;
  theme: ResolvedTheme;
  /** The row elements, so the host's focus ladder can move the caret to the row
   *  that replaced a vanished one. */
  rowRefs: React.MutableRefObject<Map<string, HTMLElement>>;
  /** Where the active row sat, so a vanish lands on its successor. */
  lastIndexRef: React.MutableRefObject<number>;
  /** The header's select-all state, and the one control that changes it. */
  selectAll: { checked: boolean; indeterminate: boolean; onChange: () => void };
  onActivate: (key: string) => void;
  onToggleSelection: (key: string) => void;
  /** Enter on a zip-only row: the status badge's keyboard equivalent. */
  onExtract: (row: BundleDetectItem) => void;
  /** Whether focus is inside the table, which the host's ladder reads. */
  onFocusChange: (inside: boolean) => void;
};

// The `col-*` classes are the narrow block's hooks (index.css, `<=768px`): each
// one is on the header here and on the row's own cell below, so the two cannot
// disagree about which column went. The `col` elements keep their declared
// widths either way - `display: none` is a cascade outcome, not a DOM edit.
const COLUMNS: readonly VirtualTableColumn[] = [
  { key: "name", label: "Name", className: "col-name" },
  {
    key: "contents",
    label: <span title={COUNTS_LEGEND}>Contents</span>,
    className: "col-contents",
  },
  { key: "confidence", label: "Confidence", className: "fit col-confidence" },
  { key: "status", label: "Status", className: "fit" },
];

const COL_WIDTHS = ["36px", "44%", "auto", "108px", "124px"] as const;

export default function BundleQueueList({
  rows,
  scrollElementRef,
  selectedKeys,
  activeKey,
  canContribute,
  actionsLocked,
  theme,
  rowRefs,
  lastIndexRef,
  selectAll,
  onActivate,
  onToggleSelection,
  onExtract,
  onFocusChange,
}: Props): React.ReactElement {
  const items = React.useMemo(() => rows.map(row => ({ id: row.key })), [rows]);
  const virtual = useVirtualRows({ scrollElementRef, items, cols: 1, mode: "list" });
  const painted = rows.slice(virtual.startRow, virtual.endRow + 1);
  const paintedCount =
    virtual.endRow >= virtual.startRow ? virtual.endRow - virtual.startRow + 1 : 0;

  const moveActive = (index: number): void => {
    const row = rows[index];
    if (!row) return;
    lastIndexRef.current = index;
    onActivate(row.key);
    rowRefs.current.get(row.key)?.focus();
  };

  // Arrow keys, Home/End, j/k, Space and Enter: the mouse's gestures, without a
  // mouse. A click on the row body moves the detail target; the glyph toggles
  // bulk selection. j/k are the inspector's own movement keys, so the two panes
  // answer the same gesture. Nothing focusable lives in a row except the header
  // checkbox, which owns its own keys, so a key arriving from an input is left
  // to that input.
  const handleKeyDown = (event: React.KeyboardEvent<HTMLTableElement>): void => {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
    if (rows.length === 0) return;
    const last = rows.length - 1;
    const current = Math.max(0, rows.findIndex(row => row.key === activeKey));
    switch (event.key) {
      case "ArrowDown":
      case "j":
        event.preventDefault();
        moveActive(Math.min(current + 1, last));
        break;
      case "ArrowUp":
      case "k":
        event.preventDefault();
        moveActive(Math.max(current - 1, 0));
        break;
      case "Home":
        event.preventDefault();
        moveActive(0);
        break;
      case "End":
        event.preventDefault();
        moveActive(last);
        break;
      case " ":
        event.preventDefault();
        if (canContribute && activeKey !== null) onToggleSelection(activeKey);
        break;
      case "Enter": {
        // The status badge is the mouse's door (it cannot be focusable inside a
        // row); Enter is its keyboard equivalent, gated on the same
        // `canContribute && isArchiveOnly` predicate plus the run's write lock,
        // so the two cannot disagree about who may extract when.
        event.preventDefault();
        if (!canContribute || actionsLocked || activeKey === null) break;
        const row = rows.find(item => item.key === activeKey);
        if (row && isArchiveOnly(row)) onExtract(row);
        break;
      }
      default:
        break;
    }
  };

  const handleBlur = (event: React.FocusEvent<HTMLTableElement>): void => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    onFocusChange(false);
  };

  const columns: readonly VirtualTableColumn[] = [
    {
      key: "select",
      // The header's select-all is the only focusable control outside a data row.
      label: (
        <Checkbox
          ariaLabel="Select all rows shown"
          checked={selectAll.checked}
          indeterminate={selectAll.indeterminate}
          onChange={selectAll.onChange}
        />
      ),
      className: "fit",
    },
    ...COLUMNS,
  ];

  const tableProps = {
    "data-bundle-table": true,
    "aria-rowcount": rows.length + 1,
    onKeyDown: handleKeyDown,
    onFocus: () => onFocusChange(true),
    onBlur: handleBlur,
  } as TableHTMLAttributes<HTMLTableElement>;

  const renderRow = (
    row: BundleDetectItem,
    rowIndex: number,
    rowRef: (element: HTMLElement | null) => void,
  ): React.ReactElement => {
    const isSelected = selectedKeys.includes(row.key);
    const isActive = row.key === activeKey;
    const state = rowState(row);
    const chip = rowStateChip(row);
    // The badge only renders as a door for a contributor, and only while the
    // one-step run does not hold the queue's writes.
    const archiveDoorLive = !actionsLocked && state === "extract-first";
    const archiveBadge = canContribute && state === "extract-first";
    const rowTitle = bundleRowTitle(row);
    return (
      <tr
        role="row"
        aria-selected={isSelected}
        // One computed string for both: the tooltip is hover-only, and the
        // label is all a screen reader gets of Contents and Confidence once
        // the narrow block hides their cells.
        title={rowTitle}
        aria-label={rowTitle}
        // The row the detail panel describes, not only the row styled as current.
        aria-current={isActive ? "true" : undefined}
        // Only the archive-first row advertises Enter, and `aria-keyshortcuts`
        // is the one way to say so without adding a tab stop.
        aria-keyshortcuts={canContribute && archiveDoorLive ? "Enter" : undefined}
        aria-rowindex={rowIndex + 2}
        data-bundle-row={row.key}
        data-row-index={rowIndex}
        tabIndex={isActive ? 0 : -1}
        className={
          isSelected && isActive
            ? "review-row is-selected is-current"
            : isSelected
              ? "review-row is-selected"
              : isActive
                ? "review-row is-current"
                : "review-row"
        }
        ref={element => {
          rowRef(element);
          if (element) rowRefs.current.set(row.key, element);
          else rowRefs.current.delete(row.key);
        }}
        onClick={() => onActivate(row.key)}
      >
        <td className="fit">
          {/* A plain span, not a checkbox: nothing focusable may live inside a
              data row, or the table would have a second tab stop per row. The
              row body selects the detail target, this glyph selects for bulk
              actions, and Space is this glyph's keyboard equivalent. */}
          <span
            className={isSelected ? "review-check is-selected" : "review-check"}
            aria-hidden="true"
            onClick={
              canContribute
                ? event => {
                    event.stopPropagation();
                    onToggleSelection(row.key);
                  }
                : undefined
            }
          >
            {isSelected && <Check className="h-3 w-3" />}
          </span>
        </td>
        <td className="col-name">
          <div className="namecell">
            <CoverThumb cover={row.cover} theme={theme} />
            {/* The name and its thumbnail are the largest hover targets left
                once two columns are gone. The innermost title wins, so a
                path-only title here would mask the row's tooltip exactly where
                the pointer rests; it carries the same string instead. */}
            <span className="n trunc" title={rowTitle}>
              {row.title}
            </span>
          </div>
        </td>
        {/* The tightest budget is 1440's 204.81px column - 184.81px of content
            box once the cell's 2x10px padding is taken - not 1180's 410.89px,
            which is the WIDEST column, so Mf-k7mh's comment named the wrong
            ceiling. Measured column widths: 323.53px at 1024, 410.89px at 1180,
            204.81px at 1440 (runD-after.txt). What paints here now is the
            compact line, which fits that budget; the full counts sentence stays
            reachable in this cell's `title`. */}
        <td className="num col-contents" title={countsLine(row)}>
          {/* The compact span is what paints, since the full sentence cannot fit
              this column at any width. It stays reachable three ways - this
              cell's `title`, the `sr-only` span below, and the row's own
              title/aria-label (`bundleRowTitle`) - the house idiom of a
              `title` + `sr-only` pair that `ScanFidelityNotice.tsx` already
              uses for the rule-set stamp. */}
          <span aria-hidden="true">{countsCompactLine(row)}</span>
          <span className="sr-only">{countsLine(row)}</span>
        </td>
        <td
          className="fit col-confidence"
          title={actableReason(row) ?? confidenceLabel(row.confidence)}
        >
          <span className="review-conf">
            <span className="review-conf-bar" data-level={1} aria-hidden="true" />
            <span className="review-conf-bar" data-level={2} aria-hidden="true" />
            <span className="review-conf-bar" data-level={3} aria-hidden="true" />
            <span className="review-conf-word">{confidenceWord(row.confidence)}</span>
          </span>
        </td>
        <td className="fit">
          {/* For an archive-first row the badge IS the affordance: clicking it
              extracts the archive in place. Deliberately not a <button>, not
              `role="button"` and not `tabIndex` - nothing focusable may live
              inside a data row. Space is bulk selection, so Enter on the row is
              the keyboard equivalent. Every other row, and this cell while a
              one-step run holds the queue's writes, keeps an inert badge. */}
          <Badge
            tone={stateTone(state)}
            className={archiveBadge ? blockedReasonClass(archiveDoorLive) : undefined}
            title={
              state === "already-project"
                ? (chip.title ?? undefined)
                : archiveBadge
                  ? archiveDoorLive
                    ? archiveExtractTitle(row)
                    : undefined
                  : undefined
            }
            onClick={
              archiveBadge
                ? event => {
                    // Shut while the run owns the queue's writes. Returning
                    // before `stopPropagation` lets the row's own click move the
                    // detail target, which is a read and never a write.
                    if (!archiveDoorLive) return;
                    event.stopPropagation();
                    onExtract(row);
                  }
                : undefined
            }
          >
            {stateLabel(row)}
          </Badge>
        </td>
      </tr>
    );
  };

  // The wrapper is the grid item. Returning a fragment here hands
  // `.review-layout` a third child, which auto-places the detail `<aside>` into
  // row 2 column 1 - under a 1541px table instead of at the top right. It must
  // never become a scroll container (no `overflow`): `useVirtualRows` measures
  // the page's scroll element against `[data-virtual-list]` and
  // `scrollElement.contains(gridWrap)`.
  return (
    <div className="review-list">
      <VirtualTable
        virtual={virtual}
        rows={painted}
        rowKey={row => row.key}
        columns={columns}
        cellCount={5}
        colWidths={COL_WIDTHS}
        tableProps={tableProps}
        role="grid"
        ariaLabel="Bundles to confirm"
        renderRow={renderRow}
      />
      <div className="review-toolbar">
        <span className="review-summary num">{rowsLine(paintedCount, rows.length)}</span>
      </div>
    </div>
  );
}
