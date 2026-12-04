// The bundle queue's listbox.
//
// One queue, one tab stop: the ACTIVE option is the only tabbable element, and
// nothing inside a `role="option"` is focusable at all. The selection glyph and
// the blocked-reason cell are `span`s with an `onClick` and no `tabIndex`/`role`
// on purpose - a control inside an option would be a second tab stop per row,
// and the speed of the queue comes from never leaving the rows. Their keyboard
// equivalents are Space (the glyph) and Enter (the archive door), handled here.

import React from "react";
import { Check } from "lucide-react";

import type { BundleDetectItem } from "../../lib/api/bundles";
import type { ResolvedTheme } from "../../lib/settings";
import Badge, { type BadgeTone } from "../primitives/Badge";
import {
  actableReason,
  archiveExtractTitle,
  confidenceLabel,
  isArchiveOnly,
  rowStateChip,
  statusLine,
} from "./bundleRows";
import { CoverThumb } from "./BundleQueueChrome";

/** The old card's tones, kept so a row's confidence reads the same way here:
 *  high is the vendor telling us, medium is an id we inferred from the folder
 *  name (worth a look), low is a shape guess. Low used to be an ad-hoc
 *  `text-zinc-500`; it is now the one neutral token (`--mv-text-muted`), which
 *  is a desaturated cast rather than pure grey in the dark themes - that is the
 *  point. */
function confidenceTone(confidence: string): BadgeTone {
  if (confidence === "high") return "success";
  if (confidence === "medium") return "warning";
  return "neutral";
}

/** The blocked-reason cell has two faces. It is a zip-only row's only door, so
 *  its live face carries the door's own underline and pointer; its shut face is
 *  the same sentence styled as any plain row's, because a cell that still looks
 *  like a door while refusing is the defect the run's write gate exists
 *  against. */
function blockedReasonClass(live: boolean): string {
  if (!live) return "review-row-status";
  return "review-row-status underline decoration-dotted underline-offset-2 hover:text-accent cursor-pointer";
}

function rowClassName(selected: boolean, active: boolean): string {
  const classes = ["review-row"];
  if (selected) classes.push("is-selected");
  if (active) classes.push("is-current");
  return classes.join(" ");
}

type Props = {
  /** The rows the queue is showing, in queue order. */
  rows: BundleDetectItem[];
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
  rowRefs: React.MutableRefObject<Map<string, HTMLDivElement>>;
  /** Where the active row sat, so a vanish lands on its successor. */
  lastIndexRef: React.MutableRefObject<number>;
  onActivate: (key: string) => void;
  onToggleSelection: (key: string) => void;
  /** Enter on a zip-only row: the blocked-reason cell's keyboard equivalent. */
  onExtract: (row: BundleDetectItem) => void;
  /** Whether focus is inside the list, which the host's ladder reads. */
  onFocusChange: (inside: boolean) => void;
};

export default function BundleQueueList({
  rows,
  selectedKeys,
  activeKey,
  canContribute,
  actionsLocked,
  theme,
  rowRefs,
  lastIndexRef,
  onActivate,
  onToggleSelection,
  onExtract,
  onFocusChange,
}: Props): React.ReactElement {
  const moveActive = (index: number): void => {
    const row = rows[index];
    if (!row) return;
    lastIndexRef.current = index;
    onActivate(row.key);
    rowRefs.current.get(row.key)?.focus();
  };

  // Arrow keys, Home/End, Space and Enter: the mouse's gestures, without one. A
  // click on the row body moves the detail target; the glyph toggles bulk
  // selection. Space is the glyph's keyboard equivalent on the active row, and
  // Enter is the blocked-reason cell's.
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (rows.length === 0) return;
    const last = rows.length - 1;
    const current = Math.max(0, rows.findIndex(row => row.key === activeKey));
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        moveActive(Math.min(current + 1, last));
        break;
      case "ArrowUp":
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
        // The blocked-reason cell is the mouse's door (it cannot be focusable
        // inside an option); Enter is its keyboard equivalent, gated on the
        // same `canContribute && isArchiveOnly` predicate plus the run's write
        // lock, so the two cannot disagree about who may extract when.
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

  const handleBlur = (event: React.FocusEvent<HTMLDivElement>): void => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    onFocusChange(false);
  };

  const renderRow = (row: BundleDetectItem): React.ReactElement => {
    const isSelected = selectedKeys.includes(row.key);
    const isActive = row.key === activeKey;
    const chip = rowStateChip(row);
    // The cell only renders for a contributor; whether its door is live also
    // needs the archive-only shape and a queue whose writes are not held by the
    // one-step run.
    const archiveDoorLive = !actionsLocked && isArchiveOnly(row);
    return (
      <div
        key={row.key}
        role="option"
        aria-selected={isSelected}
        // The row the detail panel describes, not only the row styled as current.
        aria-current={isActive ? "true" : undefined}
        // Only the archive-only option advertises Enter, and `aria-keyshortcuts`
        // is the one way to say so without adding a tab stop. While the run
        // holds the queue's writes the door is shut, so the shortcut is not
        // advertised either.
        aria-keyshortcuts={canContribute && archiveDoorLive ? "Enter" : undefined}
        data-bundle-row={row.key}
        tabIndex={isActive ? 0 : -1}
        className={rowClassName(isSelected, isActive)}
        ref={element => {
          if (element) rowRefs.current.set(row.key, element);
          else rowRefs.current.delete(row.key);
        }}
        onClick={() => onActivate(row.key)}
      >
        <CoverThumb cover={row.cover} theme={theme} />
        <span className="review-row-name">
          {/* A plain span, not a checkbox: nothing focusable may live inside an
              option, or the listbox would have a second tab stop per row. The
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
          <span className="truncate">{row.title}</span>
        </span>
        <span className="review-row-path" title={row.rel_path}>{row.rel_path}</span>
        <Badge
          tone={confidenceTone(row.confidence)}
          className="review-row-confidence"
          title={actableReason(row) ?? confidenceLabel(row.confidence)}
        >
          {row.confidence}
        </Badge>
        {/* For a zip-only row the blocked reason IS the affordance: clicking
            it extracts the archive in place. Deliberately not a <button>, not
            `role="button"` and not `tabIndex` - nothing focusable may live
            inside an option, or the listbox would have a second tab stop per
            row (see the glyph above). Space is already bulk selection, so
            Enter on the option is the keyboard equivalent. Every other row,
            and this cell while a one-step run holds the queue's writes, keeps
            a plain, inert status cell. */}
        {canContribute && isArchiveOnly(row) ? (
          <span
            className={blockedReasonClass(archiveDoorLive)}
            title={archiveDoorLive ? archiveExtractTitle(row) : undefined}
            onClick={event => {
              // Shut while the run owns the queue's writes. Returning before
              // `stopPropagation` lets the row's own click move the detail
              // target, which is a read and never a write.
              if (!archiveDoorLive) return;
              event.stopPropagation();
              onExtract(row);
            }}
          >
            {statusLine(row)}
          </span>
        ) : (
          <span className="review-row-status">{statusLine(row)}</span>
        )}
        <span className="review-row-state" title={chip.title ?? undefined}>
          {chip.label}
        </span>
      </div>
    );
  };

  return (
    <div
      className="review-list"
      role="listbox"
      // A viewer can select rows to read them but has no bulk write to feed, so
      // the list must not advertise a multi-select it cannot do.
      aria-multiselectable={canContribute ? true : undefined}
      aria-label="Bundles to confirm"
      onKeyDown={handleKeyDown}
      onFocus={() => onFocusChange(true)}
      onBlur={handleBlur}
    >
      {rows.map(renderRow)}
    </div>
  );
}
