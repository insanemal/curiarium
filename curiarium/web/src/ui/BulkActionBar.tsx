import { Fragment, useRef, useState, type KeyboardEvent, type ReactElement } from "react";

import type { BatchFailure } from "../lib/api";
import Banner from "./primitives/Banner";
import Button from "./primitives/Button";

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

/**
 * The selection bar: what replaces the toolbar while a selection exists.
 *
 * It is the design's grammar - "3 selected · Select all 249 · Clear | Move… ·
 * Edit tags & details… · Add to project… · Download | Delete…" - and the two
 * things that made the bar it replaces a form rather than a bar are gone: the
 * target-folder picker and the tag text field now live in the Move and Edit
 * dialogs they belong to, so the bar is one row of verbs and nothing that can
 * disagree with a dialog about what it is about to do.
 *
 * `role="toolbar"` with ONE tab stop: a toolbar is a composite widget, so
 * Left/Right/Home/End move between its actions and Tab enters and leaves it
 * once. Without the roving stop, eleven buttons put eleven tab stops between a
 * keyboard user and the grid they came from.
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

  // The roving stop covers EVERY control in the bar, not only the verbs: a
  // selection that put "Select all" and "Clear" outside the ring would leave
  // two extra tab stops behind the one the toolbar promises.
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
    actions.push({ key: "delete", label: "Delete…", onClick: onDelete, variant: "danger-ghost", divider: true });
  }

  // The roving index is clamped only for the first render, before any action
  // list change could leave it past the end.
  const activeIndex = Math.max(0, Math.min(active, actions.length - 1));

  const focusAction = (index: number): void => {
    const buttons = toolbarRef.current?.querySelectorAll<HTMLButtonElement>("[data-bar-action]");
    buttons?.[index]?.focus();
  };

  const move = (index: number): void => {
    const next = (index + actions.length) % actions.length;
    setActive(next);
    focusAction(next);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!actions.length) return;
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
        move(actions.length - 1);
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
        <span className="what">{count} selected</span>
        {busy && (
          <span role="status" className="text-accent">
            {busy.label} {busy.count} items…
          </span>
        )}
        {actions.map((action, index) => (
          <Fragment key={action.key}>
            {action.divider && <span className="divider" aria-hidden="true" />}
            <Button
              size="sm"
              variant={action.variant ?? "secondary"}
              loading={disabled}
              tabIndex={index === activeIndex ? 0 : -1}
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
