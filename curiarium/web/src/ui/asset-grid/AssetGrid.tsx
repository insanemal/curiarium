import React, { useEffect, useMemo, useState } from "react";

import {
  type Asset,
  type BatchFailure,
  type BatchMetaChange,
  type LibraryScanStatus,
  type Project,
  UnauthorizedError,
  deleteAsset,
  removeProjectAssets,
} from "../../lib/api";
import { AssetNotFoundError } from "../../lib/api/assets";
import { classifyMemberRole } from "../../lib/assetKinds";
import { dropIds, failureLines } from "../../lib/bulkUi";
import { chunkRows, colsForWidth } from "../../lib/virtualGrid";
import type { ProjectGroupTree } from "../../lib/projectGroups";
import { previewQueue } from "../../lib/previewQueue";
import {
  EngravingSettings,
  PreviewSettings,
  ResolvedTheme,
  SlicerSettings,
  engraverLabelFor,
  slicerLabelFor,
} from "../../lib/settings";
import { notifyError } from "../../lib/toast";
import { useStableCallback } from "../../lib/useStableCallback";
import type { AssetDeleteFailure } from "../AssetDeleteDialog";
import BulkActionBar from "../BulkActionBar";
import FolderBreadcrumbs from "../FolderNav";
import type { ExtractTarget } from "../archive/ArchiveExtractDialog";
import { filesScope, libraryScopeKey, uploadDestination } from "../filesScope";
import { useUpload } from "../useUpload";
import { useVirtualRows } from "../useVirtualRows";
import AssetGridBody from "./AssetGridBody";
import AssetGridDialogs from "./AssetGridDialogs";
import type { AssetRowProps } from "./AssetRow";
import AssetCard from "./AssetCard";
import LibraryPageHead from "./LibraryPageHead";
import LibraryToolbar from "./LibraryToolbar";
import SubfolderRow from "./SubfolderRow";
import type { MissingScanOutcome } from "./assetGridMeta";
import { useAssetActions } from "./useAssetActions";
import { useAssetDrop, type DropPolicy } from "./useAssetDrop";
import { useAssetList } from "./useAssetList";
import { useAssetSorting } from "./useAssetSorting";
import { useBulkActions } from "./useBulkActions";
import { useViewMode } from "./useViewMode";

type Props = {
  /** Contribute capability: upload, import, tag, organise. Required, no default. */
  canContribute: boolean;
  /** Delete capability: destroy, rename and move. Required, no default. */
  canDelete: boolean;
  folderId?: string | null;
  /** Files mode: show only the library root's assets (the Unfiled row). */
  unfiled?: boolean;
  /**
   * Pinned missing-files mode: only assets a scan flagged as missing. The scope
   * lives in `useAssetList`'s closure and is absent from `RefreshOpts`, so no
   * toolbar control can drop it - the controls may only narrow further.
   */
  missingOnly?: boolean;
  /**
   * What the last storage scan said ("unknown" | "clean" | "failed"). Only
   * `clean` may claim that every file on disk is accounted for; the body's
   * empty-state copy is chosen from it.
   */
  missingScan?: MissingScanOutcome;
  missingEmptyAction?: React.ReactNode;
  /** When set, the grid shows this project's assets and hides all folder chrome. */
  projectId?: string | null;
  /** Display-only context for project mode (the caller renders the heading). */
  projectName?: string | null;
  groupTree?: ProjectGroupTree | null;
  projectAssetCount?: number;
  /**
   * Project mode only: the tree's selection, as the member ids it holds.
   *
   * `memberIds === null` means "every file in the project" - which is not the
   * same as an empty set, and must not be: an empty set would be a table with no
   * rows. The page builds this Set from the SAME `attributeMembers` attribution
   * the tree's row counts come from, so the count beside a node and the rows the
   * table shows cannot disagree.
   */
  projectScope?: ProjectScope | null;
  /** Project mode only: the Group cell's label per member (see `groupLabelsOf`). */
  projectGroupOf?: (item: Asset) => string;
  foldersVersion?: number;
  assetsVersion?: number;
  /**
   * App-owned counts generation. Accepted for parity with `assetsVersion`, but
   * deliberately triggers no refetch here: a counts bump only means a move was
   * reconciled locally, and refetching the listing for it would be a new fetch.
   */
  countsVersion?: number;
  /**
   * The library-wide totals from `GET /assets/counts`, the SAME payload the rail
   * reads. The page's `h1` count, the rail's "All files" row and the toolbar's
   * "1–N of TOTAL" denominator all come from here, so the three cannot disagree.
   * `null` while unknown, which renders an en dash rather than a zero.
   */
  counts?: { total: number; unfiled: number; missing: number } | null;
  onUnauthorized?: () => void;
  slicerSettings?: SlicerSettings;
  engravingSettings?: EngravingSettings;
  previewSettings?: PreviewSettings;
  theme: ResolvedTheme;
  /** Scroll container the grid lives in (the app's `<main>`). */
  scrollElementRef?: React.RefObject<HTMLElement | null>;
  /** Navigate to a folder (or the root) from the breadcrumbs. */
  onNavigateFolder?: (id: string | null) => void;
  onProjectsChanged?: () => void;
  onProjectCreated?: (project: Project) => void;
  onAssetsFiled?: () => void;
  onFoldersChanged?: () => void;
  onScanStatus?: (status: LibraryScanStatus) => void;
  /** The shell's single scan read, passed only on the Library route. */
  libraryScan?: import("../review/useLibraryScan").LibraryScanState;
  onScanChanged?: () => void;
};

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

/** The tree's selection as the listing sees it. */
export type ProjectScope = {
  /** The selected node's path, or `""` for the whole project. */
  key: string;
  /** What the selection is called, for the listing's own labels. */
  label: string;
  /** The member ids the node holds, or null for "no filter". */
  memberIds: ReadonlySet<string> | null;
};

export default function AssetGrid({
  canContribute,
  canDelete,
  folderId,
  unfiled = false,
  missingOnly = false,
  missingScan,
  missingEmptyAction,
  projectId,
  projectName,
  groupTree,
  projectAssetCount,
  projectScope = null,
  projectGroupOf,
  foldersVersion = 0,
  assetsVersion = 0,
  countsVersion: _countsVersion,
  counts = null,
  onUnauthorized,
  slicerSettings,
  engravingSettings,
  previewSettings,
  theme,
  scrollElementRef,
  // Accepted for parity with App, but no longer consumed: every subfolder is a
  // real `<a href>` now (`SubfolderRow`), so the router owns the navigation and
  // no click handler has to. The underscore keeps lint honest about that, the
  // same way `countsVersion` above does.
  onNavigateFolder: _onNavigateFolder,
  onProjectsChanged,
  onProjectCreated,
  onAssetsFiled,
  onScanStatus,
  onFoldersChanged,
  libraryScan,
  onScanChanged,
}: Props) {
  const isProject = projectId != null;
  const filesMode = !isProject && !missingOnly;
  // Project membership is not asset ownership: removing a member drops a join
  // row, never the file. `DELETE /project/{id}/assets` is a CONTRIBUTE route
  // while `DELETE /asset/{id}` is WRITE, so in project mode no child may hold
  // the destroy capability at any role.
  const canDeleteAssets = canDelete && !isProject;

  // A project is a LISTING - the table is its body, and the card grid is the
  // legacy view the toggle still offers. The Library is the opposite: pictures
  // first. Both share the one session preference, so a view the operator picks
  // survives the route change; only the FIRST view differs.
  const [viewMode, setViewMode] = useViewMode(isProject ? "list" : "grid");
  const [showTagFilter, setShowTagFilter] = useState(false);
  const [showCreatorFilter, setShowCreatorFilter] = useState(false);

  const [extractTarget, setExtractTarget] = useState<ExtractTarget | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<Asset[] | null>(null);
  const [unlinkBusy, setUnlinkBusy] = useState<{ label: string; count: number } | null>(null);
  const [unlinkFailures, setUnlinkFailures] = useState<BatchFailure[] | null>(null);
  const [unlinkRequestError, setUnlinkRequestError] = useState<string | null>(null);
  const [metaDialogOpen, setMetaDialogOpen] = useState(false);
  const [metaRequestError, setMetaRequestError] = useState<string | null>(null);
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);

  const slicerEnabled = Boolean(slicerSettings?.enabled);
  const slicerLabel = slicerLabelFor(slicerSettings?.selected);
  const engravingEnabled = Boolean(engravingSettings?.enabled);
  const engraverLabel = engraverLabelFor(engravingSettings?.selected);

  // "Add to project…" is offered in BOTH files and project mode: adding a
  // project-A member to project-B is a legitimate thing to do.
  const [projectPickerIds, setProjectPickerIds] = useState<string[] | null>(null);
  const openProjectPicker = useStableCallback((ids: string[]) => setProjectPickerIds(ids));

  const {
    items,
    setItems,
    folders,
    allTags,
    setAllTags,
    creators,
    activeCreator,
    setActiveCreator,
    sortKey,
    setSortKey,
    sortDir,
    setSortDir,
    activeTags,
    loading,
    loadingMore,
    error,
    offset,
    setOffset,
    hasMore,
    notInProject,
    unfiled: isUnfiled,
    queryRef,
    refresh,
    loadMore,
    toggleTag,
    toggleNotInProject,
    resetFilters,
    handleApiError,
  } = useAssetList({
    folderId,
    unfiled,
    missingOnly,
    projectId,
    foldersVersion,
    assetsVersion,
    onUnauthorized,
  });

  // Opening another folder is a new browsing session, so the per-session
  // preview budget (Mf-04od) is refunded; reset() resolves queued jobs with null.
  useEffect(() => {
    previewQueue.reset();
  }, [folderId]);

  // The identity of the listing on screen. The selection dies with it, while a
  // refetch of the same listing keeps it.
  const scopeKey = isProject
    ? `project:${projectId}`
    : missingOnly
      ? "missing"
      : libraryScopeKey({ folderId: folderId ?? null, unfiled: isUnfiled });

  const {
    selectedIds,
    toggleSelected,
    clearSelection,
    selectAllLoaded,
    selectIds,
    bulkBusy,
    bulkFailures,
    bulkRequestError,
    bulkFailureLabels,
    dismissBulkFailures,
    bulkDelete,
    bulkMoveToFolder,
    bulkSetTags,
    bulkSetMeta,
    bulkAddToProject,
    downloadSelected,
    downloadByTag,
  } = useBulkActions({
    folderId,
    scopeKey,
    activeTags,
    activeCreator,
    items,
    setItems,
    offset,
    setOffset,
    setAllTags,
    handleApiError,
    onUnauthorized,
    onAddToProject: openProjectPicker,
    onAssetsFiled,
  });

  const {
    downloadingId,
    rescanning,
    replaceAsset,
    clearPreparedPrint,
    preparedClearingId,
    downloadSingle,
    openInSlicer,
    openInEngraving,
    removeAsset,
    addToProject,
    forgetMissingAsset,
    rescanMissing,
    refreshAfterExtract,
    pendingConfirm,
    confirmBusy,
    setPendingConfirm,
    requestConfirm,
    runPendingConfirm,
  } = useAssetActions({
    items,
    setItems,
    refresh,
    handleApiError,
    onUnauthorized,
    slicerSettings,
    engravingSettings,
    selectedIds,
    bulkSetTags,
    offset,
    setOffset,
    setAllTags,
    folderId,
    activeTags,
    activeCreator,
    onRequestDelete: setDeleteTargets,
    onAddToProject: openProjectPicker,
    onAssetsFiled,
    onScanStatus,
    onFoldersChanged,
  });

  // Membership removal is NOT deletion: this path calls `removeProjectAssets`
  // only. `deleteAsset` / `batchDeleteAssets` are destroy routes (WRITE) and
  // must never be called from the unlink path, whatever the role.
  const canRemoveFromProject = isProject && canContribute;
  const unlinkFailureLabels = useMemo(
    () => failureLines(unlinkFailures ?? [], items),
    [unlinkFailures, items],
  );

  const unlinkAssets = useStableCallback(async (targets: Asset[]) => {
    // Only reachable through `removeFromProject`, which is wired for project
    // mode alone; the guard keeps that a fact rather than a cast.
    if (projectId == null) return;
    const ids = targets.map(target => target.id);
    const before = items;
    const startOffset = offset;
    // Same discipline as `bulkDelete`: snapshot the window, drop optimistically,
    // and rewind the paging cursor by the rows that actually left it.
    const dropped = before.filter(item => ids.includes(item.id)).length;
    setUnlinkFailures(null);
    setUnlinkRequestError(null);
    setUnlinkBusy({ label: "Removing", count: ids.length });
    setItems(dropIds(before, ids));
    setOffset(Math.max(0, startOffset - dropped));
    try {
      const result = await removeProjectAssets(projectId, ids);
      const failedIds = new Set(result.failed.map(failure => failure.id));
      const remaining = before.filter(
        item => !ids.includes(item.id) || failedIds.has(item.id),
      );
      setItems(remaining);
      setOffset(Math.max(0, startOffset - (before.length - remaining.length)));
      // Failed rows stay selected so the bar's per-asset lines have something to
      // retry. This must run after `setItems(remaining)` and never from
      // `finally`: selection is pruned against `items` by an effect, so adding
      // an id while the optimistic drop still hides that row would let the
      // prune delete it again.
      selectIds(
        remaining.filter(item => failedIds.has(item.id)).map(item => item.id),
      );
      if (result.failed.length) {
        if (targets.length > 1) {
          setUnlinkFailures(result.failed);
        } else {
          // A card-menu unlink has no bar line to land in, so report it as a
          // toast while the row stays put.
          notifyError(result.failed[0].error || "Failed to remove the file from this project.");
        }
      }
      if (result.removed.length > 0) {
        // The files stay in the library; only memberships moved, so App has to
        // refetch the project counts/list rather than the asset listing.
        onProjectsChanged?.();
      }
    } catch (err) {
      setItems(before);
      setOffset(startOffset);
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      const fallback =
        targets.length === 1
          ? "Failed to remove the file from this project."
          : "Failed to remove the selection from this project.";
      const message = errorMessage(err, fallback);
      if (targets.length === 1) notifyError(message);
      else setUnlinkRequestError(message);
    } finally {
      setUnlinkBusy(null);
    }
  });

  // The confirm-gated entry point both the card menu and the bar share.
  const requestUnlink = useStableCallback((targets: Asset[]) => {
    const one = targets.length === 1 ? targets[0] : null;
    requestConfirm({
      title: one
        ? `Remove "${one.name}" from this project?`
        : `Remove ${targets.length} files from this project?`,
      body: `The file${targets.length === 1 ? " stays" : "s stay"} in your library. Only ${
        targets.length === 1 ? "its membership of" : "their membership of"
      } "${projectName ?? "this project"}" is removed, and you can add ${
        targets.length === 1 ? "it" : "them"
      } back at any time.`,
      confirmLabel: "Remove from project",
      // Neutral, never danger: this is not a destructive action on the bytes.
      danger: false,
      run: () => unlinkAssets(targets),
    });
  });

  const removeFromProject = useStableCallback((asset: Asset) => requestUnlink([asset]));
  const removeSelectionFromProject = useStableCallback(() => {
    const targets = items.filter(item => selectedIds.has(item.id));
    if (targets.length) requestUnlink(targets);
  });

  const dismissUnlinkFailures = useStableCallback(() => {
    dismissBulkFailures();
    setUnlinkFailures(null);
    setUnlinkRequestError(null);
  });

  // One request per path: a single asset needs its file name confirmed (the
  // server 400s otherwise), a selection is one batch call whose per-asset
  // failures come back for the dialog and stay listed in the bar.
  const runDelete = useStableCallback(async (targets: Asset[]) => {
    if (targets.length > 1) {
      const failures = await bulkDelete(targets.map(target => target.id));
      // A partial bulk success still removed rows, so the badge must drop by the
      // number that actually went: refetch the counts even with failures back.
      onAssetsFiled?.();
      const failed: AssetDeleteFailure[] = failures.map(failure => ({
        id: failure.id,
        message: failure.error,
      }));
      return { failed };
    }
    const [asset] = targets;
    const before = items;
    const startOffset = offset;
    const dropped = before.some(item => item.id === asset.id) ? 1 : 0;
    setItems(dropIds(before, [asset.id]));
    setOffset(Math.max(0, startOffset - dropped));
    try {
      await deleteAsset(asset.id, asset.filename);
      onAssetsFiled?.();
      return { failed: [] };
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        // No rollback: the session is gone and the delete may still have applied.
        return {
          failed: [
            { id: asset.id, message: "You were signed out. The delete may still have been applied." },
          ],
        };
      }
      if (err instanceof AssetNotFoundError) {
        // Already gone server-side: the row is correctly absent, keep the rewind.
        onAssetsFiled?.();
        return { failed: [] };
      }
      // Rollback path: nothing was deleted, so the counts are still accurate.
      setItems(before);
      setOffset(startOffset);
      return { failed: [{ id: asset.id, message: errorMessage(err, "Delete failed.") }] };
    }
  });

  // The bar's Delete opens the same dialog for exactly the current selection.
  const openBulkDelete = useStableCallback(() => {
    const targets = items.filter(item => selectedIds.has(item.id));
    if (targets.length) setDeleteTargets(targets);
  });

  const closeDeleteDialog = useStableCallback(() => setDeleteTargets(null));

  const retryAssets = useStableCallback(() => {
    void refresh();
  });

  // The card kebab's one archive door: one `ArchiveExtractAction`, one
  // `{path, entries: null}` request. A `.zip` without a storage path has no
  // library copy to extract, so it opens nothing.
  const requestExtract = useStableCallback((asset: Asset) => {
    if (!asset.storage_path) return;
    setExtractTarget({ path: asset.storage_path, label: asset.filename });
  });

  const openMetaDialog = useStableCallback(() => {
    if (!selectedIds.size) return;
    setMetaRequestError(null);
    setMetaDialogOpen(true);
  });

  const closeMetaDialog = useStableCallback(() => {
    setMetaDialogOpen(false);
    setMetaRequestError(null);
  });

  const submitMeta = useStableCallback(async (change: BatchMetaChange) => {
    const error = await bulkSetMeta(change);
    if (error === null) {
      setMetaDialogOpen(false);
      setMetaRequestError(null);
      return;
    }
    setMetaRequestError(error);
  });

  // The tags half of the same dialog. `bulkSetTags(add, remove)` is ONE request
  // carrying both lists; the two buttons it replaces each sent one and could
  // race each other on a busy bar.
  const submitTags = useStableCallback(async (change: { add: string[]; remove: string[] }) => {
    await bulkSetTags(change.add, change.remove);
  });

  const openMoveDialog = useStableCallback(() => {
    if (!selectedIds.size) return;
    setMoveDialogOpen(true);
  });

  const closeMoveDialog = useStableCallback(() => setMoveDialogOpen(false));

  const confirmMove = useStableCallback((targetFolderId: string | null) => {
    setMoveDialogOpen(false);
    void bulkMoveToFolder(targetFolderId);
  });

  const {
    sortedItems,
    folderGroups,
    typeGroups,
    collapsedGroups,
    expandedGroups,
    toggleGroup,
    toggleGroupExpanded,
    subfolders,
  } = useAssetSorting({
    items,
    folders,
    folderId,
    sortKey,
    setSortKey,
    sortDir,
    setSortDir,
  });

  // Flat-grid virtualization: chunk the grid's items into rows and render only
  // those covering the viewport. `colsForWidth(window.innerWidth)` is the seed;
  // the hook refines it from the container's measured width when it can and
  // switches to one-row-per-item when the list view is on.
  //
  // In project mode the virtualized grid IS the Models section: every other kind
  // has its own section in `ProjectContents`, so feeding it the whole listing
  // would list an image or a PDF twice. Files mode is unchanged.
  //
  // The project's LIST view is the table, and the table lists EVERY member - that
  // is the whole reason the design asks for it ("which of these 249 files is the
  // 446 MB ZIP"). So the model-only narrowing applies to the grid view alone.
  const scopedItems = useMemo(() => {
    const ids = projectScope?.memberIds ?? null;
    if (ids === null) return sortedItems;
    return sortedItems.filter(item => ids.has(item.id));
  }, [sortedItems, projectScope]);
  const gridItems = useMemo(() => {
    if (!isProject) return scopedItems;
    if (viewMode === "list") return scopedItems;
    return scopedItems.filter(item => classifyMemberRole(item) === "model");
  }, [isProject, viewMode, scopedItems]);
  const virtual = useVirtualRows({
    scrollElementRef,
    items: gridItems,
    cols: colsForWidth(typeof window === "undefined" ? 0 : window.innerWidth),
    mode: viewMode === "list" ? "list" : "grid",
  });
  const virtualRows = useMemo(
    () => chunkRows(gridItems, virtual.cols),
    [gridItems, virtual.cols],
  );
  const renderedRows = virtualRows.slice(virtual.startRow, virtual.endRow + 1);

  // The one zip-aware uploader for the whole grid: its prompt modal is rendered
  // once below, and drag/drop uploads route through the same instance.
  const uploader = useUpload({
    folderId,
    onUnauthorized,
    onUploaded: () => {
      // An upload changes BOTH the listing and the library totals: without the
      // counts bump the toolbar's "1–27 of 24" denominator goes stale while the
      // numerator grows.
      onAssetsFiled?.();
      void refresh({ keepLoadedPages: true });
    },
  });

  // The scope owns the destination name: the old sorting-hook value said
  // "All Items" for the root and could not tell Unfiled from All files.
  const scope = filesScope({ folderId: folderId ?? null, unfiled: isUnfiled, folders });
  const destination = uploadDestination(scope);
  // The toolbar's placeholder names what the search runs over, and it is not
  // always "All files": a project listing searches the project's members and
  // the missing queue searches flagged files. 3b shipped "Search All files" on
  // both, which named a scope the query cannot reach.
  let toolbarScopeLabel = scope.label;
  if (isProject) toolbarScopeLabel = projectScope?.label ?? projectName ?? "this project";
  else if (missingOnly) toolbarScopeLabel = "Missing files";
  // Missing mode hides the folder chrome: a breadcrumb would navigate away and
  // unmount the queue, and a missing file is not a place to drop a new one, so
  // the drop hook stays inert there and in project mode.
  let dropPolicy: DropPolicy = { kind: "inert" };
  if (!isProject && !missingOnly) {
    if (scope.dropPolicy === "upload") {
      dropPolicy = { kind: "upload", name: scope.label };
    } else {
      dropPolicy = {
        kind: "refuse",
        message: "All files is a result scope. Drop on Unfiled or a folder to upload.",
      };
    }
  }

  const {
    showDropOverlay,
    dropMessage,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
  } = useAssetDrop({ policy: dropPolicy, canContribute, uploader });

  // The one set of per-item props, shared by the card and the row so the two
  // views cannot offer different doors for the same asset. All callbacks are
  // stable, so `AssetCard`/`AssetRow`'s memo still skips untouched items.
  const itemProps = (item: Asset) => ({
    item,
    canContribute,
    // Never the raw capability in project mode: unlink is not destroy.
    canDelete: canDeleteAssets,
    onDownloadSingle: downloadSingle,
    onDownloadByTag: downloadByTag,
    downloading: downloadingId === item.id,
    onDelete: removeAsset,
    onAddToProject: addToProject,
    onRemoveFromProject: canRemoveFromProject ? removeFromProject : undefined,
    selected: selectedIds.has(item.id),
    onToggleSelected: toggleSelected,
    slicerEnabled,
    slicerLabel,
    onOpenInSlicer: openInSlicer,
    engravingEnabled,
    engraverLabel,
    onOpenInEngraving: openInEngraving,
    theme,
    previewMode: previewSettings?.mode || "automatic",
    onAssetChanged: replaceAsset,
    onForgetMissing: forgetMissingAsset,
    onRescanMissing: rescanMissing,
    onExtractArchive: requestExtract,
    rescanning,
    onClearPreparedPrint: clearPreparedPrint,
    preparedClearing: preparedClearingId === item.id,
  });

  const renderCard = (item: Asset) => <AssetCard key={item.id} {...itemProps(item)} />;
  const renderRow = (item: Asset): Omit<AssetRowProps, "rowIndex" | "rowRef"> =>
    itemProps(item);

  const selectionBar =
    selectedIds.size > 0 ? (
      <BulkActionBar
        canContribute={canContribute}
        canDelete={canDeleteAssets}
        count={selectedIds.size}
        selectableCount={items.length}
        busy={bulkBusy ?? unlinkBusy}
        failures={bulkFailures ?? unlinkFailures}
        failureLabels={[...bulkFailureLabels, ...unlinkFailureLabels]}
        requestError={bulkRequestError ?? unlinkRequestError}
        onMove={openMoveDialog}
        onEditMeta={openMetaDialog}
        onAddToProject={bulkAddToProject}
        onRemoveFromProject={canRemoveFromProject ? removeSelectionFromProject : undefined}
        onDownload={downloadSelected}
        onDelete={openBulkDelete}
        onClear={clearSelection}
        onSelectAll={selectAllLoaded}
        onDismissFailures={dismissUnlinkFailures}
      />
    ) : null;

  // Only an UNSCOPED, UNFILTERED listing has a truthful denominator: `counts.total`
  // is the library's size, not the size of a folder, the missing queue or a
  // search result. Everywhere else the denominator is unknown and says so with an
  // en dash rather than a number that would be a different question's answer.
  const narrowed =
    Boolean(queryRef.current) || activeTags.length > 0 || activeCreator !== null || notInProject;
  const summaryTotal = scope.kind === "all" && !narrowed ? counts?.total ?? null : null;
  const headTotal =
    scope.kind === "all" ? counts?.total ?? null : scope.kind === "unfiled" ? counts?.unfiled ?? null : null;

  // How many rows the active narrowing hides, but ONLY from a denominator this
  // scope can prove: the library/filed totals, and only once the whole matching
  // set is on screen (`!hasMore`). A folder has no library-wide total, and a
  // page that may hold more rows cannot subtract its way to an exact figure -
  // both pass `null` and the body says the number is unknowable instead of
  // printing a plausible lie. `0` is never a filtered-empty's answer.
  const hiddenDenominator =
    scope.kind === "all" ? counts?.total ?? null : scope.kind === "unfiled" ? counts?.unfiled ?? null : null;
  const hiddenCount =
    narrowed && hiddenDenominator !== null && !hasMore
      ? Math.max(hiddenDenominator - items.length, 0)
      : null;

  /** Removes every narrowing the grid applies, including the search text that
   *  `resetFilters` alone leaves in `queryRef` (that was the "Reset" bug: the
   *  chips cleared while the query stayed applied).
   *
   *  Each state reset is gated on the filter actually being on, because both
   *  `resetFilters` and `toggleNotInProject` issue their own read: a click on a
   *  query-only filtered-empty - the common case - therefore costs exactly one
   *  request, the explicit fully-cleared one last. `useAssetList` exposes no raw
   *  setter, so the alternative would be three reads on every click. */
  const clearSearchAndFilters = React.useCallback(() => {
    queryRef.current = "";
    if (activeTags.length > 0 || activeCreator !== null) resetFilters();
    if (notInProject) toggleNotInProject(false);
    void refresh({ search: "", tags: [], creator: null, notInProject: false });
  }, [activeCreator, activeTags, notInProject, queryRef, refresh, resetFilters, toggleNotInProject]);

  return (
    <div
      className="relative"
      data-project-id={projectId ?? undefined}
      data-project-name={projectName ?? undefined}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {showDropOverlay && (
        <div className="absolute inset-0 z-40 flex items-center justify-center rounded-lg border-2 border-dashed border-accent bg-panel-overlay pointer-events-none">
          <div className="px-4 py-3 rounded-md border border-panel-strong bg-panel-strong shadow-sm text-sm">
            {dropMessage}
          </div>
        </div>
      )}
      <div className="flex flex-col gap-4">
        {filesMode && (
          <FolderBreadcrumbs folders={folders} folderId={folderId ?? null} unfiled={isUnfiled} />
        )}
        {filesMode && (
          <LibraryPageHead
            scope={scope}
            total={headTotal}
            missing={counts?.missing ?? null}
            subfolderCount={subfolders.length}
            canContribute={canContribute}
            libraryScan={libraryScan}
            onScanChanged={onScanChanged}
            onUnauthorized={onUnauthorized}
            destination={destination}
            uploader={uploader}
            onUploaded={() => {
              onAssetsFiled?.();
              void refresh({ keepLoadedPages: true });
            }}
          />
        )}
        {filesMode && canContribute && uploader.modal}
        <LibraryToolbar
          scopeLabel={toolbarScopeLabel}
          showNotInProject={!isProject}
          loading={loading}
          sortKey={sortKey}
          setSortKey={setSortKey}
          allowFolderSort={!isProject}
          sortDir={sortDir}
          setSortDir={setSortDir}
          allTags={allTags}
          activeTags={activeTags}
          toggleTag={toggleTag}
          creators={creators}
          activeCreator={activeCreator}
          setActiveCreator={setActiveCreator}
          notInProject={notInProject}
          onToggleNotInProject={toggleNotInProject}
          onReset={resetFilters}
          onQueryChange={query => {
            queryRef.current = query;
          }}
          onSearch={query => {
            void refresh({ search: query });
          }}
          // Read at each mount of the uncontrolled field, which is what restores
          // the text when the selection bar gives the sticky slot back.
          initialQuery={queryRef.current}
          rangeStart={items.length ? 1 : 0}
          rangeEnd={items.length}
          total={summaryTotal}
          viewMode={viewMode}
          onViewMode={setViewMode}
          selectionBar={selectionBar}
          showTagFilter={showTagFilter}
          showCreatorFilter={showCreatorFilter}
          onShowTagFilter={setShowTagFilter}
          onShowCreatorFilter={setShowCreatorFilter}
        />
        <AssetGridBody
          virtual={virtual}
          renderedRows={renderedRows}
          renderCard={renderCard}
          renderRow={renderRow}
          viewMode={viewMode}
          hasSelection={selectedIds.size > 0}
          subfolderRow={
            filesMode ? <SubfolderRow folders={folders} folderId={folderId ?? null} /> : null
          }
          sortKey={sortKey}
          sortDir={sortDir}
          onSort={key => setSortKey(key)}
          folderGroups={folderGroups}
          typeGroups={typeGroups}
          scopeKind={scope.kind}
          missingOnly={missingOnly}
          missingScan={missingScan}
          missingEmptyAction={missingEmptyAction}
          collapsedGroups={collapsedGroups}
          expandedGroups={expandedGroups}
          toggleGroup={toggleGroup}
          toggleGroupExpanded={toggleGroupExpanded}
          isProject={isProject}
          groupTree={groupTree}
          projectAssetCount={projectAssetCount}
          listVariant={isProject ? "project" : "library"}
          groupOf={isProject ? projectGroupOf : undefined}
          subfolders={subfolders}
          loading={loading}
          error={error}
          onRetry={retryAssets}
          items={items}
          queryRef={queryRef}
          activeTags={activeTags}
          activeCreator={activeCreator}
          notInProject={notInProject}
          hasMore={hasMore}
          loadingMore={loadingMore}
          loadMore={loadMore}
          hiddenCount={hiddenCount}
          onClearFilters={clearSearchAndFilters}
        />
      </div>
      <AssetGridDialogs
        canContribute={canContribute}
        onUnauthorized={onUnauthorized}
        extractTarget={extractTarget}
        onExtractClosed={() => setExtractTarget(null)}
        onExtracted={results => {
          void refreshAfterExtract(results);
        }}
        pendingConfirm={pendingConfirm}
        confirmBusy={confirmBusy}
        onConfirmCancel={() => setPendingConfirm(null)}
        onConfirmRun={() => {
          void runPendingConfirm();
        }}
        deleteTargets={deleteTargets}
        onDelete={runDelete}
        onDeleteClosed={closeDeleteDialog}
        metaOpen={metaDialogOpen}
        metaCount={selectedIds.size}
        metaBusy={Boolean(bulkBusy)}
        metaRequestError={metaRequestError}
        onMetaCancel={closeMetaDialog}
        onMetaSubmit={change => {
          void submitMeta(change);
        }}
        onMetaSubmitTags={change => {
          void submitTags(change);
        }}
        moveOpen={moveDialogOpen}
        moveCount={selectedIds.size}
        moveBusy={Boolean(bulkBusy)}
        folders={folders}
        onMoveCancel={closeMoveDialog}
        onMoveConfirm={confirmMove}
        projectPickerIds={projectPickerIds}
        onProjectPickerClose={() => setProjectPickerIds(null)}
        onProjectsChanged={onProjectsChanged}
        onProjectCreated={onProjectCreated}
      />
    </div>
  );
}
