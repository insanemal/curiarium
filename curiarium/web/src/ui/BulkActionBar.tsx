import React, { useState } from "react";

import type { BatchFailure, Folder } from "../lib/api";
import FolderPicker from "./FolderPicker";
import Button from "./primitives/Button";
import { disabledWithReason } from "./primitives/disabled";

export type BulkActionBarProps = {
  /** Contribute capability: tags, metadata and project membership.
   * `Download zip`, `Select all`, `Clear` and the failure reports stay. */
  canContribute: boolean;
  /** Delete capability: move and destroy. */
  canDelete: boolean;
  count: number;
  /** Every folder, so the target picker can browse and search the tree. */
  folders: readonly Folder[];
  /** Project mode hides the move control: projects have no folders. */
  showFolderControls?: boolean;
  busy: { label: string; count: number } | null;
  failures: BatchFailure[] | null;
  failureLabels: { id: string; label: string; message: string }[];
  /** Request-level (not per-asset) error, e.g. the network died mid-bulk. */
  requestError?: string | null;
  onMove: (folderId: string | null) => void;
  onAddTags: (tags: string[]) => void;
  onRemoveTags: (tags: string[]) => void;
  /** Opens the in-app batch creator/notes editor. */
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

/** Normalises a comma-separated tag draft the same way `TagInput` does. */
function parseTagList(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const tag = part.trim().replace(/\s+/g, " ");
    if (!tag) continue;
    if (out.some(existing => existing.toLowerCase() === tag.toLowerCase())) continue;
    out.push(tag);
  }
  return out;
}

/**
 * Sticky bar for actions that apply to exactly the current selection.
 *
 * Presentational only: every action delegates to a caller-provided callback,
 * and the parent owns busy/error state. Delete delegates straight to
 * `onDelete`, which opens the caller's confirmation dialog: the stepped confirm
 * (and the typed name on the single-asset path) lives there, never in the bar.
 */
export default function BulkActionBar({
  canContribute,
  canDelete,
  count,
  folders,
  showFolderControls = true,
  busy,
  failures,
  failureLabels,
  requestError,
  onMove,
  onAddTags,
  onRemoveTags,
  onEditMeta,
  onAddToProject,
  onRemoveFromProject,
  onDownload,
  onDelete,
  onClear,
  onSelectAll,
  onDismissFailures,
}: BulkActionBarProps) {
  const [moveTarget, setMoveTarget] = useState("");
  const [tagDraft, setTagDraft] = useState("");

  // A bulk action is RUNNING: every control here is busy, not refused for a
  // precondition, so it keeps its label and shows the spinner instead of a
  // reason.
  const disabled = busy !== null;

  if (count <= 0) return null;

  const tags = parseTagList(tagDraft);

  const submitTags = (apply: (tags: string[]) => void) => {
    if (!tags.length) return;
    apply(tags);
    setTagDraft("");
  };

  return (
    <div
      data-testid="bulk-action-bar"
      className="sticky top-0 z-30 flex flex-col gap-3 rounded-lg border border-panel-strong bg-panel p-3 shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-medium">{count} selected</span>
        <span className="text-muted">
          These actions apply to exactly the {count} selected item{count === 1 ? "" : "s"}.
        </span>
        {busy && (
          <span role="status" className="text-accent">
            {busy.label} {busy.count} items…
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {canDelete && showFolderControls && (
          <>
            <FolderPicker
              id="bulk-move-target"
              label="Target folder"
              folders={folders}
              value={moveTarget || null}
              onChange={id => setMoveTarget(id ?? "")}
              rootLabel="Unassigned (top level)"
              disabled={disabled}
            />
            <Button size="sm" loading={disabled} onClick={() => onMove(moveTarget || null)}>
              Move
            </Button>
          </>
        )}

        {canContribute && (
          <>
            <input
              aria-label="Tags"
              value={tagDraft}
              onChange={e => setTagDraft(e.target.value)}
              placeholder="tag-a, tag-b"
              disabled={disabled}
              className="px-2 py-1 rounded-md border border-panel-strong bg-panel-soft disabled:opacity-60"
            />
            {/* The two tag doors answer to both a busy bar and an empty draft:
                busy keeps the spinner, an empty draft has to say what is
                missing. */}
            {disabled ? (
              <Button size="sm" loading onClick={() => submitTags(onAddTags)}>
                Add tags
              </Button>
            ) : (
              <Button
                size="sm"
                {...disabledWithReason(tags.length === 0 ? "Type one or more tags first" : null)}
                onClick={() => submitTags(onAddTags)}
              >
                Add tags
              </Button>
            )}
            {disabled ? (
              <Button size="sm" loading onClick={() => submitTags(onRemoveTags)}>
                Remove tags
              </Button>
            ) : (
              <Button
                size="sm"
                {...disabledWithReason(tags.length === 0 ? "Type one or more tags first" : null)}
                onClick={() => submitTags(onRemoveTags)}
              >
                Remove tags
              </Button>
            )}

            <Button size="sm" loading={disabled} onClick={onEditMeta}>
              Edit metadata…
            </Button>

            <Button size="sm" loading={disabled} onClick={onAddToProject}>
              Add to project…
            </Button>
          </>
        )}

        <Button size="sm" loading={disabled} onClick={onDownload}>
          Download zip
        </Button>

        {onRemoveFromProject && (
          // Neutral on purpose: removing a project membership is not a delete.
          <Button size="sm" loading={disabled} onClick={onRemoveFromProject}>
            Remove from project
          </Button>
        )}

        {canDelete && (
          // `className="text-red-700"` is a bridge, not a look:
          // `BulkActionBar.test.tsx:229` pins `className` containing
          // `text-red-700` (and pins that "Remove from project" does not), that
          // test file is outside this ticket's touch-set, and phase 3b - which
          // owns this bar and re-points that test - retires the literal red with
          // the status-colour ratchet.
          <Button
            size="sm"
            variant="danger-ghost"
            className="text-red-700"
            loading={disabled}
            onClick={onDelete}
          >
            Delete
          </Button>
        )}

        <Button size="sm" loading={disabled} onClick={onSelectAll}>
          Select all
        </Button>
        <Button size="sm" loading={disabled} onClick={onClear}>
          Clear
        </Button>
      </div>

      {requestError && (
        <div className="flex items-start justify-between gap-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">
          <span role="alert">{requestError}</span>
          <button
            type="button"
            onClick={onDismissFailures}
            className="shrink-0 underline-offset-2 hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {failures && failures.length > 0 && (
        <div className="flex flex-col gap-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">
          <div className="flex items-start justify-between gap-2">
            <span>The successful items were applied; nothing was retried.</span>
            <button
              type="button"
              onClick={onDismissFailures}
              className="shrink-0 underline-offset-2 hover:underline"
            >
              Dismiss
            </button>
          </div>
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
      )}
    </div>
  );
}
