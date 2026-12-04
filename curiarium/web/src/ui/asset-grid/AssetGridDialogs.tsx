import type { ReactElement } from "react";

import type { Asset, BatchMetaChange, Folder, Project } from "../../lib/api";
import ArchiveExtractDialog from "../archive/ArchiveExtractDialog";
import AssetDeleteDialog, { type AssetDeleteFailure } from "../AssetDeleteDialog";
import BulkMetaDialog from "../BulkMetaDialog";
import ConfirmDialog from "../ConfirmDialog";
import MoveDialog from "../library/MoveDialog";
import ProjectPickerDialog from "../ProjectPickerDialog";
import type { ArchiveExtractResult } from "../../lib/api/imports";
import type { ConfirmRequest } from "../ConfirmDialog";
import type { ExtractTarget } from "../archive/ArchiveExtractDialog";

type Props = {
  canContribute: boolean;
  onUnauthorized?: () => void;

  // ---- the archive extract door -----------------------------------------
  extractTarget: ExtractTarget | null;
  onExtractClosed: () => void;
  onExtracted: (results: ArchiveExtractResult[]) => void;

  // ---- the stepped confirmation (rename, unlink, move-to-root, ...) ------
  pendingConfirm: ConfirmRequest | null;
  confirmBusy: boolean;
  onConfirmCancel: () => void;
  onConfirmRun: () => void;

  // ---- the delete dialog ------------------------------------------------
  deleteTargets: Asset[] | null;
  onDelete: (assets: Asset[]) => Promise<{ failed: AssetDeleteFailure[] }>;
  onDeleteClosed: () => void;

  // ---- the batch tags-and-details editor --------------------------------
  metaOpen: boolean;
  metaCount: number;
  metaBusy: boolean;
  metaRequestError: string | null;
  onMetaCancel: () => void;
  onMetaSubmit: (change: BatchMetaChange) => void;
  onMetaSubmitTags: (change: { add: string[]; remove: string[] }) => void;

  // ---- the batch move dialog --------------------------------------------
  moveOpen: boolean;
  moveCount: number;
  moveBusy: boolean;
  folders: readonly Folder[];
  onMoveCancel: () => void;
  onMoveConfirm: (folderId: string | null) => void;

  // ---- the project picker ----------------------------------------------
  projectPickerIds: string[] | null;
  onProjectPickerClose: () => void;
  onProjectsChanged?: () => void;
  onProjectCreated?: (project: Project) => void;
};

/**
 * Every modal the Library can open, in one place.
 *
 * The grid's own file had grown five dialogs inline, each with its own mount
 * condition, between the drop overlay and the closing tag - which is why the
 * return statement was the longest thing in it and why a sixth dialog could be
 * added without anyone reading it. They are all "the grid's request is being
 * answered", so they live together and the grid keeps only the state.
 *
 * Nothing here owns state: each dialog is mounted on a condition the grid
 * computes and reports back through the grid's callbacks, so there is exactly
 * one owner of "is the delete dialog open".
 */
export default function AssetGridDialogs({
  canContribute,
  onUnauthorized,
  extractTarget,
  onExtractClosed,
  onExtracted,
  pendingConfirm,
  confirmBusy,
  onConfirmCancel,
  onConfirmRun,
  deleteTargets,
  onDelete,
  onDeleteClosed,
  metaOpen,
  metaCount,
  metaBusy,
  metaRequestError,
  onMetaCancel,
  onMetaSubmit,
  onMetaSubmitTags,
  moveOpen,
  moveCount,
  moveBusy,
  folders,
  onMoveCancel,
  onMoveConfirm,
  projectPickerIds,
  onProjectPickerClose,
  onProjectsChanged,
  onProjectCreated,
}: Props): ReactElement {
  return (
    <>
      {extractTarget && (
        <ArchiveExtractDialog
          targets={[extractTarget]}
          canContribute={canContribute}
          onExtracted={onExtracted}
          onClose={onExtractClosed}
        />
      )}
      {pendingConfirm && (
        <ConfirmDialog
          title={pendingConfirm.title}
          body={pendingConfirm.body}
          confirmLabel={pendingConfirm.confirmLabel}
          danger={pendingConfirm.danger}
          busy={confirmBusy}
          onCancel={onConfirmCancel}
          onConfirm={onConfirmRun}
        />
      )}
      {deleteTargets && (
        <AssetDeleteDialog
          assets={deleteTargets}
          onDelete={onDelete}
          onCancel={onDeleteClosed}
          onClosed={onDeleteClosed}
        />
      )}
      {metaOpen && (
        <BulkMetaDialog
          open={metaOpen}
          count={metaCount}
          busy={metaBusy}
          requestError={metaRequestError}
          onCancel={onMetaCancel}
          onSubmit={onMetaSubmit}
          onSubmitTags={onMetaSubmitTags}
        />
      )}
      {moveOpen && (
        <MoveDialog
          folders={folders}
          count={moveCount}
          busy={moveBusy}
          onCancel={onMoveCancel}
          onConfirm={onMoveConfirm}
        />
      )}
      {projectPickerIds && (
        <ProjectPickerDialog
          assetIds={projectPickerIds}
          onClose={onProjectPickerClose}
          onChanged={onProjectsChanged}
          onProjectCreated={onProjectCreated}
          onUnauthorized={onUnauthorized}
        />
      )}
    </>
  );
}
