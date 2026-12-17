import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type RefObject } from "react";

import {
  UnauthorizedError,
  addProjectAssets,
  deleteProject,
  downloadZip,
  fileUrl,
  updateProject,
  type Asset,
  type Project,
  type ProjectPatch,
} from "../../lib/api";
import { saveResponseToDisk } from "../../lib/download";
import { primeGrants } from "../../lib/fileGrants";
import { is3mfAsset, isImageAsset, isModelAsset } from "../../lib/assetKinds";
import { slicerLabelFor } from "../../lib/settings";
import type {
  EngravingSettings,
  PreviewSettings,
  ResolvedTheme,
  SlicerSettings,
} from "../../lib/settings";
import { notifyError, notifyInfo } from "../../lib/toast";
import { useFileGrants } from "../../lib/useFileGrants";
import { useAttachDrop } from "../project-attach/useAttachDrop";
import { enrichCandidate } from "../project-enrich/enrichCandidate";
import ProjectEnrichControl from "../project-enrich/ProjectEnrichControl";
import Markdown from "../Markdown";
import ConfirmDialog, { type ConfirmRequest } from "../ConfirmDialog";
import Dialog from "../primitives/Dialog";
import AddFilesDialog from "../library/AddFilesDialog";
import { projectDestination } from "../library/addDestination";
import { ROOT_SELECTION } from "../asset-grid/ProjectGroupTree";
import ProjectDriftBanner from "./ProjectDriftBanner";
import ProjectEditDialog from "./ProjectEditDialog";
import ProjectFilePane from "./ProjectFilePane";
import ProjectPageHeader from "./ProjectPageHeader";
import ProjectTreePane, { attributionOf } from "./ProjectTreePane";
import { pendingRowsOf } from "./projectPageCounts";
import { useProjectAdoptPlan } from "./useProjectAdoptPlan";
import { useProjectDrift } from "./useProjectDrift";
import { useProjectMembers } from "./useProjectMembers";
import { useProjectPlacement } from "./useProjectPlacement";
import { useProjectUploader } from "./useProjectUploader";

export type ProjectPageProps = {
  /**
   * Contribute and delete capabilities of the current role, required, not
   * defaulted: the compiler is what keeps the gating airtight.
   */
  canContribute: boolean;
  canDelete: boolean;
  project: Project;
  assetsVersion: number;
  /** App splices the returned row into its project list. */
  onProjectUpdated: (project: Project) => void;
  onProjectDeleted: (id: string) => void;
  /** App bumps `assetsVersion`; that refetches the members, the drift and the plan. */
  onAssetsChanged: () => void;
  /** The one way back off the page (`ProjectView` closes the selection). */
  onClose: () => void;
  /**
   * App's `handleFoldersChanged`. Declared for the host's contract, but this page
   * never moves files: the banner's one action submits the adopt operation
   * (membership only), so it creates no `Folder` rows and rewrites no
   * `storage_path`, and nothing here bumps the tree.
   */
  onFoldersChanged?: () => void;
  onUnauthorized?: () => void;
  slicerSettings?: SlicerSettings;
  engravingSettings?: EngravingSettings;
  previewSettings?: PreviewSettings;
  theme: ResolvedTheme;
  /** Scroll container the mounted member grid lives in (the app's `<main>`). */
  scrollElementRef?: RefObject<HTMLElement | null>;
};

/**
 * The project page.
 *
 * It is the controller and nothing else: four hooks own the reads and the one
 * plan, and each piece of the screen is its own component. That is the split the
 * ticket asked for - `ProjectLanding.tsx` was 1,322 lines doing all of it - and
 * the boundary is drawn so a reader can answer "where does this number come
 * from?" by reading one file:
 *
 * - `useProjectMembers` - the project's files (one page);
 * - `useProjectDrift`  - the folder's extra PARTS, which may only be spoken of as
 *                        "parts";
 * - `useProjectAdoptPlan` - the page's ONE plan object, in FILES, feeding the
 *                        banner sentence, the button label, the "What will happen"
 *                        dialog and the tree's pending nodes;
 * - `useProjectUploader` - the project's attach flow, shaped for the one Add
 *                        files dialog.
 *
 * ## Two layouts, one threshold
 *
 * `ProjectTreePane` renders only when the folder has two or more top-level groups
 * (`usesGroupTree`). A simple project is then the header, the banner and the
 * files - above the fold, which is the whole point of CRITIQUE F18 - and a
 * structured one is the 288px tree plus the table.
 *
 * ## Escape and unsaved changes
 *
 * Neither is arbitrated here any more. `ProjectView` owns "Escape closes the
 * project" and already ignores events from inside a `[role="dialog"]`; the edit
 * dialog owns its own Escape, its own discard confirmation and its own
 * `beforeunload` guard. Two owners was how the old page ended up with a
 * `preventDefault()` that a child could not tell from a close.
 */
export default function ProjectPage(props: ProjectPageProps): ReactElement {
  // An adopt plan is CONSUMED by its run: a mount's idempotency key is spent, and
  // the server refuses that key against a re-planned intent, so the only correct
  // way to offer the action again after an UNDO is a fresh mount of everything
  // that reads the plan. The epoch is that mount's key - and it remounts the
  // whole body, which is right, because the undo changed the project's membership
  // and every count on the page is now stale anyway.
  const [epoch, setEpoch] = useState(0);
  // The tree's selection lives ABOVE the key: an undo re-plans, and a re-planned
  // body must not also throw the reader back to "all files" for no reason.
  const [selection, setSelection] = useState<string>(ROOT_SELECTION);
  return (
    <ProjectPageBody
      key={epoch}
      {...props}
      selection={selection}
      onSelect={setSelection}
      onReplan={() => setEpoch(current => current + 1)}
    />
  );
}

type BodyProps = ProjectPageProps & {
  /** The tree's selected node path, or `ROOT_SELECTION` for the whole project. */
  selection: string;
  onSelect: (selection: string) => void;
  /** Re-mount this subtree so the adopt run plans again with a fresh key. */
  onReplan: () => void;
};

function ProjectPageBody({
  canContribute,
  canDelete,
  project,
  assetsVersion,
  onProjectUpdated,
  onProjectDeleted,
  onAssetsChanged,
  onClose,
  onUnauthorized,
  slicerSettings,
  engravingSettings,
  previewSettings,
  theme,
  scrollElementRef,
  selection,
  onSelect,
  onReplan,
}: BodyProps): ReactElement {
  const handleApiError = useCallback(
    (err: unknown, message: string) => {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      notifyError(message);
    },
    [onUnauthorized],
  );

  // --- Folders, plans and the listing ---------------------------------------

  // The `_bundle` marker is the app's own record of the folder this project was
  // made from, so a project without one has nothing to compare against: it issues
  // no drift request and plans no adopt.
  const hasMarker = Boolean(project.metadata_json?._bundle);

  const { members } = useProjectMembers({
    projectId: project.id,
    assetsVersion,
    onUnauthorized,
    onError: err => handleApiError(err, "Failed to load the project's files."),
  });

  const { drift, tree } = useProjectDrift({ projectId: project.id, hasMarker, assetsVersion });

  // The header's placement door reads ONE row for this project's folder, and
  // only for a contributor on a project that carries a `_bundle` marker: an
  // unarmed read issues no request at all.
  const placement = useProjectPlacement({
    projectId: project.id,
    enabled: canContribute && hasMarker,
    assetsVersion,
    onUnauthorized,
  });

  const adopt = useProjectAdoptPlan({
    projectId: project.id,
    canContribute,
    hasMarker,
    onChanged: onAssetsChanged,
    onUnauthorized,
  });

  const attribution = useMemo(() => attributionOf(tree, members), [tree, members]);
  const pendingRows = useMemo(
    () => pendingRowsOf(adopt.run.plan?.review.groups ?? []),
    [adopt.run.plan],
  );

  // The page's one silent keeper for the `<img src>` it paints (the header
  // cover). The card grid owns its own, and the edit dialog's cover strip owns
  // the strip's, so a page that kept all three warm would mint for images that
  // are not on screen.
  const imageMembers = useMemo(() => members.filter(isImageAsset), [members]);
  const galleryMembers = useMemo(
    () =>
      [...imageMembers].sort(
        (a, b) => Number(b.id === project.cover_asset_id) - Number(a.id === project.cover_asset_id),
      ),
    [imageMembers, project.cover_asset_id],
  );
  // Cover chain: the API's cover thumb, else the first image/3MF member's thumb.
  const coverRel = useMemo(() => {
    if (project.cover_thumb_url) return project.cover_thumb_url;
    const fallback = members.find(
      member => (isImageAsset(member) || is3mfAsset(member)) && member.thumb_url,
    );
    return fallback?.thumb_url ?? null;
  }, [project.cover_thumb_url, members]);
  useFileGrants([coverRel]);
  const coverUrl = coverRel === null ? null : fileUrl(coverRel);

  // --- Uploads --------------------------------------------------------------

  const { uploader, attacher } = useProjectUploader({
    projectId: project.id,
    projectName: project.name,
    onChanged: onAssetsChanged,
    onUnauthorized,
  });
  const attachDrop = useAttachDrop(attacher.attach, canContribute);

  // --- Dialogs --------------------------------------------------------------

  const [addFilesOpen, setAddFilesOpen] = useState(false);
  const [editFocus, setEditFocus] = useState<"name" | "description" | null>(null);
  const [enrichOpen, setEnrichOpen] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const confirmRunningRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [coverSavingId, setCoverSavingId] = useState<string | null>(null);

  // A different open project invalidates any in-flight dialog state.
  useEffect(() => {
    setAddFilesOpen(false);
    setEditFocus(null);
    setEnrichOpen(false);
    setConfirm(null);
  }, [project.id]);

  const handleConfirm = async () => {
    if (!confirm || confirmRunningRef.current) return;
    confirmRunningRef.current = true;
    setConfirmBusy(true);
    try {
      await confirm.run();
    } finally {
      confirmRunningRef.current = false;
      setConfirmBusy(false);
      setConfirm(null);
    }
  };
  const closeConfirm = () => setConfirm(null);

  // --- Commands -------------------------------------------------------------

  const [downloadingZip, setDownloadingZip] = useState(false);
  const downloadAll = async () => {
    if (project.asset_count === 0 || downloadingZip) return;
    setDownloadingZip(true);
    try {
      const res = await downloadZip({ project_id: project.id });
      await saveResponseToDisk(res, `${project.name}.zip`);
    } catch (err) {
      handleApiError(err, "Failed to download the project archive.");
    } finally {
      setDownloadingZip(false);
    }
  };

  const setAssetAsCover = async (asset: Asset) => {
    if (coverSavingId) return;
    setCoverSavingId(asset.id);
    try {
      const updated = await updateProject(project.id, { cover_asset_id: asset.id });
      onProjectUpdated(updated);
    } catch (err) {
      handleApiError(err, "Failed to update the cover image.");
    } finally {
      setCoverSavingId(null);
    }
  };

  const requestDeleteProject = () =>
    setConfirm({
      title: `Delete ${project.name}?`,
      body: "Deleting this project removes only the collection. The files themselves stay in your library.",
      confirmLabel: "Delete",
      danger: true,
      run: async () => {
        try {
          await deleteProject(project.id);
          notifyInfo(`Project "${project.name}" deleted.`);
          onProjectDeleted(project.id);
        } catch (err) {
          handleApiError(err, "Failed to delete the project.");
        }
      },
    });

  /** The edit dialog's Save: `true` means the write landed and it may close. */
  const saveEdit = async (patch: ProjectPatch): Promise<boolean> => {
    if (saving) return false;
    setSaving(true);
    try {
      const updated = await updateProject(project.id, patch);
      onProjectUpdated(updated);
      notifyInfo("Project updated.");
      return true;
    } catch (err) {
      handleApiError(err, "Failed to update the project.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const addFromLibrary = async (assetIds: string[]): Promise<void> => {
    const res = await addProjectAssets(project.id, assetIds);
    const parts = [`${res.added.length} added`];
    if (res.skipped.length > 0) parts.push(`${res.skipped.length} already in project`);
    if (res.failed.length > 0) parts.push(`${res.failed.length} failed`);
    notifyInfo(`Add files: ${parts.join(", ")}.`);
    onAssetsChanged();
  };

  const primaryAsset: Asset | null = members.length > 0 ? members[0] : null;
  const slicerLabel = slicerLabelFor(slicerSettings?.selected);
  const canOpenInSlicer =
    Boolean(slicerSettings?.enabled) &&
    primaryAsset !== null &&
    (Boolean(primaryAsset.prepared_print) || isModelAsset(primaryAsset));

  // Deep-link convention shared with AssetGrid's per-card action. The OS handler
  // fetches this URL without our headers, so it is primed with a signed,
  // file-scoped, 60-second grant rather than the session JWT; a failed mint
  // (`primeGrants` never rejects) just leaves the plain URL.
  const openInSlicer = async () => {
    if (primaryAsset === null || !slicerSettings?.enabled) return;
    const rel = primaryAsset.slicer_url || primaryAsset.url;
    await primeGrants([rel]);
    const params = new URLSearchParams({
      url: fileUrl(rel),
      slicer: slicerSettings.selected || "orca",
      filename: primaryAsset.slicer_filename || primaryAsset.filename || "model",
    });
    window.location.href = `curiarium-slicer://open?${params.toString()}`;
  };

  const showEnrich = enrichCandidate(project, canContribute) !== null;
  // TWO top-level groups are structure; one is the flat layout. `usesGroupTree`
  // is that threshold and it is not restated here as a second number.
  const structuredTree = tree !== null && tree.groups.length >= 2 ? tree : null;

  return (
    <div className="flex min-w-0 flex-col gap-4" data-theme={theme}>
      <ProjectPageHeader
        project={project}
        coverRel={coverUrl}
        canContribute={canContribute}
        canDelete={canDelete}
        downloadingZip={downloadingZip}
        onDownloadZip={() => void downloadAll()}
        onAddFiles={() => setAddFilesOpen(true)}
        onEdit={focus => setEditFocus(focus)}
        onDelete={requestDeleteProject}
        showEnrich={showEnrich}
        onEnrich={() => setEnrichOpen(true)}
        slicerLabel={canOpenInSlicer ? slicerLabel : null}
        onOpenInSlicer={() => void openInSlicer()}
        onBack={onClose}
        placementRow={placement.row}
        placementImportArea={placement.importArea}
        onPlaceChanged={onAssetsChanged}
      />

      <ProjectDriftBanner
        plan={adopt.run.plan}
        pending={adopt.pending}
        drift={drift}
        run={adopt.run}
        projectId={project.id}
        canContribute={canContribute}
        active={adopt.active}
        onActiveChange={adopt.setActive}
        onChanged={onAssetsChanged}
        onUnauthorized={onUnauthorized}
        onReplan={onReplan}
      />

      {project.description?.trim() && (
        <ProjectDescription
          description={project.description}
          canContribute={canContribute}
          onEdit={() => setEditFocus("description")}
        />
      )}

      <div className={structuredTree !== null ? "project-body" : undefined}>
        {structuredTree !== null && (
          <ProjectTreePane
            tree={structuredTree}
            attribution={attribution}
            pendingRows={pendingRows}
            projectAssetCount={project.asset_count}
            selected={selection}
            onSelect={onSelect}
          />
        )}
        <div
          className={structuredTree !== null ? "project-files-pane" : undefined}
          onDragEnter={attachDrop.handleDragEnter}
          onDragOver={attachDrop.handleDragOver}
          onDragLeave={attachDrop.handleDragLeave}
          onDrop={event => void attachDrop.handleDrop(event)}
        >
          {attachDrop.dragActive && (
            <p className="text-sm text-accent">
              Drop files or a folder to attach them to this project
            </p>
          )}
          <ProjectFilePane
            project={project}
            tree={tree}
            selection={selection}
            attribution={attribution}
            assetsVersion={assetsVersion}
            canContribute={canContribute}
            canDelete={canDelete}
            onAssetsChanged={onAssetsChanged}
            onUnauthorized={onUnauthorized}
            slicerSettings={slicerSettings}
            engravingSettings={engravingSettings}
            previewSettings={previewSettings}
            theme={theme}
            scrollElementRef={scrollElementRef}
          />
        </div>
      </div>

      {/* The attacher's zip prompt. One modal per page: the drop target above and
          the Add files dialog both route through the same attacher. */}
      {canContribute && attacher.modal}

      {addFilesOpen && canContribute && (
        <AddFilesDialog
          source="files"
          destination={projectDestination(project.id, project.name)}
          uploader={uploader}
          canContribute={canContribute}
          library={{
            projectId: project.id,
            projectName: project.name,
            memberIds: new Set(members.map(member => member.id)),
            onAdd: addFromLibrary,
          }}
          onClose={() => setAddFilesOpen(false)}
          onUploaded={onAssetsChanged}
          onUnauthorized={onUnauthorized}
        />
      )}

      {editFocus !== null && canContribute && (
        <ProjectEditDialog
          project={project}
          focusField={editFocus}
          imageMembers={imageMembers}
          galleryMembers={galleryMembers}
          coverSavingId={coverSavingId}
          onSetCover={asset => void setAssetAsCover(asset)}
          saving={saving}
          onSave={saveEdit}
          onClose={() => setEditFocus(null)}
        />
      )}

      {enrichOpen && (
        <Dialog
          labelledBy="project-enrich-title"
          size="m"
          onClose={() => setEnrichOpen(false)}
          head={<h2 id="project-enrich-title">Fill in from source</h2>}
          bodyClassName="text-sm"
          foot={
            <button type="button" className="btn btn-secondary" onClick={() => setEnrichOpen(false)}>
              Close
            </button>
          }
        >
          <ProjectEnrichControl
            project={project}
            canContribute={canContribute}
            onProjectUpdated={onProjectUpdated}
            onUnauthorized={onUnauthorized}
          />
        </Dialog>
      )}

      {confirm && (
        <ConfirmDialog
          title={confirm.title}
          body={confirm.body}
          confirmLabel={confirm.confirmLabel}
          danger={confirm.danger}
          busy={confirmBusy}
          onConfirm={() => void handleConfirm()}
          onCancel={closeConfirm}
        />
      )}
    </div>
  );
}

/**
 * The project's description, clamped to two lines with one disclosure.
 *
 * CRITIQUE F18: on a two-file project the description used to sit between the
 * reader and the files, at full length, so the files were below the fold. Two
 * lines is enough to recognise the project, and "More" is the reader's own step -
 * so the page states the description once, in a reading width, without pushing
 * the files off the screen.
 *
 * It is local to this file because it is a block of the page and not a surface of
 * its own: it owns one boolean and paints one `Markdown`.
 */
function ProjectDescription({
  description,
  canContribute,
  onEdit,
}: {
  description: string;
  canContribute: boolean;
  onEdit: () => void;
}): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const long = description.length > 180 || description.includes("\n");
  return (
    <section aria-label="Description" className="project-description" data-project-description>
      <div className={expanded ? undefined : "line-clamp-2"} data-description-body>
        <Markdown>{description}</Markdown>
      </div>
      <div className="flex items-center gap-3 text-xs">
        {long && (
          <button type="button" className="link" onClick={() => setExpanded(open => !open)}>
            {expanded ? "Less" : "More"}
          </button>
        )}
        {canContribute && (
          <button type="button" className="link" onClick={onEdit}>
            Edit description
          </button>
        )}
      </div>
    </section>
  );
}
