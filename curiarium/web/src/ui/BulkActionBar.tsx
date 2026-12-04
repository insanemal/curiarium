import { Fragment, useRef, useState, type KeyboardEvent, type ReactElement } from "react";

import type { BatchFailure } from "../lib/api";
import Banner from "./primitives/Banner";
import Button from "./primitives/Button";
import Checkbox from "./primitives/Checkbox";

export type BulkActionBarProps = {
  /** Contribute capability: tags, metadata and project membership.
   * `Download`, `Select all`, `Clear` and the failure reports stay. */
  canContribute: boolean;
  /** Delete capability: move and destroy. */
  canDelete: boolean;
  count: number;
  /** How many rows "Select all" would select, for the bar's own sentence. */
  selectableCount: number;
  busy: { label: string; count: number } | null;
  failures: BatchFailure[] | null;
  failureLabels: { id: string; label: string; message: string }[];
  /** Request-level (not per-asset) error, e.g. the network died mid-bulk. */
  requestError?: string | null;
  /** Opens the Move dialog; the target picker lives there, not in the bar. */
  onMove: () => void;
  /** Opens the tags-and-details dialog. */
  onEditMeta: () => void;
  /** Opens the project picker for the whole selection. */
  onAddToProject: () => void;
  /**
   * Project mode only: contributor-level membership removal. Unlinking drops a
   * join row, never the file, so this must never be wired to a delete route.
   */
  onRemoveFromProject?: () => void;
  onDownload: () => void;
  onDelete: () => void;
  onClear: () => void;
  onSelectAll: () => void;
  onDismissFailures: () => void;
};

/** One control the bar can offer. Built into a list so the roving stop can index it. */
type BarAction = {
  key: string;
  label: string;
  onClick: () => void;
  variant?: "secondary" | "ghost" | "danger-ghost";
  /** A run separator before this action. */
  divider?: boolean;
};

/** The verbs after the selection controls; the mockup's one `│` sits before the
 *  first of these, never before `Delete…`. */
const VERB_KEYS = new Set(["move", "edit", "project", "download", "unproject", "delete"]);

/**
 * The selection bar: what replaces the toolbar while a selection exists.
 *
 * It is the design's grammar - the tri-state `Select all` box · "3 selected" ·
 * "Select all 249" · "Clear" │ "Move…" · "Edit tags & details…" · "Add to
 * project…" · "Download" ⟨spacer⟩ "Delete…" - and the two things that made the
 * bar it replaces a form rather than a bar are gone: the target-folder picker
 * and the tag text field now live in the Move and Edit dialogs they belong to,
 * so the bar is one row of verbs and nothing that can disagree with a dialog
 * about what it is about to do. The spacer is what pushes `Delete…` to the far
 * end; without it the destructive verb sat against `Download` (3b shipped
 * that, and the `grow` rule had no consumer).
 *
 * `role="toolbar"` with ONE tab stop: a toolbar is a composite widget, so
 * Left/Right/Home/End move between its controls - the tri-state box included -
 * and Tab enters and leaves it once. Without the roving stop, eleven controls
 * put eleven tab stops between a keyboard user and the grid they came from.
 */
export default function BulkActionBar({
  canContribute,
  canDelete,
  count,
  selectableCount,
  busy,
  failures,
  failureLabels,
  requestError,
  onMove,
  onEditMeta,
  onAddToProject,
  onRemoveFromProject,
  onDownload,
  onDelete,
  onClear,
  onSelectAll,
  onDismissFailures,
}: BulkActionBarProps): ReactElement | null {
  const [active, setActive] = useState(0);
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  // A bulk action is RUNNING: every control here is busy, not refused for a
  // precondition, so it keeps its label and shows the spinner instead of a
  // reason.
  const disabled = busy !== null;

  if (count <= 0) return null;

  const allSelected = selectableCount > 0 && count >= selectableCount;
  const someSelected = !allSelected;

  // The roving stop covers EVERY control in the bar, not only the verbs: a
  // selection that put "Select all" and "Clear" outside the ring would leave
  // two extra tab stops behind the one the toolbar promises. The tri-state box
  // is the first stop, so every button's index is one past its `actions` index.
  const actions: BarAction[] = [
    { key: "select-all", label: `Select all ${selectableCount}`, onClick: onSelectAll, variant: "ghost" },
    { key: "clear", label: "Clear", onClick: onClear, variant: "ghost" },
  ];
  if (canDelete) actions.push({ key: "move", label: "Move…", onClick: onMove });
  if (canContribute) {
    actions.push({ key: "edit", label: "Edit tags & details…", onClick: onEditMeta });
    actions.push({ key: "project", label: "Add to project…", onClick: onAddToProject });
  }
  actions.push({ key: "download", label: "Download", onClick: onDownload });
  if (onRemoveFromProject) {
    // Neutral on purpose: removing a project membership is not a delete.
    actions.push({ key: "unproject", label: "Remove from project", onClick: onRemoveFromProject });
  }
  if (canDelete) {
    actions.push({ key: "delete", label: "Delete…", onClick: onDelete, variant: "danger-ghost" });
  }

  // Mockup 02's one run separator: after `Clear`, before the first verb.
  let verbStarted = false;
  const stops = actions.map(action => {
    if (VERB_KEYS.has(action.key) && !verbStarted) {
      verbStarted = true;
      return { ...action, divider: true };
    }
    return action;
  });

  // The roving index is clamped only for the first render, before any action
  // list change could leave it past the end.
  const totalStops = stops.length + 1;
  const activeIndex = Math.max(0, Math.min(active, totalStops - 1));

  const focusStop = (index: number): void => {
    const controls = toolbarRef.current?.querySelectorAll<HTMLElement>("[data-bar-action]");
    controls?.[index]?.focus();
  };

  const move = (index: number): void => {
    const next = (index + totalStops) % totalStops;
    setActive(next);
    focusStop(next);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!totalStops) return;
    switch (event.key) {
      case "ArrowRight":
        event.preventDefault();
        move(activeIndex + 1);
        break;
      case "ArrowLeft":
        event.preventDefault();
        move(activeIndex - 1);
        break;
      case "Home":
        event.preventDefault();
        move(0);
        break;
      case "End":
        event.preventDefault();
        move(totalStops - 1);
        break;
      default:
    }
  };

  return (
    <div data-testid="bulk-action-bar" className="selbar-host">
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-orientation="horizontal"
        aria-label={`${count} file${count === 1 ? "" : "s"} selected`}
        className="selbar"
        onKeyDown={handleKeyDown}
      >
        <Checkbox
          ariaLabel="Select all"
          checked={allSelected}
          indeterminate={someSelected}
          onChange={() => (allSelected ? onClear() : onSelectAll())}
          tabIndex={activeIndex === 0 ? 0 : -1}
          data-bar-action=""
        />
        <span className="what">{count} selected</span>
        {busy && (
          <span role="status" className="text-accent">
            {busy.label} {busy.count} items…
          </span>
        )}
        {stops.map((action, index) => (
          <Fragment key={action.key}>
            {action.divider && <span className="divider" aria-hidden="true" />}
            {/* Mockup 02: the destructive verb sits at the far end. */}
            {action.key === "delete" && <span className="grow" aria-hidden="true" />}
            <Button
              size="sm"
              variant={action.variant ?? "secondary"}
              loading={disabled}
              tabIndex={index + 1 === activeIndex ? 0 : -1}
              data-bar-action=""
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          </Fragment>
        ))}
      </div>

      {requestError && (
        <Banner
          tone="danger"
          actions={
            <button
              type="button"
              onClick={onDismissFailures}
              className="shrink-0 underline-offset-2 hover:underline"
            >
              Dismiss
            </button>
          }
        >
          {/* The live region is the message, not the row: an alert that also
              announced the Dismiss control's label would announce a button as
              if it were part of the failure. `getByRole("alert")` still finds
              exactly one. */}
          <span role="alert">{requestError}</span>
        </Banner>
      )}

      {failures && failures.length > 0 && (
        <Banner
          tone="danger"
          className="flex-col items-stretch"
          actions={
            <button
              type="button"
              onClick={onDismissFailures}
              className="shrink-0 underline-offset-2 hover:underline"
            >
              Dismiss
            </button>
          }
        >
          <div className="flex flex-col gap-2">
            <span>The successful items were applied; nothing was retried.</span>
            <ul data-testid="bulk-failures" className="flex flex-col gap-1">
              {failures.map(failure => {
                const line = failureLabels.find(entry => entry.id === failure.id);
                return (
                  <li key={failure.id} data-failed-id={failure.id}>
                    {line?.label ?? failure.id} — {line?.message ?? failure.error}
                  </li>
                );
              })}
            </ul>
          </div>
        </Banner>
      )}
    </div>
  );
}
