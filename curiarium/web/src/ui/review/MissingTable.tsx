import { useState, type ReactNode, type RefObject, type TableHTMLAttributes } from "react";
import { FileX2 } from "lucide-react";

import { UnauthorizedError, deleteAsset, type Asset } from "../../lib/api";
// The barrel does not re-export this 404 marker; the grid reads it from the
// domain module too.
import { AssetNotFoundError } from "../../lib/api/assets";
import type { LibraryScanStatus } from "../../lib/api/settings";
import { formatBytes } from "../../lib/format";
import { assetHref } from "../../lib/route";
import AssetDeleteDialog, { type AssetDeleteFailure } from "../AssetDeleteDialog";
import Link from "../Link";
import { useAssetActions } from "../asset-grid/useAssetActions";
import { useAssetList } from "../asset-grid/useAssetList";
import VirtualTable from "../asset-grid/VirtualTable";
import type { MissingScanOutcome } from "../asset-grid/assetGridMeta";
import Banner from "../primitives/Banner";
import Button from "../primitives/Button";
import Empty from "../primitives/Empty";
import { disabledWithReason } from "../primitives/disabled";
import { useVirtualRows } from "../useVirtualRows";
import { MISSING_COLUMNS, folderNameOf, kindLabel, missingSortKey, rescanLabel } from "./missingRows";

type Props = {
  /** `contributor` and above: gates per-row Re-scan and the empty-state scan action. */
  canContribute: boolean;
  /** WRITE: gates per-row Forget. */
  canDelete: boolean;
  assetsVersion: number;
  foldersVersion?: number;
  /** What the last scan said, so the empty state can never overclaim. */
  missingScan: MissingScanOutcome;
  /** The empty-state scan action, already settled by the caller. */
  emptyAction?: ReactNode;
  onAssetsFiled: () => void;
  onFoldersChanged: () => void;
  onScanStatus?: (status: LibraryScanStatus) => void;
  onUnauthorized?: () => void;
  scrollElementRef?: RefObject<HTMLElement | null>;
};

/** Stable empty values for the action hook's selection and bulk surface: the
 *  missing queue has neither, and a fresh `new Set()` each render would rebuild
 *  every one of its callbacks. */
const EMPTY_SELECTION: Set<string> = new Set();
const EMPTY_TAGS: string[] = [];

async function noBulkSetTags(_add: string[], _remove: string[]): Promise<void> {}

function noAddToProject(_ids: string[]): void {}

/** The empty-state sentence, one per scan outcome. Only `clean` may claim the
 *  disk is accounted for. */
function emptyCopy(outcome: MissingScanOutcome): string {
  switch (outcome) {
    case "clean":
      return "Every file an asset points at is on disk.";
    case "partial":
      return "The last scan checked one folder, so files outside it were not checked. Run a whole-library scan before trusting an empty queue.";
    case "failed":
      return "The last scan did not finish, so some missing files may not be listed yet. Run a scan again before trusting an empty queue.";
    case "unknown":
      return "Nothing is flagged as missing yet. A scan is what finds files that disappeared, and no completed scan is known for this session.";
  }
}

/**
 * The Missing queue's table: one row per flagged asset, virtualised in list
 * mode by the same shell the Library uses.
 *
 * It owns the listing and the two per-row repairs (Re-scan and Forget) through
 * the shared `useAssetList` / `useAssetActions`, so the queue has no second
 * implementation of either. `useAssetActions`' Re-scan is used verbatim; the
 * Forget path reuses `AssetDeleteDialog` and the single-target delete
 * discipline `AssetGrid` applies (optimistic drop, cursor rewind, rollback on a
 * plain failure, no rollback on a 401).
 */
export default function MissingTable({
  canContribute,
  canDelete,
  assetsVersion,
  foldersVersion = 0,
  missingScan,
  emptyAction,
  onAssetsFiled,
  onFoldersChanged,
  onScanStatus,
  onUnauthorized,
  scrollElementRef,
}: Props) {
  const list = useAssetList({
    missingOnly: true,
    foldersVersion,
    assetsVersion,
    onUnauthorized,
  });
  const [forgetTargets, setForgetTargets] = useState<Asset[] | null>(null);

  const { forgetMissingAsset, rescanMissing, rescanning } = useAssetActions({
    items: list.items,
    setItems: list.setItems,
    refresh: list.refresh,
    handleApiError: list.handleApiError,
    onUnauthorized,
    selectedIds: EMPTY_SELECTION,
    bulkSetTags: noBulkSetTags,
    offset: list.offset,
    setOffset: list.setOffset,
    setAllTags: list.setAllTags,
    folderId: null,
    activeTags: EMPTY_TAGS,
    activeCreator: null,
    onRequestDelete: setForgetTargets,
    onAddToProject: noAddToProject,
    onAssetsFiled,
    onScanStatus,
    onFoldersChanged,
  });

  const virtual = useVirtualRows({
    scrollElementRef,
    items: list.items,
    cols: 1,
    mode: "list",
  });
  const painted = list.items.slice(virtual.startRow, virtual.endRow + 1);

  /** Runs the dialog's one confirmed delete; the action bodies stay in
   *  `useAssetActions`, this is only the request and its optimistic bookkeeping. */
  async function runForget(targets: Asset[]): Promise<{ failed: AssetDeleteFailure[] }> {
    const asset = targets[0];
    if (!asset) return { failed: [] };
    const before = list.items;
    const startOffset = list.offset;
    const dropped = before.some(item => item.id === asset.id) ? 1 : 0;
    list.setItems(before.filter(item => item.id !== asset.id));
    list.setOffset(Math.max(0, startOffset - dropped));
    try {
      await deleteAsset(asset.id, asset.filename);
      onAssetsFiled();
      return { failed: [] };
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        // No rollback: the session is gone and the delete may still have applied.
        return {
          failed: [
            {
              id: asset.id,
              message: "You were signed out. The delete may still have been applied.",
            },
          ],
        };
      }
      if (err instanceof AssetNotFoundError) {
        // Already gone server-side: the row is correctly absent, keep the rewind.
        onAssetsFiled();
        return { failed: [] };
      }
      // Rollback path: nothing was deleted, so the counts are still accurate.
      list.setItems(before);
      list.setOffset(startOffset);
      return {
        failed: [
          {
            id: asset.id,
            message:
              err instanceof Error && err.message.trim() ? err.message : "Delete failed.",
          },
        ],
      };
    }
  }

  const errorBanner = list.error ? (
    <Banner
      tone="danger"
      data-grid-error="true"
      actions={
        <Button variant="secondary" onClick={() => void list.refresh()}>
          Try again
        </Button>
      }
    >
      <p className="font-medium">Could not load the files</p>
      <p className="opacity-70">{list.error}</p>
      {list.items.length > 0 ? <p>The rows below are the last ones we could read.</p> : null}
    </Banner>
  ) : null;

  if (list.loading && !list.items.length) {
    return <p className="text-sm opacity-70" data-missing-loading>Loading missing files…</p>;
  }

  // A failed read is not an empty result: the empty state may only speak for a
  // listing that actually landed. With rows already on screen the same banner
  // sits ABOVE them, so a failed refresh keeps the last good queue visible
  // instead of reducing it to a toast.
  if (list.error && !list.items.length) {
    return errorBanner;
  }

  if (!list.items.length) {
    return (
      <div data-missing-empty={missingScan}>
        <Empty icon={FileX2} title="No missing files flagged">
          {emptyCopy(missingScan)}
          {emptyAction}
        </Empty>
      </div>
    );
  }

  // The DOM keeps its own marker so the table is distinguishable from the
  // Library's, which carries `data-asset-table` instead.
  const tableProps = { "data-missing-table": true } as TableHTMLAttributes<HTMLTableElement>;

  return (
    <>
      {errorBanner}
      <VirtualTable
        virtual={virtual}
        rows={painted}
        rowKey={item => item.id}
        columns={MISSING_COLUMNS}
        cellCount={MISSING_COLUMNS.length}
        sort={{
          key: list.sortKey,
          dir: list.sortDir,
          onSort: key => {
            const next = missingSortKey(key);
            if (next) list.setSortKey(next);
          },
        }}
        tableProps={tableProps}
        renderRow={(item, rowIndex, rowRef) => (
          <tr ref={rowRef} data-row-index={rowIndex} data-asset-id={item.id}>
            <td>
              <div className="namecell">
                <Link to={assetHref(item.id)} className="n" title={item.filename}>
                  {item.name}
                </Link>
              </div>
            </td>
            <td className="fit">{kindLabel(item)}</td>
            <td className="num fit">{formatBytes(item.size)}</td>
            <td>
              <span className="font-mono text-subtle" title={item.storage_path ?? undefined}>
                {item.storage_path || "\u2013"}
              </span>
            </td>
            <td className="fit">{folderNameOf(item, list.folders)}</td>
            <td className="fit">
              <div className="flex items-center justify-end gap-1">
                {canContribute && (
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={rescanLabel(item, list.folders)}
                    {...disabledWithReason(
                      rescanning ? "A re-scan is already running" : null,
                    )}
                    onClick={() => void rescanMissing(item)}
                  >
                    Re-scan
                  </Button>
                )}
                {canDelete && (
                  <Button
                    size="sm"
                    variant="danger-ghost"
                    onClick={() => forgetMissingAsset(item)}
                  >
                    Forget…
                  </Button>
                )}
              </div>
            </td>
          </tr>
        )}
      />
      {forgetTargets && (
        <AssetDeleteDialog
          assets={forgetTargets}
          onDelete={runForget}
          onCancel={() => setForgetTargets(null)}
          onClosed={() => setForgetTargets(null)}
        />
      )}
    </>
  );
}
